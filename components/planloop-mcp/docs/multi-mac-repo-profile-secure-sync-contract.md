# Multi-Mac Repo Profile Secure Sync Contract

## Purpose

This document defines the docs-only contract for future multi-Mac logical repo
profiles, secure metadata sync, per-device local mapping, and conflict
handling boundaries in PlanLoopMCP internal beta.

It defines:

- canonical entity responsibilities
- sync authority separation
- device-local path boundary
- device revocation and mapping preservation rules
- revision and conflict lineage
- multi-root runtime boundary
- explicit non-goals
- stop conditions

This is a specification only.
It does not authorize cloud sync runtime, device enrollment implementation,
schema work, local path upload, credential synchronization, conflict resolver
code, staging, commit, or push.

## Authority Boundary

This contract must extend existing accepted semantics rather than redefine
them.

It preserves:

- `RepoProfile != DeviceRepoMapping`
- `logical_repo_identity != local_absolute_path`
- `WorkspaceRepoAssignment != filesystem_authorization`
- `ConfigurationRevision != local_path_mapping`
- `cloud_metadata != local_source_content`

This contract must not be interpreted as:

- filesystem sync
- local path replication across Macs
- remote local-mapping mutation authority
- multi-device filesystem mutation authority
- credential or Keychain synchronization authority

## Existing Canonical Entity Set

This lane extends the already accepted entity vocabulary:

- `RepoProfile`
- `RepoProfileRevision`
- `DeviceRepoMapping`
- `FolderSource`
- `WorkspaceRepoAssignment`
- `ConfigurationRevision`
- `ConfigSyncCursor`
- `ConfigConflict`

Supporting state vocabularies may include:

- `DeviceBindingState`
- `MappingSyncState`
- `ConflictDisposition`

## Canonical Entity Responsibilities

### RepoProfile

`RepoProfile` defines logical repository identity and cross-device safe
metadata.

It may include:

- logical repo identifier
- alias
- display name
- safe metadata for planning and workspace assignment

It must not include:

- true absolute local path
- local repository content
- raw credential
- raw token

### RepoProfileRevision

`RepoProfileRevision` defines metadata revision lineage for the logical repo
profile.

It must preserve:

- immutable revision identity
- predecessor reference
- created timestamp
- safe change summary
- compatibility state
- publication status

It must not directly overwrite device-local mapping.

### DeviceRepoMapping

`DeviceRepoMapping` defines how one device maps a logical repo to a device-local
path relationship.

It must:

- bind to device identity
- bind to workspace scope
- keep true local path device-local
- expose only mapping status, path hash, or safe summary to the cloud layer

### FolderSource

`FolderSource` defines user-selected local source identity.

It must not allow cloud metadata to reconstruct a true absolute path.

### WorkspaceRepoAssignment

`WorkspaceRepoAssignment` defines workspace-to-logical-repo metadata
assignment.

It must not:

- auto-create a device-local folder mapping
- grant filesystem authority
- remotely mutate the local allowlist

### ConfigurationRevision

`ConfigurationRevision` defines revisioned configuration metadata lineage.

It is not equivalent to local path mapping.

### ConfigSyncCursor

`ConfigSyncCursor` defines metadata synchronization position only.

It must not become:

- a filesystem cursor
- a local-content upload marker
- a credential synchronization marker

### ConfigConflict

`ConfigConflict` defines metadata or mapping disagreement state.

It must not execute automatic resolution by itself.

## Sync Authority Separation

The future sync contract must separate:

- `PULL_METADATA`
- `COMPARE_REVISION`
- `PROPOSE_MAPPING`
- `CONFIRM_LOCAL_MAPPING`
- `APPLY_LOCAL_MAPPING`
- `PUBLISH_METADATA`
- `DETECT_CONFLICT`
- `RESOLVE_CONFLICT`

### Authority Matrix

| Operation | Authority boundary |
| --- | --- |
| `PULL_METADATA` | May retrieve safe cloud metadata only |
| `COMPARE_REVISION` | May compare revision state but must not mutate local mapping |
| `PROPOSE_MAPPING` | May propose a mapping candidate but must not select a local path |
| `CONFIRM_LOCAL_MAPPING` | Requires explicit local-user action or separately authorized flow |
| `APPLY_LOCAL_MAPPING` | Device-local authority only |
| `PUBLISH_METADATA` | May publish safe metadata only |
| `DETECT_CONFLICT` | Evidence and visibility only |
| `RESOLVE_CONFLICT` | Requires explicit policy or operator decision |

