import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  EXIT_CODE_AWAITING_CHECKPOINT,
  GenerationArtifactSchema,
  ReviewArtifactSchema,
  SignoffArtifactSchema,
  TestPlanArtifactSchema,
  TriageArtifactSchema,
  type CheckpointName,
  type GenerationArtifact,
  type ReviewArtifact,
  type SignoffArtifact,
  type TestPlanArtifact,
  type TpaConfig,
  type TriageArtifact,
  type WorkflowRunRecord
} from '@tpa/core';
import { createRunnerAdapter, mergeCtrfReports, summarizeCtrfReport } from '@tpa/adapters';
import {
  createKgTools,
  createOpsTools,
  createToolRuntimeContext,
  type ToolRuntimeContext
} from '@tpa/mcp-server';
import { RoleModelRouterClient } from './llm-client.js';
import { createWorkspaceTools } from './workspace-tools.js';
import { runAgentStep } from './agent-runner.js';

export interface OrchestratorRunOptions {
  projectRoot: string;
  config: TpaConfig;
  specRef: string;
  runId?: string;
  interactive?: boolean;
  autoApprovePlan?: boolean;
  skipTestExecution?: boolean;
  ctx?: ToolRuntimeContext;
  fetchImpl?: typeof fetch;
}

export interface OrchestratorResult {
  run: WorkflowRunRecord;
  exitCode: number;
  pausedAtCheckpoint?: CheckpointName;
  plan?: TestPlanArtifact | null;
  generation?: GenerationArtifact | null;
  review?: ReviewArtifact | null;
  triage?: TriageArtifact | null;
  signoff?: SignoffArtifact | null;
}

