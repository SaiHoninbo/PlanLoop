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

- `docs/PROJECT_CONTEXT.md`: stable project context and product boundary
- `docs/MODULE_MAP.md`: module structure, files, and dependencies
- `docs/rc1-status.md`: RC1 readiness snapshot
- `docs/mcp-control-center-v1-boundary-and-security-architecture.md`:
  accepted MCP Control Center architecture and security boundary
- `docs/operator-admin-spec.md`: operator/admin role and authority boundary
- `docs/audit-log-contract.md`: future audit record contract
- module specs and closeouts: detailed contracts and historical evidence

## Current repository baseline snapshot

This section is a generation-time snapshot only. It is not proof of live repo
truth after this document is created.

- `snapshot_type: generation_time_local_precheck`
- `repo: /Users/md/Antigravity MD/PlanLoopMCP`
- `branch: main`
- `HEAD: 56ddc8099b88647987ebdc19b5bf0c2ed126023a`
- `origin/main: 56ddc8099b88647987ebdc19b5bf0c2ed126023a`
- `tracked_dirty_files: none`
- `accepted_untracked_baseline: .superpowers/, mcp-roots.conf`
- `target_file_state_before_generation: docs/PROJECT_ROADMAP.md absent`

Repository snapshot interpretation:

- this snapshot supported a one-file docs lane at generation time
- it does not replace future `git status` or remote-alignment checks
- later implementation lanes must revalidate local and remote truth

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
  - single-root and multi-root behavior exist
  - alias validation, path safety, readonly enforcement, and MCP HTTP/status
    surface exist
- `remaining_gaps:`
  - healthy UTF-8 text files may still be rejected as `binary_file`
  - classifier hardening and regression protection remain incomplete
- `evidence:`
  - `docs/PROJECT_CONTEXT.md`
  - `docs/MODULE_MAP.md`
  - `src/index.ts`, `src/policy.ts`, `src/tools/*`
  - `tests/multiRoot.test.ts`, `tests/config.test.ts`, `tests/status.test.ts`
- `next_milestone: open a separate classifier diagnosis-and-fix lane if the defect materially affects use`
- `blocked_by:`
  - `blocker_type: PRODUCT_CAPABILITY_DEFECT`
  - `blocker_owner: connector / MCP implementation lane`
  - `unblock_condition: healthy UTF-8 files are consistently readable and covered by regression tests`
- `last_updated: 2026-07-10`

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
  - future quality baselines remain separate from current artifact flow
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
- `authorized_scope_definition: define a quality evaluation contract for GPT/Codex acceleration rather than claiming success from efficiency alone`
- `authorized_scope_progress: 25%`
- `productization_progress: 20%`
- `implementation_authorization: NOT_AUTHORIZED`
- `completed_capabilities:`
  - token-savings evidence contract exists
  - forward-only measurement cycle is adopted
  - evaluation need is explicitly recognized
- `remaining_gaps:`
  - no approved benchmark fixture set
  - no formal quality baseline or comparison protocol
  - no adopted no-quality-regression gate
  - no approved unsafe-recommendation or defect-escape measurement contract
- `evidence:`
  - `docs/token-savings-evidence-layer.md`
  - `docs/orchestrator-walkthroughs.md`
  - `docs/cross-repo-acceleration.md`
- `next_milestone: define required next specification PLANLOOP_AGENT_ACCELERATION_QUALITY_EVALUATION_CONTRACT and later authorize PLANLOOP_AGENT_ACCELERATION_QUALITY_EVALUATION_CONTRACT_GATE`
- `blocked_by: none`
- `last_updated: 2026-07-10`

Required principle:

- PlanLoopMCP must not claim acceleration success solely from lower token usage
  or shorter elapsed time
- no production-quality claim may be made before a baseline and comparison
  protocol exists

Required future evidence categories:

- `quality_metrics:`
  - `plan_requirement_coverage`
  - `artifact_contract_completeness`
  - `first_pass_acceptance_rate`
  - `human_rework_rounds`
  - `codex_rework_rounds`
  - `scope_drift_rate`
  - `validation_failure_rate`
  - `defect_escape_rate`
  - `unsafe_recommendation_rate`
- `efficiency_metrics:`
  - `elapsed_minutes`
  - `actual_codex_tokens`
  - `estimated_saved_tokens`
  - `handoff_ready_first_pass`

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
  - architectural intent is visible through Control Center docs
- `remaining_gaps:`
  - no SwiftUI app implementation
  - no `.app` build or `.dmg` flow
  - no Developer ID signing, notarization, stapling, or Gatekeeper verification
  - no upgrade, rollback, uninstall, diagnostics-export, or runtime-bundling implementation
