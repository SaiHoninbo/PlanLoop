# PLANLOOP_CODEBASE_MEMORY_INDEX_REPOSITORY_WRITE_SEMANTICS_PREFLIGHT

## Design outcome

```text
result: PASS_INDEX_REPOSITORY_WRITE_SEMANTICS_PREFLIGHT_DESIGN_LOCKED
formal_state: INDEX_REPOSITORY_WRITE_SEMANTICS_PREFLIGHT_DESIGN_LOCKED_EXECUTION_NOT_AUTHORIZED
```

This document locks the read-only preflight contract for proving the write
semantics of the Codebase Memory provider's `index_repository` tool before any
canonical reindex execution.

It does not authorise `index_repository`, provider registry mutation,
repository artifact mutation, graph queries, source changes, Git actions, or
cleanup.

## Current state

```yaml
canonical_reindex_gate:
  design: LOCKED
  execution_authorized: false
  execution_completed: false

write_semantics_preflight:
  design: LOCKED
  execution: NOT_STARTED

provider_metadata_v1:
  status: BLOCKED
```

The current blocker is:

```text
index_repository write semantics unresolved
```

Canonical reindex must not execute until this precondition is proven.

## Preflight boundary

```yaml
mode: READ_ONLY_PREFLIGHT

index_repository_authorized: false
provider_mutation_authorized: false
repo_artifact_mutation_authorized: false
graph_query_authorized: false
git_actions_authorized: false
```

The only question this preflight may answer is:

```text
For the exact future index_repository request shape, does the provider have a
verifiable contract that does not write repo-local .codebase-memory/** while
still creating a persistent active-provider canonical project?
```

## Non-authorization boundary

This preflight does not authorise:

- executing `index_repository`;
- executing validate-only or dry-run commands whose read-only semantics are not
  already proven;
- provider registry writes;
- repository-local `.codebase-memory/**` writes;
- graph queries;
- provider metadata discovery;
- source changes;
- Git stage, commit, push, restore, branch, merge, or cleanup.

## Acceptable evidence hierarchy

Evidence should be collected in this order:

1. Live `tools/list` schema and field descriptions.
2. Provider help or official runtime contract.
3. Provider source or implementation evidence precisely matched to the active
   binary version.
4. Config resolution and default closure.
5. Existing same-version, same-request-shape provider behavior evidence.

The following may support a finding but cannot independently prove PASS:

- binary strings;
- field-name intuition;
- historical absence of observed file changes;
- intuitive meaning of `persistence=false`;
- behavior from a different provider version.

In particular:

```text
persistence=false
!= active-provider-storage-only persistence
```

The provider may define `false` as no persistence, memory-only indexing,
repository artifact output without registration, no provider registry write, or
another undocumented default. The meaning must be proven, not inferred.

## Required request semantics

The preflight must resolve:

```yaml
request_semantics:
  persistence_parameter:
    type: required
    allowed_values: required
    default_value: required
    false_semantics: required
    true_semantics: required

  write_targets:
    active_provider_storage: explicit
    repo_local_artifact: explicit
    temporary_paths: explicit
    global_config: explicit

  registration_behavior:
    project_registry_entry_created: explicit
    ready_status_persisted: explicit
    restart_survival: explicit
```

It must also answer:

```text
If persistence=false does not write repo-local artifact, does it still create a
persistent active-provider canonical project usable by later metadata discovery?
```

If the answer is no, the request does not satisfy the recovery purpose even if
it protects the repository artifact.

## Validate-only and dry-run boundary

Validate-only or dry-run operations are evidence only if the provider already
guarantees:

```yaml
validate_only:
  provider_registry_write: false
  repo_artifact_write: false
  source_scan_side_effect: false
  temporary_state_cleanup: guaranteed
```

The preflight must not execute validate-only or dry-run merely to discover
whether it is safe.

## Required closure

A PASS must prove a single exact future request shape:

```yaml
proven_request:
  tool: index_repository
  repo_path: /Users/md/Antigravity MD/PlanLoopMCP
  mode: exact_value_or_provider_default
  persistence: exact_value

repo_local_artifact_write: false
active_provider_project_persistence: true
provider_registry_entry_created: true
restart_survival: true
```

If the provider schema has no explicit mode or persistence field, the provider
default semantics must be documented and bound. If defaults cannot be resolved,
the preflight blocks.

## Formal outcomes

### Write semantics proven

```text
result: PASS
formal_state: PASS_INDEX_REPOSITORY_WRITE_SEMANTICS_PREFLIGHT_PROVEN
```

The closeout must include:

```yaml
proven_request:
  persistence: exact_value

repo_local_artifact_write: false
active_provider_project_persistence: true
canonical_reindex_execution_authorized: false
```

This PASS only removes the specific canonical reindex precondition. It does not
authorise canonical reindex execution.

### Unable to prove

```text
result: BLOCKED
formal_state: BLOCKED_CANONICAL_REINDEX_PRECONDITION_UNPROVEN
reason: repo_artifact_write_semantics_unresolved
```

### Provider requires repository artifact mutation

```text
result: BLOCKED
formal_state: BLOCKED_INDEX_REPOSITORY_REQUIRES_REPO_ARTIFACT_MUTATION
reason: no_active-provider-only_persistence_mode
```

This result may lead to a separate mutation-boundary expansion review. The
preflight itself must not relax the repository artifact preservation policy.

## Post-preflight state

After this design lane:

```yaml
write_semantics_preflight:
  design: LOCKED
  execution_authorized: false

canonical_reindex_gate:
  execution_authorized: false
  execution_completed: false

provider_metadata_v1:
  status: BLOCKED
```

Future execution of this preflight requires separate explicit authorisation.
