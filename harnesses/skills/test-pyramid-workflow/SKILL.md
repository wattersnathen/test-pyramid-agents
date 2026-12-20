---
name: test-pyramid-workflow
description: Testing Pyramid First agentic test orchestration workflow using tpa-kg-mcp and tpa-ops-mcp servers. Use when planning, generating, reviewing, triaging, or signing off tests across Unit, Integration/Component, Contract/API, and E2E layers.
---

# Testing Pyramid Agentic Workflow (`test-*`)

Follow this workflow whenever adding, updating, or triaging automated tests in a repository configured with `test-pyramid-agents` (`tpa`).

## Core Rule: Push Tests Down the Pyramid
1. **Unit**: Pure logic, edge cases, state transitions, validation rules
2. **Integration / Component**: DB queries, HTTP handlers, isolated UI components, message consumers
3. **Contract / API**: OpenAPI/GraphQL/event schema compatibility and HTTP status/error contracts
4. **E2E**: Thin top layer reserved strictly for high-value cross-system user journeys

## Stage Sequence
1. **Plan (`test-planner`)**:
   - Call `kg_query_context`, `kg_get_test_inventory`, `kg_trace_impact`, and `kg_lookup_test_vector`.
   - Produce a pyramid-allocated plan justifying each layer and flagging E2E anti-patterns.
   - Ask the user for plan approval before writing test code.
2. **Generate (`test-generator`)**:
   - Call `kg_lookup_api_seeding` and reuse existing helpers/fixtures before creating new ones.
   - Write clean tests with zero hard sleeps, `.only`, or hardcoded secrets.
   - Verify with `ops_run_tests`.
3. **Review (`test-reviewer`, read-only)**:
   - Run `ops_run_gates` and `ops_check_pyramid_balance` first, then semantic review.
   - Loop with `test-generator` (max 3 iterations) until gates and pyramid balance pass.
4. **Triage (`test-triager`, on any failure)**:
   - Use `ops_summarize_failures` (`< 4 KB`) and `kg_find_similar_failures`.
   - Fix test bugs, record flakes via `kg_record_observation`, or draft human-gated bug issues via `ops_issue_draft_bug`.
5. **Signoff (`test-signoff`)**:
   - Audit diff + pyramid distribution, optionally trigger `ops_ci_trigger_burnin`, and present a PR-ready summary for human approval.