- `evidence:`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
- `next_milestone: define PLANLOOP_MACOS_DESKTOP_APP_INSTALLER_DMG_ARCHITECTURE_GATE`
- `blocked_by: none`
- `last_updated: 2026-07-10`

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
- `remaining_gaps:`
  - no implemented account schema
  - no invitations or memberships
  - no device enrollment or revocation system
  - no account isolation implementation
- `evidence:`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
- `next_milestone: define schema and API architecture for identity entities without leaking local path or content data`
- `blocked_by: none`
- `last_updated: 2026-07-10`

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
- `remaining_gaps:`
  - no implemented role model
  - no permission matrix
  - no authorization enforcement or audit-backed mutation flow
- `evidence:`
  - `docs/operator-admin-spec.md`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
- `next_milestone: define a bounded role and permission contract before any privileged admin implementation`
- `blocked_by: none`
- `last_updated: 2026-07-10`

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
- `remaining_gaps:`
  - no cloud sync
  - no device enrollment integration
  - no config versioning or conflict handling
  - no secure local-path mapping model across Macs
  - no multi-account isolation implementation
- `evidence:`
  - `docs/PROJECT_CONTEXT.md`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
  - `docs/cross-repo-acceleration.md`
  - `src/orchestrator/repoAdapterProfile.ts`
- `next_milestone: define a device-local path mapping and secure sync contract before any implementation batch`
- `blocked_by: none`
- `last_updated: 2026-07-10`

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
- `remaining_gaps:`
  - no deployed admin UI
  - no implemented API routes
  - no Postgres or Prisma schema implementation
  - no config publish/rollback implementation
- `evidence:`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
  - `docs/operator-admin-spec.md`
- `next_milestone: define PLANLOOP_ZEABUR_CLOUD_IDENTITY_RBAC_SCHEMA_API_ARCHITECTURE_GATE`
- `blocked_by: none`
- `last_updated: 2026-07-10`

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
- `remaining_gaps:`
  - no implemented detection engine
  - no alert-state lifecycle
  - no notification integration
  - no approved rolling quality baseline
- `evidence:`
  - `docs/audit-log-contract.md`
  - `docs/mcp-control-center-v1-boundary-and-security-architecture.md`
  - `docs/token-savings-evidence-layer.md`
- `next_milestone: define PLANLOOP_OBSERVABILITY_DATA_DETECTION_AND_ALERTING_CONTRACT_GATE`
- `blocked_by: none`
- `last_updated: 2026-07-10`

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
  - anchor-doc roles are documented
  - roadmap and module-map separation is now explicit
- `remaining_gaps:`
  - roadmap growth must not reopen anchor-doc consolidation or overwrite anchor responsibilities
- `evidence:`
  - `docs/docs-consolidation-mapping.md`
  - `docs/PROJECT_CONTEXT.md`
  - `docs/MODULE_MAP.md`
- `next_milestone: preserve anchor-doc boundaries while using PROJECT_ROADMAP for management progress only`
- `blocked_by: none`
- `last_updated: 2026-07-10`

Must preserve:

- `MODULE_MAP.md` remains structural
- `PROJECT_ROADMAP.md` remains progress-oriented
- `PROJECT_CONTEXT.md` remains stable product context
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

- generate and review this full-product roadmap document
- continue the token-savings first measurement cycle toward 5 closed samples
- define the agent acceleration quality evaluation contract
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
- quality rubric
- benchmark fixtures
- first-pass and rework metrics
- no-quality-regression gate

Exit condition:

- provisional evidence review at 5 samples
- first-cycle review at 10 samples
- quality baseline adopted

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

1. complete `PROJECT_ROADMAP.md` consolidation
2. continue token-savings first measurement cycle to 5 samples
3. define Agent Acceleration Quality Evaluation Contract
4. open MCP Binary Classifier Diagnosis And Fix Lane only if the classifier issue materially affects use
5. create Zeabur Cloud Identity, RBAC, Schema And API Architecture
6. create Observability And Detection Contract
7. create macOS Desktop App And DMG Architecture
8. create Multi-Mac Repo Profile And Secure Sync Contract
9. authorize bounded implementation batches

Do not implement all cloud, Mac, account, and monitoring work in one
mega-batch.

Future gates to identify without authorizing:

- `PLANLOOP_AGENT_ACCELERATION_QUALITY_EVALUATION_CONTRACT_GATE`
- `PLANLOOP_MCP_BINARY_CLASSIFIER_DIAGNOSIS_AND_FIX_GATE`
- `PLANLOOP_ZEABUR_CLOUD_IDENTITY_RBAC_SCHEMA_API_ARCHITECTURE_GATE`
- `PLANLOOP_OBSERVABILITY_DATA_DETECTION_AND_ALERTING_CONTRACT_GATE`
- `PLANLOOP_MACOS_DESKTOP_APP_INSTALLER_DMG_ARCHITECTURE_GATE`
- `PLANLOOP_MULTI_MAC_REPO_PROFILE_SECURE_SYNC_CONTRACT_GATE`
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
