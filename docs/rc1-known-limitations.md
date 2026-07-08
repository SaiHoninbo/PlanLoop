# RC1 Known Limitations

## Purpose

This document records the major known limitations and blocked surfaces for
PlanLoopMCP RC1.

It is intended to keep review honest and prevent scope expansion.

## Workflow Automation Layer Not Included

Workflow Automation Layer is not part of RC1.

That includes:

- no Workflow Automation Layer docs in this batch
- no `docs/planloop-workflow-automation-layer.md`
- no runtime or architecture activation for that layer

## No Commercial Multi-Tenant Admin Implementation

RC1 does not include:

- organization tenancy
- customer tenancy
- billing/admin segmentation
- production customer administration

Future organization admin and future external customer admin remain future /
non-RC1 implementation targets only.

## No Public Unauthenticated Tunnel Exposure

RC1 is not approved for public unauthenticated admin or operator exposure.

Any future external exposure requires identity-aware access controls such as
Cloudflare Access or equivalent.

## No Repo Zip Export

RC1 deliverables are docs-only review artifacts inside the repository.

RC1 must not be reframed as a full repo zip export because the repo may contain
local/operator/security-sensitive material outside the release boundary.

## Operator / Local Dirty Baseline Remains Local

Known local/operator dirty baseline paths remain outside RC1 commit scope.

These paths are intentionally not normalized by RC1:

- `Use Copied Repo.command`
- `MCP Root Manager.command`
- `Run Named Tunnel.command`
- `mcp-roots.conf`
- `scripts/manage-mcp-roots.sh`
- `scripts/start-multi-root-from-file.sh`
- `scripts/start-multi-root.sh`

## Cloudflare Real Config Remains Forbidden

Real Cloudflare config remains local sensitive material.

Only the example template is safe for documentation reference. Real config must
not be read into docs-only review workflows or published as part of RC1.

## Tunnel Scripts Remain Operational Surfaces

Tunnel scripts are operational surfaces, not RC1 implementation targets.

RC1 does not claim they are productized admin workflows, secure public
deployment workflows, or canonical release artifacts.

## Future Decision Debt

Open future areas include:

- Workflow Automation Layer docs and boundary work
- future admin implementation lanes
- future external access hardening
- future audit-log implementation
- future commercial/tenant boundary design

These items require separate gates and must not be implicitly absorbed into RC1.

## Manual QA And Reviewer Gaps

Known review gaps include:

- Windows behavior is best-effort unless explicitly test-covered
- public/admin external exposure is specified, not implemented
- operator/admin surfaces are documented, not shipped as code
- commercial/go-live review remains out of scope

RC1 is therefore suitable for bounded review, not for over-claimed production
readiness.
