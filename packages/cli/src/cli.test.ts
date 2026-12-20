import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initHarness, type HarnessTarget } from './harness-init.js';

describe('@tpa/cli harness init presets', () => {
  const targets: HarnessTarget[] = ['claude-code', 'cursor', 'codex', 'opencode', 'generic'];

  for (const harness of targets) {
    it(`scaffolds valid config & portable skill for ${harness}`, () => {
      const dir = mkdtempSync(join(tmpdir(), `tpa-init-${harness}-`));
      try {
        const res = initHarness({ projectRoot: dir, harness });
        expect(res.createdFiles).toContain('tpa.config.json');
        expect(res.createdFiles).toContain('.agents/skills/test-pyramid-workflow/SKILL.md');
        expect(() => JSON.parse(readFileSync(join(dir, 'tpa.config.json'), 'utf8'))).not.toThrow();

        if (harness === 'claude-code') {
          expect(existsSync(join(dir, '.mcp.json'))).toBe(true);
          expect(existsSync(join(dir, '.claude/agents/test-planner.md'))).toBe(true);
        } else if (harness === 'cursor') {
          expect(existsSync(join(dir, '.cursor/mcp.json'))).toBe(true);
          expect(existsSync(join(dir, '.cursor/rules/test-pyramid.mdc'))).toBe(true);
        } else if (harness === 'codex') {
          expect(existsSync(join(dir, '.codex/mcp.json'))).toBe(true);
          expect(existsSync(join(dir, 'AGENTS.md'))).toBe(true);
        } else if (harness === 'opencode') {
          expect(existsSync(join(dir, 'opencode.jsonc'))).toBe(true);
          expect(existsSync(join(dir, '.opencode/agents/test-reviewer.md'))).toBe(true);
        } else {
          expect(existsSync(join(dir, 'mcp.tpa.json'))).toBe(true);
          expect(existsSync(join(dir, 'AGENTS.md'))).toBe(true);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
