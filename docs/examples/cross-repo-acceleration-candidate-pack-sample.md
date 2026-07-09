# Cross-Repo Acceleration Candidate Pack Sample

## Example Request

```md
# Objective

Ship a bounded implementation slice in the repo where the real product outcome
lands, while giving Codex a fast path plus compliant fallbacks.
```

## Example Command

```bash
npm run orchestrator:cross-repo-pack -- \
  --request request.md \
  --preferred-target-repo FoodTruck \
  --target-repo-candidate FoodTruck \
  --target-repo-candidate Pixiu \
  --known-baseline "main == origin/main" \
  --known-baseline "tracked dirty == NONE" \
  --candidate-scope "src/orders.ts" \
  --candidate-scope "tests/orders.test.ts" \
  --negative-scope "docs/governance/**" \
  --negative-scope "package-lock.json unless dependency changed" \
  --evidence-default "typecheck" \
  --evidence-default "relevant tests"
```

## Example Outcome

The generator writes `cross-repo-acceleration-candidate-pack.md` containing:

- target repo candidates
- preferred target repo
- fastest plausible path
- safer fallback path
- split fallback path
- candidate allowed files
- negative scope
- evidence ladder
- Codex narrowing priority order

The pack is not execution authorization. It exists to reduce Codex reinvention
and back-and-forth before repo-local validation.
