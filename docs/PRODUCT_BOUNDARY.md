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
  PLANLOOP_CLOUD: INTERNAL_BETA_FOUNDATION_IMPLEMENTED_LOCAL_ONLY
  PLANLOOP_DESKTOP: BASELINE_AND_IDENTITY_CLIENT_IMPLEMENTED_LOCAL_ONLY
  BROWSER_EXTENSION: IMPORTED_COMMITTED_SNAPSHOT_IN_MONOREPO
  PLANLOOP_MCP: IMPORTED_COMMITTED_SNAPSHOT_IN_MONOREPO
  CODEX_COMPANION: OPTIONAL_LEGACY_SOURCE_PRESENT_LOCAL_ONLY
  LOCAL_READER: PARTIALLY_DOCUMENTED_OUTSIDE_MONOREPO
  TUNNEL_RUNTIME: CURRENTLY_EMBEDDED_IN_PLANLOOP_MCP
  SHARED_CONTRACTS: CONTRACT_V1_1_CANONICAL

official_codex:
  owner: USER_OPENAI_CODEX_DESKTOP_OR_CLI
  model_account_and_inference: OFFICIAL_CLIENT
  planloop_role: GOVERNANCE_COORDINATION_AUTHORITY_AND_EVIDENCE
  default_desktop_bundle_codex_runtime: NOT_INCLUDED
  codex_mcp_oauth_client: LOCAL_ROUTE_SMOKE_PASS_NOT_DEPLOYED
  cloud_codex_goal_identity_source: PERSISTED_GOAL_REPO_BINDING
  active_provider_thread_readback: NOT_PROVEN
  native_goal_session_binding: NOT_PROVEN
  public_thread_goal_id: NOT_EXPOSED
  app_server_production_maturity: EXPERIMENTAL_UNSUPPORTED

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
  implementation_source: apps/desktop-macos
  implementation_state: BASELINE_AND_OAUTH_DEVICE_CLIENT_COMMITTED
  local_development_build: DEBUG_ADHOC
  internal_acceptance_build: RELEASE_CONFIG_ADHOC_CODEX_NOT_INCLUDED
  distribution_state: DEFERRED_RELEASE
  engineering_history:
    authority: PLANLOOP_CLOUD_CONTROL_PLANE
    scope: EXACT_WORKSPACE_GOAL_SESSION
    placement: OVERVIEW_SECONDARY_VIEW
    primary_tabs: [Overview, Repository, Account, Settings]
    includes: [GOAL, JOB, RUN, RECOVERY, ACCEPTANCE, TRACEABLE_ENGINEERING_EVIDENCE]
    codex_conversation_history: NOT_INCLUDED
    usage_and_hud: SEPARATE
    missing_or_truncated_evidence: NOT_PROVEN

PLANLOOP_CLOUD:
  architecture_docs: PARTIALLY_CONFIRMED_IN_PLANLOOP_MCP
  implementation_source: apps/cloud
  implementation_state: INTERNAL_BETA_METADATA_FOUNDATION_COMMITTED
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
- Cloud and Desktop implementation now exist locally in bounded monorepo
  scopes; this does not claim production deployment, public readiness, or
  distribution closure.
- Browser Extension is an imported deployable client surface, not a third
  commercial product.
- No database, API, authentication, payment, invoice, POS, LINE, or other
  unconfirmed business module is introduced by this skeleton.
- Official Codex Desktop/CLI remains the user's engineering executor and owns
  the user's existing account, subscription and inference. PlanLoop Desktop's
  standard bundle does not require Codex binaries or use SIWC model quota.
- The local Codex CIMD OAuth client route supports MCP authentication only; it
  does not prove active-session Goal binding, Writer permission or engineering
  execution. Direct host-level reads of the existing Railway Native MCP
  returned HTTP 200 resource/authorization-server metadata with the expected
  `planloop.workspace` scope; initialize requests with no or invalid Bearer
  returned HTTP 401 `AUTH_REQUIRED`. Positive OAuth consent, a valid token and
  authenticated tool readback remain NOT_PROVEN. The separate local 8888 device
  MCP advertises `openid`; its health and unauthenticated rejection do not prove
  Railway workspace OAuth.
- Cloud's current GoalRepoBinding readback exposes its persisted `codexGoalId`
  (`legacyActiveGoalRef`) but not an active ProviderThreadBinding. Provider IDs
  in the Goal lifecycle readback come from a terminal disposition. Reusing the
  Cloud Goal identity does not itself prove which official Codex thread is
  active; the device must still provide a fresh provider observation correlated
  to the Cloud authority.
