# Operator Admin Level 0 Implementation Planning

## Purpose

This document is a docs-only implementation planning spec for
`LEVEL_0_PERSONAL_LOCAL_CONSOLE`.

It defines the future planning boundary for a Level 0 personal local console.
It does not authorize implementation, UI work, runtime auth, root management,
Workflow Automation Layer behavior, Level 1 internal surface implementation,
or SaaS/customer/admin exposure.

Canonical conclusion:

> Level 0 planning may proceed only as a personal local console,
> localhost-only, metadata-only, non-mutating operator review surface.

## Current Authorization Boundary

AUTHORIZED:

- docs-only planning/spec
- Level 0 personal local console planning
- localhost-only assumption
- metadata-only root visibility
- non-mutating operator review surface
- future gate definition

NOT AUTHORIZED:

- implementation
- UI build
- runtime auth
- root management
- script execution
- repo mutation
- operator/local baseline cleanup
- Workflow Automation Layer activation
- Level 1 implementation
- Level 2 organization admin
- Level 3 external customer admin
- commercial SaaS/admin exposure

## Level 0 Definition

`LEVEL_0_PERSONAL_LOCAL_CONSOLE` is:

- personal
- local
- non-public
- non-tenant
- non-commercial
- operator-owned
- localhost-only
- non-mutating
- metadata-only
- review/proposal oriented

Level 0 is the safest implementation-planning entry point.

Level 0 must not imply:

- team admin
- organization tenancy
- customer admin
- public admin portal
- SaaS control plane
- enterprise control plane
- Pixiu control plane

## Primary Jobs-To-Be-Done

A future Level 0 console may plan to support these product-level jobs:

1. Review local governance state
   - view current governance status summaries
   - view available plan/review/execution gate status
   - view operator-facing status classifications
2. Review root metadata
   - view root labels
   - view root status
   - view root classification
   - view root safety state
3. Review pending proposals
   - see proposal summaries
   - see whether human approval is required
   - see whether an execution gate is required
4. Acknowledge non-mutating review states
   - planning-level review acknowledgement only
   - no runtime acknowledgement behavior implied
   - no repo mutation implied
5. Prepare future gated handoffs
   - identify what future gate would be required
   - do not create or execute that gate
   - do not mutate files

## Explicit Non-Goals

Level 0 planning excludes:

- file edits
- repo mutation
- script execution
- secret access
- raw local path exposure
- mutable local config exposure
- root-management controls
- operator `.command` management
- `mcp-roots.conf` mutation
- tunnel management
- Cloudflare Tunnel setup
- Cloudflare Access setup
- runtime auth
- API authorization
- role-based access control
- public exposure
- non-local internal exposure
- customer/admin SaaS
- commercial admin packaging
- Workflow Automation Layer
- Pixiu governance migration
- enterprise control plane

## Exposure Model

`LOCALHOST_ONLY_REQUIRED`

Rules:

- Level 0 planning assumes local-only use
- no public exposure
- no unauthenticated remote access
- no team/internal non-local access in Level 0
- no Cloudflare Tunnel dependency
- no Cloudflare Access implementation in Level 0

Any future non-local internal exposure belongs to a later Level 1 or
exposure-specific gate and must require Cloudflare Access or an equivalent
identity-aware access-control boundary. Cloudflare Tunnel alone is not
sufficient.

## Root Visibility Boundary

`METADATA_ONLY_ROOT_VISIBILITY`

Allowed root-related visibility:

- labels
- status
- classification
- safety state

Forbidden:

- raw local root paths
- secrets
- tokens
- credentials
- mutable local config
- root-management controls
- root mutation actions
- root add/remove/edit flows
- direct `mcp-roots.conf` editing
- scripts that mutate roots

Level 0 planning may describe root metadata review, but must not describe root
management implementation.

## Permission Model Boundary

Allowed product-level verbs:

- view
- propose
- acknowledge
- review

