import { Pool } from 'pg';
import { createHash } from 'node:crypto';
import type { PyramidLayer } from '@tpa/core';
import { edgeId } from './sqlite-store.js';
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

export interface PostgresStoreOptions {
  connectionString: string;
  enableApacheAge?: boolean;
}

/**
 * Enterprise Knowledge Graph backend backed by Postgres + pgvector + relational graph tables
 * (with optional Apache AGE Cypher graph projection).
 */
export class PostgresKnowledgeGraphStore implements KnowledgeGraphStore {
  readonly backend = 'postgres' as const;
  private pool: Pool | null = null;

  constructor(private readonly options: PostgresStoreOptions) {}

  async init(): Promise<void> {
    if (this.pool) return;
    this.pool = new Pool({ connectionString: this.options.connectionString });
    await this.pool.query('SELECT 1');
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }

  private getPool(): Pool {
    if (!this.pool) {
      throw new Error('PostgresKnowledgeGraphStore not initialized. Call init() first.');
    }
    return this.pool;
  }

  async upsertNode(input: KgNodeInput): Promise<KgNode> {
    const pool = this.getPool();
    const now = new Date().toISOString();
    const metadata = input.metadata ?? {};
    const confidence = input.confidence ?? 1.0;
    const lastVerifiedAt = input.lastVerifiedAt ?? now;

    const res = await pool.query(
      `
      INSERT INTO kg_nodes (
        id, kind, name, summary, file_path, layer, domain, source_ingestor,
        content_hash, metadata_json, confidence, last_verified_at, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$13)
      ON CONFLICT(id) DO UPDATE SET
        kind = EXCLUDED.kind,
        name = EXCLUDED.name,
        summary = EXCLUDED.summary,
        file_path = EXCLUDED.file_path,
        layer = EXCLUDED.layer,
        domain = EXCLUDED.domain,
        source_ingestor = EXCLUDED.source_ingestor,
        content_hash = EXCLUDED.content_hash,
        metadata_json = EXCLUDED.metadata_json,
        confidence = EXCLUDED.confidence,
        last_verified_at = EXCLUDED.last_verified_at,
        updated_at = EXCLUDED.updated_at
      RETURNING *
      `,
      [
        input.id,
        input.kind,
        input.name,
        input.summary,
        input.filePath ?? null,
        input.layer ?? null,
        input.domain ?? null,
        input.sourceIngestor,
        input.contentHash ?? null,
        JSON.stringify(metadata),
        confidence,
        lastVerifiedAt,
        now
      ]
    );
    return mapPgNode(res.rows[0]);
  }

  async upsertNodes(nodes: KgNodeInput[]): Promise<void> {
    for (const node of nodes) {
      await this.upsertNode(node);
    }
  }

  async getNode(id: string): Promise<KgNode | null> {
    const res = await this.getPool().query('SELECT * FROM kg_nodes WHERE id = $1', [id]);
    return res.rows[0] ? mapPgNode(res.rows[0]) : null;
  }

  async deleteNodesBySourcePath(sourcePath: string, ingestorName: string): Promise<number> {
    const res = await this.getPool().query(
      'DELETE FROM kg_nodes WHERE file_path = $1 AND source_ingestor = $2',
      [sourcePath, ingestorName]
    );
    return res.rowCount ?? 0;
  }

  async upsertEdge(input: KgEdgeInput): Promise<KgEdge> {
    const now = new Date().toISOString();
    const id = edgeId(input.sourceId, input.relation, input.targetId);
    const weight = input.weight ?? 1.0;
    const metadata = input.metadata ?? {};
    const res = await this.getPool().query(
      `
      INSERT INTO kg_edges (id, source_id, target_id, relation, weight, metadata_json, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
      ON CONFLICT(id) DO UPDATE SET
        weight = EXCLUDED.weight,
        metadata_json = EXCLUDED.metadata_json,
        updated_at = EXCLUDED.updated_at
      RETURNING *
      `,
      [id, input.sourceId, input.targetId, input.relation, weight, JSON.stringify(metadata), now]
    );
    return mapPgEdge(res.rows[0]);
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
    const pool = this.getPool();
    const maxDepth = Math.min(Math.max(options?.depth ?? 1, 1), 3);
    const limit = options?.limit ?? 50;
    const visited = new Set<string>(nodeIds);
    const collectedEdges = new Map<string, KgEdge>();
    let frontier = [...nodeIds];

    for (let hop = 0; hop < maxDepth && frontier.length > 0; hop++) {
      const res = await pool.query(
        'SELECT * FROM kg_edges WHERE source_id = ANY($1) OR target_id = ANY($1)',
        [frontier]
      );
      const next = new Set<string>();
      for (const row of res.rows) {
        const edge = mapPgEdge(row);
        if (options?.relations?.length && !options.relations.includes(edge.relation)) continue;
        collectedEdges.set(edge.id, edge);
        for (const end of [edge.sourceId, edge.targetId]) {
          if (!visited.has(end) && visited.size < limit + nodeIds.length) {
            visited.add(end);
            next.add(end);
          }
        }
      }
      frontier = [...next];
    }

    const nodeRes = await pool.query('SELECT * FROM kg_nodes WHERE id = ANY($1) LIMIT $2', [
      [...visited],
      limit
    ]);
    return {
      nodes: nodeRes.rows.map(mapPgNode),
      edges: [...collectedEdges.values()].slice(0, limit * 2)
    };
  }

