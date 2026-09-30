# PROJECT_ROADMAP

## Purpose and authority boundary

`PROJECT_ROADMAP.md` is the canonical management-oriented progress and
full-product roadmap entry for PlanLoopMCP.

It owns:

- module-level progress
- authorized-scope progress
- productization maturity
- active work
- blocked work
- deferred work
- accepted future product modules
- product phases
- workstream entry rules and sequencing
- next milestone ordering
- roadmap update policy

It is not:

- a runtime contract
- execution authority
- implementation authorization
- product-boundary authority
- proof of current live repository state
- proof that tests passed
- proof that deployment exists
- a replacement for closed gate evidence
- a replacement for module-specific specifications
- a replacement for security architecture
- a replacement for database or API contracts

Live repository truth must always be checked separately.

Existing document authority remains with:

- `docs/planloop-product-boundary.md`: canonical product boundary,
  observation-versus-enforcement boundary, PlanLoopMCP-versus-Pixiu boundary,
  and authorization/execution limitations
- `docs/PROJECT_CONTEXT.md`: stable current project context, implemented
  capability summary, and current runtime/interface reality; it references the
  canonical product boundary rather than owning it
- `docs/MODULE_MAP.md`: module structure, source owners, dependencies, tests,
  and integration surfaces
- `docs/rc1-status.md`: RC1 readiness snapshot
- `docs/mcp-control-center-v1-boundary-and-security-architecture.md`:
  accepted MCP Control Center architecture and security boundary
- `docs/operator-admin-spec.md`: operator/admin role and authority boundary
- `docs/audit-log-contract.md`: future audit record contract
- module specs and closeouts: detailed contracts and historical evidence

Architecture and contract documents may retain the non-authorization or
generation-closeout wording that applied to their original lane. Those
historical boundaries remain valid for that lane but do not override later
verified implementation evidence referenced by this roadmap and established by
source, tests, and formal closeout records.

## Current repository baseline snapshot

This section is a generation-time snapshot only. It is not proof of live repo
truth after this document is created.

- `snapshot_type: generation_time_local_precheck`
- `repo: /Users/md/Antigravity MD/PlanLoopMCP`
- `branch: main`
- `HEAD: dade737c1736fd11bcfc52aa89b0e7c3e689b228`
- `local_origin_main_tracking_ref: dade737c1736fd11bcfc52aa89b0e7c3e689b228`
- `HEAD_equals_local_origin_main: yes`
- `live_remote_server_freshness_revalidated: no`
- `tracked_dirty_files: none`
- `staged_files: none`
- `accepted_untracked_baseline: .superpowers/**, mcp-roots.conf`
- `target_file_state_before_update: docs/PROJECT_ROADMAP.md tracked existing document`

Tracked codebase-memory artifact observation at PA-0 generation time:

- `indexed_at: 2026-07-06T13:42:35Z`
- `indexed_commit: not declared`
- `project_metadata: Users-md-Antigravity-MD-LLM-MCP`
- `disposition: UNBOUND_AND_PROJECT_MISMATCHED_AT_REVIEW_TIME`
- `canonical_authority: no`

Repository snapshot interpretation:

- this snapshot supported the four-file PA-0 docs lane at generation time
- it does not replace future `git status` or remote-alignment checks
- `HEAD == local origin/main` proves only local remote-tracking alignment
- later lanes must revalidate local truth and separately decide whether live
  remote-server freshness requires an authorized fetch

## Progress interpretation rules

Each module entry in this roadmap uses the following minimum fields:

- `status`
- `authorized_scope_definition`
- `authorized_scope_progress`
- `productization_progress`
- `implementation_authorization`
- `completed_capabilities`
- `remaining_gaps`
- `evidence`
- `next_milestone`
- `blocked_by`
- `last_updated`

Allowed `status` values:

- `COMPLETE`
- `ACTIVE`
- `BLOCKED`
- `DEFERRED`
- `NOT_INCLUDED`

Allowed `implementation_authorization` values:

- `AUTHORIZED`
- `NOT_AUTHORIZED`
- `PARTIALLY_AUTHORIZED`
- `NOT_APPLICABLE`

Rule set:

- `authorized_scope_progress` measures completion only against scope that has
  actually been authorized
- deferred or excluded features do not reduce authorized-scope completion
- a docs-only architecture decision may be `100%` complete for its authorized
  docs scope while still being low in `productization_progress`
- `productization_progress` is a management estimate toward a secure, stable,
  operable, multi-user, and commercially deliverable product
- `productization_progress` is not runtime truth, pricing truth, billing truth,
  or contractual truth
- any project-level percentage must include
  `calculation_type: management_estimate`
- any project-level percentage must include
  `weighting_method: not_formally_defined`
- PA-0 updates factual capability, evidence, gaps, and milestones only;
  management percentages are preserved and not recalibrated

Evidence rules:

- support status only with formally closed lanes, formal blockers, verified
  implementation existence, verified test existence, committed scope or product
  decisions, or authoritative module documents
- use representative evidence rather than replaying every micro-gate
- do not infer test success from file existence alone
- do not invent commit hashes, test results, token numbers, closeout states, or
  live repo truth
- where evidence is insufficient, write `not sufficiently evidenced`

Portfolio roll-up note:

- `portfolio_progress.calculation_type: management_estimate`
- `portfolio_progress.weighting_method: not_formally_defined`

## Full-product vision

PlanLoopMCP now has two management layers that must be tracked together:

1. existing repository capabilities already present in the current codebase and
   docs set
2. accepted future product vision that has architecture or governance evidence
   but no implementation authorization yet

The full-product roadmap therefore includes:

- readonly filesystem MCP as the current product foundation
- orchestrator review, decision, handoff, and traceability workflow
- GPT/Codex acceleration with measurable quality, not speed-only claims
- token savings evidence and forward-only measurement cycle
- MCP Control Center v1 architecture as accepted docs-only future product
  architecture
- macOS SwiftUI app, DMG distribution, signing, notarization, upgrade, and
  uninstall planning
- account, workspace, and device identity
- RBAC and permission governance
- multi-Mac repo profiles and secure metadata sync
- Zeabur-hosted admin, API, Postgres, and Prisma control-plane planning
- heartbeat, audit, telemetry, quality, security, and configuration-drift
  detection
- production hardening as a future, deferred phase

This roadmap includes future modules for management visibility only. It does
not authorize runtime, app, schema, deployment, RBAC, telemetry, API, or alert
implementation.

## Module-level progress summary

Project-level roll-up:

- `current_authorized_roadmap_progress: 93%`
- `local_internal_mvp_progress: 89%`
- `commercial_platform_progress: 38%`
- `calculation_type: management_estimate`
- `weighting_method: not_formally_defined`

These percentages are management estimates across mixed module scopes. They are
not a formal weighted average and must not be treated as implementation truth.

| Module group | Status | Authorized scope progress | Productization progress | Implementation authorization |
| --- | --- | ---: | ---: | --- |
| Read-only Filesystem MCP | `BLOCKED` | 94% | 55% | `PARTIALLY_AUTHORIZED` |
| Orchestrator Run And Artifact Foundation | `COMPLETE` | 100% | 80% | `AUTHORIZED` |
| Review, Decision, And Handoff Pipeline | `COMPLETE` | 100% | 85% | `AUTHORIZED` |
| Artifact Verification And Traceability | `COMPLETE` | 96% | 70% | `AUTHORIZED` |
| Execution Boundary And Governance | `COMPLETE` | 98% | 65% | `AUTHORIZED` |
| Cross-Repo Acceleration | `COMPLETE` | 95% | 55% | `AUTHORIZED` |
| Agent Acceleration Quality And Evaluation | `ACTIVE` | 25% | 20% | `NOT_AUTHORIZED` |
| Review Pack And Repo Visibility | `COMPLETE` | 98% | 75% | `AUTHORIZED` |
| Level 0 Console | `COMPLETE` | 100% | 70% | `AUTHORIZED` |
| Level 1 Readonly Viewer | `COMPLETE` | 100% | 65% | `AUTHORIZED` |
| MCP Control Center V1 Architecture | `COMPLETE` | 100% | 15% | `NOT_AUTHORIZED` |
| macOS Desktop App And DMG Distribution | `DEFERRED` | 0% | 5% | `NOT_AUTHORIZED` |
| Account, Workspace, And Device Identity | `DEFERRED` | 25% | 10% | `NOT_AUTHORIZED` |
| RBAC And Permission Governance | `DEFERRED` | 15% | 5% | `NOT_AUTHORIZED` |
| Multi-Mac Repo Profiles And Secure Sync | `DEFERRED` | 15% | 5% | `NOT_AUTHORIZED` |
| Zeabur Cloud Admin, API, And Configuration Management | `DEFERRED` | 20% | 10% | `NOT_AUTHORIZED` |
| Observability, Data Detection, And Alerting | `DEFERRED` | 20% | 10% | `NOT_AUTHORIZED` |
| Token Savings Evidence Cycle | `ACTIVE` | 90% | 35% | `AUTHORIZED` |
| Docs Consolidation And Module Map | `COMPLETE` | 98% | 80% | `AUTHORIZED` |
| MCP Classifier And Connector Diagnosis | `BLOCKED` | 100% | 40% | `NOT_AUTHORIZED` |
| Deferred And Not-Included Capabilities | `COMPLETE` | 100% | 0% | `NOT_APPLICABLE` |

## Module details

### 1. Read-only Filesystem MCP

- `status: BLOCKED`
- `authorized_scope_definition: readonly filesystem MCP runtime and safety boundary`
- `authorized_scope_progress: 94%`
- `productization_progress: 55%`
- `implementation_authorization: PARTIALLY_AUTHORIZED`
- `completed_capabilities:`
  - `list_dir`, `read_file`, and `search_text` exist
  - Current reader acceleration adds bounded `read_file` projections and the
  additive `read_files` batch tool; the public readonly surface is now 17 tools.
  - single-root and multi-root behavior exist
  - alias validation, path safety, readonly enforcement, and MCP HTTP/status
    surface exist
  - device-local repo mapping and explicit local approval declarations exist
  - mapping freshness and fingerprint verification exist
  - startup-only approved-root activation exists
  - explicit-root and fallback precedence are preserved
  - malformed source duplicates fail closed; eligible activation conflicts are
    proposal-isolated without stale or unapproved metadata blocking valid roots
