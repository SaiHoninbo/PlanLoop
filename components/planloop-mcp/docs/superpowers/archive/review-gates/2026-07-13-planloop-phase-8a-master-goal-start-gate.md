# PLANLOOP_PHASE_8A_MASTER_GOAL_START_GATE

## Gate State

gate: PLANLOOP_PHASE_8A_MASTER_GOAL_START_GATE
type: READONLY_START_READINESS_VALIDATION
version: V1
state: DEFINED_NOT_AUTHORIZED
goal_started: false
phase_minus_1_started: false
runtime_execution: false
blanket_mutation_authority: false

This gate validates whether the Phase 8A Master Goal may be started. It does
not start the Goal, execute Phase -1, authorize runtime work, or grant
repository, Git, network, cross-repository, or product mutation authority.
PlanLoopMCP remains a governance, review, handoff, and authorization-boundary
layer; it is not the target implementation executor or live repository
enforcement authority.

## Exact Control-Artifact Binding

The readiness check must use the accepted immutable control-artifact root. It
must not rebuild, normalize, supersede, or modify that root.

control_artifact_root:
  exact_path: /Users/md/Antigravity MD/PlanLoopGoalControlArtifacts
  expected_state: MATERIALIZED_READONLY_SIMPLIFIED_CLOSEOUT_VERIFIED
  regular_directory: true
  symlink: false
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
  v3_review_evidence_sha256: 5ed3af9a15881ed31a48bffdf4753223fdf3c4bc5e12a847691648030063bee8
  original_v3_review_result: BLOCKED_REBIND_REQUIRED
  acceptance_supersession: DIRECT_READONLY_SIMPLIFIED_CLOSEOUT

All four detached attestations must match the corresponding core artifact
bytes. The original V3 review result remains immutable history; this gate does
not rewrite or delete it.

## Wrapper Contract Readiness

The wrapper bytes and hash must be revalidated before a readiness result is
recorded.

wrapper_contract:
  role: CROSS_LANE_ORCHESTRATOR
  target: PHASE_8A_LOCAL_RELEASE
  mutation_authority: NONE
  git_authority: NONE
  network_authority: NONE
  cross_repo_authority: NONE
  execution_authority: NONE_BY_DEFAULT
  extension_mutation: FORBIDDEN
  extension_live_read_during_active_writer: FORBIDDEN
  blocked_is_complete: false
  completion_requires:
    - full_e2e_negative_matrix_pass
    - local_release_pass
    - unresolved_partial_state_none
    - required_closeouts_present
    - post_state_revalidated

The Master Goal may consume a verified Extension handoff, but may not enter
the Extension repository to edit, stage, commit, push, clean, or repair it.

## Three-Track Mutation Freeze Acknowledgement

Phase -1 entry requires three separate acknowledgements. An acknowledgement is
a freeze precondition, not mutation or runtime authorization.

three_track_acknowledgements:
  shared_freeze_id: EXACT_RUNTIME_VALUE_REQUIRED
  purpose: PHASE_MINUS_1_ENTRY_CONDITION
  mutation_authority_granted: false
  runtime_authority_granted: false
  subsequent_capsule_required: true
  required_tracks:
    - id: PLANLOOP_MCP
      repository_or_package: /Users/md/Antigravity MD/PlanLoopMCP
      execution_owner: PLANLOOP_MCP_CHAT
    - id: PLANLOOP_EXTENSION
      repository_or_package: /Users/md/Antigravity MD/PlanLoopExtension
      execution_owner: SEPARATE_EXTENSION_CHAT
    - id: EXECUTION_COMPANION_CODEX_BRIDGE
      repository_or_package: EXACT_PACKAGE_OR_REPOSITORY_REQUIRED
      execution_owner: EXECUTION_COMPANION_CODEX_BRIDGE_OWNER
  each_acknowledgement_must_contain:
    acknowledged_by: EXACT_NAMED_OWNER
    repository_or_package: EXACT
    ack_timestamp: EXACT
    shared_freeze_id: EXACT_MATCH
    mutation_paused: true
    active_writer_sessions: none
    editor_autosave: STOPPED_OR_READONLY
    watcher_mutation: stopped
    codex_session_mutation: stopped
    mcp_mutation: stopped

Missing, stale, conflicting, or non-identical freeze IDs block the gate. One
track cannot acknowledge on behalf of another track.

## Extension External-Owner Boundary

Extension work is an external verified-handoff lane. This gate does not infer
its state from the Master Goal conversation.

extension_lane:
  execution_owner: SEPARATE_EXTENSION_CHAT
  sole_writer_lane: true
  master_goal_mutation: FORBIDDEN
  master_goal_git_authority: NONE
  master_goal_cleanup_authority: NONE
  live_read_during_active_writer: FORBIDDEN
  active_writer_state: EXACTLY_OBSERVED_REQUIRED
  verified_handoff: NOT_REQUIRED_FOR_START_GATE
  required_before_phase_5_contract_freeze: true

Extension completion is not required for Goal start. Its verified handoff is
required before the three-component contract freeze and later integration
phases.

## Phase -1 Entry Preconditions

The capsule registry must contain a Phase -1 entry from the exact immutable
registry bytes above. Registry presence is a readiness input only; it does not
mean that Phase -1 is authorized.

