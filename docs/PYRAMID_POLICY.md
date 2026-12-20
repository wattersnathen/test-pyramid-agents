# Testing Pyramid Policy & Deterministic Gates

## Layer Allocation Rules

`test-planner` must place every test scenario at the **lowest layer that can prove the behavior**:

1. **Layer 1 (`unit`)**: Pure calculations, validation rules, state machines, parsers, formatters. Zero network, zero DB, zero browser.
2. **Layer 2 (`integration`)**: SQL queries, HTTP handlers wired to stores, isolated UI components (`happy-dom` / Testing Library with mocked HTTP), message queue consumers.
3. **Layer 3 (`contract`)**: OpenAPI / GraphQL / Protobuf / webhook schema conformance, HTTP status & error payload contracts, backwards compatibility.
4. **Layer 4 (`e2e`)**: Thin top layer strictly for end-to-end cross-system critical user journeys. Every E2E scenario requires an explicit `layerJustification` explaining why Layers 1–3 are insufficient.

## Configurable Balance Enforcement (`tpa.config.json`)

```json
"pyramidPolicy": {
  "maxE2eShare": 0.15,
  "minUnitPlusIntegrationShare": 0.65,
  "requireE2eJustification": true,
  "enforceOnGates": true
}
```

Suites violating `maxE2eShare` or `minUnitPlusIntegrationShare` (once total tests >= 5) fail `tpa gates` and `ops_check_pyramid_balance` before PR signoff.

## Static AST & DRY Anti-Pattern Gates (`@tpa/gates`)

Checked deterministically on TS/JS and Go test files before semantic LLM review:
- **Hard sleeps** (`waitForTimeout`, `setTimeout`, `time.Sleep`) → Error
- **Focused tests left behind** (`test.only`, `it.only`, `describe.only`) → Error
- **Missing assertions** inside test blocks → Error
- **Hardcoded secret patterns** (`sk_live_`, `ghp_`, `AKIA...`) → Error
- **Brittle E2E selectors** (`nth-child`, raw `xpath=`) → Warning
- **Unit-logic-in-E2E smells** (validation permutation loops or > 6 test cases in a single E2E spec) → Warning
- **DRY duplication** (5+ identical normalized lines repeated across test files) → Warning
