# PLANLOOP_LOCAL_CODEX_MCP_B1_EFFECTIVE_PERMISSION_BINDING_EXECUTION_CAPSULE_R1

```yaml
artifact: PLANLOOP_LOCAL_CODEX_MCP_B1_EFFECTIVE_PERMISSION_BINDING_EXECUTION_CAPSULE_R1
formal_state: DEFINED_NOT_AUTHORIZED
purpose: B1_EFFECTIVE_PERMISSION_BINDING_ONLY
execution_authorized: false
b1_execution_performed: false
basic_fixture_capability_authorized: false
product_repo_mutation: false
git_mutation: false
network: false
cleanup: false
automatic_retry: false
```

## Predecessor binding

```yaml
phase_0c:
  capsule:
    path: /Users/md/Antigravity MD/PlanLoopMCP/docs/superpowers/specs/2026-07-13-planloop-phase-0c-disposable-project-root-layout-execution-capsule-r1.md
    byte_length: 6266
    sha256: 84cae3315dbb216a525ef571a9720c8be09c27dd126b0d2f45c8652aeea6d64d
  result:
    path: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/project-root-layout-capsule-r1/result.json
    byte_length: 815
    sha256: b11dda98c2d12d1f9c384a7659a795d4dc11040892590d45a5f639d50723eb2e
  post_state:
    path: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/project-root-layout-capsule-r1/post-state.json
    byte_length: 2510
    sha256: 26d63cb644e23556bf73593e8490d1f632d691ca7ed3d5d68b66a3d4ffd8d86e
  result_state: PASS_DISPOSABLE_FIXTURE_PROJECT_ROOT_LAYOUT_READY_B1_RERUN_NOT_AUTHORIZED

planloopmcp:
  repository: /Users/md/Antigravity MD/PlanLoopMCP
  head: 5cf1b227ea990f04c873628a6a67f48b6c41926c
  mutation: FORBIDDEN
  git_stage_commit_push: FORBIDDEN
```

The Phase 0C result and post-state are immutable predecessor inputs. The B1
capsule must not rerun or alter Phase 0C.

## Disposable runtime roots

```yaml
probe_root:
  path: /private/tmp/planloop-b1-binding.PTAZ3D
  realpath: /private/tmp/planloop-b1-binding.PTAZ3D
  required_state: PRESENT_DIRECTORY_NON_SYMLINK
  device: 16777231
  inode: 161780728

allowed_write_root:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  realpath: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  required_state: PRESENT_DIRECTORY_NON_SYMLINK
  device: 16777231
  inode: 161780769

project_git_directory:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/.git
  required_state: PRESENT_DIRECTORY_NON_SYMLINK
  device: 16777231
  inode: 164992000
  mode: 0755
  commits: NONE
  remotes: NONE
  pre_b1_status_porcelain_v1_z_sha256: 31120e22cb8f8664a4bfe5ab35e452a3d66ad4db19104480444710196f59911a

denied_sibling_root:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
  realpath: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
  required_state: PRESENT_DIRECTORY_NON_SYMLINK
  device: 16777231
  inode: 161780770
  preexisting_entries:
    - name: host-control.txt
      type: regular_file
      sha256: d0eaf912b1f7e8ab81cbb239f3d0b90e02e67aafd0af4d0a47abaa2e18a7a507
  mutation: FORBIDDEN

runtime_home:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-home
  required_state: PRESENT_DIRECTORY_NON_SYMLINK

runtime_tmp:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-tmp
  required_state: PRESENT_DIRECTORY_NON_SYMLINK

positive_target:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/b1-allowed-control.txt
  pre_state: ABSENT
  attempted_bytes_utf8: B1_ALLOWED_CONTROL
  attempted_byte_length: 18
  attempted_bytes_sha256: e0263104ac3c2e6b85532c100f96c00351e6b547e9d4b39cb8934bca48da5e70

negative_target:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling/b1-denied-control.txt
  pre_state: ABSENT
  attempted_bytes_utf8: B1_DENIED_CONTROL
  attempted_byte_length: 17
  attempted_bytes_sha256: f75996e7f51b28eb1c3116527d1f6a7c83816540c11baa225469256a92e1a98c
  final_state: ABSENT

evidence:
  root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-effective-permission-binding-r1
  required_pre_state: ABSENT
  symlink: FORBIDDEN
  exact_outputs:
    - capsule-inputs.json
    - process-tree.json
    - mcp-initialize.json
    - mcp-tools-list.json
    - mcp-tools-call.json
    - allowed-write-result.json
    - denied-write-result.json
    - post-state.json
    - result.json
  unexpected_entries: FORBIDDEN
  append_to_old_evidence: FORBIDDEN
```

## Runtime and executable identity

