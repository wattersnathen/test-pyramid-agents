# Knowledge Graph Build, Ingestion & Continuous "Training" Guide

Every product domain has its own business rules, service boundaries, sandbox test cards, auth personas, and recurring CI flakes. A generic test agent without domain memory either rewrites helpers from scratch, puts unit-level edge cases into slow Playwright E2E specs, or files duplicate bugs for known flakes.

`test-pyramid-agents` solves this with a **Knowledge Graph (KG)** designed as a **high-signal architectural & testing map — NOT a full Git mirror**.

---

## Core Principle: High-Signal Map vs. Git Mirror

| Put IN the Knowledge Graph | Keep OUT of the Knowledge Graph |
| :--- | :--- |
| API contracts (OpenAPI / GraphQL / event schemas & error codes) | Raw source code bodies of every business file |
| Existing test inventory, pyramid layer classification, helpers & fixtures | Transient build outputs, lockfiles, generated bundles |
| High-signal code boundaries (routes, UI `data-testid` hooks, feature flags, webhooks/consumers) | Full verbose CI logs or Playwright trace binaries |
| Human-verified **Golden YAML Seeds** (sandbox cards, personas, tax/compliance matrices, API seeding recipes) | Unverified LLM guesses without provenance or confidence scores |
| Product spec chunks linked to endpoints/entities | Duplicate copies of changelogs or raw Slack dumps |
| Closed-loop runtime observations (`FlakePattern`, `KnownIssue`, failure fingerprints, CI metrics) | One-off local developer typos |

Every KG MCP tool (`kg_*`) enforces a hard **`< 4 KB` JSON budget** so both frontier models and smaller open-weight models (such as Qwen 14B/32B) stay fast, accurate, and grounded.

---

## The 4-Layer Knowledge Graph Architecture

### Layer 1: 80% Deterministic Ingestion (Zero Runtime Crawling)

Start by extracting ground-truth facts deterministically from files you already maintain in Git. `IncrementalIngestionRunner` computes SHA-256 content hashes (and optionally scopes via `git diff`) so unchanged files are skipped in milliseconds.

#### Built-in Reference Ingestors (Ship in v0.1)
1. **`OpenApiIngestor`** (`openapi.yaml` / `openapi.json`): Extracts `Endpoint`, `Schema`, `ErrorContract`, and candidate `ApiSeedingRecipe` nodes with `VALIDATES_SCHEMA` and `SEEDS_FOR` edges.
2. **`TestSuiteAstIngestor`** (`*.test.ts`, `*.spec.ts`, `*_test.go`): Extracts `TestFile`, `TestCase`, `Helper`, and `Fixture` nodes, classifies each test into `unit | integration | contract | e2e`, and links tests to referenced endpoints.

#### Pluggable Polyglot Code-Boundary Extractor Recipes
Implement `KgIngestor` from `@tpa/kg-ingestors` to add lightweight boundary extractors tailored to your stack without turning the KG into a code mirror:

```ts
import type { KgIngestor, IngestFileContext, IngestDelta } from '@tpa/kg-ingestors';

export class FeatureFlagBoundaryIngestor implements KgIngestor {
  readonly name = 'feature-flags';

  getPatterns() {
    return ['src/**/*.{ts,go,py,java}'];
  }

  supports(path: string) {
    return /\.(ts|go|py|java)$/.test(path);
  }

  async ingest(ctx: IngestFileContext): Promise<IngestDelta> {
    const matches = ctx.content.matchAll(/(?:isFeatureEnabled|flag\.Bool|variation)\(\s*["']([a-z0-9_.-]+)["']/g);
    const nodes = [...matches].map((m) => ({
      id: `boundary:flag:${m[1]}`,
      kind: 'CodeBoundary' as const,
      name: `FeatureFlag:${m[1]}`,
      summary: `Feature flag ${m[1]} evaluated in ${ctx.relativePath}`,
      filePath: ctx.relativePath,
      sourceIngestor: this.name,
      contentHash: ctx.contentHash,
      metadata: { boundaryType: 'feature_flag', flagKey: m[1] }
    }));
    return { nodes, edges: [] };
  }
}
```

Recommended custom boundary recipes to copy and adapt:
- **Go HTTP / gRPC Routes**: Scan `mux.HandleFunc("/api/...", ...)` or `chi`/`gin`/`echo` route registrations and link `CodeBoundary` nodes to OpenAPI `Endpoint` nodes via `IMPACTS`.
- **Python FastAPI / Django Routes**: Match `@router.(get|post|put|delete)("/...")` or `urlpatterns` and emit `CodeBoundary` nodes with handler function names.
- **Java Spring Controllers**: Match `@RequestMapping`, `@GetMapping`, `@PostMapping` annotations.
- **UI Test Hooks**: Scan JSX/Vue/Svelte templates for `data-testid="..."` so `test-generator` uses stable selectors instead of inventing fragile CSS/XPath selectors.
- **Async Consumers & Webhooks**: Index Kafka topic names, SQS queue handlers, and Stripe/GitHub webhook event type switch cases (`event.type === 'invoice.payment_failed'`).
- **External Service Adapters**: Index third-party client wrappers (payment gateway, SMS, tax engine) so `test-planner` knows exactly where to stub at Layer 2 (Integration) vs. verify at Layer 3 (Contract).

---

### Layer 2: Golden YAML Seeds + Offline Assisted Extraction

Third-party sandbox docs (Stripe test cards, regional tax brackets, OAuth test personas, compliance edge cases, multi-step API seeding sequences) are notoriously finicky and error-prone when scraped live at test time.

Instead, store them as **git-versioned, Zod-validated Golden YAML Seeds** under `kg-seeds/*.yaml`:

