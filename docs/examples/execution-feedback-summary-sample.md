# Execution Feedback Summary Sample

## Example Command

```bash
npm run orchestrator:feedback-intake -- --closure closure.md
```

## Example Input

```md
result: PASS_WITH_BROWSER_SMOKE_BLOCKED
formal_state: LEVEL0_CONSOLE_UX_POLISH_BATCH_CLOSED_REMOTE_ALIGNED
target_repo: PlanLoopMCP
candidate_mode: COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE
browser_smoke: BLOCKED
changed_files:
  - src/index.ts
  - tests/status.test.ts
verification:
  git_diff_check: PASS
  npm_run_check: PASS
  npm_test: PASS
blocking_reason:
  - local localhost isolation prevented stable live browser access
```

## Example Outcome

The generator writes `execution-feedback-summary.md` containing:

- target repo
- GPT proposed mode
- Codex selected mode
- accepted files
- verification actually used
- blockers encountered
- browser evidence status
- reusable pattern
- next acceleration recommendation

Missing fields remain marked as `not declared in closure record`.
