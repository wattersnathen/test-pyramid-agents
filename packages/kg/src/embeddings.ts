import type { EmbeddingsConfig } from '@tpa/core';

export interface EmbeddingProvider {
  readonly enabled: boolean;
  embed(texts: string[]): Promise<Array<number[] | undefined>>;
}

export function createEmbeddingProvider(config: EmbeddingsConfig): EmbeddingProvider {
  if (!config.enabled) {
    return {
      enabled: false,
      async embed(texts: string[]) {
        return texts.map(() => undefined);
      }
    };
  }

  return {
    enabled: true,
    async embed(texts: string[]) {
      if (texts.length === 0) return [];
      const apiKey = process.env[config.apiKeyEnv] ?? '';
      try {
        const url = `${config.baseUrl.replace(/\/$/, '')}/embeddings`;
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
          },
          body: JSON.stringify({
            model: config.model,
            input: texts
          })
        });
        if (!response.ok) {
          // Graceful fallback to FTS5 if embedding endpoint is unavailable
          return texts.map(() => undefined);
        }
        const json = (await response.json()) as {
          data?: Array<{ index: number; embedding: number[] }>;
        };
        const out: Array<number[] | undefined> = texts.map(() => undefined);
        for (const item of json.data ?? []) {
          out[item.index] = item.embedding;
        }
        return out;
      } catch {
        return texts.map(() => undefined);
      }
    }
  };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    magA += av * av;
    magB += bv * bv;
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}
