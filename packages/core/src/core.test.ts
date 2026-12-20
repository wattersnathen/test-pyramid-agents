import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  byteLength,
  enforceByteBudget,
  evaluatePyramidBalance,
  PyramidPolicySchema,
  TestPlanArtifactSchema,
  WorkflowStore
} from './index.js';

describe('@tpa/core', () => {
  it('enforces < 4 KB response budget deterministically on huge payloads', () => {
    const huge = {
      items: Array.from({ length: 120 }, (_, i) => ({
        id: `test-${i}`,
        message: 'A'.repeat(250),
        stack: 'Error: boom\n    at foo.ts:10:2\n'.repeat(10)
      }))
    };

    const res = enforceByteBudget(huge, { maxBytes: 3800, hint: 'Use limit=5' });
    expect(byteLength(res.serialized)).toBeLessThanOrEqual(3800);
    expect(res._budget.truncated).toBe(true);
    expect(res._budget.omittedCount).toBeGreaterThan(0);
    expect(res._budget.hint).toBe('Use limit=5');
  });

  it('evaluates healthy vs inverted testing pyramids', () => {
    const policy = PyramidPolicySchema.parse({});
    const healthy = evaluatePyramidBalance({ unit: 20, integration: 8, contract: 4, e2e: 2 }, policy);
    expect(healthy.passed).toBe(true);
    expect(healthy.shape).toBe('healthy_pyramid');

    const inverted = evaluatePyramidBalance({ unit: 1, integration: 1, contract: 1, e2e: 7 }, policy);
    expect(inverted.passed).toBe(false);
    expect(inverted.shape).toBe('inverted_ice_cream_cone');
    expect(inverted.violations.length).toBeGreaterThan(0);
  });

  it('enforces state machine transitions, loop caps, Zod artifacts, and human checkpoints', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tpa-core-'));
    try {
      const store = new WorkflowStore(dir);
      const run = store.createRun({ specRef: 'docs/checkout.md', maxReviewLoops: 1 });
      expect(run.state).toBe('planning');

      const plan = store.saveArtifact(run.runId, 'plan', {
        schemaVersion: '1.0',
        runId: run.runId,
        featureSummary: 'Discount codes',
        sourceRef: 'docs/checkout.md',
        scenarios: [
          {
            id: 'S1',
            title: 'Apply percentage promo code',
            layer: 'unit',
            runnerId: 'go-backend',
            targetFile: 'pricing/pricing_test.go',
            layerJustification: 'Pure arithmetic discount rule with zero I/O.',
            acceptanceCriteria: ['10% promo subtracts 10% from subtotal']
          }
        ],
        plannedCounts: { unit: 1, integration: 0, contract: 0, e2e: 0 },
        createdAt: new Date().toISOString()
      });
      expect(TestPlanArtifactSchema.parse(plan).scenarios).toHaveLength(1);

      store.transition(run.runId, 'awaiting_plan_approval', 'Plan ready');
      expect(store.isCheckpointApproved(run.runId, 'plan_approval')).toBe(false);

      const resumed = store.resolveCheckpoint(run.runId, 'plan_approval', 'approved', 'LGTM');
      expect(resumed.state).toBe('generating');
      expect(store.isCheckpointApproved(run.runId, 'plan_approval')).toBe(true);

      store.transition(run.runId, 'reviewing', 'Generated tests');
      store.transition(run.runId, 'generating', 'Fix lint issue (loop 1)');
      store.transition(run.runId, 'reviewing', 'Regenerated');
      expect(() => store.transition(run.runId, 'generating', 'Loop 2 exceeds cap')).toThrow(
        /Review loop cap reached/
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
