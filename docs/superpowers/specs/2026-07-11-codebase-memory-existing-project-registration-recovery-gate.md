# PLANLOOP_CODEBASE_MEMORY_EXISTING_PROJECT_REGISTRATION_RECOVERY_GATE

## Gate state

```text
gate: PLANLOOP_CODEBASE_MEMORY_EXISTING_PROJECT_REGISTRATION_RECOVERY_GATE
mode: READ_ONLY_RECOVERY_PATH_REVIEW

read_only_discovery_authorized: YES
registration_authorized: NO
import_authorized: NO
reindex_authorized: NO
provider_registry_mutation_authorized: NO
graph_query_authorized: NO
```

This gate determines whether the repository-local Codebase Memory artifact can
be safely recovered into the active Codebase Memory provider registry through a
provider-supported mechanism.

It does not authorise registration, import, copying into provider storage,
reindexing, provider configuration mutation, graph queries, PlanLoop source
changes, or Git actions.

## Objective

The only route-selection question is:

```text
Can the existing repository-local artifact be safely registered by the active
provider, or must recovery use a provider-owned canonical reindex?
```

The gate may identify one of these candidate routes:

```text
PROVIDER_SUPPORTED_EXISTING_ARTIFACT_REGISTRATION
PROVIDER_OWNED_CANONICAL_REINDEX
```

Selecting a route does not authorise executing that route. Execution requires a
separate gate.

## Existing evidence

The current repository-local artifact evidence is:

```yaml
repo_local_artifact:
  path: .codebase-memory/artifact.json
  schema_version: 1
  commit: 4f6d6edfc69b9d7abc7c001af3e0848aef277715
  indexed_at: 2026-07-11T08:44:04Z
  project: Users-md-Antigravity-MD-PlanLoopMCP
  nodes: 11
  edges: 10
  original_size: 1769472
  compressed_size: 10113

compressed_payload:
  path: .codebase-memory/graph.db.zst
  observed_size: 10113

active_provider:
  exact_planloop_project_binding: unavailable
  repo_local_artifact_is_registry_binding: false
```

The fixed fail-closed rule is:

```text
repo-local artifact exists
!= active provider project registration
```

The artifact manifest does not itself prove exact canonical root binding,
provider registry binding, indexed-source fingerprint, fingerprint scope,
fingerprint algorithm, generation identity, or registration provenance.

The observed 11-node / 10-edge payload must not be presumed complete or
corrupt. Completeness has to be proven from provider schema or payload metadata.

## Exact file boundary

This review authorises only this documentation file:

```text
docs/superpowers/specs/2026-07-11-codebase-memory-existing-project-registration-recovery-gate.md
```

It does not authorise changes to:

- `src/**`
- `tests/**`
- `scripts/**`
- `package.json`
- `package-lock.json`
- `.codebase-memory/**`
- `docs/superpowers/specs/2026-07-11-codebase-memory-direct-dual-mcp-client-integration-contract-review.md`

It also does not authorise stage, commit, push, restore, artifact cleanup, or
provider-root cleanup.

## Precheck evidence

Before any future read-only discovery run, record:

```text
git branch --show-current
git rev-parse HEAD
git status --short --untracked-files=all
git diff --name-status
git diff --cached --name-status
```

The existing dirty baseline may be observed and preserved only. It must not be
cleaned, staged, restored, or modified by this gate.

If the target spec already exists and belongs to another lane, stop and report a
scope collision.

## Read-only discovery scope

### Provider identity

Record safe metadata:

```yaml
provider_identity:
  executable_path: required
  executable_realpath: required
  executable_hash: required
  launcher_version: required
  mcp_server_info_version: required
  HOME: required
  XDG_overrides: required
  active_storage_root: required
```

If launcher and MCP server report different versions, record the discrepancy.
Do not infer a different binary or failure cause unless executable identity
evidence proves it.

### Supported recovery mechanisms

Provider capability discovery is limited to non-mutating mechanisms:

```text
launcher --help
subcommand --help
MCP initialize
MCP tools/list
non-mutating project listing
documented schema inspection
```

The review must answer:

```yaml
provider_capabilities:
  existing_artifact_registration_supported: true | false | unresolved
  existing_artifact_import_supported: true | false | unresolved
  canonical_reindex_supported: true | false | unresolved
  validate_only_or_dry_run_supported: true | false | unresolved
```

Do not probe capability by executing import, registration, reindex, status calls
that may mutate registry state, or graph queries.

### Artifact integrity

The review must record:

```yaml
artifact_integrity:
  artifact_manifest_hash: required
  compressed_payload_hash: required
  manifest_compressed_size_matches_file: required
  decompression_integrity: required
  payload_format_identified: required
  payload_schema_identified: required
```

Payload inspection may use a fresh disposable inspection root. It must not
decompress in place, modify the repository artifact, move the artifact, write to
active provider storage, or perform payload migration.

Disposable inspection roots are evidence roots. They may be preserved or cleaned
only under the closeout authorisation for the specific run.

### Schema compatibility

The review must determine:

```yaml
schema_compatibility:
  artifact_schema_version: required
  payload_schema_version: required
  active_provider_expected_schema: required
  compatibility_result: compatible | incompatible | unresolved
  migration_required: true | false | unresolved
```

An artifact that requires migration before load is not safe for direct existing
artifact registration under this gate.

### Exact root and project binding

An existing artifact route requires all of:

