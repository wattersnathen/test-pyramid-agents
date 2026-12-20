import ts from 'typescript';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReviewFinding } from '@tpa/core';

export interface AstCheckOptions {
  projectRoot: string;
  files: string[];
  enableDryChecks?: boolean;
}

export function runStaticTestChecks(options: AstCheckOptions): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const blockHashes = new Map<string, Array<{ file: string; line: number; preview: string }>>();

  for (const relPath of options.files) {
    const abs = join(options.projectRoot, relPath);
    if (!existsSync(abs)) continue;
    const content = readFileSync(abs, 'utf8');

    if (relPath.endsWith('_test.go')) {
      findings.push(...checkGoTestFile(relPath, content));
    } else if (/(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(relPath)) {
      findings.push(...checkPythonTestFile(relPath, content));
    } else if (/\.(test|spec)\.(ts|tsx|js|jsx|mts|mjs)$/.test(relPath)) {
      findings.push(...checkTsTestFile(relPath, content));
    }

    if (options.enableDryChecks !== false) {
      collectNormalizedBlocks(relPath, content, blockHashes);
    }
  }

  if (options.enableDryChecks !== false) {
    let dryCount = 0;
    for (const locations of blockHashes.values()) {
      const distinctFiles = new Set(locations.map((l) => l.file));
      if (distinctFiles.size >= 2 && dryCount < 6) {
        dryCount += 1;
        const first = locations[0]!;
        const others = [...distinctFiles].filter((f) => f !== first.file).slice(0, 2);
        findings.push({
          severity: 'warning',
          category: 'dry',
          file: first.file,
          line: first.line,
          message: `Duplicated 5-line test setup/assertion block also found in ${others.join(', ')} ("${first.preview}").`,
          fixDirective: 'Extract shared setup/assertion logic into a reusable helper or fixture.'
        });
      }
    }
  }

  return findings;
}

