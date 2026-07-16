# PLANLOOP_LOCAL_CODEX_MCP_SERVER_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_AUTHORIZATION_BINDING_PACKAGE

## Binding package state

```yaml
gate: PLANLOOP_LOCAL_CODEX_MCP_SERVER_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_EXECUTION_GATE
package_kind: PHASE_1_AUTHORIZATION_BINDING_PACKAGE
formal_state: BLOCKED_AUTHORIZATION_BINDING_VALUES_UNRESOLVED
authorization_binding_values: UNRESOLVED
explicit_execution_authorization_issued: false
runtime_execution: NOT_RUN
disposable_root_creation: NOT_RUN
codex_or_mcp_invocation: NOT_RUN
b1_rerun_authorized: false

artifact_lifecycle:
  location: PlanLoopMCP repository worktree
  creation_state: UNTRACKED
  staging_authorized: false
  commit_authorized: false
  push_authorized: false
  future_publication: separate_gate_required
```

This package is an authorization-binding snapshot attempt. It does not
authorize Phase 1 runtime execution, disposable root creation, Codex/MCP
invocation, profile/config/auth mutation, B1 rerun, staging, commit, or push.

The package remains blocked after the operator selected the B1 continuation
identity because no exact profile path was mechanically resolvable under the
selected dedicated `CODEX_HOME`. Procedure implementations are selected and
bound below, but they do not authorize execution.

## Capsule reference

```yaml
execution_capsule:
  path: docs/superpowers/specs/2026-07-11-local-codex-mcp-server-disposable-allowed-project-root-layout-execution-gate.md
  sha256: 0a3343c51caa5da4434c8fd604367e086e925a24f4e36c674bd932709390a0fe
  byte_length: 11413
  formal_state: EXECUTION_CAPSULE_DEFINED_NOT_AUTHORIZED

run:
  run_id: planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b
  root: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b
  allowed_write_root: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/allowed-write
  denied_sibling_root: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/denied-sibling
  evidence_root: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/artifacts
  root_absence_observed_before_package_creation: true
```

## Canonical repository baseline

The preparation baseline excludes this binding package content to avoid a
circular hash binding. The package path is allowed only as the expected new
post-creation worktree delta.

```yaml
canonical_git_environment:
  LC_ALL: C
  LANG: C
  GIT_CONFIG_NOSYSTEM: "1"
  GIT_CONFIG_GLOBAL: /dev/null
  GIT_PAGER: cat

planloop_repository_baseline:
  repository_path: /Users/md/Antigravity MD/PlanLoopMCP
  branch: main
  head: 4f6d6edfc69b9d7abc7c001af3e0848aef277715

  index:
    argv: ["git", "ls-files", "--stage", "-z"]
    sha256: 1c938453ba7b7a8d708d6020ca4e3aa2d05aa1da9cfd8a12d337adcc8497045e

  staged_diff:
    argv: ["git", "diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--full-index", "--binary"]
    sha256: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
    byte_length: 0

  unstaged_diff:
    argv: ["git", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--full-index", "--binary"]
    sha256: 2f876cdf2d678d19e8dd588c3b1417103b5df82b2ba61eea156fc26f69b159bb

  status_porcelain_v1_z:
    argv: ["git", "status", "--porcelain=v1", "-z"]
    sha256: 01e034062b57672367ec60ce7da8d9b3c351a395ee028432a15783dac00992df

  untracked_manifest:
    traversal: recursive
    ordering: raw_path_bytes_ascending
    path_encoding: UTF8_OR_ESCAPED_RAW_BYTES
    symlink_policy: hash_link_target_bytes_without_following
    unreadable_entry: BLOCK
    target_binding_package:
      path: docs/superpowers/specs/2026-07-12-local-codex-mcp-server-disposable-allowed-project-root-layout-authorization-binding-package.md
      excluded_from_preparation_baseline: true
    entry_count: 22
    sha256: e6368be609b5063ba1bdab13685f0a14af2f4e1d1ed2c08f3b53065fb25d9389

  canonical_baseline_hash: 069e95b5d75e71df590a57b800d7694796635f29156e429d14125976bd77106b
```

## Dedicated environment resolution

Existing B1 documents are candidate references only. They are not authority for
the selected dedicated environment. The current shell `CODEX_HOME`, newest
directory, and stale document paths are not accepted as selection authority.

