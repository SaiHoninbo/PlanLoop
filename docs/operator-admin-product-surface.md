# Operator Admin Product Surface

## Purpose

This docs-only product surface spec defines the operator/admin product surface
for PlanLoopMCP after RC1.

It defines product levels, audience, and product expectations. It does not
authorize implementation, runtime roles, UI build, public exposure, or
Workflow Automation Layer behavior.

## Scope

This document defines:

- product surface levels
- target users
- primary jobs-to-be-done
- exact scope of Level 0 and Level 1
- future-only treatment of Level 2 and Level 3

## Non-Goals

This document does not define:

- implementation work
- runtime authorization
- API actions
- tenant management
- customer-facing SaaS admin
- root-management controls
- raw local config visibility

## Product Levels

### LEVEL_0_PERSONAL_LOCAL_CONSOLE

Level 0 is a personal local console.

It is a local, non-public operator surface for the owner of a local
PlanLoopMCP environment. It is the minimum safe baseline for future product
surface planning.

Primary jobs-to-be-done:

- view local review status
- view docs and review-state summaries
- review safe root profile labels
- review audit expectations and execution boundaries

### LEVEL_1_INTERNAL_TEAM_ADMIN

Level 1 is a protected internal operator surface.

It is access-controlled and intended only for trusted internal users. It is
not organization tenancy. It is not customer-facing SaaS admin.

Primary jobs-to-be-done:

- review operator-facing status and review state
- coordinate internal operator visibility
- review safe root profile labels and safety state
- review audit expectations, approval boundaries, and execution boundaries
- propose internal operational changes for later governed lanes

### LEVEL_2_FUTURE_ORGANIZATION_ADMIN

Level 2 is future organization admin.

It is future / non-current and remains outside this batch.

### LEVEL_3_FUTURE_EXTERNAL_CUSTOMER_ADMIN

Level 3 is future external customer admin.

It is deferred pending a separate commercial decision and remains outside this
batch.

## Audience

The intended audiences for the current product surface are:

- the personal local owner
- trusted internal operators

This batch does not target external customers, tenants, or public admins.

## Level-Specific Rules

### Level 0 Rules

- personal and local only
- non-public by default
- no shared admin assumption
- no implementation authority

### Level 1 Rules

- protected internal operator surface
- trusted internal users only
- access-controlled if used beyond localhost
- no org tenancy implication
- no customer admin implication
- no commercial admin implication

## Metadata-Only Root Visibility

Root-related information uses metadata-only root visibility.

Allowed root metadata may include:

- labels
- status
- classification
- safety state

Root metadata must not expose:

- raw local paths
- secrets
- mutable config surfaces
- local root management controls

## Safety Boundary

This product surface is descriptive only.

Any future implementation would require a separate gate for:

- runtime behavior
- auth or role systems
- UI work
- external exposure
- root-management behavior

## Future-Only Notes

Level 2 and Level 3 remain future-only and are not authorized in this batch.

This batch does not authorize a move from protected internal operator surface
to organization admin or customer admin.
