# Local Approval And Startup Root Activation Control Contract

## Purpose

This document defines the docs-only control contract for converting future
device-local repo mapping metadata into startup-time root activation proposals.

It does not authorize runtime implementation, CLI flags, approval files,
readonly console mutation, new HTTP routes, MCP tools, root hot reload, session
rebinding, remote activation, cloud approval, schema work, or writes to
`mcp-roots.conf`.

## Fixed Baseline

The local approval and activation contract uses this baseline:

```yaml
approval_owner: EXPLICIT_STARTUP_CONFIGURATION_OWNER
activation_mode: STARTUP_ONLY
runtime_hot_reload: PROHIBITED
session_rebinding: PROHIBITED
failure_isolation: REJECT_PROPOSAL_PRESERVE_EXISTING_ROOTS
approved_mapping_merge: APPEND_ONLY
alias_conflict_behavior: REJECT_PROPOSAL
readonly_console_authority: VISIBILITY_ONLY
```

Required invariants:

- `mapping metadata != allowlist grant`
- `binding proposal != binding execution`
- `local mapping presence != filesystem authorization`
- `runtime root activation requires explicit local control`
- `ACTIVE mapping status != active runtime root`
- `path exists != approved binding`
- `APPROVED != ACTIVE_ROOT`
- `RootConfig candidate != materialized policy root`

## Approval Owner

The canonical approval owner is `EXPLICIT_STARTUP_CONFIGURATION_OWNER`.

Approval must be represented by an explicit device-local startup declaration
that exists before runtime startup. This contract may define the concept of
that declaration, but it does not implement a concrete flag, file, route, or
storage format.

The approval source has this minimum shape:

```yaml
approval_source:
  scope: DEVICE_LOCAL
  timing: BEFORE_RUNTIME_START
  persistence: EXPLICITLY_DECLARED
  remote_authority: no
  cloud_authority: no
```

These are not approval owners:

- mapping `ACTIVE` status
- readonly console
- cloud admin
- Zeabur metadata
- MCP tool
- remote API
- background sync

Readonly console remains visibility-only and must not become an approval or
mutation surface in this contract.

## Approval State Model

Approval state must use this vocabulary:

- `NOT_REQUESTED`
- `PENDING_LOCAL_APPROVAL`
- `APPROVED`
- `REJECTED`
- `EXPIRED`
- `STALE`

Every approval must bind at least:

- `deviceId`
- `workspaceId`
- `logicalRepoId`
- `alias`
- `mappingFingerprint`
- `mappingUpdatedAt`
- `approvedAt`
- `approvalSource`
- `approvalStatus`

`mappingFingerprint` is device-local safe comparison material. It must not be
uploaded to cloud, displayed as an absolute path, treated as path authorization
proof, or used to reconstruct a path.

Approval must not rely only on:

- alias
- logical repo ID
- mapping status
- path existence

## Proposal Model

Device repo mapping metadata may produce only a `ROOT_BINDING_PROPOSAL`.

Proposal state must use this vocabulary:

- `NOT_ELIGIBLE`
- `ELIGIBLE`
- `PROPOSED`
- `BLOCKED`
- `SUPERSEDED`

Proposal creation, approval, and activation are separate events. A proposal may
exist without approval, and an approved proposal may still fail activation.

A proposal must not:

- modify `AppConfig.roots`
- modify the mapping file
- write `mcp-roots.conf`
- restart runtime
- grant filesystem access
- bypass `createPolicyContext`
- bypass realpath or symlink validation

## Startup Activation Flow

The canonical startup activation flow is:

```text
DeviceRepoMapping
-> eligibility evaluation
-> ROOT_BINDING_PROPOSAL
-> explicit local approval
-> approval freshness validation
-> RootConfig candidate
-> existing alias/path validation
-> merge into startup roots
-> createPolicyContext
-> active root
```

Every step must fail closed. No step may skip to a later step because a mapping
is present, active, or path-resolvable.

Activation is startup-only:

- mapping proposals are evaluated before runtime listen.
- approved candidates are converted into the same canonical root input shape as
  existing startup roots.
- `src/config.ts` normalized `RootConfig` remains the candidate shape.
- `src/policy.ts#createPolicyContext` remains the materialization and
  filesystem authorization path.
- runtime hot reload and session rebinding are prohibited.

## Root Merge Precedence

The merge order is:

```text
MCP_ROOTS
+ --root-map
+ approved mapping proposals
-> configuredRoots

--root
-> fallback only when configuredRoots is empty
```

Approved mapping roots are append-only. They must never overwrite explicit
roots from `MCP_ROOTS` or `--root-map`.

An approved mapping proposal may append a root candidate only when all
conditions hold:

```yaml
approved_mapping_append_conditions:
  approval_status: APPROVED
  approval_freshness: VALID
  mapping_effective_status: ACTIVE
  alias_conflict: none
  canonical_validation: pass
```

Conflict behavior:

