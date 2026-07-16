# PLANLOOP_EXTENSION_NARROW_PROJECT_ROADMAP_DOCS_UPDATE_GATE

## Gate State

```yaml
gate: PLANLOOP_EXTENSION_NARROW_PROJECT_ROADMAP_DOCS_UPDATE_GATE
mode: DOCS_ONLY_NARROW_UPDATE_GATE
target_file: docs/PROJECT_ROADMAP.md
formal_state: NARROW_ROADMAP_UPDATE_GATE_DEFINED_NOT_AUTHORIZED

architecture_baseline: ACCEPTED
freeze_terms: DECISION_COMPLETE
roadmap_update_authorized: false
implementation_authorized_by_gate_definition: false
runtime_execution_authorized: false
cross_repo_implementation_authorized: false

git_actions:
  stage: false
  commit: false
  push: false
  branch: false
  merge: false
  restore: false
  cleanup: false
```

This gate defines the evidence and authorization boundary for one future,
narrow update to `docs/PROJECT_ROADMAP.md`. Defining this gate does not update
the roadmap, authorize the roadmap update, authorize any runtime execution, or
authorize any PlanLoopExtension, Local Adapter, or Execution Companion change.

## Exact Scope

The only permitted future target is:

```text
docs/PROJECT_ROADMAP.md
```

The future update may contain only these semantic changes:

```yaml
permitted_semantic_changes:
  - correct Extension remaining major phase count to 11
  - promote Minimal Local Integration Adapter to an independent phase
  - record local-only Context Capture as parallel work
  - record fixture-only readonly status/evidence UI as parallel work
  - require B1 and fixture proof before live transport or execution integration
  - add Phase 1 baseline drift acceptance contract
  - add Phase 6 contract-freeze integrity and lifecycle requirements
  - add Phase 10 negative E2E matrix and cancellation semantics
  - add closed authorization relation classification and expiry rules
  - preserve the existing readonly `/mcp` public contract
```

The following are outside scope and must cause rejection:

```yaml
forbidden_changes:
  - any file other than docs/PROJECT_ROADMAP.md
  - reattribution of existing dirty hunks
  - deletion, rewriting, or normalization of unrelated existing content
  - changes to public MCP tools or HTTP endpoints
  - runtime execution or process launch
  - Extension, Local Adapter, or Execution Companion implementation
  - staging, committing, pushing, branching, merging, restoring, or cleanup
```

## Authorization Relation

The baseline acceptance classification is a closed enum. A free-form boolean
or operator interpretation is forbidden.

```yaml
authorization_relation:
  classification:
    allowed_values:
      - NOT_AUTHORIZATION_RELATED
      - AUTHORIZATION_GATE_BOUND
      - UNRESOLVED

  NOT_AUTHORIZATION_RELATED:
    authorization_gate_reference: forbidden
    authorization_effect: none

  AUTHORIZATION_GATE_BOUND:
    authorization_gate_reference: exact_required
    authorization_artifact_hash: exact_required
    authorized_scope_hash: exact_required
    authorized_at: exact_required
    expires_at: exact_or_not_applicable_by_gate_policy
    reference_validation: required

  UNRESOLVED:
    baseline_relock_allowed: false
    bound_closeout_allowed: false
```

`NOT_APPLICABLE` for `expires_at` is valid only when the referenced gate
policy explicitly allows a non-expiring authorization. The gate policy
reference and its exact hash are then required. Otherwise `expires_at` must be
exact.

```yaml
authorization_relation_failures:
  authorization_gate_bound_without_valid_reference:
    result: BLOCKED
    reason: authorization_relation_reference_missing_or_invalid

  unresolved_classification:
    result: BLOCKED
    reason: authorization_relation_unresolved

  authorization_scope_mismatch:
    result: BLOCKED
    reason: authorization_relation_scope_mismatch

  unauthorized_not_applicable_expiry:
    result: BLOCKED
    reason: non_expiring_authorization_not_permitted_by_gate_policy
```

## Dirty Baseline Contract

The future gate must capture the complete worktree state before deriving or
applying an authorized roadmap delta. The baseline is evidence, not an
authorization to accept arbitrary existing changes.

```yaml
dirty_baseline_contract:
  worktree_pre_state:
    canonical_hash: exact
    branch: exact
    head: exact
    index_hash: exact
    staged_diff_hash: exact
    unstaged_diff_hash: exact
    untracked_manifest_hash: exact

  existing_roadmap_hunks:
    - hunk_id: exact
      file_path: docs/PROJECT_ROADMAP.md
      base_range: exact
      current_range: exact
      canonical_patch_hash: exact
      preimage_fragment_hash: exact
      current_fragment_hash: exact
      owner:
        lane: exact_or_UNRESOLVED
        authorization_reference: exact_if_applicable

  authorized_new_delta:
    target_file: docs/PROJECT_ROADMAP.md
    target_file_preimage:
      sha256: exact
      byte_length: exact
    canonical_patch:
      bytes: exact
      sha256: exact
      byte_length: exact
    target_file_postimage:
      sha256: exact
      byte_length: exact
    permitted_sections: exact
    permitted_semantic_changes: exact

  post_state_verification:
    target_file_preimage_matched: required
    authorized_patch_applied_exactly: required
    target_file_postimage_matched: required
    existing_owned_hunks_preserved: required
    unowned_hunks_preserved: required
    unrelated_file_delta: forbidden
    new_staged_delta: forbidden
```

