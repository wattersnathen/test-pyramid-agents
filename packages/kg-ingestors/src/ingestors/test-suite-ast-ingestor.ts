import ts from 'typescript';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { PyramidLayer, TpaConfig } from '@tpa/core';
import type { KgEdgeInput, KgNodeInput } from '@tpa/kg';
import type { IngestDelta, IngestFileContext, KgIngestor } from '../interface.js';

interface ExtractedTestCase {
  name: string;
  suite?: string;
  line: number;
}

interface ExtractedHelper {
  name: string;
  kind: 'Helper' | 'Fixture';
}

interface ParsedTestFile {
  language: 'typescript' | 'go' | 'python';
  layer: PyramidLayer;
  tests: ExtractedTestCase[];
  helpers: ExtractedHelper[];
  importedHelpers: string[];
  referencedPaths: string[];
}

export class TestSuiteAstIngestor implements KgIngestor {
  readonly name = 'test-suite-ast';
  private goAvailable: boolean | null = null;

  getPatterns(config: TpaConfig): string[] {
    return config.kg.sources.testGlobs;
  }

  supports(relativePath: string): boolean {
    return (
      /\.(test|spec)\.(ts|tsx|js|jsx|mts|mjs)$/.test(relativePath) ||
      /_test\.go$/.test(relativePath) ||
      /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(relativePath)
    );
  }

  async ingest(ctx: IngestFileContext): Promise<IngestDelta> {
    const parsed = ctx.relativePath.endsWith('_test.go')
      ? this.parseGoTestFile(ctx.relativePath, ctx.content)
      : ctx.relativePath.endsWith('.py')
        ? parsePythonTestFile(ctx.relativePath, ctx.content)
        : this.parseTsTestFile(ctx.relativePath, ctx.content);

    const fileNodeId = `testfile:${ctx.relativePath}`;
    const domain = inferDomainFromTestPath(ctx.relativePath);
    const nodes: KgNodeInput[] = [
      {
        id: fileNodeId,
        kind: 'TestFile',
        name: basename(ctx.relativePath),
        summary: `${parsed.language} ${parsed.layer} test file with ${parsed.tests.length} test cases`,
        filePath: ctx.relativePath,
        layer: parsed.layer,
        domain,
        sourceIngestor: this.name,
        contentHash: ctx.contentHash,
        metadata: {
          language: parsed.language,
          testCount: parsed.tests.length,
          importedHelpers: parsed.importedHelpers
        }
      }
    ];
    const edges: KgEdgeInput[] = [];

    for (const tc of parsed.tests) {
      const fullName = tc.suite ? `${tc.suite} > ${tc.name}` : tc.name;
      const testId = `testcase:${ctx.relativePath}#${slugify(fullName)}`;
      nodes.push({
        id: testId,
        kind: 'TestCase',
        name: fullName,
        summary: `${parsed.layer} test case in ${ctx.relativePath}:${tc.line}`,
        filePath: ctx.relativePath,
        layer: parsed.layer,
        domain,
        sourceIngestor: this.name,
        contentHash: ctx.contentHash,
        metadata: { line: tc.line, language: parsed.language }
      });
      edges.push({ sourceId: fileNodeId, targetId: testId, relation: 'CONTAINS' });

      for (const apiPath of parsed.referencedPaths) {
        for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
          const epNode = await ctx.store.getNode(`endpoint:${method}:${apiPath}`);
          if (epNode) {
            edges.push({
              sourceId: testId,
              targetId: epNode.id,
              relation: 'COVERS_ENDPOINT'
            });
          }
        }
      }
    }

    for (const helper of parsed.helpers) {
      const helperId = `${helper.kind.toLowerCase()}:${ctx.relativePath}#${helper.name}`;
      nodes.push({
        id: helperId,
        kind: helper.kind,
        name: helper.name,
        summary: `Reusable ${helper.kind.toLowerCase()} in ${ctx.relativePath}`,
        filePath: ctx.relativePath,
        layer: parsed.layer,
        domain,
        sourceIngestor: this.name,
        contentHash: ctx.contentHash
      });
      edges.push({
        sourceId: fileNodeId,
        targetId: helperId,
        relation: helper.kind === 'Fixture' ? 'USES_FIXTURE' : 'USES_HELPER'
      });
    }

