# Multi-Mac Device-Local Mapping Conflict Matrix

## Purpose

This document defines the docs-only conflict-state matrix for future multi-Mac
logical repo profile sync, device-local mapping, revision comparison, and
conflict handling in PlanLoopMCP internal beta.

It does not authorize sync runtime, conflict resolver implementation, local
path upload, remote mapping mutation, schema work, staging, commit, or push.

## Required Conflict States

The minimum conflict-state set is:

- `IN_SYNC`
- `LOCAL_ONLY_PENDING`
- `REMOTE_ONLY_PENDING`
- `REVISION_BEHIND`
- `REVISION_AHEAD`
- `CONFLICT_DETECTED`
- `DIVERGED`
- `UNBOUND`
- `REVOKED`
- `STALE_DEVICE_MAPPING`
- `LOCAL_PATH_MISSING`
- `LOCAL_PATH_MOVED`
- `LOCAL_PATH_PERMISSION_DENIED`
- `PROFILE_RETIRED`
- `AMBIGUOUS_MATCH`
- `INSUFFICIENT_EVIDENCE`

Each state must define:

- local evidence
- cloud evidence
- mapping state
- revision relationship
- user-visible meaning
- allowed action
- prohibited automatic action
- resolution owner
- audit requirement
- redaction requirement
- recovery condition
- terminal or non-terminal status

## Conflict Matrix

| State | Local evidence | Cloud evidence | Mapping state | Revision relationship | User-visible meaning | Allowed action | Prohibited automatic action | Resolution owner | Audit requirement | Redaction requirement | Recovery condition | Terminal status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `IN_SYNC` | local mapping exists and validates | matching safe metadata and cursor | active | `SAME` | local mapping and metadata agree | continue readonly operation | require path equality across devices | none unless later change occurs | low or none | path must stay redacted | later drift or revocation absent | non-terminal |
| `LOCAL_ONLY_PENDING` | local mapping candidate exists without published metadata | no matching published metadata yet | pending local | `LOCAL_AHEAD` or `UNKNOWN` | this device has local intent not yet published | explicit local review or propose metadata publish | automatic cloud publish by default | local user or operator | yes | no absolute path disclosure | later publish or explicit discard | non-terminal |
| `REMOTE_ONLY_PENDING` | no confirmed local mapping | published metadata exists | unconfirmed local | `LOCAL_BEHIND` or `UNKNOWN` | metadata exists but this device has not confirmed a path | explicit local selection or mapping confirmation | automatic local mapping creation | local user | yes | no path reconstruction from cloud | explicit local mapping confirmation | non-terminal |
| `REVISION_BEHIND` | local mapping bound to older safe revision | newer revision exists in cloud metadata | active but outdated | `LOCAL_BEHIND` | local mapping may need metadata update review | compare revision, propose metadata update | automatic local path change | local user or policy | yes | redact safe summaries only | accepted update or explicit defer | non-terminal |
| `REVISION_AHEAD` | local metadata candidate is newer than cloud | cloud revision lags | active local candidate | `LOCAL_AHEAD` | local metadata may supersede cloud metadata | propose metadata publication | automatic remote overwrite by default | local user or operator | yes | redact local-only details | explicit publish or discard | non-terminal |
| `CONFLICT_DETECTED` | contradictory local and remote evidence exists | contradictory safe metadata exists | unresolved | `UNKNOWN` or mixed | disagreement exists and requires review | acknowledge, inspect, escalate | silent overwrite | operator or policy | yes | redact conflicting sensitive details | explicit disposition chosen | non-terminal |
| `DIVERGED` | local and remote revisions both advanced incompatibly | both sides have incompatible safe revision lineage | unresolved | `DIVERGED` | both sides changed and no default winner exists | policy review or explicit operator choice | last-write-wins by default | operator or explicit policy | yes | redact safe summaries only | explicit resolution path | non-terminal |
| `UNBOUND` | no valid local mapping is active | assignment may exist but no bound local mapping | unbound | `UNKNOWN` | filesystem access must fail closed until rebinding | explicit local reselection or binding confirmation | filesystem access enablement | local user | yes | no path disclosure | successful local binding | non-terminal |
| `REVOKED` | local mapping may remain on disk but credential use is blocked | cloud mapping status is revoked | revoked | `UNKNOWN` | connector access is revoked for this device/workspace | operator follow-up and explicit local handling | remote local deletion or automatic reuse | operator plus local user | yes | keep local path redacted | separate rebind or local cleanup decision | non-terminal |
| `STALE_DEVICE_MAPPING` | mapping references stale device state or stale evidence | cloud device mapping status is stale | stale | `UNKNOWN` | mapping must not be treated as active | refresh evidence or explicit rebind | treat stale mapping as active | operator or local user | yes | redact device-local details | refreshed valid mapping | non-terminal |
| `LOCAL_PATH_MISSING` | expected local path cannot be found | cloud metadata still references logical repo only | inactive or broken | `UNKNOWN` | device-local path is missing | explicit local reselection | cloud path reconstruction | local user | yes | no directory-structure leakage | explicit local remap | non-terminal |
| `LOCAL_PATH_MOVED` | prior local mapping no longer resolves but possible moved target exists | no authoritative cloud path truth | ambiguous local | `UNKNOWN` | path may have moved but identity is not proven | explicit local confirmation | automatic rebinding | local user | yes | redact candidate path evidence | confirmed remap or explicit abandon | non-terminal |
| `LOCAL_PATH_PERMISSION_DENIED` | path exists but local permission blocks access | cloud metadata cannot prove local usability | blocked local | `UNKNOWN` | path is present but unusable on this device | local permission review | treat as missing or synced | local user | yes | no sensitive path exposure | permission restored or remap | non-terminal |
| `PROFILE_RETIRED` | local mapping points to retired logical profile | retired profile metadata exists | inactive | `UNKNOWN` | profile is no longer active for new sync work | review retirement and local preservation choice | silent deletion of local mapping | operator or local user | yes | redact retired metadata safely | explicit new profile assignment or local cleanup | non-terminal |
| `AMBIGUOUS_MATCH` | more than one plausible local mapping candidate exists | cloud metadata insufficient to choose one | unresolved | `UNKNOWN` | system cannot safely identify one correct local path | explicit local choice | automatic binding | local user | yes | no candidate path disclosure beyond safe summary | explicit user selection | non-terminal |
| `INSUFFICIENT_EVIDENCE` | local evidence is incomplete or stale | cloud evidence is incomplete or stale | unresolved | `UNKNOWN` | not enough evidence to call sync healthy | collect bounded evidence or block action | treat as `IN_SYNC` | operator or local user depending on workflow | yes | redact all sensitive unknowns | sufficient evidence gathered | non-terminal |