  async upsertChunk(input: KgChunkInput): Promise<void> {
    const now = new Date().toISOString();
    const vecLiteral = input.embedding ? `[${input.embedding.join(',')}]` : null;
    await this.getPool().query(
      `
      INSERT INTO kg_chunks (id, node_id, heading_path, content, embedding, content_hash, updated_at)
      VALUES ($1,$2,$3,$4,$5::vector,$6,$7)
      ON CONFLICT(id) DO UPDATE SET
        node_id = EXCLUDED.node_id,
        heading_path = EXCLUDED.heading_path,
        content = EXCLUDED.content,
        embedding = EXCLUDED.embedding,
        content_hash = EXCLUDED.content_hash,
        updated_at = EXCLUDED.updated_at
      `,
      [input.id, input.nodeId, input.headingPath, input.content, vecLiteral, input.contentHash, now]
    );
  }

  async deleteChunksByNodeId(nodeId: string): Promise<void> {
    await this.getPool().query('DELETE FROM kg_chunks WHERE node_id = $1', [nodeId]);
  }

  async searchNodes(options: {
    query?: string;
    kinds?: KgNodeKind[];
    layers?: PyramidLayer[];
    domain?: string;
    pathPrefix?: string;
    limit?: number;
  }): Promise<KgNode[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    const addParam = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };

    if (options.kinds?.length) where.push(`kind = ANY(${addParam(options.kinds)})`);
    if (options.layers?.length) where.push(`layer = ANY(${addParam(options.layers)})`);
    if (options.domain) where.push(`LOWER(domain) = LOWER(${addParam(options.domain)})`);
    if (options.pathPrefix) where.push(`file_path LIKE ${addParam(`${options.pathPrefix}%`)}`);

    if (options.query) {
      const qParam = addParam(options.query);
      where.push(
        `to_tsvector('english', name || ' ' || summary || ' ' || COALESCE(file_path, '') || ' ' || COALESCE(domain, '')) @@ plainto_tsquery('english', ${qParam})`
      );
    }