- `remaining_gaps:`
  - healthy UTF-8 text files may still be rejected as `binary_file`
  - classifier hardening and regression protection remain incomplete
- `evidence:`
  - `docs/PROJECT_CONTEXT.md`
  - `docs/MODULE_MAP.md`
  - `docs/local-approval-and-startup-root-activation-control-contract.md`
  - `docs/local-approval-root-merge-staleness-failure-matrix.md`
  - `src/index.ts`, `src/config.ts`, `src/deviceRepoMappings.ts`
  - `src/localRootApprovals.ts`, `src/startupRootActivation.ts`, `src/policy.ts`
  - `src/tools/*`
  - `tests/multiRoot.test.ts`, `tests/config.test.ts`, `tests/status.test.ts`
  - `tests/deviceRepoMappings.test.ts`, `tests/localRootApprovals.test.ts`
  - `tests/startupRootActivation.test.ts`
- `next_milestone: open a separate classifier diagnosis-and-fix lane if the defect materially affects use`
- `blocked_by:`
  - `blocker_type: PRODUCT_CAPABILITY_DEFECT`
  - `blocker_owner: connector / MCP implementation lane`
  - `unblock_condition: healthy UTF-8 files are consistently readable and covered by regression tests`
- `last_updated: 2026-07-11`

### 2. Orchestrator Run And Artifact Foundation

- `status: COMPLETE`
- `authorized_scope_definition: run creation, artifact layout, CLI foundation, and chain-level artifact lifecycle`
- `authorized_scope_progress: 100%`
- `productization_progress: 80%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - run creation and artifact bootstrap exist
  - CLI entrypoints and run artifact lifecycle exist
- `remaining_gaps:`
  - broader productization still depends on downstream module maturity
- `evidence:`
  - `src/orchestrator/runArtifacts.ts`
  - `src/orchestrator/cli.ts`
  - `tests/orchestrator.runArtifacts.test.ts`
  - `tests/orchestrator.cli.test.ts`
- `next_milestone: preserve current artifact contract while future product modules expand around it`
- `blocked_by: none`
- `last_updated: 2026-07-10`

### 3. Review, Decision, And Handoff Pipeline

- `status: COMPLETE`
- `authorized_scope_definition: review request/import, decision normalization, handoff routing, handoff consumption, and Codex handoff compilation`
- `authorized_scope_progress: 100%`
- `productization_progress: 85%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - review request, review import, decision normalize, handoff route, handoff consume, and Codex handoff compiler exist
  - unsupported-state behavior is fail-closed by design intent
- `remaining_gaps:`
  - the existing quality-evidence overlay is not yet integrated into the
    current handoff artifact flow
  - the five-record, ten-record, and comparative reviews remain pending
- `evidence:`
  - `src/orchestrator/reviewRequest.ts`
  - `src/orchestrator/reviewImport.ts`
  - `src/orchestrator/decisionNormalize.ts`
  - `src/orchestrator/handoffRouter.ts`
  - `src/orchestrator/handoffConsumer.ts`
  - `src/orchestrator/codexHandoffCompiler.ts`
  - corresponding `tests/orchestrator.*.test.ts`
- `next_milestone: keep handoff and review boundaries stable while future evaluation layers are specified`
- `blocked_by: none`
- `last_updated: 2026-07-10`

### 4. Artifact Verification And Traceability

- `status: COMPLETE`
- `authorized_scope_definition: artifact verification, cross-artifact consistency, final-report traceability, evidence-only boundary, and readonly decision-debt visibility`
- `authorized_scope_progress: 96%`
- `productization_progress: 70%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - artifact verification tooling exists
  - final-report traceability and evidence-only boundary are documented
- `remaining_gaps:`
  - broader product-level visibility depends on future admin and detection layers
- `evidence:`
  - `src/orchestrator/artifactVerification.ts`
  - `tests/orchestrator.artifactVerification.test.ts`
  - `docs/orchestrator-governance.md`
- `next_milestone: preserve evidence-only semantics as future metrics and admin modules expand`
- `blocked_by: none`
- `last_updated: 2026-07-10`

### 5. Execution Boundary And Governance

- `status: COMPLETE`
- `authorized_scope_definition: execution gate, human approval boundary, execution-prep handoff, execution-mode selector, combined execution policy, and allowed-file declarations`
- `authorized_scope_progress: 98%`
- `productization_progress: 65%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - execution gate tooling exists
  - human approval and evidence-only boundaries are documented
  - allowed-files governance is established
- `remaining_gaps:`
  - live repository enforcement remains outside current PlanLoopMCP authority
- `evidence:`
  - `src/orchestrator/executionGate.ts`
  - `src/orchestrator/executionModeSelector.ts`
  - `tests/orchestrator.executionGate.test.ts`
  - `tests/orchestrator.executionModeSelector.test.ts`
  - `docs/combined-execution-batch-policy.md`
- `next_milestone: maintain current governance boundary while new product modules remain docs-only`
- `blocked_by: none`
- `last_updated: 2026-07-10`

PlanLoopMCP is not an autonomous executor. Live repository enforcement remains
outside current PlanLoopMCP authority.

### 6. Cross-Repo Acceleration

- `status: COMPLETE`
- `authorized_scope_definition: cross-repo candidate pack, execution router plan, repo adapter profile, pattern library, feedback intake, and reusable execution patterns`
- `authorized_scope_progress: 95%`
- `productization_progress: 55%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - cross-repo planning and candidate-pack tooling exist
  - repo adapter profile and pattern library tooling exist
  - execution feedback intake exists
- `remaining_gaps:`
  - quality comparison baseline remains incomplete
  - broader commercial-scale adaptation remains future work
- `evidence:`
  - `src/orchestrator/crossRepoAccelerationCandidatePack.ts`
  - `src/orchestrator/crossRepoExecutionRouterPlan.ts`
  - `src/orchestrator/repoAdapterProfile.ts`
  - `src/orchestrator/patternLibrary.ts`
  - `src/orchestrator/executionFeedbackIntake.ts`
  - corresponding tests
  - `docs/cross-repo-acceleration.md`
- `next_milestone: connect evidence collection to quality evaluation without changing routing authority`
- `blocked_by: none`
- `last_updated: 2026-07-10`

### 7. Agent Acceleration Quality And Evaluation

- `status: ACTIVE`
- `authorized_scope_definition: maintain canonical quality contracts and collect forward-only evidence without claiming success from efficiency alone`
- `authorized_scope_progress: 25%`
- `productization_progress: 20%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - token-savings evidence contract exists
  - canonical quality evaluation contract exists
  - forward-only quality-evidence adoption protocol exists
  - bounded fixture-pack specification exists
- `remaining_gaps:`
  - insufficient `INCLUDED FINAL` records
  - five-record adoption review has not been reached
  - ten-record bounded review has not been reached
  - initial fixtures remain `DRAFT` and no frozen comparator set exists
  - no benchmark runner, paired comparative execution, or automated scoring is authorized
  - no comparative no-regression claim is authorized
- `evidence:`
  - `docs/token-savings-evidence-layer.md`
  - `docs/agent-acceleration-quality-evaluation-contract.md`
  - `docs/agent-acceleration-quality-evidence-adoption.md`
  - `docs/agent-acceleration-bounded-fixture-pack.md`
- `next_milestone: collect forward-only eligible evidence in legitimate production lanes and review it at the declared thresholds`
- `blocked_by: none`
- `last_updated: 2026-07-11`

Required principle:

- PlanLoopMCP must not claim acceleration success solely from lower token usage
  or shorter elapsed time
- no production-quality claim may be made until the required `INCLUDED FINAL`
  evidence, threshold reviews, comparator prerequisites, and hard guards under
  the existing contracts are satisfied

Metric formulas, eligibility classes, hard guards, comparator semantics, and
observation windows remain owned by the canonical quality documents rather
than being redefined in this roadmap.

### 8. Review Pack And Repo Visibility

- `status: COMPLETE`
- `authorized_scope_definition: review-pack export, repo visibility pack, safe packaging, local-sensitive-path exclusions, and review artifact portability`
- `authorized_scope_progress: 98%`
- `productization_progress: 75%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - review-pack export exists
  - repo visibility pack exists
  - packaging is bounded around safe review artifacts
- `remaining_gaps:`
  - future product packaging must remain distinct from current review packaging
- `evidence:`
  - `src/orchestrator/reviewPackExport.ts`
  - `src/orchestrator/repoVisibilityPack.ts`
  - corresponding tests
- `next_milestone: preserve safe export boundary while future admin surfaces expand visibility`
- `blocked_by: none`
- `last_updated: 2026-07-10`

### 9. Level 0 Console

- `status: COMPLETE`
- `authorized_scope_definition: localhost-only readonly console surface and status display`
- `authorized_scope_progress: 100%`
- `productization_progress: 70%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - Level 0 readonly console exists
  - status display and readonly UX exist at local scope
- `remaining_gaps:`
  - future app and admin surfaces remain separate product layers
- `evidence:`
  - `docs/level0-readonly-console-closure-evidence.md`
  - `src/status.ts`
  - `src/index.ts`
- `next_milestone: keep Level 0 readonly and non-authorizing`
- `blocked_by: none`
- `last_updated: 2026-07-10`

### 10. Level 1 Readonly Viewer

- `status: COMPLETE`
- `authorized_scope_definition: readonly run, gate, artifact, evidence, and decision-debt viewing`
- `authorized_scope_progress: 100%`
- `productization_progress: 65%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - Level 1 readonly viewer exists
  - runs, run detail, gates, artifacts, and evidence viewing exist
- `remaining_gaps:`
  - it remains readonly and non-authorizing
- `evidence:`
  - `src/console/level1ReadonlyViewer.ts`
  - `tests/level1ReadonlyViewer.test.ts`
  - `docs/level1-protected-internal-operator-surface.md`
- `next_milestone: preserve readonly-only semantics while future admin layers are specified separately`
- `blocked_by: none`
- `last_updated: 2026-07-10`

### 11. MCP Control Center V1 Architecture

- `status: COMPLETE`
- `authorized_scope_definition: docs-only boundary and security architecture`
- `authorized_scope_progress: 100%`
- `productization_progress: 15%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - accepted architecture exists for a SwiftUI macOS app, local Node.js/TypeScript runtime, Cloudflare Tunnel reachability layer, and Zeabur-hosted admin/API platform
  - metadata-only cloud boundary is defined
  - connector token, device/workspace binding, heartbeat summary, and audit event storage are accepted at architecture level
