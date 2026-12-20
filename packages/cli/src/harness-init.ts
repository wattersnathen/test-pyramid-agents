import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TpaConfigSchema } from '@tpa/core';

export type HarnessTarget = 'claude-code' | 'cursor' | 'codex' | 'opencode' | 'generic';

export interface InitHarnessOptions {
  projectRoot: string;
  harness: HarnessTarget;
  kgBackend?: 'sqlite' | 'postgres';
  projectName?: string;
  force?: boolean;
}

export interface InitHarnessResult {
  createdFiles: string[];
  skippedFiles: string[];
  harness: HarnessTarget;
}

const AGENT_NAMES = [
  'test-orchestrator',
  'test-planner',
  'test-generator',
  'test-reviewer',
  'test-triager',
  'test-signoff'
] as const;

export function initHarness(options: InitHarnessOptions): InitHarnessResult {
  const root = resolve(options.projectRoot);
  const createdFiles: string[] = [];
  const skippedFiles: string[] = [];

  const writeIfAllowed = (relPath: string, content: string) => {
    const abs = join(root, relPath);
    if (existsSync(abs) && !options.force) {
      skippedFiles.push(relPath);
      return;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
    createdFiles.push(relPath);
  };

  // 1. Default tpa.config.json
  const defaultConfig = TpaConfigSchema.parse({
    project: { name: options.projectName ?? 'my-project', rootDir: '.' },
    kg: { backend: options.kgBackend ?? 'sqlite' }
  });
  writeIfAllowed('tpa.config.json', JSON.stringify(defaultConfig, null, 2) + '\n');

  const mcpServersConfig = {
    'tpa-kg': {
      command: 'npx',
      args: ['-y', '@tpa/cli', 'mcp', 'kg']
    },
    'tpa-ops': {
      command: 'npx',
      args: ['-y', '@tpa/cli', 'mcp', 'ops']
    }
  };

  const harnessSourceDir = locateHarnessesDir();

  // 2. Portable Agent Skill (works across Claude Code, Codex, Cursor, OpenCode, Antigravity)
  const skillSrc = harnessSourceDir
    ? join(harnessSourceDir, 'skills/test-pyramid-workflow/SKILL.md')
    : null;
  const skillContent =
    skillSrc && existsSync(skillSrc)
      ? readFileSync(skillSrc, 'utf8')
      : DEFAULT_SKILL_FALLBACK;
  writeIfAllowed('.agents/skills/test-pyramid-workflow/SKILL.md', skillContent);

  // 3. Harness-specific MCP & agent bindings
  if (options.harness === 'claude-code') {
    writeIfAllowed('.mcp.json', JSON.stringify({ mcpServers: mcpServersConfig }, null, 2) + '\n');
    for (const name of AGENT_NAMES) {
      writeIfAllowed(`.claude/agents/${name}.md`, loadCanonicalAgent(harnessSourceDir, name));
    }
  } else if (options.harness === 'cursor') {
    writeIfAllowed(
      '.cursor/mcp.json',
      JSON.stringify({ mcpServers: mcpServersConfig }, null, 2) + '\n'
    );
    writeIfAllowed(
      '.cursor/rules/test-pyramid.mdc',
      `---\ndescription: Testing Pyramid First agentic test orchestration rules\nalwaysApply: false\n---\n\n${skillContent}`
    );
  } else if (options.harness === 'codex') {
    writeIfAllowed(
      '.codex/mcp.json',
      JSON.stringify({ mcpServers: mcpServersConfig }, null, 2) + '\n'
    );
    writeIfAllowed('AGENTS.md', buildAgentsMd());
  } else if (options.harness === 'opencode') {
    const opencodeJson = {
      $schema: 'https://opencode.ai/config.json',
      mcp: {
        'tpa-kg': { type: 'local', command: ['npx', '-y', '@tpa/cli', 'mcp', 'kg'] },
        'tpa-ops': { type: 'local', command: ['npx', '-y', '@tpa/cli', 'mcp', 'ops'] }
      }
    };
    writeIfAllowed('opencode.jsonc', JSON.stringify(opencodeJson, null, 2) + '\n');
    for (const name of AGENT_NAMES) {
      writeIfAllowed(`.opencode/agents/${name}.md`, loadCanonicalAgent(harnessSourceDir, name));
    }
  } else {
    writeIfAllowed('mcp.tpa.json', JSON.stringify({ mcpServers: mcpServersConfig }, null, 2) + '\n');
    writeIfAllowed('AGENTS.md', buildAgentsMd());
  }

  return { createdFiles, skippedFiles, harness: options.harness };
}

function locateHarnessesDir(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../../harnesses'),
    resolve(here, '../../harnesses'),
    resolve(process.cwd(), 'harnesses')
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

function loadCanonicalAgent(harnessesDir: string | null, name: string): string {
  if (harnessesDir) {
    const file = join(harnessesDir, 'agents', `${name}.md`);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return `# ${name}\n\nFollow the Testing Pyramid First workflow using tpa-kg and tpa-ops MCP tools.\n`;
}

function buildAgentsMd(): string {
  return [
    '# Testing Pyramid Agents (`test-*`)',
    '',
    'This repository uses `test-pyramid-agents` (`tpa`) for stack-agnostic, pyramid-first test orchestration.',
    '',
    '## MCP Servers',
    '- `tpa-kg`: Knowledge Graph queries & closed-loop training (`kg_*` tools, `< 4 KB` capped)',
    '- `tpa-ops`: Runners, CTRF/JUnit report summarizer, quality/pyramid gates, CI & issue tools (`ops_*`)',
    '',
    '## Workflow Order',
    '1. `test-planner` -> human approves plan',
    '2. `test-generator` <-> `test-reviewer` (read-only, deterministic gates first, capped loop)',
    '3. Execute runners -> `test-triager` on any failure (human-gated bug drafts)',
    '4. `test-signoff` -> PR-ready summary + pyramid balance report',
    '',
    'See `.agents/skills/test-pyramid-workflow/SKILL.md` for full instructions.',
    ''
  ].join('\n');
}

const DEFAULT_SKILL_FALLBACK = `# Testing Pyramid Workflow\nUse tpa-kg and tpa-ops MCP servers to plan, generate, review, triage, and sign off tests down the Testing Pyramid.\n`;