```yaml
dedicated_environment_resolution:
  selected_CODEX_HOME: /Users/md/.planloop-b1-codex-test-2
  selection_role: CURRENT_B1_CONTINUATION_IDENTITY
  operator_selected: true
  alternative_CODEX_HOME_selection_authorized: false
  identity_inference_authorized: false
  current_shell_CODEX_HOME_as_authority: false
  most_recent_directory_as_authority: false
  stale_document_path_as_authority: false
  formal_state: BLOCKED_AUTHORIZATION_BINDING_VALUES_UNRESOLVED
  reason: profile_path_not_mechanically_resolved_under_selected_CODEX_HOME

  resolved_selected_environment:
    root: /Users/md/.planloop-b1-codex-test-2
    mode: "700"
    profile:
      path: UNRESOLVED
      sha256: UNRESOLVED
      reason: no_profile_or_permission_profile_file_mechanically_identified_under_selected_CODEX_HOME
    config:
      path: /Users/md/.planloop-b1-codex-test-2/config.toml
      mode: "644"
      byte_length: 674
      sha256: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb
    auth:
      path: /Users/md/.planloop-b1-codex-test-2/auth.json
      mode: "600"
      byte_length: 4510
      sha256: 818c4dbb654039f41eb1f6be4bd0df2018a3bd51ba0b01b5a4b381883063f247
  current_update_scope:
    collected_from_selected_CODEX_HOME_only: true
    unselected_CODEX_HOME_metadata_used: false
```

No raw profile, config, auth, credential, token, or session contents are copied
into this package.

## Procedure implementation binding

