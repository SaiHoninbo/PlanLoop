# RC1 Reviewer Guide

## Who This Guide Is For

This guide is for:

- human reviewers
- Codex reviewers
- external AI reviewers working from safe repo docs

It is intended to help reviewers inspect RC1 without touching local sensitive
surfaces or broadening scope.

## Safe Reading Order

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
11. `docs/rc1-release-candidate-pack.md`
12. `docs/rc1-readiness-checklist.md`
13. `docs/rc1-known-limitations.md`
14. `docs/rc1-demo-script.md`

## Files Safe To Inspect

Safe inspection is limited to bounded product/runtime/governance docs and code
already intended for repository review.

For RC1 pack review, prioritize:

- product boundary docs
- runtime capability docs
- execution-readiness docs
- operator/admin/security docs
- RC1 pack docs

## Files Forbidden To Inspect

Do not inspect or request contents from:

- `cloudflared/config.yml`
- operator `.command` files
- `mcp-roots.conf`
- local tunnel/root config
- generated artifacts outside the approved review boundary
- review zips as if they were release deliverables

Do not upload or package the full repo.

## How To Evaluate RC1

Evaluate RC1 on these questions:

- Is the product boundary clear?
- Is the runtime capability surface documented and verified?
- Are execution and approval boundaries explicit?
- Are operator/admin/security limits clearly stated?
- Are exclusions and blocked surfaces documented honestly?

Do not evaluate RC1 as if it were already a production SaaS admin platform.

## How To Report Findings

Report findings by separating:

- factual inconsistency
- boundary ambiguity
- missing review evidence
- future-scope request
- security concern

If a concern requires new runtime, package, script, or local-config work,
report it as a future gate need rather than folding it into RC1 pack review.

## How To Avoid Scope Expansion

To avoid scope expansion:

- do not treat docs as implementation authority
- do not treat future targets as shipped features
- do not convert review into packaging
- do not pull local operator/config surfaces into repo deliverables
- do not activate Workflow Automation Layer work inside RC1 review

## How To Request A Future Execution Gate

If follow-up work is needed, request a separate execution gate that states:

- objective
- allowed files
- forbidden files
- verification commands
- commit and push rules
- stop conditions

That request should stay narrower than RC1 pack review unless a separate batch
is explicitly approved.

## Explicit Packaging Warning

Do not package or upload the full repo as part of RC1 review.

RC1 review is docs-first and boundary-aware. Full repo packaging can expose
local/operator/security-sensitive surfaces that are intentionally out of scope.