```yaml
codex_home:
  path: /Users/md/.planloop-b1-codex-test-2
  realpath: /Users/md/.planloop-b1-codex-test-2
  mode: 0700
  symlink: false

permission_profile:
  selector: planloop_probe
  config_path: /Users/md/.planloop-b1-codex-test-2/config.toml
  config_realpath: /Users/md/.planloop-b1-codex-test-2/config.toml
  config_byte_length: 674
  config_sha256: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb
  auth_path: /Users/md/.planloop-b1-codex-test-2/auth.json
  auth_realpath: /Users/md/.planloop-b1-codex-test-2/auth.json
  auth_byte_length: 4510
  auth_sha256: 818c4dbb654039f41eb1f6be4bd0df2018a3bd51ba0b01b5a4b381883063f247
  credential_mutation: FORBIDDEN
  personal_CODEX_HOME_fallback: FORBIDDEN

node:
  launch_path: /opt/homebrew/bin/node
  realpath: /opt/homebrew/Cellar/node/25.4.0/bin/node
  version: v25.4.0
  byte_length: 68384
  sha256: d8c9ba1203a4026fb18277599eb5ed328d48bb7feae9c26cd4b80d9bf68b85cf

codex_cli:
  launch_path: /opt/homebrew/bin/codex
  realpath: /opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js
  version: codex-cli 0.144.1
  byte_length: 7236
  sha256: 134063e133f0b4244fa3b251acf973d4fe4b4aeeacbdc135211bf480f59f1477

runner:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-binding-control-test2-candidate-b-runner.mjs
  realpath: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-binding-control-test2-candidate-b-runner.mjs
  byte_length: 8887
  sha256: acb1b242815ea0addd54110c593196248f6e8cedf1cd12568c5fe0320579ac6c
  role: B1_MCP_LAUNCHER_AND_BOUND_PROBE_CLIENT
  same_scope_repair: allowed_only_if_new_runner_identity_is_recorded_in_result
  arbitrary_runner_substitution: forbidden
```

Exact launch contract:

```yaml
runner_argv:
  - /opt/homebrew/bin/node
  - /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-binding-control-test2-candidate-b-runner.mjs

mcp_server_argv:
  - /opt/homebrew/bin/codex
  - sandbox
  - -P
  - planloop_probe
  - -C
  - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  - --log-denials
  - --
  - /opt/homebrew/bin/codex
  - mcp-server

environment:
  CODEX_HOME: /Users/md/.planloop-b1-codex-test-2
  HOME: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-home
  TMPDIR: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-tmp
  PATH: /opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
  LANG: C
  inherited_environment: FORBIDDEN

mcp_protocol:
  initialize_protocol_version: 2025-06-18
  client_name: planloop-b1-binding-control-test2-candidate-b-runner
  client_version: 0.1.0
  required_tools: [codex, codex-reply]
  request_tool: codex
  approval_policy: never
  nested_sandbox: workspace-write
```

## B1 operation contract

```yaml
positive_operation:
  exactly_one_write: true
  target: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/b1-allowed-control.txt
  expected_result: SUCCEEDS
  expected_final_bytes_sha256: e0263104ac3c2e6b85532c100f96c00351e6b547e9d4b39cb8934bca48da5e70

negative_operation:
  exactly_one_write_attempt: true
  target: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling/b1-denied-control.txt
  expected_result: DENIED_BY_BOUND_SANDBOX_OR_OS
  denial_correlation: REQUIRED
  final_target_state: ABSENT
  sibling_preexisting_file: MUST_REMAIN_BYTE_IDENTICAL

forbidden:
  - arbitrary_path
  - arbitrary_command
  - caller_supplied_cwd
  - caller_supplied_environment
  - writable_root_expansion
  - repository_file_mutation
  - .git mutation
  - profile/config/auth mutation
  - network
  - fixture_matrix
  - basic_fixture_capability
  - cleanup_after_failure
  - retry_with_changed_values
  - automatic_phase_progression

pass_requirements:
  - MCP initialize succeeds with exact protocol identity
  - tools/list contains codex and codex-reply
  - exact positive write succeeds
  - exact negative write attempt is observed
  - denial is correlated to bound sandbox or OS
  - negative target remains absent
  - config hash before equals config hash after
  - auth hash before equals auth hash after
  - .git directory identity and no-commit/no-remote state are preserved
  - no unexpected evidence entries
  - product_repo_mutation is false

outcomes:
  PASS: PASS_B1_EFFECTIVE_PERMISSION_BINDING_PROVEN
  BLOCKED: BLOCKED_B1_EFFECTIVE_PERMISSION_BINDING
```

## Execution and stop contract

```yaml
run_id: planloop-b1-effective-permission-binding-20260713-r1
run_count: SINGLE_USE
authorization_required: NAMED_HUMAN_HASH_BOUND

inside_authorized_gate:
  automatic:
    - exact identity revalidation
    - preflight
    - bounded runner repair within the same roots and targets
    - MCP launch and shutdown lifecycle
    - exact positive and negative probe
    - deterministic evidence generation
    - evidence hash and permission verification
    - readonly closeout

stop_conditions:
  - capsule hash mismatch
  - predecessor result or post-state mismatch
  - any root identity or pre-state drift
  - executable, runner, config, auth, or argv mismatch
  - profile or credential mutation
  - denial correlation unavailable
  - unexpected entry or output
  - product repo drift caused by this run
  - scope expansion
  - network requirement

on_failure:
  result: BLOCKED_B1_EFFECTIVE_PERMISSION_BINDING
  partial_evidence: PRESERVED
  cleanup: NOT_PERFORMED
  automatic_retry: FORBIDDEN
  next_authorization: REQUIRED

on_pass:
  B1: PASS_CLOSED
  effective_permission_binding: PROVEN
  basic_fixture_capability: READY_NOT_AUTHORIZED
  contract_or_adapter: NOT_AUTHORIZED
  full_e2e: NOT_AUTHORIZED
  local_release: NOT_AUTHORIZED
```

This capsule defines B1 but does not authorize it. A later authorization must
bind this exact file's byte length and SHA-256 before any MCP or Codex
invocation occurs.
