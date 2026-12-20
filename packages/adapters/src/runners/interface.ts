import type { PyramidLayer, RunnerConfig } from '@tpa/core';
import type { CompactReportSummary, CtrfReport } from '../reports/ctrf.js';

export interface RunTestsOptions {
  projectRoot: string;
  layer?: PyramidLayer;
  targetPaths?: string[];
  grep?: string;
  timeoutMs?: number;
}

export interface NormalizedRunResult {
  runnerId: string;
  adapter: string;
  exitCode: number;
  command: string;
  ctrf: CtrfReport;
  summary: CompactReportSummary;
  rawErrorTail?: string;
}

export interface TestRunnerAdapter {
  readonly id: string;
  readonly adapterName: string;
  readonly supportedLayers: PyramidLayer[];
  run(options: RunTestsOptions): Promise<NormalizedRunResult>;
}

export function classifyPathLayer(
  filePath: string,
  config: RunnerConfig,
  fallback: PyramidLayer
): PyramidLayer {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const patterns = config.layerPathPatterns;
  if (patterns) {
    for (const layer of ['e2e', 'contract', 'integration', 'unit'] as PyramidLayer[]) {
      const list = patterns[layer];
      if (list?.some((p) => normalized.includes(p.toLowerCase()))) return layer;
    }
  }
  if (normalized.includes('/e2e/') || normalized.endsWith('.e2e.spec.ts')) return 'e2e';
  if (normalized.includes('/contract/') || normalized.includes('openapi')) return 'contract';
  if (
    normalized.includes('/integration/') ||
    normalized.includes('/component/') ||
    normalized.includes('/httpapi/')
  ) {
    return 'integration';
  }
  if (normalized.includes('/unit/')) return 'unit';
  return fallback;
}