    return { nodes, edges };
  }

  private parseTsTestFile(relativePath: string, content: string): ParsedTestFile {
    const sf = ts.createSourceFile(relativePath, content, ts.ScriptTarget.Latest, true);
    const tests: ExtractedTestCase[] = [];
    const helpers: ExtractedHelper[] = [];
    const importedHelpers: string[] = [];
    const referencedPaths = extractApiPaths(content);
    let usesPlaywright = false;
    let usesHttpOrDom = false;

    const visit = (node: ts.Node, suiteStack: string[]) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const mod = node.moduleSpecifier.text;
        if (mod.includes('@playwright/test')) usesPlaywright = true;
        if (mod.includes('testing-library') || mod.includes('supertest') || mod.includes('happy-dom')) {
          usesHttpOrDom = true;
        }
        if (mod.includes('helper') || mod.includes('fixture') || mod.includes('seed')) {
          importedHelpers.push(mod);
        }
      }

      if (ts.isFunctionDeclaration(node) && node.name) {
        const isExported = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
        const fnName = node.name.text;
        if (isExported || /^(create|seed|build|make|setup|fixture)/i.test(fnName)) {
          helpers.push({
            name: fnName,
            kind: /fixture|seed/i.test(fnName) ? 'Fixture' : 'Helper'
          });
        }
      }

      if (ts.isCallExpression(node)) {
        const callee = getCalleeName(node.expression);
        const firstArg = node.arguments[0];
        const label =
          firstArg && (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg))
            ? firstArg.text
            : null;

        if (label && /^(describe|test\.describe)$/.test(callee)) {
          const nextStack = [...suiteStack, label];
          ts.forEachChild(node, (child) => visit(child, nextStack));
          return;
        }

        if (label && /^(it|test|it\.only|test\.only|it\.skip|test\.skip)$/.test(callee)) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          tests.push({
            name: label,
            suite: suiteStack.join(' > ') || undefined,
            line: pos.line + 1
          });
        }
      }

      ts.forEachChild(node, (child) => visit(child, suiteStack));
    };

    visit(sf, []);

    const layer = inferLayer(relativePath, { usesPlaywright, usesHttpOrDom, content });
    return {
      language: 'typescript',
      layer,
      tests,
      helpers,
      importedHelpers,
      referencedPaths
    };
  }

  private parseGoTestFile(relativePath: string, content: string): ParsedTestFile {
    const astResult = this.tryParseGoWithGoParser(content);
    if (astResult) {
      return {
        language: 'go',
        layer: inferLayer(relativePath, {
          usesPlaywright: false,
          usesHttpOrDom: astResult.imports.some((i) =>
            ['net/http/httptest', 'database/sql', 'net/http'].includes(i)
          ),
          content
        }),
        tests: astResult.tests,
        helpers: astResult.helpers.map((h) => ({ name: h, kind: 'Helper' })),
        importedHelpers: astResult.imports.filter((i) => i.includes('testutil') || i.includes('fixture')),
        referencedPaths: extractApiPaths(content)
      };
    }

    // Pure-TS fallback when `go` binary is absent
    return parseGoTestFileFallback(relativePath, content);
  }

  private tryParseGoWithGoParser(
    content: string
  ): { tests: ExtractedTestCase[]; helpers: string[]; imports: string[] } | null {
    if (this.goAvailable === false) return null;
    if (this.goAvailable === null) {
      try {
        execFileSync('go', ['version'], { stdio: 'ignore' });
        this.goAvailable = true;
      } catch {
        this.goAvailable = false;
        return null;
      }
    }

    const tmp = mkdtempSync(join(tmpdir(), 'tpa-go-ast-'));
    try {
      const targetFile = join(tmp, 'target_test.go');
      const parserFile = join(tmp, 'extract.go');
      writeFileSync(targetFile, content, 'utf8');
      writeFileSync(parserFile, GO_AST_EXTRACTOR_SOURCE, 'utf8');
      const stdout = execFileSync('go', ['run', parserFile, targetFile], {
        encoding: 'utf8',
        timeout: 10000,
        stdio: ['ignore', 'pipe', 'ignore']
      });
      return JSON.parse(stdout) as {
        tests: ExtractedTestCase[];
        helpers: string[];
        imports: string[];
      };
    } catch {
      return null;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}

export function parsePythonTestFile(relativePath: string, content: string): ParsedTestFile {
  const lines = content.split('\n');
  const tests: ExtractedTestCase[] = [];
  const helpers: ExtractedHelper[] = [];
  let currentClass: string | undefined;
  let nextIsFixture = false;
  const usesHttpOrDb = /\b(TestClient|httpx|requests|sqlalchemy|psycopg|pytest_django)\b/.test(
    content
  );

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*@pytest\.fixture/.test(line)) {
      nextIsFixture = true;
      continue;
    }
    const cls = line.match(/^class\s+(Test[A-Za-z0-9_]+)/);
    if (cls) {
      currentClass = cls[1]!;
      continue;
    }
    if (/^\S/.test(line) && !line.startsWith('#') && !line.startsWith('@')) {
      currentClass = undefined;
    }
    const fn = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z0-9_]+)\s*\(/);
    if (fn) {
      const name = fn[1]!;
      if (nextIsFixture) {
        helpers.push({ name, kind: 'Fixture' });
        nextIsFixture = false;
      } else if (name.startsWith('test_')) {
        tests.push({
          name,
          suite: currentClass,
          line: i + 1
        });
      }
    }
  }

  return {
    language: 'python',
    layer: inferLayer(relativePath, {
      usesPlaywright: /\bplaywright\b/.test(content),
      usesHttpOrDom: usesHttpOrDb,
      content
    }),
    tests,
    helpers,
    importedHelpers: [],
    referencedPaths: extractApiPaths(content)
  };
}

