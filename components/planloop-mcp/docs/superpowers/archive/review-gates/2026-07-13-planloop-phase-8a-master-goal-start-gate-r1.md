# PLANLOOP_PHASE_8A_MASTER_GOAL_START_GATE_R1

## Supersession

gate_id: PLANLOOP_PHASE_8A_MASTER_GOAL_START_GATE_R1
supersedes: PLANLOOP_PHASE_8A_MASTER_GOAL_START_GATE
scope: EXTENSION_EXTERNAL_LANE_FREEZE_SEMANTICS_ONLY
version: R1
state: DEFINED_NOT_AUTHORIZED

predecessor_gate:
  path: docs/superpowers/specs/2026-07-13-planloop-phase-8a-master-goal-start-gate.md
  byte_length: 9622
  sha256: e957b55ed369b367b0daab8e3d3301bef5897a1caf50ce39640521ed75a9063f

history:
  predecessor_gate_mutated: false
  runtime_input_pack_01_preserved: true
  runtime_input_pack_02_preserved: true
  runtime_input_pack_03: NOT_CREATED
  goal_started: false
  phase_minus_1_started: false
  runtime_execution: false

This R1 gate changes only the Start Gate interpretation of the external
PlanLoopExtension lane. It does not alter the Goal Wrapper's ownership model,
the PlanLoopMCP product boundary, the runtime authorization model, or any
previous artifact bytes.

## Control-Artifact Binding

The accepted immutable control-artifact root remains the only control-artifact
source. R1 does not rebuild, normalize, or modify it.

control_artifact_root:
  exact_path: /Users/md/Antigravity MD/PlanLoopGoalControlArtifacts
  expected_state: MATERIALIZED_READONLY_SIMPLIFIED_CLOSEOUT_VERIFIED
  root_mode: "0500"
  file_mode: "0400"
  output_count: 9
  unexpected_entries: 0
  mutable: false

canonical_bindings:
  canonical_plan_sha256: e604a6de3b52051339fd15650e76a2a53ca1bee837eb88b809ad25effd8f37eb
  wrapper_sha256: 685ffcb1264a7e7f825a9b38ef57b9ba80bbaa2d3ce126bcc5f16c83df3efc48
  state_pack_schema_sha256: 24ee9fbe3616ef05deb6762552d22d388d39a6dc9b5f2834ec610aef4d1bd3d5
  capsule_registry_sha256: c9c743418d06f42d8e79ee8286b7548a883bda276005aa52919e1b829ab43572

runtime_input_history:
  pack_01:
    path: /Users/md/Antigravity MD/PlanLoopGoalRuntimeInputs/start-gate-20260713-01
    state: PRESERVED_IMMUTABLE_STALE_HISTORY
  pack_02:
    path: /Users/md/Antigravity MD/PlanLoopGoalRuntimeInputs/start-gate-20260713-02
    state: PRESERVED_IMMUTABLE_STALE_HISTORY
  pack_03:
    creation: FORBIDDEN_BY_THIS_RELOCK

The stale Extension acknowledgement in pack 01 or pack 02 must not be used as
proof that Extension mutation is paused. Those packs remain historical
evidence only.

## Revised Track Semantics

The three tracks have different Start Gate requirements.

track_requirements:
  PLANLOOP_MCP:
    mutation_paused: true
    active_writer_sessions: none
    stable_snapshot_required: true
    start_gate_drift_effect: BLOCK

  EXECUTION_COMPANION_CODEX_BRIDGE:
    mutation_paused: true
    active_writer_sessions: none
    stable_snapshot_required: true
    stable_worktree_required: true
    start_gate_drift_effect: BLOCK

  PLANLOOP_EXTENSION:
    execution_owner: SEPARATE_EXTENSION_CHAT
    sole_writer_lane: true
    external_writer_may_be_active: true
    mutation_paused: NOT_REQUIRED_FOR_START_GATE
    stable_snapshot_required: false
    stable_status_hash_required_for_start_gate: false
    writer_idle_required_for_start_gate: false
    master_goal_mutation_authority: NONE
    master_goal_git_authority: NONE
    master_goal_cleanup_authority: NONE
    master_goal_live_read: FORBIDDEN
    status_drift_effect: DOES_NOT_BLOCK_START_GATE
    exact_snapshot_required_when_consuming_handoff: true

