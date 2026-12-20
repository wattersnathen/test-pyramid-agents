-- Core relational Knowledge Graph tables for Postgres 16+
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
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  confidence DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  last_verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kg_nodes_kind ON kg_nodes(kind);
CREATE INDEX IF NOT EXISTS idx_kg_nodes_layer ON kg_nodes(layer);
CREATE INDEX IF NOT EXISTS idx_kg_nodes_domain ON kg_nodes(domain);
CREATE INDEX IF NOT EXISTS idx_kg_nodes_file_path ON kg_nodes(file_path);
CREATE INDEX IF NOT EXISTS idx_kg_nodes_fts ON kg_nodes
  USING GIN (to_tsvector('english', name || ' ' || summary || ' ' || COALESCE(file_path, '') || ' ' || COALESCE(domain, '')));

CREATE TABLE IF NOT EXISTS kg_edges (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES kg_nodes(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES kg_nodes(id) ON DELETE CASCADE,
  relation TEXT NOT NULL,
  weight DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kg_edges_source ON kg_edges(source_id);
CREATE INDEX IF NOT EXISTS idx_kg_edges_target ON kg_edges(target_id);
CREATE INDEX IF NOT EXISTS idx_kg_edges_relation ON kg_edges(relation);

CREATE TABLE IF NOT EXISTS kg_observations (
  id TEXT PRIMARY KEY,
  node_id TEXT REFERENCES kg_nodes(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  summary TEXT NOT NULL,
  evidence_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  confidence DOUBLE PRECISION NOT NULL DEFAULT 0.8,
  occurrences INTEGER NOT NULL DEFAULT 1,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kg_observations_kind ON kg_observations(kind);
CREATE INDEX IF NOT EXISTS idx_kg_observations_fts ON kg_observations
  USING GIN (to_tsvector('english', fingerprint || ' ' || summary));

CREATE TABLE IF NOT EXISTS kg_ingest_state (
  source_path TEXT NOT NULL,
  ingestor_name TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  last_ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (source_path, ingestor_name)
);