- `remaining_gaps:`
  - implementation not authorized
  - deployment not present
  - schema not implemented
  - macOS app not implemented
- `evidence:`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
- `next_milestone: preserve architecture acceptance while future implementation remains separately gated`
- `blocked_by: none`
- `last_updated: 2026-07-10`

### 12. macOS Desktop App And DMG Distribution

- `status: DEFERRED`
- `authorized_scope_definition: future desktop app, installer, signing, notarization, lifecycle, and compatibility design`
- `authorized_scope_progress: 0%`
- `productization_progress: 5%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - desktop runtime and packaging architecture exists
  - DMG signing, notarization, update, and lifecycle matrix exists
- `remaining_gaps:`
  - no SwiftUI app implementation
  - no `.app` build or `.dmg` flow
  - no Developer ID signing, notarization, stapling, or Gatekeeper verification
  - no upgrade, rollback, uninstall, diagnostics-export, or runtime-bundling implementation
- `evidence:`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
  - `docs/macos-desktop-app-runtime-packaging-architecture.md`
  - `docs/macos-dmg-signing-notarization-update-lifecycle-matrix.md`
- `next_milestone: review the existing architecture before separately authorizing any bounded SwiftUI or packaging implementation`
- `blocked_by: none`
- `last_updated: 2026-07-11`

Required future acceptance:

- clean Mac can install through DMG
- Gatekeeper accepts app
- app launches without Terminal
- local runtime can start
- selected folder remains local
- secrets are stored in Keychain
- uninstall and upgrade are documented
- app version and runtime version compatibility are visible

### 13. Account, Workspace, And Device Identity

- `status: DEFERRED`
- `authorized_scope_definition: architecture-level identity, membership, device, and binding concepts without implementation authorization`
- `authorized_scope_progress: 25%`
- `productization_progress: 10%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - account, device, workspace, and metadata-only cloud boundary are accepted at architecture level
  - device/workspace binding is accepted at architecture level
  - Zeabur identity, schema, API, authorization, and data-boundary architecture documents exist
- `remaining_gaps:`
  - no implemented account schema
  - no invitations or memberships
  - no device enrollment or revocation system
  - no account isolation implementation
- `evidence:`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
  - `docs/zeabur-cloud-identity-rbac-schema-api-architecture.md`
  - `docs/zeabur-cloud-authorization-and-data-boundary-matrix.md`
- `next_milestone: preserve the metadata boundary and separately authorize any identity schema or API implementation`
- `blocked_by: none`
- `last_updated: 2026-07-11`

Required future entities:

- `User`
- `Organization`
- `Workspace`
- `Membership`
- `Invitation`
- `Device`
- `DeviceEnrollment`
- `DeviceWorkspaceBinding`
- `DeviceVersion`

Prohibited assumptions:

- sharing ChatGPT cookies
- sharing browser sessions
- storing raw third-party credentials
- assuming one account equals one Mac
- assuming one local path works across all Macs

### 14. RBAC And Permission Governance

- `status: DEFERRED`
- `authorized_scope_definition: future permission model and role governance only`
- `authorized_scope_progress: 15%`
- `productization_progress: 5%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - role and permission boundary need is explicitly recognized
  - operator/admin boundary docs exist
  - Zeabur identity/RBAC architecture and authorization boundary matrix exist
- `remaining_gaps:`
  - no implemented role model
  - no implemented RBAC enforcement, executable permission middleware, or
    production authorization system
  - no audit-backed privileged mutation flow
- `evidence:`
  - `docs/operator-admin-spec.md`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
  - `docs/zeabur-cloud-identity-rbac-schema-api-architecture.md`
  - `docs/zeabur-cloud-authorization-and-data-boundary-matrix.md`
- `next_milestone: review the existing RBAC architecture before separately authorizing privileged enforcement implementation`
- `blocked_by: none`
- `last_updated: 2026-07-11`

Initial role model for future design candidates only:

- `platform_admin`
- `workspace_owner`
- `workspace_admin`
- `operator`
- `reviewer`
- `device_service`

Required permission domains:

- accounts and invitations
- memberships and role assignments
- workspaces
- devices
- repo profiles
- folder-source metadata
- connector-token issue/revoke
- audit viewing
- telemetry viewing
- detection-rule management
- configuration revision management

Every privileged mutation must later require:

- authorization check
- audit event
- before/after safe summary
- actor identity
- workspace scope
- fail-closed denial

### 15. Multi-Mac Repo Profiles And Secure Sync

- `status: DEFERRED`
- `authorized_scope_definition: future logical repo identity, per-device mapping, revisioned profile sync, and secure metadata boundary`
- `authorized_scope_progress: 15%`
- `productization_progress: 5%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - multi-root runtime exists
  - root alias validation exists
  - repo adapter profiles and cross-repo planning exist
  - device-local repo mapping, local approval validation, and startup-only activation exist
  - secure-sync contract and device-local mapping conflict matrix exist
- `remaining_gaps:`
  - no cloud sync
  - no device enrollment integration
  - no implemented configuration-sync/versioning runtime or
    conflict-resolution engine
  - no cross-device revision or secure-sync runtime
  - no multi-account isolation implementation
- `evidence:`
  - `docs/PROJECT_CONTEXT.md`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
  - `docs/cross-repo-acceleration.md`
  - `docs/multi-mac-repo-profile-secure-sync-contract.md`
  - `docs/multi-mac-device-local-mapping-conflict-matrix.md`
  - `docs/local-approval-and-startup-root-activation-control-contract.md`
  - `src/orchestrator/repoAdapterProfile.ts`
  - `src/deviceRepoMappings.ts`, `src/localRootApprovals.ts`, `src/startupRootActivation.ts`
- `next_milestone: preserve device-local mapping reality and separately authorize any cross-device sync implementation`
- `blocked_by: none`
- `last_updated: 2026-07-11`

Required future entities:

- `RepoProfile`
- `RepoProfileRevision`
- `DeviceRepoMapping`
- `FolderSource`
- `WorkspaceRepoAssignment`
- `ConfigSyncCursor`
- `ConfigConflict`

Cloud may store:

- logical repo ID
- alias
- display name
- path hash
- profile revision
- device mapping status
- redacted configuration metadata

Cloud must not store:

- true absolute local path
- local file content
- raw repository contents
- raw credentials
- raw connector tokens

True local paths remain device-local.

### 16. Zeabur Cloud Admin, API, And Configuration Management

- `status: DEFERRED`
- `authorized_scope_definition: future Zeabur-hosted admin/API/platform architecture only`
- `authorized_scope_progress: 20%`
- `productization_progress: 10%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - target architecture is accepted at docs level
  - admin/API/backend domain need is explicitly recognized
  - identity/RBAC/schema/API architecture exists
  - authorization and data-boundary matrix exists
- `remaining_gaps:`
  - no deployed admin UI
  - no implemented API routes
  - no Postgres or Prisma schema implementation
  - no config publish/rollback implementation
- `evidence:`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
  - `docs/operator-admin-spec.md`
  - `docs/zeabur-cloud-identity-rbac-schema-api-architecture.md`
  - `docs/zeabur-cloud-authorization-and-data-boundary-matrix.md`
- `next_milestone: review the existing architecture and separately authorize bounded cloud implementation work`
- `blocked_by: none`
- `last_updated: 2026-07-11`

Future routes are design targets only:

- `/login`
- `/admin/workspaces`
- `/admin/workspaces/:id`
- `/admin/users`
- `/admin/devices`
- `/admin/devices/:id`
- `/admin/repo-profiles`
- `/admin/tokens`
- `/admin/audit`
- `/admin/telemetry`
- `/admin/detections`
- `/admin/settings`

### 17. Observability, Data Detection, And Alerting

- `status: DEFERRED`
- `authorized_scope_definition: future heartbeat, audit, telemetry, quality, security, and detection visibility contract only`
- `authorized_scope_progress: 20%`
- `productization_progress: 10%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - audit-log contract exists
  - heartbeat summary is accepted in Control Center architecture
  - token-savings metrics contract exists
  - status and verification artifacts exist
  - observability/data-detection contract and alert-state matrix exist
- `remaining_gaps:`
  - no implemented detection engine
  - no implemented alert-lifecycle engine, persistence layer, or notification
    delivery
  - no approved rolling quality baseline
- `evidence:`
  - `docs/audit-log-contract.md`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
  - `docs/token-savings-evidence-layer.md`
  - `docs/observability-data-detection-and-alerting-contract.md`
  - `docs/observability-signal-detection-alert-state-matrix.md`
- `next_milestone: review the existing contract before separately authorizing detection-engine or alerting implementation`
- `blocked_by: none`
- `last_updated: 2026-07-11`

Required future detection domains:

- availability detection
- security detection
- configuration drift detection
- MCP quality detection
- agent quality detection
- usage and capacity detection

Required future event entities:

- `RuntimeHeartbeat`
- `TunnelStatusEvent`
- `ConnectorRequestEvent`
- `AuthorizationEvent`
- `AuditEvent`
- `MetricEvent`
- `DetectionRule`
- `DetectionEvent`
- `AlertInstance`
- `NotificationDelivery`

Do not store:

- absolute local paths
- local file content
- raw token
- raw secrets
- full filesystem listings
- unredacted connector payloads

### 18. Token Savings Evidence Cycle