Required rules:

- `metadata_sync != filesystem_sync`
- `conflict_detection != conflict_resolution`
- `cloud_assignment != local_path_mutation`
- `revision_update != runtime_config_application`

## Device-Local Path Boundary

Cloud may store:

- logical repo ID
- profile ID and revision
- alias
- display name
- device ID
- workspace ID
- path hash
- mapping status
- compatibility status
- redacted config summary
- conflict status
- sync cursor

Cloud must not store:

- true absolute local path
- relative path data sufficient to reconstruct sensitive directory layout
- local file content
- repository content
- full filesystem listing
- raw connector token
- raw credential
- Keychain material
- private source excerpts

Required rules:

- the same logical repo may use different absolute paths on different Macs
- path hash is not authorization proof
- path hash must not reconstruct the local path
- alias is not identity proof
- display name is not mapping proof
- cloud must not require identical directory structure across Macs

## Device Revocation And Mapping Preservation

The future contract must preserve:

```yaml
device_revoked:
  connector_access: fail_closed
  cloud_mapping_status: REVOKED
  local_folder_content_deleted: no
  local_mapping_auto_deleted: no
  credential_use: prohibited
  operator_follow_up: required
```

Required rules:

- device revocation does not equal local folder deletion
- workspace unbinding does not equal local mapping deletion
- local uninstall does not equal cloud revocation
- cloud revocation must not remotely delete local path mapping
- local mapping may become inactive or orphaned, but must not be assumed safely
  deleted
- credential revocation and local path preservation are different concerns

## Revision Comparison And Conflict Lineage

Revision comparison states must include:

- `SAME`
- `LOCAL_BEHIND`
- `LOCAL_AHEAD`
- `DIVERGED`
- `UNKNOWN`

Conflict disposition states must include:

- `OPEN`
- `ACKNOWLEDGED`
- `LOCAL_CHOICE_REQUIRED`
- `POLICY_REVIEW_REQUIRED`
- `RESOLVED_LOCAL`
- `RESOLVED_REMOTE_METADATA`
- `SUPERSEDED`
- `CLOSED`

Required rules:

- conflict resolution must not rewrite historical revision records
- resolution must preserve source revisions
- supersede must not delete original conflict evidence
- resolved does not equal filesystem mutation executed
- closed does not equal all device mappings converged
- `UNKNOWN` must not be treated as `SAME`
- missing sync cursor must not be treated as sync complete

## Multi-Root Runtime Boundary

Existing multi-root runtime remains responsible for:

- alias-scoped readonly access
- local path validation
- local allowlist enforcement
- local canonical-path enforcement

This contract must not let cloud sync gain:

- root creation authority
- alias mutation authority
- filesystem read authority
- filesystem write authority
- local process control
- remote runtime configuration mutation

`RepoProfile` may support planning and metadata visibility, but it must not
replace runtime security enforcement.

## Explicit Non-Goals

This lane does not include:

- Prisma or database schema
- cloud sync runtime
- device enrollment implementation
- local path upload
- credential or Keychain synchronization
- remote mapping mutation
- filesystem mutation
- conflict resolver code
- runtime changes
- test changes
- package changes

## Stop Conditions

Stop and return `BLOCKED` if work would require:

- schema or Prisma changes
- cloud sync runtime
- device enrollment implementation
- local path upload
- credential or Keychain synchronization
- remote mapping mutation
- filesystem mutation
- conflict resolver code
- runtime, test, or package changes
- modifying existing authority docs
- adding a third tracked file
- force push
- pre-counting token or quality samples

## Required Closeout

Successful execution of the combined lane must report:

- `result: PASS`
- `formal_state: MULTI_MAC_REPO_PROFILE_SECURE_SYNC_CONTRACT_CLOSED_REMOTE_ALIGNED`
- `publication_result: PASS_REVIEWED_MULTI_MAC_REPO_PROFILE_SECURE_SYNC_CONTRACT_COMMITTED_AND_PUSHED`
- `published_files` includes this file and the conflict matrix
- `docs_only_lane: yes`
- `artifact_integrity_match: yes`
- `remote_alignment: yes`
- `runtime_files_changed: no`
- `schema_files_changed: no`
- `tests_run: no`
- `scope_drift: no`
- `token_sample_precounted: no`
- `quality_sample_precounted: no`
- `quality_preservation_proven: no`