The Level 0 permission model is descriptive only. It does not define runtime
roles, API contracts, authorization middleware, executable policy, or
implemented capability controls.

## Non-Mutating Operator Review Surface

A non-mutating operator review surface is a product boundary where a future
Level 0 console may present information and proposal states without directly
changing repo, runtime, or root state.

Allowed planning concepts:

- display state
- display summaries
- display required next gate
- display approval requirement
- display execution gate requirement
- prepare an operator to decide manually outside the console

Forbidden planning concepts:

- execute gate
- approve automatically
- mutate repo
- mutate roots
- run scripts
- write config
- change tunnel
- change Cloudflare
- change auth
- commit or push
- alter `.orchestrator/**`
- alter `.github/**`

## Source-Of-Truth And Data Boundary

Allowed source categories:

- existing PlanLoopMCP docs
- generated governance summaries only if separately authorized later
- audit/log summaries only if redacted and non-mutating
- root metadata only
- local repo status summaries only

Forbidden source categories:

- raw secrets
- raw local root paths
- credentials
- mutable local config
- direct root config write surfaces
- tunnel config write surfaces
- Workflow Automation Layer runtime state
- customer/admin SaaS data
- Pixiu IDE governance state unless separately gated

This planning doc does not define the final data schema or implementation
contract.

## UX Surface Boundary

This planning doc may describe the conceptual surface area of a future Level 0
console, but not implementation details.

Allowed conceptual areas:

- status overview
- root metadata summary
- proposal/review queue
- approval boundary indicators
- execution gate indicators
- safety warnings
- read-only audit summary
- next-gate recommendation summary

Forbidden UX assumptions:

- built UI screens are authorized
- specific framework is selected
- API routes are authorized
- persistent database is authorized
- auth/session implementation is authorized
- non-local access is authorized
- root-management controls exist
- runtime actions can be triggered

## Future Gate Dependencies

The following future gates are minimum dependencies before implementation work
could be authorized:

- `PLANLOOP_OPERATOR_ADMIN_LEVEL0_IMPLEMENTATION_EXECUTION_GATE`
- `PLANLOOP_OPERATOR_ADMIN_LEVEL0_UI_BOUNDARY_GATE`
- `PLANLOOP_OPERATOR_ADMIN_LEVEL0_DATA_SOURCE_CONTRACT_GATE`
- `PLANLOOP_OPERATOR_ADMIN_LEVEL0_AUDIT_DISPLAY_GATE`
- `PLANLOOP_OPERATOR_ADMIN_ROOT_METADATA_CONTRACT_GATE`

Root management, auth, and Level 1 require separate gates:

- `PLANLOOP_ROOT_MANAGEMENT_DECISION_GATE`
- `PLANLOOP_OPERATOR_ADMIN_AUTH_BOUNDARY_DECISION_GATE`
- `PLANLOOP_OPERATOR_ADMIN_LEVEL1_INTERNAL_SURFACE_READINESS_GATE`

This planning spec does not authorize any of these gates now.

## Stop Conditions

Planning must stop if any future lane would require:

- new unexpected dirty baseline handling
- modifying accepted operator/local baseline
- raw local path exposure
- secret exposure
- mutable local config exposure
- root-management implementation
- runtime auth implementation
- API authorization implementation
- Cloudflare Tunnel setup
- Cloudflare Access setup
- public exposure
- internal non-local exposure
- Workflow Automation Layer activation
- Pixiu governance migration
- customer/admin SaaS framing
- Level 1 org tenancy framing
- executable automation
- repo mutation from console

## Recommended Next Gate

Recommended next gate only as a future option:

- `PLANLOOP_OPERATOR_ADMIN_LEVEL0_IMPLEMENTATION_EXECUTION_READINESS_GATE`

This planning spec does not authorize execution. A separate execution
readiness gate and then a separate execution gate are required before any file
edits, runtime work, UI implementation, or source changes.
