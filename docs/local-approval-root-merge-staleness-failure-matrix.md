# Local Approval Root Merge Staleness Failure Matrix

## Purpose

This document defines the docs-only matrix for local approval staleness,
startup root merge behavior, proposal rejection, and activation failure
isolation.

It complements
`docs/local-approval-and-startup-root-activation-control-contract.md` and does
not authorize runtime implementation, CLI flags, approval files, readonly
console mutation, root hot reload, session rebinding, cloud approval, or writes
to `mcp-roots.conf`.

## Canonical Behavior

The matrix preserves:

```yaml
failure_isolation: REJECT_PROPOSAL_PRESERVE_EXISTING_ROOTS
activation_mode: STARTUP_ONLY
approved_mapping_merge: APPEND_ONLY
alias_conflict_behavior: REJECT_PROPOSAL
readonly_console_authority: VISIBILITY_ONLY
```

Existing explicit roots are preserved when mapping-derived proposals fail.
Rejected proposals do not modify startup roots, mapping files, environment
variables, or `mcp-roots.conf`.

## Required Failure States

The minimum failure-state vocabulary is:

- `APPROVAL_MISSING`
- `APPROVAL_REJECTED`
- `APPROVAL_EXPIRED`
- `APPROVAL_STALE`
- `MAPPING_PATH_MISSING`
- `MAPPING_PERMISSION_DENIED`
- `MAPPING_INVALID`
- `ALIAS_CONFLICT`
- `DUPLICATE_LOGICAL_REPO`
- `CANONICAL_VALIDATION_FAILED`
- `POLICY_MATERIALIZATION_FAILED`
- `EXPLICIT_ROOT_CONFLICT`
- `INSUFFICIENT_EVIDENCE`

Each state defines:

- source evidence
- proposal state
- approval state
- activation eligibility
- existing-root disposition
- operator-visible meaning
- prohibited automatic action
- recovery condition
- safe audit or diagnostic evidence
- redaction requirement

## Failure Matrix

| State | Source evidence | Proposal state | Approval state | Activation eligibility | Existing-root disposition | Operator-visible meaning | Prohibited automatic action | Recovery condition | Safe evidence | Redaction requirement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `APPROVAL_MISSING` | no explicit startup approval declaration | `ELIGIBLE` or `PROPOSED` | `NOT_REQUESTED` | denied | preserved | local approval is required before startup activation | infer approval from mapping status | explicit local approval is declared | safe proposal ID, alias, logical repo ID | no absolute path or fingerprint raw value |
| `APPROVAL_REJECTED` | explicit local rejection | `BLOCKED` | `REJECTED` | denied | preserved | local operator rejected activation | retry activation automatically | new explicit approval after rejection policy allows it | rejection category and timestamp | no raw startup config |
| `APPROVAL_EXPIRED` | configured approval expiry elapsed | `BLOCKED` | `EXPIRED` | denied | preserved | approval is no longer valid | refresh approval automatically | explicit reapproval | expiry category and timestamp | no absolute path |
| `APPROVAL_STALE` | mapping fingerprint, alias, path, identity, or material revision changed | `BLOCKED` | `STALE` | denied | preserved | mapping changed after approval | reuse stale approval | explicit reapproval against current mapping | stale category and redacted revision reference | no fingerprint raw value |
| `MAPPING_PATH_MISSING` | effective mapping status is `PATH_MISSING` | `NOT_ELIGIBLE` | unchanged or stale | denied | preserved | local path is not available | create or guess local path | local path is reselected and explicitly approved | safe failure category | no path reconstruction |
| `MAPPING_PERMISSION_DENIED` | effective mapping status is `PERMISSION_DENIED` | `NOT_ELIGIBLE` | unchanged or stale | denied | preserved | local path is not readable by runtime | downgrade to active or treat as missing | local permission fixed and approval revalidated | safe failure category | no directory details |
| `MAPPING_INVALID` | mapping record fails validation | `BLOCKED` | unchanged or stale | denied | preserved | mapping metadata is invalid | drop invalid fields and continue | mapping file corrected before startup | validation category only | no raw JSON |
| `ALIAS_CONFLICT` | proposal alias conflicts with explicit root alias | `BLOCKED` | `APPROVED` may exist but cannot activate | denied | preserved | alias already belongs to an explicit root | overwrite existing alias | operator chooses a non-conflicting alias and reapproves | alias conflict category | no path disclosure |
| `DUPLICATE_LOGICAL_REPO` | more than one approved proposal targets same logical repo | `BLOCKED` | `APPROVED` may exist but cannot activate | denied | preserved | duplicate logical repo activation is ambiguous | choose one automatically | explicit policy gate or operator resolution | duplicate logical repo category | no local paths |
| `CANONICAL_VALIDATION_FAILED` | RootConfig candidate fails existing alias/path validation | `BLOCKED` | `APPROVED` may exist but cannot activate | denied | preserved | candidate did not pass canonical validation | bypass validation | correct proposal inputs and reapprove | validation failure category | no absolute path |
| `POLICY_MATERIALIZATION_FAILED` | `createPolicyContext` cannot materialize candidate | `BLOCKED` | `APPROVED` may exist but cannot activate | denied | preserved | policy root creation failed | force root into active policy | fix underlying local condition and restart | materialization failure category | no realpath or filesystem listing |
| `EXPLICIT_ROOT_CONFLICT` | proposal conflicts with `MCP_ROOTS` or `--root-map` semantics | `BLOCKED` | `APPROVED` may exist but cannot activate | denied | preserved | explicit startup root takes precedence | let approved mapping override explicit root | operator changes explicit config or proposal | conflict category and alias | no environment values |
| `INSUFFICIENT_EVIDENCE` | freshness, identity, or compatibility evidence is incomplete | `BLOCKED` | `PENDING_LOCAL_APPROVAL` or `STALE` | denied | preserved | there is not enough safe evidence to activate | treat unknown as approved or valid | collect bounded local evidence and reapprove | missing evidence category | no raw config or path data |