Extension status drift invalidates an Extension snapshot or handoff that a
later phase intends to consume. It does not invalidate the Master Goal's
orchestration readiness because the Master Goal has no Extension repository
mutation or live-read authority.

## Extension Coordination Acknowledgement

Start Gate execution requires a coordination acknowledgement for the external
Extension lane. It is not a freeze acknowledgement and must not claim that the
Extension writer is idle.

extension_coordination_ack:
  source: SEPARATE_EXTENSION_CHAT
  named_owner: REQUIRED
  separate_writer_lane: CONFIRMED
  external_writer_active: ALLOWED
  master_goal_access: FORBIDDEN
  master_goal_mutation: FORBIDDEN
  master_goal_git: FORBIDDEN
  master_goal_cleanup: FORBIDDEN
  overlapping_allowlists: NONE_REQUIRED
  shared_generated_outputs: NONE_REQUIRED
  shared_evidence_roots: NONE_REQUIRED
  status_hash: NOT_REQUIRED_FOR_START_GATE
  writer_idle: NOT_REQUIRED_FOR_START_GATE
  verified_handoff: REQUIRED_BEFORE_HANDOFF_CONSUMPTION

The acknowledgement may be supplied by the Extension owner while its bounded
slice continues. It must not be converted into authorization for the Master
Goal to inspect or modify the Extension worktree.

## Fresh Start-Readiness Inputs

R1 does not require a new runtime-input pack. The Start Gate execution must
freshly observe only the tracks whose mutation state can block orchestration.

fresh_observation:
  PLANLOOP_MCP:
    branch: EXACT_REQUIRED
    head: EXACT_REQUIRED
    status_hash: EXACT_REQUIRED
    worktree_registry: EXACT_REQUIRED
    active_writer_sessions: NONE_REQUIRED
  EXECUTION_COMPANION_CODEX_BRIDGE:
    repository_or_package: /Users/md/Antigravity MD/PlanLoopMCP
    worktree_path: /private/tmp/planloop-codex-bridge-runner-wt
    worktree_mode: DETACHED
    head: EXACT_REQUIRED
    status_hash: EXACT_REQUIRED
    active_writer_sessions: NONE_REQUIRED
  PLANLOOP_EXTENSION:
    live_read: FORBIDDEN
    status_hash: NOT_REQUIRED
    writer_idle: NOT_REQUIRED
    coordination_ack: REQUIRED

The old runtime-input packs may be inspected as immutable history, but their
Extension status hashes must not be treated as current truth.

## Active-Writer and Scope Separation

active_writer_policy:
  same_repository_parallel_mutation:
    PLANLOOP_MCP: forbidden
    EXECUTION_COMPANION_CODEX_BRIDGE: forbidden
  PlanLoopExtension_external_writer:
    allowed: true
    sole_writer_lane: required
  master_goal_overlapping_allowlists: forbidden
  master_goal_shared_generated_outputs: forbidden
  master_goal_shared_evidence_roots: forbidden

The R1 Start Gate validates separation by acknowledgement and bounded
observation. It does not inspect the active Extension worktree while the
external writer is active.

## Handoff Boundary

An Extension status or implementation result is consumed only through a new
versioned, single-use detached handoff.

handoff_required_before:
  - PHASE_0A_EXTENSION_ATTRIBUTION_OR_PROSPECTIVE_ADOPTION
  - PHASE_0D_EXTENSION_ADOPTED_DELTA_CLOSEOUT
  - PHASE_4_FIXTURE_READONLY_UI
  - PHASE_5_CROSS_COMPONENT_LOCAL_INTEGRATION_CONTRACT
  - PHASE_7_FULL_E2E_NEGATIVE_MATRIX

