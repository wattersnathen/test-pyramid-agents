import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';
import { startOrderFlowGoServer, type StartedGoServer } from '../helpers/server';

interface OpenApiDoc {
  components: {
    schemas: Record<string, { required?: string[] }>;
  };
}

let server: StartedGoServer;
let spec: OpenApiDoc;

describe('OrderFlow OpenAPI 3.1 Contract Tests (Layer 3)', () => {
  beforeAll(async () => {
    spec = YAML.parse(readFileSync(resolve(__dirname, '../../../openapi.yaml'), 'utf8')) as OpenApiDoc;
    server = await startOrderFlowGoServer(18085);
  });

  afterAll(() => {
    server?.stop();
  });

  it('POST /api/orders 201 response satisfies OrderResponse OpenAPI contract', async () => {
    const res = await fetch(`${server.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        region: 'US-CA',
        promoCode: 'VIP20',
        items: [{ sku: 'SKU-KB-01', quantity: 1 }]
      })
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    for (const reqField of spec.components.schemas.OrderResponse?.required ?? []) {
      expect(body).toHaveProperty(reqField);
    }
    expect(body.totalCents).toBe(8660);
  });

  it('POST /api/orders 400 error satisfies ErrorResponse contract for unknown promo code', async () => {
    const res = await fetch(`${server.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        region: 'US-CA',
        promoCode: 'EXPIRED99',
        items: [{ sku: 'SKU-KB-01', quantity: 1 }]
      })
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    for (const reqField of spec.components.schemas.ErrorResponse?.required ?? []) {
      expect(body).toHaveProperty(reqField);
    }
    expect(body.code).toBe('INVALID_PROMO');
  });
});
