import {
  evaluatePyramidBalance,
  formatPyramidAscii,
  type PyramidCounts,
  type PyramidEvaluation,
  type PyramidPolicy
} from '@tpa/core';
import type { KnowledgeGraphStore } from '@tpa/kg';

export interface PyramidBalanceReport {
  evaluation: PyramidEvaluation;
  ascii: string;
  source: 'kg' | 'explicit';
}

export async function checkPyramidBalance(options: {
  policy: PyramidPolicy;
  store?: KnowledgeGraphStore;
  counts?: PyramidCounts;
}): Promise<PyramidBalanceReport> {
  let counts: PyramidCounts;
  let source: 'kg' | 'explicit' = 'explicit';

  if (options.counts) {
    counts = options.counts;
  } else if (options.store) {
    const stats = await options.store.getStats();
    counts = stats.testsByLayer;
    source = 'kg';
  } else {
    counts = { unit: 0, integration: 0, contract: 0, e2e: 0 };
  }

  const evaluation = evaluatePyramidBalance(counts, options.policy);
  return {
    evaluation,
    ascii: formatPyramidAscii(counts),
    source
  };
}
