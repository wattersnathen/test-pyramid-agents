import { z } from 'zod';

export const PYRAMID_LAYERS = ['unit', 'integration', 'contract', 'e2e'] as const;

export const PyramidLayerSchema = z.enum(PYRAMID_LAYERS);
export type PyramidLayer = z.infer<typeof PyramidLayerSchema>;

export const PYRAMID_LAYER_RANK: Record<PyramidLayer, number> = {
  unit: 1,
  integration: 2,
  contract: 3,
  e2e: 4
};

export const PYRAMID_LAYER_GUIDANCE: Record<PyramidLayer, string> = {
  unit: 'Pure business logic, edge cases, state transitions, validation rules, formatters (fast, deterministic, zero I/O).',
  integration: 'DB queries, service boundaries, HTTP handlers with stores, isolated UI components, message consumers.',
  contract: 'OpenAPI/GraphQL/event schema contracts, HTTP status & error payload compatibility, backwards compatibility.',
  e2e: 'Thin top layer reserved strictly for high-value cross-system user journeys.'
};

export const PyramidCountsSchema = z.object({
  unit: z.number().int().nonnegative(),
  integration: z.number().int().nonnegative(),
  contract: z.number().int().nonnegative(),
  e2e: z.number().int().nonnegative()
});
export type PyramidCounts = z.infer<typeof PyramidCountsSchema>;

export const PyramidPolicySchema = z.object({
  maxE2eShare: z.number().min(0).max(1).default(0.15),
  minUnitPlusIntegrationShare: z.number().min(0).max(1).default(0.65),
  requireE2eJustification: z.boolean().default(true),
  enforceOnGates: z.boolean().default(true)
});
export type PyramidPolicy = z.infer<typeof PyramidPolicySchema>;

export interface PyramidEvaluation {
  total: number;
  counts: PyramidCounts;
  shares: Record<PyramidLayer, number>;
  shape: 'healthy_pyramid' | 'trophy' | 'inverted_ice_cream_cone' | 'empty';
  violations: string[];
  warnings: string[];
  passed: boolean;
}

export function evaluatePyramidBalance(
  counts: PyramidCounts,
  policy: PyramidPolicy
): PyramidEvaluation {
  const total = counts.unit + counts.integration + counts.contract + counts.e2e;
  if (total === 0) {
    return {
      total: 0,
      counts,
      shares: { unit: 0, integration: 0, contract: 0, e2e: 0 },
      shape: 'empty',
      violations: [],
      warnings: ['No tests found across any pyramid layer.'],
      passed: true
    };
  }

  const shares: Record<PyramidLayer, number> = {
    unit: round3(counts.unit / total),
    integration: round3(counts.integration / total),
    contract: round3(counts.contract / total),
    e2e: round3(counts.e2e / total)
  };

  const lowerShare = round3((counts.unit + counts.integration) / total);
  const violations: string[] = [];
  const warnings: string[] = [];

  // Only enforce strict share caps once suite has enough tests (>= 5) to avoid noisy false positives on tiny demos
  if (total >= 5) {
    if (shares.e2e > policy.maxE2eShare) {
      violations.push(
        `E2E share is ${(shares.e2e * 100).toFixed(1)}% (${counts.e2e}/${total}), exceeding maxE2eShare ${(policy.maxE2eShare * 100).toFixed(1)}%. Push scenarios down to unit/integration/contract.`
      );
    }
    if (lowerShare < policy.minUnitPlusIntegrationShare) {
      violations.push(
        `Unit+Integration share is ${(lowerShare * 100).toFixed(1)}% (${counts.unit + counts.integration}/${total}), below minUnitPlusIntegrationShare ${(policy.minUnitPlusIntegrationShare * 100).toFixed(1)}%.`
      );
    }
  } else if (counts.e2e > counts.unit + counts.integration) {
    warnings.push(
      `Small suite (${total} tests) is top-heavy with E2E (${counts.e2e}). Add lower-layer tests as you expand.`
    );
  }

  let shape: PyramidEvaluation['shape'] = 'healthy_pyramid';
  if (counts.e2e > counts.unit && counts.e2e >= counts.integration) {
    shape = 'inverted_ice_cream_cone';
  } else if (counts.integration > counts.unit && shares.e2e <= policy.maxE2eShare) {
    shape = 'trophy';
  }

  return {
    total,
    counts,
    shares,
    shape,
    violations,
    warnings,
    passed: policy.enforceOnGates ? violations.length === 0 : true
  };
}

export function formatPyramidAscii(counts: PyramidCounts): string {
  const total = counts.unit + counts.integration + counts.contract + counts.e2e;
  const pct = (n: number) => (total === 0 ? '0%' : `${Math.round((n / total) * 100)}%`);
  return [
    `        /\\        E2E         : ${counts.e2e} (${pct(counts.e2e)})`,
    `       /  \\       Contract    : ${counts.contract} (${pct(counts.contract)})`,
    `      /----\\      Integration : ${counts.integration} (${pct(counts.integration)})`,
    `     /______\\     Unit        : ${counts.unit} (${pct(counts.unit)})`,
    `    Total: ${total}`
  ].join('\n');
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
