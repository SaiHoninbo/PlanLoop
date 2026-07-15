# Zeabur Cloud Authorization And Data Boundary Matrix

## Purpose

This document defines the role, permission, data-classification, and fail-closed
boundary matrix for the internal-beta Zeabur-hosted cloud layer.

It covers:

- role matrix
- permission domains
- actor types
- workspace scope
- allowed and denied operations
- metadata classification
- cloud/local storage boundary
- redaction requirements
- audit requirements
- API mutation prerequisites
- fail-closed rules

It does not authorize runtime implementation, middleware implementation, API
route implementation, admin UI, Zeabur deployment, or local content access.

## Authority Boundary

This matrix must preserve the established product boundary:

- `platform_admin` is not permission to read local file content
- `device_service` must not inherit human admin permissions
- cloud storage remains metadata-only
- local runtime control remains out of cloud authority
- live repository enforcement remains outside PlanLoop core and outside this
  internal-beta cloud matrix

## Actor Types

The matrix uses these actor types:

- `human_admin`
- `workspace_member`
- `operator`
- `reviewer`
- `device_service`
- `system_process`

Actor type is not identical to role. One actor type may assume one or more
allowed roles within scoped rules.

`workspace_member` by itself grants no privileged mutation authority. Privileged
mutation authority comes only from an explicit scoped role, required audit, and
fail-closed authorization checks.

## Candidate Roles

The first architecture pass uses these role candidates only:

- `platform_admin`
- `workspace_owner`
- `workspace_admin`
- `operator`
- `reviewer`
- `device_service`

These are architecture candidates, not implementation truth.

## Role Matrix

| Role | Actor type | Primary scope | Allowed high-level use | Explicit denial boundary |
| --- | --- | --- | --- | --- |
| `platform_admin` | `human_admin` | Internal platform operations | Manage internal platform metadata and governed operations | No local file content access, no raw token access, no Git mutation |
| `workspace_owner` | `workspace_member` | One workspace | Membership authority and workspace-scoped approvals | No cross-workspace authority by default, no local file content access |
| `workspace_admin` | `workspace_member` | Delegated workspace administration | Manage approved workspace metadata operations | No platform-wide authority, no local file content access |
| `operator` | `operator` | Operational metadata and approved proposals | Operate bounded metadata and proposal workflows | No hidden mutation, no raw local secret access |
| `reviewer` | `reviewer` | Read-only governance and evidence review | Review evidence, audit, and visibility artifacts | No privileged mutation, no device-service operations |
| `device_service` | `device_service` | Narrow device/workspace service scope | Limited machine-to-service actions | No inherited human admin permissions, no Git mutation, no local content access |

## Permission Domains

This matrix covers at least:

- `accounts`
- `invitations`
- `memberships`
- `role_assignments`
- `workspaces`
- `devices`
- `device_enrollments`
- `device_bindings`
- `repo_profiles`
- `folder_source_metadata`
- `connector_tokens`
- `audit_events`
- `heartbeat_visibility`
- `telemetry_visibility`
- `configuration_revisions`

Each permission should ultimately declare:

- `permission_id`
- `actor_types`
- `scope`
- `operation`
- `resource`
- `required_role`
- `audit_required`
- `before_after_summary_required`
- `deny_behavior`

## Permission Domain Matrix

