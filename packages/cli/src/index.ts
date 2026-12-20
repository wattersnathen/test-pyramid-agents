#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  formatPyramidAscii,
  loadTpaConfig,
  PyramidLayerSchema,
  WorkflowStore,
  type CheckpointName,
  type PyramidLayer
} from '@tpa/core';
import {
  createEmbeddingProvider,
  createKnowledgeGraphStore,
  KnowledgeGraphService
} from '@tpa/kg';
import {
  createDefaultIngestors,
  extractGoldenSeedDraft,
  IncrementalIngestionRunner,
  type SeedExtractionFocus
} from '@tpa/kg-ingestors';
import { createRunnerAdapter, mergeCtrfReports, summarizeCtrfReport } from '@tpa/adapters';
import { runAllGates } from '@tpa/gates';
import { startKgMcpServer, startOpsMcpServer } from '@tpa/mcp-server';
import { TestPyramidOrchestrator } from '@tpa/runtime';
import { initHarness, type HarnessTarget } from './harness-init.js';

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq >= 0) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' ? val : undefined;
}

function boolFlag(flags: Record<string, string | boolean>, key: string): boolean {
  return flags[key] === true || flags[key] === 'true';
}

function printHelp(): void {
  console.log(`test-pyramid-agents (tpa) v0.1.0 — Testing Pyramid First Agentic Test Orchestration

Usage:
  tpa init [--harness claude-code|cursor|codex|opencode|generic] [--kg sqlite|postgres] [--cwd <dir>]
  tpa kg ingest [--full] [--diff <git-ref>] [--cwd <dir>]
  tpa kg status [--cwd <dir>]
  tpa kg query <text> [--domain <domain>] [--cwd <dir>]
  tpa kg extract-seed --input <doc> --domain <domain> [--type test-vectors|personas|api-seeding|all] --out <file>
  tpa kg decay [--cwd <dir>]
  tpa gates [--skip-commands] [--cwd <dir>]
  tpa test run [--layer unit|integration|contract|e2e] [--runner <id>] [--grep <pattern>] [--cwd <dir>]
  tpa workflow start --spec <path|issue> [--run-id <id>] [--cwd <dir>]
  tpa workflow status [run-id] [--cwd <dir>]
  tpa workflow approve <run-id> --checkpoint <plan_approval|bug_issue_approval|signoff_approval> [--note <msg>]
  tpa workflow reject <run-id> --checkpoint <plan_approval|bug_issue_approval|signoff_approval> [--note <msg>]
  tpa workflow resume <run-id> [--interactive] [--cwd <dir>]
  tpa run --spec <path|issue> [--auto-approve-plan] [--interactive] [--cwd <dir>]
  tpa mcp kg [--cwd <dir>]
  tpa mcp ops [--cwd <dir>]
`);
}

