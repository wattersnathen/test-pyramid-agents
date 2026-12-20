import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z, type ZodRawShape } from 'zod';
import {
  enforceByteBudget,
  PyramidLayerSchema,
  WorkflowStore,
  type ArtifactKind,
  type TpaConfig
} from '@tpa/core';
import {
  createEmbeddingProvider,
  createKnowledgeGraphStore,
  KG_EDGE_RELATIONS,
  KG_NODE_KINDS,
  KnowledgeGraphService,
  type KnowledgeGraphStore
} from '@tpa/kg';
import {
  createCIProviderAdapter,
  createIssueTrackerAdapter,
  createRunnerAdapter,
  mergeCtrfReports,
  parseJunitXmlToCtrf,
  summarizeCtrfReport,
  type CtrfReport
} from '@tpa/adapters';
import { checkPyramidBalance, runAllGates } from '@tpa/gates';

export interface TpaToolDefinition<TShape extends ZodRawShape = ZodRawShape> {
  name: string;
  description: string;
  readOnly: boolean;
  inputShape: TShape;
  execute(args: z.infer<z.ZodObject<TShape>>): Promise<unknown>;
}

export function defineTool<TShape extends ZodRawShape>(
  def: TpaToolDefinition<TShape>
): TpaToolDefinition {
  return def as unknown as TpaToolDefinition;
}

export interface ToolRuntimeContext {
  projectRoot: string;
  config: TpaConfig;
  store: KnowledgeGraphStore;
  kg: KnowledgeGraphService;
  workflow: WorkflowStore;
  close(): Promise<void>;
}

export async function createToolRuntimeContext(
  projectRoot: string,
  config: TpaConfig,
  existingStore?: KnowledgeGraphStore
): Promise<ToolRuntimeContext> {
  const store = existingStore ?? createKnowledgeGraphStore(config, projectRoot);
  await store.init();
  const embeddings = createEmbeddingProvider(config.models.embeddings);
  const kg = new KnowledgeGraphService(store, embeddings);
  const workflow = new WorkflowStore(projectRoot);
  return {
    projectRoot,
    config,
    store,
    kg,
    workflow,
    async close() {
      if (!existingStore) await store.close();
    }
  };
}

