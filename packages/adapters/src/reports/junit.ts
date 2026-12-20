import type { PyramidLayer } from '@tpa/core';
import { buildCtrfReport, type CtrfReport, type CtrfTestEntry } from './ctrf.js';

/**
 * Lightweight, zero-dependency JUnit XML -> CTRF parser so any runner emitting JUnit XML
 * (pytest, Go gotestsum, Maven/Gradle, Jest, Vitest, Playwright) can be triaged uniformly.
 */
export function parseJunitXmlToCtrf(
  xml: string,
  options: { toolName?: string; defaultLayer?: PyramidLayer } = {}
): CtrfReport {
  const now = Date.now();
  const tests: CtrfTestEntry[] = [];
  const testcaseRe = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;

  let match: RegExpExecArray | null;
  while ((match = testcaseRe.exec(xml)) !== null) {
    const attrs = parseAttrs(match[1] ?? '');
    const body = match[2] ?? '';
    const name = attrs.name ?? 'unnamed-test';
    const suite = attrs.classname ?? undefined;
    const duration = Math.round((Number(attrs.time ?? 0) || 0) * 1000);
    const filePath = attrs.file ?? undefined;

    let status: CtrfTestEntry['status'] = 'passed';
    let message: string | undefined;
    let trace: string | undefined;

    const failMatch = body.match(/<(failure|error)\b([^>]*)>([\s\S]*?)<\/\1>/);
    const skipMatch = body.match(/<skipped\b[^>]*\/?>/);

    if (failMatch) {
      status = 'failed';
      const fAttrs = parseAttrs(failMatch[2] ?? '');
      const rawBody = decodeXml(failMatch[3] ?? '').trim();
      message = decodeXml(fAttrs.message ?? rawBody.split('\n')[0] ?? 'Test failure');
      trace = rawBody;
    } else if (skipMatch) {
      status = 'skipped';
    }

    tests.push({
      name: suite ? `${suite} > ${name}` : name,
      suite,
      filePath,
      status,
      duration,
      layer: options.defaultLayer ?? inferLayerFromPath(filePath ?? suite ?? name),
      ...(message ? { message } : {}),
      ...(trace ? { trace } : {})
    });
  }

  const totalDuration = tests.reduce((sum, t) => sum + t.duration, 0);
  return buildCtrfReport(options.toolName ?? 'junit', tests, now, now + totalDuration);
}

function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_:-]+)="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    out[m[1]!] = decodeXml(m[2]!);
  }
  return out;
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function inferLayerFromPath(hint: string): PyramidLayer {
  const lower = hint.toLowerCase();
  if (lower.includes('e2e') || lower.includes('playwright')) return 'e2e';
  if (lower.includes('contract') || lower.includes('openapi')) return 'contract';
  if (lower.includes('integration') || lower.includes('component') || lower.includes('httpapi')) {
    return 'integration';
  }
  return 'unit';
}