export class TestPyramidOrchestrator {
  async run(options: OrchestratorRunOptions): Promise<OrchestratorResult> {
    const ownedCtx = !options.ctx;
    const ctx =
      options.ctx ?? (await createToolRuntimeContext(options.projectRoot, options.config));
    const client = new RoleModelRouterClient(options.config, options.fetchImpl);
    const allTools = [
      ...createKgTools(ctx),
      ...createOpsTools(ctx),
      ...createWorkspaceTools(options.projectRoot)
    ];

    try {
      let run: WorkflowRunRecord;
      if (options.runId) {
        try {
          run = ctx.workflow.getRun(options.runId);
        } catch {
          run = ctx.workflow.createRun({
            specRef: options.specRef,
            runId: options.runId,
            maxReviewLoops: options.config.limits.maxReviewLoops,
            maxTriageLoops: options.config.limits.maxTriageLoops
          });
        }
      } else {
        run = ctx.workflow.createRun({
          specRef: options.specRef,
          maxReviewLoops: options.config.limits.maxReviewLoops,
          maxTriageLoops: options.config.limits.maxTriageLoops
        });
      }

      const specContent = readSpecIfLocal(options.projectRoot, run.specRef);

      while (run.state !== 'completed' && run.state !== 'failed') {
        if (run.state === 'planning') {
          const step = await runAgentStep({
            role: 'test-planner',
            userPrompt: [
              `Run ID: ${run.runId}`,
              `Spec reference: ${run.specRef}`,
              specContent ? `Spec content:\n${specContent.slice(0, 4000)}` : '',
              'Produce a pyramid-allocated TestPlanArtifact JSON pushing tests as far down the pyramid as possible.'
            ].join('\n\n'),
            outputSchema: TestPlanArtifactSchema,
            tools: allTools,
            client,
            config: options.config
          });
          ctx.workflow.saveArtifact(run.runId, 'plan', step.output);

          if (options.autoApprovePlan) {
            run = ctx.workflow.transition(run.runId, 'generating', 'Plan auto-approved via flag');
          } else {
            run = ctx.workflow.transition(
              run.runId,
              'awaiting_plan_approval',
              'Plan ready for human review'
            );
          }
          continue;
        }

        if (run.state === 'awaiting_plan_approval') {
          const decision = await this.handleCheckpoint(run, 'plan_approval', options.interactive);
          if (!decision) {
            return this.buildResult(ctx, run, EXIT_CODE_AWAITING_CHECKPOINT, 'plan_approval');
          }
          run = ctx.workflow.resolveCheckpoint(
            run.runId,
            'plan_approval',
            decision.decision,
            decision.note
          );
          continue;
        }

        if (run.state === 'generating') {
          const plan = ctx.workflow.loadArtifact<TestPlanArtifact>(run.runId, 'plan');
          const lastReview = ctx.workflow.loadArtifact<ReviewArtifact>(run.runId, 'review');
          const lastTriage = ctx.workflow.loadArtifact<TriageArtifact>(run.runId, 'triage');
          const iteration = run.reviewLoops + run.triageLoops + 1;

          const step = await runAgentStep({
            role: 'test-generator',
            userPrompt: [
              `Run ID: ${run.runId}, Iteration: ${iteration}`,
              `Approved TestPlanArtifact:\n${JSON.stringify(plan)}`,
              lastReview ? `Previous ReviewArtifact findings:\n${JSON.stringify(lastReview.findings)}` : '',
              lastTriage ? `Previous TriageArtifact directives:\n${JSON.stringify(lastTriage.clusters)}` : '',
              'Implement/update the tests and helpers, then emit GenerationArtifact JSON.'
            ]
              .filter(Boolean)
              .join('\n\n'),
            outputSchema: GenerationArtifactSchema,
            tools: allTools,
            client,
            config: options.config
          });
          ctx.workflow.saveArtifact(run.runId, 'generation', step.output);
          run = ctx.workflow.transition(run.runId, 'reviewing', 'Generation complete');
          continue;
        }

        if (run.state === 'reviewing') {
          const plan = ctx.workflow.loadArtifact<TestPlanArtifact>(run.runId, 'plan');
          const gen = ctx.workflow.loadArtifact<GenerationArtifact>(run.runId, 'generation');
          const iteration = run.reviewLoops + 1;

          const step = await runAgentStep({
            role: 'test-reviewer',
            userPrompt: [
              `Run ID: ${run.runId}, Review Iteration: ${iteration}`,
              `TestPlanArtifact:\n${JSON.stringify(plan)}`,
              `GenerationArtifact:\n${JSON.stringify(gen)}`,
              'Run deterministic quality gates first (ops_run_gates, ops_check_pyramid_balance), then perform semantic review and emit ReviewArtifact JSON.'
            ].join('\n\n'),
            outputSchema: ReviewArtifactSchema,
            tools: allTools,
            client,
            config: options.config
          });
          ctx.workflow.saveArtifact(run.runId, 'review', step.output);

          if (step.output.verdict === 'pass' && step.output.deterministicGatesPassed) {
            run = ctx.workflow.transition(run.runId, 'executing', 'Review and gates passed');
          } else if (run.reviewLoops < run.maxReviewLoops) {
            run = ctx.workflow.transition(run.runId, 'generating', 'Review requested changes');
          } else {
            run = ctx.workflow.transition(
              run.runId,
              'failed',
              `Exceeded maxReviewLoops (${run.maxReviewLoops})`
            );
          }
          continue;
        }

        if (run.state === 'executing') {
          if (options.skipTestExecution || options.config.runners.length === 0) {
            run = ctx.workflow.transition(run.runId, 'signoff', 'Execution skipped/no runners configured');
            continue;
          }

          const reports = [];
          let failedCount = 0;
          for (const r of options.config.runners) {
            const adapter = createRunnerAdapter(r);
            const res = await adapter.run({ projectRoot: options.projectRoot });
            reports.push(res.ctrf);
            failedCount += res.summary.failed + (res.exitCode !== 0 && res.summary.total === 0 ? 1 : 0);
          }

          const mergedSummary = summarizeCtrfReport(mergeCtrfReports(reports));
          if (failedCount === 0) {
            run = ctx.workflow.transition(run.runId, 'signoff', `All ${mergedSummary.total} tests passed`);
          } else {
            run = ctx.workflow.transition(
              run.runId,
              'triaging',
              `${mergedSummary.failed} test failures detected`
            );
          }
          continue;
        }

        if (run.state === 'triaging') {
          const iteration = run.triageLoops + 1;
          const step = await runAgentStep({
            role: 'test-triager',
            userPrompt: [
              `Run ID: ${run.runId}, Triage Iteration: ${iteration}`,
              'Analyze failures, query kg_find_similar_failures, record flake/known_issue observations, draft bug issues (human-gated) for product regressions, and emit TriageArtifact JSON.'
            ].join('\n\n'),
            outputSchema: TriageArtifactSchema,
            tools: allTools,
            client,
            config: options.config
          });
          ctx.workflow.saveArtifact(run.runId, 'triage', step.output);

          if (step.output.nextAction === 'route_to_generator' && run.triageLoops < run.maxTriageLoops) {
            run = ctx.workflow.transition(run.runId, 'generating', 'Triaged as test/fixture bug');
          } else if (step.output.nextAction === 'await_bug_approval' || (step.output.bugDrafts?.length ?? 0) > 0) {
            run = ctx.workflow.transition(
              run.runId,
              'awaiting_bug_approval',
              'Product regression bug draft awaits human approval'
            );
          } else if (step.output.nextAction === 'proceed_to_signoff') {
            run = ctx.workflow.transition(run.runId, 'signoff', 'Triaged non-blocking flakes');
          } else {
            run = ctx.workflow.transition(run.runId, 'failed', 'Escalated from triage');
          }
          continue;
        }

        if (run.state === 'awaiting_bug_approval') {
          const decision = await this.handleCheckpoint(
            run,
            'bug_issue_approval',
            options.interactive
          );
          if (!decision) {
            return this.buildResult(ctx, run, EXIT_CODE_AWAITING_CHECKPOINT, 'bug_issue_approval');
          }
          run = ctx.workflow.resolveCheckpoint(
            run.runId,
            'bug_issue_approval',
            decision.decision,
            decision.note
          );
          continue;
        }

        if (run.state === 'signoff') {
          const step = await runAgentStep({
            role: 'test-signoff',
            userPrompt: [
              `Run ID: ${run.runId}`,
              'Audit diff, pyramid distribution, and quality gates. Emit SignoffArtifact JSON with PR-ready prSummaryMarkdown.'
            ].join('\n\n'),
            outputSchema: SignoffArtifactSchema,
            tools: allTools,
            client,
            config: options.config
          });
          ctx.workflow.saveArtifact(run.runId, 'signoff', step.output);

          if (step.output.verdict === 'needs_triage') {
            run = ctx.workflow.transition(run.runId, 'triaging', 'Signoff CI burn-in failure');
          } else {
            run = ctx.workflow.transition(
              run.runId,
              'awaiting_signoff_approval',
              'Signoff summary ready for human review'
            );
          }
          continue;
        }

        if (run.state === 'awaiting_signoff_approval') {
          const decision = await this.handleCheckpoint(
            run,
            'signoff_approval',
            options.interactive
          );
          if (!decision) {
            return this.buildResult(ctx, run, EXIT_CODE_AWAITING_CHECKPOINT, 'signoff_approval');
          }
          run = ctx.workflow.resolveCheckpoint(
            run.runId,
            'signoff_approval',
            decision.decision,
            decision.note
          );
        }
      }

      return this.buildResult(ctx, run, run.state === 'completed' ? 0 : 1);
    } finally {
      if (ownedCtx) await ctx.close();
    }
  }

