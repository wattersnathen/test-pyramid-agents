import { z, type ZodType, type ZodTypeAny, type ZodTypeDef } from 'zod';
import {
  ROLE_MODEL_ALIAS,
  type AgentRole,
  type TpaConfig
} from '@tpa/core';
import { invokeBudgetedTool, type TpaToolDefinition } from '@tpa/mcp-server';
import {
  RoleModelRouterClient,
  type ChatMessage,
  type OpenAiToolSpec
} from './llm-client.js';
import { ROLE_ALLOWED_TOOLS, ROLE_SYSTEM_PROMPTS } from './role-prompts.js';

export interface RunAgentStepOptions<T> {
  role: AgentRole;
  userPrompt: string;
  outputSchema: ZodType<T, ZodTypeDef, unknown>;
  tools: TpaToolDefinition[];
  client: RoleModelRouterClient;
  config: TpaConfig;
  maxRepairAttempts?: number;
}

export interface AgentStepResult<T> {
  output: T;
  model: string;
  toolCallsExecuted: number;
  repairsUsed: number;
}

/**
 * Bounded tool-calling execution loop tailored for both frontier and smaller open-weight models
 * (e.g. Qwen 14B/32B): narrow role-filtered tools, <4KB tool responses, and Zod repair retries.
 */
export async function runAgentStep<T>(options: RunAgentStepOptions<T>): Promise<AgentStepResult<T>> {
  const allowedNames = new Set(ROLE_ALLOWED_TOOLS[options.role]);
  const roleTools = options.tools.filter((t) => {
    if (!allowedNames.has(t.name)) return false;
    if (options.role === 'test-reviewer' && !t.readOnly) return false;
    return true;
  });

  const toolMap = new Map(roleTools.map((t) => [t.name, t]));
  const openAiTools: OpenAiToolSpec[] = roleTools.map(toOpenAiToolSpec);
  const alias = ROLE_MODEL_ALIAS[options.role];

  const messages: ChatMessage[] = [
    { role: 'system', content: ROLE_SYSTEM_PROMPTS[options.role] },
    { role: 'user', content: options.userPrompt }
  ];

  let toolCallsExecuted = 0;
  let lastModel = options.config.models[alias].model;
  const maxToolSteps = options.config.limits.maxStepToolCalls;

  for (let step = 0; step < maxToolSteps; step++) {
    const res = await options.client.complete({
      alias,
      messages,
      tools: openAiTools
    });
    lastModel = res.model;
    messages.push(res.message);

    const calls = res.message.tool_calls ?? [];
    if (calls.length === 0) {
      // Final text response -> parse + optional repair loop for smaller models
      const maxRepairs = options.maxRepairAttempts ?? 2;
      let rawContent = res.message.content ?? '';
      let repairsUsed = 0;

      for (let attempt = 0; attempt <= maxRepairs; attempt++) {
        try {
          const parsedJson = extractJsonObject(rawContent);
          const validated = options.outputSchema.parse(parsedJson);
          return {
            output: validated,
            model: lastModel,
            toolCallsExecuted,
            repairsUsed
          };
        } catch (err) {
          if (attempt === maxRepairs) {
            throw new Error(
              `Role ${options.role} failed Zod validation after ${maxRepairs} repair attempts: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
          repairsUsed += 1;
          messages.push({
            role: 'user',
            content: `Your previous JSON failed schema validation:\n${
              err instanceof Error ? err.message.slice(0, 800) : String(err)
            }\nReturn ONLY corrected, valid JSON matching the exact schema.`
          });
          const repairRes = await options.client.complete({ alias, messages });
          lastModel = repairRes.model;
          messages.push(repairRes.message);
          rawContent = repairRes.message.content ?? '';
        }
      }
    }

    for (const call of calls) {
      toolCallsExecuted += 1;
      const tool = toolMap.get(call.function.name);
      let toolOutput: string;
      if (!tool) {
        toolOutput = JSON.stringify({
          error: `Tool "${call.function.name}" is not permitted for role "${options.role}".`
        });
      } else {
        try {
          const parsedArgs = call.function.arguments ? JSON.parse(call.function.arguments) : {};
          const out = await invokeBudgetedTool(
            tool,
            parsedArgs,
            options.config.limits.maxResponseBytes
          );
          toolOutput = out.text;
        } catch (err) {
          toolOutput = JSON.stringify({
            error: err instanceof Error ? err.message : String(err)
          });
        }
      }

      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: toolOutput
      });
    }
  }

  throw new Error(
    `Role ${options.role} exceeded maxStepToolCalls (${maxToolSteps}) without producing final JSON.`
  );
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
  }
  return JSON.parse(trimmed);
}

function toOpenAiToolSpec(tool: TpaToolDefinition): OpenAiToolSpec {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, zodField] of Object.entries(tool.inputShape)) {
    const { schema, optional } = zodFieldToJsonSchema(zodField as ZodTypeAny);
    properties[key] = schema;
    if (!optional) required.push(key);
  }
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: 'object',
        properties,
        ...(required.length > 0 ? { required } : {})
      }
    }
  };
}

function zodFieldToJsonSchema(field: ZodTypeAny): { schema: Record<string, unknown>; optional: boolean } {
  if (field instanceof z.ZodOptional || field instanceof z.ZodDefault) {
    const inner = zodFieldToJsonSchema(field._def.innerType as ZodTypeAny);
    return { schema: inner.schema, optional: true };
  }
  const desc = field.description ? { description: field.description } : {};
  if (field instanceof z.ZodString) return { schema: { type: 'string', ...desc }, optional: false };
  if (field instanceof z.ZodNumber) return { schema: { type: 'number', ...desc }, optional: false };
  if (field instanceof z.ZodBoolean) return { schema: { type: 'boolean', ...desc }, optional: false };
  if (field instanceof z.ZodEnum) {
    return { schema: { type: 'string', enum: field._def.values, ...desc }, optional: false };
  }
  if (field instanceof z.ZodArray) {
    const item = zodFieldToJsonSchema(field._def.type as ZodTypeAny);
    return { schema: { type: 'array', items: item.schema, ...desc }, optional: false };
  }
  return { schema: { type: 'object', ...desc }, optional: false };
}