```yaml
root_binding:
  canonical_repo_root: /Users/md/Antigravity MD/PlanLoopMCP
  artifact_bound_root: exact_match_required
  provider_project_identity: exact_match_required
  project_slug_collision_absent: required
  alternate_root_collision_absent: required
```

The manifest value:

```text
project: Users-md-Antigravity-MD-PlanLoopMCP
```

is not sufficient by itself to prove canonical repository root binding.

### Provenance and freshness inputs

The review must determine whether the artifact or payload contains:

```yaml
provenance:
  indexed_commit: required
  indexed_source_fingerprint: required
  fingerprint_scope: required
  fingerprint_algorithm: required
  generation_identity: required
  indexed_at: required
```

These fields are required inputs for future V1 provider metadata discovery.
`indexed_commit` alone does not make the registration route safe.

### Payload completeness

The review must prove:

```yaml
payload_completeness:
  declared_node_count_matches_payload: required
  declared_edge_count_matches_payload: required
  extraction_or_serialization_complete: required
  truncation_marker_absent: required
  partial_index_marker_absent: required
  failed_generation_marker_absent: required
```

If the provider or payload has no verifiable completeness semantics, the result
is:

```text
BLOCKED_EXISTING_ARTIFACT_NOT_SAFE_FOR_REGISTRATION_RECOVERY
reason: payload_completeness_unproven
```

### Registry collision review

Read-only active provider registry inspection must determine:

```yaml
registry_collision:
  exact_project_entry_present: false_required_for_recovery
  same_slug_different_root: absent
  same_root_different_identity: absent
  stale_partial_entry: absent_or_explicitly_handled
  registry_lock_or_incomplete_transaction: absent
```

The gate must not create, modify, rename, delete, vacuum, migrate, or repair any
provider registry database.

### Hidden reindex exclusion

If a purported existing-artifact registration mechanism silently reindexes,
replaces payload, migrates with source rescan, reads source files to rebuild the
index, or overwrites registry entries, it is not Route A.

Classify that mechanism as `PROVIDER_OWNED_CANONICAL_REINDEX` when the behavior
is explicit and safe to plan. If semantics are unclear, stop with:

```text
BLOCKED_PROVIDER_REGISTRATION_MECHANISM_UNRESOLVED
```

## Route selection

### Route A: existing artifact registration

Route A may be selected only when every condition holds:

```yaml
route_a_requires:
  provider_supported_registration_mechanism: true
  mechanism_semantics_resolved: true
  no_hidden_reindex: true
  artifact_schema_compatible: true
  payload_integrity_passed: true
  payload_completeness_passed: true
  exact_root_binding_proven: true
  project_identity_collision_absent: true
  provenance_sufficient: true
  future_v1_metadata_inputs_available: true
```

Route A selection still does not authorise registration.

### Route B: provider-owned canonical reindex

Route A must not be used when any of these applies:

- artifact schema is incompatible;
- payload completeness is unproven;
- exact root binding is unavailable;
- provider-supported registration is unavailable;
- registration mechanism performs hidden reindex;
- required provenance or generation metadata is unavailable;
- registry collision cannot be safely resolved;
- mechanism semantics are ambiguous.

If the provider exposes a clear canonical reindex path that can be bound to the
exact repository root, the review may select:

```text
PROVIDER_OWNED_CANONICAL_REINDEX
```

This gate still must not execute the reindex.

## Stop conditions

Stop immediately if any condition appears:

- provider command may mutate registry state;
- provider command may implicitly reindex;
- artifact must be migrated to inspect;
- active registry collision requires cleanup;
- exact root cannot be proven;
- payload decompression would modify the source artifact;
- secret or credential material would enter evidence;
- unexpected production or user-home path access is required;
- graph query is required to decide registration safety.

## Formal outcomes

### Recovery path identified

```text
result: PASS
formal_state: PASS_EXISTING_PROJECT_REGISTRATION_RECOVERY_PATH_IDENTIFIED_EXECUTION_NOT_AUTHORIZED
```

The closeout must include:

```yaml
selected_route: PROVIDER_SUPPORTED_EXISTING_ARTIFACT_REGISTRATION | PROVIDER_OWNED_CANONICAL_REINDEX
evidence_chain: required
recommended_execution_gate: required
mutation_performed: false
```

### Existing artifact unsafe

```text
result: BLOCKED
formal_state: BLOCKED_EXISTING_ARTIFACT_NOT_SAFE_FOR_REGISTRATION_RECOVERY
```

The closeout must include a specific reason, such as:

```text
payload_completeness_unproven
exact_root_binding_unavailable
future_v1_metadata_inputs_unavailable
schema_compatibility_unproven
```

### Provider mechanism unresolved

```text
result: BLOCKED
formal_state: BLOCKED_PROVIDER_REGISTRATION_MECHANISM_UNRESOLVED
```

This result is required when provider-supported registration, import, dry-run,
or canonical reindex semantics cannot be established without mutation.

## Closeout evidence

Every closeout must report:

```yaml
registration_performed: false
import_performed: false
reindex_performed: false
provider_registry_modified: false
repo_artifact_modified: false
graph_query_performed: false
git_actions_performed: false
```

The validation command for this document is:

```text
git diff --check -- docs/superpowers/specs/2026-07-11-codebase-memory-existing-project-registration-recovery-gate.md
```

The allowed-files proof must show that relative to the precheck baseline, this
gate only created the exact documentation file named above.
