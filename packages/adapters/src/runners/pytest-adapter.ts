import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PyramidLayer, RunnerConfig } from '@tpa/core';
import { buildCtrfReport, summarizeCtrfReport, type CtrfReport } from '../reports/ctrf.js';
import { parseJunitXmlToCtrf } from '../reports/junit.js';
import {
  classifyPathLayer,
  type NormalizedRunResult,
  type RunTestsOptions,
  type TestRunnerAdapter
} from './interface.js';

export class PytestRunnerAdapter implements TestRunnerAdapter {
  readonly adapterName = 'pytest';
  readonly id: string;
  readonly supportedLayers: PyramidLayer[];

  constructor(private readonly config: RunnerConfig) {
    this.id = config.id;
    this.supportedLayers = config.layers;
  }

  async run(options: RunTestsOptions): Promise<NormalizedRunResult> {
    const cwd = resolve(options.projectRoot, this.config.cwd);
    const tmpDir = mkdtempSync(join(tmpdir(), 'tpa-pytest-'));
    const junitPath = join(tmpDir, 'pytest-junit.xml');

    const args = ['-m', 'pytest', `-o`, `junit_family=xunit2`, `--junitxml=${junitPath}`, '-q'];
    if (options.grep) {
      args.push('-k', options.grep);
    }
    if (options.targetPaths?.length) {
      args.push(...options.targetPaths);
    } else if (options.layer) {
      const layerDir = join(cwd, 'tests', options.layer);
      if (existsSync(layerDir)) {
        args.push(`tests/${options.layer}`);
      }
    }

    const start = Date.now();
    try {
      const pythonBin = this.config.commandOverride ?? 'python3';
      const proc = spawnSync(pythonBin, args, {
        cwd,
        encoding: 'utf8',
        timeout: options.timeoutMs ?? 120_000,
        env: { ...process.env, ...this.config.env }
      });
      const stop = Date.now();

      let ctrf: CtrfReport;
      if (existsSync(junitPath)) {
        const xml = readFileSync(junitPath, 'utf8');
        ctrf = parsePytestJunitToCtrf(xml, this.config, options.layer);
      } else {
        ctrf = buildCtrfReport('pytest', [], start, stop);
      }

      return {
        runnerId: this.id,
        adapter: this.adapterName,
        exitCode: proc.status ?? 1,
        command: `${pythonBin} ${args.join(' ')}`,
        ctrf,
        summary: summarizeCtrfReport(ctrf),
        ...(proc.status !== 0 && !existsSync(junitPath)
          ? { rawErrorTail: (proc.stderr || proc.stdout || '').slice(-800) }
          : {})
      };
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

export function parsePytestJunitToCtrf(
  xml: string,
  config: RunnerConfig,
  forcedLayer?: PyramidLayer
): CtrfReport {
  const raw = parseJunitXmlToCtrf(xml, {
    toolName: 'pytest',
    defaultLayer: forcedLayer ?? config.layers[0] ?? 'unit'
  });

  const reclassified = raw.results.tests.map((t) => {
    const hintPath = (t.filePath ?? t.suite ?? t.name).replace(/\./g, '/');
    const layer = forcedLayer ?? classifyPathLayer(`/${hintPath}`, config, config.layers[0] ?? 'unit');
    return { ...t, layer };
  });

  return buildCtrfReport('pytest', reclassified, raw.results.summary.start, raw.results.summary.stop);
}