function checkTsTestFile(relPath: string, content: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true);
  const isE2e = /(^|\/)(e2e|playwright)\//.test(relPath.toLowerCase()) || relPath.endsWith('.e2e.spec.ts');

  let e2eTestCount = 0;

  const visit = (node: ts.Node) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

    if (ts.isCallExpression(node)) {
      const callee = getCallee(node.expression);

      // Focused tests left behind
      if (/\.(only)$/.test(callee) && /^(it|test|describe)/.test(callee)) {
        findings.push({
          severity: 'error',
          category: 'anti_pattern',
          file: relPath,
          line,
          message: `Focused test call "${callee}" will silently skip sibling tests in CI.`,
          fixDirective: `Remove ".only" from ${callee}.`
        });
      }

      // Hard sleep anti-pattern
      if (callee.endsWith('waitForTimeout') || callee === 'setTimeout') {
        findings.push({
          severity: 'error',
          category: 'anti_pattern',
          file: relPath,
          line,
          message: `Hard sleep "${callee}" causes flaky and slow tests.`,
          fixDirective: 'Replace hard timeout with event/locator-driven auto-waiting (e.g., expect(locator).toBeVisible()).'
        });
      }

      // Brittle Playwright selectors
      if (isE2e && (callee.endsWith('.locator') || callee.endsWith('.$'))) {
        const arg0 = node.arguments[0];
        if (arg0 && ts.isStringLiteral(arg0)) {
          if (/nth-child|xpath=|^\/\//i.test(arg0.text)) {
            findings.push({
              severity: 'warning',
              category: 'anti_pattern',
              file: relPath,
              line,
              message: `Brittle selector "${arg0.text}" in E2E spec.`,
              fixDirective: 'Prefer semantic locators (getByRole, getByLabel, getByTestId).'
            });
          }
        }
      }

      // Check missing assertions in test/it blocks
      if (/^(it|test)$/.test(callee)) {
        if (isE2e) e2eTestCount += 1;
        const bodyArg = node.arguments[1];
        if (bodyArg) {
          const bodyText = bodyArg.getText(sf);
          if (!/\b(expect|assert|toHave|toBe|toEqual|toThrow)\b/.test(bodyText)) {
            findings.push({
              severity: 'error',
              category: 'anti_pattern',
              file: relPath,
              line,
              message: `Test case appears to contain no assertions.`,
              fixDirective: 'Add explicit assertions verifying expected outcomes.'
            });
          }
          if (isE2e && /\bfor\s*\(/.test(bodyText) && /invalid|error|validation/i.test(bodyText)) {
            findings.push({
              severity: 'warning',
              category: 'pyramid_balance',
              file: relPath,
              line,
              message: 'Looping over validation permutations inside an E2E spec is a Testing Pyramid anti-pattern.',
              fixDirective: 'Push combinatorial validation checks down to Layer 1 (Unit) or Layer 2 (Component/Integration).'
            });
          }
        }
      }
    }

    // Hardcoded secret patterns
    if (ts.isStringLiteral(node) && /(sk_live_|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/.test(node.text)) {
      findings.push({
        severity: 'error',
        category: 'anti_pattern',
        file: relPath,
        line,
        message: 'Possible hardcoded credential/secret literal in test file.',
        fixDirective: 'Move credentials to environment variables or Golden YAML sandbox fixtures.'
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  if (isE2e && e2eTestCount > 6) {
    findings.push({
      severity: 'warning',
      category: 'pyramid_balance',
      file: relPath,
      line: 1,
      message: `E2E file contains ${e2eTestCount} test cases (> 6). High E2E density often signals lower-layer logic leaking into E2E.`,
      fixDirective: 'Audit scenarios and move non-journey edge cases down to unit, integration, or contract layers.'
    });
  }

  return findings;
}

function checkPythonTestFile(relPath: string, content: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/\btime\.sleep\s*\(/.test(line)) {
      findings.push({
        severity: 'error',
        category: 'anti_pattern',
        file: relPath,
        line: i + 1,
        message: 'Hard sleep "time.sleep" inside Python test causes flake and slow feedback.',
        fixDirective: 'Use deterministic mocks, freezegun/clock injection, or event-driven waits.'
      });
    }
    if (/(sk_live_|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/.test(line)) {
      findings.push({
        severity: 'error',
        category: 'anti_pattern',
        file: relPath,
        line: i + 1,
        message: 'Possible hardcoded secret literal in Python test.',
        fixDirective: 'Move credentials to env vars or Golden YAML sandbox fixtures.'
      });
    }
  }
  return findings;
}

function checkGoTestFile(relPath: string, content: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const lines = content.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/\btime\.Sleep\s*\(/.test(line)) {
      findings.push({
        severity: 'error',
        category: 'anti_pattern',
        file: relPath,
        line: i + 1,
        message: 'Hard sleep "time.Sleep" inside Go test causes flake and slow feedback.',
        fixDirective: 'Use channels, context deadlines, or deterministic polling helpers.'
      });
    }
    if (/(sk_live_|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/.test(line)) {
      findings.push({
        severity: 'error',
        category: 'anti_pattern',
        file: relPath,
        line: i + 1,
        message: 'Possible hardcoded secret literal in Go test.',
        fixDirective: 'Use env vars or synthetic test fixtures.'
      });
    }
  }

  return findings;
}

function collectNormalizedBlocks(
  relPath: string,
  content: string,
  map: Map<string, Array<{ file: string; line: number; preview: string }>>
): void {
  const rawLines = content.split('\n');
  const significant: Array<{ line: number; norm: string }> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i]!.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('import ') || trimmed.length < 12) {
      continue;
    }
    significant.push({
      line: i + 1,
      norm: trimmed.replace(/\s+/g, ' ')
    });
  }

  const WINDOW = 5;
  for (let i = 0; i <= significant.length - WINDOW; i++) {
    const slice = significant.slice(i, i + WINDOW);
    const joined = slice.map((s) => s.norm).join('\n');
    const hash = createHash('sha256').update(joined).digest('hex').slice(0, 16);
    const arr = map.get(hash) ?? [];
    arr.push({
      file: relPath,
      line: slice[0]!.line,
      preview: slice[0]!.norm.slice(0, 60)
    });
    map.set(hash, arr);
  }
}

function getCallee(expr: ts.LeftHandSideExpression): string {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) {
    return `${getCallee(expr.expression as ts.LeftHandSideExpression)}.${expr.name.text}`;
  }
  return '';
}