export function createKgTools(ctx: ToolRuntimeContext): TpaToolDefinition[] {
  return [
    defineTool({
      name: 'kg_query_context',
      description: 'Hybrid search across Knowledge Graph entities, product doc chunks, and 1-hop neighbors (<4KB).',
      readOnly: true,
      inputShape: {
        query: z.string().min(1).describe('Feature, endpoint, or domain search query'),
        domain: z.string().optional().describe('Optional domain filter'),
        layers: z.array(PyramidLayerSchema).optional().describe('Optional pyramid layers filter'),
        limit: z.number().int().min(1).max(20).optional().describe('Max results (default 8)')
      },
      async execute(args) {
        return ctx.kg.queryContext(args);
      }
    }),
    defineTool({
      name: 'kg_get_test_inventory',
      description: 'List existing tests, pyramid layer counts, and reusable helpers/fixtures before creating new ones.',
      readOnly: true,
      inputShape: {
        layer: PyramidLayerSchema.optional().describe('Filter by pyramid layer'),
        pathPrefix: z.string().optional().describe('Optional file path prefix'),
        includeHelpers: z.boolean().optional().describe('Include reusable helpers and fixtures (default true)'),
        limit: z.number().int().min(1).max(40).optional()
      },
      async execute(args) {
        return ctx.kg.getTestInventory(args);
      }
    }),
    defineTool({
      name: 'kg_lookup_test_vector',
      description: 'Lookup verified Golden YAML test vectors, sandbox cards, personas, or compliance edge cases.',
      readOnly: true,
      inputShape: {
        query: z.string().optional(),
        domain: z.string().optional(),
        tags: z.array(z.string()).optional(),
        limit: z.number().int().min(1).max(25).optional()
      },
      async execute(args) {
        return ctx.kg.lookupTestVector(args);
      }
    }),
    defineTool({
      name: 'kg_lookup_api_seeding',
      description: 'Lookup deterministic API seeding recipes and endpoint dependency order for test setup.',
      readOnly: true,
      inputShape: {
        endpoint: z.string().optional().describe('Endpoint path such as /api/orders'),
        entity: z.string().optional().describe('Domain entity such as order or product'),
        method: z.string().optional().describe('HTTP method such as POST')
      },
      async execute(args) {
        return ctx.kg.lookupApiSeeding(args);
      }
    }),
    defineTool({
      name: 'kg_trace_impact',
      description: 'Trace 1-3 hop graph impact from changed files or endpoints to affected tests and missing pyramid layers.',
      readOnly: true,
      inputShape: {
        changedFiles: z.array(z.string()).optional(),
        endpoints: z.array(z.string()).optional(),
        depth: z.number().int().min(1).max(3).optional()
      },
      async execute(args) {
        return ctx.kg.traceImpact(args);
      }
    }),
    defineTool({
      name: 'kg_find_similar_failures',
      description: 'Match a test failure error message or fingerprint against historical KnownIssues and FlakePatterns.',
      readOnly: true,
      inputShape: {
        errorMessage: z.string().min(1),
        fingerprint: z.string().optional(),
        testName: z.string().optional(),
        limit: z.number().int().min(1).max(15).optional()
      },
      async execute(args) {
        return ctx.kg.findSimilarFailures(args);
      }
    }),
    defineTool({
      name: 'kg_upsert_fact',
      description: 'Store or update a discovered domain fact, quirk, or helper relationship in the Knowledge Graph.',
      readOnly: false,
      inputShape: {
        id: z.string().optional(),
        kind: z.enum(KG_NODE_KINDS),
        name: z.string().min(1),
        summary: z.string().min(1),
        domain: z.string().optional(),
        filePath: z.string().optional(),
        layer: PyramidLayerSchema.optional(),
        confidence: z.number().min(0).max(1).optional(),
        edges: z
          .array(
            z.object({
              sourceId: z.string(),
              targetId: z.string(),
              relation: z.enum(KG_EDGE_RELATIONS)
            })
          )
          .optional()
      },
      async execute(args) {
        return ctx.kg.upsertFact(args);
      }
    }),
    defineTool({
      name: 'kg_record_observation',
      description: 'Record a runtime failure observation, flake pattern, KnownIssue, or CI metric for closed-loop KG training.',
      readOnly: false,
      inputShape: {
        kind: z.enum(['flake', 'known_issue', 'quirk', 'ci_run_metric', 'failure_signature']),
        fingerprint: z.string().min(1),
        summary: z.string().min(1),
        nodeId: z.string().optional(),
        evidence: z.record(z.unknown()).optional(),
        confidence: z.number().min(0).max(1).optional()
      },
      async execute(args) {
        return ctx.kg.recordObservation(args);
      }
    })
  ];
}