export async function runCli(argv: string[]): Promise<number> {
  const { positionals, flags } = parseArgv(argv);
  const cmd = positionals[0];
  const sub = positionals[1];
  const cwd = resolve(strFlag(flags, 'cwd') ?? process.cwd());

  if (!cmd || cmd === 'help' || boolFlag(flags, 'help')) {
    printHelp();
    return 0;
  }

  if (cmd === 'init') {
    const harness = (strFlag(flags, 'harness') ?? 'generic') as HarnessTarget;
    const kgBackend = (strFlag(flags, 'kg') ?? 'sqlite') as 'sqlite' | 'postgres';
    const result = initHarness({
      projectRoot: cwd,
      harness,
      kgBackend,
      projectName: strFlag(flags, 'name'),
      force: boolFlag(flags, 'force')
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  if (cmd === 'mcp') {
    if (sub === 'kg') {
      await startKgMcpServer(cwd);
      return 0;
    }
    if (sub === 'ops') {
      await startOpsMcpServer(cwd);
      return 0;
    }
    console.error('Specify `tpa mcp kg` or `tpa mcp ops`.');
    return 1;
  }

  const { config, projectRoot } = loadTpaConfig(cwd, strFlag(flags, 'config'));

  if (cmd === 'kg') {
    const store = createKnowledgeGraphStore(config, projectRoot);
    await store.init();
    const embeddings = createEmbeddingProvider(config.models.embeddings);
    const kg = new KnowledgeGraphService(store, embeddings);

    try {
      if (sub === 'ingest') {
        const runner = new IncrementalIngestionRunner(store, embeddings, createDefaultIngestors());
        const summary = await runner.run({
          projectRoot,
          config,
          full: boolFlag(flags, 'full'),
          gitDiffBase: strFlag(flags, 'diff')
        });
        console.log(JSON.stringify(summary, null, 2));
        return 0;
      }

      if (sub === 'status') {
        const stats = await store.getStats();
        console.log(JSON.stringify(stats, null, 2));
        console.log('\n' + formatPyramidAscii(stats.testsByLayer));
        return 0;
      }

      if (sub === 'query') {
        const text = positionals.slice(2).join(' ').trim();
        if (!text) {
          console.error('Usage: tpa kg query <search text>');
          return 1;
        }
        const res = await kg.queryContext({
          query: text,
          domain: strFlag(flags, 'domain')
        });
        console.log(JSON.stringify(res, null, 2));
        return 0;
      }

      if (sub === 'decay') {
        const res = await store.applyConfidenceDecay({
          halfLifeDays: config.kg.decay.halfLifeDays,
          pruneBelowConfidence: config.kg.decay.pruneBelowConfidence
        });
        console.log(JSON.stringify(res, null, 2));
        return 0;
      }

      if (sub === 'extract-seed') {
        const inputPath = strFlag(flags, 'input');
        const domain = strFlag(flags, 'domain') ?? 'general';
        const outPath = strFlag(flags, 'out');
        const focus = (strFlag(flags, 'type') ?? 'all') as SeedExtractionFocus;
        if (!inputPath || !existsSync(resolve(projectRoot, inputPath))) {
          console.error('Missing or unreadable --input <doc-path>');
          return 1;
        }
        const sourceText = readFileSync(resolve(projectRoot, inputPath), 'utf8');
        const { yamlText } = await extractGoldenSeedDraft({
          sourceText,
          domain,
          focus,
          advisorModel: config.models.advisor
        });
        if (outPath) {
          const absOut = resolve(projectRoot, outPath);
          mkdirSync(dirname(absOut), { recursive: true });
          writeFileSync(absOut, yamlText, 'utf8');
          console.log(`Wrote draft Golden YAML seed to ${outPath} (review before marking verified).`);
        } else {
          console.log(yamlText);
        }
        return 0;
      }

      console.error(`Unknown kg subcommand: ${sub ?? '(none)'}`);
      return 1;
    } finally {
      await store.close();
    }
  }

  if (cmd === 'gates') {
    const store = createKnowledgeGraphStore(config, projectRoot);
    await store.init();
    try {
      const result = await runAllGates({
        projectRoot,
        config,
        store,
        skipCommands: boolFlag(flags, 'skip-commands')
      });
      console.log(JSON.stringify(result, null, 2));
      if (result.pyramidBalance) {
        console.log('\n' + result.pyramidBalance.ascii);
      }
      return result.passed ? 0 : 1;
    } finally {
      await store.close();
    }
  }

  if (cmd === 'test' && sub === 'run') {
    const layerRaw = strFlag(flags, 'layer');
    const layer: PyramidLayer | undefined = layerRaw ? PyramidLayerSchema.parse(layerRaw) : undefined;
    const runnerId = strFlag(flags, 'runner');
    const grep = strFlag(flags, 'grep');

    const selected = config.runners.filter((r) => {
      if (runnerId && r.id !== runnerId) return false;
      if (layer && !r.layers.includes(layer)) return false;
      return true;
    });

    if (selected.length === 0) {
      console.error('No matching test runners configured in tpa.config.json.');
      return 1;
    }

    const reports = [];
    let anyFailed = false;
    for (const r of selected) {
      const adapter = createRunnerAdapter(r);
      const res = await adapter.run({ projectRoot, layer, grep });
      reports.push(res.ctrf);
      if (res.exitCode !== 0 || res.summary.failed > 0) anyFailed = true;
    }
    const merged = mergeCtrfReports(reports);
    const summary = summarizeCtrfReport(merged);
    console.log(JSON.stringify(summary, null, 2));
    return anyFailed ? 1 : 0;
  }

  if (cmd === 'workflow') {
    const wf = new WorkflowStore(projectRoot);
    if (sub === 'start') {
      const spec = strFlag(flags, 'spec') ?? 'unspecified';
      const run = wf.createRun({
        specRef: spec,
        runId: strFlag(flags, 'run-id'),
        maxReviewLoops: config.limits.maxReviewLoops,
        maxTriageLoops: config.limits.maxTriageLoops
      });
      console.log(JSON.stringify(run, null, 2));
      return 0;
    }
    if (sub === 'status') {
      const runId = positionals[2];
      const out = runId ? wf.getRun(runId) : wf.listRuns();
      console.log(JSON.stringify(out, null, 2));
      return 0;
    }
    if (sub === 'approve' || sub === 'reject') {
      const runId = positionals[2];
      const checkpoint = strFlag(flags, 'checkpoint') as CheckpointName | undefined;
      if (!runId || !checkpoint) {
        console.error(`Usage: tpa workflow ${sub} <run-id> --checkpoint <plan_approval|bug_issue_approval|signoff_approval>`);
        return 1;
      }
      const updated = wf.resolveCheckpoint(
        runId,
        checkpoint,
        sub === 'approve' ? 'approved' : 'rejected',
        strFlag(flags, 'note')
      );
      console.log(JSON.stringify(updated, null, 2));
      return 0;
    }
    if (sub === 'resume') {
      const runId = positionals[2];
      if (!runId) {
        console.error('Usage: tpa workflow resume <run-id>');
        return 1;
      }
      const existing = wf.getRun(runId);
      const orchestrator = new TestPyramidOrchestrator();
      const result = await orchestrator.run({
        projectRoot,
        config,
        specRef: existing.specRef,
        runId,
        interactive: boolFlag(flags, 'interactive')
      });
      console.log(JSON.stringify(result, null, 2));
      return result.exitCode;
    }
  }

  if (cmd === 'run') {
    const specRef = strFlag(flags, 'spec');
    if (!specRef) {
      console.error('Usage: tpa run --spec <path|issue>');
      return 1;
    }
    const orchestrator = new TestPyramidOrchestrator();
    const result = await orchestrator.run({
      projectRoot,
      config,
      specRef,
      runId: strFlag(flags, 'run-id'),
      interactive: boolFlag(flags, 'interactive'),
      autoApprovePlan: boolFlag(flags, 'auto-approve-plan')
    });
    console.log(JSON.stringify(result, null, 2));
    return result.exitCode;
  }

  console.error(`Unknown command: ${argv.join(' ')}`);
  printHelp();
  return 1;
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]!))).href;

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
