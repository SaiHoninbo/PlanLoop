# Operator Admin Roadmap

## Purpose

This docs-only product surface spec defines the staged roadmap for the
PlanLoopMCP operator/admin product surface.

## Scope

This roadmap defines the intended sequence of product-surface evolution:

`LEVEL_0_PERSONAL_LOCAL_CONSOLE -> LEVEL_1_INTERNAL_TEAM_ADMIN -> LEVEL_2_FUTURE_ORGANIZATION_ADMIN -> LEVEL_3_FUTURE_EXTERNAL_CUSTOMER_ADMIN`

## Non-Goals

This roadmap does not authorize:

- implementation
- runtime auth
- UI build
- SaaS exposure
- public/admin exposure
- automation or runtime expansion
- Workflow Automation Layer work
- commercial customer admin
- root-management implementation
- executor behavior

## Stage 0

### LEVEL_0_PERSONAL_LOCAL_CONSOLE

Level 0 is the minimum safe baseline.

It is personal, local, non-public, and review-oriented.

## Stage 1

### LEVEL_1_INTERNAL_TEAM_ADMIN

Level 1 is the current product-surface target.

It remains a protected internal operator surface for trusted internal users.

It is not organization tenancy and not customer-facing SaaS admin.

## Future Stage 2

### LEVEL_2_FUTURE_ORGANIZATION_ADMIN

Level 2 is future / non-current.

It would require a separate future decision about organization boundary,
stronger auth and audit expectations, and later implementation planning.

## Future Stage 3

### LEVEL_3_FUTURE_EXTERNAL_CUSTOMER_ADMIN

Level 3 is deferred pending a separate commercial decision.

It is not authorized by this batch and should not be implied by the Level 1
product surface.

## Safety Boundary

This roadmap is descriptive only.

Moving from one level to another requires a separate decision gate before any
docs implementation batch or runtime implementation batch.

## Future-Only Notes

Level 2 and Level 3 remain future-only/deferred and are not commitments in the
current product surface.
