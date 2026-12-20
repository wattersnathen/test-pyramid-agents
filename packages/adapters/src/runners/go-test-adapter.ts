import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { PyramidLayer, RunnerConfig } from '@tpa/core';
import {
  buildCtrfReport,
  summarizeCtrfReport,
  type CtrfReport,
  type CtrfTestEntry
} from '../reports/ctrf.js';
import {
  classifyPathLayer,
  type NormalizedRunResult,
  type RunTestsOptions,
  type TestRunnerAdapter
} from './interface.js';

interface GoTestEvent {
  Time?: string;
  Action?: string;
  Package?: string;
  Test?: string;
  Elapsed?: number;
  Output?: string;
}

export class GoTestRunnerAdapter implements TestRunnerAdapter {
  readonly adapterName = 'go-test';
  readonly id: string;
  readonly supportedLayers: PyramidLayer[];

  constructor(private readonly config: RunnerConfig) {
    this.id = config.id;
    this.supportedLayers = config.layers;
  }

  async run(options: RunTestsOptions): Promise<NormalizedRunResult> {
    const cwd = resolve(options.projectRoot, this.config.cwd);
    const args = ['test', '-json'];
    if (options.grep) {
      args.push('-run', options.grep);
    }
    if (options.targetPaths?.length) {
      args.push(...options.targetPaths);
    } else {
      args.push('./...');
    }

    const start = Date.now();
    const proc = spawnSync('go', args, {
      cwd,
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 120_000,
      env: { ...process.env, ...this.config.env }
    });
    const stop = Date.now();

    const ctrf = parseGoTestJsonStream(proc.stdout || '', this.config, options.layer, start, stop);

    return {
      runnerId: this.id,
      adapter: this.adapterName,
      exitCode: proc.status ?? 1,
      command: `go ${args.join(' ')}`,
      ctrf,
      summary: summarizeCtrfReport(ctrf),
      ...(proc.status !== 0 && ctrf.results.tests.length === 0
        ? { rawErrorTail: (proc.stderr || proc.stdout || '').slice(-800) }
        : {})
    };
  }
}

export function parseGoTestJsonStream(
  ndjson: string,
  config: RunnerConfig,
  filterLayer?: PyramidLayer,
  startMs = Date.now(),
  stopMs = Date.now()
): CtrfReport {
  const outputs = new Map<string, string[]>();
  const tests: CtrfTestEntry[] = [];

  for (const line of ndjson.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let ev: GoTestEvent;
    try {
      ev = JSON.parse(trimmed) as GoTestEvent;
    } catch {
      continue;
    }

    if (!ev.Test || !ev.Package) continue;
    const key = `${ev.Package}::${ev.Test}`;

    if (ev.Action === 'output' && ev.Output) {
      const buf = outputs.get(key) ?? [];
      buf.push(ev.Output);
      outputs.set(key, buf);
      continue;
    }

    if (ev.Action === 'pass' || ev.Action === 'fail' || ev.Action === 'skip') {
      // Skip parent tests when subtests already reported? Keep leaf & standalone tests cleanly:
      const layer = classifyPathLayer(
        `/${ev.Package}/`,
        config,
        ev.Package.includes('http') || ev.Package.includes('api') || ev.Package.includes('store')
          ? 'integration'
          : 'unit'
      );
      if (filterLayer && layer !== filterLayer) continue;

      const rawOutput = (outputs.get(key) ?? []).join('').trim();
      const status: CtrfTestEntry['status'] =
        ev.Action === 'pass' ? 'passed' : ev.Action === 'fail' ? 'failed' : 'skipped';

      const failLine = rawOutput
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('=== RUN') && !l.startsWith('--- FAIL'));

      tests.push({
        name: `${ev.Package.split('/').pop() ?? ev.Package} :: ${ev.Test}`,
        suite: ev.Package,
        filePath: ev.Package,
        status,
        duration: Math.round((ev.Elapsed ?? 0) * 1000),
        layer,
        ...(status === 'failed'
          ? { message: failLine ?? 'Go test failed', trace: rawOutput.slice(0, 2000) }
          : {})
      });
    }
  }

  return buildCtrfReport('go-test', tests, startMs, stopMs);
}
