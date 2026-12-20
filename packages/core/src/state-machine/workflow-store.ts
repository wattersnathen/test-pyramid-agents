import { z } from 'zod';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  GenerationArtifactSchema,
  ReviewArtifactSchema,
  SignoffArtifactSchema,
  TestPlanArtifactSchema,
  TriageArtifactSchema,
  type GenerationArtifact,
  type ReviewArtifact,
  type SignoffArtifact,
  type TestPlanArtifact,
  type TriageArtifact
} from '../schemas/artifacts.js';

export const EXIT_CODE_AWAITING_CHECKPOINT = 20;

export const WorkflowStateSchema = z.enum([
  'planning',
  'awaiting_plan_approval',
  'generating',
  'reviewing',
  'executing',
  'triaging',
  'awaiting_bug_approval',
  'signoff',
  'awaiting_signoff_approval',
  'completed',
  'failed'
]);
export type WorkflowState = z.infer<typeof WorkflowStateSchema>;

export const CheckpointNameSchema = z.enum([
  'plan_approval',
  'bug_issue_approval',
  'signoff_approval'
]);
export type CheckpointName = z.infer<typeof CheckpointNameSchema>;

export const CheckpointRecordSchema = z.object({
  name: CheckpointNameSchema,
  status: z.enum(['pending', 'approved', 'rejected']),
  note: z.string().optional(),
  updatedAt: z.string().datetime()
});
export type CheckpointRecord = z.infer<typeof CheckpointRecordSchema>;

export const WorkflowRunRecordSchema = z.object({
  runId: z.string().min(1),
  specRef: z.string().min(1),
  state: WorkflowStateSchema,
  reviewLoops: z.number().int().nonnegative().default(0),
  triageLoops: z.number().int().nonnegative().default(0),
  maxReviewLoops: z.number().int().positive().default(3),
  maxTriageLoops: z.number().int().positive().default(2),
  checkpoints: z.record(CheckpointNameSchema, CheckpointRecordSchema).default({}),
  history: z
    .array(
      z.object({
        from: WorkflowStateSchema.nullable(),
        to: WorkflowStateSchema,
        reason: z.string(),
        at: z.string().datetime()
      })
    )
    .default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
});
export type WorkflowRunRecord = z.infer<typeof WorkflowRunRecordSchema>;

const ALLOWED_TRANSITIONS: Record<WorkflowState, WorkflowState[]> = {
  planning: ['awaiting_plan_approval', 'generating', 'failed'],
  awaiting_plan_approval: ['generating', 'planning', 'failed'],
  generating: ['reviewing', 'failed'],
  reviewing: ['generating', 'executing', 'failed'],
  executing: ['signoff', 'triaging', 'failed'],
  triaging: ['generating', 'awaiting_bug_approval', 'signoff', 'failed'],
  awaiting_bug_approval: ['signoff', 'generating', 'failed'],
  signoff: ['triaging', 'awaiting_signoff_approval', 'completed', 'failed'],
  awaiting_signoff_approval: ['completed', 'signoff', 'failed'],
  completed: [],
  failed: []
};

export type ArtifactKind = 'plan' | 'generation' | 'review' | 'triage' | 'signoff';

export class WorkflowStore {
  private readonly runsRoot: string;

  constructor(projectRoot: string) {
    this.runsRoot = resolve(projectRoot, '.tpa', 'runs');
  }

