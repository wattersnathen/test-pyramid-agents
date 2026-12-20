import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TpaConfigSchema } from '@tpa/core';
import { runAllGates, runStaticTestChecks } from './index.js';

describe('@tpa/gates', () => {
  it('flags hard sleeps, focused tests, missing assertions, brittle selectors, and inverted pyramids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tpa-gates-'));
    try {
      mkdirSync(join(dir, 'tests/e2e'), { recursive: true });
      writeFileSync(
        join(dir, 'tests/e2e/bad.e2e.spec.ts'),
        `import { test, expect } from '@playwright/test';
test.only('flaky flow', async ({ page }) => {
  await page.waitForTimeout(3000);
  await page.locator('div > ul > li:nth-child(2)').click();
});
test('no assertion test', async ({ page }) => {
  await page.goto('/');
});
`
      );

      const findings = runStaticTestChecks({
        projectRoot: dir,
        files: ['tests/e2e/bad.e2e.spec.ts']
      });
      expect(findings.some((f) => f.message.includes('Focused test'))).toBe(true);
      expect(findings.some((f) => f.message.includes('Hard sleep'))).toBe(true);
      expect(findings.some((f) => f.message.includes('Brittle selector'))).toBe(true);
      expect(findings.some((f) => f.message.includes('no assertions'))).toBe(true);

      const suite = await runAllGates({
        projectRoot: dir,
        config: TpaConfigSchema.parse({}),
        explicitCounts: { unit: 1, integration: 1, contract: 0, e2e: 8 },
        skipCommands: true
      });
      expect(suite.passed).toBe(false);
      expect(suite.pyramidBalance?.evaluation.shape).toBe('inverted_ice_cream_cone');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
