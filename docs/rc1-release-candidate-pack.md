# RC1 Release Candidate Pack

## Purpose

This document is the cover sheet for the PlanLoopMCP RC1 release candidate
review pack.

It is documentation only. It does not authorize implementation, execution,
repo mutation, tunnel exposure, or Workflow Automation Layer activation.

## RC1 Scope Summary

PlanLoopMCP RC1 is a reviewable, documentation-backed local governance tool
with a verified read-only runtime surface and execution-readiness contract
layer.

RC1 is intended to be:

- reviewable
- explainable
- demoable
- bounded by explicit approval and execution-gate rules

RC1 is not intended to be:

- a public admin product
- a commercial multi-tenant admin platform
- an executor
- a repo zip deliverable

## What Is Included

RC1 includes:

- verified runtime capability closure for the read-only MCP surface
- product boundary documentation
- execution-readiness contract and traceability docs
- operator/admin/security specification docs
- reviewer-facing RC1 pack documents

## What Is Explicitly Excluded

RC1 excludes:

- Workflow Automation Layer docs and implementation
- public unauthenticated tunnel exposure
- commercial multi-tenant admin implementation
- repo zip export as a deliverable
- local operator/config packaging
- automatic script execution
- automatic Git execution

## Current Capability Summary

Current documented and verified capability areas are:

- `read_file`
- `list_dir`
- `search_text`
- config roots and alias validation
- policy containment and deny patterns
- allowed hosts
- single-root legacy behavior
- multi-root alias-scoped behavior
- execution-readiness contract vocabulary
- final-report traceability
- operator/admin/security boundaries

## Governance Layers Completed

The following RC1 governance layers are completed:

- runtime closure audit
- execution contract and traceability
- operator/admin/security spec

These layers are documentation and governance surfaces, not execution engines.

## Workflow Automation Layer Status

Workflow Automation Layer is blocked and not included in RC1.

The following remains out of scope:

- `docs/planloop-workflow-automation-layer.md`
- Workflow Automation Layer implementation
- Workflow Automation Layer rename or activation work

## Safe Review Boundary

Safe RC1 review should stay within:

- product boundary docs
- runtime closure docs
- execution-readiness docs
- operator/admin/security docs
- this RC1 review pack

Review must not require:

- reading local sensitive config
- reading operator `.command` files
- reading local root config
- packaging or uploading the full repo

## Recommended Reviewer Reading Order

Recommended reading order:

1. `docs/planloop-product-boundary.md`
2. `docs/current-state-audit.md`
3. `docs/runtime-capability-matrix.md`
4. `docs/orchestrator-execution-lane-contract.md`
5. `docs/orchestrator-final-report-traceability.md`
6. `docs/operator-admin-spec.md`
7. `docs/security-boundary.md`
8. `docs/cloudflare-access-setup.md`
9. `docs/operator-onboarding.md`
10. `docs/audit-log-contract.md`
11. `docs/rc1-readiness-checklist.md`
12. `docs/rc1-known-limitations.md`
13. `docs/rc1-reviewer-guide.md`
14. `docs/rc1-demo-script.md`

## RC1 Decision Summary

Current RC1 decision summary:

- ready for review
- not ready for commercial multi-tenant admin
- not ready for public unauthenticated tunnel exposure
- not a repo zip export

RC1 should be reviewed as a bounded documentation and governance candidate,
not as a production SaaS admin release.