Any existing roadmap hunk with unresolved ownership blocks the gate. Existing
hunk identity must not rely on line ranges alone; canonical patch bytes and
content hashes are authoritative when ranges move.

```yaml
baseline_failures:
  - existing_hunk_owner_unresolved
  - existing_hunk_hash_drifted
  - unrelated_worktree_delta_detected
  - unowned_hunk_overwritten
```

On any baseline failure:

```yaml
formal_state: BLOCKED_NARROW_ROADMAP_UPDATE_BASELINE_UNRESOLVED
```

## Exact Patch Integrity

The authorized update is a three-stage binding:

```text
exact preimage
→ exact authorized patch
→ exact postimage
```

The future gate must apply the canonical patch to the exact preimage in memory
before any filesystem write. The resulting bytes must equal the exact bound
postimage. Only then may a separately authorized update operation write the
target file.

```yaml
patch_integrity:
  canonical_bytes_and_newline_rules: exact_required
  apply_patch_to_exact_preimage: required
  resulting_content_must_equal_postimage: required

  preimage_hash_mismatch:
    result: BLOCKED
    reason: target_file_preimage_hash_mismatch

  patch_hash_mismatch:
    result: BLOCKED
    reason: authorized_patch_hash_mismatch

  resulting_postimage_hash_mismatch:
    result: BLOCKED
    reason: target_file_postimage_hash_mismatch
```

The gate must not use semantic patch reconstruction, line-range heuristics, or
implicit newline normalization in place of the exact byte binding.

## Gate Procedure

The future execution of this gate is limited to the following sequence:

1. Capture the exact worktree pre-state using the bound canonical observation
   procedure.
2. Confirm the target file, branch, `HEAD`, index, staged diff, unstaged diff,
   and untracked manifest match the bound pre-state.
3. Enumerate all existing dirty roadmap hunks and bind immutable hunk IDs,
   canonical patch hashes, content hashes, and ownership references.
4. Stop with `BLOCKED_NARROW_ROADMAP_UPDATE_BASELINE_UNRESOLVED` if any existing
   hunk ownership or hash is unresolved.
5. Validate the closed authorization relation classification and expiry rule.
6. Verify the exact target-file preimage and canonical patch hashes.
7. Apply the exact patch to the exact preimage in memory and verify the exact
   postimage hash and byte length.
8. Require a separate explicit authorization for the one target-file write.
9. After that write, recapture worktree state and verify all post-state
   invariants.
10. Stop and mark the gate blocked if any unrelated file, staged delta, owned
    hunk, unowned hunk, preimage, patch, or postimage differs.

Steps 1–7 are validation only. Step 8 is a separate authorization boundary;
this definition does not provide it.

## Post-State Acceptance

Only the following result may close a separately authorized roadmap update:

```yaml
result: PASS_NARROW_PROJECT_ROADMAP_UPDATE
required:
  - target_file_preimage_matched
  - authorized_patch_applied_exactly
  - target_file_postimage_matched
  - existing_owned_hunks_preserved
  - unowned_hunks_preserved
  - unrelated_file_delta: false
  - new_staged_delta: false
  - runtime_execution: NOT_RUN
  - cross_repo_implementation: NOT_RUN
```

Any mismatch must remain fail closed:

```yaml
formal_state: BLOCKED_NARROW_ROADMAP_UPDATE_BASELINE_UNRESOLVED
possible_reasons:
  - existing_hunk_owner_unresolved
  - existing_hunk_hash_drifted
  - target_file_preimage_hash_mismatch
  - authorized_patch_hash_mismatch
  - target_file_postimage_hash_mismatch
  - unowned_hunk_overwritten
  - unrelated_worktree_delta_detected
  - new_staged_delta_detected
  - authorization_relation_reference_missing_or_invalid
  - authorization_relation_unresolved
  - authorization_relation_scope_mismatch
  - non_expiring_authorization_not_permitted_by_gate_policy
```

## Non-Authorization Boundary

This gate definition does not authorize:

```text
modifying docs/PROJECT_ROADMAP.md
modifying any other file
staging or committing the roadmap
publishing or pushing the roadmap
runtime execution
PlanLoopMCP server launch
Codex or MCP invocation
disposable fixture creation
Extension implementation
Local Adapter implementation
Execution Companion implementation
cross-repository changes
```

The gate definition itself is an inspectable governance artifact only. Its
creation must not be reclassified as roadmap update authorization.

## Closeout

```yaml
closeout:
  gate_definition: CREATED
  baseline_binding: NOT_PERFORMED
  roadmap_update: NOT_PERFORMED
  roadmap_update_authorized: false
  runtime_execution: NOT_RUN
  cross_repo_implementation: NOT_RUN
  git:
    target_roadmap_modified_by_this_gate_definition: false
    staged: false
    committed: false
    pushed: false
```
