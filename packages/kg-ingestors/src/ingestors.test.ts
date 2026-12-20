import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TpaConfigSchema } from '@tpa/core';
import { createEmbeddingProvider, KnowledgeGraphService, SqliteKnowledgeGraphStore } from '@tpa/kg';
import { createDefaultIngestors, IncrementalIngestionRunner } from './index.js';

describe('@tpa/kg-ingestors', () => {
  it('ingests OpenAPI, TS+Go test AST, Golden YAML seeds, and Markdown docs incrementally', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tpa-ingestors-'));
    const store = new SqliteKnowledgeGraphStore(':memory:');
    await store.init();

    try {
      mkdirSync(join(dir, 'kg-seeds'), { recursive: true });
      mkdirSync(join(dir, 'docs'), { recursive: true });
      mkdirSync(join(dir, 'web/tests/unit'), { recursive: true });
      mkdirSync(join(dir, 'backend-go/pricing'), { recursive: true });
      mkdirSync(join(dir, 'service-py/tests/unit'), { recursive: true });

      writeFileSync(
        join(dir, 'openapi.yaml'),
        `openapi: 3.1.0
info:
  title: Demo
  version: 1.0.0
paths:
  /api/orders:
    post:
      summary: Create order
      tags: [checkout]
      responses:
        '201':
          description: Created
        '400':
          description: Invalid promo code
components:
  schemas:
    OrderRequest:
      type: object
      required: [items]
      properties:
        items:
          type: array
`
      );

      writeFileSync(
        join(dir, 'kg-seeds/checkout.yaml'),
        `seedVersion: "1.0"
domain: checkout
status: verified
testVectors:
  - id: vip-discount
    name: VIP20 discount vector
    summary: 20% off for VIP members
    tags: [promo, vip]
    inputs: { code: VIP20, subtotalCents: 10000 }
    expected: { totalCents: 8000 }
    recommendedLayer: unit
`
      );

      writeFileSync(
        join(dir, 'web/tests/unit/cart.test.ts'),
        `import { describe, it, expect } from 'vitest';
export function buildCartFixture() { return { items: [] }; }
describe('Cart', () => {
  it('calculates subtotal', () => {
    expect(1 + 1).toBe(2);
  });
});
`
      );

      writeFileSync(
        join(dir, 'backend-go/pricing/pricing_test.go'),
        `package pricing

import "testing"

func TestApplyDiscount(t *testing.T) {
	t.Run("applies VIP20", func(t *testing.T) {
		if 100-20 != 80 {
			t.Fatal("math broken")
		}
	})
}
`
      );

      writeFileSync(
        join(dir, 'service-py/tests/unit/test_discounts.py'),
        `import pytest

@pytest.fixture
def sample_cart():
    return {"subtotal": 10000}

def test_vip20_python(sample_cart):
    assert sample_cart["subtotal"] * 0.8 == 8000
`
      );

      writeFileSync(
        join(dir, 'docs/checkout.md'),
        `# Checkout Spec

## Promo Codes

Submitting \`POST /api/orders\` with code \`VIP20\` deducts 20% before tax.
`
      );

      const config = TpaConfigSchema.parse({});
      const embeddings = createEmbeddingProvider(config.models.embeddings);
      const runner = new IncrementalIngestionRunner(store, embeddings, createDefaultIngestors());

      const first = await runner.run({ projectRoot: dir, config });
      expect(first.ingestedFiles).toBe(6);
      expect(first.nodesUpserted).toBeGreaterThanOrEqual(10);
      expect(first.chunksUpserted).toBeGreaterThanOrEqual(1);

      // Second run skips all unchanged files deterministically via content hash
      const second = await runner.run({ projectRoot: dir, config });
      expect(second.ingestedFiles).toBe(0);
      expect(second.skippedUnchanged).toBe(6);

      const svc = new KnowledgeGraphService(store);
      const inv = await svc.getTestInventory({});
      expect(inv.tests.length).toBeGreaterThanOrEqual(4);
      expect(inv.reusableHelpersAndFixtures.some((h) => h.name === 'sample_cart')).toBe(true);
      const vec = await svc.lookupTestVector({ domain: 'checkout', tags: ['vip'] });
      expect(vec.count).toBe(1);
    } finally {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
