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
  PLANLOOP_MCP: IMPORTED_COMMITTED_SNAPSHOT_IN_MONOREPO
  CODEX_COMPANION: SOURCE_NOT_CONFIRMED
  LOCAL_READER: PARTIALLY_DOCUMENTED_OUTSIDE_MONOREPO
  TUNNEL_RUNTIME: CURRENTLY_EMBEDDED_IN_PLANLOOP_MCP
  SHARED_CONTRACTS: NOT_CANONICAL

PLANLOOP_MCP:
  source: IMPORTED_COMMITTED_SNAPSHOT
  destination: components/planloop-mcp
  source_head: 6f2607eb49b20234d531186d804a99f1806d05bd
  source_tree: 5c9bcdf008cc51b02cb71d3859329183bf30fb9f
  current_shape: MIXED_RUNTIME_ORCHESTRATOR_EVIDENCE_DOCS
  current_product_boundary_canonical_for_new_platform: false
  history_preserved: true
  history_count: 82
  working_tree_included: false
  local_import: CLOSED
  remote_binding: VERIFIED
  target_remote: https://github.com/SaiHoninbo/PlanLoop.git
  # 歷史 checkpoint：當時 local 與 remote 的 main 已確認一致。
  remote_alignment_checkpoint:
    local_head: e44e468141a6372aa501d5cf88ad3ff92ffdc79a
    remote_head: e44e468141a6372aa501d5cf88ad3ff92ffdc79a
    result: MATCH
  # 目前是否對齊，必須以即時 Git evidence 判定。
  current_remote_alignment:
    authority: LIVE_GIT_EVIDENCE
    static_document_binding: NOT_APPLICABLE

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
  external_dirty_worktree_included: true
  external_working_tree_sync: PLANLOOP_EXTENSION_1_0_APPLIED_2026_07_16
  imported_snapshot_authority: PLANLOOP_MONOREPO
  future_unimported_source_changes_authority: EXTERNAL_SOURCE_REPO_UNTIL_NEXT_SYNC

pixiu:
  excluded_from_planloop: true
  full_repo_import: FORBIDDEN
  selective_capability_migration: FUTURE_REVIEW_ONLY
```

## Authority rules

- The monorepo is authoritative for imported committed snapshots; external
  source repositories remain authoritative for later unimported changes until
  a separate sync gate passes.
- Existing PlanLoopMCP product-boundary documents remain preserved source
  history; they do not automatically become the canonical boundary of this
  new PlanLoop monorepo.
- PlanLoopMCP remains subject to post-import internal boundary classification;
  its first whole-history import is complete without split or refactor.
- Local Reader is a PlanLoop Desktop capability, not a third commercial
  product.
- No Cloud, Desktop, or Companion implementation source is claimed to exist.
- Browser Extension is an imported deployable client surface, not a third
  commercial product.
- No database, API, authentication, payment, invoice, POS, LINE, or other
  unconfirmed business module is introduced by this skeleton.