- `status: ACTIVE`
- `authorized_scope_definition: docs contract, fail-soft calculator, and forward-only measurement adoption`
- `authorized_scope_progress: 90%`
- `productization_progress: 35%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - metrics contract implemented
  - calculator CLI implemented
  - forward-only measurement cycle adopted
  - one closed measurement sample recorded
- `remaining_gaps:`
  - evidence collection is still early
  - provisional review threshold has not yet been reached
  - multiplier review is not yet authorized
- `evidence:`
  - `docs/token-savings-evidence-layer.md`
  - `docs/orchestrator-walkthroughs.md`
  - `src/orchestrator/tokenSavings.ts`
  - `src/orchestrator/tokenSavingsCli.ts`
  - `tests/orchestrator.tokenSavings.test.ts`
  - `package.json` script `orchestrator:token-savings`
- `next_milestone: continue the first measurement cycle to 5 closed samples without backfilling old artifacts`
- `blocked_by: none`
- `last_updated: 2026-07-10`

Separate progress tracking:

- `technical_implementation_progress: 90%`
- `evidence_collection_progress: 10%`
- `metrics_contract: implemented`
- `calculator_cli: implemented`
- `closed_measurement_samples: 1`
- `provisional_review_threshold: 5`
- `first_cycle_target: 10`

Do not combine calculator completion and sample collection into one number.

### 19. Docs Consolidation And Module Map

- `status: COMPLETE`
- `authorized_scope_definition: repository doc consolidation, anchor-doc preservation, and progress/module-map separation`
- `authorized_scope_progress: 98%`
- `productization_progress: 80%`
- `implementation_authorization: AUTHORIZED`
- `completed_capabilities:`
  - docs consolidation mapping exists
  - canonical product-boundary, context, module-map, and roadmap roles are documented
  - roadmap and module-map separation is now explicit
- `remaining_gaps:`
  - roadmap growth must not reopen anchor-doc consolidation or overwrite anchor responsibilities
- `evidence:`
  - `docs/docs-consolidation-mapping.md`
  - `docs/planloop-product-boundary.md`
  - `docs/PROJECT_CONTEXT.md`
  - `docs/MODULE_MAP.md`
- `next_milestone: preserve anchor-doc boundaries while using PROJECT_ROADMAP for management progress only`
- `blocked_by: none`
- `last_updated: 2026-07-10`

Must preserve:

- `MODULE_MAP.md` remains structural
- `PROJECT_ROADMAP.md` remains progress-oriented
- `PROJECT_CONTEXT.md` remains stable current project context
- `planloop-product-boundary.md` remains the canonical product boundary
- roadmap does not reopen anchor-doc consolidation

### 20. MCP Classifier And Connector Diagnosis

- `status: BLOCKED`
- `authorized_scope_definition: repository-side diagnosis and root-cause isolation`
- `authorized_scope_progress: 100%`
- `productization_progress: 40%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - repository-side diagnosis and root-cause isolation are complete
  - healthy local document state has been distinguished from connector behavior
- `remaining_gaps:`
  - remediation is not yet authorized
  - no connector-side fix or regression coverage is implemented
- `evidence:`
  - formal diagnosis closeout `BLOCKED_BINARY_CLASSIFIER_MISMATCH`
  - local proof established valid UTF-8 text for affected docs
  - current runtime throws `binary_file` on rejected content paths in `src/policy.ts`
- `next_milestone: authorize a separate fix gate before any remediation work`
- `blocked_by:`
  - `blocker_type: REMEDIATION_NOT_YET_AUTHORIZED`
  - `blocker_owner: connector / MCP implementation lane`
  - `unblock_condition: separate fix gate is approved and executed`
- `last_updated: 2026-07-10`

Required facts:

- `formal_state: BLOCKED_BINARY_CLASSIFIER_MISMATCH`
- `repository_content_defect: no`
- `file_repair_required: no`
- `known_affected_docs: docs/MODULE_MAP.md, docs/PROJECT_CONTEXT.md`

Prohibited workaround:

- modifying healthy documents
- changing encoding without evidence
- rewriting docs to satisfy the faulty classifier

### 21. Deferred And Not-Included Capabilities

- `status: COMPLETE`
- `authorized_scope_definition: explicitly record deferred and excluded product areas so they do not silently distort current progress`
- `authorized_scope_progress: 100%`
- `productization_progress: 0%`
- `implementation_authorization: NOT_APPLICABLE`
- `completed_capabilities:`
  - deferred and not-included capabilities are explicitly separated from current authorized scope
- `remaining_gaps:`
  - future product decisions may reclassify some items, but no current implementation is implied
- `evidence:`
  - `docs/rc1-status.md`
  - `docs/PROJECT_CONTEXT.md`
  - `docs/operator-admin-spec.md`
- `next_milestone: keep exclusions explicit until a later scope decision changes them`
- `blocked_by: none`
- `last_updated: 2026-07-10`

Current deferred or not-included set:

- public SaaS launch
- billing
- subscriptions
- external customer tenancy
- enterprise fine-grained RBAC
- OAuth 2.1 production implementation
- remote reading of local file content
- remote runtime start/stop
- remote Git mutation
- autonomous executor
- CI governance
- rollback automation
- customer-facing control plane
- public marketplace distribution
- Windows desktop packaging
- mobile app

`DEFERRED` and `NOT_INCLUDED` do not count as current-roadmap failure.

## Active work

Current active roadmap work:

- preserve the completed PA-0 local uncommitted result pending separately
  authorized publication
- continue the token-savings first measurement cycle toward 5 closed samples
- collect forward-only quality evidence under the existing canonical contracts
- prepare PA-1 read-only review-first inventory without pre-authorizing implementation
- decide whether the classifier fix lane is materially required for current use

Current active modules:

- Agent Acceleration Quality And Evaluation
- Token Savings Evidence Cycle

Active work constraints:

- no implementation authorization is implied for Zeabur, RBAC, macOS app, DMG,
  or observability work
- no mega-batch should mix cloud identity, app packaging, monitoring, and MCP
  runtime repair in one execution lane

## Blocked work

Current blocked modules:

- Read-only Filesystem MCP
- MCP Classifier And Connector Diagnosis

Blocked-work interpretation:

- the product capability is blocked because a real classifier defect affects
  healthy text readability
- the diagnosis scope is complete, but remediation is still blocked because no
  fix gate has been authorized

Required current blocker ownership:

- `connector / MCP implementation lane`

Current prohibited response:

- do not modify healthy repository documents to satisfy the faulty classifier

## Deferred and not-included capabilities

Deferred for future product planning:

- macOS app implementation
- DMG signing, notarization, and lifecycle packaging
- account, workspace, membership, and device identity implementation
- RBAC and permission enforcement
- multi-Mac repo-profile sync and conflict handling
- Zeabur admin, API, Postgres, and Prisma implementation
- observability, detection, and alerting implementation
- production hardening decisions such as OAuth 2.1, SLOs, retention, compliance,
  release channels, and support operations

Not included in the current roadmap execution scope:

- public SaaS launch
- billing and subscriptions
- external customer tenancy
- remote local-content reading
- remote runtime start/stop
- remote Git mutation
- autonomous execution
- public marketplace distribution
- Windows desktop packaging
- mobile app

These deferred and not-included capabilities remain outside current execution
authorization and do not reduce authorized-scope completion for already scoped
modules.

## PLANLOOP_PLANNING_ACCELERATION workstream

This namespaced workstream is separate from Product Phases A-I and from the
quality contract's own Phase 1-3 terminology.

### Global PA stage entry rule

Before implementation in any PA stage:

1. validate current repository truth
2. verify graph freshness, project provenance, and indexed commit when available
3. inspect graph-backed owner candidates
4. directly confirm current source implementations
5. identify current regression tests
6. identify canonical contracts and existing artifacts
7. separate authority owners from visibility consumers
8. identify duplicate or obsolete logic
9. classify `REUSE`, `EXTEND`, `INTEGRATE`, `REMOVE`, or `ADD`
10. define only the actual missing delta
11. confirm exact allowed files and required verification
12. confirm compatibility with the canonical product boundary

Graph evidence accelerates inventory but cannot replace direct source, test,
contract, or live repository confirmation.

### PA stage posture

- `PA-0 DOCUMENTATION_REALITY_ALIGNMENT`
  - status: `COMPLETED_LOCAL_UNCOMMITTED`
  - formal state: `PA_0_DOCUMENTATION_REALITY_ALIGNMENT_COMPLETED_LOCAL_UNCOMMITTED`
  - posture: `ALIGN_DOCUMENTATION_WITH_EXISTING_REALITY`
- `PA-1 EXISTING_GIT_OBSERVATION_CONSOLIDATION_INVENTORY`
  - posture: `INVENTORY_AND_CONSOLIDATE_EXISTING_GIT_OBSERVATION`
  - mode: `READ_ONLY_REVIEW_FIRST`
  - implementation pre-authorized: no
- `PA-2 SAFE_VERIFICATION_RUNNER`
  - posture: `ADD_BOUNDED_VERIFICATION_RUNNER_AFTER_INVENTORY`
- `PA-3 REPO_KNOWLEDGE_AND_AUTHORITY_OVERLAY`
  - posture: `REUSE_GRAPH_AND_ADD_THIN_AUTHORITY_OVERLAY_ONLY`
- `PA-4 PLANNING_GOVERNANCE_EXTENSION`
  - posture: `EXTEND_EXISTING_PLANNING_GOVERNANCE`
- `PA-5 WORK_STATE_AND_FINDINGS_INTEGRATION`
  - posture: `REUSE_ORCHESTRATOR_STATE_AND_ADD_MISSING_OVERLAYS`
- `PA-6 PROMPT_EVIDENCE_AND_DRIFT_AUTOMATION`
  - posture: `EXTEND_EXISTING_HANDOFF_AND_EVIDENCE_PIPELINE`
- `PA-7 IDE_INTERFACE_INVENTORY`
  - posture: `OPTIONAL_IDE_INTERFACE_INVENTORY`
- `PA-8 PRODUCTION_QUALITY_EVIDENCE_REVIEW`
  - posture: `FORWARD_ONLY_PRODUCTION_QUALITY_EVIDENCE_REVIEW`
  - apply the evidence overlay only to legitimate production lanes
  - do not create artificial sample lanes, backfill history, pre-count
    candidates, or claim quality preservation without required evidence

### PA-1 required inventory

- command allowlist equivalence
- explicit root versus `process.cwd()` semantics
- clean state versus command failure
- hardcoded `origin/main` and missing-origin behavior
- non-main default branch, detached `HEAD`, and unborn branch
- non-Git directory and unavailable Git executable
- nonzero exit with empty stdout
- timeout behavior, output bounds, and stderr redaction
- root/path validation and working-directory containment
- snapshot freshness

PA-1 must complete this inventory and select a canonical owner before any
shared collector, normalized snapshot, or public MCP surface implementation is
proposed.

### Quality evidence baseline

- `collection_mode: FORWARD_ONLY`
- `historical_backfill: PROHIBITED`
- `canonical_authorities:`
  - `docs/agent-acceleration-quality-evaluation-contract.md`
  - `docs/agent-acceleration-quality-evidence-adoption.md`
  - `docs/agent-acceleration-bounded-fixture-pack.md`
- `adoption_review_threshold: 5_INCLUDED_FINAL_RECORDS`
- `first_bounded_review_threshold: 10_INCLUDED_FINAL_RECORDS`
- `candidate_repositories:`
  - `PlanLoopMCP`
  - `點了沒桌控`
  - `POS`
  - `EatWhat`
  - `FoodTruck`
