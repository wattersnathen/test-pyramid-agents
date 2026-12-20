# Contributing to `test-pyramid-agents`

We welcome new runner adapters (`pytest`, Jest, RSpec, Cargo test, JUnit/Gradle), CI providers (GitLab CI, Buildkite, CircleCI), issue trackers (Linear, Azure Boards), and Knowledge Graph ingestors (GraphQL, Protobuf, AsyncAPI, polyglot code-boundary extractors).

## Local Development

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

## Contribution Guidelines

1. **Preserve the `< 4 KB` deterministic tool ceiling**: Every MCP/ops tool must return compact structured summaries passed through `enforceByteBudget` from `@tpa/core`.
2. **Push tests down the pyramid**: Add unit tests in the package's `src/*.test.ts` first; use integration tests for SQLite/HTTP/MCP boundaries.
3. **Never bypass human gates**: Side-effecting actions like filing bug issues must always require verified human checkpoint approval.
4. **Keep zero-infra local dev working**: New features must work cleanly with the default `node:sqlite` backend without requiring Docker or external API keys.
