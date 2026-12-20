import { createHash } from 'node:crypto';
import type { PyramidLayer } from '@tpa/core';

export type CtrfTestStatus = 'passed' | 'failed' | 'skipped' | 'pending' | 'other';

export interface CtrfTestEntry {
  name: string;
  status: CtrfTestStatus;
  duration: number;
  filePath?: string;
  suite?: string;
  layer?: PyramidLayer;
  message?: string;
  trace?: string;
  retries?: number;
  flaky?: boolean;
  artifacts?: string[];
}

export interface CtrfReport {
  results: {
    tool: {
      name: string;
      version?: string;
    };
    summary: {
      tests: number;
      passed: number;
      failed: number;
      skipped: number;
      pending: number;
      other: number;
      start: number;
      stop: number;
    };
    tests: CtrfTestEntry[];
  };
}

export interface FailureCluster {
  fingerprint: string;
  count: number;
  sampleMessage: string;
  topStackFrames: string[];
  affectedTests: Array<{
    name: string;
    filePath?: string;
    layer?: PyramidLayer;
    artifacts?: string[];
  }>;
}

export interface CompactReportSummary {
  tool: string;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  byLayer: Record<PyramidLayer, { passed: number; failed: number; skipped: number }>;
  failureClusters: FailureCluster[];
}

export function buildCtrfReport(
  toolName: string,
  tests: CtrfTestEntry[],
  startMs: number,
  stopMs: number
): CtrfReport {
  const counts = { passed: 0, failed: 0, skipped: 0, pending: 0, other: 0 };
  for (const t of tests) {
    counts[t.status] += 1;
  }
  return {
    results: {
      tool: { name: toolName },
      summary: {
        tests: tests.length,
        ...counts,
        start: startMs,
        stop: stopMs
      },
      tests
    }
  };
}

export function mergeCtrfReports(reports: CtrfReport[]): CtrfReport {
  if (reports.length === 0) {
    const now = Date.now();
    return buildCtrfReport('tpa-merged', [], now, now);
  }
  const allTests: CtrfTestEntry[] = [];
  let start = Number.MAX_SAFE_INTEGER;
  let stop = 0;
  for (const r of reports) {
    allTests.push(...r.results.tests);
    start = Math.min(start, r.results.summary.start);
    stop = Math.max(stop, r.results.summary.stop);
  }
  const toolNames = [...new Set(reports.map((r) => r.results.tool.name))].join('+');
  return buildCtrfReport(toolNames || 'tpa', allTests, start, stop);
}

export function computeFailureFingerprint(message: string, trace?: string): string {
  const normalizedMsg = message
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[.\dZ+-]*\b/g, '<TS>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/:\d+:\d+/g, ':<L>:<C>')
    .replace(/\d+ms/g, '<MS>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);

  const firstFrame = extractTopStackFrames(trace ?? '', 1)[0] ?? '';
  const digest = createHash('sha256')
    .update(`${normalizedMsg}|${firstFrame}`)
    .digest('hex')
    .slice(0, 12);
  return `fail:${digest}`;
}

export function extractTopStackFrames(trace: string, maxFrames = 5): string[] {
  if (!trace) return [];
  return trace
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('at ') || /\.go:\d+/.test(l) || /\.ts:\d+/.test(l))
    .slice(0, maxFrames)
    .map((l) => l.slice(0, 160));
}

export function summarizeCtrfReport(report: CtrfReport): CompactReportSummary {
  const byLayer: Record<PyramidLayer, { passed: number; failed: number; skipped: number }> = {
    unit: { passed: 0, failed: 0, skipped: 0 },
    integration: { passed: 0, failed: 0, skipped: 0 },
    contract: { passed: 0, failed: 0, skipped: 0 },
    e2e: { passed: 0, failed: 0, skipped: 0 }
  };

  const clusters = new Map<string, FailureCluster>();

  for (const t of report.results.tests) {
    const layer: PyramidLayer = t.layer ?? 'unit';
    if (t.status === 'passed') byLayer[layer].passed += 1;
    else if (t.status === 'failed') byLayer[layer].failed += 1;
    else byLayer[layer].skipped += 1;

    if (t.status === 'failed') {
      const msg = (t.message ?? 'Test failed without message').trim();
      const fp = computeFailureFingerprint(msg, t.trace);
      const existing = clusters.get(fp);
      if (existing) {
        existing.count += 1;
        existing.affectedTests.push({
          name: t.name,
          ...(t.filePath ? { filePath: t.filePath } : {}),
          ...(t.layer ? { layer: t.layer } : {}),
          ...(t.artifacts?.length ? { artifacts: t.artifacts } : {})
        });
      } else {
        clusters.set(fp, {
          fingerprint: fp,
          count: 1,
          sampleMessage: msg.slice(0, 240),
          topStackFrames: extractTopStackFrames(t.trace ?? '', 4),
          affectedTests: [
            {
              name: t.name,
              ...(t.filePath ? { filePath: t.filePath } : {}),
              ...(t.layer ? { layer: t.layer } : {}),
              ...(t.artifacts?.length ? { artifacts: t.artifacts } : {})
            }
          ]
        });
      }
    }
  }

  return {
    tool: report.results.tool.name,
    total: report.results.summary.tests,
    passed: report.results.summary.passed,
    failed: report.results.summary.failed,
    skipped: report.results.summary.skipped + report.results.summary.pending,
    durationMs: Math.max(0, report.results.summary.stop - report.results.summary.start),
    byLayer,
    failureClusters: [...clusters.values()].sort((a, b) => b.count - a.count)
  };
}
