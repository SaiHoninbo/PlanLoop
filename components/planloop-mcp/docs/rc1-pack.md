# RC1 Pack

## Purpose

This document consolidates the RC1 release-pack framing, reviewer guidance, and
demo script for PlanLoopMCP.

It is documentation-only.
It does not authorize implementation, execution, packaging, or public admin
exposure.

## RC1 Scope Summary

RC1 is a bounded local governance and documentation candidate built on:

- a verified read-only MCP runtime surface
- execution-readiness and traceability contracts
- operator/admin/security specification docs

RC1 is intended to be:

- reviewable
- explainable
- demoable
- bounded by explicit approval and execution-gate rules

RC1 is not:

- a public admin product
- a commercial multi-tenant admin platform
- an executor
- a repo zip deliverable

## Included vs Excluded

Included:

- verified runtime capability closure
- product boundary docs
- execution-readiness contract docs
- operator/admin/security docs
- reviewer-facing RC1 pack materials

Excluded:

- Workflow Automation Layer docs and implementation
- public unauthenticated tunnel exposure
- local operator/config packaging
- repo zip export as deliverable
- automatic script or Git execution

## Safe Reading Order

Recommended reading order:

1. `docs/planloop-product-boundary.md`
2. `docs/rc1-status.md`
3. `docs/runtime-capability-matrix.md`
4. `docs/orchestrator-governance.md`
5. `docs/operator-admin-spec.md`
6. `docs/security-boundary.md`
7. `docs/cloudflare-access-setup.md`
8. `docs/operator-onboarding.md`
9. `docs/audit-log-contract.md`

## Reviewer Guidance

Reviewers should focus on:

- product boundary clarity
- runtime capability documentation and verification
- execution and approval boundary clarity
- operator/admin/security limits
- honest exclusions and blocked surfaces

Do not evaluate RC1 as if it were already:

- production SaaS admin
- public admin deployment
- packaged release artifact

Do not inspect or request:

- real local config
- operator `.command` files
- `mcp-roots.conf`
- local tunnel/root config

## Demo Guidance

Recommended narrative:

1. PlanLoopMCP has a verified local read-only runtime surface.
2. The product boundary is explicit: governance artifacts, not executor.
3. Execution-readiness docs define approval, gate, and report boundaries.
4. Operator/admin/security docs describe future surface limits, not shipped UI.
5. RC1 is ready for bounded review, not public unauthenticated admin exposure.

Safe show set:

- `docs/planloop-product-boundary.md`
- `docs/rc1-status.md`
- `docs/runtime-capability-matrix.md`
- `docs/orchestrator-governance.md`
- `docs/operator-admin-spec.md`
- `docs/security-boundary.md`

Do not show:

- real local config
- full repo zip packaging
- non-existent admin UI
- Workflow Automation Layer work

## RC1 Decision Summary

Current RC1 summary:

- ready for bounded review and docs-first demo
- not ready for public unauthenticated exposure
- not ready for commercial multi-tenant admin
- not a repo zip export deliverable

RC1 should be reviewed as a bounded documentation and governance candidate.
