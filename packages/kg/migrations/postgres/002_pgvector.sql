-- pgvector hybrid retrieval chunks table (vector + GIN full-text fallback)
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS kg_chunks (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES kg_nodes(id) ON DELETE CASCADE,
  heading_path TEXT NOT NULL,
  content TEXT NOT NULL,
  embedding vector(1536),
  content_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kg_chunks_node_id ON kg_chunks(node_id);
CREATE INDEX IF NOT EXISTS idx_kg_chunks_fts ON kg_chunks
  USING GIN (to_tsvector('english', heading_path || ' ' || content));
CREATE INDEX IF NOT EXISTS idx_kg_chunks_embedding_hnsw ON kg_chunks
  USING hnsw (embedding vector_cosine_ops);