```yaml
procedure_implementation_binding:
  formal_state: BOUND_FOR_SNAPSHOT_ONLY
  execution_authorized: false
  implementation_type: fixed_inline_node_runner
  procedure_implementation_hash: 330025182a4edd6f776f01ee69d677a0881957d67dda71f25cc2b56fa2199806
  required_procedures:
    - lstat_absent_exact
    - list_exact
    - observe_planloop_repo_exact
    - hash_exact
    - mkdir_exact
    - git_init_fixed
    - write_exact_hex
    - sha256_exact
    - write_evidence_json
  selected_implementations:
    common_runner:
      executable_realpath: /opt/homebrew/Cellar/node/25.4.0/bin/node
      executable_version: v25.4.0
      executable_sha256: d8c9ba1203a4026fb18277599eb5ed328d48bb7feae9c26cd4b80d9bf68b85cf
      argv_shape: ["/opt/homebrew/Cellar/node/25.4.0/bin/node", "--eval", "<inline_program_bytes>", "<procedure>", "<base64url_json_spec>"]
      exact_environment:
        LC_ALL: C
        LANG: C
        GIT_CONFIG_NOSYSTEM: "1"
        GIT_CONFIG_GLOBAL: /dev/null
        GIT_PAGER: cat
        GIT_TEMPLATE_DIR: ""
      inline_program:
        byte_length: 2841
        sha256: f4748066116f5e10302b26ba9699150d1901373428e24d772c9a344c5d3f4da2
        encoding: base64url
        bytes: >
          Y29uc3QgZnMgPSByZXF1aXJlKCJmcyIpOwpjb25zdCBjcnlwdG8gPSByZXF1aXJlKCJjcnlwdG8iKTsKY29uc3QgY2hpbGRfcHJvY2VzcyA9IHJlcXVpcmUoImNoaWxkX3Byb2Nlc3MiKTsKY29uc3QgcHJvY2VkdXJlID0gcHJvY2Vzcy5hcmd2WzJdOwpjb25zdCBlbmNvZGVkU3BlYyA9IHByb2Nlc3MuYXJndlszXTsKY29uc3Qgc3BlYyA9IEpTT04ucGFyc2UoQnVmZmVyLmZyb20oZW5jb2RlZFNwZWMsICJiYXNlNjR1cmwiKS50b1N0cmluZygidXRmOCIpKTsKY29uc3QgZmFpbCA9IG1lc3NhZ2UgPT4geyB0aHJvdyBuZXcgRXJyb3IobWVzc2FnZSk7IH07CmNvbnN0IGV4YWN0ID0gKGFjdHVhbCwgZXhwZWN0ZWQsIGxhYmVsKSA9PiB7IGlmIChhY3R1YWwgIT09IGV4cGVjdGVkKSBmYWlsKGxhYmVsICsgIiBtaXNtYXRjaCIpOyB9Owpjb25zdCBzaGEyNTYgPSBidWZmZXIgPT4gY3J5cHRvLmNyZWF0ZUhhc2goInNoYTI1NiIpLnVwZGF0ZShidWZmZXIpLmRpZ2VzdCgiaGV4Iik7CmNvbnN0IGxzdGF0ID0gcCA9PiBmcy5sc3RhdFN5bmMocCwgeyB0aHJvd0lmTm9FbnRyeTogZmFsc2UgfSk7CmlmIChwcm9jZWR1cmUgPT09ICJsc3RhdF9hYnNlbnRfZXhhY3QiKSB7CiAgZXhhY3QobHN0YXQoc3BlYy5wYXRoKSwgdW5kZWZpbmVkLCAicGF0aF9hYnNlbmNlIik7Cn0gZWxzZSBpZiAocHJvY2VkdXJlID09PSAibGlzdF9leGFjdCIpIHsKICBjb25zdCBuYW1lcyA9IGZzLnJlYWRkaXJTeW5jKHNwZWMucGF0aCwgeyB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pLm1hcChkID0-ICh7IG5hbWU6IGQubmFtZSwgdHlwZTogZC5pc0RpcmVjdG9yeSgpID8gImRpciIgOiBkLmlzRmlsZSgpID8gImZpbGUiIDogZC5pc1N5bWJvbGljTGluaygpID8gInN5bWxpbmsiIDogIm90aGVyIiB9KSkuc29ydCgoYSxiKSA9PiBCdWZmZXIuY29tcGFyZShCdWZmZXIuZnJvbShhLm5hbWUpLCBCdWZmZXIuZnJvbShiLm5hbWUpKSk7CiAgcHJvY2Vzcy5zdGRvdXQud3JpdGUoSlNPTi5zdHJpbmdpZnkobmFtZXMpKTsKfSBlbHNlIGlmIChwcm9jZWR1cmUgPT09ICJvYnNlcnZlX3BsYW5sb29wX3JlcG9fZXhhY3QiKSB7CiAgY29uc3QgZW52ID0geyAuLi5wcm9jZXNzLmVudiwgTENfQUxMOiAiQyIsIExBTkc6ICJDIiwgR0lUX0NPTkZJR19OT1NZU1RFTTogIjEiLCBHSVRfQ09ORklHX0dMT0JBTDogIi9kZXYvbnVsbCIsIEdJVF9QQUdFUjogImNhdCIgfTsKICBjb25zdCBydW4gPSBhcmdzID0-IGNoaWxkX3Byb2Nlc3Muc3Bhd25TeW5jKHNwZWMuZ2l0X3JlYWxwYXRoLCBhcmdzLCB7IGN3ZDogc3BlYy5yZXBvX3BhdGgsIGVudiwgZW5jb2Rpbmc6ICJidWZmZXIiIH0pLnN0ZG91dDsKICBwcm9jZXNzLnN0ZG91dC53cml0ZShKU09OLnN0cmluZ2lmeSh7IGJyYW5jaDogcnVuKFsiYnJhbmNoIiwiLS1zaG93LWN1cnJlbnQiXSkudG9TdHJpbmcoInV0ZjgiKS50cmltKCksIGhlYWQ6IHJ1bihbInJldi1wYXJzZSIsIkhFQUQiXSkudG9TdHJpbmcoInV0ZjgiKS50cmltKCksIGluZGV4X3NoYTI1Njogc2hhMjU2KHJ1bihbImxzLWZpbGVzIiwiLS1zdGFnZSIsIi16Il0pKSwgc3RhZ2VkX2RpZmZfc2hhMjU2OiBzaGEyNTYocnVuKFsiZGlmZiIsIi0tY2FjaGVkIiwiLS1uby1jb2xvciIsIi0tbm8tZXh0LWRpZmYiLCItLW5vLXRleHRjb252IiwiLS1uby1yZW5hbWVzIiwiLS1mdWxsLWluZGV4IiwiLS1iaW5hcnkiXSkpLCB1bnN0YWdlZF9kaWZmX3NoYTI1Njogc2hhMjU2KHJ1bihbImRpZmYiLCItLW5vLWNvbG9yIiwiLS1uby1leHQtZGlmZiIsIi0tbm8tdGV4dGNvbnYiLCItLW5vLXJlbmFtZXMiLCItLWZ1bGwtaW5kZXgiLCItLWJpbmFyeSJdKSkgfSkpOwp9IGVsc2UgaWYgKHByb2NlZHVyZSA9PT0gImhhc2hfZXhhY3QiIHx8IHByb2NlZHVyZSA9PT0gInNoYTI1Nl9leGFjdCIpIHsKICBwcm9jZXNzLnN0ZG91dC53cml0ZShzaGEyNTYoZnMucmVhZEZpbGVTeW5jKHNwZWMucGF0aCkpKTsKfSBlbHNlIGlmIChwcm9jZWR1cmUgPT09ICJta2Rpcl9leGFjdCIpIHsKICBmcy5ta2RpclN5bmMoc3BlYy5wYXRoLCB7IHJlY3Vyc2l2ZTogZmFsc2UsIG1vZGU6IHNwZWMubW9kZSA_PyAwbzcwMCB9KTsKfSBlbHNlIGlmIChwcm9jZWR1cmUgPT09ICJnaXRfaW5pdF9maXhlZCIpIHsKICBjb25zdCBlbnYgPSB7IExDX0FMTDogIkMiLCBMQU5HOiAiQyIsIEdJVF9DT05GSUdfTk9TWVNURU06ICIxIiwgR0lUX0NPTkZJR19HTE9CQUw6ICIvZGV2L251bGwiLCBHSVRfVEVNUExBVEVfRElSOiAiIiwgR0lUX1BBR0VSOiAiY2F0IiwgUEFUSDogcHJvY2Vzcy5lbnYuUEFUSCA_PyAiIiB9OwogIGNvbnN0IHJlc3VsdCA9IGNoaWxkX3Byb2Nlc3Muc3Bhd25TeW5jKHNwZWMuZ2l0X3JlYWxwYXRoLCBbIi1DIiwgc3BlYy5jd2QsICJpbml0IiwgIi0taW5pdGlhbC1icmFuY2g9bWFpbiJdLCB7IGVudiwgZW5jb2Rpbmc6ICJ1dGY4IiB9KTsKICBpZiAocmVzdWx0LnN0YXR1cyAhPT0gMCkgZmFpbCgiZ2l0X2luaXRfZmFpbGVkIik7Cn0gZWxzZSBpZiAocHJvY2VkdXJlID09PSAid3JpdGVfZXhhY3RfaGV4IikgewogIGZzLndyaXRlRmlsZVN5bmMoc3BlYy5wYXRoLCBCdWZmZXIuZnJvbShzcGVjLmhleCwgImhleCIpLCB7IGZsYWc6ICJ3eCIsIG1vZGU6IHNwZWMubW9kZSA_PyAwbzY0NCB9KTsKfSBlbHNlIGlmIChwcm9jZWR1cmUgPT09ICJ3cml0ZV9ldmlkZW5jZV9qc29uIikgewogIGZzLndyaXRlRmlsZVN5bmMoc3BlYy5wYXRoLCBKU09OLnN0cmluZ2lmeShzcGVjLmRvY3VtZW50LCBudWxsLCAyKSArICJcbiIsIHsgZmxhZzogInd4IiwgbW9kZTogc3BlYy5tb2RlID8_IDBvNjQ0IH0pOwp9IGVsc2UgewogIGZhaWwoInVua25vd25fcHJvY2VkdXJlIik7Cn0K
    git_executable:
      realpath: /usr/bin/git
      version: git version 2.54.0 (Apple Git-156)
      sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
    permitted_inputs_outputs:
      lstat_absent_exact:
        inputs: exact_path_only
        outputs: absence_status_only
      list_exact:
        inputs: exact_directory_only
        outputs: deterministic_json_listing
      observe_planloop_repo_exact:
        inputs: /Users/md/Antigravity MD/PlanLoopMCP
        outputs: deterministic_repo_truth_json
      hash_exact:
        inputs: exact_file_only
        outputs: sha256_hex
      mkdir_exact:
        inputs: exact_path_only
        outputs: exact_directory_creation_only
      git_init_fixed:
        inputs: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/allowed-write
        outputs: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/allowed-write/.git/**
      write_exact_hex:
        inputs: fixed_hex_payload
        outputs: exact_target_file_only
      sha256_exact:
        inputs: exact_file_only
        outputs: sha256_hex
      write_evidence_json:
        inputs: fixed_json_document
        outputs: exact_evidence_file_only
```

