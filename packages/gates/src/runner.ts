import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { PyramidCounts, ReviewFinding, TpaConfig } from '@tpa/core';
import type { KnowledgeGraphStore } from '@tpa/kg';
import { runStaticTestChecks } from './ast-checks.js';
import { checkPyramidBalance, type PyramidBalanceReport } from './pyramid-balance.js';

export interface CommandGateResult {
  name: string;
  command: string;
  passed: boolean;
  exitCode: number;
  errorSample?: string;
}

export interface GateSuiteResult {
  passed: boolean;
  commandGates: CommandGateResult[];
  staticFindings: ReviewFinding[];
  pyramidBalance?: PyramidBalanceReport;
}

export async function runAllGates(options: {
  projectRoot: string;
  config: TpaConfig;
  files?: string[];
  store?: KnowledgeGraphStore;
  explicitCounts?: PyramidCounts;
  skipCommands?: boolean;
}): Promise<GateSuiteResult> {
  const commandGates: CommandGateResult[] = [];
  const staticFindings: ReviewFinding[] = [];

  if (!options.skipCommands) {
    for (const cmd of options.config.gates.commands) {
      const cwd = resolve(options.projectRoot, cmd.cwd);
      const proc = spawnSync(cmd.command, {
        cwd,
        shell: true,
        encoding: 'utf8',
        timeout: 120_000
      });
      const exitCode = proc.status ?? 1;
      const passed = exitCode === 0;
      const tail = !passed ? (proc.stderr || proc.stdout || '').trim().slice(-600) : undefined;
      commandGates.push({
        name: cmd.name,
        command: cmd.command,
        passed,
        exitCode,
        ...(tail ? { errorSample: tail } : {})
      });
    }
  }

  if (options.config.gates.enableAstChecks) {
    const testFiles = options.files ?? discoverTestFiles(options.projectRoot);
    staticFindings.push(
      ...runStaticTestChecks({
        projectRoot: options.projectRoot,
        files: testFiles,
        enableDryChecks: options.config.gates.enableDryChecks
      })
    );
  }

  let pyramidBalance: PyramidBalanceReport | undefined;
  if (options.config.gates.enablePyramidBalance) {
    pyramidBalance = await checkPyramidBalance({
      policy: options.config.pyramidPolicy,
      store: options.store,
      counts: options.explicitCounts
    });
    for (const v of pyramidBalance.evaluation.violations) {
      staticFindings.push({
        severity: 'error',
        category: 'pyramid_balance',
        message: v,
        fixDirective: 'Reallocate excess E2E scenarios down to unit, integration, or contract layers.'
      });
    }
  }

  const hasErrorFindings = staticFindings.some((f) => f.severity === 'error');
  const allCommandsPassed = commandGates.every((g) => g.passed);
  const pyramidPassed = pyramidBalance ? pyramidBalance.evaluation.passed : true;

  return {
    passed: allCommandsPassed && !hasErrorFindings && pyramidPassed,
    commandGates,
    staticFindings,
    pyramidBalance
  };
}

function discoverTestFiles(rootDir: string): string[] {
  const out: string[] = [];
  const ignored = new Set(['node_modules', '.git', '.tpa', 'dist', 'build', 'coverage']);
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (ignored.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (
        entry.isFile() &&
        (/\.(test|spec)\.(ts|tsx|js|jsx|mts|mjs)$/.test(entry.name) ||
          entry.name.endsWith('_test.go') ||
          /^(test_.*|.*_test)\.py$/.test(entry.name))
      ) {
        out.push(relative(rootDir, full).replace(/\\/g, '/'));
      }
    }
  };
  if (existsSync(rootDir)) visit(rootDir);
  return out;
}
