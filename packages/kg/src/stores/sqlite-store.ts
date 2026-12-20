import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import type { PyramidLayer } from '@tpa/core';
import { cosineSimilarity } from '../embeddings.js';
import type {
  KgChunk,
  KgChunkInput,
  KgEdge,
  KgEdgeInput,
  KgEdgeRelation,
  KgIngestState,
  KgNode,
  KgNodeInput,
  KgNodeKind,
  KgObservation,
  KgObservationInput,
  KgObservationKind,
  KgStats,
  KnowledgeGraphStore
} from '../types.js';

export class SqliteKnowledgeGraphStore implements KnowledgeGraphStore {
  readonly backend = 'sqlite' as const;
  private db: DatabaseSync | null = null;

  constructor(private readonly dbPath: string) {}

  async init(): Promise<void> {
    if (this.db) return;
    if (this.dbPath !== ':memory:') {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kg_nodes (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        summary TEXT NOT NULL,
        file_path TEXT,
        layer TEXT,
        domain TEXT,
        source_ingestor TEXT NOT NULL,
        content_hash TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        confidence REAL NOT NULL DEFAULT 1.0,
        last_verified_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_kg_nodes_kind ON kg_nodes(kind);
      CREATE INDEX IF NOT EXISTS idx_kg_nodes_layer ON kg_nodes(layer);
      CREATE INDEX IF NOT EXISTS idx_kg_nodes_file_path ON kg_nodes(file_path);
      CREATE INDEX IF NOT EXISTS idx_kg_nodes_domain ON kg_nodes(domain);

      CREATE VIRTUAL TABLE IF NOT EXISTS kg_nodes_fts USING fts5(
        node_id UNINDEXED,
        name,
        summary,
        file_path,
        domain,
        metadata_text
      );

      CREATE TABLE IF NOT EXISTS kg_edges (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        weight REAL NOT NULL DEFAULT 1.0,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_kg_edges_source ON kg_edges(source_id);
      CREATE INDEX IF NOT EXISTS idx_kg_edges_target ON kg_edges(target_id);
      CREATE INDEX IF NOT EXISTS idx_kg_edges_rel ON kg_edges(relation);

      CREATE TABLE IF NOT EXISTS kg_chunks (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        heading_path TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding_json TEXT,
        content_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_kg_chunks_node ON kg_chunks(node_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS kg_chunks_fts USING fts5(
        chunk_id UNINDEXED,
        heading_path,
        content
      );

      CREATE TABLE IF NOT EXISTS kg_observations (
        id TEXT PRIMARY KEY,
        node_id TEXT,
        kind TEXT NOT NULL,
        fingerprint TEXT NOT NULL UNIQUE,
        summary TEXT NOT NULL,
        evidence_json TEXT NOT NULL DEFAULT '{}',
        confidence REAL NOT NULL DEFAULT 0.8,
        occurrences INTEGER NOT NULL DEFAULT 1,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_kg_obs_kind ON kg_observations(kind);
      CREATE INDEX IF NOT EXISTS idx_kg_obs_fp ON kg_observations(fingerprint);

      CREATE VIRTUAL TABLE IF NOT EXISTS kg_observations_fts USING fts5(
        obs_id UNINDEXED,
        fingerprint,
        summary,
        evidence_text
      );

      CREATE TABLE IF NOT EXISTS kg_ingest_state (
        source_path TEXT NOT NULL,
        ingestor_name TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        last_ingested_at TEXT NOT NULL,
        PRIMARY KEY (source_path, ingestor_name)
      );
    `);
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private getDb(): DatabaseSync {
    if (!this.db) {
      throw new Error('SqliteKnowledgeGraphStore not initialized. Call init() first.');
    }
    return this.db;
  }

  async upsertNode(input: KgNodeInput): Promise<KgNode> {
    const db = this.getDb();
    const now = new Date().toISOString();
    const existing = await this.getNode(input.id);
    const createdAt = existing?.createdAt ?? now;
    const confidence = input.confidence ?? existing?.confidence ?? 1.0;
    const lastVerifiedAt = input.lastVerifiedAt ?? now;
    const metadata = input.metadata ?? {};
    const metadataJson = JSON.stringify(metadata);

    db.prepare(`
      INSERT INTO kg_nodes (
        id, kind, name, summary, file_path, layer, domain, source_ingestor,
        content_hash, metadata_json, confidence, last_verified_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        name = excluded.name,
        summary = excluded.summary,
        file_path = excluded.file_path,
        layer = excluded.layer,
        domain = excluded.domain,
        source_ingestor = excluded.source_ingestor,
        content_hash = excluded.content_hash,
        metadata_json = excluded.metadata_json,
        confidence = excluded.confidence,
        last_verified_at = excluded.last_verified_at,
        updated_at = excluded.updated_at
    `).run(
      input.id,
      input.kind,
      input.name,
      input.summary,
      input.filePath ?? null,
      input.layer ?? null,
      input.domain ?? null,
      input.sourceIngestor,
      input.contentHash ?? null,
      metadataJson,
      confidence,
      lastVerifiedAt,
      createdAt,
      now
    );

    db.prepare('DELETE FROM kg_nodes_fts WHERE node_id = ?').run(input.id);
    db.prepare(
      'INSERT INTO kg_nodes_fts (node_id, name, summary, file_path, domain, metadata_text) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      input.id,
      input.name,
      input.summary,
      input.filePath ?? '',
      input.domain ?? '',
      metadataJson
    );

    return {
      id: input.id,
      kind: input.kind,
      name: input.name,
      summary: input.summary,
      ...(input.filePath ? { filePath: input.filePath } : {}),
      ...(input.layer ? { layer: input.layer } : {}),
      ...(input.domain ? { domain: input.domain } : {}),
      sourceIngestor: input.sourceIngestor,
      ...(input.contentHash ? { contentHash: input.contentHash } : {}),
      metadata,
      confidence,
      lastVerifiedAt,
      createdAt,
      updatedAt: now
    };
  }

  async upsertNodes(nodes: KgNodeInput[]): Promise<void> {
    for (const node of nodes) {
      await this.upsertNode(node);
    }
  }

  async getNode(id: string): Promise<KgNode | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM kg_nodes WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapNodeRow(row) : null;
  }

  async deleteNodesBySourcePath(sourcePath: string, ingestorName: string): Promise<number> {
    const db = this.getDb();
    const rows = db
      .prepare('SELECT id FROM kg_nodes WHERE file_path = ? AND source_ingestor = ?')
      .all(sourcePath, ingestorName) as Array<{ id: string }>;

    for (const row of rows) {
      db.prepare('DELETE FROM kg_nodes_fts WHERE node_id = ?').run(row.id);
      db.prepare('DELETE FROM kg_edges WHERE source_id = ? OR target_id = ?').run(row.id, row.id);
      await this.deleteChunksByNodeId(row.id);
    }
    const res = db
      .prepare('DELETE FROM kg_nodes WHERE file_path = ? AND source_ingestor = ?')
      .run(sourcePath, ingestorName);
    return Number(res.changes ?? 0);
  }

  async upsertEdge(input: KgEdgeInput): Promise<KgEdge> {
    const db = this.getDb();
    const now = new Date().toISOString();
    const id = edgeId(input.sourceId, input.relation, input.targetId);
    const weight = input.weight ?? 1.0;
    const metadata = input.metadata ?? {};

    db.prepare(`
      INSERT INTO kg_edges (id, source_id, target_id, relation, weight, metadata_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        weight = excluded.weight,
        metadata_json = excluded.metadata_json,
        updated_at = excluded.updated_at
    `).run(id, input.sourceId, input.targetId, input.relation, weight, JSON.stringify(metadata), now);

    return {
      id,
      sourceId: input.sourceId,
      targetId: input.targetId,
      relation: input.relation,
      weight,
      metadata,
      updatedAt: now
    };
  }

  async upsertEdges(edges: KgEdgeInput[]): Promise<void> {
    for (const edge of edges) {
      await this.upsertEdge(edge);
    }
  }

  async getNeighbors(
    nodeIds: string[],
    options?: { relations?: KgEdgeRelation[]; depth?: number; limit?: number }
  ): Promise<{ nodes: KgNode[]; edges: KgEdge[] }> {
    const db = this.getDb();
    const maxDepth = Math.min(Math.max(options?.depth ?? 1, 1), 3);
    const limit = options?.limit ?? 50;
    const relations = options?.relations;

    const visitedNodes = new Set<string>(nodeIds);
    const collectedEdges = new Map<string, KgEdge>();
    let frontier = [...nodeIds];

    for (let hop = 0; hop < maxDepth && frontier.length > 0; hop++) {
      const nextFrontier = new Set<string>();
      for (const id of frontier) {
        const rows = db
          .prepare('SELECT * FROM kg_edges WHERE source_id = ? OR target_id = ?')
          .all(id, id) as Array<Record<string, unknown>>;
        for (const row of rows) {
          const edge = mapEdgeRow(row);
          if (relations && relations.length > 0 && !relations.includes(edge.relation)) continue;
          collectedEdges.set(edge.id, edge);
          const other = edge.sourceId === id ? edge.targetId : edge.sourceId;
          if (!visitedNodes.has(other) && visitedNodes.size < limit + nodeIds.length) {
            visitedNodes.add(other);
            nextFrontier.add(other);
          }
        }
      }
      frontier = [...nextFrontier];
    }

    const nodes: KgNode[] = [];
    for (const id of visitedNodes) {
      const node = await this.getNode(id);
      if (node) nodes.push(node);
      if (nodes.length >= limit) break;
    }
    return { nodes, edges: [...collectedEdges.values()].slice(0, limit * 2) };
  }

  async upsertChunk(input: KgChunkInput): Promise<void> {
    const db = this.getDb();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO kg_chunks (id, node_id, heading_path, content, embedding_json, content_hash, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        node_id = excluded.node_id,
        heading_path = excluded.heading_path,
        content = excluded.content,
        embedding_json = excluded.embedding_json,
        content_hash = excluded.content_hash,
        updated_at = excluded.updated_at
    `).run(
      input.id,
      input.nodeId,
      input.headingPath,
      input.content,
      input.embedding ? JSON.stringify(input.embedding) : null,
      input.contentHash,
      now
    );

    db.prepare('DELETE FROM kg_chunks_fts WHERE chunk_id = ?').run(input.id);
    db.prepare('INSERT INTO kg_chunks_fts (chunk_id, heading_path, content) VALUES (?, ?, ?)').run(
      input.id,
      input.headingPath,
      input.content
    );
  }

  async deleteChunksByNodeId(nodeId: string): Promise<void> {
    const db = this.getDb();
    const rows = db
      .prepare('SELECT id FROM kg_chunks WHERE node_id = ?')
      .all(nodeId) as Array<{ id: string }>;
    for (const row of rows) {
      db.prepare('DELETE FROM kg_chunks_fts WHERE chunk_id = ?').run(row.id);
    }
    db.prepare('DELETE FROM kg_chunks WHERE node_id = ?').run(nodeId);
  }

  async searchNodes(options: {
    query?: string;
    kinds?: KgNodeKind[];
    layers?: PyramidLayer[];
    domain?: string;
    pathPrefix?: string;
    limit?: number;
  }): Promise<KgNode[]> {
    const db = this.getDb();
    const limit = options.limit ?? 20;
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (options.kinds && options.kinds.length > 0) {
      where.push(`n.kind IN (${options.kinds.map(() => '?').join(', ')})`);
      params.push(...options.kinds);
    }
    if (options.layers && options.layers.length > 0) {
      where.push(`n.layer IN (${options.layers.map(() => '?').join(', ')})`);
      params.push(...options.layers);
    }
    if (options.domain) {
      where.push('LOWER(n.domain) = LOWER(?)');
      params.push(options.domain);
    }
    if (options.pathPrefix) {
      where.push('n.file_path LIKE ?');
      params.push(`${options.pathPrefix}%`);
    }

    const ftsQuery = options.query ? buildFtsQuery(options.query) : '';
    if (ftsQuery) {
      const clause = where.length > 0 ? `AND ${where.join(' AND ')}` : '';
      const sql = `
        SELECT n.*, bm25(kg_nodes_fts) AS rank
        FROM kg_nodes_fts f
        JOIN kg_nodes n ON n.id = f.node_id
        WHERE kg_nodes_fts MATCH ? ${clause}
        ORDER BY rank ASC, n.confidence DESC
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(ftsQuery, ...params, limit) as Array<Record<string, unknown>>;
      if (rows.length > 0) {
        return rows.map(mapNodeRow);
      }
      // Graceful LIKE fallback when punctuation/special tokens fail FTS matching
      const likeTerm = `%${options.query?.trim() ?? ''}%`;
      const likeWhere = [
        '(n.name LIKE ? OR n.summary LIKE ? OR COALESCE(n.file_path, \'\') LIKE ? OR n.metadata_json LIKE ?)',
        ...where
      ];
      const fallbackSql = `
        SELECT n.* FROM kg_nodes n
        WHERE ${likeWhere.join(' AND ')}
        ORDER BY n.confidence DESC, n.updated_at DESC
        LIMIT ?
      `;
      const fallbackRows = db
        .prepare(fallbackSql)
        .all(likeTerm, likeTerm, likeTerm, likeTerm, ...params, limit) as Array<
        Record<string, unknown>
      >;
      return fallbackRows.map(mapNodeRow);
    }

    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const sql = `SELECT n.* FROM kg_nodes n ${clause} ORDER BY n.confidence DESC, n.updated_at DESC LIMIT ?`;
    const rows = db.prepare(sql).all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map(mapNodeRow);
  }

  async searchChunks(options: {
    query: string;
    queryEmbedding?: number[];
    limit?: number;
  }): Promise<Array<{ chunk: KgChunk; score: number }>> {
    const db = this.getDb();
    const limit = options.limit ?? 8;

    // Hybrid scoring: combine FTS5 BM25 + optional vector cosine similarity
    const ftsScores = new Map<string, number>();
    const ftsQuery = buildFtsQuery(options.query);
    if (ftsQuery) {
      const rows = db
        .prepare(`
          SELECT c.*, bm25(kg_chunks_fts) AS rank
          FROM kg_chunks_fts f
          JOIN kg_chunks c ON c.id = f.chunk_id
          WHERE kg_chunks_fts MATCH ?
          ORDER BY rank ASC
          LIMIT ?
        `)
        .all(ftsQuery, limit * 3) as Array<Record<string, unknown>>;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!;
        ftsScores.set(String(row.id), 1 / (1 + i));
      }
    }

    if (options.queryEmbedding && options.queryEmbedding.length > 0) {
      const allEmbedded = db
        .prepare('SELECT * FROM kg_chunks WHERE embedding_json IS NOT NULL')
        .all() as Array<Record<string, unknown>>;

      const scored: Array<{ chunk: KgChunk; score: number }> = [];
      for (const row of allEmbedded) {
        const chunk = mapChunkRow(row);
        if (!chunk.embedding) continue;
        const vecScore = cosineSimilarity(options.queryEmbedding, chunk.embedding);
        const ftsScore = ftsScores.get(chunk.id) ?? 0;
        scored.push({ chunk, score: round4(vecScore * 0.7 + ftsScore * 0.3) });
      }
      if (scored.length > 0) {
        return scored.sort((a, b) => b.score - a.score).slice(0, limit);
      }
    }

    // Pure FTS5 fallback
    if (ftsScores.size > 0) {
      const out: Array<{ chunk: KgChunk; score: number }> = [];
      for (const [id, score] of ftsScores.entries()) {
        const row = db
          .prepare('SELECT * FROM kg_chunks WHERE id = ?')
          .get(id) as Record<string, unknown> | undefined;
        if (row) out.push({ chunk: mapChunkRow(row), score: round4(score) });
      }
      return out.sort((a, b) => b.score - a.score).slice(0, limit);
    }

    // LIKE fallback
    const like = `%${options.query.trim()}%`;
    const rows = db
      .prepare('SELECT * FROM kg_chunks WHERE heading_path LIKE ? OR content LIKE ? LIMIT ?')
      .all(like, like, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({ chunk: mapChunkRow(r), score: 0.25 }));
  }

  async recordObservation(input: KgObservationInput): Promise<KgObservation> {
    const db = this.getDb();
    const now = new Date().toISOString();
    const existing = db
      .prepare('SELECT * FROM kg_observations WHERE fingerprint = ?')
      .get(input.fingerprint) as Record<string, unknown> | undefined;

    const id = existing
      ? String(existing.id)
      : `obs:${createHash('sha256').update(input.fingerprint).digest('hex').slice(0, 12)}`;
    const occurrences = existing ? Number(existing.occurrences) + 1 : 1;
    const firstSeenAt = existing ? String(existing.first_seen_at) : now;
    const confidence = input.confidence ?? (existing ? Math.min(1, Number(existing.confidence) + 0.05) : 0.8);
    const evidence = input.evidence ?? {};
    const evidenceJson = JSON.stringify(evidence);

    db.prepare(`
      INSERT INTO kg_observations (
        id, node_id, kind, fingerprint, summary, evidence_json, confidence, occurrences, first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(fingerprint) DO UPDATE SET
        node_id = COALESCE(excluded.node_id, kg_observations.node_id),
        kind = excluded.kind,
        summary = excluded.summary,
        evidence_json = excluded.evidence_json,
        confidence = excluded.confidence,
        occurrences = excluded.occurrences,
        last_seen_at = excluded.last_seen_at
    `).run(
      id,
      input.nodeId ?? null,
      input.kind,
      input.fingerprint,
      input.summary,
      evidenceJson,
      confidence,
      occurrences,
      firstSeenAt,
      now
    );

    db.prepare('DELETE FROM kg_observations_fts WHERE obs_id = ?').run(id);
    db.prepare(
      'INSERT INTO kg_observations_fts (obs_id, fingerprint, summary, evidence_text) VALUES (?, ?, ?, ?)'
    ).run(id, input.fingerprint, input.summary, evidenceJson);

    return {
      id,
      ...(input.nodeId ? { nodeId: input.nodeId } : {}),
      kind: input.kind,
      fingerprint: input.fingerprint,
      summary: input.summary,
      evidence,
      confidence,
      occurrences,
      firstSeenAt,
      lastSeenAt: now
    };
  }

  async searchObservations(options: {
    query?: string;
    fingerprint?: string;
    kinds?: KgObservationKind[];
    limit?: number;
  }): Promise<KgObservation[]> {
    const db = this.getDb();
    const limit = options.limit ?? 10;

    if (options.fingerprint) {
      const exact = db
        .prepare('SELECT * FROM kg_observations WHERE fingerprint = ?')
        .get(options.fingerprint) as Record<string, unknown> | undefined;
      if (exact) {
        return [mapObservationRow(exact)];
      }
    }

    const where: string[] = [];
    const params: Array<string | number> = [];
    if (options.kinds && options.kinds.length > 0) {
      where.push(`o.kind IN (${options.kinds.map(() => '?').join(', ')})`);
      params.push(...options.kinds);
    }

    const ftsQuery = options.query ? buildFtsQuery(options.query) : '';
    if (ftsQuery) {
      const clause = where.length > 0 ? `AND ${where.join(' AND ')}` : '';
      const rows = db
        .prepare(`
          SELECT o.*, bm25(kg_observations_fts) AS rank
          FROM kg_observations_fts f
          JOIN kg_observations o ON o.id = f.obs_id
          WHERE kg_observations_fts MATCH ? ${clause}
          ORDER BY rank ASC, o.occurrences DESC
          LIMIT ?
        `)
        .all(ftsQuery, ...params, limit) as Array<Record<string, unknown>>;
      if (rows.length > 0) return rows.map(mapObservationRow);
    }

    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db
      .prepare(`SELECT o.* FROM kg_observations o ${clause} ORDER BY o.last_seen_at DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map(mapObservationRow);
  }

  async getIngestState(sourcePath: string, ingestorName: string): Promise<KgIngestState | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM kg_ingest_state WHERE source_path = ? AND ingestor_name = ?')
      .get(sourcePath, ingestorName) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      sourcePath: String(row.source_path),
      ingestorName: String(row.ingestor_name),
      contentHash: String(row.content_hash),
      lastIngestedAt: String(row.last_ingested_at)
    };
  }

  async setIngestState(state: Omit<KgIngestState, 'lastIngestedAt'>): Promise<void> {
    const now = new Date().toISOString();
    this.getDb()
      .prepare(`
        INSERT INTO kg_ingest_state (source_path, ingestor_name, content_hash, last_ingested_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(source_path, ingestor_name) DO UPDATE SET
          content_hash = excluded.content_hash,
          last_ingested_at = excluded.last_ingested_at
      `)
      .run(state.sourcePath, state.ingestorName, state.contentHash, now);
  }

  async listIngestStates(ingestorName?: string): Promise<KgIngestState[]> {
    const db = this.getDb();
    const rows = (
      ingestorName
        ? db.prepare('SELECT * FROM kg_ingest_state WHERE ingestor_name = ?').all(ingestorName)
        : db.prepare('SELECT * FROM kg_ingest_state').all()
    ) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      sourcePath: String(row.source_path),
      ingestorName: String(row.ingestor_name),
      contentHash: String(row.content_hash),
      lastIngestedAt: String(row.last_ingested_at)
    }));
  }

  async deleteIngestState(sourcePath: string, ingestorName: string): Promise<void> {
    this.getDb()
      .prepare('DELETE FROM kg_ingest_state WHERE source_path = ? AND ingestor_name = ?')
      .run(sourcePath, ingestorName);
  }

  async applyConfidenceDecay(options: {
    halfLifeDays: number;
    pruneBelowConfidence: number;
    now?: Date;
  }): Promise<{ decayedNodes: number; prunedNodes: number; decayedObservations: number }> {
    const db = this.getDb();
    const nowMs = (options.now ?? new Date()).getTime();
    const lambda = Math.LN2 / options.halfLifeDays;

    // Only decay agent-discovered facts/observations (golden seeds & deterministic AST ingestors stay authoritative)
    const nodes = db
      .prepare("SELECT id, confidence, last_verified_at FROM kg_nodes WHERE source_ingestor = 'agent'")
      .all() as Array<{ id: string; confidence: number; last_verified_at: string }>;

    let decayedNodes = 0;
    let prunedNodes = 0;
    for (const node of nodes) {
      const ageDays = Math.max(0, (nowMs - Date.parse(node.last_verified_at)) / 86_400_000);
      if (ageDays < 1) continue;
      const nextConf = round4(node.confidence * Math.exp(-lambda * ageDays));
      if (nextConf < options.pruneBelowConfidence) {
        db.prepare('DELETE FROM kg_nodes WHERE id = ?').run(node.id);
        db.prepare('DELETE FROM kg_nodes_fts WHERE node_id = ?').run(node.id);
        db.prepare('DELETE FROM kg_edges WHERE source_id = ? OR target_id = ?').run(node.id, node.id);
        prunedNodes += 1;
      } else if (nextConf !== node.confidence) {
        db.prepare('UPDATE kg_nodes SET confidence = ? WHERE id = ?').run(nextConf, node.id);
        decayedNodes += 1;
      }
    }

    const obsList = db
      .prepare('SELECT id, confidence, last_seen_at FROM kg_observations')
      .all() as Array<{ id: string; confidence: number; last_seen_at: string }>;
    let decayedObservations = 0;
    for (const obs of obsList) {
      const ageDays = Math.max(0, (nowMs - Date.parse(obs.last_seen_at)) / 86_400_000);
      if (ageDays < 1) continue;
      const nextConf = round4(obs.confidence * Math.exp(-lambda * ageDays));
      if (nextConf !== obs.confidence) {
        db.prepare('UPDATE kg_observations SET confidence = ? WHERE id = ?').run(nextConf, obs.id);
        decayedObservations += 1;
      }
    }

    return { decayedNodes, prunedNodes, decayedObservations };
  }

  async getStats(): Promise<KgStats> {
    const db = this.getDb();
    const totalNodes = Number(
      (db.prepare('SELECT COUNT(*) AS c FROM kg_nodes').get() as { c: number }).c
    );
    const totalEdges = Number(
      (db.prepare('SELECT COUNT(*) AS c FROM kg_edges').get() as { c: number }).c
    );
    const totalChunks = Number(
      (db.prepare('SELECT COUNT(*) AS c FROM kg_chunks').get() as { c: number }).c
    );
    const totalObservations = Number(
      (db.prepare('SELECT COUNT(*) AS c FROM kg_observations').get() as { c: number }).c
    );

    const kindRows = db
      .prepare('SELECT kind, COUNT(*) AS c FROM kg_nodes GROUP BY kind')
      .all() as Array<{ kind: string; c: number }>;
    const nodesByKind: Record<string, number> = {};
    for (const r of kindRows) nodesByKind[r.kind] = Number(r.c);

    const layerRows = db
      .prepare("SELECT layer, COUNT(*) AS c FROM kg_nodes WHERE kind = 'TestCase' AND layer IS NOT NULL GROUP BY layer")
      .all() as Array<{ layer: PyramidLayer; c: number }>;
    const testsByLayer: Record<PyramidLayer, number> = {
      unit: 0,
      integration: 0,
      contract: 0,
      e2e: 0
    };
    for (const r of layerRows) {
      if (r.layer in testsByLayer) testsByLayer[r.layer] = Number(r.c);
    }

    return {
      backend: 'sqlite',
      totalNodes,
      totalEdges,
      totalChunks,
      totalObservations,
      nodesByKind,
      testsByLayer
    };
  }
}

export function edgeId(sourceId: string, relation: KgEdgeRelation, targetId: string): string {
  return `${sourceId}|${relation}|${targetId}`;
}

export function buildFtsQuery(input: string): string {
  const tokens = input
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `${t}*`).join(' OR ');
}

function mapNodeRow(row: Record<string, unknown>): KgNode {
  return {
    id: String(row.id),
    kind: String(row.kind) as KgNodeKind,
    name: String(row.name),
    summary: String(row.summary),
    ...(row.file_path ? { filePath: String(row.file_path) } : {}),
    ...(row.layer ? { layer: String(row.layer) as PyramidLayer } : {}),
    ...(row.domain ? { domain: String(row.domain) } : {}),
    sourceIngestor: String(row.source_ingestor),
    ...(row.content_hash ? { contentHash: String(row.content_hash) } : {}),
    metadata: safeParseJson(row.metadata_json),
    confidence: Number(row.confidence),
    lastVerifiedAt: String(row.last_verified_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function mapEdgeRow(row: Record<string, unknown>): KgEdge {
  return {
    id: String(row.id),
    sourceId: String(row.source_id),
    targetId: String(row.target_id),
    relation: String(row.relation) as KgEdgeRelation,
    weight: Number(row.weight),
    metadata: safeParseJson(row.metadata_json),
    updatedAt: String(row.updated_at)
  };
}

function mapChunkRow(row: Record<string, unknown>): KgChunk {
  return {
    id: String(row.id),
    nodeId: String(row.node_id),
    headingPath: String(row.heading_path),
    content: String(row.content),
    ...(row.embedding_json ? { embedding: JSON.parse(String(row.embedding_json)) as number[] } : {}),
    contentHash: String(row.content_hash),
    updatedAt: String(row.updated_at)
  };
}

function mapObservationRow(row: Record<string, unknown>): KgObservation {
  return {
    id: String(row.id),
    ...(row.node_id ? { nodeId: String(row.node_id) } : {}),
    kind: String(row.kind) as KgObservationKind,
    fingerprint: String(row.fingerprint),
    summary: String(row.summary),
    evidence: safeParseJson(row.evidence_json),
    confidence: Number(row.confidence),
    occurrences: Number(row.occurrences),
    firstSeenAt: String(row.first_seen_at),
    lastSeenAt: String(row.last_seen_at)
  };
}

function safeParseJson(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
