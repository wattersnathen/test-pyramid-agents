import { basename } from 'node:path';
import type { TpaConfig } from '@tpa/core';
import type { KgChunkInput, KgEdgeInput, KgNodeInput } from '@tpa/kg';
import { sha256, type IngestDelta, type IngestFileContext, type KgIngestor } from '../interface.js';

interface MarkdownSection {
  headingPath: string;
  content: string;
}

export class MarkdownDocsIngestor implements KgIngestor {
  readonly name = 'markdown-docs';

  getPatterns(config: TpaConfig): string[] {
    return config.kg.sources.docs;
  }

  supports(relativePath: string): boolean {
    return /\.md$/i.test(relativePath);
  }

  async ingest(ctx: IngestFileContext): Promise<IngestDelta> {
    const sections = splitMarkdownByHeadings(ctx.content, basename(ctx.relativePath, '.md'));
    const docNodeId = `doc:${ctx.relativePath}`;
    const title = sections[0]?.headingPath.split(' > ')[0] ?? basename(ctx.relativePath);
    const domain = basename(ctx.relativePath, '.md').toLowerCase().replace(/[^a-z0-9]+/g, '-');

    const nodes: KgNodeInput[] = [
      {
        id: docNodeId,
        kind: 'DocChunk',
        name: title,
        summary: `Product documentation (${sections.length} sections) from ${ctx.relativePath}`,
        filePath: ctx.relativePath,
        domain,
        sourceIngestor: this.name,
        contentHash: ctx.contentHash,
        metadata: { sectionCount: sections.length }
      }
    ];
    const edges: KgEdgeInput[] = [];

    const embeddings = await ctx.embeddings.embed(
      sections.map((s) => `${s.headingPath}\n${s.content}`)
    );

    const chunks: KgChunkInput[] = [];
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i]!;
      const chunkId = `chunk:${ctx.relativePath}#${i}`;
      chunks.push({
        id: chunkId,
        nodeId: docNodeId,
        headingPath: sec.headingPath,
        content: sec.content,
        embedding: embeddings[i],
        contentHash: sha256(`${sec.headingPath}:${sec.content}`)
      });

      // Auto-link doc node to referenced OpenAPI endpoints (e.g. `POST /api/orders`)
      const epRefs = sec.content.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[a-zA-Z0-9_/{}-]+)/g);
      for (const m of epRefs) {
        const targetId = `endpoint:${m[1]!.toUpperCase()}:${m[2]!}`;
        edges.push({
          sourceId: docNodeId,
          targetId,
          relation: 'DOCUMENTS',
          metadata: { headingPath: sec.headingPath }
        });
      }
    }

    return { nodes, edges, chunks };
  }
}

export function splitMarkdownByHeadings(markdown: string, fallbackTitle: string): MarkdownSection[] {
  const lines = markdown.split('\n');
  const stack: Array<{ level: number; text: string }> = [];
  const sections: MarkdownSection[] = [];
  let currentLines: string[] = [];
  let inCodeFence = false;

  const flush = () => {
    const body = currentLines.join('\n').trim();
    if (!body) return;
    const headingPath =
      stack.length > 0 ? stack.map((h) => h.text).join(' > ') : fallbackTitle;
    // Keep chunks compact (~1200 chars) for crisp retrieval
    if (body.length <= 1200) {
      sections.push({ headingPath, content: body });
    } else {
      const paragraphs = body.split(/\n\n+/);
      let acc = '';
      for (const p of paragraphs) {
        if ((acc + '\n\n' + p).length > 1200 && acc) {
          sections.push({ headingPath, content: acc.trim() });
          acc = p;
        } else {
          acc = acc ? `${acc}\n\n${p}` : p;
        }
      }
      if (acc.trim()) sections.push({ headingPath, content: acc.trim() });
    }
    currentLines = [];
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      currentLines.push(line);
      continue;
    }
    if (!inCodeFence) {
      const match = line.match(/^(#{1,4})\s+(.+?)\s*$/);
      if (match) {
        flush();
        const level = match[1]!.length;
        const text = match[2]!.trim();
        while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
          stack.pop();
        }
        stack.push({ level, text });
        continue;
      }
    }
    currentLines.push(line);
  }
  flush();

  return sections;
}
