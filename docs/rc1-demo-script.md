# RC1 Demo Script

## Demo Purpose

This demo script helps present PlanLoopMCP RC1 as a bounded, reviewable local
governance and documentation candidate.

It is not a runtime change plan, not an admin implementation script, and not
an authorization artifact.

## Demo Prerequisites

Before demoing RC1, confirm:

- the reviewer understands this is docs-only RC1 framing
- runtime verification has already passed
- Workflow Automation Layer remains blocked and excluded
- no public tunnel exposure is required
- no local sensitive config will be displayed

## Suggested Narrative

Suggested short narrative:

1. PlanLoopMCP has a verified local read-only runtime surface.
2. The product boundary is explicit: governance artifacts, not executor.
3. Execution-readiness docs define how approval, gates, and reports should
   work.
4. Operator/admin/security docs define what future admin surfaces may and may
   not do.
5. RC1 is ready for bounded review, but not for public unauthenticated admin
   exposure or commercial multi-tenant release.

## What To Show

Show:

- `docs/planloop-product-boundary.md`
- `docs/current-state-audit.md`
- `docs/runtime-capability-matrix.md`
- `docs/orchestrator-execution-lane-contract.md`
- `docs/orchestrator-final-report-traceability.md`
- `docs/operator-admin-spec.md`
- `docs/security-boundary.md`
- `docs/rc1-readiness-checklist.md`
- `docs/rc1-known-limitations.md`

Keep the walkthrough focused on documented boundaries and verified scope.

## What Not To Show

Do not show:

- real local config
- operator `.command` files
- local root config
- full repo zip packaging
- public admin exposure
- non-existent admin UI
- Workflow Automation Layer docs or implementation

## Security Disclaimer

RC1 does not demonstrate public unauthenticated admin access.

Any future external access requires separate security implementation and
identity-aware controls such as Cloudflare Access.

## Operator/Admin Disclaimer

Operator/admin docs are specifications only in RC1.

They do not grant runtime permissions, Git permissions, or implicit execution
authority.

## Workflow Automation Layer Disclaimer

Workflow Automation Layer is blocked and not part of this RC1 demo.

Do not imply that RC1 includes that documentation surface or any related
implementation.

## Reviewer Q&A Prompts

Useful reviewer prompts:

- What exactly is implemented versus only specified?
- Which parts are safe to review without local secrets?
- What prevents scope expansion into execution or public admin?
- Why is RC1 reviewable even though some future surfaces are blocked?
- What future gates would be needed after RC1 review?