## Canonical Rules

The conflict system must preserve these rules:

- `IN_SYNC.local_path_equality_required_across_devices: no`
- `LOCAL_ONLY_PENDING.automatic_cloud_publish: prohibited_by_default`
- `REMOTE_ONLY_PENDING.automatic_local_mapping_creation: prohibited`
- `REVISION_BEHIND.automatic_local_path_change: prohibited`
- `REVISION_BEHIND.allowed_action: propose_metadata_update`
- `REVISION_AHEAD.automatic_remote_overwrite: prohibited_by_default`
- `DIVERGED.last_write_wins: prohibited_by_default`
- `DIVERGED.resolution: explicit_policy_or_operator_choice`
- `UNBOUND.filesystem_access: fail_closed`
- `REVOKED.connector_access: fail_closed`
- `REVOKED.local_folder_deletion: prohibited`
- `STALE_DEVICE_MAPPING.treat_as_active: prohibited`
- `LOCAL_PATH_MISSING.cloud_path_reconstruction: prohibited`
- `LOCAL_PATH_MISSING.allowed_action: explicit_local_reselection`
- `LOCAL_PATH_MOVED.automatic_rebinding: prohibited`
- `LOCAL_PATH_PERMISSION_DENIED.treat_as_missing: prohibited`
- `LOCAL_PATH_PERMISSION_DENIED.treat_as_synced: prohibited`
- `AMBIGUOUS_MATCH.automatic_binding: prohibited`
- `INSUFFICIENT_EVIDENCE.treat_as_in_sync: prohibited`

## Revision And Conflict Lineage

Revision comparison must use:

- `SAME`
- `LOCAL_BEHIND`
- `LOCAL_AHEAD`
- `DIVERGED`
- `UNKNOWN`

Conflict disposition must use:

- `OPEN`
- `ACKNOWLEDGED`
- `LOCAL_CHOICE_REQUIRED`
- `POLICY_REVIEW_REQUIRED`
- `RESOLVED_LOCAL`
- `RESOLVED_REMOTE_METADATA`
- `SUPERSEDED`
- `CLOSED`

Required rules:

- conflict resolution must not rewrite historical revisions
- source revisions must remain preserved
- superseded conflicts must retain original evidence
- resolved does not equal filesystem mutation executed
- closed does not equal all device mappings aligned
- unknown must not be treated as same
- missing sync cursor must not be treated as sync complete

## Sync Authority Boundary

This matrix must not be used to infer:

- filesystem sync authority
- local path upload authority
- remote mapping mutation authority
- conflict resolver implementation authority
- runtime mutation authority

Metadata sync remains distinct from filesystem sync.

## Explicit Non-Goals

This lane does not implement:

- cloud sync runtime
- device enrollment implementation
- schema or Prisma changes
- local path upload
- credential or Keychain synchronization
- conflict resolver code
- runtime changes
- test changes
- package changes

## Required Closeout

Successful execution of the combined lane must report:

- `result: PASS`
- `formal_state: MULTI_MAC_REPO_PROFILE_SECURE_SYNC_CONTRACT_CLOSED_REMOTE_ALIGNED`
- `publication_result: PASS_REVIEWED_MULTI_MAC_REPO_PROFILE_SECURE_SYNC_CONTRACT_COMMITTED_AND_PUSHED`
- `published_files` includes this file and the main contract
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
