import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type { PyramidLayer, TpaConfig } from '@tpa/core';
import { createEmbeddingProvider, type EmbeddingProvider } from '../embeddings.js';
import { SqliteKnowledgeGraphStore } from '../stores/sqlite-store.js';
import { PostgresKnowledgeGraphStore } from '../stores/postgres-store.js';
import type {
  KgEdgeInput,
  KgNodeKind,
  KgObservationKind,
  KnowledgeGraphStore
} from '../types.js';

export function createKnowledgeGraphStore(
  config: TpaConfig,
  projectRoot: string
): KnowledgeGraphStore {
  if (config.kg.backend === 'postgres') {
    const conn = process.env[config.kg.postgresUrlEnv];
    if (!conn) {
      throw new Error(
        `Postgres KG backend selected, but env var ${config.kg.postgresUrlEnv} is not set.`
      );
    }
    return new PostgresKnowledgeGraphStore({
      connectionString: conn,
      enableApacheAge: config.kg.enableApacheAge
    });
  }

  const sqlitePath =
    config.kg.sqlitePath === ':memory:'
      ? ':memory:'
      : resolve(projectRoot, config.kg.sqlitePath);
  return new SqliteKnowledgeGraphStore(sqlitePath);
}

/**
 * High-level service implementing the 8 narrow, task-shaped Knowledge Graph tools.
 * Every method returns compact, structured summaries ready for < 4 KB MCP serialization.
 */
export class KnowledgeGraphService {
  private readonly embeddings: EmbeddingProvider;

  constructor(
    public readonly store: KnowledgeGraphStore,
    embeddings?: EmbeddingProvider
  ) {
    this.embeddings =
      embeddings ??
      createEmbeddingProvider({
        enabled: false,
        baseUrl: 'http://localhost:4000/v1',
        model: 'text-embedding-3-small',
        apiKeyEnv: 'TPA_LLM_API_KEY',
        dimensions: 1536
      });
  }

  /** 1. kg_query_context */
  async queryContext(args: {
    query: string;
    domain?: string;
    layers?: PyramidLayer[];
    limit?: number;
  }) {
    const limit = Math.min(args.limit ?? 8, 20);
    const [queryEmbedding] = await this.embeddings.embed([args.query]);

    const [nodes, chunks] = await Promise.all([
      this.store.searchNodes({
        query: args.query,
        domain: args.domain,
        layers: args.layers,
        limit
      }),
      this.store.searchChunks({
        query: args.query,
        queryEmbedding,
        limit: Math.min(limit, 5)
      })
    ]);

    const seedIds = nodes.slice(0, 4).map((n) => n.id);
    const graph =
      seedIds.length > 0
        ? await this.store.getNeighbors(seedIds, { depth: 1, limit: 10 })
        : { nodes: [], edges: [] };

    return {
      query: args.query,
      entities: nodes.map((n) => ({
        id: n.id,
        kind: n.kind,
        name: n.name,
        summary: n.summary,
        ...(n.layer ? { layer: n.layer } : {}),
        ...(n.filePath ? { filePath: n.filePath } : {}),
        confidence: n.confidence
      })),
      docChunks: chunks.map((c) => ({
        headingPath: c.chunk.headingPath,
        score: c.score,
        excerpt: c.chunk.content.slice(0, 320)
      })),
      relatedEdges: graph.edges.slice(0, 12).map((e) => ({
        from: e.sourceId,
        relation: e.relation,
        to: e.targetId
      }))
    };
  }

  /** 2. kg_get_test_inventory */
  async getTestInventory(args: {
    layer?: PyramidLayer;
    pathPrefix?: string;
    includeHelpers?: boolean;
    limit?: number;
  }) {
    const limit = Math.min(args.limit ?? 20, 40);
    const kinds: KgNodeKind[] =
      args.includeHelpers === false
        ? ['TestFile', 'TestCase']
        : ['TestFile', 'TestCase', 'Helper', 'Fixture'];

    const nodes = await this.store.searchNodes({
      kinds,
      layers: args.layer ? [args.layer] : undefined,
      pathPrefix: args.pathPrefix,
      limit
    });

    const stats = await this.store.getStats();
    return {
      pyramidCounts: stats.testsByLayer,
      tests: nodes
        .filter((n) => n.kind === 'TestFile' || n.kind === 'TestCase')
        .map((n) => ({
          id: n.id,
          kind: n.kind,
          name: n.name,
          layer: n.layer ?? 'unit',
          filePath: n.filePath
        })),
      reusableHelpersAndFixtures: nodes
        .filter((n) => n.kind === 'Helper' || n.kind === 'Fixture')
        .map((n) => ({
          id: n.id,
          kind: n.kind,
          name: n.name,
          summary: n.summary,
          filePath: n.filePath
        }))
    };
  }

  /** 3. kg_lookup_test_vector */
  async lookupTestVector(args: {
    query?: string;
    domain?: string;
    tags?: string[];
    limit?: number;
  }) {
    const nodes = await this.store.searchNodes({
      query: args.query,
      kinds: ['TestVector', 'Persona'],
      domain: args.domain,
      limit: Math.min(args.limit ?? 10, 25)
    });

    const filtered = args.tags?.length
      ? nodes.filter((n) => {
          const nodeTags = Array.isArray(n.metadata.tags) ? (n.metadata.tags as string[]) : [];
          return args.tags!.some((t) => nodeTags.includes(t));
        })
      : nodes;

    return {
      count: filtered.length,
      vectors: filtered.map((n) => ({
        id: n.id,
        kind: n.kind,
        name: n.name,
        domain: n.domain,
        summary: n.summary,
        data: n.metadata
      }))
    };
  }

