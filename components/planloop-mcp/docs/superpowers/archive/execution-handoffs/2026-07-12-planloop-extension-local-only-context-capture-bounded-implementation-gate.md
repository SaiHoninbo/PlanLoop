# PLANLOOP_EXTENSION_LOCAL_ONLY_CONTEXT_CAPTURE_BOUNDED_IMPLEMENTATION_GATE

## Gate state

```yaml
gate: PLANLOOP_EXTENSION_LOCAL_ONLY_CONTEXT_CAPTURE_BOUNDED_IMPLEMENTATION_GATE
mode: GOVERNANCE_DOCUMENT_DEFINITION_ONLY
formal_state: >
  PLANLOOP_EXTENSION_LOCAL_ONLY_CONTEXT_CAPTURE_BOUNDED_IMPLEMENTATION_GATE
  _DEFINED_IMPLEMENTATION_NOT_AUTHORIZED

gate_document_creation:
  target_repository: PlanLoopMCP
  only_allowed_file: docs/superpowers/specs/2026-07-12-planloop-extension-local-only-context-capture-bounded-implementation-gate.md
  authorized: true

candidate_branch:
  exact_name: feature/local-only-context-capture
  creation_authorized_by_gate_definition: false
  status: UNRESOLVED_UNTIL_EXPLICIT_AUTHORIZATION

dependency_setup:
  authorized_by_gate_definition: false
build_test_execution:
  authorized_by_gate_definition: false
extension_file_write:
  authorized_by_gate_definition: false
stage_commit_push:
  authorized: false
```

This document defines a bounded implementation gate for local-only Context
Capture. It does not authorize branch creation, dependency setup, source
changes, tests, build commands, runtime activity, or any PlanLoopMCP mutation
beyond creation of this document.

## Repository and baseline binding

The implementation gate must target only the prepared detached worktree:

```yaml
repository:
  path: /Users/md/Antigravity MD/PlanLoopExtension-local-only-fast-lane
  baseline_head: 2545bc2f16dd3f55a54f012c0ade1c00632b193e
  required_initial_state: DETACHED_CLEAN
  branch: NONE
  tracked_dirty_files: 0
  untracked_files: 0
  staged_files: 0

baseline_revalidation:
  head_exact_match: required
  detached_head: required
  branch_absent: required
  clean_status: required
  worktree_registration: required
  original_dirty_worktree_mutation: forbidden
  source_repository_mutation: forbidden
```

Before any later execution authorization, the executor must freshly bind the
worktree HEAD, detached state, status, index, staged diff, unstaged diff, and
worktree registration. Earlier preflight text is not an execution-time
binding.

## Functional boundary

The only bounded lifecycle is:

```text
select → preview → redact → confirm_or_cancel → clear
```

```yaml
functional_boundary:
  selection:
    allowed:
    - user_selected_context_inside_verified_conversation
    rejected:
    - selection_outside_verified_conversation
    - composer_selection
    - unconfirmed_page_content
    - generic_page_capture

  preview:
    mode: USER_EDITABLE_PREVIEW
    user_may_edit: true
    automatic_secret_classifier: NOT_INCLUDED

  confirmation_semantics:
    result: CONFIRMED_IN_MEMORY
    transport: NONE
    localhost_connection: NONE
    execution_trigger: NONE
    Codex_invocation: NONE
    backend_dependency: NONE
    clipboard_write: NONE
    raw_selection_retained_after_confirm: false
    confirmed_redacted_text_in_memory: true

  clear_triggers:
  - explicit_clear
  - cancel
  - Escape
  - SPA_route_change
  - pagehide
  - content_script_teardown

  persistence:
    localStorage: NONE
    sessionStorage: NONE
    indexedDB: NONE
    extension_storage: NONE
    clipboard: NONE
    file_system: NONE
    raw_capture_persistence: NONE
```

Confirm forms only an in-memory redacted value for a future, separately
authorized handoff. It does not create a handoff, execution request, network
message, clipboard value, or persistent record. A future copy action requires
a separate feature slice and gate.

## Exact implementation allowlist

Only these five files may be created or modified by a later implementation
authorization:

```yaml
implementation_allowlist:
  count: 5
  exact_files:
  - path: src/content/chatgpt/contextCapture.ts
    state: NEW
    purpose: capture_lifecycle_state_machine_selection_preview_redaction_clear

  - path: src/content/chatgpt/index.ts
    state: EXISTING_MODIFICATION
    purpose: bounded_content_script_wiring_only

  - path: src/content/chatgpt/styles.css
    state: EXISTING_MODIFICATION
    purpose: bounded_local_capture_preview_ui_only

  - path: tests/unit/contextCapture.test.ts
    state: NEW
    purpose: lifecycle_redaction_and_memory_only_unit_tests

  - path: tests/e2e/context-capture.spec.ts
    state: NEW
    purpose: fixture_based_browser_selection_and_ui_tests

allowlist_rules:
  path_bytes_exact: required
  additional_file: BLOCKED
  modified_file_outside_allowlist: BLOCKED
  manifest_change: forbidden
  package_json_change: forbidden
  lockfile_change: forbidden
  shared_types_change: forbidden
  benchmark_module_change: forbidden
  service_worker: forbidden
  storage_module: forbidden
  popup_or_side_panel: forbidden
  PlanLoopMCP_file_change: forbidden
  Local_Adapter_change: forbidden
  Execution_Companion_change: forbidden
```

Types, state-machine logic, redaction behavior, and lifecycle cleanup must
remain inside `contextCapture.ts` unless a new gate explicitly rebinds the
allowlist. Existing safe-collapse and restore behavior must remain outside the
new feature's mutation surface.

## Required behavioral contract

```yaml
context_capture_contract:
  accepted_selection:
    inside_verified_conversation: true
    outside_conversation: false
    composer: false
    unconfirmed_context: false

  editable_preview:
    user_editable: true
    preview_contains_raw_selection_initially: allowed_before_redaction
    confirm_requires_explicit_user_action: true
    cancel_requires_state_clear: true

  redaction:
    mode: USER_EDITABLE_PREVIEW
    automatic_secret_classifier: NOT_INCLUDED
    raw_selection_after_redaction: false
    only_redacted_value_may_survive_confirm: true

  confirmation:
    result: CONFIRMED_IN_MEMORY
    raw_selection_reference_after_confirm: absent
    redacted_text_reference: in_memory_only
    transport: NONE
    clipboard_write: NONE
    storage_api: NONE

  cleanup:
    explicit_clear: required
    cancel: required
    Escape: required
    route_change: required
    pagehide: required
    content_script_teardown: required
    duplicate_ui_after_reopen: forbidden

  focus:
    previous_focus_captured: required
    focus_restored_after_cancel_or_clear: required
```

The implementation must not use `fetch`, WebSocket, localhost URLs, Chrome
storage APIs, Web Storage, IndexedDB, clipboard-write APIs, or any execution
or handoff protocol.

## Required negative and preservation tests

The later implementation gate must bind tests covering all cases below:

```yaml
context_capture_tests:
- selection_inside_conversation_is_accepted
- selection_outside_conversation_is_rejected
- composer_selection_is_rejected
- multiline_and_code_block_text_preserved
- preview_is_editable
- confirm_retains_only_redacted_in_memory_value
- cancel_clears_all_capture_state
- route_change_clears_all_capture_state
- pagehide_clears_all_capture_state
- no_storage_API_used
- no_fetch_WebSocket_or_localhost_connection
- no_clipboard_write
- repeated_open_does_not_duplicate_UI
- focus_returns_to_previous_element
- Escape_cancels_and_clears
- existing_safe_collapse_restore_remains_functional
```

Unit tests must exercise the lifecycle and state cleanup without writing files.
E2E tests must use local existing fixtures or in-memory browser content only;
they must not navigate to a live service or initiate a network connection.

## Dependency setup boundary

The prepared worktree currently has no dependency state. Dependency setup is
not authorized by this document, but any later implementation authorization
must use this fixed bounded procedure if setup is separately approved:

```yaml
dependency_setup:
  command:
  - npm
  - ci
  - --offline
  - --ignore-scripts
  - --no-audit
  - --no-fund
  package_json_change: forbidden
  lockfile_change: forbidden
  lifecycle_scripts: forbidden
  registry_network: forbidden
  npm_cache_only: true
  failure_if_cache_incomplete: true
  node_modules:
    state: ignored_local_output
    pre_state_manifest: required
    post_state_manifest: required
```