  private async handleCheckpoint(
    run: WorkflowRunRecord,
    checkpoint: CheckpointName,
    interactive?: boolean
  ): Promise<{ decision: 'approved' | 'rejected'; note?: string } | null> {
    if (!interactive || !process.stdin.isTTY) {
      return null;
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question(
        `\n[Checkpoint: ${checkpoint}] Run ${run.runId}. Approve? (y/n): `
      );
      const approved = /^y(es)?$/i.test(answer.trim());
      return { decision: approved ? 'approved' : 'rejected' };
    } finally {
      rl.close();
    }
  }

  private buildResult(
    ctx: ToolRuntimeContext,
    run: WorkflowRunRecord,
    exitCode: number,
    pausedAtCheckpoint?: CheckpointName
  ): OrchestratorResult {
    return {
      run,
      exitCode,
      ...(pausedAtCheckpoint ? { pausedAtCheckpoint } : {}),
      plan: ctx.workflow.loadArtifact<TestPlanArtifact>(run.runId, 'plan'),
      generation: ctx.workflow.loadArtifact<GenerationArtifact>(run.runId, 'generation'),
      review: ctx.workflow.loadArtifact<ReviewArtifact>(run.runId, 'review'),
      triage: ctx.workflow.loadArtifact<TriageArtifact>(run.runId, 'triage'),
      signoff: ctx.workflow.loadArtifact<SignoffArtifact>(run.runId, 'signoff')
    };
  }
}

function readSpecIfLocal(projectRoot: string, specRef: string): string | null {
  const full = resolve(projectRoot, specRef);
  if (existsSync(full)) {
    return readFileSync(full, 'utf8');
  }
  return null;
}