## Root Merge Rules

The startup merge order is:

```text
MCP_ROOTS
+ --root-map
+ approved mapping proposals
-> configuredRoots

--root
-> fallback only when configuredRoots is empty
```

Approved mapping proposals append only after passing approval freshness,
effective mapping status, alias conflict, duplicate logical repo, and canonical
validation checks.

Merge rules:

- `MCP_ROOTS` entries are explicit startup roots.
- `--root-map` entries append to explicit startup roots.
- approved mapping proposals may append only when non-conflicting.
- `--root` remains fallback-only when no configured roots exist.
- approved mappings never overwrite explicit roots.
- rejected proposals do not alter explicit roots.
- failed proposal activation does not fail existing explicit roots.

## Staleness Rules

Approval becomes stale when any bound material changes:

- `deviceId`
- `workspaceId`
- `logicalRepoId`
- `alias`
- `mappingFingerprint`
- `mappingUpdatedAt`
- absolute local path
- effective mapping status
- device binding validity

Stale approval cannot activate and must not auto-refresh.

If a path moves, permission changes, or the mapping file changes after approval,
the approval is no longer enough for startup activation until explicitly
revalidated.

## Expiry Rules

Approval becomes expired when its configured validity window ends.

Expired approval:

- cannot activate
- cannot be extended automatically
- cannot be refreshed by path existence
- cannot be refreshed by console visibility
- cannot be refreshed by cloud metadata

Reapproval must be explicit and local.

## Activation Failure Isolation

Failure isolation is:

```yaml
invalid_approval:
  proposal_activation: denied
  existing_roots: preserved
stale_approval:
  proposal_activation: denied
  existing_roots: preserved
mapping_path_missing:
  proposal_activation: denied
  existing_roots: preserved
alias_conflict:
  proposal_activation: denied
  existing_roots: preserved
canonical_validation_failed:
  proposal_activation: denied
  existing_roots: preserved
```

Proposal failure must not delete mappings, rewrite approvals, mutate explicit
roots, write `mcp-roots.conf`, or restart runtime.

## Safe Diagnostics

Safe diagnostics may include:

- failure state
- proposal state
- approval state
- activation state
- alias
- logical repo ID
- device/workspace IDs
- timestamp
- redacted revision or fingerprint reference

Safe diagnostics must not include:

- absolute path
- realpath
- approval fingerprint raw value
- raw startup arguments
- environment values
- raw mapping JSON
- credentials
- token
- directory listing
- file content

## Readonly Console Boundary

Readonly console may show future safe state labels such as:

- approval required
- approval rejected
- approval expired
- proposal blocked
- activation rejected
- activation failed

Readonly console must not expose approval controls, POST/action routes,
mutation controls, root activation controls, absolute paths, raw fingerprints,
or raw startup config.

This matrix does not authorize console changes.

## Non-Goals

This matrix does not authorize:

- runtime implementation
- CLI flag implementation
- approval file implementation
- root hot reload
- session rebinding
- background sync
- cloud approval
- remote activation
- device enrollment
- RBAC
- Prisma or schema
- Keychain code
- conflict resolver
- automatic approval
- automatic path discovery
- writes to `mcp-roots.conf`
