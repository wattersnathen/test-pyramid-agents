import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { PyramidLayer, RunnerConfig } from '@tpa/core';
import {
  buildCtrfReport,
  summarizeCtrfReport,
  type CtrfReport,
  type CtrfTestEntry
} from '../reports/ctrf.js';
import type { NormalizedRunResult, RunTestsOptions, TestRunnerAdapter } from './interface.js';

interface PlaywrightJsonOutput {
  stats?: { startTime?: string; duration?: number };
  suites?: PlaywrightSuite[];
}

interface PlaywrightSuite {
  title?: string;
  file?: string;
  suites?: PlaywrightSuite[];
  specs?: Array<{
    title: string;
    file?: string;
    tests?: Array<{
      results?: Array<{
        status?: string;
        duration?: number;
        error?: { message?: string; stack?: string };
        attachments?: Array<{ name?: string; path?: string }>;
      }>;
    }>;
  }>;
}

export class PlaywrightRunnerAdapter implements TestRunnerAdapter {
  readonly adapterName = 'playwright';
  readonly id: string;
  readonly supportedLayers: PyramidLayer[];

  constructor(private readonly config: RunnerConfig) {
    this.id = config.id;
    this.supportedLayers = config.layers;
  }

  async run(options: RunTestsOptions): Promise<NormalizedRunResult> {
    const cwd = resolve(options.projectRoot, this.config.cwd);
    const args = ['exec', 'playwright', 'test', '--reporter=json'];
    if (options.grep) args.push('-g', options.grep);
    if (options.targetPaths?.length) args.push(...options.targetPaths);

    const start = Date.now();
    const proc = spawnSync('pnpm', args, {
      cwd,
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 180_000,
      env: { ...process.env, ...this.config.env }
    });
    const stop = Date.now();

    let ctrf: CtrfReport;
    try {
      const json = JSON.parse(proc.stdout || '{}') as PlaywrightJsonOutput;
      ctrf = parsePlaywrightJsonToCtrf(json);
    } catch {
      ctrf = buildCtrfReport('playwright', [], start, stop);
    }

    return {
      runnerId: this.id,
      adapter: this.adapterName,
      exitCode: proc.status ?? 1,
      command: `pnpm ${args.join(' ')}`,
      ctrf,
      summary: summarizeCtrfReport(ctrf),
      ...(proc.status !== 0 && ctrf.results.tests.length === 0
        ? { rawErrorTail: (proc.stderr || proc.stdout || '').slice(-800) }
        : {})
    };
  }
}

export function parsePlaywrightJsonToCtrf(json: PlaywrightJsonOutput): CtrfReport {
  const start = json.stats?.startTime ? Date.parse(json.stats.startTime) : Date.now();
  const duration = Math.round(json.stats?.duration ?? 0);
  const tests: CtrfTestEntry[] = [];

  const visitSuite = (suite: PlaywrightSuite, prefix: string[]) => {
    const nextPrefix = suite.title ? [...prefix, suite.title] : prefix;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const lastResult = t.results?.[t.results.length - 1];
        const rawStatus = lastResult?.status ?? 'other';
        const status: CtrfTestEntry['status'] =
          rawStatus === 'passed'
            ? 'passed'
            : rawStatus === 'failed' || rawStatus === 'timedOut'
              ? 'failed'
              : rawStatus === 'skipped'
                ? 'skipped'
                : 'other';

        const artifacts = (lastResult?.attachments ?? [])
          .map((a) => a.path)
          .filter((p): p is string => Boolean(p));

        tests.push({
          name: [...nextPrefix, spec.title].join(' > '),
          filePath: spec.file ?? suite.file,
          status,
          duration: Math.round(lastResult?.duration ?? 0),
          layer: 'e2e',
          retries: Math.max(0, (t.results?.length ?? 1) - 1),
          flaky: status === 'passed' && (t.results?.length ?? 1) > 1,
          ...(lastResult?.error?.message ? { message: lastResult.error.message } : {}),
          ...(lastResult?.error?.stack ? { trace: lastResult.error.stack } : {}),
          ...(artifacts.length ? { artifacts } : {})
        });
      }
    }
    for (const child of suite.suites ?? []) {
      visitSuite(child, nextPrefix);
    }
  };

  for (const s of json.suites ?? []) {
    visitSuite(s, []);
  }

  return buildCtrfReport('playwright', tests, start, start + duration);
}
