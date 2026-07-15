# Operator Admin Foundation

## Purpose

This document consolidates the product-level operator/admin foundation for
PlanLoopMCP.

It preserves the existing RC1 product surface, permission boundary, safety
requirements, roadmap staging, and Pixiu separation rules.

It is documentation only.
It does not authorize implementation, runtime auth, UI build, external
exposure, automation, or repo mutation.

## Product Surface

PlanLoopMCP uses four product-surface levels:

- `LEVEL_0_PERSONAL_LOCAL_CONSOLE`
- `LEVEL_1_INTERNAL_TEAM_ADMIN`
- `LEVEL_2_FUTURE_ORGANIZATION_ADMIN`
- `LEVEL_3_FUTURE_EXTERNAL_CUSTOMER_ADMIN`

Current target:

- Level 0 is the minimum safe baseline.
- Level 1 is the current internal-only product target.
- Level 2 and Level 3 remain future-only and out of scope.

The current audience is limited to:

- the personal local owner/operator
- trusted internal operators

This batch does not target:

- customer admins
- multi-tenant commercial SaaS admins
- enterprise control-plane behavior

## Permission Model

The operator/admin model is descriptive only.
It does not define runtime roles, API permissions, middleware, or executable
authorization.

Allowed product-level verbs:

- view
- propose
- acknowledge
- review

Level 0 may review:

- local review-state summaries
- safe status summaries
- execution-readiness and audit expectations
- metadata-only root visibility

Level 1 may review:

- operator-facing status summaries
- approval and execution-boundary summaries
- internal review artifacts
- metadata-only root visibility

For both levels, the following remain forbidden:

- repo mutation
- script execution
- secret access
- approval bypass
- execution-gate bypass
- raw local path exposure
- mutable local config exposure
- root mutation without a separate gate

## Safety Requirements

Any future operator/admin surface must preserve distinct boundaries for:

- authentication
- authorization
- audit expectations
- approval
- secret redaction
- local config non-exposure

Safety rules that remain in force:

- viewing status is not execution authority
- human approval remains separate from visibility
- execution gate remains separate from visibility
- metadata-only root visibility is required
- raw local paths, tokens, credentials, and mutable config must not be exposed

Exposure rules:

- Level 0 should remain local-only
- any future non-local Level 1 surface requires Cloudflare Access or equivalent
- Cloudflare Tunnel alone is not a sufficient authorization boundary
- public unauthenticated access is forbidden

## Roadmap

The intended sequence remains:

`LEVEL_0_PERSONAL_LOCAL_CONSOLE -> LEVEL_1_INTERNAL_TEAM_ADMIN -> LEVEL_2_FUTURE_ORGANIZATION_ADMIN -> LEVEL_3_FUTURE_EXTERNAL_CUSTOMER_ADMIN`

Stage summary:

- Stage 0: personal, local, review-only baseline
- Stage 1: protected internal operator surface
- Stage 2: future organization admin, not current
- Stage 3: future external customer admin, deferred

Moving between levels requires a separate decision gate before any
implementation or runtime expansion.

## Pixiu Boundary

PlanLoopMCP and Pixiu remain separate systems.

PlanLoopMCP stays positioned as:

- a repo/local governance surface
- an operator review surface
- an execution-boundary visibility surface

Pixiu remains:

- a separate agent workflow / IDE governance system

This batch must not migrate into PlanLoopMCP:

- executor behavior
- workflow automation activation
- enterprise control plane
- commercial SaaS admin
- customer-facing admin
- IDE governance authority

Level 1 remains a protected internal operator surface, not an organization
tenant admin surface or enterprise control plane.

## Non-Goals

This document does not authorize:

- admin UI implementation
- runtime auth
- API actions
- policy engines
- root-management implementation
- external customer administration
- Workflow Automation Layer work

## Contract Statement

This foundation document defines the stable operator/admin product boundary for
RC1 and immediate follow-on planning.

It is a spec and review boundary only.
It must not be interpreted as shipped admin behavior.
