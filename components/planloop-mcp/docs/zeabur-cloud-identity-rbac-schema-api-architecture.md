# Zeabur Cloud Identity RBAC Schema API Architecture

## Purpose

This document defines the docs-only architecture contract for the internal-beta
Zeabur-hosted cloud layer that supports identity metadata, RBAC boundaries,
schema-domain decomposition, and API resource boundaries for MCP Control
Center.

It covers:

- system context and authority layering
- internal-beta-only scope
- identity and workspace model
- membership and invitation lifecycle
- device enrollment, revocation, and workspace binding
- connector-token lifecycle
- schema-domain decomposition
- API resource families
- route-to-resource mapping
- configuration revision concepts
- audit, heartbeat, and metadata boundaries
- implementation sequencing
- explicit non-goals and stop conditions

It does not authorize:

- runtime implementation
- Prisma schema implementation
- database migrations
- API route implementation
- Next.js admin UI implementation
- Zeabur deployment
- authentication-provider implementation
- local runtime control

## System Context And Authority Layering

This architecture exists inside a three-layer responsibility model.

### PlanLoop Core

`planloop_core` is responsible for:

- structured governance artifacts
- declared metadata
- review and handoff contracts
- authorization-boundary evidence

`planloop_core` is prohibited from acting as:

- live repository enforcement
- Git mutation authority
- runtime execution authority
- enterprise governance control plane

Required fixed boundary:

- `live_repo_enforcement: prohibited`
- `git_mutation: prohibited`
- `runtime_execution: prohibited`

### MCP Control Center Cloud

`control_center_cloud` is the Zeabur-hosted metadata plane for internal beta.

It is responsible for:

- identity metadata
- workspace membership metadata
- device enrollment metadata
- connector-token lifecycle metadata
- readonly configuration metadata
- audit visibility
- heartbeat visibility

It must preserve:

- `metadata_only: yes`
- `local_file_content_storage: prohibited`
- `absolute_local_path_storage: prohibited`
- `remote_runtime_control: prohibited`

It is responsible for its own cloud metadata authorization, API-boundary
validation, and fail-closed handling for cloud-visible mutations and reads.

### Downstream Governance System

`downstream_governance_system` is the future owner of:

- live enforcement
- privileged mutation enforcement for live repo, Git, CI, rollback, and
  enterprise control-plane actions outside the cloud metadata API surface
- rollback
- CI governance
- enterprise control-plane authority

Required fixed boundary:

- `live_enforcement_owner: yes`

## Internal-Beta-Only Boundary

This architecture is for internal beta only.

It does not authorize or imply:

- public SaaS launch
- external customer tenancy
- enterprise fine-grained RBAC
- OAuth 2.1 implementation
- customer billing or subscriptions

Any future public or commercial design requires a separate gate.

## Accepted Foundation

This architecture consumes the already accepted Control Center foundation:

- hosting target: `Zeabur`
- web platform: `Next.js`
- database: `Postgres`
- ORM target: `Prisma`
- storage boundary: `METADATA_ONLY`

This document must not reinterpret that foundation as deployment truth.

## Identity Boundary

The core identity domain contains:

- `User`
- `Organization`
- `Workspace`
- `Membership`
- `Invitation`

Required rules:

- a `User` is not a `Device`
- a `User` is not a `Workspace`
- one `User` may belong to multiple `Workspace` instances through scoped
  membership
- role assignment must be attached to scoped membership or equivalent scoped
  authority, not a single global user field
- `Invitation` must support expiry, acceptance, revocation, or invalidation
  semantics
- external customer tenancy must not be assumed inside internal beta

## Workspace And Organization Model

The workspace layer must separate:

- organization ownership
- workspace ownership
- membership scope
- delegated administration

Minimum architecture concepts:

- organization may contain one or more workspaces
- workspace membership is the primary human authorization scope
- internal beta may operate as a single internal organization container even if
  organization mutation remains deferred
- workspace owner and workspace admin are scoped roles, not global platform
  roles
- workspace archive or disable semantics must be representable without deleting
  audit-relevant history

## Account And Organization API Boundary

Identity entities and API resources must align explicitly.

Required alignment:

- `account_resource_maps_to: User`
- `workspace_membership_is_primary_authorization_scope: yes`
- `organization_scope_status: explicitly_deferred_for_mutation_in_internal_beta`

Internal-beta interpretation:

- `User` is the human identity record represented by account metadata
- `/accounts/*` is the active internal-beta API family for `User` metadata
- `/admin/users` is an admin-surface route for `User` and account metadata
- `Organization` remains an architecture entity for ownership and grouping
  semantics
- `Organization` mutation is not authorized in internal beta
- internal beta may assume one internal organization container while
  workspace-level authorization remains the active human scope

This lane does not authorize:

