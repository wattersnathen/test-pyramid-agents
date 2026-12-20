import type { PyramidLayer } from '@tpa/core';

export const KG_NODE_KINDS = [
  'TestFile',
  'TestCase',
  'Fixture',
  'Helper',
  'Endpoint',
  'Schema',
  'ErrorContract',
  'TestVector',
  'ApiSeedingRecipe',
  'DocChunk',
  'KnownIssue',
  'FlakePattern',
  'DomainFact',
  'CodeBoundary',
  'Persona'
] as const;

export type KgNodeKind = (typeof KG_NODE_KINDS)[number];

export const KG_EDGE_RELATIONS = [
  'TESTS',
  'USES_HELPER',
  'USES_FIXTURE',
  'COVERS_ENDPOINT',
  'VALIDATES_SCHEMA',
  'SEEDS_FOR',
  'DOCUMENTS',
  'IMPACTS',
  'FAILED_WITH',
  'MATCHES_FLAKE',
  'RELATES_TO',
  'CONTAINS'
] as const;

export type KgEdgeRelation = (typeof KG_EDGE_RELATIONS)[number];

export interface KgNode {
  id: string;
  kind: KgNodeKind;
  name: string;
  summary: string;
  filePath?: string;
  layer?: PyramidLayer;
  domain?: string;
  sourceIngestor: string;
  contentHash?: string;
  metadata: Record<string, unknown>;
  confidence: number;
  lastVerifiedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface KgNodeInput {
  id: string;
  kind: KgNodeKind;
  name: string;
  summary: string;
  filePath?: string;
  layer?: PyramidLayer;
  domain?: string;
  sourceIngestor: string;
  contentHash?: string;
  metadata?: Record<string, unknown>;
  confidence?: number;
  lastVerifiedAt?: string;
}

export interface KgEdge {
  id: string;
  sourceId: string;
  targetId: string;
  relation: KgEdgeRelation;
  weight: number;
  metadata: Record<string, unknown>;
  updatedAt: string;
}

export interface KgEdgeInput {
  sourceId: string;
  targetId: string;
  relation: KgEdgeRelation;
  weight?: number;
  metadata?: Record<string, unknown>;
}

export interface KgChunk {
  id: string;
  nodeId: string;
  headingPath: string;
  content: string;
  embedding?: number[];
  contentHash: string;
  updatedAt: string;
}

export interface KgChunkInput {
  id: string;
  nodeId: string;
  headingPath: string;
  content: string;
  embedding?: number[];
  contentHash: string;
}

export type KgObservationKind =
  | 'flake'
  | 'known_issue'
  | 'quirk'
  | 'ci_run_metric'
  | 'failure_signature';

export interface KgObservation {
  id: string;
  nodeId?: string;
  kind: KgObservationKind;
  fingerprint: string;
  summary: string;
  evidence: Record<string, unknown>;
  confidence: number;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface KgObservationInput {
  nodeId?: string;
  kind: KgObservationKind;
  fingerprint: string;
  summary: string;
  evidence?: Record<string, unknown>;
  confidence?: number;
}

export interface KgIngestState {
  sourcePath: string;
  ingestorName: string;
  contentHash: string;
  lastIngestedAt: string;
}

export interface KgStats {
  backend: 'sqlite' | 'postgres';
  totalNodes: number;
  totalEdges: number;
  totalChunks: number;
  totalObservations: number;
  nodesByKind: Record<string, number>;
  testsByLayer: Record<PyramidLayer, number>;
}

export interface KnowledgeGraphStore {
  readonly backend: 'sqlite' | 'postgres';
  init(): Promise<void>;
  close(): Promise<void>;

  upsertNode(node: KgNodeInput): Promise<KgNode>;
  upsertNodes(nodes: KgNodeInput[]): Promise<void>;
  getNode(id: string): Promise<KgNode | null>;
  deleteNodesBySourcePath(sourcePath: string, ingestorName: string): Promise<number>;

  upsertEdge(edge: KgEdgeInput): Promise<KgEdge>;
  upsertEdges(edges: KgEdgeInput[]): Promise<void>;
  getNeighbors(
    nodeIds: string[],
    options?: { relations?: KgEdgeRelation[]; depth?: number; limit?: number }
  ): Promise<{ nodes: KgNode[]; edges: KgEdge[] }>;

  upsertChunk(chunk: KgChunkInput): Promise<void>;
  deleteChunksByNodeId(nodeId: string): Promise<void>;

  searchNodes(options: {
    query?: string;
    kinds?: KgNodeKind[];
    layers?: PyramidLayer[];
    domain?: string;
    pathPrefix?: string;
    limit?: number;
  }): Promise<KgNode[]>;

  searchChunks(options: {
    query: string;
    queryEmbedding?: number[];
    limit?: number;
  }): Promise<Array<{ chunk: KgChunk; score: number }>>;

  recordObservation(obs: KgObservationInput): Promise<KgObservation>;
  searchObservations(options: {
    query?: string;
    fingerprint?: string;
    kinds?: KgObservationKind[];
    limit?: number;
  }): Promise<KgObservation[]>;

  getIngestState(sourcePath: string, ingestorName: string): Promise<KgIngestState | null>;
  setIngestState(state: Omit<KgIngestState, 'lastIngestedAt'>): Promise<void>;
  listIngestStates(ingestorName?: string): Promise<KgIngestState[]>;
  deleteIngestState(sourcePath: string, ingestorName: string): Promise<void>;

  applyConfidenceDecay(options: {
    halfLifeDays: number;
    pruneBelowConfidence: number;
    now?: Date;
  }): Promise<{ decayedNodes: number; prunedNodes: number; decayedObservations: number }>;

  getStats(): Promise<KgStats>;
}
