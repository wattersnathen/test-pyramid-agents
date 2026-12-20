import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT_CODE_AWAITING_CHECKPOINT, TpaConfigSchema } from '@tpa/core';
import { SqliteKnowledgeGraphStore } from '@tpa/kg';
import { createToolRuntimeContext } from '@tpa/mcp-server';
import { TestPyramidOrchestrator } from './index.js';

describe('@tpa/runtime (Headless Orchestrator with OpenAI/LiteLLM mock transport)', () => {
  it('runs state machine with role-based models, schema repair, read-only reviewer, and checkpoint pause/resume', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tpa-runtime-'));
    writeFileSync(join(dir, 'spec.md'), '# Checkout Promo\nApply VIP20 discount in pricing unit tests.');

    const modelsSeen: string[] = [];
    let reviewerToolsSeen: string[] = [];
    let plannerAttempts = 0;

    const mockFetch: typeof fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
        tools?: Array<{ function: { name: string } }>;
      };
      modelsSeen.push(payload.model);
      const sys = payload.messages[0]?.content ?? '';
      const now = new Date().toISOString();

      let content = '{}';
      if (sys.includes('test-planner')) {
        plannerAttempts += 1;
        // First attempt returns invalid JSON to verify automatic schema repair for smaller models (e.g. Qwen)
        if (plannerAttempts === 1) {
          content = '{"schemaVersion": "1.0", "badField": true}';
        } else {
          content = JSON.stringify({
            schemaVersion: '1.0',
            runId: 'demo-run',
            featureSummary: 'VIP20 promo calculation',
            sourceRef: 'spec.md',
            clarificationQuestions: [],
            antiPatternWarnings: ['Do not test promo arithmetic via Playwright E2E'],
            scenarios: [
              {
                id: 'S1',
                title: 'VIP20 deducts 20%',
                layer: 'unit',
                runnerId: 'go-backend',
                targetFile: 'pricing/pricing_test.go',
                layerJustification: 'Pure arithmetic discount rule with zero network/DB I/O.',
                acceptanceCriteria: ['10000 cents with VIP20 equals 8000 cents']
              }
            ],
            plannedCounts: { unit: 1, integration: 0, contract: 0, e2e: 0 },
            createdAt: now
          });
        }
      } else if (sys.includes('test-generator')) {
        content = JSON.stringify({
          schemaVersion: '1.0',
          runId: 'demo-run',
          iteration: 1,
          files: [
            {
              path: 'pricing/pricing_test.go',
              action: 'updated',
              layer: 'unit',
              scenarioIds: ['S1'],
              reusedHelpers: []
            }
          ],
          newHelpersCreated: [],
          commandsExecuted: [],
          notes: 'Updated unit test',
          createdAt: now
        });
      } else if (sys.includes('test-reviewer')) {
        reviewerToolsSeen = (payload.tools ?? []).map((t) => t.function.name);
        content = JSON.stringify({
          schemaVersion: '1.0',
          runId: 'demo-run',
          iteration: 1,
          verdict: 'pass',
          deterministicGatesPassed: true,
          pyramidBalancePassed: true,
          findings: [],
          summary: 'All gates and pyramid allocation passed.',
          createdAt: now
        });
      } else if (sys.includes('test-signoff')) {
        content = JSON.stringify({
          schemaVersion: '1.0',
          runId: 'demo-run',
          verdict: 'ready_for_pr',
          changedFilesCount: 1,
          pyramidDistribution: { unit: 1, integration: 0, contract: 0, e2e: 0 },
          pyramidBalancePassed: true,
          prSummaryMarkdown: '## Pyramid Signoff\n- Unit: 1\nReady for PR.',
          createdAt: now
        });
      }

      return new Response(
        JSON.stringify({
          model: payload.model,
          choices: [{ message: { role: 'assistant', content } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const store = new SqliteKnowledgeGraphStore(':memory:');
    const config = TpaConfigSchema.parse({
      models: {
        planner: { baseUrl: 'http://mock-litellm.local/v1', model: 'qwen-planner' },
        coder: { baseUrl: 'http://mock-litellm.local/v1', model: 'qwen-coder' },
        advisor: { baseUrl: 'http://mock-litellm.local/v1', model: 'qwen-advisor' }
      }
    });
    const ctx = await createToolRuntimeContext(dir, config, store);
    const orchestrator = new TestPyramidOrchestrator();

    try {
      // 1. Starts planning, repairs bad JSON, and pauses at plan_approval with exit code 20
      const paused = await orchestrator.run({
        projectRoot: dir,
        config,
        specRef: 'spec.md',
        runId: 'demo-run',
        interactive: false,
        skipTestExecution: true,
        ctx,
        fetchImpl: mockFetch
      });
      expect(paused.exitCode).toBe(EXIT_CODE_AWAITING_CHECKPOINT);
      expect(paused.pausedAtCheckpoint).toBe('plan_approval');
      expect(plannerAttempts).toBe(2);

      // 2. Human approves plan -> runs generator, reviewer (read-only), signoff -> pauses at signoff_approval
      ctx.workflow.resolveCheckpoint('demo-run', 'plan_approval', 'approved');
      const atSignoff = await orchestrator.run({
        projectRoot: dir,
        config,
        specRef: 'spec.md',
        runId: 'demo-run',
        interactive: false,
        skipTestExecution: true,
        ctx,
        fetchImpl: mockFetch
      });
      expect(atSignoff.exitCode).toBe(EXIT_CODE_AWAITING_CHECKPOINT);
      expect(atSignoff.pausedAtCheckpoint).toBe('signoff_approval');
      expect(reviewerToolsSeen).not.toContain('fs_write_file');
      expect(reviewerToolsSeen).not.toContain('fs_patch_file');
      expect(modelsSeen).toContain('qwen-planner');
      expect(modelsSeen).toContain('qwen-coder');
      expect(modelsSeen).toContain('qwen-advisor');

      // 3. Human approves signoff -> completed with exit code 0
      ctx.workflow.resolveCheckpoint('demo-run', 'signoff_approval', 'approved');
      const done = await orchestrator.run({
        projectRoot: dir,
        config,
        specRef: 'spec.md',
        runId: 'demo-run',
        interactive: false,
        skipTestExecution: true,
        ctx,
        fetchImpl: mockFetch
      });
      expect(done.exitCode).toBe(0);
      expect(done.run.state).toBe('completed');
    } finally {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
