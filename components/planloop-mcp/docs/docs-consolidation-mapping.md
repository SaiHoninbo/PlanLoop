# Docs Consolidation Mapping

## Purpose

This document records the next safe consolidation pass for repository markdown
files after the low-risk `docs/examples/*.md` cleanup.

It is a planning and cleanup-boundary document only.
It does not authorize runtime changes, contract changes, or broad docs rewrites.

## Scope

This mapping applies only to repository documentation cleanup.

It does not:

- change MCP runtime behavior
- change orchestrator CLI behavior
- change status payloads or routes
- change execution-gate policy
- change local config handling

## Consolidation Strategy

The remaining markdown files are split into three groups:

1. core docs that should remain standalone
2. governance or closure docs that may be archived later
3. topic clusters that are better consolidated than individually deleted

The repository should prefer consolidation over deletion for any file that still
captures product boundary, workflow boundary, operator safety, or CLI usage.

## Standalone Keep Set

These files should remain standalone in the next cleanup phase:

- `README.md`
- `README.zh-TW.md`
- `docs/PROJECT_CONTEXT.md`
- `docs/MODULE_MAP.md`
- `docs/status-contract.md`
- `docs/planloop-product-boundary.md`
- `docs/security-boundary.md`
- `docs/audit-log-contract.md`
- `docs/runtime-capability-matrix.md`
- `docs/operator-admin-spec.md`
- `docs/operator-onboarding.md`
- `docs/level1-protected-internal-operator-surface.md`

These documents either define the project, describe public or semi-public
contracts, or act as anchor specs for broader doc families.

## Completed Consolidation Set

Completed docs added in this pass:

- `docs/operator-admin-foundation.md`
- `docs/operator-admin-level0-boundary.md`
- `docs/rc1-pack.md`
- `docs/rc1-status.md`
- `docs/orchestrator-cli-guide.md`
- `docs/orchestrator-governance.md`
- `docs/orchestrator-walkthroughs.md`
- `docs/cross-repo-acceleration.md`

These files now replace the prior fragmented docs in their respective topic
clusters while preserving the original product and governance conclusions.

## Archive-First Candidates

These docs still have meaning but are closer to closure evidence or narrow gate
history than day-to-day reference:

- `docs/level0-readonly-console-closure-evidence.md`
- `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
- `docs/combined-execution-batch-policy.md`
- `docs/personal-security-hardening.md`

These should move to an archive-oriented pass before deletion is considered.

## Execution Rules For Future Cleanup

Any future consolidation pass should:

- preserve anchor docs and contract docs
- update intra-doc references in the same change
- avoid changing runtime source or tests unless a broken docs reference requires it
- rerun `npm test` after each batch

Any future consolidation pass should not:

- delete anchor docs first
- merge unrelated governance and runtime topics
- rewrite policy meaning while consolidating format
- treat zero cross-reference count as sufficient reason to delete
