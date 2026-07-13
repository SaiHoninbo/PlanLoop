# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R9_PRESTATE_REBIND_ENVELOPE

```yaml
artifact: PLANLOOP_R9_FRESH_ROOT_PRESTATE_REBIND_ENVELOPE
formal_state: R9_PRESTATE_REBIND_DEFINED_NOT_AUTHORIZED
supersedes:
  r8_execution_envelope:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r8-execution-authorization-envelope.md
    state: INVALIDATED_PRE_MUTATION_PRESTATE_COLLISION
  r8_build_root:
    path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8
    state: PRESERVED_IMMUTABLE_PRESTATE_FAILURE_HISTORY
    cleanup: forbidden
    reuse: forbidden
source_fix_authorized: false
build_authorized: false
fixture_execution_authorized: false
automatic_retry: false
```

## R8 failure

R8 stopped before fixture mutation with:

```text
BLOCKED_FAIL_CLOSED:preexisting_bound_path:File exists
```

The R8 build root and its partial materialization are preserved as history.
No R8 fixture scenario ran. R9 uses fresh absent roots and does not reuse or
clean R8.

## Exact R9 source derivation

```yaml
controller_source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: 6813ba0b1b3897f44294f31a500ffc3597e253f1b740aa23156d9bfb10440a94

controller_source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: 8079c64e00912b82575faecebfa9098e42e38776da10eea95bec513609b4dfc2
  exact_path_replacement: "20260713-r8 -> 20260713-r9"
  replacement_count: 9
  all_other_bytes_match: true

fault_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8/src/fault-injection-shim.c
  byte_length: 3616
  sha256: c188bd22cbb23448355babe20910a386686c463f7f918ee60cde2e6dcc389e30
  R9_copy_must_match: true

writer_binary:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  byte_length: 35864
  sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
  device: 16777231
  inode: 162316995
  mode: "0755"
```

## Fresh root contract

```yaml
build_root:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9
  pre_state: ABSENT
  symlink: forbidden
  required_subpaths_before_controller_run:
    - src/fixture-proof-controller.c
    - src/fault-injection-shim.c
    - bin/fixture-proof-controller
    - bin/fault-injection-shim.dylib
    - evidence/controller-static-review.json
    - evidence/fault-injection-static-review.json
    - evidence/r9-controller-build-attestation.json
  fixture_evidence_directory: must_not_exist

fixture_root:
  path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r9
  pre_state: ABSENT
  symlink: forbidden

R7_and_R8_roots:
  mutation: forbidden
  cleanup: forbidden
```

Only the exact R9 source materialization, existing exact compiler build,
exact 14-scenario controller invocation, and bound four evidence outputs are
allowed. No product repo, Git, network, layout, B1, Codex, MCP, Adapter,
cleanup, or retry is authorized.

Any mismatch must stop with `BLOCKED_R9_PRESTATE_OR_BINDING_FAILURE`.
