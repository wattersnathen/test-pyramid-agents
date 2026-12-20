import { describe, expect, it } from 'vitest';
import { KnowledgeGraphService, SqliteKnowledgeGraphStore } from './index.js';

describe('@tpa/kg (SqliteKnowledgeGraphStore + KnowledgeGraphService)', () => {
  it('supports all 8 narrow KG operations, multi-hop impact tracing, and confidence decay', async () => {
    const store = new SqliteKnowledgeGraphStore(':memory:');
    await store.init();
    const svc = new KnowledgeGraphService(store);

    try {
      await store.upsertNodes([
        {
          id: 'endpoint:POST:/orders',
          kind: 'Endpoint',
          name: 'POST /orders',
          summary: 'Create a checkout order with optional promo discount',
          domain: 'checkout',
          sourceIngestor: 'openapi'
        },
        {
          id: 'test:unit:pricing',
          kind: 'TestCase',
          name: 'calculates percentage promo discount',
          summary: 'Unit test verifying promo code calculation',
          filePath: 'backend-go/pricing/pricing_test.go',
          layer: 'unit',
          domain: 'checkout',
          sourceIngestor: 'test-suite-ast'
        },
        {
          id: 'helper:seedOrder',
          kind: 'Helper',
          name: 'seedOrderFixture',
          summary: 'Creates a deterministic order via API',
          filePath: 'web/tests/helpers/seed.ts',
          sourceIngestor: 'test-suite-ast'
        },
        {
          id: 'vector:promo-vip20',
          kind: 'TestVector',
          name: 'VIP20 Promo Code',
          summary: 'Applies 20% discount for VIP persona',
          domain: 'checkout',
          metadata: { code: 'VIP20', percent: 20, tags: ['promo', 'vip'] },
          sourceIngestor: 'golden-yaml'
        },
        {
          id: 'seed:orders',
          kind: 'ApiSeedingRecipe',
          name: 'Seed Order Inventory',
          summary: 'POST /inventory before POST /orders',
          domain: 'checkout',
          metadata: { steps: ['POST /api/products', 'POST /api/inventory'] },
          sourceIngestor: 'golden-yaml'
        }
      ]);

      await store.upsertEdge({
        sourceId: 'test:unit:pricing',
        targetId: 'endpoint:POST:/orders',
        relation: 'COVERS_ENDPOINT'
      });

      await store.upsertChunk({
        id: 'chunk:1',
        nodeId: 'endpoint:POST:/orders',
        headingPath: 'Checkout > Discounts',
        content: 'VIP20 promo code applies a 20 percent discount on eligible cart subtotals.',
        contentHash: 'abc123'
      });

      // 1. queryContext
      const ctx = await svc.queryContext({ query: 'promo discount' });
      expect(ctx.entities.length).toBeGreaterThan(0);
      expect(ctx.docChunks.length).toBeGreaterThan(0);

      // 2. getTestInventory
      const inv = await svc.getTestInventory({ layer: 'unit' });
      expect(inv.tests.some((t) => t.id === 'test:unit:pricing')).toBe(true);
      expect(inv.pyramidCounts.unit).toBe(1);

      // 3. lookupTestVector
      const vec = await svc.lookupTestVector({ domain: 'checkout', tags: ['vip'] });
      expect(vec.count).toBe(1);
      expect(vec.vectors[0]?.name).toBe('VIP20 Promo Code');

      // 4. lookupApiSeeding
      const seeding = await svc.lookupApiSeeding({ endpoint: 'orders' });
      expect(seeding.recipes.length).toBeGreaterThan(0);

      // 5. traceImpact
      const impact = await svc.traceImpact({ endpoints: ['POST /orders'], depth: 2 });
      expect(impact.impactedTests.some((t) => t.id === 'test:unit:pricing')).toBe(true);
      expect(impact.missingLowerLayers).toContain('contract');

      // 6 & 8. recordObservation + findSimilarFailures
      const obs1 = await svc.recordObservation({
        kind: 'flake',
        fingerprint: 'playwright:timeout:checkout-submit',
        summary: 'Checkout button occasionally delayed during cold Go start',
        evidence: { file: 'checkout-journey.spec.ts' }
      });
      const obs2 = await svc.recordObservation({
        kind: 'flake',
        fingerprint: 'playwright:timeout:checkout-submit',
        summary: 'Checkout button occasionally delayed during cold Go start'
      });
      expect(obs2.occurrences).toBe(2);
      expect(obs2.observationId).toBe(obs1.observationId);

      const similar = await svc.findSimilarFailures({
        errorMessage: 'Checkout button delayed',
        fingerprint: 'playwright:timeout:checkout-submit'
      });
      expect(similar.matchingObservations).toHaveLength(1);

      // 7. upsertFact + confidence decay
      const fact = await svc.upsertFact({
        kind: 'DomainFact',
        name: 'Legacy Tax Rounding Quirk',
        summary: 'CA tax rounds half-up to nearest cent',
        confidence: 0.5
      });
      expect(fact.upsertedNodeId).toMatch(/^fact:domainfact:/);

      const future = new Date(Date.now() + 250 * 86_400_000);
      const decay = await store.applyConfidenceDecay({
        halfLifeDays: 90,
        pruneBelowConfidence: 0.2,
        now: future
      });
      expect(decay.prunedNodes).toBe(1);
      expect(await store.getNode(fact.upsertedNodeId)).toBeNull();
    } finally {
      await store.close();
    }
  });
});
