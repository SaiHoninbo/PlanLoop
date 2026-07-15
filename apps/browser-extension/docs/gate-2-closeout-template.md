# Gate 2 Closeout Template

```yaml
result: PASS_OR_PARTIAL_PASS_OR_FAIL_OR_BLOCKED
runtime_safety:
  selector_health: PENDING
  fail_open: PENDING
  focus_and_ARIA: PENDING
  restore_latch: PENDING
  observer_lifecycle: PENDING
build:
  deterministic_double_build: PENDING
  no_remote_code: PENDING
  no_extra_chunks: PENDING
benchmark:
  classifier_result: PENDING
  production_ChatGPT_improvement: NOT_CLAIMED
repository:
  staged_files: NONE
  commit: NO
  push: NO
```

## Codebase Memory Runtime Cache Relock

`.codebase-memory/` is a generated advisory runtime cache. It is not source,
build input, a governance authority, or a feature-commit artifact. It must stay
untracked and must not be staged. The repository classifier validates the
directory directly instead of treating a non-empty `git status` as sufficient
evidence.

The exact allowed entries are:

```text
.codebase-memory/.gitattributes
.codebase-memory/artifact.json
.codebase-memory/graph.db.zst
```

The validator blocks unexpected entries, tracked or staged cache entries,
malformed `artifact.json`, a missing or empty graph, feature source hash drift,
feature diff changes caused by the cache, and build-input hash changes caused by
the cache. A valid cache may change while a gate runs; those changes remain
non-blocking only when the feature baseline is unchanged.
