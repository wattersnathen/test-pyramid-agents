import type { ModelAlias, ModelRoleConfig, TpaConfig } from '@tpa/core';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

export interface OpenAiToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatCompletionResult {
  message: ChatMessage;
  model: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

/**
 * Provider-agnostic OpenAI-compatible client working with LiteLLM, OpenRouter, Ollama,
 * vLLM, or direct OpenAI / Gemini OpenAI-compatible endpoints.
 */
export class RoleModelRouterClient {
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly config: TpaConfig,
    fetchImpl?: typeof fetch
  ) {
    this.fetchFn = fetchImpl ?? fetch;
  }

  resolveRoleConfig(alias: ModelAlias): ModelRoleConfig {
    return this.config.models[alias];
  }

  async complete(options: {
    alias: ModelAlias;
    messages: ChatMessage[];
    tools?: OpenAiToolSpec[];
  }): Promise<ChatCompletionResult> {
    const roleCfg = this.resolveRoleConfig(options.alias);
    try {
      return await this.callEndpoint(roleCfg, roleCfg.model, options.messages, options.tools);
    } catch (err) {
      if (roleCfg.fallbackModel) {
        return await this.callEndpoint(
          roleCfg,
          roleCfg.fallbackModel,
          options.messages,
          options.tools
        );
      }
      throw err;
    }
  }

  private async callEndpoint(
    cfg: ModelRoleConfig,
    model: string,
    messages: ChatMessage[],
    tools?: OpenAiToolSpec[]
  ): Promise<ChatCompletionResult> {
    const apiKey = process.env[cfg.apiKeyEnv] ?? '';
    const url = `${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);

    try {
      const res = await this.fetchFn(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify({
          model,
          temperature: cfg.temperature,
          max_tokens: cfg.maxTokens,
          messages,
          ...(tools && tools.length > 0 ? { tools, tool_choice: 'auto' } : {})
        })
      });

      if (!res.ok) {
        const body = await res.text();
        throw new Error(`LLM request failed (${model}, HTTP ${res.status}): ${body.slice(0, 400)}`);
      }

      const json = (await res.json()) as {
        model?: string;
        choices?: Array<{ message: ChatMessage }>;
        usage?: ChatCompletionResult['usage'];
      };
      const message = json.choices?.[0]?.message;
      if (!message) {
        throw new Error(`LLM returned empty choices for model ${model}`);
      }
      return {
        message,
        model: json.model ?? model,
        usage: json.usage
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
