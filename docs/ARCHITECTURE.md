# Architecture Overview

## Monorepo Packages

| Package | Responsibility |
| :--- | :--- |
| `@tpa/core` | Zod handoff schemas (`TestPlanArtifact`, `GenerationArtifact`, `ReviewArtifact`, `TriageArtifact`, `SignoffArtifact`), Testing Pyramid evaluator, `WorkflowStore` state machine, `< 4 KB` `ResponseBudgeter`, config loader |
| `@tpa/kg` | `KnowledgeGraphStore` interface, `SqliteKnowledgeGraphStore` (`node:sqlite` + FTS5 + optional cosine vector scoring), `PostgresKnowledgeGraphStore` (`pg` + `pgvector` + optional Apache AGE), 8 narrow KG services |
| `@tpa/kg-ingestors` | `KgIngestor` interface, `IncrementalIngestionRunner` (SHA-256 hash + optional `git diff`), 4 reference ingestors (`OpenApiIngestor`, `TestSuiteAstIngestor`, `GoldenYamlSeedIngestor`, `MarkdownDocsIngestor`), offline `advisor` YAML seed extractor |
| `@tpa/adapters` | Canonical CTRF & JUnit XML parsers, `< 4 KB` failure clustering & fingerprinting, `VitestRunnerAdapter`, `PlaywrightRunnerAdapter`, `GoTestRunnerAdapter`, `PytestRunnerAdapter`, `GitHubIssuesAdapter`, `JiraIssueAdapter`, `GitHubActionsAdapter` |
| `@tpa/gates` | Deterministic project command gates, TS + Go AST anti-pattern checks, DRY duplication detector, E2E unit-logic smell detector, and Testing Pyramid balance enforcer |
| `@tpa/mcp-server` | Shared `< 4 KB`-budgeted tool registry + two focused stdio MCP servers: `tpa-kg-mcp` (8 KG tools) and `tpa-ops-mcp` (runners, reports, gates, workflow, issues, CI) |
| `@tpa/runtime` | Standalone headless CLI agent runner: provider-agnostic OpenAI-compatible/LiteLLM client (`planner`/`coder`/`advisor`), role-filtered workspace tools (strictly read-only `test-reviewer`), Zod schema-repair loop, and full state-machine orchestrator |
| `@tpa/cli` | Unified `tpa` CLI + harness preset exporters (`claude-code`, `cursor`, `codex`, `opencode`, `generic`) |

## The 6 `test-*` Roles & Model Aliases

| Role | Model Alias | Permissions | Primary Outputs |
| :--- | :--- | :--- | :--- |
| `test-orchestrator` | `planner` | Read-only + workflow transitions | State transitions, loop caps, human checkpoints |
| `test-planner` | `planner` | Read-only + KG queries + issue fetch | `TestPlanArtifact` (pyramid allocation + justifications) |
| `test-generator` | `coder` | Workspace write + KG read/upsert + `ops_run_tests` | `GenerationArtifact` + test/helper code |
| `test-reviewer` | `advisor` | **Strictly read-only** + `ops_run_gates` | `ReviewArtifact` (`pass` / `request_changes`) |
| `test-triager` | `advisor` | Read-only + CTRF summarizer + KG observations + draft-only issues | `TriageArtifact` + human-gated `BugIssueDraft` |
| `test-signoff` | `planner` | Read-only + gates + CI burn-in dispatch/poll | `SignoffArtifact` + PR-ready Markdown summary |