    const limitParam = addParam(options.limit ?? 20);
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const res = await this.getPool().query(
      `SELECT * FROM kg_nodes ${clause} ORDER BY confidence DESC, updated_at DESC LIMIT ${limitParam}`,
      params
    );
    return res.rows.map(mapPgNode);
  }

  async searchChunks(options: {
    query: string;
    queryEmbedding?: number[];
    limit?: number;
  }): Promise<Array<{ chunk: KgChunk; score: number }>> {
    const limit = options.limit ?? 8;
    if (options.queryEmbedding?.length) {
      const vecLiteral = `[${options.queryEmbedding.join(',')}]`;
      const res = await this.getPool().query(
        `
        SELECT *, (1 - (embedding <=> $1::vector)) AS score
        FROM kg_chunks
        WHERE embedding IS NOT NULL
        ORDER BY embedding <=> $1::vector ASC
        LIMIT $2
        `,
        [vecLiteral, limit]
      );
      if (res.rows.length > 0) {
        return res.rows.map((r) => ({ chunk: mapPgChunk(r), score: Number(r.score) }));
      }
    }

    const res = await this.getPool().query(
      `
      SELECT *, ts_rank(to_tsvector('english', heading_path || ' ' || content), plainto_tsquery('english', $1)) AS score
      FROM kg_chunks
      WHERE to_tsvector('english', heading_path || ' ' || content) @@ plainto_tsquery('english', $1)
      ORDER BY score DESC
      LIMIT $2
      `,
      [options.query, limit]
    );
    return res.rows.map((r) => ({ chunk: mapPgChunk(r), score: Number(r.score) }));
  }

  async recordObservation(input: KgObservationInput): Promise<KgObservation> {
    const now = new Date().toISOString();
    const id = `obs:${createHash('sha256').update(input.fingerprint).digest('hex').slice(0, 12)}`;
    const res = await this.getPool().query(
      `
      INSERT INTO kg_observations (
        id, node_id, kind, fingerprint, summary, evidence_json, confidence, occurrences, first_seen_at, last_seen_at
      ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,1,$8,$8)
      ON CONFLICT(fingerprint) DO UPDATE SET
        node_id = COALESCE(EXCLUDED.node_id, kg_observations.node_id),
        kind = EXCLUDED.kind,
        summary = EXCLUDED.summary,
        evidence_json = EXCLUDED.evidence_json,
        confidence = LEAST(1.0, kg_observations.confidence + 0.05),
        occurrences = kg_observations.occurrences + 1,
        last_seen_at = EXCLUDED.last_seen_at
      RETURNING *
      `,
      [
        id,
        input.nodeId ?? null,
        input.kind,
        input.fingerprint,
        input.summary,
        JSON.stringify(input.evidence ?? {}),
        input.confidence ?? 0.8,
        now
      ]
    );
    return mapPgObservation(res.rows[0]);
  }

  async searchObservations(options: {
    query?: string;
    fingerprint?: string;
    kinds?: KgObservationKind[];
    limit?: number;
  }): Promise<KgObservation[]> {
    if (options.fingerprint) {
      const exact = await this.getPool().query(
        'SELECT * FROM kg_observations WHERE fingerprint = $1',
        [options.fingerprint]
      );
      if (exact.rows[0]) return [mapPgObservation(exact.rows[0])];
    }
    const where: string[] = [];
    const params: unknown[] = [];
    const addParam = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (options.kinds?.length) where.push(`kind = ANY(${addParam(options.kinds)})`);
    if (options.query) {
      const q = addParam(options.query);
      where.push(
        `to_tsvector('english', fingerprint || ' ' || summary) @@ plainto_tsquery('english', ${q})`
      );
    }
    const limitParam = addParam(options.limit ?? 10);
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const res = await this.getPool().query(
      `SELECT * FROM kg_observations ${clause} ORDER BY occurrences DESC, last_seen_at DESC LIMIT ${limitParam}`,
      params
    );
    return res.rows.map(mapPgObservation);
  }

  async getIngestState(sourcePath: string, ingestorName: string): Promise<KgIngestState | null> {
    const res = await this.getPool().query(
      'SELECT * FROM kg_ingest_state WHERE source_path = $1 AND ingestor_name = $2',
      [sourcePath, ingestorName]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      sourcePath: String(row.source_path),
      ingestorName: String(row.ingestor_name),
      contentHash: String(row.content_hash),
      lastIngestedAt: new Date(row.last_ingested_at).toISOString()
    };
  }

  async setIngestState(state: Omit<KgIngestState, 'lastIngestedAt'>): Promise<void> {
    const now = new Date().toISOString();
    await this.getPool().query(
      `
      INSERT INTO kg_ingest_state (source_path, ingestor_name, content_hash, last_ingested_at)
      VALUES ($1,$2,$3,$4)
      ON CONFLICT(source_path, ingestor_name) DO UPDATE SET
        content_hash = EXCLUDED.content_hash,
        last_ingested_at = EXCLUDED.last_ingested_at
      `,
      [state.sourcePath, state.ingestorName, state.contentHash, now]
    );
  }

  async listIngestStates(ingestorName?: string): Promise<KgIngestState[]> {
    const res = ingestorName
      ? await this.getPool().query('SELECT * FROM kg_ingest_state WHERE ingestor_name = $1', [
          ingestorName
        ])
      : await this.getPool().query('SELECT * FROM kg_ingest_state');
    return res.rows.map((row) => ({
      sourcePath: String(row.source_path),
      ingestorName: String(row.ingestor_name),
      contentHash: String(row.content_hash),
      lastIngestedAt: new Date(row.last_ingested_at).toISOString()
    }));
  }

  async deleteIngestState(sourcePath: string, ingestorName: string): Promise<void> {
    await this.getPool().query(
      'DELETE FROM kg_ingest_state WHERE source_path = $1 AND ingestor_name = $2',
      [sourcePath, ingestorName]
    );
  }

  async applyConfidenceDecay(options: {
    halfLifeDays: number;
    pruneBelowConfidence: number;
    now?: Date;
  }): Promise<{ decayedNodes: number; prunedNodes: number; decayedObservations: number }> {
    const lambda = Math.LN2 / options.halfLifeDays;
    const nowIso = (options.now ?? new Date()).toISOString();

    const updated = await this.getPool().query(
      `
      UPDATE kg_nodes
      SET confidence = confidence * EXP(-$1 * GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - last_verified_at)) / 86400.0))
      WHERE source_ingestor = 'agent'
      `,
      [lambda, nowIso]
    );
    const pruned = await this.getPool().query(
      "DELETE FROM kg_nodes WHERE source_ingestor = 'agent' AND confidence < $1",
      [options.pruneBelowConfidence]
    );
    const obsUpdated = await this.getPool().query(
      `
      UPDATE kg_observations
      SET confidence = confidence * EXP(-$1 * GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - last_seen_at)) / 86400.0))
      `,
      [lambda, nowIso]
    );
    return {
      decayedNodes: updated.rowCount ?? 0,
      prunedNodes: pruned.rowCount ?? 0,
      decayedObservations: obsUpdated.rowCount ?? 0
    };
  }

  async getStats(): Promise<KgStats> {
    const pool = this.getPool();
    const [n, e, c, o, kinds, layers] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS c FROM kg_nodes'),
      pool.query('SELECT COUNT(*)::int AS c FROM kg_edges'),
      pool.query('SELECT COUNT(*)::int AS c FROM kg_chunks'),
      pool.query('SELECT COUNT(*)::int AS c FROM kg_observations'),
      pool.query('SELECT kind, COUNT(*)::int AS c FROM kg_nodes GROUP BY kind'),
      pool.query(
        "SELECT layer, COUNT(*)::int AS c FROM kg_nodes WHERE kind = 'TestCase' AND layer IS NOT NULL GROUP BY layer"
      )
    ]);

    const nodesByKind: Record<string, number> = {};
    for (const r of kinds.rows) nodesByKind[String(r.kind)] = Number(r.c);
    const testsByLayer: Record<PyramidLayer, number> = {
      unit: 0,
      integration: 0,
      contract: 0,
      e2e: 0
    };
    for (const r of layers.rows) {
      const layer = String(r.layer) as PyramidLayer;
      if (layer in testsByLayer) testsByLayer[layer] = Number(r.c);
    }

    return {
      backend: 'postgres',
      totalNodes: Number(n.rows[0]?.c ?? 0),
      totalEdges: Number(e.rows[0]?.c ?? 0),
      totalChunks: Number(c.rows[0]?.c ?? 0),
      totalObservations: Number(o.rows[0]?.c ?? 0),
      nodesByKind,
      testsByLayer
    };
  }
}