```yaml
alias_conflict_with_existing_root:
  action: REJECT_PROPOSAL
  existing_root_preserved: yes
duplicate_logical_repo:
  action: REJECT_PROPOSAL
same_path_different_alias:
  default: REJECT_PROPOSAL
  future_policy_gate_required: yes
approved_mapping_precedence_over_explicit_root:
  allowed: no
approved_mapping_overwrites_existing_alias:
  allowed: no
```

## Staleness And Expiry

Approval must become `STALE` or `EXPIRED` when any of these conditions apply:

- mapping fingerprint changes
- alias changes
- absolute path changes
- `updatedAt` changes and is treated as a material revision
- device identity changes
- workspace identity changes
- logical repo identity changes
- mapping effective status becomes `PATH_MISSING`
- mapping effective status becomes `PERMISSION_DENIED`
- mapping effective status becomes `INVALID`
- device binding becomes invalid
- configured approval expiry is reached

Stale or expired approval cannot activate. Reapproval must be explicit.
Approval must not auto-refresh from mapping status, path existence, cloud
metadata, or console visibility.

## Activation State Model

Activation state must use this vocabulary:

- `NOT_ACTIVATED`
- `ACTIVATION_PENDING`
- `ACTIVE_ROOT`
- `ACTIVATION_REJECTED`
- `ACTIVATION_FAILED`
- `DEACTIVATED`
- `STALE`

Required separations:

- `mapping ACTIVE != proposal ELIGIBLE`
- `proposal ELIGIBLE != approval APPROVED`
- `approval APPROVED != activation ACTIVE_ROOT`
- activation failure does not delete mapping metadata
- activation failure does not imply existing-root failure
- `ACTIVE_ROOT` still means the root passed normal startup validation and
  policy materialization.

## Failure Isolation

Failure isolation is `REJECT_PROPOSAL_PRESERVE_EXISTING_ROOTS`.

If one approved mapping proposal fails eligibility, freshness, alias, path, or
canonical validation, that proposal is rejected and existing explicit roots are
preserved.

This contract does not require whole-startup failure for a rejected mapping
proposal. A future implementation may still fail startup when existing explicit
root inputs are invalid under the current runtime contract.

## Readonly Console Boundary

Readonly console remains a local visibility surface only:

```yaml
readonly_console:
  approval_controls: prohibited
  mutation_routes: prohibited
  root_activation_controls: prohibited
  visibility_only: yes
```

Future safe visibility may include:

- proposal exists
- approval required
- approval status
- activation status
- safe failure category

Readonly console must not display:

- absolute path
- approval fingerprint raw value
- raw startup config
- credential
- mutation action

This lane does not authorize console changes.

## Safe Evidence And Redaction

Safe evidence may retain:

- logical repo ID
- device and workspace IDs
- alias
- proposal status
- approval status
- activation status
- safe failure category
- timestamps
- redacted revision or fingerprint reference

Safe evidence must not retain:

- absolute path
- local file content
- raw mapping JSON
- credentials
- token
- full startup arguments
- environment values
- filesystem listings

Approval evidence is not activation evidence. Activation evidence is not proof
of cloud identity, remote authority, or filesystem access outside the
materialized policy root.

## Backward Compatibility

Backward compatibility rules:

```yaml
mapping_file_unset:
  existing_root_behavior: unchanged
no_approved_proposals:
  existing_root_behavior: unchanged
proposal_rejected:
  existing_root_behavior: unchanged
proposal_activation_failed:
  existing_root_behavior: unchanged
existing_MCP_ROOTS:
  preserved: yes
existing_root_map:
  preserved: yes
root_fallback:
  behavior: unchanged
```

Approved mapping proposals must not silently change existing root precedence,
overwrite aliases, or modify `MCP_ROOTS`, `--root-map`, `--root`, or
`mcp-roots.conf`.

## Explicit Non-Goals

This contract does not authorize:

- runtime implementation
- CLI flag implementation
- approval file implementation
- readonly console mutation
- POST/action route
- root hot reload
- session rebinding
- runtime restart controller
- `mcp-roots.conf` write
- cloud approval
- remote activation
- device enrollment
- RBAC
- Prisma or schema
- Keychain code
- conflict resolver
- background sync
- automatic approval
- automatic path discovery

## Implementation Gate Preconditions

A future implementation gate may proceed only after it preserves this contract
and can define a bounded file list.

It must keep:

- `approval_owner: EXPLICIT_STARTUP_CONFIGURATION_OWNER`
- `activation_mode: STARTUP_ONLY`
- `failure_isolation: REJECT_PROPOSAL_PRESERVE_EXISTING_ROOTS`
- `approved_mapping_merge: APPEND_ONLY`
- `readonly_console_authority: VISIBILITY_ONLY`

If implementation would require console mutation, root hot reload, session
rebinding, cloud approval, remote activation, schema work, or writes to
`mcp-roots.conf`, it must stop and return a blocker instead of weakening this
contract.