- `candidate_is_precounted_sample: no`
- `artificial_sample_lane: prohibited`
- `quality_preservation_proven: no`

Operational gaps remain insufficient `INCLUDED FINAL` records and unreached
five- and ten-record reviews. Comparative gaps remain `DRAFT` fixtures, no
frozen comparator set, no authorized benchmark runner, no valid paired
comparison, and no authorized no-regression claim.

## Product-phase summary

### Phase A — Existing Local Governance Foundation

Includes:

- readonly MCP
- orchestrator
- review and handoff pipeline
- execution boundaries
- readonly consoles
- review packs

Current state:

- `MOSTLY COMPLETE`

### Phase B — Acceleration Quality And Evidence

Includes:

- token-savings sample cycle
- existing canonical quality rubric and forward-only adoption protocol
- bounded fixture-pack specification whose initial fixtures remain `DRAFT`
- first-pass and rework metrics
- future comparative no-quality-regression review when valid evidence exists

Exit condition:

- adoption review at 5 `INCLUDED FINAL` records
- first bounded review at 10 `INCLUDED FINAL` records
- frozen comparator set and valid paired evidence before comparative claims

### Phase C — Local Runtime And Classifier Hardening

Includes:

- connector classifier diagnosis
- strict UTF-8 handling
- binary detection fix
- regression fixtures
- MCP protocol hardening

Exit condition:

- healthy UTF-8 Markdown reads correctly
- regression tests cover affected cases

### Phase D — Cloud Identity And Data Architecture

Preserves existing Control Center phase:

- `P1: Cloud Account + Device Binding`

Includes:

- account schema
- workspace schema
- membership
- device enrollment
- connector token model
- audit schema
- heartbeat schema
- Zeabur deployment architecture

Exit condition:

- schema and API contracts reviewed
- cloud metadata boundary verified
- no local path or file content stored

### Phase E — macOS App Alpha

Preserves existing Control Center foundation:

- `P0: Local Runtime + Tunnel MVP`

Includes:

- SwiftUI app
- local runtime control
- folder selection
- workspace switching
- Keychain
- diagnostics
- tunnel status

Exit condition:

- non-technical internal user can configure readonly access without Terminal

### Phase F — Internal DMG Beta

Preserves existing Control Center phase:

- `P2: Internal Installer Beta`

Includes:

- signed `.app`
- notarized DMG
- first-run flow
- update strategy
- uninstall
- diagnostics export

Exit condition:

- clean internal Mac installs and operates successfully

### Phase G — Multi-Account, Multi-Mac, Multi-Repo

Includes:

- RBAC
- invitations
- device revocation
- repo profiles
- device-local path mappings
- secure metadata sync
- conflict handling
- configuration revisions

Exit condition:

- same workspace works across multiple Macs without sharing raw paths or secrets

### Phase H — Zeabur Admin And Detection Beta

Includes:

- admin UI
- audit
- heartbeat
- telemetry
- detection events
- alert states
- version visibility
- config drift visibility

Exit condition:

- internal admin can identify offline, mismatched, unsafe, or outdated devices
  without accessing local file content

### Phase I — Production Hardening

Includes future decisions for:

- OAuth 2.1
- production RBAC
- SLOs
- retention policy
- compliance
- support operations
- release channels
- customer isolation
- commercial terms

This phase is deferred and not authorized.

## Next milestone ordering

Ordered next milestones:

1. separately authorize publication of the completed PA-0 local uncommitted result
2. continue token-savings first measurement cycle to 5 samples
3. collect forward-only quality evidence under the existing canonical contracts
4. perform PA-1 read-only Git observation inventory before proposing consolidation
5. open MCP Binary Classifier Diagnosis And Fix Lane only if the classifier issue materially affects use
6. review existing Zeabur/RBAC architecture before any bounded implementation gate
7. review existing observability contracts before any engine implementation gate
8. review existing macOS and Multi-Mac architectures before separate bounded implementation gates
9. authorize only the independently approved missing implementation deltas

Do not implement all cloud, Mac, account, and monitoring work in one
mega-batch.

Future gates to identify without authorizing:

- `PLANLOOP_PA_1_EXISTING_GIT_OBSERVATION_INVENTORY_GATE`
- `PLANLOOP_MCP_BINARY_CLASSIFIER_DIAGNOSIS_AND_FIX_GATE`
- `PLANLOOP_ZEABUR_CLOUD_IMPLEMENTATION_GATE`
- `PLANLOOP_OBSERVABILITY_IMPLEMENTATION_GATE`
- `PLANLOOP_MACOS_DESKTOP_APP_IMPLEMENTATION_GATE`
- `PLANLOOP_MULTI_MAC_SECURE_SYNC_IMPLEMENTATION_GATE`
- `PLANLOOP_INTERNAL_BETA_SECURITY_ACCEPTANCE_GATE`

## Roadmap update policy

Update this roadmap only when at least one of the following occurs:

- a module lane formally closes
- a module becomes formally blocked
- a blocker is removed
- verified implementation or tests materially change completion
- an explicit scope decision changes module boundaries
- a measurement threshold is reached

Do not adjust percentages based only on informal conversation.

Every future roadmap update should record:

- changed module
- previous status or percentage
- new status or percentage
- evidence reference
- reason
- update date

Update-policy guardrails:

- do not let this roadmap replace closeout evidence
- do not let architecture acceptance be described as deployment
- do not let management percentages drift into runtime or contractual claims
- do not reopen anchor-doc authority while editing roadmap progress

## PA-1 shared readonly Git observation implementation closeout

```yaml
workstream: PLANLOOP_PLANNING_ACCELERATION
stage: PA-1_SHARED_READONLY_GIT_OBSERVATION_IMPLEMENTATION
status: IMPLEMENTED_VERIFIED_LOCAL_UNCOMMITTED

implemented:
  canonical_observation_owner:
    - src/orchestrator/readonlyGitObservation.ts
  canonical_projection_owner:
    - src/orchestrator/readonlyGitMarkdownProjection.ts
  exporter_integrations:
    - src/orchestrator/repoVisibilityPack.ts
    - src/orchestrator/reviewPackExport.ts
  explicit_review_pack_root: YES
  exporter_local_Git_collectors_remaining: NO

interface_boundary:
  public_MCP_Git_tool_added: NO
  public_MCP_tool_surface_changed: NO
  Git_mutation: NO
  fetch: NO
  stage: NO
  commit: NO
  push: NO

pathname_boundary:
  canonical_identity: RAW_BYTES_IN_NORMALIZED_SNAPSHOT
  Markdown_projection_authoritative: NO

verification:
  npm_run_check: PASS
  npm_test: 228_OF_228_PASS
  git_diff_check: PASS
  staged_files: NONE

publication:
  local_result: UNCOMMITTED
  commit_authorized: NO
  push_authorized: NO
```

This closeout is an additive PA-1 implementation record. It preserves the
pre-existing PA-0 worktree baseline and does not reattribute PA-0 hunks to
PA-1. Roadmap management percentages were not recalculated by this update.

## External companion repository status: PlanLoopExtension

```yaml
repository: SaiHoninbo/PlanLoopExtension
branch: main
commit: 2545bc2f16dd3f55a54f012c0ade1c00632b193e
status: PLANLOOP_EXTENSION_GATE_2_SAFE_COLLAPSE_CLOSED_REMOTE_ALIGNED

qualification:
  implementation: COMPLETE
  build: PASS
  typescript: PASS
  unit: PASS_12_FILES_31_TESTS
  e2e: PASS
  manual_system_chrome_qa: PASS
  synthetic_benchmark: PASS
  measured_blocks: 20
  measured_trials: 80
  invalid_measured: 0
  positive_blocks: 20_OF_20

claim_boundary:
  evidence_scope: DETERMINISTIC_SYNTHETIC_FIXTURE
  production_improvement_claim: false
  statistical_significance_claim: false
  causal_collapse_only_claim: false
```

This status closes the Extension Gate 2 safe-collapse lane. It does not advance
PlanLoopMCP Agent Acceleration Quality And Evaluation, token-savings evidence,
or local Codex MCP bridge readiness.

## Local Reader LR0 scope decision

```yaml
workstream: PLANLOOP_LOCAL_READER
status: ACTIVE
stage: LR0_BOUNDARY_AND_CONTRACTS
state: PASS_CLOSED_DOCS_ONLY
implementation_authorization: NOT_AUTHORIZED
canonical_repo: /Users/md/Antigravity MD/PlanLoopMCP
existing_runtime_source_moved: false
second_filesystem_policy_created: false
B1_dependency: false
tunnel_is_authorization_boundary: false
cloud_metadata_only: true
remote_dynamic_root_expansion: false
hot_root_reload: false
```

This is an additive productization scope decision. Existing management
percentages are not recalculated. The existing `macOS Desktop App And DMG
Distribution` row remains deferred for formal distribution work; Local Reader
LR0 records the staged entry boundary and does not claim app or DMG
implementation.

### Local Reader staged milestones

1. `LR0`: product boundary, threat model, tunnel authentication, device
   enrollment, local root approval, and packaging contracts.
2. `LR1`: single-Mac SwiftUI/local-runtime capability; no tunnel, cloud, DMG,
   signing, or B1 dependency.
3. `LR1.5`: reproducible local bundle and unsigned/ad-hoc install smoke.
4. `LR2`: Developer ID signing, notarization, DMG, and clean-Mac install.
5. `LR3`: authenticated remote readonly access, device/workspace binding,
   remote revoke, and two-Mac acceptance.

LR1 local revoke is distinct from LR3 remote device revoke. LR1 stops the
managed local runtime and requires approval revalidation at next start. LR3
remote revoke denies new connector requests and invalidates remote access.

No Local Reader milestone authorizes write tools, shell execution, Codex
profile switching, remote root expansion, hot root reload, or cloud storage of
absolute paths or file content.

Next cross-component work remains gated in this order:

1. Local Codex MCP bridge boundary review.
2. Disposable fixture capability proof.
3. Three-component integration contract.
4. Minimal local integration adapter.
5. End-to-end disposable repository proof.
6. Clean-machine onboarding and release productization.

## PLANLOOP_PRODUCT_CLOSURE_V1 working-tree checkpoint

This checkpoint records the implementation source at its pre-commit snapshot
and the resulting local commit/worktree state. It is a management progress
record, not proof of runtime behavior, deployment, or live product closure.
Remaining dirty source and test states must be revalidated when the baseline
moves.

