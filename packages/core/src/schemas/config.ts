import { z } from 'zod';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { PyramidLayerSchema, PyramidPolicySchema } from './pyramid.js';

export const ModelRoleConfigSchema = z.object({
  provider: z.enum(['openai-compatible']).default('openai-compatible'),
  baseUrl: z.string().url().default('http://localhost:4000/v1'),
  model: z.string().min(1),
  apiKeyEnv: z.string().default('TPA_LLM_API_KEY'),
  temperature: z.number().min(0).max(2).default(0.1),
  maxTokens: z.number().int().positive().default(2048),
  timeoutMs: z.number().int().positive().default(60000),
  fallbackModel: z.string().optional()
});
export type ModelRoleConfig = z.infer<typeof ModelRoleConfigSchema>;

export const EmbeddingsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  baseUrl: z.string().url().default('http://localhost:4000/v1'),
  model: z.string().default('text-embedding-3-small'),
  apiKeyEnv: z.string().default('TPA_LLM_API_KEY'),
  dimensions: z.number().int().positive().default(1536)
});
export type EmbeddingsConfig = z.infer<typeof EmbeddingsConfigSchema>;

export const RunnerConfigSchema = z.object({
  id: z.string().min(1),
  adapter: z.enum(['vitest', 'playwright', 'go-test', 'pytest']),
  cwd: z.string().default('.'),
  layers: z.array(PyramidLayerSchema).min(1),
  commandOverride: z.string().optional(),
  layerPathPatterns: z
    .object({
      unit: z.array(z.string()).optional(),
      integration: z.array(z.string()).optional(),
      contract: z.array(z.string()).optional(),
      e2e: z.array(z.string()).optional()
    })
    .optional(),
  env: z.record(z.string()).optional()
});
export type RunnerConfig = z.infer<typeof RunnerConfigSchema>;

export const GateCommandSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  cwd: z.string().default('.')
});

export const TpaConfigSchema = z.object({
  project: z
    .object({
      name: z.string().default('unnamed-project'),
      rootDir: z.string().default('.')
    })
    .default({}),
  models: z
    .object({
      planner: ModelRoleConfigSchema.default({ model: 'planner' }),
      coder: ModelRoleConfigSchema.default({ model: 'coder', maxTokens: 4096 }),
      advisor: ModelRoleConfigSchema.default({ model: 'advisor' }),
      embeddings: EmbeddingsConfigSchema.default({})
    })
    .default({}),
  kg: z
    .object({
      backend: z.enum(['sqlite', 'postgres']).default('sqlite'),
      sqlitePath: z.string().default('.tpa/kg.sqlite'),
      postgresUrlEnv: z.string().default('TPA_POSTGRES_URL'),
      enableApacheAge: z.boolean().default(false),
      sources: z
        .object({
          openapi: z.array(z.string()).default(['openapi.yaml', 'openapi.json']),
          testGlobs: z
            .array(z.string())
            .default([
              '**/*.test.ts',
              '**/*.spec.ts',
              '**/*_test.go',
              '**/test_*.py',
              '**/*_test.py'
            ]),
          goldenSeeds: z.array(z.string()).default(['kg-seeds/**/*.yaml', 'kg-seeds/**/*.yml']),
          docs: z.array(z.string()).default(['docs/**/*.md'])
        })
        .default({}),
      decay: z
        .object({
          halfLifeDays: z.number().positive().default(90),
          pruneBelowConfidence: z.number().min(0).max(1).default(0.15)
        })
        .default({})
    })
    .default({}),
  pyramidPolicy: PyramidPolicySchema.default({}),
  runners: z.array(RunnerConfigSchema).default([]),
  gates: z
    .object({
      commands: z.array(GateCommandSchema).default([]),
      enableAstChecks: z.boolean().default(true),
      enableDryChecks: z.boolean().default(true),
      enablePyramidBalance: z.boolean().default(true)
    })
    .default({}),
  issueTracker: z
    .object({
      provider: z.enum(['github-issues', 'jira']).default('github-issues'),
      repo: z.string().optional(),
      defaultLabels: z.array(z.string()).default(['bug', 'tpa-triaged']),
      jiraBaseUrlEnv: z.string().default('JIRA_BASE_URL'),
      jiraProjectKey: z.string().optional()
    })
    .default({}),
  ci: z
    .object({
      provider: z.enum(['github-actions']).default('github-actions'),
      repo: z.string().optional(),
      burnInWorkflow: z.string().default('burn-in.yml'),
      defaultRef: z.string().default('main')
    })
    .default({}),
  limits: z
    .object({
      maxReviewLoops: z.number().int().min(1).max(10).default(3),
      maxTriageLoops: z.number().int().min(1).max(10).default(2),
      maxStepToolCalls: z.number().int().min(5).max(100).default(25),
      maxResponseBytes: z.number().int().min(1024).max(4096).default(3800)
    })
    .default({})
});
export type TpaConfig = z.infer<typeof TpaConfigSchema>;

export function loadTpaConfig(cwd: string = process.cwd(), configPath?: string): {
  config: TpaConfig;
  configFile: string | null;
  projectRoot: string;
} {
  const resolvedCwd = resolve(cwd);
  const candidate = configPath
    ? resolve(resolvedCwd, configPath)
    : resolve(resolvedCwd, 'tpa.config.json');

  if (!existsSync(candidate)) {
    const config = TpaConfigSchema.parse({});
    return { config, configFile: null, projectRoot: resolvedCwd };
  }

  const raw = JSON.parse(readFileSync(candidate, 'utf8'));
  const config = TpaConfigSchema.parse(raw);
  const projectRoot = resolve(resolvedCwd, config.project.rootDir);
  return { config, configFile: candidate, projectRoot };
}