These procedure implementations are bound as snapshot inputs only. This
package still does not authorize their execution.

## Static capsule bindings

```yaml
README_md:
  byte_length: 37
  utf8_hex: 506c616e4c6f6f7020646973706f7361626c652042312070726f6a65637420726f6f742e0a
  sha256: bbe26a93cb0b946c72acd6a517f14faa901f625e03b95335f6ea754dcef1fef3

network_boundary:
  expected: NO_NETWORK_REQUIRED
  network_operations_authorized: false

disposable_mutation_manifest:
  exact_directories_created:
    - /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b
    - /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/allowed-write
    - /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/denied-sibling
    - /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/artifacts
  exact_files:
    - /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/allowed-write/README.md
    - /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/artifacts/pre-state.json
    - /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/artifacts/post-state.json
    - /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/artifacts/command-transcript.json
    - /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/artifacts/result.json
  generated_output_closures:
    - path: /private/tmp/planloop-b1-layout-1134894e-543f-4011-add1-2a6da5bc110b/allowed-write/.git/**
      producer: git_init_fixed
      purpose: disposable_project_marker
      remote_configuration: forbidden
      staged_entries: forbidden
      commits: forbidden
      writes_outside_closure: forbidden
  manifest_hash_algorithm: sha256
  manifest_hash_input: canonical_json
  manifest_hash: dc3139ab1a7d6ca7f9ffe109312eea461d6d85ccac9c381c410ee6095767d218
```

