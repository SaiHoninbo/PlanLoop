# Cross-Repo Execution Router Sample

## Example Request

```md
# Objective

Ship a scoped product change in the repo where the customer-facing behavior
actually lives, while avoiding unnecessary governance expansion.
```

## Example Command

```bash
npm run orchestrator:cross-repo-plan -- \
  --request request.md \
  --target-repo Pixiu \
  --known-baseline "main == origin/main" \
  --known-baseline "tracked dirty == NONE" \
  --candidate-scope "src/app.ts" \
  --candidate-scope "tests/app.test.ts"
```

## Example Outcome

The generator writes `cross-repo-execution-plan.md` containing:

- the original objective
- the GPT acceleration candidate
- the recommended target repo
- candidate allowed files
- repo-local checks Codex must perform
- stop conditions and verification requirements
- explicit non-authorization language

The artifact does not authorize execution. It supports planning across repos,
but Codex must still validate one target repo before any implementation begins.