  /** 4. kg_lookup_api_seeding */
  async lookupApiSeeding(args: { endpoint?: string; entity?: string; method?: string }) {
    const query = [args.method, args.endpoint, args.entity].filter(Boolean).join(' ').trim();
    const recipes = await this.store.searchNodes({
      query: query || undefined,
      kinds: ['ApiSeedingRecipe', 'Endpoint'],
      limit: 10
    });

    return {
      recipes: recipes.map((r) => ({
        id: r.id,
        kind: r.kind,
        name: r.name,
        summary: r.summary,
        steps: r.metadata.steps ?? r.metadata.requestBody ?? r.metadata
      }))
    };
  }

  /** 5. kg_trace_impact */
  async traceImpact(args: {
    changedFiles?: string[];
    endpoints?: string[];
    depth?: number;
  }) {
    const seedNodes = new Map<string, { id: string; name: string; kind: KgNodeKind }>();

    for (const file of args.changedFiles ?? []) {
      const matches = await this.store.searchNodes({ pathPrefix: file, limit: 10 });
      const byQuery =
        matches.length > 0 ? matches : await this.store.searchNodes({ query: file, limit: 6 });
      for (const m of byQuery) seedNodes.set(m.id, { id: m.id, name: m.name, kind: m.kind });
    }

    for (const ep of args.endpoints ?? []) {
      const matches = await this.store.searchNodes({
        query: ep,
        kinds: ['Endpoint', 'Schema'],
        limit: 6
      });
      for (const m of matches) seedNodes.set(m.id, { id: m.id, name: m.name, kind: m.kind });
    }

    const ids = [...seedNodes.keys()];
    if (ids.length === 0) {
      return {
        matchedSeeds: [],
        impactedTests: [],
        impactedEndpoints: [],
        coveredLayers: [],
        missingLowerLayers: ['unit', 'integration', 'contract']
      };
    }

    const graph = await this.store.getNeighbors(ids, { depth: args.depth ?? 2, limit: 30 });
    const impactedTests = graph.nodes.filter(
      (n) => n.kind === 'TestCase' || n.kind === 'TestFile'
    );
    const impactedEndpoints = graph.nodes.filter((n) => n.kind === 'Endpoint');
    const coveredLayers = [...new Set(impactedTests.map((t) => t.layer).filter(Boolean))];
    const missingLowerLayers = (['unit', 'integration', 'contract'] as PyramidLayer[]).filter(
      (l) => !coveredLayers.includes(l)
    );

    return {
      matchedSeeds: [...seedNodes.values()],
      impactedTests: impactedTests.map((t) => ({
        id: t.id,
        name: t.name,
        layer: t.layer ?? 'unit',
        filePath: t.filePath
      })),
      impactedEndpoints: impactedEndpoints.map((e) => ({
        id: e.id,
        name: e.name,
        summary: e.summary
      })),
      coveredLayers,
      missingLowerLayers
    };
  }

  /** 6. kg_find_similar_failures */
  async findSimilarFailures(args: {
    errorMessage: string;
    fingerprint?: string;
    testName?: string;
    limit?: number;
  }) {
    const query = [args.testName, args.errorMessage].filter(Boolean).join(' ');
    const [observations, knownNodes] = await Promise.all([
      this.store.searchObservations({
        fingerprint: args.fingerprint,
        query,
        kinds: ['flake', 'known_issue', 'failure_signature', 'quirk'],
        limit: args.limit ?? 6
      }),
      this.store.searchNodes({
        query,
        kinds: ['KnownIssue', 'FlakePattern'],
        limit: args.limit ?? 4
      })
    ]);

    return {
      matchingObservations: observations.map((o) => ({
        id: o.id,
        kind: o.kind,
        fingerprint: o.fingerprint,
        summary: o.summary,
        occurrences: o.occurrences,
        confidence: o.confidence,
        lastSeenAt: o.lastSeenAt
      })),
      matchingKnownPatterns: knownNodes.map((n) => ({
        id: n.id,
        kind: n.kind,
        name: n.name,
        summary: n.summary,
        confidence: n.confidence
      }))
    };
  }

  /** 7. kg_upsert_fact */
  async upsertFact(args: {
    id?: string;
    kind: KgNodeKind;
    name: string;
    summary: string;
    domain?: string;
    filePath?: string;
    layer?: PyramidLayer;
    metadata?: Record<string, unknown>;
    edges?: KgEdgeInput[];
    confidence?: number;
    source?: string;
  }) {
    const id =
      args.id ??
      `fact:${args.kind.toLowerCase()}:${createHash('sha256')
        .update(`${args.kind}:${args.name}`)
        .digest('hex')
        .slice(0, 12)}`;

    const node = await this.store.upsertNode({
      id,
      kind: args.kind,
      name: args.name,
      summary: args.summary,
      domain: args.domain,
      filePath: args.filePath,
      layer: args.layer,
      metadata: args.metadata ?? {},
      confidence: args.confidence ?? 0.85,
      sourceIngestor: args.source ?? 'agent'
    });

    if (args.edges?.length) {
      await this.store.upsertEdges(args.edges);
    }

    return {
      upsertedNodeId: node.id,
      kind: node.kind,
      confidence: node.confidence,
      edgesWritten: args.edges?.length ?? 0
    };
  }

  /** 8. kg_record_observation */
  async recordObservation(args: {
    kind: KgObservationKind;
    fingerprint: string;
    summary: string;
    nodeId?: string;
    evidence?: Record<string, unknown>;
    confidence?: number;
  }) {
    const obs = await this.store.recordObservation(args);
    return {
      observationId: obs.id,
      kind: obs.kind,
      fingerprint: obs.fingerprint,
      occurrences: obs.occurrences,
      confidence: obs.confidence,
      lastSeenAt: obs.lastSeenAt
    };
  }
}
