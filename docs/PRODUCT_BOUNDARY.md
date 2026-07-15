# PlanLoop Product Boundary

This document defines the target monorepo boundary only. It does not claim
that unconfirmed Cloud, Desktop, Companion, or deployment implementations
exist.

```yaml
products:
  - PLANLOOP_CLOUD
  - PLANLOOP_DESKTOP

deployables:
  - CLOUD_SERVICES
  - DESKTOP_DMG
  - BROWSER_EXTENSION

implementation_status:
  PLANLOOP_CLOUD: NOT_CONFIRMED
  PLANLOOP_DESKTOP: NOT_CONFIRMED
  BROWSER_EXTENSION: IMPORTED_COMMITTED_SNAPSHOT_IN_MONOREPO
  PLANLOOP_MCP: SOURCE_CONFIRMED_OUTSIDE_MONOREPO
  CODEX_COMPANION: SOURCE_NOT_CONFIRMED
  LOCAL_READER: PARTIALLY_DOCUMENTED_OUTSIDE_MONOREPO
  TUNNEL_RUNTIME: CURRENTLY_EMBEDDED_IN_PLANLOOP_MCP
  SHARED_CONTRACTS: NOT_CANONICAL

PLANLOOP_MCP:
  source: CONFIRMED_OUTSIDE_MONOREPO
  current_shape: MIXED_RUNTIME_ORCHESTRATOR_EVIDENCE_DOCS
  current_product_boundary_canonical_for_new_platform: false
  internal_classification_required_before_import: true

PLANLOOP_DESKTOP:
  architecture_docs: CONFIRMED_IN_PLANLOOP_MCP
  implementation_source: NOT_CONFIRMED

PLANLOOP_CLOUD:
  architecture_docs: PARTIALLY_CONFIRMED_IN_PLANLOOP_MCP
  implementation_source: NOT_CONFIRMED
  deployment_source: NOT_CONFIRMED

local_reader:
  commercial_product: false
  role: PLANLOOP_DESKTOP_CAPABILITY
  filesystem_authority: PLANLOOP_MCP_RUNTIME

extension:
  commercial_product: false
  deployable: true
  monorepo_destination: apps/browser-extension
  imported_source_head: 5411b85f7f63dad4f4e39a3e0c0fe548f81cff8b
  imported_source_tree: b40d0254cb6ba8dfc026ac2feb3c14f0da4a676d
  external_source_repo: /Users/md/Antigravity MD/PlanLoopExtension
  external_dirty_worktree_included: false
  imported_snapshot_authority: PLANLOOP_MONOREPO
  future_unimported_source_changes_authority: EXTERNAL_SOURCE_REPO_UNTIL_SEPARATE_SYNC_GATE

pixiu:
  excluded_from_planloop: true
  full_repo_import: FORBIDDEN
  selective_capability_migration: FUTURE_REVIEW_ONLY
```

## Authority rules

- Existing source repositories remain authoritative until their individual
  import gates pass.
- Existing PlanLoopMCP product-boundary documents remain preserved source
  history; they do not automatically become the canonical boundary of this
  new PlanLoop monorepo.
- PlanLoopMCP must be internally classified before its first source import.
- Local Reader is a PlanLoop Desktop capability, not a third commercial
  product.
- No Cloud, Desktop, or Companion implementation source is claimed to exist.
- Browser Extension is an imported deployable client surface, not a third
  commercial product.
- No database, API, authentication, payment, invoice, POS, LINE, or other
  unconfirmed business module is introduced by this skeleton.