extension_handoff:
  repository: /Users/md/Antigravity MD/PlanLoopExtension
  branch: EXACT
  head: EXACT
  status_sha256: EXACT_AT_HANDOFF_TIME
  allowed_files_hash: EXACT
  implementation_result: EXACT
  test_result_hash: EXACT
  closeout_hash: EXACT
  detached_attestation: REQUIRED
  single_use: true
  master_goal_may_consume: true
  master_goal_may_modify_source: false

Any Extension drift after acknowledgement but before handoff affects only that
handoff and requires a new handoff snapshot. It does not require a new Start
Gate pack or block orchestration readiness.

## Read-Only Start Gate Checks

readonly_checks:
  - verify_r1_gate_bytes_and_predecessor_hash
  - verify_control_artifact_root_identity_and_permissions
  - verify_core_hashes_and_detached_attestations
  - verify_phase_minus_1_registry_entry
  - verify_planloop_mcp_fresh_snapshot
  - verify_execution_companion_fresh_snapshot
  - verify_planloop_mcp_and_companion_writer_idle
  - verify_extension_coordination_ack
  - verify_extension_master_goal_access_forbidden
  - verify_no_master_goal_overlapping_allowlist
  - verify_no_master_goal_shared_generated_output
  - verify_no_master_goal_shared_evidence_root
  - verify_no_goal_start_or_phase_authorization

The check must not write a readiness artifact. The result is reported in the
current conversation unless a later exact output authorization is supplied.

## Fail-Closed Conditions

blocked_reasons:
  - r1_gate_hash_mismatch
  - predecessor_gate_changed
  - control_artifact_root_missing_or_mutable
  - control_artifact_hash_mismatch
  - phase_minus_1_registry_entry_missing
  - planloop_mcp_snapshot_missing_or_drifted
  - execution_companion_snapshot_missing_or_drifted
  - planloop_mcp_writer_active
  - execution_companion_writer_active
  - extension_coordination_ack_missing
  - extension_owner_unresolved
  - master_goal_extension_access_not_forbidden
  - overlapping_allowlist_detected
  - shared_generated_output_detected
  - shared_evidence_root_detected
  - active_goal_or_phase_authorization_found
  - scope_expansion_detected

The following are explicitly not R1 blockers by themselves:

non_blocking_extension_conditions:
  - extension_writer_active
  - extension_status_hash_drift
  - extension_worktree_dirty
  - extension_snapshot_not_current

On failure, R1 must not create pack 03, modify packs 01 or 02, inspect the
Extension worktree, repair drift, clean files, retry, or continue to Phase -1.

## Closeout States

PASS:
  goal_start_gate: PASS
  goal_readiness: READY_TO_ORCHESTRATE
  goal_started: false
  phase_minus_1: NOT_STARTED
  runtime_execution: false
  blanket_mutation_authority: false
  next_action:
    phase: PHASE_MINUS_1
    authorization: SEPARATE_EXPLICIT_AUTHORIZATION_REQUIRED

BLOCKED:
  goal_start_gate: BLOCKED
  goal_readiness: BLOCKED_R1_REBIND_OR_ACKNOWLEDGEMENT_REQUIRED
  goal_started: false
  phase_minus_1: NOT_STARTED
  runtime_execution: false

R1 PASS does not start the Goal, authorize Phase -1, authorize runtime work,
or authorize any repository or Git mutation.

## Authority Boundary

authority:
  goal_start: FORBIDDEN
  phase_minus_1_execution: FORBIDDEN
  runtime_execution: FORBIDDEN
  PlanLoopMCP_product_mutation: FORBIDDEN
  PlanLoopExtension_mutation: FORBIDDEN
  PlanLoopExtension_live_read: FORBIDDEN
  Execution_Companion_mutation: FORBIDDEN
  git_mutation: FORBIDDEN
  network: FORBIDDEN
  cleanup: FORBIDDEN
  retry: FORBIDDEN
  scope_expansion: FORBIDDEN

The highest state this R1 gate can establish is READY_TO_ORCHESTRATE. A
separate explicit authorization is still required before Goal start and
Phase -1 validation.
