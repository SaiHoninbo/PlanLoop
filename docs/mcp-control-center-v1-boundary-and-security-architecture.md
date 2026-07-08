# MCP Control Center v1 Boundary and Security Architecture

## Gate Metadata

- `result: PASS`
- `gate_execution_state: READY_FOR_DOCS_ONLY_SINGLE_FILE_SPEC_CREATION`
- `recommended_next_action: EXECUTE_MCP_CONTROL_CENTER_V1_BOUNDARY_SECURITY_SPEC_CREATION_GATE`
- `implementation_now: NO`
- `runtime_change_now: NO`
- `schema_change_now: NO`

## Spec Decision State

- `spec_decision_state: V1_BOUNDARY_AND_SECURITY_ARCHITECTURE_ACCEPTED`
- `scope: INTERNAL_BETA_ONLY`

## Repo Write Boundary

- `current_decision_repo_write_now: NO`
- `next_gate_repo_write_scope: DOCS_ONLY_SINGLE_FILE`
- `allowed_files: docs/mcp-control-center-v1-boundary-and-security-architecture.md`

## Purpose

This document defines the product boundary, security boundary, and accepted v1
architecture for MCP Control Center.

It is a docs-only boundary and security specification for an internal beta.
It does not authorize implementation, runtime changes, schema changes, SwiftUI
app changes, Cloudflare config changes, or MCP tool changes.

## Product Boundary

MCP Control Center v1 is an internal beta, not a public SaaS launch.

Its purpose is:

> to let non-technical internal users provide selected local macOS folders to
> ChatGPT as a readonly MCP scope without requiring terminal usage.

MCP Control Center v1 is not:

- a public SaaS launch
- a remote filesystem product
- a cloud file sync product
- a write-capable MCP control plane
- a generalized tunnel provider abstraction layer

## Accepted Architecture

The accepted v1 architecture is:

- `SwiftUI macOS menu bar app + main window`
- `local Node.js/TypeScript readonly filesystem MCP runtime`
- `Cloudflare Tunnel as HTTPS reachability layer only`
- `Zeabur-hosted Next.js + Postgres + Prisma cloud admin/API platform`
- `cloud platform stores metadata only`

### Mac App Boundary

The macOS app is responsible for:

- login and local device binding
- folder path entry and local validation
- workspace creation and workspace switching
- starting and stopping the local runtime
- starting and stopping Cloudflare tunnel
- diagnostics and operator-visible state

### Local Runtime Boundary

The local runtime is responsible for:

- readonly MCP tool serving
- workspace scope resolution
- path validation and boundary enforcement
- MCP HTTP transport handling
- session, protocol, and error semantics
- audit event generation

### Cloud Platform Boundary

The cloud platform is responsible for:

- account metadata
- device metadata
- workspace metadata
- folder-source metadata
- tunnel status summary
- runtime heartbeat summary
- admin audit/event storage

The cloud platform is not responsible for:

- storing local file content
- storing true local absolute paths
- reading local files remotely
- remotely executing the local runtime

## Data Boundary

### Cloud-Stored Metadata

Cloud storage may contain:

- `displayName`
- `folderSourceId`
- `pathHash`
- status fields
- workspace structure
- device metadata
- event summary

### Cloud-Stored Data Is Forbidden To Include

Cloud storage must not contain:

- `absolutePath`
- local file content
- raw local secret material
- raw connector token
- full filesystem listings

### Local-Only Data

The following data remains local:

- true absolute paths
- runtime state
- local logs
- local secrets
- local token copy after initial display

Local secrets should be stored in:

- macOS Keychain, or
- app container encrypted config protected by a Keychain-stored key

## MCP Boundary

The MCP surface is readonly only.

Allowed MCP behavior:

- readonly tool exposure
- active workspace scoped access
- request validation
- audit logging
- transport/session/protocol handling

Forbidden MCP behavior:

- write tools
- filesystem mutation
- out-of-scope reads
- silent path fallback outside the active workspace

The runtime must correctly handle:

- MCP HTTP semantics
- session handling
- `MCP-Protocol-Version` behavior
- protocol-appropriate error behavior

The runtime boundary is not satisfied by "HTTP works" alone.

## Path Safety Rule

For symlink and path traversal protection, the runtime must resolve the
requested path with `realpath` / canonical path resolution first.