| Permission domain | Primary actor types | Scope | Allowed operation class | Denied operation class |
| --- | --- | --- | --- | --- |
| `accounts` | `human_admin` | Platform/internal | Metadata view and governed account management | Raw credential handling, local file access |
| `invitations` | `human_admin`, `workspace_member` | Workspace or platform-approved scope | Create, revoke, inspect invitation metadata | Silent membership elevation |
| `memberships` | `human_admin`, `workspace_member` | Workspace | View and mutate membership metadata within scoped authority | Cross-workspace authority without scope |
| `role_assignments` | `human_admin`, `workspace_member` | Workspace or platform-approved scope | Governed role assignment | Unauthorized privilege escalation |
| `workspaces` | `human_admin`, `workspace_member`, `operator` | Workspace | Create, update, archive metadata within authority | Local content browsing |
| `devices` | `human_admin`, `workspace_member`, `operator` | Workspace/device scope | View and manage device metadata | Reading local runtime content |
| `device_enrollments` | `human_admin`, `workspace_member`, `device_service` | Device/workspace | Governed enrollment metadata operations | Enrollment without scoped binding |
| `device_bindings` | `human_admin`, `workspace_member`, `device_service` | Device/workspace | Bind or revoke metadata relationships | Implicit cross-workspace carryover |
| `repo_profiles` | `human_admin`, `workspace_member`, `operator` | Workspace/config | Manage metadata-only repo profile state | Storing absolute local paths or repo content |
| `folder_source_metadata` | `human_admin`, `workspace_member`, `operator`, `device_service` | Workspace/device | Metadata-only folder source operations | Raw local path disclosure |
| `connector_tokens` | `human_admin`, `workspace_member`, `device_service` | Device/workspace/read-only scope | Issue, revoke, inspect metadata about lifecycle state | Raw token storage or disclosure |
| `audit_events` | `human_admin`, `workspace_member`, `operator`, `reviewer` | Workspace/platform visibility | View redacted audit evidence | Unredacted secret or content exposure |
| `heartbeat_visibility` | `human_admin`, `workspace_member`, `operator`, `reviewer`, `device_service` | Device/workspace | Observe redacted heartbeat and status metadata | Runtime control |
| `telemetry_visibility` | `human_admin`, `workspace_member`, `operator`, `reviewer` | Workspace/platform visibility | View bounded telemetry metadata | Sensitive payload access |
| `configuration_revisions` | `human_admin`, `workspace_member`, `operator` | Workspace/config | View and manage revision metadata | Local secret or path disclosure |

The matrix above is a domain coverage summary, not an executable privilege map.
Privileged mutation authority must be read from the explicit role-to-permission
mapping below rather than inferred from actor type alone.

## Role-To-Permission Mapping Contract

Each privileged or visibility-sensitive permission must be expressible through
these fields:

- `permission_domain`
- `operation_class`
- `allowed_roles`
- `denied_roles`
- `scope`
- `audit_required`
- `before_after_summary_required`
- `deny_behavior`

Required rule:

- `workspace_member` without an explicit scoped role must be denied privileged
  mutation access

### Role-To-Permission Mapping

