# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R3_SOURCE_FIX_REBIND_BUILD_ENVELOPE_R1

```yaml
artifact: PLANLOOP_R3_SOURCE_FIX_REBIND_BUILD_ENVELOPE_R1
supersedes:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r3-source-fix-rebind-build-envelope.md
  byte_length: 6340
  sha256: 31203f1aed922b3255ebea134cc8b0332c123892729b914fff9068e81184d6c6
formal_state: R3_R1_SOURCE_FIX_REBIND_BUILD_DEFINED_NOT_AUTHORIZED
source_fix_authorized: false
build_authorized: false
fixture_execution_authorized: false
```

## Superseding correction

The previous R3 attempt failed before any filesystem mutation because it tried
to create `R3/src` before creating the R3 parent root. This R1 correction binds
the materialization order explicitly:

```yaml
materialization_order:
  - verify_all_r3_roots_absent
  - mkdir: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3
    mode: "0700"
  - mkdir_children:
      - src
      - bin
      - build
      - evidence
    mode: "0700"
  - write_exact_source_and_fault_files
  - chmod_source_files: "0600"
```

No other source, root, path, or failure policy changes.

## Exact source binding

```yaml
preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/src/fixture-proof-controller.c
  byte_length: 51816
  sha256: a6e10db12bcdc7ba2e29e121f1420303812014fbfd738facb7b5a08c16767846

postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/src/fixture-proof-controller.c
  byte_length: 51854
  sha256: 40cbc478633985ef7bd954f42e0dbb26ffc85e9aa0ed8b1a740389a972a4873c

permitted_delta:
  path_substitutions: 9
  absent_acl_ENOENT_insertions: 2
  all_other_source_bytes_match: true
  freeform_editing: false

fault_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/src/fault-injection-shim.c
  byte_length: 4394
  sha256: 73dbb61a27a555c3c3b428178498486e21912de690282d72f879275ca6c9570a
```

## Exact roots and scope

```yaml
build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3
fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3
required_pre_state: ABSENT
old_r2_root_mutation: forbidden
fixture_execution: forbidden
binary_execution: forbidden
network: forbidden
product_repo_mutation: forbidden
Git: forbidden
cleanup: forbidden
automatic_retry: forbidden
```

Allowed build outputs are exactly the R3 `src`, `bin`, `build`, and `evidence`
closure defined by the predecessor R3 envelope. This R1 correction may build
the controller and fault shim and create their static-review/build-attestation
evidence, but it may not execute either binary or create the R3 fixture root.

```yaml
pass_result: PASS_R3_R1_CONTROLLER_SOURCE_FIX_REBOUND_AND_BUILT
next_required: NEW_R3_FIXTURE_PROOF_EXECUTION_BINDING
```
