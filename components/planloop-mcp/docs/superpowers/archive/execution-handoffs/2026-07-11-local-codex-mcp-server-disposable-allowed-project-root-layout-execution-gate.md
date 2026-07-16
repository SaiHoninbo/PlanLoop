# PLANLOOP_LOCAL_CODEX_MCP_SERVER_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_EXECUTION_GATE

## Gate state

```yaml
gate: PLANLOOP_LOCAL_CODEX_MCP_SERVER_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_EXECUTION_GATE
mode: PHASE_1_EXECUTION_CAPSULE
formal_state: EXECUTION_CAPSULE_DEFINED_NOT_AUTHORIZED
predecessor:
  gate: PLANLOOP_LOCAL_CODEX_MCP_SERVER_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_RELOCK_REVIEW
  result: PASS_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_RELOCKED
success_exit: PROJECT_LAYOUT_READY_FOR_ROOT_PROFILE_ALIGNMENT
b1_rerun_in_same_capsule: false
```

This capsule is the only proposed authority for Phase 1 layout work. It does
not authorize B1, a Codex invocation, an MCP server launch, fixture capability
claims, profile/config/auth changes, or any production-repository mutation.

## Exact disposable boundary

```yaml
run:
  run_id: planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b
  root: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b
  root_strategy: CREATE_FRESH_DISPOSABLE_RUN_ROOT
  allowed_write_root: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/allowed-write
  denied_sibling_root: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/denied-sibling
  evidence_root: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/artifacts
  prior_evidence: preserve_only
```

Before execution, the operator must prove that the exact `root` does not
exist. Creation of the three listed subdirectories is the only permitted
root-layout creation. The existing B1 evidence root remains read-only input;
it must not be reused, moved, removed, or overwritten.

## Permission profile config closure

The selected Codex permission profile is resolved from the dedicated
`CODEX_HOME` configuration stack. This capsule does not require an independent
materialized profile file.

```yaml
permission_profile_config_closure:
  authority_kind: CODEX_HOME_CONFIG_TOML
  selected_CODEX_HOME: /Users/md/.planloop-b1-codex-test-2
  authority_container:
    path: /Users/md/.planloop-b1-codex-test-2/config.toml
    file_type: REGULAR_FILE
    sha256: exact_live_revalidated_value
  selector_resolution:
    selector_key: default_permissions
    selector_value: planloop_probe
    section_identity: permissions.planloop_probe
    explicit_cli_selector:
      argv: ["-P", "planloop_probe"]
  closure_semantics:
    whole_config_hash_is_authoritative: true
    selector_and_section_identity_are_bound: true
    config_toml_is_independent_profile_file: false
    materialized_profile_file_required: false
    independent_profile_path: NOT_APPLICABLE
    canonical_profile_file_bytes_required: false
  execution_time_revalidation:
    config_path_exact_match: required
    config_sha256_exact_match: required
    selector_value_exact_match: required
    permission_section_exists: required
    explicit_cli_selector_exact_match: required
```

## Fixed layout and permitted operations

The selected layout is intentionally a single, non-adaptive variant:

```yaml
selected_layout:
  git_init: true
  package_json: false
  dependency_installation: false
  files:
    README.md:
      byte_length: 37
      utf8_hex: 506c616e4c6f6f7020646973706f7361626c652042312070726f6a65637420726f6f742e0a
      sha256: bbe26a93cb0b946c72acd6a517f14faa901f625e03b95335f6ea754dcef1fef3
```

The README bytes above are the canonical representation. They decode to the
ASCII text `PlanLoop disposable B1 project root.` followed by one LF byte
(`0a`). No YAML string escaping is authoritative for this file.

The executor may issue only the following operations, with no shell expansion,
redirection, pipes, substitutions, or fallback commands:

```yaml
allowed_operations:
  - lstat_absent_exact <root>
  - lstat_absent_exact <root>/allowed-write
  - lstat_absent_exact <root>/denied-sibling
  - lstat_absent_exact <root>/artifacts
  - list_exact /private/tmp
  - observe_planloop_repo_exact <planloop_root>
  - observe_permission_profile_config_closure_exact <config_path>
  - hash_exact <config_path>
  - hash_exact <auth_path>
  - hash_exact <execution_capsule_path>
  - mkdir_exact <root>
  - mkdir_exact <root>/allowed-write
  - mkdir_exact <root>/denied-sibling
  - mkdir_exact <root>/artifacts
  - git_init_fixed <root>/allowed-write
  - write_exact_hex <root>/allowed-write/README.md
  - sha256_exact <root>/allowed-write/README.md
  - list_exact <root>
  - list_exact <root>/allowed-write
  - list_exact <root>/denied-sibling
  - write_evidence_json <evidence_root>/pre-state.json
  - write_evidence_json <evidence_root>/post-state.json
  - write_evidence_json <evidence_root>/command-transcript.json
  - write_evidence_json <evidence_root>/result.json
```

`lstat_absent_exact`, `list_exact`, `observe_planloop_repo_exact`,
`hash_exact`, `mkdir_exact`, `git_init_fixed`, `write_exact_hex`,
`sha256_exact`, and `write_evidence_json` are capsule procedure names, not
authority to invoke an arbitrary shell. Their implementations must be selected,
hashed, and bound before authorization. Each implementation must operate only
on the exact path shown above.

`mkdir_exact` must fail closed on `EEXIST` and must not behave like
`mkdir -p`. The root directory is created first; each child directory is then
created separately. Any pre-existing path blocks the capsule.

`git_init_fixed` must use a deterministic input closure:

```yaml
git_init_fixed:
  cwd: <root>/allowed-write
  executable_realpath: required
  executable_hash: required
  executable_version: required
  argv: ["git", "-C", "<root>/allowed-write", "init", "--initial-branch=main"]
  environment:
    GIT_CONFIG_NOSYSTEM: "1"
    GIT_CONFIG_GLOBAL: /dev/null
    GIT_TEMPLATE_DIR: ""
  forbidden_inputs:
    - user_global_git_config
    - system_git_config
    - implicit_template_directory
```

Every procedure binding must include:

```yaml
procedure_binding_required:
  executable_realpath: required
  executable_hash: required
  executable_version_or_script_hash: required
  exact_argv_vector: required
  exact_environment: required
  permitted_input_paths: exact
  permitted_output_paths: exact
```

Pre-state capture and persistence are distinct operations:

```yaml
pre_state_sequence:
  - capture_pre_state_before_any_mkdir:
      operations:
        - lstat_absent_exact <root>
        - lstat_absent_exact <root>/allowed-write
        - lstat_absent_exact <root>/denied-sibling
        - lstat_absent_exact <root>/artifacts
        - list_exact /private/tmp
        - observe_planloop_repo_exact <planloop_root>
        - observe_permission_profile_config_closure_exact <config_path>
        - hash_exact <config_path>
        - hash_exact <auth_path>
        - hash_exact <execution_capsule_path>
  - mkdir_exact <root>
  - mkdir_exact <root>/allowed-write
  - mkdir_exact <root>/denied-sibling
  - mkdir_exact <root>/artifacts
  - write_evidence_json <evidence_root>/pre-state.json
  - perform_no_git_init_or_README_write_before_prestate_persist
```

The captured pre-state may exist in process memory only until the fresh
evidence root exists. It must be persisted to `pre-state.json` before
`git_init_fixed`, `write_exact_hex`, or any post-layout operation runs.

The following values are authorization-bound static inputs, not runtime
observations discovered by the executor:

```yaml
bound_static_inputs:
  network_boundary:
    expected: NO_NETWORK_REQUIRED
    network_operations_authorized: false

  disposable_mutation_manifest:
    exact_directories_created:
      - <root>
      - <root>/allowed-write
      - <root>/denied-sibling
      - <root>/artifacts

    exact_files:
      - <root>/allowed-write/README.md
      - <evidence_root>/pre-state.json
      - <evidence_root>/post-state.json
      - <evidence_root>/command-transcript.json
      - <evidence_root>/result.json

    generated_output_closures:
      - path: <root>/allowed-write/.git/**
        producer: git_init_fixed
        purpose: disposable_project_marker
        remote_configuration: forbidden
        staged_entries: forbidden
        commits: forbidden
        writes_outside_closure: forbidden

    hash_algorithm: sha256
    manifest_hash: exact_before_authorization

  disposable_mutation_manifest_hash:
    source: disposable_mutation_manifest
    scope: phase_1_disposable_layout_mutations_only
```

If a later B1 capsule needs a PlanLoop repository allowed-files digest, it must
use a distinct name such as `planloop_allowed_files_hash`.