export function createOpsTools(ctx: ToolRuntimeContext): TpaToolDefinition[] {
  return [
    defineTool({
      name: 'ops_run_tests',
      description: 'Execute configured test runners for a pyramid layer or target path and return a <4KB CTRF summary.',
      readOnly: true,
      inputShape: {
        layer: PyramidLayerSchema.optional(),
        runnerId: z.string().optional(),
        targetPaths: z.array(z.string()).optional(),
        grep: z.string().optional()
      },
      async execute(args) {
        const selected = ctx.config.runners.filter((r) => {
          if (args.runnerId && r.id !== args.runnerId) return false;
          if (args.layer && !r.layers.includes(args.layer)) return false;
          return true;
        });

        const results = [];
        const reports: CtrfReport[] = [];
        for (const r of selected) {
          const adapter = createRunnerAdapter(r);
          const res = await adapter.run({
            projectRoot: ctx.projectRoot,
            layer: args.layer,
            targetPaths: args.targetPaths,
            grep: args.grep
          });
          reports.push(res.ctrf);
          results.push({
            runnerId: res.runnerId,
            adapter: res.adapter,
            exitCode: res.exitCode,
            passed: res.summary.passed,
            failed: res.summary.failed,
            ...(res.rawErrorTail ? { rawErrorTail: res.rawErrorTail } : {})
          });
        }

        const merged = mergeCtrfReports(reports);
        return {
          runnersExecuted: results,
          summary: summarizeCtrfReport(merged)
        };
      }
    }),
    defineTool({
      name: 'ops_summarize_failures',
      description: 'Deterministically parse a CTRF JSON or JUnit XML report file into <4KB fingerprinted failure clusters.',
      readOnly: true,
      inputShape: {
        reportPath: z.string().min(1),
        format: z.enum(['ctrf', 'junit', 'auto']).optional()
      },
      async execute(args) {
        const full = resolve(ctx.projectRoot, args.reportPath);
        if (!existsSync(full)) {
          return { error: `Report file not found: ${args.reportPath}` };
        }
        const raw = readFileSync(full, 'utf8');
        const fmt =
          args.format && args.format !== 'auto'
            ? args.format
            : raw.trim().startsWith('<')
              ? 'junit'
              : 'ctrf';
        const ctrf =
          fmt === 'junit' ? parseJunitXmlToCtrf(raw) : (JSON.parse(raw) as CtrfReport);
        return summarizeCtrfReport(ctrf);
      }
    }),
    defineTool({
      name: 'ops_run_gates',
      description: 'Run deterministic quality gates (typecheck, lint, AST anti-patterns, DRY checks, pyramid balance).',
      readOnly: true,
      inputShape: {
        files: z.array(z.string()).optional(),
        skipCommands: z.boolean().optional()
      },
      async execute(args) {
        return runAllGates({
          projectRoot: ctx.projectRoot,
          config: ctx.config,
          files: args.files,
          store: ctx.store,
          skipCommands: args.skipCommands
        });
      }
    }),
    defineTool({
      name: 'ops_check_pyramid_balance',
      description: 'Audit Testing Pyramid layer distribution against configured pyramidPolicy thresholds.',
      readOnly: true,
      inputShape: {
        unit: z.number().int().nonnegative().optional(),
        integration: z.number().int().nonnegative().optional(),
        contract: z.number().int().nonnegative().optional(),
        e2e: z.number().int().nonnegative().optional()
      },
      async execute(args) {
        const hasExplicit =
          args.unit !== undefined ||
          args.integration !== undefined ||
          args.contract !== undefined ||
          args.e2e !== undefined;
        return checkPyramidBalance({
          policy: ctx.config.pyramidPolicy,
          store: ctx.store,
          counts: hasExplicit
            ? {
                unit: args.unit ?? 0,
                integration: args.integration ?? 0,
                contract: args.contract ?? 0,
                e2e: args.e2e ?? 0
              }
            : undefined
        });
      }
    }),
    defineTool({
      name: 'ops_workflow_status',
      description: 'Inspect current state, loop counts, and checkpoints of a workflow run.',
      readOnly: true,
      inputShape: {
        runId: z.string().min(1)
      },
      async execute(args) {
        return ctx.workflow.getRun(args.runId);
      }
    }),
    defineTool({
      name: 'ops_workflow_submit_artifact',
      description: 'Validate a typed JSON handoff artifact with Zod and persist it for a workflow run.',
      readOnly: false,
      inputShape: {
        runId: z.string().min(1),
        kind: z.enum(['plan', 'generation', 'review', 'triage', 'signoff']),
        artifact: z.record(z.unknown())
      },
      async execute(args) {
        const saved = ctx.workflow.saveArtifact(
          args.runId,
          args.kind as ArtifactKind as 'plan',
          args.artifact
        );
        return { saved: true, runId: args.runId, kind: args.kind, schemaVersion: saved.schemaVersion };
      }
    }),
    defineTool({
      name: 'ops_issue_fetch',
      description: 'Fetch a feature spec or bug issue from the configured issue tracker (GitHub Issues or JIRA).',
      readOnly: true,
      inputShape: {
        issueRef: z.string().min(1)
      },
      async execute(args) {
        const tracker = createIssueTrackerAdapter(ctx.config);
        return tracker.fetchIssue(args.issueRef);
      }
    }),
    defineTool({
      name: 'ops_issue_draft_bug',
      description: 'Create a human-gated bug issue draft (does NOT publish to the issue tracker yet).',
      readOnly: false,
      inputShape: {
        title: z.string().min(1),
        bodyMarkdown: z.string().min(1),
        confidence: z.number().min(0).max(1),
        evidenceSummary: z.string().min(1),
        labels: z.array(z.string()).optional(),
        affectedEndpoints: z.array(z.string()).optional()
      },
      async execute(args) {
        const tracker = createIssueTrackerAdapter(ctx.config);
        return tracker.draftBugIssue(args);
      }
    }),
    defineTool({
      name: 'ops_issue_create_approved',
      description: 'Publish a previously drafted bug issue ONLY after human approval of bug_issue_approval checkpoint.',
      readOnly: false,
      inputShape: {
        runId: z.string().min(1),
        draftId: z.string().min(1)
      },
      async execute(args) {
        if (!ctx.workflow.isCheckpointApproved(args.runId, 'bug_issue_approval')) {
          return {
            error: `Checkpoint bug_issue_approval is not approved for ${args.runId}. Run: tpa workflow approve ${args.runId} --checkpoint bug_issue_approval`
          };
        }
        const triage = ctx.workflow.loadArtifact<{
          bugDrafts: Array<{
            draftId: string;
            title: string;
            bodyMarkdown: string;
            labels: string[];
            confidence: number;
            evidenceSummary: string;
            affectedEndpoints: string[];
            approvedByHuman: boolean;
          }>;
        }>(args.runId, 'triage');
        const draft = triage?.bugDrafts.find((d) => d.draftId === args.draftId);
        if (!draft) {
          return { error: `Bug draft ${args.draftId} not found in triage artifact for ${args.runId}` };
        }
        const tracker = createIssueTrackerAdapter(ctx.config);
        return tracker.createApprovedIssue({ ...draft, approvedByHuman: true });
      }
    }),
    defineTool({
      name: 'ops_ci_trigger_burnin',
      description: 'Trigger CI burn-in workflow (GitHub Actions workflow_dispatch) across affected pyramid layers.',
      readOnly: false,
      inputShape: {
        ref: z.string().optional(),
        layers: z.array(PyramidLayerSchema).optional(),
        iterations: z.number().int().min(1).max(10).optional()
      },
      async execute(args) {
        const ci = createCIProviderAdapter(ctx.config);
        return ci.triggerBurnIn(args);
      }
    }),
    defineTool({
      name: 'ops_ci_poll_summary',
      description: 'Poll the latest CI burn-in workflow status and return a compact <4KB stability summary.',
      readOnly: true,
      inputShape: {
        workflow: z.string().optional(),
        ref: z.string().optional()
      },
      async execute(args) {
        const ci = createCIProviderAdapter(ctx.config);
        return ci.pollLatestRun(args);
      }
    })
  ];
}

export async function invokeBudgetedTool(
  tool: TpaToolDefinition,
  rawArgs: unknown,
  maxBytes = 3800
): Promise<{ text: string; bytes: number; truncated: boolean }> {
  const schema = z.object(tool.inputShape);
  const parsedArgs = schema.parse(rawArgs ?? {});
  const result = await tool.execute(parsedArgs);
  const budgeted = enforceByteBudget(result, {
    maxBytes,
    hint: `Narrow filters or reduce limit on ${tool.name}`
  });
  return {
    text: budgeted.serialized,
    bytes: budgeted._budget.bytes,
    truncated: budgeted._budget.truncated
  };
}
