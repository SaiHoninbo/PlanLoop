# Operator Admin Spec

## Purpose

This document defines the RC1 operator/admin boundary for PlanLoopMCP as a
documentation-only specification.

It explains who the intended operator-facing users are, what an eventual admin
surface may expose, and which actions must remain outside implicit authority.

This document is not implementation authorization. It does not create an admin
UI, runtime API, permission system, tenant model, or automation flow.

## RC1 Scope

RC1 remains a local development and documentation-first product boundary.

The operator/admin surface described here is limited to specification:

- local owner/operator expectations
- internal operator expectations
- approval boundaries
- safe future expansion constraints

Nothing in this document grants runtime permissions, Git permissions, script
execution rights, repo mutation rights, or external access rights.

## Non-Goals

This document does not:

- authorize implementation of an admin UI
- authorize multi-tenant account management
- authorize external customer administration
- authorize automatic script execution
- authorize automatic Git actions
- authorize root profile mutation without a separate execution gate
- authorize Workflow Automation Layer documentation or implementation

## User Classes

### Local Owner / Operator

The local owner/operator is the primary RC1 user class.

This user operates PlanLoopMCP on a local machine, understands the repository
boundary, and remains responsible for explicit execution approval, local
configuration handling, and repo hygiene decisions.

### Invited Internal Operator

An invited internal operator is a trusted teammate working within an internal
team boundary.

This role may review documented configuration status, read approved audit
records, and prepare proposals for root profiles or admin settings, but still
requires explicit human approval and an execution gate before any repository or
runtime mutation.

### Future Organization Admin

Future organization admin is a future / non-RC1 implementation target.

This role would represent a broader internal administrative surface for an
organization-level deployment. It is intentionally out of RC1 scope and must
not be described as implemented.

### Future External Customer Admin

Future external customer admin is a future / non-RC1 implementation target.

This role would represent a commercial or customer-facing administrative
surface. It is intentionally out of RC1 scope and must not be described as
implemented.

## Permission Boundary

An eventual operator/admin surface may be allowed to:

- view configuration status summaries
- view audit record summaries
- manage documented root profile proposals
- manage a safe onboarding checklist
- review execution-readiness artifacts
- review execution gate and human approval evidence

An eventual operator/admin surface must not implicitly:

- mutate repository files
- run local scripts
- execute Git operations
- bypass human approval
- bypass execution gates
- reveal secrets or raw tokens
- expose local machine paths without explicit approval

## Local Utility vs Internal Admin vs Future SaaS

PlanLoopMCP RC1 should distinguish three layers:

- local development utility
- internal admin surface
- future commercial SaaS admin

### Local Development Utility

The local development utility is the current RC1 reality. It is operator-driven,
repo-adjacent, and deliberately conservative about authority.

### Internal Admin Surface

An internal admin surface may later organize approved status views, onboarding
guidance, root profile proposals, and audit evidence for trusted teammates.

That surface still requires explicit security controls and must not silently
become an executor.

### Future Commercial SaaS Admin

A future commercial SaaS admin surface is outside RC1. It would require
separate work for authentication, authorization, tenancy boundaries, audit
logging, customer isolation, external exposure controls, and legal/compliance
review.

## Explicit Operator Constraints

Operator/admin behavior must preserve the following constraints:

- no implicit repo mutation
- no implicit script execution
- no implicit Git operation
- no hidden approval bypass
- no automatic dirty-baseline normalization
- no automatic root access expansion

Any action beyond inspection or proposal must be governed by a separate,
explicit execution lane and human approval.

## Relationship to Other RC1 Docs

This spec depends on:

- `docs/planloop-product-boundary.md`
- `docs/security-boundary.md`
- `docs/cloudflare-access-setup.md`
- `docs/operator-onboarding.md`
- `docs/audit-log-contract.md`
- existing orchestrator execution-readiness docs

It must be read as a contract boundary, not as proof of implemented admin
features.
