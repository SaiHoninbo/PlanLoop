# Operator Admin Permission Model

## Purpose

This docs-only product surface spec defines the descriptive permission model
for the PlanLoopMCP operator/admin surface.

It describes product expectations and review boundaries only.

## Scope

This document describes what Level 0 and Level 1 may:

- view
- propose
- acknowledge
- review

## Non-Goals

This document does not define:

- runtime roles
- API contracts
- role-based access-control implementation
- middleware behavior
- policy engine behavior
- executable authorization rules

The permission model remains product-level and descriptive.

## Writing Boundary

The view / propose / acknowledge / review language is product-level only.

It must not be read as a runtime capability matrix, API permission table,
role-based access-control contract, policy surface, middleware behavior, or
executable authorization model.

## LEVEL_0_PERSONAL_LOCAL_CONSOLE

### View

Level 0 may view:

- local review state summaries
- documentation surfaces
- execution-readiness status summaries
- metadata-only root visibility
- audit expectations

### Propose

Level 0 may propose:

- future docs-only refinements
- later governed changes for review
- later root-related proposals without exposing local config

### Acknowledge

Level 0 may acknowledge:

- review status
- safety requirements
- execution boundaries
- human approval requirements

### Review

Level 0 may review:

- governance documents
- operator guidance
- safe status summaries
- future change proposals

## LEVEL_1_INTERNAL_TEAM_ADMIN

### View

Level 1 may view:

- operator-facing status summaries
- review-state summaries
- execution gate and approval-state summaries
- metadata-only root visibility
- audit expectations and safety classifications

### Propose

Level 1 may propose:

- internal operational follow-up for later governed lanes
- documentation updates
- root-related proposals that remain metadata-only and non-mutating

### Acknowledge

Level 1 may acknowledge:

- internal review state
- approval dependencies
- safety requirements
- audit expectations

### Review

Level 1 may review:

- operator/admin product surface docs
- execution-readiness artifacts
- internal safety requirements
- audit expectations and review outcomes

## Forbidden Actions

For both Level 0 and Level 1, the following remain forbidden:

- repo mutation
- script execution
- secret access
- public exposure
- bypassing an execution gate
- bypassing human approval
- root mutation without a separate gate
- raw root path exposure
- mutable local config exposure

## Safety Boundary

This permission model is descriptive only.

It does not define implemented runtime roles, API actions, enforceable
permissions, or system-level authority.

Any future runtime role model, API authorization layer, policy engine, or
executable permission implementation requires a separate gate.
