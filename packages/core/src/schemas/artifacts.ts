import { z } from 'zod';
import { PyramidCountsSchema, PyramidLayerSchema } from './pyramid.js';

export const AgentRoleSchema = z.enum([
  'test-orchestrator',
  'test-planner',
  'test-generator',
  'test-reviewer',
  'test-triager',
  'test-signoff'
]);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

export const ModelAliasSchema = z.enum(['planner', 'coder', 'advisor']);
export type ModelAlias = z.infer<typeof ModelAliasSchema>;

export const ROLE_MODEL_ALIAS: Record<AgentRole, ModelAlias> = {
  'test-orchestrator': 'planner',
  'test-planner': 'planner',
  'test-generator': 'coder',
  'test-reviewer': 'advisor',
  'test-triager': 'advisor',
  'test-signoff': 'planner'
};

export const PlannedScenarioSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  layer: PyramidLayerSchema,
  runnerId: z.string().min(1),
  targetFile: z.string().min(1),
  layerJustification: z.string().min(10),
  rejectedHigherLayerReasons: z.array(z.string()).default([]),
  reusedAssets: z.array(z.string()).default([]),
  testVectors: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string()).min(1)
});
export type PlannedScenario = z.infer<typeof PlannedScenarioSchema>;

export const TestPlanArtifactSchema = z.object({
  schemaVersion: z.literal('1.0'),
  runId: z.string().min(1),
  featureSummary: z.string().min(1),
  sourceRef: z.string().min(1),
  clarificationQuestions: z.array(z.string()).default([]),
  antiPatternWarnings: z.array(z.string()).default([]),
  scenarios: z.array(PlannedScenarioSchema).min(1),
  plannedCounts: PyramidCountsSchema,
  createdAt: z.string().datetime()
});
export type TestPlanArtifact = z.infer<typeof TestPlanArtifactSchema>;

export const GeneratedFileSchema = z.object({
  path: z.string().min(1),
  action: z.enum(['created', 'updated']),
  layer: PyramidLayerSchema,
  scenarioIds: z.array(z.string()).min(1),
  reusedHelpers: z.array(z.string()).default([])
});

export const GenerationArtifactSchema = z.object({
  schemaVersion: z.literal('1.0'),
  runId: z.string().min(1),
  iteration: z.number().int().positive(),
  files: z.array(GeneratedFileSchema),
  newHelpersCreated: z.array(z.string()).default([]),
  commandsExecuted: z.array(z.string()).default([]),
  notes: z.string().default(''),
  createdAt: z.string().datetime()
});
export type GenerationArtifact = z.infer<typeof GenerationArtifactSchema>;

export const ReviewFindingSchema = z.object({
  severity: z.enum(['error', 'warning', 'info']),
  category: z.enum([
    'typecheck',
    'lint',
    'format',
    'dry',
    'anti_pattern',
    'pyramid_balance',
    'semantic'
  ]),
  file: z.string().optional(),
  line: z.number().int().positive().optional(),
  message: z.string().min(1),
  fixDirective: z.string().min(1)
});
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;

export const ReviewArtifactSchema = z.object({
  schemaVersion: z.literal('1.0'),
  runId: z.string().min(1),
  iteration: z.number().int().positive(),
  verdict: z.enum(['pass', 'request_changes']),
  deterministicGatesPassed: z.boolean(),
  pyramidBalancePassed: z.boolean(),
  findings: z.array(ReviewFindingSchema),
  summary: z.string().min(1),
  createdAt: z.string().datetime()
});
export type ReviewArtifact = z.infer<typeof ReviewArtifactSchema>;

export const BugIssueDraftSchema = z.object({
  draftId: z.string().min(1),
  title: z.string().min(1),
  bodyMarkdown: z.string().min(1),
  labels: z.array(z.string()).default(['bug']),
  confidence: z.number().min(0).max(1),
  evidenceSummary: z.string().min(1),
  affectedEndpoints: z.array(z.string()).default([]),
  approvedByHuman: z.boolean().default(false),
  createdIssueUrl: z.string().optional()
});
export type BugIssueDraft = z.infer<typeof BugIssueDraftSchema>;

export const TriagedFailureClusterSchema = z.object({
  fingerprint: z.string().min(1),
  classification: z.enum(['test_or_fixture_bug', 'product_regression', 'infra_or_flake']),
  confidence: z.number().min(0).max(1),
  affectedTests: z.array(z.string()).min(1),
  historicalMatchIds: z.array(z.string()).default([]),
  rootCauseSummary: z.string().min(1),
  fixDirectives: z.array(z.string()).default([]),
  bugDraftId: z.string().optional(),
  recordedObservationId: z.string().optional()
});
export type TriagedFailureCluster = z.infer<typeof TriagedFailureClusterSchema>;

export const TriageArtifactSchema = z.object({
  schemaVersion: z.literal('1.0'),
  runId: z.string().min(1),
  iteration: z.number().int().positive(),
  totalFailures: z.number().int().nonnegative(),
  clusters: z.array(TriagedFailureClusterSchema),
  bugDrafts: z.array(BugIssueDraftSchema).default([]),
  nextAction: z.enum(['route_to_generator', 'await_bug_approval', 'proceed_to_signoff', 'escalate']),
  createdAt: z.string().datetime()
});
export type TriageArtifact = z.infer<typeof TriageArtifactSchema>;

export const SignoffArtifactSchema = z.object({
  schemaVersion: z.literal('1.0'),
  runId: z.string().min(1),
  verdict: z.enum(['ready_for_pr', 'needs_triage', 'blocked']),
  changedFilesCount: z.number().int().nonnegative(),
  pyramidDistribution: PyramidCountsSchema,
  pyramidBalancePassed: z.boolean(),
  ciBurnIn: z
    .object({
      triggered: z.boolean(),
      runId: z.string().optional(),
      status: z.enum(['passed', 'failed', 'skipped', 'pending']),
      flakeRate: z.number().min(0).max(1).optional(),
      summary: z.string()
    })
    .optional(),
  prSummaryMarkdown: z.string().min(1),
  createdAt: z.string().datetime()
});
export type SignoffArtifact = z.infer<typeof SignoffArtifactSchema>;
