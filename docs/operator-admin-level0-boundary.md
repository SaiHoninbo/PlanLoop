# Operator Admin Level 0 Boundary

## Purpose

This document consolidates the Level 0 boundary for
`LEVEL_0_PERSONAL_LOCAL_CONSOLE`.

It preserves the existing UI, data-source, audit-summary, root-metadata, and
implementation-planning constraints.

It is docs-only and does not authorize implementation.

## Canonical Conclusion

Level 0 planning may proceed only as a:

- personal local console
- localhost-only surface
- metadata-only surface
- non-mutating operator review surface

Level 0 is not:

- team admin
- organization tenancy
- customer admin
- public admin portal
- SaaS control plane
- Pixiu control plane

## Conceptual UI Boundary

The first minimal Level 0 slice may include only:

1. status overview
2. root metadata summary
3. safety or audit summary
4. next-gate guidance

The UI must be:

- render-only
- readonly
- localhost-only
- metadata-only
- non-mutating

It must visibly communicate:

- no execution authority
- no approval authority
- no root management authority
- human approval and execution gate remain separate

Explicit exclusions:

- approval actions
- execution-gate creation
- settings editor
- root-management controls
- auth/session flow
- remote-access UI
- Level 1 or higher surfaces

## Data Source Boundary

Initial runtime-facing Level 0 data source:

- `GET /status`

`GET /health` is liveness-only and must not be used as the Level 0 console
data source.

Allowed display-safe categories include:

- server identity and version
- readonly mode
- active profile label
- safe transport metadata only if already allowed by current status contract
- bounded limits
- audit-safe root metadata

Forbidden display data includes:

- raw local root paths
- realpath strings
- secrets, tokens, credentials
- Git branch, commit, or remote state
- dirty baseline detail
- executor or orchestrator runtime state
- write capability
- root-management controls
- multi-profile switching

## Root Metadata Boundary

Allowed root metadata fields:

- `root_label`
- root availability status
- root directory validity
- classification-safe summary
- safety state
- deny-pattern count
- realpath resolution as boolean only

Forbidden root metadata:

- raw root path
- realpath string
- mutable root config
- root add/remove/edit actions
- root alias management
- `mcp-roots.conf` content
- operator scripts

`root_label` must remain a safe label, never a raw filesystem path.

## Audit Summary Boundary

Level 0 may display only a redacted audit or safety summary derived from
already-safe metadata or separately redacted artifacts.

First-slice audit display should collapse to:

- one simple readonly safety or audit summary panel

Not authorized:

- raw audit log UI
- approval ledger
- execution ledger
- actor timeline
- secret-bearing event detail
- raw local path event detail

## Implementation Planning Boundary

Authorized planning concepts:

- docs-only planning/spec
- metadata-only root visibility
- non-mutating review surface
- future gate definition

Not authorized:

- implementation
- UI build
- runtime auth
- root management
- repo mutation
- script execution
- Workflow Automation Layer activation
- Level 1 implementation
- public or non-local exposure

## Exposure Model

`LOCALHOST_ONLY_REQUIRED`

Rules:

- no public exposure
- no unauthenticated remote access
- no team/internal non-local access in Level 0
- no Cloudflare Tunnel dependency
- no Cloudflare Access implementation inside Level 0

Any future non-local internal exposure belongs to a later Level 1 or
exposure-specific gate.

## Contract Statement

Level 0 is the safest planning entry point and remains tightly constrained.
It is a personal local review surface only, not a mutable operator console.