function mapPgNode(row: Record<string, unknown>): KgNode {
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
    metadata: (row.metadata_json as Record<string, unknown>) ?? {},
    confidence: Number(row.confidence),
    lastVerifiedAt: new Date(String(row.last_verified_at)).toISOString(),
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString()
  };
}

function mapPgEdge(row: Record<string, unknown>): KgEdge {
  return {
    id: String(row.id),
    sourceId: String(row.source_id),
    targetId: String(row.target_id),
    relation: String(row.relation) as KgEdgeRelation,
    weight: Number(row.weight),
    metadata: (row.metadata_json as Record<string, unknown>) ?? {},
    updatedAt: new Date(String(row.updated_at)).toISOString()
  };
}

function mapPgChunk(row: Record<string, unknown>): KgChunk {
  return {
    id: String(row.id),
    nodeId: String(row.node_id),
    headingPath: String(row.heading_path),
    content: String(row.content),
    contentHash: String(row.content_hash),
    updatedAt: new Date(String(row.updated_at)).toISOString()
  };
}

function mapPgObservation(row: Record<string, unknown>): KgObservation {
  return {
    id: String(row.id),
    ...(row.node_id ? { nodeId: String(row.node_id) } : {}),
    kind: String(row.kind) as KgObservationKind,
    fingerprint: String(row.fingerprint),
    summary: String(row.summary),
    evidence: (row.evidence_json as Record<string, unknown>) ?? {},
    confidence: Number(row.confidence),
    occurrences: Number(row.occurrences),
    firstSeenAt: new Date(String(row.first_seen_at)).toISOString(),
    lastSeenAt: new Date(String(row.last_seen_at)).toISOString()
  };
}