phase_minus_1:
  capsule_entry: PRESENT_REQUIRED
  capsule_registry_source: IMMUTABLE_CONTROL_ARTIFACT_ROOT
  execution_authorized: false
  runtime_authorized: false
  product_repo_mutation_authorized: false
  exact_capsule_binding: REQUIRED_AT_SEPARATE_AUTHORIZATION

active_authorizations:
  goal_start_authorization: NONE
  phase_minus_1_execution_authorization: NONE
  runtime_execution_authorization: NONE
  product_repo_mutation_authorization: NONE
  git_mutation_authorization: NONE
  network_authorization: NONE

## Active-Writer and Scope Checks

active_writer_registry:
  exact_source: REQUIRED
  conflicting_writers: NONE_REQUIRED
  same_repository_parallel_mutation: FORBIDDEN
  overlapping_allowlists: FORBIDDEN
  shared_generated_output: FORBIDDEN
  shared_evidence_root: FORBIDDEN

scope_checks:
  PlanLoopMCP_dirty_baseline:
    cleanup: FORBIDDEN
    reclassification: FORBIDDEN
    acceptance_as_authorization: FORBIDDEN
  PlanLoopExtension:
    master_goal_write: FORBIDDEN
  Execution_Companion:
    mutation_by_master_goal: FORBIDDEN

The existing PlanLoopMCP dirty baseline is preserved as observed state. A
Start Gate PASS must not claim that it is clean, attributed, or resolved.

## Read-Only Verification Contract

The Start Gate may perform only bounded reads of the declared control
artifacts, acknowledgement records, capsule registry, and active-writer
registry. It may not write a readiness result unless a separate exact output
authorization is provided.

readonly_checks:
  - verify_control_artifact_root_identity_and_permissions
  - verify_exact_output_manifest
  - verify_core_hashes_and_detached_attestations
  - verify_wrapper_semantic_boundary
  - verify_capsule_registry_phase_minus_1_entry
  - verify_three_track_acknowledgements
  - verify_shared_freeze_id
  - verify_active_writer_registry
  - verify_no_active_goal_or_phase_authorization
  - verify_no_scope_expansion

No check may convert a planning artifact, Git observation, acknowledgement, or
registry entry into mutation authorization.

## Fail-Closed Conditions

blocked_reasons:
  - control_artifact_root_missing_or_mutable
  - control_artifact_hash_mismatch
  - detached_attestation_mismatch
  - wrapper_contract_mismatch
  - capsule_registry_hash_mismatch
  - phase_minus_1_entry_missing
  - acknowledgement_missing
  - acknowledgement_owner_unresolved
  - shared_freeze_id_mismatch
  - active_writer_state_unresolved
  - conflicting_writer_detected
  - overlapping_allowlist_detected
  - active_authorization_found
  - product_repo_mutation_authority_detected
  - scope_expansion_detected
  - stale_or_expired_readiness_input

On failure, the gate must not retry, repair, clean, rebind paths, modify
artifacts, or continue to Phase -1.

## Closeout States

PASS:
  goal_start_gate: PASS
  goal_readiness: READY_TO_ORCHESTRATE
  goal_started: false
  phase_minus_1: NOT_STARTED
  runtime_execution: false
  blanket_mutation_authority: false
  first_legal_next_action:
    phase: PHASE_MINUS_1
    authorization: SEPARATE_EXPLICIT_AUTHORIZATION_REQUIRED

BLOCKED:
  goal_start_gate: BLOCKED
  goal_readiness: BLOCKED_REBIND_OR_ACKNOWLEDGEMENT_REQUIRED
  goal_started: false
  phase_minus_1: NOT_STARTED
  runtime_execution: false

Start Gate PASS does not start the Goal and does not authorize Phase -1.

## Goal Edit and Resume Rules

This gate is invalidated by any change to the canonical plan, wrapper
contract, target repository or package, phase dependencies, completion
criteria, exact paths, acknowledgement freeze ID, or active-writer ownership.

resume_or_edit:
  canonical_plan_change: NEW_BINDING_REQUIRED
  wrapper_change: NEW_BINDING_REQUIRED
  phase_dependency_change: NEW_PLAN_VERSION_REQUIRED
  completion_criteria_change: NEW_BINDING_REQUIRED
  repository_or_path_change: NEW_EXECUTION_CAPSULE_REQUIRED
  acknowledgement_change: FRESH_FREEZE_REQUIRED
  automatic_continue_after_mismatch: false

## Authority Boundary

goal_start_gate:
  readiness_validation: ALLOWED_BY_SEPARATE_GATE_EXECUTION
  goal_start: FORBIDDEN
  phase_minus_1_execution: FORBIDDEN
  runtime_execution: FORBIDDEN
  fixture_UI_work: FORBIDDEN
  PlanLoopMCP_product_mutation: FORBIDDEN
  PlanLoopExtension_mutation: FORBIDDEN
  Execution_Companion_mutation: FORBIDDEN
  git_mutation: FORBIDDEN
  network: FORBIDDEN
  cleanup: FORBIDDEN
  retry: FORBIDDEN
  scope_expansion: FORBIDDEN

The highest state this gate can establish is READY_TO_ORCHESTRATE. A later,
separate named-human authorization is required to start the Goal, and the
first authorized phase must be Phase -1 validation only.
