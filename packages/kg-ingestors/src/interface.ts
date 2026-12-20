import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { TpaConfig } from '@tpa/core';
import type {
  EmbeddingProvider,
  KgChunkInput,
  KgEdgeInput,
  KgNodeInput,
  KnowledgeGraphStore
} from '@tpa/kg';

export interface IngestFileContext {
  projectRoot: string;
  absolutePath: string;
  relativePath: string;
  content: string;
  contentHash: string;
  store: KnowledgeGraphStore;
  embeddings: EmbeddingProvider;
  config: TpaConfig;
}

export interface IngestDelta {
  nodes: KgNodeInput[];
  edges: KgEdgeInput[];
  chunks?: KgChunkInput[];
}

export interface KgIngestor {
  readonly name: string;
  /** File globs (from config or custom) this ingestor claims */
  getPatterns(config: TpaConfig): string[];
  supports(relativePath: string): boolean;
  ingest(ctx: IngestFileContext): Promise<IngestDelta>;
}

export interface IngestRunSummary {
  mode: 'incremental' | 'full';
  scannedFiles: number;
  ingestedFiles: number;
  skippedUnchanged: number;
  removedDeleted: number;
  nodesUpserted: number;
  edgesUpserted: number;
  chunksUpserted: number;
  byIngestor: Record<string, { ingested: number; skipped: number }>;
}

export class IncrementalIngestionRunner {
  constructor(
    private readonly store: KnowledgeGraphStore,
    private readonly embeddings: EmbeddingProvider,
    private readonly ingestors: KgIngestor[]
  ) {}

  async run(options: {
    projectRoot: string;
    config: TpaConfig;
    full?: boolean;
    gitDiffBase?: string;
  }): Promise<IngestRunSummary> {
    const projectRoot = resolve(options.projectRoot);
    const mode = options.full ? 'full' : 'incremental';
    const allFiles = walkProjectFiles(projectRoot);
    const changedByGit =
      !options.full && options.gitDiffBase
        ? getGitChangedFiles(projectRoot, options.gitDiffBase)
        : null;

    const summary: IngestRunSummary = {
      mode,
      scannedFiles: 0,
      ingestedFiles: 0,
      skippedUnchanged: 0,
      removedDeleted: 0,
      nodesUpserted: 0,
      edgesUpserted: 0,
      chunksUpserted: 0,
      byIngestor: {}
    };

    for (const ingestor of this.ingestors) {
      summary.byIngestor[ingestor.name] = { ingested: 0, skipped: 0 };
      const patterns = ingestor.getPatterns(options.config);
      const matched = allFiles.filter(
        (rel) => matchesAnyGlob(rel, patterns) && ingestor.supports(rel)
      );
      const matchedSet = new Set(matched);

      // Remove stale records for files that were deleted since last run
      const prevStates = await this.store.listIngestStates(ingestor.name);
      for (const prev of prevStates) {
        if (!matchedSet.has(prev.sourcePath)) {
          await this.store.deleteNodesBySourcePath(prev.sourcePath, ingestor.name);
          await this.store.deleteIngestState(prev.sourcePath, ingestor.name);
          summary.removedDeleted += 1;
        }
      }

      for (const relPath of matched) {
        summary.scannedFiles += 1;
        if (changedByGit && !changedByGit.has(relPath)) {
          const prev = await this.store.getIngestState(relPath, ingestor.name);
          if (prev) {
            summary.skippedUnchanged += 1;
            summary.byIngestor[ingestor.name]!.skipped += 1;
            continue;
          }
        }

        const absPath = join(projectRoot, relPath);
        if (!existsSync(absPath)) continue;
        const content = readFileSync(absPath, 'utf8');
        const contentHash = sha256(content);

        if (!options.full) {
          const prev = await this.store.getIngestState(relPath, ingestor.name);
          if (prev && prev.contentHash === contentHash) {
            summary.skippedUnchanged += 1;
            summary.byIngestor[ingestor.name]!.skipped += 1;
            continue;
          }
        }

        // Replace nodes previously produced by this ingestor for this file
        await this.store.deleteNodesBySourcePath(relPath, ingestor.name);

        const delta = await ingestor.ingest({
          projectRoot,
          absolutePath: absPath,
          relativePath: relPath,
          content,
          contentHash,
          store: this.store,
          embeddings: this.embeddings,
          config: options.config
        });

        await this.store.upsertNodes(delta.nodes);
        await this.store.upsertEdges(delta.edges);
        for (const chunk of delta.chunks ?? []) {
          await this.store.upsertChunk(chunk);
        }

        await this.store.setIngestState({
          sourcePath: relPath,
          ingestorName: ingestor.name,
          contentHash
        });

        summary.ingestedFiles += 1;
        summary.byIngestor[ingestor.name]!.ingested += 1;
        summary.nodesUpserted += delta.nodes.length;
        summary.edgesUpserted += delta.edges.length;
        summary.chunksUpserted += delta.chunks?.length ?? 0;
      }
    }

    return summary;
  }
}

export function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.tpa',
  'dist',
  'build',
  'coverage',
  '.next',
  'playwright-report',
  'test-results',
  'vendor'
]);

export function walkProjectFiles(rootDir: string): string[] {
  const results: string[] = [];
  const visit = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        results.push(relative(rootDir, full).replace(/\\/g, '/'));
      }
    }
  };
  if (existsSync(rootDir)) visit(rootDir);
  return results.sort();
}

export function matchesAnyGlob(relPath: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(relPath));
}

export function globToRegExp(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === '*' && normalized[i + 1] === '*') {
      if (normalized[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 3;
      } else {
        re += '.*';
        i += 2;
      }
    } else if (ch === '*') {
      re += '[^/]*';
      i += 1;
    } else if (ch === '?') {
      re += '[^/]';
      i += 1;
    } else if ('+.^$()|[]{}'.includes(ch)) {
      re += `\\${ch}`;
      i += 1;
    } else {
      re += ch;
      i += 1;
    }
  }
  re += '$';
  return new RegExp(re);
}

function getGitChangedFiles(projectRoot: string, baseRef: string): Set<string> | null {
  try {
    const out = execFileSync('git', ['diff', '--name-only', baseRef], {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return new Set(
      `${out}\n${untracked}`
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
    );
  } catch {
    return null;
  }
}
