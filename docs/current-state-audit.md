# Current State Audit

## Purpose

This document records the PlanLoopMCP RC1 Batch A repository reality audit.
It is documentation-only. It does not authorize source changes, dirty baseline
cleanup, staging, commits, pushes, or Workflow Automation Layer documentation.

## Repository State

| Field | Current State |
| --- | --- |
| Branch | `main` |
| Local HEAD | `e3dacff42b89031c8d3f08b39f5616edb1508314` |
| Upstream | `origin/main` |
| Upstream HEAD | `e3dacff42b89031c8d3f08b39f5616edb1508314` |
| Alignment | Local `HEAD` equals upstream `@{u}` |
| Last runtime lane | `MULTI_ROOT_RUNTIME_SEARCH_TEXT_FIX_AND_VERIFY_GATE` |
| Last runtime lane final state | `RUNTIME_LANE_PUSHED_REMOTE_ALIGNED` |

The last pushed runtime lane commit is:

```text
e3dacff fix(search-text): normalize ripgrep display paths for multi-root results
```

## Prior Runtime Verification

The runtime lane was verified before this Batch A audit.

| Check | Result |
| --- | --- |
| `git diff --check` | PASS |
| `npm test -- tests/config.test.ts tests/multiRoot.test.ts` | PASS, 100/100 |
| Targeted npm resolution | `tsx --test tests/**/*.test.ts tests/config.test.ts tests/multiRoot.test.ts` |
| `npm test` | PASS, 100/100 |
| Multi-root `search_text` alias path | PASS, returns `first/first.txt` |
| `package-lock.json` | Unchanged during runtime lane |

Batch A will rerun the required verification commands after adding this audit
and `docs/runtime-capability-matrix.md`.

## Dirty Baseline Classification

The current dirty baseline is outside the Batch A allowed file set and must be
preserved. Batch A must not clean, stage, commit, revert, stash, or normalize
these paths.

| Path | Status | Classification |
| --- | --- | --- |
| `Use Copied Repo.command` | deleted | forbidden operator/local baseline |
| `MCP Root Manager.command` | untracked | forbidden operator/local baseline |
| `Run Named Tunnel.command` | untracked | forbidden operator/local baseline |
| `mcp-roots.conf` | untracked | forbidden local config baseline |
| `scripts/manage-mcp-roots.sh` | untracked | forbidden operator tooling baseline |
| `scripts/start-multi-root-from-file.sh` | untracked | forbidden operator tooling baseline |
| `scripts/start-multi-root.sh` | untracked | forbidden operator tooling baseline |

No Batch A changes are allowed in runtime source, tests, README files, package
manifests, lockfiles, operator tooling, local config, `.github/**`,
`.orchestrator/**`, generated artifacts, or Workflow Automation Layer docs.

## Lockfile State

`package-lock.json` is outside the Batch A allowed file set and must remain
unchanged.

Current observed SHA-256:

```text
d512cf1993eb9678d9be2166c23fbd3e25e1c47c19b178ba5e1f9194e73f86c3
```

## Workflow Automation Layer Boundary

Workflow Automation Layer documentation remains blocked for this RC1 Batch A.

The following file does not currently exist and must not be created by Batch A:

```text
docs/planloop-workflow-automation-layer.md
```

Any future Workflow Automation Layer documentation requires a separate gate
that revalidates the dirty baseline and allowed-file boundary.

## Batch A Scope Decision

Batch A is audit and matrix documentation only.

Allowed files:

- `docs/current-state-audit.md`
- `docs/runtime-capability-matrix.md`

If this audit discovers a runtime behavior bug, the correct result is:

```text
PLANLOOP_BATCH_A_RUNTIME_FIX_REQUIRED_SPLIT
```

Runtime fixes must not be bundled into Batch A.