| Permission domain | Operation class | Allowed roles | Denied roles | Scope | Audit required | Before/after summary required | Deny behavior |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `accounts` | View bounded account metadata; governed internal account status changes | `platform_admin` | `workspace_owner`, `workspace_admin`, `operator`, `reviewer`, `device_service` | Platform/internal | yes | yes for privileged metadata mutation | Fail closed; redact existence where unauthorized |
| `invitations` | Create, revoke, resend, inspect invitation metadata | `workspace_owner`; `workspace_admin` only where delegated by workspace policy | `workspace_member` without scoped admin role; `operator`; `reviewer`; `device_service` | Single workspace | yes | yes | Fail closed; no silent invitation creation or elevation |
| `memberships` | Approve, disable, revoke, inspect membership metadata | `workspace_owner`; `workspace_admin` only where delegated by workspace policy | `workspace_member` without scoped admin role; `operator`; `reviewer`; `device_service` | Single workspace | yes | yes | Fail closed; no cross-workspace or self-elevating mutation |
| `role_assignments` | Grant, revoke, or adjust scoped roles | `workspace_owner`; `workspace_admin` only below the admin's own authority ceiling | `workspace_member` without scoped admin role; `operator`; `reviewer`; `device_service` | Single workspace | yes | yes | Fail closed; deny equal-or-higher authority grant |
| `workspaces` | Create internal workspace metadata, update governed fields, archive | `platform_admin`; `workspace_owner`; bounded `workspace_admin`; bounded `operator` for approved proposal paths only | `workspace_member` without elevated role; `reviewer`; `device_service` | Platform-approved or single workspace | yes | yes for mutation | Fail closed; deny content access and unsanctioned archive |
| `devices` | View, disable, or govern device metadata | `platform_admin`; `workspace_owner`; bounded `workspace_admin`; bounded `operator` for approved operational actions | `workspace_member` without elevated role; `reviewer`; `device_service` except self-scoped reads or lifecycle calls | Device/workspace | yes | yes for mutation | Fail closed; deny device takeover and out-of-scope visibility |
| `device_enrollments` | Issue enrollment intent, approve or revoke enrollment metadata | `platform_admin`; `workspace_owner`; bounded `workspace_admin`; narrow `device_service` self-bound enrollment completion only | `workspace_member` without elevated role; `operator` unless separately approved; `reviewer` | Device/workspace | yes | yes | Fail closed; deny unbound or cross-workspace enrollment |
| `device_bindings` | Bind or revoke device/workspace relationship metadata | `platform_admin`; `workspace_owner`; bounded `workspace_admin`; narrow `device_service` self-bound binding confirmation only | `workspace_member` without elevated role; `operator` unless separately approved; `reviewer` | Device/workspace | yes | yes | Fail closed; deny implicit carryover or rebinding without scope |
| `repo_profiles` | Create, revise, archive metadata-only repo profiles | `workspace_owner`; bounded `workspace_admin`; bounded `operator` for approved metadata proposals | `workspace_member` without elevated role; `reviewer`; `device_service` except narrow metadata reads | Workspace/config | yes | yes for mutation | Fail closed; deny raw path or content storage |
| `folder_source_metadata` | Update redacted folder source metadata and path-hash state | `workspace_owner`; bounded `workspace_admin`; bounded `operator`; narrow `device_service` for self-bound metadata reporting | `workspace_member` without elevated role; `reviewer` | Workspace/device | yes for mutation | yes where a privileged mutation changes state | Fail closed; deny absolute path disclosure |
| `connector_tokens` | Issue, revoke, and inspect token lifecycle metadata | `workspace_owner`; bounded `workspace_admin`; narrow `device_service` for self-bound activation, rotation acknowledgement, or revocation acknowledgement only | `workspace_member` without elevated role; `operator`; `reviewer` | User/device/workspace/readonly scope | yes | yes | Fail closed; never expose raw token |
| `audit_events` | View redacted audit metadata | `platform_admin`; `workspace_owner`; bounded `workspace_admin`; `reviewer`; bounded `operator` | `workspace_member` without elevated role; `device_service` except write-only service emission paths | Workspace/platform visibility | yes for event creation | no for read visibility | Fail closed; redact existence and payload details as needed |
| `heartbeat_visibility` | View redacted heartbeat and status summaries | `platform_admin`; `workspace_owner`; bounded `workspace_admin`; `operator`; `reviewer`; narrow `device_service` for self-bound state | `workspace_member` without elevated role | Device/workspace | yes for privileged status mutation; no for ordinary read visibility | no | Fail closed; no runtime control granted |
| `telemetry_visibility` | View bounded telemetry metadata | `platform_admin`; `workspace_owner`; bounded `workspace_admin`; `operator`; `reviewer` | `workspace_member` without elevated role; `device_service` unless later separately authorized | Workspace/platform visibility | yes for privileged export or retention changes | no for read visibility | Fail closed; redact sensitive payloads |
| `configuration_revisions` | Publish, supersede, inspect, or roll back metadata-only revision state | `workspace_owner`; bounded `workspace_admin`; bounded `operator` for approved proposal workflow | `workspace_member` without elevated role; `reviewer`; `device_service` except narrow self-bound reads | Workspace/config | yes | yes for mutation | Fail closed; deny local secret or path disclosure |

## Workspace Scope Rules

Required workspace-scope rules:

- human roles must be scoped to workspace membership or explicit platform role
- workspace roles do not imply platform-wide authority
- cross-workspace operations require explicit higher-scope role and audit
- device-service actions must remain bound to a device/workspace relationship
- stale, revoked, or mismatched scope must fail closed

## Allowed And Denied Operations

High-level allowed operations may include:

- metadata creation where authorized
- metadata update where authorized
- revocation and disablement where authorized
- redacted audit visibility
- heartbeat and telemetry visibility
- bounded configuration revision visibility

Explicitly denied operations include:

- reading local file content from cloud
- storing absolute local paths in cloud
- storing raw connector tokens
- remote Git mutation
- remote runtime start or stop
- unredacted connector payload exposure
- silent authority bypass

## Cloud And Local Data Classification

### Cloud-Allowed Metadata

Cloud may store:

- logical identifiers
- display names
- aliases
- path hashes
- redacted status metadata
- revision metadata
- membership metadata
- token lifecycle metadata
- audit event summaries
- heartbeat summaries