```yaml
goal: PLANLOOP_PRODUCT_CLOSURE_V1
status: IN_PROGRESS_LOCAL_COMMITTED_WITH_REMAINING_DIRTY_PATHS
updated_at: 2026-09-28
source_snapshot_before_commit:
  branch: main
  head: 90cfd677300f91fbbfb3841cbfffc6c597e5af0a
  origin_main: 90cfd677300f91fbbfb3841cbfffc6c597e5af0a
  alignment_at_snapshot: EQUAL
  dirty_paths_at_snapshot: 33
  staged_paths_at_snapshot: 0
  live_remote_revalidated: false
  preexisting_protected_dirty_paths_preserved: 6
  preexisting_c1_d1_d4_dirty_paths: 6
  current_goal_candidate_paths_committed: 21

local_commit_and_worktree_after_commit:
  local_commit_status: CREATED_NOT_PUSHED
  origin_main: 90cfd677300f91fbbfb3841cbfffc6c597e5af0a
  local_branch_ahead_of_origin_by: 1
  dirty_paths: 12
  staged_paths: 0
  protected_paths_remaining_unstaged: 6
  c1_d1_d4_paths_remaining_unstaged: 6

latest_pre_c2_c3_commit_readback:
  branch: main
  head: e46a119fbc383972269390474fa772531062c1ab
  origin_main: 90cfd677300f91fbbfb3841cbfffc6c597e5af0a
  origin_is_ancestor_of_head: true
  ahead_by: 1
  behind_by: 0
  dirty_paths: 18
  staged_paths: 0
  protected_preexisting_dirty_paths_preserved: 6
  unknown_donor_paths_preserved: 2
  preexisting_c1_d1_d4_paths_preserved_unstaged: 6
  current_review_owned_paths_unstaged: 4

c2_c3_custody_closeout:
  status: LOCAL_COMMIT_CREATED_NOT_PUSHED
  included_paths:
    - apps/cloud/src/app.ts
    - apps/cloud/src/claimEvidenceService.ts
    - apps/cloud/tests/semanticConvergenceService.test.ts
    - components/planloop-mcp/docs/PROJECT_ROADMAP.md
  verification:
    - apps/cloud/tests/semanticConvergenceService.test.ts: PASS_16
    - apps/cloud/run_check: PASS
    - git_diff_check: PASS
  protected_and_unknown_donor_paths_included: false
  preexisting_c1_d1_d4_paths_included: false
  push: NOT_DONE

architecture:
  top_level_goal_count: 1
  canonical_workstream_count: 4
  canonical_workstream_semantics: FIXED
  runtime_execution_lane_count: DYNAMIC
  target_execution_model: ONE_GOAL_DAG_PLUS_MAX_READY_PARALLELISM
  working_tree_execution_model: ONE_DYNAMIC_DAG_PLUS_EVENT_DRIVEN_MAX_READY_PLUS_SINGLE_WRITER
  scheduler_representation: BATCH_SHAPED
  runtime_proven: false

evidence_labels:
  accepted_design: DESIGN_REFINEMENT_ACCEPTED_BY_HUMAN
  source_and_tests: LOCAL_COMMIT_PLUS_REMAINING_WORKTREE
  local_commit: CREATED_NOT_PUSHED
  remote_canonical_alignment: NOT_ESTABLISHED
  live_product_closure: NOT_PROVEN

lane_a:
  p0_desktop_owner_bound_active_runtime:
    source: OPEN
    test: BOOTSTRAP_AND_AUTHORITY_GUARDS_PASS
    blocked_on:
      - owner_capability_invocation_contract_and_product_consumer
      - bundled_child_active_runtime_callsite
      - authenticated_desktop_to_cloud_runtime_transport
      - trusted_runtime_cloud_product_operations
    notes:
      - capability.hello_proves_protocol_support_only
      - startup_remains_construction_only
      - no_cloud_api_is_inferred_or_added_without_a_reusable_contract

lane_b:
  structural_graph_provider_v1:
    design: DESIGN_REFINEMENT_ACCEPTED_BY_HUMAN
    working_tree_source: PRESENT
    targeted_contract_tests: PASS
  codebase_memory_adapter: ABSENT
  web_pm_graph_visibility:
    status: BLOCKED
    reason: NO_VERIFIED_READONLY_SECOND_PROVIDER_TRANSPORT

lane_c:
  goal_claim_coverage:
    working_tree_source: PRESENT
    cloud_readback_wiring: PRESENT
    targeted_tests: PASS
  contradiction_search_proof:
    requirement_declaration_in_goal_contract_v2: PRESENT
    bounded_proof_contract: PRESENT
    evaluator: PRESENT
    cloud_persistence_and_product_readback: LOCAL_SOURCE_PRESENT
    product_path: POST_/v1/goals/:goalId/contradiction-searches/scan_AND_GET_/v1/goals/:goalId/claim-graph
    persistence_surface: EXISTING_EVIDENCE_ITEM_PROVENANCE_JSONB
    searched_surface: EXPLICIT_CONTRADICTS_EDGES_IN_ACTIVE_GOAL_CLAIM_GRAPH
    negative_result_ceiling: NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE
    targeted_tests: CURRENT_REVIEW_PASS_16
  governance_convergence:
    working_tree_projection: PRESENT
    cloud_goal_graph_readback_caller: LOCAL_SOURCE_PRESENT
    cloud_inputs:
      goal_claim_coverage: PRESENT
      contradiction_search_evaluations: PRESENT
      per_claim_engineering_reality_governance: ABSENT
      evidence_applicability: ABSENT
    projection_authority_can_grant_execution: false
    proven_until_per_claim_governance_and_applicability_feed: false

lane_d:
  intent_to_goal_v2:
    working_tree_production_wiring: PRESENT
    targeted_tests: PASS
  typed_execution_boundary:
    working_tree_contract: PRESENT
    production_caller: ABSENT
  goal_to_continuation_dag:
    working_tree_compiler: PRESENT
    targeted_tests: PRESENT
    production_caller: NO_PRODUCTION_CALLER_OBSERVED
  max_ready_scheduling:
    working_tree_event_driven_semantics: PRESENT
    targeted_tests: PASS
  evidence_reuse_to_work_elimination:
    working_tree_compiler_rule: PRESENT
    elimination_proof_requires_exact_obligation_and_claim_binding: PRESENT
    verification_evidence_relationship_and_latest_for_claim_required: PRESENT
    reusable_applicability_and_resolved_coverage_required: PRESENT
    stale_or_unresolved_evidence_keeps_verifier_lane: PRESENT
    production_compiler_caller: ABSENT
    live_applicability_feed: NOT_PROVEN
    real_work_elimination: NOT_PROVEN

cross_lane:
  certified_system_boundary:
    design: DESIGN_REFINEMENT_ACCEPTED_BY_HUMAN
    working_tree_derived_snapshot: PRESENT
    authority_store_or_runtime_materialization: ABSENT
    claim_upgrade_from_snapshot: FORBIDDEN

verification:
  evidence_kind: MIXED_PRIOR_AND_CURRENT_REVIEW_TARGETED_EXECUTION_RECORDS
  evidence_date: 2026-09-28
  current_review_independent_test_rerun: true
  current_review_rerun_scope:
    - packages/shared-contracts/tests/semanticConvergence.test.ts: PASS_23
    - apps/cloud/tests/engineeringIntentService.test.ts: PASS_12
    - apps/cloud/tests/semanticConvergenceService.test.ts: PASS_16
    - runtimes/codex-companion/tests/continuationEngine.test.ts: PASS_41
    - packages/shared-contracts/build: PASS
    - runtimes/codex-companion/build: PASS
    - apps/cloud/typecheck: PASS
    - git_diff_check: PASS
  prior_local_targeted_execution_record:
    shared_contracts_targeted_tests: PASS_42
    execution_companion_bridge_tests: PASS_9
    cloud_c1_d1_targeted_tests: PASS_25
    companion_scheduler_and_compiler_tests: PASS_51
    companion_stdio_tests: PASS_7
    desktop_runtime_service_tests: PASS_5
    desktop_companion_binding_tests: PASS_4
    shared_contracts_typecheck_and_build: PASS
    cloud_typecheck: PASS
    companion_build: PASS
    git_diff_check: PASS
  full_suite: NOT_RUN
```

The dirty C1, D1, and D4 implementations were treated as existing local work
and delta-verified; they were not reimplemented. Passing targeted tests prove
only this local source/test state. No runtime or live product closure is
claimed. Lane A remains open on the listed transport and active-runtime gaps;
that lane gate does not block other ready work.

The first local commit grouped six previously protected paths, six earlier
C1/D1/D4 local paths, and 21 current Goal-candidate paths. This pre-C2/C3
readback records the six existing protected paths, two newly observed unknown
donor paths, six C1/D1/D4 paths, and four C2/C3 review-owned paths. C2/C3 are
committed separately after their targeted tests and Cloud check passed; the
protected, unknown-donor, and C1/D1/D4 paths were excluded. The current-review
tests are listed separately from the preceding local implementation pass; this
roadmap entry is not itself test evidence. D3's
`NO_PRODUCTION_CALLER_OBSERVED` records the fresh source search result, while
D5 separates the compiler's local elimination rule from the absent product
caller, live applicability feed, and unproven runtime effect.

## 2026-09-28 fresh P0 owner-capability reuse audit

This source-only audit follows the C2/C3 local commit. It records source
discovery only; no P0 source delta or P0 test execution was performed. Git
readback was repeated immediately before this record was added.

