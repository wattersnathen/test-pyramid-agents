# Writing Custom Adapters

`test-pyramid-agents` decouples orchestration from your tech stack via three small interfaces in `@tpa/adapters`:

## 1. Custom Test Runner (`TestRunnerAdapter`)

Implement `TestRunnerAdapter` to integrate `pytest`, Jest, RSpec, `cargo test`, or Maven/Gradle:
- Execute the underlying test command with JSON or JUnit XML reporting.
- Convert output into canonical **CTRF** (`buildCtrfReport` or `parseJunitXmlToCtrf`).
- Classify each test entry into `unit | integration | contract | e2e`.
- Return `summarizeCtrfReport(ctrf)` so failure clusters stay `< 4 KB`.

## 2. Custom Issue Tracker (`IssueTrackerAdapter`)

Implement `fetchIssue`, `draftBugIssue`, and `createApprovedIssue`.
- **Mandatory invariant**: `createApprovedIssue(draft)` MUST throw if `draft.approvedByHuman !== true`.

## 3. Custom CI Provider (`CIProviderAdapter`)

Implement `triggerBurnIn` and `pollLatestRun` (e.g., GitLab Pipeline Triggers API or Buildkite Builds API) returning a compact `CiRunSummary`.