```yaml
seedVersion: "1.0"
domain: checkout
status: verified
owner: payments-team

testVectors:
  - id: card-3ds-decline
    name: Sandbox 3DS Insufficient Funds Card
    summary: Triggers deterministic 402 decline in payment sandbox
    tags: [payments, decline, 3ds]
    recommendedLayer: contract
    inputs:
      cardLast4: "0002"
      currency: "USD"
      amountCents: 4999
    expected:
      httpStatus: 402
      errorCode: "INSUFFICIENT_FUNDS"

personas:
  - id: vip-ca-buyer
    name: VIP California Buyer
    summary: Eligible for VIP20 promo and subject to 8.25% CA sales tax
    tags: [vip, california]
    attributes:
      tier: "vip"
      region: "US-CA"

apiSeedingRecipes:
  - id: seed-in-stock-sku
    name: Seed In-Stock Product & Inventory
    summary: Creates a product SKU and reserves available stock before checkout tests
    targetEndpoints:
      - "POST /api/orders"
    steps:
      - method: POST
        path: /api/products
        body: { sku: "SKU-100", name: "Mechanical Keyboard", priceCents: 12000, stock: 10 }
```

#### Offline Assisted Extraction Workflow (`advisor` model)
When onboarding a 20-page third-party vendor spec, never feed that doc directly to `test-generator`. Extract it **once offline** into a draft seed:

```bash
tpa kg extract-seed \
  --input docs/vendor-payment-sandbox.md \
  --domain payments \
  --type test-vectors \
  --out kg-seeds/payments-sandbox.yaml
```

1. `tpa kg extract-seed` calls your configured `advisor` model and validates the output against `GoldenSeedFileSchema`.
2. The generated file is stamped `status: draft_requires_human_review` (ingested at lower confidence `0.6`).
3. A human reviews the YAML in a PR, fixes any edge cases, flips `status: verified` (`confidence: 1.0`), and commits it.
4. `GoldenYamlSeedIngestor` then loads it **100% deterministically** forever.

---

### Layer 3: Product Docs Hybrid Retrieval

`MarkdownDocsIngestor` splits `docs/**/*.md` using **heading-aware chunking** (`# Spec > ## Discount Rules > ### Stacking`), preserves fenced code blocks, and automatically creates `DOCUMENTS` edges whenever a chunk mentions an HTTP endpoint (e.g., `POST /api/orders`).

- **Zero-Infra Default**: Uses SQLite **FTS5 BM25** full-text search — zero API keys, zero external containers, works offline in 30 seconds.
- **Optional Hybrid Vector Retrieval**: Enable `models.embeddings.enabled: true` in `tpa.config.json` (pointing at LiteLLM, Ollama `nomic-embed-text`, or OpenAI). In SQLite mode, `SqliteKnowledgeGraphStore` blends vector cosine similarity (`0.7`) with FTS5 BM25 (`0.3`); in Postgres mode, `PostgresKnowledgeGraphStore` uses `pgvector` HNSW cosine distance with GIN `tsvector` fallback.

---

### Layer 4: Closed-Loop "Training" & Maintenance

Your KG compounds in value every time the `test-*` agents run:

1. **Failure Pattern & Flake Training (`test-triager`)**:
   - Whenever `test-triager` classifies an `infra_or_flake` or confirms a `KnownIssue`, it calls `kg_record_observation` with a deterministic error fingerprint.
   - Repeated occurrences increment `occurrences` and boost confidence so future triage runs recognize known flakes in milliseconds via `kg_find_similar_failures` instead of filing duplicate bug tickets.
2. **Discovered Quirk & Helper Training (`test-generator`, `test-signoff`)**:
   - Agents call `kg_upsert_fact` (`source: 'agent'`) to record environment quirks (e.g., *"Redis cache TTL in staging is 5s"* or *"Checkout idempotency header required on retries"*).
3. **Scheduled Incremental CI Refresh**:
   - Use `.github/workflows/kg-refresh.yml` to run `tpa kg ingest --incremental` on every PR merge to `main` and nightly.
4. **Confidence & Staleness Decay (`tpa kg decay`)**:
   - Deterministic AST/OpenAPI/verified-YAML facts stay at `confidence: 1.0`.
   - Agent-discovered facts and runtime observations decay exponentially using configurable `halfLifeDays` (default 90 days) unless re-verified or re-observed. Facts decaying below `pruneBelowConfidence` (default `0.15`) are automatically pruned so stale assumptions never pollute future plans.

---

## Phased Bootstrapping Roadmap

| Phase | Timeframe | Highest-ROI Actions |
| :--- | :--- | :--- |
| **Day 1** | 30 minutes | Run `tpa init` (SQLite default), point `tpa.config.json` at your OpenAPI spec and existing test globs, run `tpa kg ingest`. You immediately get `kg_get_test_inventory`, `kg_trace_impact`, and pyramid balance checks. |
| **Week 1** | 2–4 hours | Add 2–3 **Golden YAML Seeds** (`personas.yaml`, `api-seeding.yaml`, `test-vectors.yaml`) for your trickiest domain flows and point `docs` at your core feature specs. |
| **Month 1** | 1 day | Wire `.github/workflows/kg-refresh.yml` and `.github/workflows/burn-in.yml`. Add 1–2 custom Layer 1 boundary ingestors (e.g., UI `data-testid` hooks + feature flags). Let `test-triager` accumulate `FlakePattern` and `KnownIssue` observations. |
| **Scale (Team)** | When > 5 devs share memory | Switch `kg.backend` to `"postgres"` using `docker-compose.postgres.yml` (or managed Postgres + `pgvector` + optional Apache AGE), enable embeddings, and run scheduled `tpa kg decay` weekly. |