Online installation, dependency update, registry access, lifecycle scripts, and
automatic retry with a different install mode are forbidden. Offline cache
failure is BLOCKED and requires a new authorization decision.

## Verification commands and generated outputs

The exact verification commands for a later implementation gate are:

```yaml
verification:
  commands:
  - npm run check
  - npm test
  - npm run test:e2e -- tests/e2e/context-capture.spec.ts
  - npm run build

  forbidden:
  - npm run benchmark
  - full benchmark E2E
  - live network runtime
  - Codex invocation
  - Local_Adapter invocation
```

The commands are recorded here but are not authorized by this document.

Generated output must be treated as a separate local-only mutation surface:

```yaml
generated_outputs:
  test-results:
    allowed_only_during_authorized_e2e: true
    pre_state_manifest_required: true
    post_state_manifest_required: true
    cleanup_required_before_closeout: true

  playwright-report:
    allowed_only_during_authorized_e2e: true
    pre_state_manifest_required: true
    post_state_manifest_required: true
    cleanup_required_before_closeout: true

  dist:
    allowed_only_during_authorized_build: true
    pre_state_manifest_required: true
    post_build_manifest_required: true
    cleanup_required_before_closeout: true

  benchmark-results:
    allowed: false
```

A later closeout must prove that generated output is removed or restored to the
bound pre-state. Tracked source files, manifests, package files, and lockfiles
must remain byte-identical except for the exact implementation allowlist.

## Later authorization layers

```yaml
authorization_layers:
  gate_document_creation:
    state: AUTHORIZED
    scope: THIS_DOCUMENT_ONLY

  branch_creation:
    exact_name: feature/local-only-context-capture
    state: NOT_AUTHORIZED
    separate_authorization_required: true

  dependency_setup:
    state: NOT_AUTHORIZED
    separate_authorization_required: true

  implementation:
    state: NOT_AUTHORIZED
    separate_authorization_required: true
    exact_allowlist_required: true

  verification:
    state: NOT_AUTHORIZED
    separate_authorization_required: true
    exact_commands_required: true

  stage_commit_push:
    state: NOT_AUTHORIZED
    separate_authorization_required: true
```

Branch creation must occur before implementation and must be independently
verified. Implementation and verification may be authorized together only if
the authorization explicitly binds the five files, dependency procedure,
generated-output cleanup, and exact commands.

## Fail-closed conditions

```yaml
blocked_state:
  formal_state: BLOCKED_PLANLOOP_EXTENSION_LOCAL_ONLY_CONTEXT_CAPTURE_GATE
  reasons:
  - baseline_head_drifted
  - worktree_not_detached
  - worktree_not_clean
  - candidate_branch_not_explicitly_authorized
  - dependency_cache_incomplete
  - dependency_network_detected
  - package_or_lockfile_drifted
  - implementation_file_outside_allowlist
  - storage_api_detected
  - clipboard_write_detected
  - transport_or_localhost_reference_detected
  - execution_trigger_detected
  - raw_capture_persistence_detected
  - required_test_missing
  - generated_output_not_bound
  - generated_output_cleanup_failed
  - existing_safe_collapse_regression
  - PlanLoopMCP_mutation_detected
```

A blocked result must stop without adding files to the allowlist, changing the
manifest, switching to online dependency setup, or retrying with a different
branch or command.

## Success state for this document

The only closeout produced by this gate-document creation lane is:

```yaml
formal_state: >
  PLANLOOP_EXTENSION_LOCAL_ONLY_CONTEXT_CAPTURE_BOUNDED_IMPLEMENTATION_GATE
  _DEFINED_IMPLEMENTATION_NOT_AUTHORIZED

gate_definition: COMPLETE
candidate_branch: UNRESOLVED_UNTIL_EXPLICIT_AUTHORIZATION
implementation: NOT_AUTHORIZED
dependency_setup: NOT_AUTHORIZED
build_test_execution: NOT_AUTHORIZED
runtime_transport: NONE
raw_capture_persistence: NONE
PlanLoopMCP_mutation: NOT_AUTHORIZED
```

This document does not authorize the Context Capture implementation. It only
establishes the exact bounded contract for a future explicit authorization.