- Codex Hooks provide session/turn observations, not Cloud authority or Writer
  permission. Do not treat `session_id` as a provider Goal ID or infer a fresh
  provider Goal state from a Hook event alone.
- OpenAI currently labels `codex app-server` experimental and unsupported for
  production workloads; it cannot be the production dependency for M2-C Goal
  binding. See the [App Server documentation](https://learn.chatgpt.com/docs/app-server)
  and [CLI command maturity](https://learn.chatgpt.com/docs/developer-commands).
- Local stable CLI help exposes `codex exec --json` and `exec resume` by session
  ID, but no Goal selector. The production Companion factory still resolves a
  bundled App Server runtime only after an admitted execution request. The
  local A-worktree repair defers this check until after admission and before
  isolated-workspace creation; it preserves provenance, digest validation and
  fail-closed behavior when the selected executor is unavailable. The latest
  isolated Desktop package candidate is `1cd27d356316d001b39d4a513e9916c920668981`
  (`16d7021726e58c49a0d393143cd1bb6efa7dddf4`), and its manifest records
  `codex_runtime.status: NOT_INCLUDED`. Its receipt records a successful
  Release package, 360 Companion tests passing and 2 real App Server checks
  skipped; the App is not installed or launched. This proves Codex-free package
  production, not Companion execution through the user's active official Codex
  session. A CLI session therefore cannot be counted as M2-C execution
  evidence until its observed thread ID is bound to fresh Cloud Goal/Repo
  authority under the existing device-attestation and Writer admission
  contract.
- The legacy app-server adapter's isolated metadata thread and private
  `goals_1.sqlite` readback do not prove the user's active Codex session.
- The local A-worktree contains two read-only Cloud Admin reads for active
  workspace owners/admins: a current Goal/GoalVersion/Repo authority readback,
  plus a separate saved GoalVersion contract read by explicit scoped IDs. The
  current-authority path checks Session tenant scope before inspecting
  Binding. On stale revision or binding-integrity mismatch, it returns a
  minimal stored Binding projection marked `NOT_PROVEN`; the Admin UI then
  requests the saved contract separately and labels execution authority
  unproven. The contract response is marked
  `SAVED_GOALVERSION_CONTRACT`, `executionAuthority: false`, and
  `bindingAuthority: NOT_EVALUATED`; it verifies workspace/Goal/Version
  identity, schema and digest without consulting Session or Binding. The new
  Admin flow does not call the generic
  `/v1/goal-repo-bindings/current/:sessionId` route. Neither read issues a
  capability, Writer Lease or recovery grant. Local typecheck/build and an
  isolated in-memory HTTP check passed, including an r5/r4 fixture, foreign
  workspace/Goal 404s and Member rejection before Prisma. The routes remain
  uncommitted and undeployed; no live Cloud Binding/GoalVersion result has been
  read through them, and focused Vitest remains blocked before test discovery
  by the macOS Rollup native-module Team ID signature mismatch.
- PlanLoop's product direction is to keep cognition, execution, and PM
  supervision continuous by coordinating the existing Goal, context,
  continuation, authority, evidence, and verifier capabilities. This direction
  does not introduce three new engines or change the formal M2-C acceptance
  contract.
- Cognition reuses the existing Intent, engineering context reconciliation,
  and proposal decision contracts.
- Execution reuses the existing Job claim, Goal continuation, Companion,
  Writer Lease, and independent verification contracts. Official Codex remains
  the user's executor and account owner.
- Supervision requires an independent PM to read current authoritative status,
  compare it with product decisions, and return any correction to the same Goal.
  The current local status readback and audited PM acceptance path do not prove
  a continuous event-to-PM review-and-correction loop: provider-thread readback,
  PM triggering, and verified same-Goal correction remain NOT_PROVEN.
- Hooks and MCP events can provide observations or transport; they do not
  establish Cloud authority, Writer permission, or PM review. Any change to
  formal M2-C acceptance semantics must use the existing GoalVersion revision
  procedure.
- Desktop engineering History is a read-only secondary view within Overview;
  it does not add a fifth primary tab or read local Codex conversation history.
  It shows only Cloud-returned Goal/Job/Run, Recovery, acceptance and evidence
  within the exact authorized Workspace/Goal/Session scope, separately from
  Usage and the live HUD. The current Admin diagnostics projection is bounded
  and can report `NOT_PROVEN` or truncated coverage; omitted records must never
  be interpreted as successful acceptance, terminal execution, or absence of
  activity. Display available fields progressively and preserve each source's
  authority and coverage labels.