export function parseGoTestFileFallback(relativePath: string, content: string): ParsedTestFile {
  const lines = content.split('\n');
  const tests: ExtractedTestCase[] = [];
  const helpers: ExtractedHelper[] = [];
  const imports: string[] = [];
  let currentFunc: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const impMatch = line.match(/"([^"]+)"/);
    if (impMatch && /import|^\s+"/.test(line)) {
      imports.push(impMatch[1]!);
    }
    const fnMatch = line.match(/^func\s+(Test[A-Za-z0-9_]+)\s*\(/);
    if (fnMatch) {
      currentFunc = fnMatch[1]!;
      tests.push({ name: currentFunc, line: i + 1 });
      continue;
    }
    const helperFn = line.match(/^func\s+([a-zA-Z0-9_]+)\s*\([^)]*\*testing\.T/);
    if (helperFn && !helperFn[1]!.startsWith('Test')) {
      helpers.push({ name: helperFn[1]!, kind: 'Helper' });
      continue;
    }
    const subMatch = line.match(/t\.Run\(\s*"([^"]+)"/);
    if (subMatch && currentFunc) {
      tests.push({ name: subMatch[1]!, suite: currentFunc, line: i + 1 });
    }
  }

  return {
    language: 'go',
    layer: inferLayer(relativePath, {
      usesPlaywright: false,
      usesHttpOrDom: imports.some((i) =>
        ['net/http/httptest', 'database/sql', 'net/http'].includes(i)
      ),
      content
    }),
    tests,
    helpers,
    importedHelpers: [],
    referencedPaths: extractApiPaths(content)
  };
}

function getCalleeName(expr: ts.LeftHandSideExpression): string {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) {
    return `${getCalleeName(expr.expression as ts.LeftHandSideExpression)}.${expr.name.text}`;
  }
  return '';
}

function inferLayer(
  relativePath: string,
  hints: { usesPlaywright: boolean; usesHttpOrDom: boolean; content: string }
): PyramidLayer {
  const lower = relativePath.toLowerCase();
  if (hints.usesPlaywright || /(^|\/)(e2e|playwright|journeys)\//.test(lower) || lower.endsWith('.e2e.spec.ts')) {
    return 'e2e';
  }
  if (/(^|\/)(contract|contracts|openapi|schema)\//.test(lower) || lower.includes('openapi')) {
    return 'contract';
  }
  if (
    /(^|\/)(integration|component|components|httpapi|api)\//.test(lower) ||
    hints.usesHttpOrDom
  ) {
    return 'integration';
  }
  return 'unit';
}

function inferDomainFromTestPath(relativePath: string): string {
  const parts = relativePath.toLowerCase().split('/');
  for (const part of parts.reverse()) {
    const clean = part.replace(/\.(test|spec)\.[a-z]+$|_test\.go$/i, '');
    if (!['tests', 'test', 'unit', 'integration', 'contract', 'e2e', 'component', 'web', 'backend-go'].includes(clean) && clean.length > 1) {
      return clean;
    }
  }
  return 'general';
}

function extractApiPaths(content: string): string[] {
  const matches = content.match(/\/api\/[a-zA-Z0-9_/{}-]+/g) ?? [];
  return [...new Set(matches)];
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

const GO_AST_EXTRACTOR_SOURCE = `package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strings"
)

type TestCase struct {
	Name  string \`json:"name"\`
	Suite string \`json:"suite,omitempty"\`
	Line  int    \`json:"line"\`
}

type Result struct {
	Tests   []TestCase \`json:"tests"\`
	Helpers []string   \`json:"helpers"\`
	Imports []string   \`json:"imports"\`
}

func main() {
	if len(os.Args) < 2 {
		os.Exit(1)
	}
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, os.Args[1], nil, 0)
	if err != nil {
		os.Exit(1)
	}
	res := Result{Tests: []TestCase{}, Helpers: []string{}, Imports: []string{}}
	for _, imp := range f.Imports {
		res.Imports = append(res.Imports, strings.Trim(imp.Path.Value, "\\""))
	}
	for _, decl := range f.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Name == nil {
			continue
		}
		name := fn.Name.Name
		if strings.HasPrefix(name, "Test") {
			res.Tests = append(res.Tests, TestCase{
				Name: name,
				Line: fset.Position(fn.Pos()).Line,
			})
			ast.Inspect(fn.Body, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok {
					return true
				}
				sel, ok := call.Fun.(*ast.SelectorExpr)
				if ok && sel.Sel.Name == "Run" && len(call.Args) >= 1 {
					if lit, ok := call.Args[0].(*ast.BasicLit); ok {
						res.Tests = append(res.Tests, TestCase{
							Name:  strings.Trim(lit.Value, "\\""),
							Suite: name,
							Line:  fset.Position(call.Pos()).Line,
						})
					}
				}
				return true
			})
		} else if fn.Body != nil {
			isHelper := false
			ast.Inspect(fn.Body, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if ok {
					if sel, ok := call.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "Helper" {
						isHelper = true
					}
				}
				return !isHelper
			})
			if isHelper {
				res.Helpers = append(res.Helpers, name)
			}
		}
	}
	_ = json.NewEncoder(os.Stdout).Encode(res)
}
`;