  createRun(options: {
    specRef: string;
    runId?: string;
    maxReviewLoops?: number;
    maxTriageLoops?: number;
  }): WorkflowRunRecord {
    const runId = options.runId ?? `run-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const record: WorkflowRunRecord = WorkflowRunRecordSchema.parse({
      runId,
      specRef: options.specRef,
      state: 'planning',
      reviewLoops: 0,
      triageLoops: 0,
      maxReviewLoops: options.maxReviewLoops ?? 3,
      maxTriageLoops: options.maxTriageLoops ?? 2,
      checkpoints: {},
      history: [{ from: null, to: 'planning', reason: 'Workflow started', at: now }],
      createdAt: now,
      updatedAt: now
    });
    this.saveRun(record);
    return record;
  }

  getRun(runId: string): WorkflowRunRecord {
    const file = join(this.runDir(runId), 'state.json');
    if (!existsSync(file)) {
      throw new Error(`Workflow run not found: ${runId}`);
    }
    return WorkflowRunRecordSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  }

  listRuns(): WorkflowRunRecord[] {
    if (!existsSync(this.runsRoot)) return [];
    const dirs = readdirSync(this.runsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const runs: WorkflowRunRecord[] = [];
    for (const dir of dirs) {
      const stateFile = join(this.runsRoot, dir, 'state.json');
      if (existsSync(stateFile)) {
        runs.push(WorkflowRunRecordSchema.parse(JSON.parse(readFileSync(stateFile, 'utf8'))));
      }
    }
    return runs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  transition(runId: string, to: WorkflowState, reason: string): WorkflowRunRecord {
    const run = this.getRun(runId);
    const allowed = ALLOWED_TRANSITIONS[run.state];
    if (!allowed.includes(to)) {
      throw new Error(
        `Invalid workflow transition for ${runId}: ${run.state} -> ${to} (allowed: ${allowed.join(', ') || 'none'})`
      );
    }

    // Enforce bounded loop caps
    if (run.state === 'reviewing' && to === 'generating') {
      if (run.reviewLoops >= run.maxReviewLoops) {
        throw new Error(
          `Review loop cap reached (${run.reviewLoops}/${run.maxReviewLoops}) for ${runId}. Escalate to human review.`
        );
      }
      run.reviewLoops += 1;
    }

    if (run.state === 'triaging' && to === 'generating') {
      if (run.triageLoops >= run.maxTriageLoops) {
        throw new Error(
          `Triage loop cap reached (${run.triageLoops}/${run.maxTriageLoops}) for ${runId}. Escalate to human review.`
        );
      }
      run.triageLoops += 1;
    }

    const now = new Date().toISOString();
    run.history.push({ from: run.state, to, reason, at: now });
    run.state = to;
    run.updatedAt = now;

    if (to === 'awaiting_plan_approval') {
      run.checkpoints.plan_approval = { name: 'plan_approval', status: 'pending', updatedAt: now };
    } else if (to === 'awaiting_bug_approval') {
      run.checkpoints.bug_issue_approval = {
        name: 'bug_issue_approval',
        status: 'pending',
        updatedAt: now
      };
    } else if (to === 'awaiting_signoff_approval') {
      run.checkpoints.signoff_approval = {
        name: 'signoff_approval',
        status: 'pending',
        updatedAt: now
      };
    }

    this.saveRun(run);
    return run;
  }

  resolveCheckpoint(
    runId: string,
    checkpoint: CheckpointName,
    decision: 'approved' | 'rejected',
    note?: string
  ): WorkflowRunRecord {
    const run = this.getRun(runId);
    const now = new Date().toISOString();
    run.checkpoints[checkpoint] = {
      name: checkpoint,
      status: decision,
      ...(note ? { note } : {}),
      updatedAt: now
    };
    run.updatedAt = now;
    this.saveRun(run);

    if (checkpoint === 'plan_approval' && run.state === 'awaiting_plan_approval') {
      return this.transition(
        runId,
        decision === 'approved' ? 'generating' : 'planning',
        `Human ${decision} plan_approval${note ? `: ${note}` : ''}`
      );
    }
    if (checkpoint === 'bug_issue_approval' && run.state === 'awaiting_bug_approval') {
      return this.transition(
        runId,
        'signoff',
        `Human ${decision} bug_issue_approval${note ? `: ${note}` : ''}`
      );
    }
    if (checkpoint === 'signoff_approval' && run.state === 'awaiting_signoff_approval') {
      return this.transition(
        runId,
        decision === 'approved' ? 'completed' : 'signoff',
        `Human ${decision} signoff_approval${note ? `: ${note}` : ''}`
      );
    }
    return run;
  }

  isCheckpointApproved(runId: string, checkpoint: CheckpointName): boolean {
    const run = this.getRun(runId);
    return run.checkpoints[checkpoint]?.status === 'approved';
  }

  saveArtifact(runId: string, kind: 'plan', artifact: unknown): TestPlanArtifact;
  saveArtifact(runId: string, kind: 'generation', artifact: unknown): GenerationArtifact;
  saveArtifact(runId: string, kind: 'review', artifact: unknown): ReviewArtifact;
  saveArtifact(runId: string, kind: 'triage', artifact: unknown): TriageArtifact;
  saveArtifact(runId: string, kind: 'signoff', artifact: unknown): SignoffArtifact;
  saveArtifact(runId: string, kind: ArtifactKind, artifact: unknown): unknown {
    const parsed = parseArtifact(kind, artifact);
    const dir = this.runDir(runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${kind}.json`), JSON.stringify(parsed, null, 2), 'utf8');
    return parsed;
  }

  loadArtifact<T = unknown>(runId: string, kind: ArtifactKind): T | null {
    const file = join(this.runDir(runId), `${kind}.json`);
    if (!existsSync(file)) return null;
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    return parseArtifact(kind, raw) as T;
  }

  private saveRun(record: WorkflowRunRecord): void {
    const dir = this.runDir(record.runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'state.json'), JSON.stringify(record, null, 2), 'utf8');
  }

  private runDir(runId: string): string {
    return join(this.runsRoot, runId);
  }
}

function parseArtifact(kind: ArtifactKind, raw: unknown): unknown {
  switch (kind) {
    case 'plan':
      return TestPlanArtifactSchema.parse(raw);
    case 'generation':
      return GenerationArtifactSchema.parse(raw);
    case 'review':
      return ReviewArtifactSchema.parse(raw);
    case 'triage':
      return TriageArtifactSchema.parse(raw);
    case 'signoff':
      return SignoffArtifactSchema.parse(raw);
  }
}