### Cloud-Prohibited Data

Cloud must not store:

- absolute local paths
- repository file content
- full filesystem listings
- raw connector tokens
- local credentials
- raw secret material
- unredacted local config containing secrets

### Device-Local Data

The following remain device-local:

- true absolute paths
- local runtime state
- local file contents
- local secrets
- local token copy after initial display

## Redaction Requirements

All visible cloud metadata must satisfy redaction rules when needed.

Required redaction principles:

- expose only the minimum metadata required for the actor and operation
- prefer path hashes or redacted identifiers over local path disclosure
- redact secrets, raw tokens, credential material, and sensitive payloads
- redact before/after details when they would expose local-sensitive context

## Audit Requirements

Every privileged mutation must ultimately require:

- authenticated actor
- authorization check
- workspace scope check
- audit event
- safe before/after summary where applicable
- fail-closed denial when requirements are not met

Token issuance, invitation mutation, membership mutation, role assignment,
device enrollment, device binding, and configuration revision mutation must not
proceed unless their role mapping explicitly requires audit and safe
before/after summaries.

Reviewer-visible audit records must remain redacted where necessary.

## API Mutation Prerequisites

Every privileged API mutation must conceptually require:

- valid authenticated actor or service identity
- required role
- workspace or platform scope validation
- resource ownership or binding validation
- mutation eligibility check
- audit event creation
- safe before/after summary creation where required
- fail-closed denial on any missing prerequisite

This document defines prerequisites only, not concrete middleware.

## Service Identity Limitations

`device_service` must satisfy all of the following:

- uses service identity rather than human session semantics
- remains bound to device/workspace scope
- only accesses narrow, necessary endpoints
- cannot inherit human admin permissions
- cannot execute Git mutation
- cannot control the local runtime remotely
- cannot access local file content

## Fail-Closed Rules

The cloud layer must conceptually fail closed on:

- missing authentication
- missing authorization
- missing workspace scope
- stale or revoked device state
- stale or revoked membership
- stale or revoked token state
- unresolved redaction requirement
- prohibited field exposure
- unsupported mutation request

Fail-closed behavior is part of the architecture boundary even before
implementation.

## Prohibited Fields

The following fields must be treated as prohibited in cloud-facing request or
response bodies unless a later explicit authority document says otherwise:

- `absolutePath`
- raw token value
- local secret material
- local credential material
- raw connector payload
- full filesystem listing
- local file contents

## Before/After Summary Requirement

For privileged mutation classes, the architecture must preserve a safe
before/after summary requirement when meaningful.

Rules:

- summary is required for privileged metadata mutations where it is safe to
  produce
- summary must not expose secrets or local-sensitive data
- if safe summary is impossible, the event must be redacted rather than exposed
  verbatim

## Internal-Beta-Only Boundary

This matrix remains internal-beta-only.

It does not establish:

- public customer tenancy
- enterprise production RBAC
- production SLAs or SLOs
- commercial guarantees

## Stop Conditions

Stop and return `BLOCKED` if work would require:

- runtime implementation
- middleware implementation
- API route creation
- admin UI implementation
- package or test changes
- roadmap changes
- Control Center architecture changes
- product-boundary changes
- local-content access authorization
- absolute-path storage authorization
- external customer tenancy
- creation of a third tracked file in the generation lane
- pre-counting token or quality samples

## Required Closeout

Successful generation of this file, together with the architecture document in
the same lane, must report:

- `result: PASS`
- `formal_state: PASS_ZEABUR_IDENTITY_RBAC_SCHEMA_API_ARCHITECTURE_GENERATED_UNCOMMITTED`
- `documents_generated` includes this file and the architecture document
- `document_reviewed: pending`
- `artifact_state: GENERATED_IN_WORKING_TREE`
- `repository_history_state: NOT_COMMITTED`
- `remote_repository_state: NOT_UPDATED`
- `docs_only_lane: yes`
- `runtime_files_changed: no`
- `tests_run: no`
- `token_savings_sample_precounted: no`
- `quality_sample_precounted: no`
- `quality_preservation_proven: no`
- `staged: no`
- `commit: no`
- `push: no`
- `scope_drift: no`