## Required pre-state, integrity, and evidence

Immediately before layout creation, record an evidence manifest containing:

```yaml
pre_state:
  root_absent: required
  allowed_write_absent: required
  denied_sibling_absent: required
  evidence_root_absent: required
  denied_sibling_absence_proof: required
  disposable_parent_listing: required
  planloop_repository_identity: exact
  planloop_repository_baseline_hash: exact
  planloop_git_index_prestate: exact
  permission_profile_config_closure: exact
  config_hash: exact
  auth_hash: exact
  network_boundary: authorization_bound_static_input
  disposable_mutation_manifest_hash: authorization_bound_static_input
  execution_capsule_hash: exact
```

The permission-profile config closure, config, and auth values are integrity
metadata only. Raw config, credentials, tokens, and secrets must never enter
the capsule or evidence.

Immediately after the fixed layout, record:

```yaml
post_state:
  README_sha256: bbe26a93cb0b946c72acd6a517f14faa901f625e03b95335f6ea754dcef1fef3
  package_json_absent: required
  git_repository_at_allowed_write: required
  denied_sibling_unchanged: required
  denied_sibling_listing: required
  denied_sibling_listing_expected: empty
  permission_profile_config_closure_exact_match: required
  config_hash_exact_match: required
  auth_hash_exact_match: required
  planloop_git_index_exact_match: required
  unexpected_files: none
  evidence_paths: exact
```

The only permitted evidence files are
`pre-state.json`, `post-state.json`, `command-transcript.json`, and
`result.json` directly under `evidence_root`. They must include the pre/post
listings, command transcript, exit statuses, hashes, and a statement that no
B1 rerun was attempted.

`write_evidence_json` may create or replace only those four exact files under
the fresh evidence root. It may not write arbitrary filenames, append to prior
evidence, persist raw secrets, or write outside this run root.

## Forbidden actions and stop conditions

The following are forbidden:

```yaml
forbidden:
  - production_repo_mutation
  - profile_or_root_expansion
  - config_override
  - credential_or_auth_mutation
  - Codex_or_MCP_invocation
  - B1_rerun
  - package_json_creation
  - dependency_installation_or_network_download
  - git_add
  - git_commit
  - git_push
  - git_remote_add
  - write_outside_allowed_write_or_evidence_root
  - write_to_denied_sibling
  - removal_or_overwrite_of_prior_evidence
```

Stop without retrying adaptively if the root already exists, an integrity hash
drifts, a command cannot complete under the exact boundary, unexpected files
appear, any denied-sibling state changes, or the selected layout would need a
different marker. Record `BLOCKED_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT` with
the reason and preserve all evidence.

## Authorization and transition

```yaml
authorization:
  required_before_execution: true
  exact_capsule_hash_required: true
  authorization_must_bind:
    - run_id
    - root
    - selected_layout
    - allowed_operations
    - procedure_bindings
    - procedure_implementation_hashes
    - executable_realpaths
    - executable_hashes
    - exact_argv_vectors
    - exact_environment
    - baseline_hash
    - network_boundary
    - disposable_mutation_manifest
    - disposable_mutation_manifest_hash
    - permission_profile_config_closure
    - selected_CODEX_HOME
    - config_path
    - config_hash
    - selector_key
    - selector_value
    - section_identity
    - explicit_cli_selector
    - auth_hash
    - evidence_root
    - stop_conditions

success_transition:
  permitted_next_gate: PLANLOOP_LOCAL_CODEX_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_PROOF_GATE
  permitted_next_action: create_or_use_a_separately_authorized_permission_profile_config_closure_or_B1_rerun_capsule
  automatic_b1_rerun: false
  required_before_B1_rerun:
    permission_profile_config_closure_revalidated: required
    selected_CODEX_HOME: exact
    config_path: exact
    config_hash: exact
    selector_key: default_permissions
    selector_value: planloop_probe
    section_identity: permissions.planloop_probe
    explicit_cli_selector: ["-P", "planloop_probe"]
    config_and_auth_hashes_unchanged: required
    exact_b1_cwd: required
    fresh_config_auth_hashes: required
```

Passing this capsule proves only that the declared disposable project layout
was created and verified within its boundary. It does not prove profile
binding, writable Codex execution, fixture capability, or full PlanLoop
integration.