```yaml
audit_readback_before_roadmap_edit:
  branch: main
  head: 3b21769b6113b3ae89ddafea64ad99c28c4aa175
  origin_main_local_tracking_ref: 90cfd677300f91fbbfb3841cbfffc6c597e5af0a
  origin_is_ancestor_of_head: true
  ahead_by: 2
  behind_by: 0
  unstaged_paths: 14
  staged_paths: 0
audit_readback_after_roadmap_edit:
  unstaged_paths: 15
  staged_paths: 0
  added_by_this_record: components/planloop-mcp/docs/PROJECT_ROADMAP.md
  protected_donor_paths_preserved: 6
  unknown_donor_paths_preserved: 2
  preexisting_c1_d1_d4_paths_preserved: 6
  live_remote_revalidated: false

lane_a_p0_source_audit:
  authority_broker_socket_primitive: PRESENT
  authority_broker_protocol_scope: AUTHORITY_SNAPSHOT_ONLY
  owner_capability_request_response_contract: ABSENT
  bundled_child_active_runtime_activation: ABSENT
  bundled_child_entrypoint: CONSTRUCTION_ONLY
  production_run_companion_process_caller: NOT_OBSERVED
  production_managed_companion_runtime_caller: NOT_OBSERVED
  cloud_operation_reuse:
    read_context:
      existing_sources: [FRESH_SESSION_WORK_CONTEXT, ENGINEERING_WORK_STATUS]
      exact_owner_callback_adapter: ABSENT
    material_authorization_read_consume:
      existing_cloud_service_and_routes: PRESENT
      desktop_cloud_device_client_wrapper: NOT_OBSERVED
      owner_callback_adapter: ABSENT
    trusted_runtime_provision_readiness_execute_reconcile_retire:
      exact_cloud_product_operations: NOT_OBSERVED
      managed_execution_authority_equivalent: false
      managed_execution_authority_actual_scope: WRITER_CUSTODY_READ_AND_RELEASE
  production_runtime_inputs:
    canonical_repository_path: POSSIBLE_LOCAL_BINDING_SOURCE_BUT_EXACT_ACTIVE_BINDING_USE_NOT_PROVEN
    isolated_workspace_root: NO_EXISTING_DESKTOP_OWNER_OBSERVED
    codex_binary_path: NO_EXISTING_DESKTOP_OR_BUNDLE_OWNER_OBSERVED
    reader_delegate_journal_path: NOT_FULLY_AUDITED
  status: BLOCKED_REQUIRED_PRODUCTION_INPUT_OWNER_NOT_FOUND
  forbidden_shortcut: DO_NOT_SYNTHESIZE_RUNTIME_PATH_OR_CLOUD_OPERATION
  p0_test_execution_this_audit: NONE
  runtime_proven: false
  live_product_proven: false

secondary_readonly_audit:
  c3:
    cloud_goal_graph_caller: PRESENT
    per_claim_engineering_reality_governance_producer: NOT_OBSERVED
    goal_claim_bound_evidence_applicability_producer: NOT_OBSERVED
    missing_feeds_remain_null_and_unproven: true
  d2:
    typed_execution_boundary_production_caller: NOT_OBSERVED
  d3:
    continuation_dag_production_caller: NOT_OBSERVED
  d5:
    compiler_rule: PRESENT
    production_compiler_caller: NOT_OBSERVED
    live_applicability_feed: NOT_PROVEN
```

The matching source supports reusing `AuthorityBrokerSocket` as a local
transport primitive without changing `AuthorityBrokerProtocol`. Cloud has
fresh-session/work-status read surfaces and Material Authorization
read/consume surfaces, but the Desktop owner callback adapters are absent.
The existing `managedExecutionAuthority` only reads repository/writer custody
and releases a writer lease; it does not implement the Trusted Operator
runtime lifecycle. The production Companion entrypoint still accepts only
startup hello and owner binding, and the runtime constructor's required
`codexBinaryPath` has no observed Desktop or bundle owner. Per the accepted
fail-closed constraint, P0 remains blocked at production-input ownership;
this audit does not authorize placeholder paths or inferred Cloud operations.

The C3 Cloud projection caller receives coverage and contradiction-search
evaluations, while per-claim governance and evidence applicability remain
explicitly absent. The current shared evidence-applicability evaluator is
used by engineering-context/work-status paths; no exact Goal/Claim-bound
producer was observed. D2, D3, and D5 have contract/compiler source, but the
current graph has no production caller for their respective execution
boundary or continuation compiler. These findings are source search results,
not runtime proof.

## 2026-09-28 source maturity calibration

This read-only review recalibrates implementation maturity against the
committed local source at `3b21769b6113b3ae89ddafea64ad99c28c4aa175` and the
existing C1/D1/D4 working-tree source. No tests were run for this calibration;
test results above remain prior execution evidence.

```yaml
lane_a_p0:
  runtime_contracts_and_composition: PRESENT
  owner_socket_primitive_reuse: SUPPORTED
  desktop_authenticated_product_callback_adapter: ABSENT
  active_child_runtime_activation: ABSENT
  trusted_runtime_product_callback_producer: NOT_PROVEN
  material_authorization_desktop_adapter: NOT_PROVEN
  codex_binary_path_owner: NOT_PROVEN
  isolated_workspace_root_owner: NOT_PROVEN
  status: BLOCKED_ON_REQUIRED_OWNER_INPUTS_AND_PRODUCT_WIRING
  six_cloud_rest_routes_required: NOT_PROVEN

lane_c:
  goal_claim_coverage_projection: IMPLEMENTED
  cloud_goal_claim_graph_readback: WIRED
  contradiction_search_proof_contract_and_evaluator: IMPLEMENTED
  cloud_contradiction_scan_route_and_graph_readback: WIRED
  goal_scoped_governance_convergence: IMPLEMENTED
  cloud_readback_convergence_caller: WIRED
  per_claim_engineering_reality_governance_feed: MISSING
  per_claim_evidence_applicability_feed: MISSING
  projection_execution_authority: NONE

lane_d:
  typed_execution_boundary_v1:
    source: IMPLEMENTED
    production_caller: NOT_OBSERVED
  goal_to_continuation_dag_compiler:
    source: IMPLEMENTED
    targeted_test_source: PRESENT
    production_caller: NOT_OBSERVED
  evidence_reuse:
    exact_reuse_predicate: IMPLEMENTED
    compile_time_verifier_lane_elimination: IMPLEMENTED
    live_goal_bound_applicability_feed: NOT_PROVEN
    production_compiler_caller: NOT_OBSERVED
    runtime_work_elimination: NOT_PROVEN

verification_for_this_calibration:
  tests_run: NONE
  runtime_proven: false
  live_product_proven: false
```

The Cloud contradiction-search service is called from `buildCloudApp`, whose
production server path is present; it persists bounded proof evidence and the
claim-graph readback evaluates it. Goal-scoped convergence is likewise called
from `readGoalClaimGraph`, but that caller still supplies `governance: null`
and `evidenceApplicability: null` for each claim. The shared convergence
compiler is implemented and rejects those missing feeds rather than
upgrading them to `PROVEN`.

`TypedExecutionBoundaryV1` and `compileGoalToContinuationDag()` are source
implementations, but the current inbound call graph shows tests for D2 and
tests plus an internal reference for D3, with no production execution-path
caller. D5's compiler records an elimination proof and skips adding a
verifier lane when the evidence, latest verification, exact claim/obligation
binding, digests, and applicability are all reusable. That compile-time rule
does not prove a live Goal-bound applicability producer or runtime work
elimination.

Trusted Runtime lifecycle contracts and composition exist in Companion
source. The remaining P0 gap is their authenticated Desktop product producer
and activation wiring, alongside the still-unowned production
`codexBinaryPath` and `isolatedWorkspaceRoot` inputs. This distinction avoids
describing existing Runtime contracts as absent while keeping product closure
blocked and fail-closed.

## 2026-09-28 same-goal readiness and feed audit

This continuation re-read the local worktree and refreshed the Codebase Memory
index before checking call sites. The index refresh used `persistence: false`;
the audit and test run did not modify the existing source donors. The only
Roadmap edit is this task-owned addendum.

```yaml
fresh_readback:
  branch: main
  head: 3b21769b6113b3ae89ddafea64ad99c28c4aa175
  origin_main_local_tracking_ref: 90cfd677300f91fbbfb3841cbfffc6c597e5af0a
  origin_is_ancestor_of_head: true
  ahead_by: 2
  behind_by: 0
  unstaged_paths: 19
  staged_paths: 0
  live_remote_revalidated: false
  protected_donor_paths_preserved: 6
  c1_d1_d4_donor_paths_preserved: 6
  unknown_browser_donor_paths_preserved: 6
  newly_observed_unowned_paths:
    - apps/browser-extension/src/content/chatgpt/settings.ts
    - apps/browser-extension/src/shared/settingsDefaults.ts
    - apps/browser-extension/src/shared/settingsNormalization.ts
    - apps/browser-extension/src/shared/settingsSchema.ts
  task_owned_roadmap_path: 1

lane_a_p0:
  configured_repo_root_and_cloud_binding_source: PRESENT
  active_runtime_use_of_exact_bound_path: ABSENT
  codex_binary_product_owner: NOT_FOUND
  isolated_workspace_root_product_owner: NOT_FOUND
  desktop_authenticated_owner_callback_transport: ABSENT
  cloud_material_authorization_read_consume_routes: PRESENT
  desktop_material_authorization_adapter: ABSENT
  trusted_operator_runtime_cloud_lifecycle_producers: NOT_FOUND
  status: BLOCKED_REQUIRED_PRODUCT_OWNER_AND_CALLBACK_PRODUCERS

lane_b:
  structural_graph_provider_contract: PRESENT
  fake_provider_contract_tests: PRESENT
  production_codebase_memory_adapter: ABSENT
  product_second_mcp_client_transport_and_configuration: ABSENT
  provider_transport_status: BLOCKED_NOT_PROVEN
  reason: NO_CONNECTED_PROVIDER_IDENTITY_OR_DISCOVERED_TOOL_SCHEMAS
  system_boundary_snapshot_projection_and_tests: PRESENT
  system_boundary_product_caller: ABSENT
  explicit_head_worktree_identity_observed_at_fields: ABSENT

lane_c:
  goal_claim_v2_to_persisted_claim_coverage_binding: PRESENT
  cloud_goal_graph_readback: PRESENT
  strict_per_claim_engineering_governance_feed: ABSENT
  goal_bound_evidence_applicability_feed: ABSENT
  cloud_convergence_inputs: [GOVERNANCE_NULL, EVIDENCE_APPLICABILITY_NULL]
  reason: TYPED_AUTHORITY_SOURCE_AND_CURRENT_DEPENDENCY_FACTS_UNAVAILABLE
  unsafe_inferences_rejected:
    - GENERIC_SUPPORTS_TO_ENGINEERING_PROVEN
    - VERIFIER_ID_TO_AUTHORITATIVE
    - UNBOUND_EVIDENCE_TO_REUSABLE

lane_d:
  typed_execution_boundary_source: PRESENT
  typed_execution_boundary_production_caller: ABSENT
  goal_continuation_dag_compiler_source: PRESENT
  goal_continuation_dag_production_caller: ABSENT
  evidence_reuse_elimination_rule: PRESENT
  live_goal_bound_applicability_feed: ABSENT
  d4_event_driven_source: PRESENT_IN_DIRTY_DONOR
  d4_runtime_product_proof: ABSENT

verification_this_continuation:
  codex_companion_build: PASS
  codex_companion_tests: {total: 190, passed: 188, failed: 0, skipped: 2}
  test_scope: PACKAGE_SUITE_AFTER_BUILD
  full_repository_suite: NOT_RUN
  runtime_proven: false
  live_product_proven: false

goal_readiness:
  safe_source_writer_delta_ready: NONE
  p0: BLOCKED_REQUIRED_PRODUCT_OWNER_DECISION
  lane_b: BLOCKED_EXTERNAL_PROVIDER_TRANSPORT_NOT_PROVEN
  lane_c: BLOCKED_TYPED_GOVERNANCE_AND_APPLICABILITY_FACTS_NOT_PERSISTED
  lane_d: BLOCKED_PRODUCTION_INPUT_ASSEMBLY_AND_CALLER_ABSENT
  system_boundary: PARTIAL_OR_NOT_PROVEN_NO_PRODUCTION_MATERIALIZATION
  local_commit_created: false
  push_executed: false
```

