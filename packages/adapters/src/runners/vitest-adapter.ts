import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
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

interface VitestJsonOutput {
  startTime?: number;
  testResults?: Array<{
    name: string;
    assertionResults?: Array<{
      fullName?: string;
      title?: string;
      status?: string;
      duration?: number;
      failureMessages?: string[];
    }>;
  }>;
}

export class VitestRunnerAdapter implements TestRunnerAdapter {
  readonly adapterName = 'vitest';
  readonly id: string;
  readonly supportedLayers: PyramidLayer[];

  constructor(private readonly config: RunnerConfig) {
    this.id = config.id;
    this.supportedLayers = config.layers;
  }

  async run(options: RunTestsOptions): Promise<NormalizedRunResult> {
    const cwd = resolve(options.projectRoot, this.config.cwd);
    const tmpDir = mkdtempSync(join(tmpdir(), 'tpa-vitest-'));
    const reportPath = join(tmpDir, 'vitest.json');

    const args = ['exec', 'vitest', 'run', '--reporter=json', `--outputFile=${reportPath}`];
    if (options.grep) {
      args.push('-t', options.grep);
    }
    if (options.targetPaths?.length) {
      args.push(...options.targetPaths);
    } else if (options.layer) {
      const layerDir =
        options.layer === 'integration'
          ? ['tests/integration', 'tests/component']
          : [`tests/${options.layer}`];
      const existing = layerDir.filter((d) => existsSync(join(cwd, d)));
      if (existing.length > 0) args.push(...existing);
    }

    const start = Date.now();
    try {
      const proc = spawnSync('pnpm', args, {
        cwd,
        encoding: 'utf8',
        timeout: options.timeoutMs ?? 120_000,
        env: { ...process.env, ...this.config.env }
      });
      const stop = Date.now();

      let ctrf: CtrfReport;
      if (existsSync(reportPath)) {
        const json = JSON.parse(readFileSync(reportPath, 'utf8')) as VitestJsonOutput;
        ctrf = parseVitestJsonToCtrf(json, cwd, this.config, options.layer);
      } else {
        ctrf = buildCtrfReport('vitest', [], start, stop);
      }

      return {
        runnerId: this.id,
        adapter: this.adapterName,
        exitCode: proc.status ?? 1,
        command: `pnpm ${args.join(' ')}`,
        ctrf,
        summary: summarizeCtrfReport(ctrf),
        ...(proc.status !== 0 && !existsSync(reportPath)
          ? { rawErrorTail: (proc.stderr || proc.stdout || '').slice(-800) }
          : {})
      };
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

export function parseVitestJsonToCtrf(
  json: VitestJsonOutput,
  cwd: string,
  config: RunnerConfig,
  forcedLayer?: PyramidLayer
): CtrfReport {
  const start = json.startTime ?? Date.now();
  const tests: CtrfTestEntry[] = [];
  let totalDuration = 0;

  for (const fileResult of json.testResults ?? []) {
    const rel = fileResult.name.startsWith(cwd)
      ? relative(cwd, fileResult.name).replace(/\\/g, '/')
      : fileResult.name;
    const layer = forcedLayer ?? classifyPathLayer(rel, config, config.layers[0] ?? 'unit');

    for (const assertion of fileResult.assertionResults ?? []) {
      const status: CtrfTestEntry['status'] =
        assertion.status === 'passed'
          ? 'passed'
          : assertion.status === 'failed'
            ? 'failed'
            : assertion.status === 'pending' || assertion.status === 'skipped'
              ? 'skipped'
              : 'other';
      const duration = Math.round(assertion.duration ?? 0);
      totalDuration += duration;
      const failText = assertion.failureMessages?.join('\n') ?? '';

      tests.push({
        name: assertion.fullName ?? assertion.title ?? 'unnamed',
        status,
        duration,
        filePath: rel,
        layer,
        ...(failText ? { message: failText.split('\n')[0], trace: failText } : {})
      });
    }
  }

  return buildCtrfReport('vitest', tests, start, start + totalDuration);
}
