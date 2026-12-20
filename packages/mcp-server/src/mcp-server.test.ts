import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TpaConfigSchema } from '@tpa/core';
import { SqliteKnowledgeGraphStore } from '@tpa/kg';
import {
  buildKgMcpServer,
  buildOpsMcpServer,
  createKgTools,
  createOpsTools,
  createToolRuntimeContext,
  invokeBudgetedTool
} from './index.js';

describe('@tpa/mcp-server', () => {
  it('registers all 8 KG tools + ops tools and enforces <4KB responses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tpa-mcp-'));
    const store = new SqliteKnowledgeGraphStore(':memory:');
    const config = TpaConfigSchema.parse({});
    const ctx = await createToolRuntimeContext(dir, config, store);

    try {
      const kgTools = createKgTools(ctx);
      const opsTools = createOpsTools(ctx);

      expect(kgTools.map((t) => t.name)).toEqual([
        'kg_query_context',
        'kg_get_test_inventory',
        'kg_lookup_test_vector',
        'kg_lookup_api_seeding',
        'kg_trace_impact',
        'kg_find_similar_failures',
        'kg_upsert_fact',
        'kg_record_observation'
      ]);
      expect(opsTools.some((t) => t.name === 'ops_run_gates')).toBe(true);
      expect(opsTools.some((t) => t.name === 'ops_issue_create_approved')).toBe(true);

      // Verify MCP server construction succeeds without error
      expect(buildKgMcpServer(ctx)).toBeDefined();
      expect(buildOpsMcpServer(ctx)).toBeDefined();

      // Seed many facts and confirm kg_query_context stays < 3800 bytes
      const upsert = kgTools.find((t) => t.name === 'kg_upsert_fact')!;
      for (let i = 0; i < 20; i++) {
        await invokeBudgetedTool(upsert, {
          kind: 'DomainFact',
          name: `Checkout rule ${i}`,
          summary: `Checkout validation detail ${'X'.repeat(220)}`
        });
      }

      const queryTool = kgTools.find((t) => t.name === 'kg_query_context')!;
      const res = await invokeBudgetedTool(queryTool, { query: 'Checkout', limit: 20 });
      expect(res.bytes).toBeLessThanOrEqual(3800);
    } finally {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