- external customer tenancy
- organization self-service provisioning
- organization mutation APIs
- global user authority outside scoped membership or approved platform role

## Membership And Invitation Lifecycle

The membership and invitation layer must support:

- member creation by accepted invitation or equivalent governed path
- role-scoped membership assignment
- invitation expiry
- invitation acceptance
- invitation revocation or invalidation
- membership disablement or revocation

Required lifecycle distinctions:

- invitation is not membership
- accepted invitation is not perpetual authority
- revoked membership must fail closed for future privileged mutations

## Device Identity, Enrollment, And Binding

The device domain contains:

- `Device`
- `DeviceEnrollment`
- `DeviceWorkspaceBinding`
- `DeviceVersion`

Required rules:

- one account is not one Mac
- device enrollment must be revocable
- device/workspace binding must be explicit
- stale, revoked, or mismatched devices must fail closed
- device version metadata must not include raw local environment secrets
- device records must not store absolute local paths

The device layer is metadata-only. It does not grant remote runtime control.

## Connector-Token Lifecycle

Connector tokens must remain:

- opaque
- cryptographically random
- short-lived
- revocable
- raw value shown or copied once only
- hash stored server-side only
- bound to user, device, and workspace
- bound to readonly scope

Token payload must not encode:

- local path
- alias
- path hash
- workspace details

Required lifecycle states:

- `ISSUED`
- `ACTIVE`
- `EXPIRED`
- `REVOKED`

This is lifecycle vocabulary only, not runtime implementation authorization.

## Workspace And Repo Metadata Boundary

Configuration and repo metadata may include:

- `FolderSource`
- `RepoProfile`
- `RepoProfileRevision`
- `DeviceRepoMapping`
- `WorkspaceRepoAssignment`
- `ConfigurationRevision`

Cloud may store only:

- logical identifier
- display name
- alias
- redacted metadata
- path hash
- revision
- device mapping state

Cloud must not store:

- absolute path
- repository file content
- full filesystem listing
- raw connector token
- local credential
- raw local config containing secret material

True path remains device-local.

## RBAC Model

This lane uses the initial candidate roles already present in roadmap scope:

- `platform_admin`
- `workspace_owner`
- `workspace_admin`
- `operator`
- `reviewer`
- `device_service`

These are design candidates only, not implementation truth.

### Role Scope Rules

| Role | Primary scope |
| --- | --- |
| `platform_admin` | Internal platform operations |
| `workspace_owner` | One workspace and its membership authority |
| `workspace_admin` | Delegated workspace administration |
| `operator` | Operational metadata and approved proposals |
| `reviewer` | Read-only governance and evidence review |
| `device_service` | Narrow machine-to-service operations |

Required boundaries:

- `platform_admin` must not be interpreted as permission to read local file
  content
- `device_service` must use service identity
- `device_service` must be bound to device/workspace scope
- `device_service` must not inherit human admin permissions
- `device_service` must not execute Git or repository mutation

This lane does not expand into enterprise fine-grained RBAC.

## Permission Domains

The first architecture pass must cover these permission domains:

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

Each permission must conceptually declare:

- `permission_id`
- `actor_types`
- `scope`
- `operation`
- `resource`
- `required_role`
- `audit_required`
- `before_after_summary_required`
- `deny_behavior`

All privileged mutations must ultimately require:

- authenticated actor
- authorization check
- workspace scope check
- audit event
- safe before/after summary
- fail-closed denial

This document defines rules only. It does not implement middleware.

## Schema Domain Decomposition

This lane does not define `schema.prisma`.

Instead it defines domain-level schema architecture.

### Identity Domain

- `User`
- `Organization`
- `Workspace`
- `Membership`
- `Invitation`

### Device Domain

- `Device`
- `DeviceEnrollment`
- `DeviceWorkspaceBinding`
- `DeviceVersion`

### Configuration Domain

- `FolderSource`
- `RepoProfile`
- `RepoProfileRevision`
- `DeviceRepoMapping`
- `WorkspaceRepoAssignment`
- `ConfigurationRevision`

### Security Domain

- `ConnectorToken`
- `AuthorizationEvent`

### Operations Domain

- `RuntimeHeartbeat`
- `AuditEvent`

Each entity should eventually define:

- stable identifier
- tenancy or workspace scope
- ownership
- lifecycle status
- timestamp model
- soft-deletion or revocation semantics
- sensitive-field classification
- audit requirements
- uniqueness constraints
- relationships

This lane does not predefine:

- actual database indexes
- migration names
- physical table names
- production retention periods
- final encryption implementation

## API Architecture

This lane defines API contract boundary only. It does not build routes.

Candidate API groups:

- `/auth/*`
- `/accounts/*`
- `/users/*`
- `/organizations/*`
- `/workspaces/*`
- `/memberships/*`
- `/invitations/*`
- `/devices/*`
- `/device-enrollments/*`
- `/repo-profiles/*`
- `/connector-tokens/*`
- `/audit-events/*`
- `/heartbeats/*`
- `/configuration-revisions/*`

Each API family must eventually define:

- actor type
- required permission
- workspace scope
- request metadata classification
- response metadata classification
- audit requirement
- idempotency requirement
- denial behavior
- prohibited fields

All API responses must not expose:

- absolute local path
- raw token
- local secret
- local file content
- full filesystem listing
- unredacted connector payload

Internal-beta API disposition:

- `/accounts/*`
  - active internal-beta family for `User` and bounded account metadata
- `/users/*`
  - reserved alias or future platform-admin-facing family
  - not separately authorized for implementation in this lane
- `/organizations/*`
  - architecture placeholder only
  - organization mutation remains deferred and not authorized in internal beta
- workspace membership remains the primary authorization scope even when
  organization metadata exists

## Route-To-Resource Mapping

Future admin-surface route targets may remain design targets only:

- `/login`
- `/admin/workspaces`
- `/admin/workspaces/:id`
- `/admin/users`
- `/admin/devices`
- `/admin/devices/:id`
- `/admin/repo-profiles`
- `/admin/tokens`
- `/admin/audit`
- `/admin/telemetry`
- `/admin/detections`
- `/admin/settings`

Architecture-level mapping expectation:

- `/admin/users` maps to `User` and account metadata resources
- workspace routes map to workspace and membership resources
- organization routes, if later authorized, map to organization ownership and
  workspace-grouping metadata only
- device routes map to device, enrollment, version, and binding resources
- repo-profile routes map to metadata-only configuration resources
- token routes map to connector-token lifecycle resources
- audit and telemetry routes map to visibility resources, not local-content
  access

This lane does not authorize Next.js pages, React components, server actions,
Prisma client usage, or deployment configuration.

## Configuration Revision Concepts

The architecture must support configuration revision visibility for:

- repo-profile revisions
- workspace configuration
- device overrides
- revision publication state
- rollback metadata
- conflict visibility
- change audit

Required principle:

- metadata revisions may be cloud-visible while local secret material and true
  device-local paths remain outside cloud storage

## Audit, Heartbeat, And Metadata Boundaries

Cloud visibility may include:

- audit event metadata
- runtime heartbeat summary
- tunnel status summary
- configuration revision metadata
- redacted device and workspace state

Cloud visibility must not include:

- local file contents
- absolute local paths
- raw connector tokens
- raw secrets
- unredacted local config

Audit and heartbeat visibility are architecture responsibilities, not evidence
that operational detection has been implemented.

## Internal-Beta Deployment Topology

The intended topology remains:

- Zeabur-hosted `Next.js` admin or API surface
- Zeabur-hosted `Postgres`
- `Prisma` as ORM target
- metadata-only cloud boundary
- local runtime and local file access remaining device-local

This is topology vocabulary only.

It does not prove:

- service creation
- deployment success
- environment variable setup
- auth-provider integration
- admin UI availability

## Implementation Sequencing

Recommended sequencing after this architecture lane:

1. finalize architecture and authorization/data boundary matrix
2. review identity, RBAC, and schema-domain boundaries
3. define route/resource and mutation prerequisites
4. authorize a later Prisma schema and API contract lane
5. authorize a later admin UI or Zeabur deployment lane

This lane must not collapse those later steps into one batch.

## Explicit Non-Goals

This lane does not include:

- public SaaS
- billing
- subscriptions
- external customer tenancy
- enterprise fine-grained RBAC
- OAuth 2.1 implementation
- Prisma schema implementation
- database migration
- API route implementation
- Zeabur service creation
- environment variable configuration
- admin UI implementation
- local runtime control
- remote filesystem access
- remote Git operation
- remote runtime start/stop
- fixture execution
- benchmark execution
- classifier remediation

## Stop Conditions

Stop and return `BLOCKED` if work would require:

- runtime changes
- Prisma schema creation
- API implementation
- admin UI implementation
- package-file changes
- test changes
- roadmap changes
- product-boundary changes
- Control Center architecture changes
- claiming production RBAC
- redefining PlanLoopMCP core as live enforcement control plane
- storing local content or absolute paths
- establishing external customer tenancy
- creating a third tracked file
- pre-counting token or quality samples

## Required Closeout

Successful generation of this file, together with the boundary-matrix file in
the same lane, must report:

- `result: PASS`
- `formal_state: PASS_ZEABUR_IDENTITY_RBAC_SCHEMA_API_ARCHITECTURE_GENERATED_UNCOMMITTED`
- `documents_generated` includes this file and the boundary-matrix file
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