The resolved realpath must still remain within the active workspace allowlist
root.

String-prefix checks alone are not sufficient as a security check.

The runtime must reject:

- path traversal attempts
- symlink escape attempts
- canonical paths that resolve outside the active workspace allowlist root

## Cloudflare Boundary

v1 is fixed to Cloudflare Tunnel.

Cloudflare Tunnel is accepted as:

- the public HTTPS `/mcp` reachability layer

Cloudflare Tunnel is not accepted as:

- the authorization boundary
- the workspace scope boundary
- a private secret by itself
- a replacement for MCP-layer token validation

Cloudflare Access may be used as an additional layer, but it must not be the
only security model.

## Auth Model

The accepted v1 auth model is:

- `SHORT_LIVED_APP_ISSUED_CONNECTOR_TOKEN`
- `status: INTERNAL_BETA_INGRESS_CONTROL`
- `oauth_2_1_now: NO`
- `oauth_2_1_future_gate: YES`
- `cloudflare_access_only: NO`
- `cloudflare_access_optional_layer: YES`

This token model is accepted for internal beta ingress control only.

It is not the final production MCP authorization model.

OAuth 2.1 remains the production hardening / post-v1 gate.

## Token Design

The connector token must be:

- cryptographically random
- opaque
- short-lived
- revocable

The raw token may be shown or copied once only.

The server must store:

- hashed token only

The server-side lookup must resolve:

- `userId`
- `deviceId`
- `workspaceId`
- `expiresAt`
- `revokedAt`
- readonly scope

The token payload must not contain:

- `absolutePath`
- `alias`
- `pathHash`
- workspace details
- local file information

## Required Controls

v1 must require:

- token expiry
- token revocation
- device binding
- workspace binding
- readonly scope enforcement
- audit logging
- origin/header validation where applicable
- no out-of-scope path access
- no write tools
- no `absolutePath` in cloud DB
- no local file content in cloud DB

## Threat Scenarios

Each threat scenario must have required behavior of rejecting the request and
writing an audit event.

### Tunnel URL Leaked

If the tunnel URL is exposed, requests must still fail without a valid token.

### Token Expired

Expired tokens must be rejected and audited.

### Token Revoked

Revoked tokens must be rejected and audited.

### Device Mismatch

Requests that do not match the bound device must be rejected and audited.

### Workspace Mismatch

Requests that do not match the bound workspace must be rejected and audited.

### Path Traversal

Traversal attempts must be rejected after canonical path resolution and audited.

### Symlink Escape

Symlink escape attempts must be rejected after canonical path resolution and
audited.

### Active Workspace Switched

Previously readable scope must stop being readable when the active workspace is
changed; stale requests must be rejected and audited.

## Non-goals / Explicitly Forbidden

v1 explicitly does not include:

- public SaaS launch
- billing or subscription systems
- Git platform auto-import
- enterprise fine-grained RBAC
- tunnel provider abstraction
- remote reading of local files from cloud
- remote start/stop of the local runtime
- OAuth 2.1 implementation in v1

## Audit Redaction Rule

Cloud audit may store:

- event type
- `userId`
- `deviceId`
- `workspaceId`
- `folderSourceId`
- request outcome
- error category
- timestamp
- redacted path hash or relative path summary

Cloud audit must not store:

- `absolutePath`
- local file content
- raw token
- local secret
- full filesystem listing

## Phase Names

The accepted phase names are:

- `P0: Local Runtime + Tunnel MVP`
- `P1: Cloud Account + Device Binding`
- `P2: Internal Installer Beta`

## Acceptance Target

The primary acceptance target is:

- `ChatGPT account/client can connect to the public HTTPS /mcp endpoint`

`ChatGPT Mac App` is a compatibility test target only.

It is not the only or guaranteed-stable configuration entry point.

Acceptance must include:

- ChatGPT can connect
- ChatGPT can list tools
- readonly query succeeds
- out-of-scope path is rejected
- no-token request is rejected and audited
- expired-token request is rejected and audited
- revoked-token request is rejected and audited
- device-mismatch request is rejected and audited
- workspace-mismatch request is rejected and audited

## Boundary Statement

This specification accepts the v1 boundary and security architecture.

It does not authorize:

- implementation work
- runtime changes
- schema changes
- app changes
- package script changes
- Cloudflare config changes
- MCP tool changes