The P0 audit narrows the repository-binding status: Desktop has configured
`RepoRoot` and a Cloud-bound repository identity, but no active runtime caller
passes the exact bound path into `createProductionManagedCompanionRuntime()`.
The production owners for `codexBinaryPath` and `isolatedWorkspaceRoot`, the
Desktop callback adapter, and Trusted Operator lifecycle producers remain
absent. Existing Cloud Material Authorization read/consume routes do not
provide the missing Desktop adapter or runtime lifecycle callbacks.

The C3 readback binds a GoalContractV2 claim key to exactly one persisted Goal
Claim row for coverage. It does not establish Engineering Reality claim
domain/kind/subject, typed evidence authority/source/revision/supersession, or
the current repository/runtime dependency tuple required by the strict
reconciler and applicability evaluator. The Cloud caller therefore continues
to send null feeds. The stable contract claim key versus persisted Claim ID
also needs an explicit identity decision before a producer can be wired.

The Lane B audit found no product-owned second-MCP client, endpoint
configuration, or connected provider metadata/tool schemas. The existing
Codebase Memory developer MCP connection is not PlanLoop product transport;
the browser-extension runtime-cache validator only checks artifact metadata
and compressed-file presence. The accepted dual-MCP contract forbids inventing
provider schemas or proxying the private graph database. SystemBoundary remains
a derived shared-contract projection with no product caller, and cannot be
materialized as proven without its required structural, governance, evidence,
and active-runtime feeds.

The Companion package build passed and its test suite passed 188 of 190 tests;
two tests were skipped. The executed suite contains the D4 cases that start
independent READY READONLY and VERIFIER lanes together, start newly ready work
while unrelated work remains active, and keep writers serialized. This is
local source/test evidence only. D4 donor files were not edited, and neither a
runtime probe nor live product closure was established. With these feeds and
product callers absent, there is no safe production-wiring source delta to
write in this continuation; the remaining lanes stay independently blocked.

## 2026-09-28 accepted Desktop runtime ownership decision

The Human product owner has resolved the ownership decision that previously
blocked Lane A P0. This entry supersedes only the ownership and P0 readiness
fields in earlier checkpoints; it does not claim that the implementation,
runtime, or live product path is complete. The Codex binary distribution
mechanism remains deliberately unselected. This PlanLoop product decision does
not alter the PlanLoopMCP v0.1 product boundary above, which remains a
pre-execution governance layer.

```yaml
goal: PLANLOOP_PRODUCT_CLOSURE_V1
status: IN_PROGRESS_LOCAL_UNCOMMITTED
human_product_decision:
  status: ACCEPTED
  codex_runtime_owner: PLANLOOP_DESKTOP
  codex_binary_source: PLANLOOP_MANAGED
  codex_binary_distribution_mechanism: NOT_YET_SELECTED
  isolated_workspace_owner: PLANLOOP_DESKTOP
  user_supplied_codex_path: NOT_PRODUCT_REQUIREMENT
  user_supplied_workspace_root: NOT_PRODUCT_REQUIREMENT
  cloud_authority_owner: CLOUD
  companion_secret_ownership: NONE
  companion_capability_model: BOUNDED_REFERENCES
  companion_receives_bearer_or_provider_credentials: false
  startup_executes: false

fresh_local_readback_before_decision_materialization:
  branch: main
  head: 8481b266d463cba02682b209a544fdbff2473f0f
  origin_main_local_tracking_ref: 90cfd677300f91fbbfb3841cbfffc6c597e5af0a
  live_remote_revalidated: false
  staged_paths: 0
  existing_dirty_or_untracked_paths: 22
  existing_donor_paths_are_owned_by_this_entry: false

lane_a_p0:
  product_ownership_blocker: RESOLVED_BY_HUMAN
  implementation_readiness: READY_FOR_DESKTOP_RUNTIME_OWNER_IMPLEMENTATION
  desktop_owned_workspace_root_and_lifecycle: NOT_IMPLEMENTED
  authenticated_owner_callback_transport: NOT_IMPLEMENTED
  active_managed_companion_runtime_product_caller: NOT_IMPLEMENTED
  cloud_material_authorization_desktop_adapter: NOT_IMPLEMENTED
  trusted_runtime_cloud_product_operations: NOT_PROVEN
  codex_binary_distribution_mechanism: NOT_YET_SELECTED
  runtime_proven: false
  live_product_closure: NOT_PROVEN

authority_and_transport_constraints:
  cloud_owns_goal_repo_binding_and_execution_authority: true
  desktop_owns_local_runtime_and_workspace_lifecycle: true
  companion_is_bounded_capability_consumer: true
  generic_rpc_proxy: FORBIDDEN
  new_cloud_trusted_runtime_routes: DO_NOT_INFER
  existing_material_authorization_routes: REUSE_WHERE_COMPATIBLE
  authority_broker_protocol_scope: AUTHORITY_SNAPSHOT_ONLY
  companion_and_8888: SIBLING_PLANES
  runtime_readiness_requires_active_runtime_readback: true
  protocol_hello_is_readiness_or_execution_authority: false
```

This decision authorizes local source implementation of the Desktop-owned
runtime and workspace lifecycle. It does not choose a Codex binary packaging
or installation strategy, create Cloud API contracts, or grant execution
authority. The existing dirty source paths are donor work and must remain
outside any P0 change unless their ownership is separately established. P0
remains open until a real authenticated product path reaches an active
`ManagedCompanionRuntime`; runtime and live-product claims require fresh
runtime evidence.

### Desktop-owned workspace-root implementation delta

After materializing the decision, a narrow P0 source delta added the
Desktop-owned managed workspace parent. `PlanLoopRuntimeService.startCompanion`
now prepares that directory and launches the construction-only Companion with
it as the process working directory. The directory is under the user's
Application Support area, created with owner-only permissions, and rejected if
the managed path resolves through a symlink or is not owned by the current
user. The existing `GitIsolatedWorkspaceProvider` remains responsible for
each disposable Git worktree; preparing the parent does not create a worktree
or start Codex.

```yaml
workspace_root_delta:
  source: PRESENT
  desktop_lifecycle_callsite: PRESENT
  root_location: APPLICATION_SUPPORT_PLANLOOP_DESKTOP_MANAGED_COMPANION_WORKSPACES
  owner_only_permissions: 0700
  symlink_path_rejected: true
  per_run_worktree_create_and_retire_owner: EXISTING_GIT_ISOLATED_WORKSPACE_PROVIDER
  codex_binary_resolved_or_launched: false
  run_companion_process_called: false
  active_managed_companion_runtime: false

post_delta_local_readback:
  branch: main
  head: 8481b266d463cba02682b209a544fdbff2473f0f
  origin_main_local_tracking_ref: 90cfd677300f91fbbfb3841cbfffc6c597e5af0a
  local_ahead_by: 3
  live_remote_revalidated: false
  preexisting_donor_paths_preserved: 22
  goal_owned_paths: 5
  total_dirty_or_untracked_paths: 27
  staged_paths: 0

verification_for_workspace_root_delta:
  - command: swift_test_filter_ManagedCompanionWorkspaceRootTests
    result: PASS_2
  - command: swift_test_filter_PlanLoopRuntimeServiceTests
    result: PASS_6
  - command: git_diff_check
    result: PASS
  full_desktop_test_suite: NOT_RUN
  runtime_proven: false
  live_product_closure: NOT_PROVEN

remaining_lane_a_p0_gaps:
  - codex_binary_distribution_mechanism_and_managed_binary_resolution
  - desktop_authenticated_owner_capability_request_response_transport
  - cloud_material_authorization_owner_adapter
  - trusted_runtime_cloud_product_operations_not_proven
  - bundled_child_production_activation_through_runCompanionProcess
  - active_managed_companion_runtime_and_directive_thread_evidence_flow
```

This delta establishes Desktop ownership of the local workspace parent only.
It does not resolve the Codex distribution choice or provide the missing
authenticated Cloud/runtime callback producers. The capability.hello and
owner.binding bootstrap remains construction-only, so Lane A P0 is still
`OPEN`; runtime readiness, execution authority, and live product closure
remain unproven.

### Post-commit workspace-owner readback

This addendum records the fresh local Git state after the workspace-owner
commit. It supersedes the pre-commit counts above without rewriting that
historical implementation snapshot.

```yaml
readback_after_workspace_owner_commit:
  branch: main
  head: e5d7089b65dd66f339e0696a4687ebec8f47e687
  origin_main_local_tracking_ref: 90cfd677300f91fbbfb3841cbfffc6c597e5af0a
  ahead_by: 4
  behind_by: 0
  live_remote_revalidated: false
  staged_paths: 0
  unstaged_modified_paths: 21
  untracked_paths: 1
  existing_donor_paths_preserved: 22
  workspace_owner_slice_commit: CREATED_NOT_PUSHED
  workspace_owner_slice_runtime_proven: false
  p0: OPEN
  live_product_closure: NOT_PROVEN
```

The `PASS_2` and `PASS_6` targeted test results recorded above are prior local
execution evidence. They were not rerun during this readback. The existing
dirty donor paths remain separate from the committed workspace-owner slice.
