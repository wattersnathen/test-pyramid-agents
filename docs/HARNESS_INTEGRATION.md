# Harness Integration & Headless CI Execution

`test-pyramid-agents` is **harness-agnostic**: you can run the `test-*` workflow interactively inside your favorite MCP coding agent OR headlessly in terminal/CI.

## Interactive Coding-Agent Harnesses

Run `tpa init --harness <target>` in your repository root:

| Target | Generated Files |
| :--- | :--- |
| `--harness claude-code` | `tpa.config.json`, `.mcp.json`, `.claude/agents/test-*.md`, `.agents/skills/test-pyramid-workflow/SKILL.md` |
| `--harness cursor` | `tpa.config.json`, `.cursor/mcp.json`, `.cursor/rules/test-pyramid.mdc`, `.agents/skills/test-pyramid-workflow/SKILL.md` |
| `--harness codex` | `tpa.config.json`, `.codex/mcp.json`, `AGENTS.md`, `.agents/skills/test-pyramid-workflow/SKILL.md` |
| `--harness opencode` | `tpa.config.json`, `opencode.jsonc`, `.opencode/agents/test-*.md`, `.agents/skills/test-pyramid-workflow/SKILL.md` |
| `--harness generic` | `tpa.config.json`, `mcp.tpa.json`, `AGENTS.md`, `.agents/skills/test-pyramid-workflow/SKILL.md` |

## Standalone Headless CLI & Model Routing

Point `models.planner`, `models.coder`, and `models.advisor` in `tpa.config.json` at any OpenAI-compatible endpoint:
- **LiteLLM Proxy** (`http://localhost:4000/v1`, see `litellm.config.example.yaml`)
- **Ollama** (`http://localhost:11434/v1` with Qwen 2.5 / Qwen 2.5 Coder)
- **OpenRouter**, **vLLM**, **OpenAI**, or **Gemini OpenAI-compatible endpoint**

### Human Checkpoints in CI

In non-interactive CI environments, hitting `plan_approval`, `bug_issue_approval`, or `signoff_approval` saves `.tpa/runs/<run-id>/state.json` and exits with status code **`20`** (`AWAITING_HUMAN_CHECKPOINT`). Once reviewed:

```bash
tpa workflow approve <run-id> --checkpoint plan_approval
tpa workflow resume <run-id>
```
