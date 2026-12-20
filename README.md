# test-pyramid-agents (`tpa`)

> **Stack-agnostic, harness-agnostic Agentic Test Orchestration built around the Testing Pyramid — not E2E-only automation.**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

Instead of dumping every test scenario into slow, brittle UI/E2E suites, `test-pyramid-agents` orchestrates six specialized `test-*` agents backed by deterministic `< 4 KB` local MCP tools and a pluggable Knowledge Graph — systematically pushing coverage **down** the Testing Pyramid:

```text
        /\        Layer 4: E2E / Critical Journeys  (thin top layer, high-value flows only)
       /  \       Layer 3: Contract / API           (OpenAPI / GraphQL / event schema & error contracts)
      /----\      Layer 2: Integration / Component  (DB, HTTP handlers, isolated UI components, consumers)
     /______\     Layer 1: Unit                     (pure business logic, edge cases, state transitions)
```

---

## Why `test-pyramid-agents`?

- **Dual-Mode, Zero Harness Lock-In**:
  - **Interactive IDE / Coding-Agent Mode**: Plug local stdio MCP servers (`tpa-kg-mcp`, `tpa-ops-mcp`) + portable agent/skill packs into **Claude Code, Cursor, Codex CLI, OpenCode, or any MCP client** via `tpa init --harness <target>`.
  - **Standalone Headless CLI Runtime**: Run end-to-end in terminal or CI (`tpa run --spec ...`) via any OpenAI-compatible API (**LiteLLM**, Ollama, OpenRouter, OpenAI, Gemini) with role-based model routing (`planner`, `coder`, `advisor`).
- **Engineered for Smaller / Open-Weight Models (e.g., Qwen) & Frontier Models Alike**:
  - Every MCP and runtime tool runs heavy work deterministically (CTRF/JUnit/Go JSON parsing, AST checks, lint/typecheck gates, CI polling) and enforces a hard **`< 4 KB` JSON response budget**.
  - Strict **Zod** handoff artifacts with automatic schema-repair retries and bounded loop caps.
- **Pluggable Knowledge Graph (30-Second Zero-Infra Default + Enterprise Scale)**:
  - **Default**: Built-in Node 22+ `node:sqlite` + FTS5 (zero C++ build, zero containers).
  - **Enterprise**: Clean `PostgresKnowledgeGraphStore` (`pgvector` + relational graph + optional Apache AGE).
  - Ships with **4 reference ingestors** (OpenAPI 3.x, TS + Go Test Suite AST, Golden YAML Seeds, Markdown Docs) and a complete [Knowledge Graph Build & Training Guide](./docs/KNOWLEDGE_GRAPH_GUIDE.md).
- **Polyglot Pluggable Adapters**:
  - Runners: **Vitest**, **Playwright**, **Go `testing`** (`go test -json`), and **pytest** (3-language polyglot support: TS + Go + Python), plus **CTRF & JUnit XML** parsers.
  - Issue Trackers: **GitHub Issues** (default, strictly human-gated) + **JIRA**.
  - CI Providers: **GitHub Actions** burn-in dispatch & polling.

---

## 30-Second Quickstart (Zero API Keys Required)

Requires **Node.js >= 22.13**, **pnpm >= 9**, and (for the Go demo backend) **Go >= 1.24**.

```bash
# 1. Install & build the toolkit
pnpm install
pnpm build

# 2. Run the toolkit's own unit & integration test suite
pnpm test

# 3. Ingest the 4-layer polyglot OrderFlow demo into a local SQLite+FTS5 Knowledge Graph
pnpm demo:ingest

# 4. Query the Knowledge Graph & inspect pyramid balance + static quality gates
pnpm tpa kg status --cwd examples/orderflow-demo
pnpm tpa kg query "VIP20 California tax" --cwd examples/orderflow-demo
pnpm demo:gates

# 5. Run the polyglot Go + Vitest tests through the unified CTRF runner adapters
pnpm tpa test run --runner go-backend --cwd examples/orderflow-demo
pnpm tpa test run --runner web-vitest --cwd examples/orderflow-demo
```

---

## Using in Your Own Repository

### Option A: Inside Your Coding Agent (Claude Code, Cursor, Codex, OpenCode, Generic MCP)

```bash
tpa init --harness claude-code   # or: cursor | codex | opencode | generic
tpa kg ingest
```

This creates `tpa.config.json`, registers the `tpa-kg` and `tpa-ops` MCP servers, and installs the portable `.agents/skills/test-pyramid-workflow/SKILL.md` + canonical `test-*` role specs.

### Option B: Standalone Headless CLI (LiteLLM / Ollama / OpenRouter / Direct API)

1. Configure `models.planner`, `models.coder`, and `models.advisor` in `tpa.config.json` (see [`litellm.config.example.yaml`](./litellm.config.example.yaml) for Qwen/Ollama + frontier setups).
2. Run the state-machine workflow:

```bash
tpa run --spec docs/my-feature-spec.md --interactive
```

In non-interactive CI environments, `tpa run` pauses at human checkpoints (`plan_approval`, `bug_issue_approval`, `signoff_approval`), persists `.tpa/runs/<run-id>/state.json`, and exits with code **`20`** (`AWAITING_HUMAN_CHECKPOINT`) until approved via:

```bash
tpa workflow approve <run-id> --checkpoint plan_approval
tpa workflow resume <run-id>
```

---

## Documentation

- [Architecture & State Machine](./docs/ARCHITECTURE.md)
- [Knowledge Graph Build, Ingestion & "Training" Guide](./docs/KNOWLEDGE_GRAPH_GUIDE.md)
- [Testing Pyramid Policy & Gates](./docs/PYRAMID_POLICY.md)
- [Harness Integration (Claude Code, Cursor, Codex, OpenCode, CI)](./docs/HARNESS_INTEGRATION.md)
- [Writing Custom Runner, Issue & CI Adapters](./docs/ADAPTERS.md)
- [Contributing Guide](./CONTRIBUTING.md)

## License

Licensed under the [Apache License 2.0](./LICENSE).