## Volatile revalidation requirement

```yaml
authorization_revalidation:
  required_before_explicit_authorization: true
  required_immediately_before_execution: true
  exact_match_required:
    - root_absence
    - baseline_hash
    - index_prestate
    - selected_CODEX_HOME_identity
    - profile_hash
    - config_hash
    - auth_hash
    - capsule_hash
    - mutation_manifest_hash
    - procedure_implementation_hashes
```

This blocked package does not remove the need for execution-time prechecks.

## Post-update baseline verification

The same canonicalization rules were used after updating this package. The
binding package content remains excluded from the repository baseline hash, and
the binding package SHA-256 is recorded separately by the operator.

```yaml
post_update_baseline_verification:
  binding_package_state: UNTRACKED
  binding_package_content_excluded_from_baseline_hash: true
  binding_package_path_recorded_as_expected_delta: true

  branch:
    value: main
    matches_preparation: true
  head:
    value: 4f6d6edfc69b9d7abc7c001af3e0848aef277715
    matches_preparation: true
  index:
    sha256: 1c938453ba7b7a8d708d6020ca4e3aa2d05aa1da9cfd8a12d337adcc8497045e
    matches_preparation: true
  staged_diff:
    sha256: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
    matches_preparation: true
  untracked_manifest_excluding_binding:
    sha256: e6368be609b5063ba1bdab13685f0a14af2f4e1d1ed2c08f3b53065fb25d9389
    matches_preparation: true
  unstaged_diff:
    preparation_sha256: 2f876cdf2d678d19e8dd588c3b1417103b5df82b2ba61eea156fc26f69b159bb
    post_update_sha256: a35b26151b6acbc4c124c7684a57b14b51e36563e1aa918dba754da84541e93d
    matches_preparation: false

  canonical_baseline_hash_excluding_binding:
    preparation_sha256: 069e95b5d75e71df590a57b800d7694796635f29156e429d14125976bd77106b
    post_update_sha256: 2ba2a58c26a49fefc9a9cca6e151df87d4ed15b43fa61ca09a1e74421735ba6b
    matches_preparation: false

  result: BLOCKED
  reason: planloop_unstaged_diff_drift_detected_during_binding_update
```

## Secret scan boundary

```yaml
secret_scan:
  raw_match_output_persisted: false
  result:
    suspected_secret_matches: 0
  scanned_paths:
    - docs/superpowers/specs/2026-07-12-local-codex-mcp-server-disposable-allowed-project-root-layout-authorization-binding-package.md
  auth_file_contents_scanned_or_copied: false
```

Only file metadata and cryptographic hashes are recorded for auth/config
candidate files. Raw auth file contents were not copied into this package.

## Closeout

```yaml
closeout:
  formal_state: BLOCKED_AUTHORIZATION_BINDING_VALUES_UNRESOLVED
  authorization_binding_values: UNRESOLVED
  unresolved_reasons:
    - profile_path_not_mechanically_resolved_under_selected_CODEX_HOME
    - planloop_unstaged_diff_drift_detected_during_binding_update

  explicit_execution_authorization_issued: false
  runtime_execution: NOT_RUN
  disposable_root_creation: NOT_RUN
  git_init_in_disposable_root: NOT_RUN
  profile_config_or_auth_mutation: NOT_RUN
  codex_or_mcp_invocation: NOT_RUN
  b1_rerun_authorized: false

  git:
    binding_package: UNTRACKED
    staged: false
    committed: false
    pushed: false
```
