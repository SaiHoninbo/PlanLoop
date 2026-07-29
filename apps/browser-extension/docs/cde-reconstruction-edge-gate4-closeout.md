# C／D／E Reconstruction — Edge Gate 4 Closeout

```yaml
result: PASS_PL_BROWSER_EXTENSION_CDE_RECONSTRUCTION_EDGE_GATE4_GPL_MA_FAST_V1
workflow_state: CLOSED_PASS_LOCAL_UNCOMMITTED
current_action: NONE
publication_state: NOT_COMMITTED
canonical_write: NOT_EVIDENCED
commit_authorized: false
push_authorized: false
```

## Authority and containment

```yaml
authorization:
  primary: AUTH_PL_BROWSER_EXTENSION_CDE_RECONSTRUCTION_EDGE_GATE4_GPL_MA_FAST_V1_20260729
  baseline_amendment: AUTH_PL_BROWSER_EXTENSION_CDE_RECONSTRUCTION_EDGE_GATE4_BASELINE_V2_20260729
canonical:
  path: /Users/md/Antigravity MD/PlanLoop
  remote: https://github.com/SaiHoninbo/PlanLoop.git
  branch: main
  head: 38d324f69123d88758f214b5a3cfda2b4468d966
isolated_worktree:
  path: /private/tmp/planloop-browser-extension-cde-reconstruction-edge-gate4-v1
  base: 38d324f69123d88758f214b5a3cfda2b4468d966
  canonical_write: forbidden
  stage_commit_push: forbidden
forbidden_changes:
  package_lock: unchanged
  dependencies: unchanged
  permissions: unchanged
  host_permissions: unchanged
  managed_chrome_policy: unchanged
  chromium_download: none
  quick_actions_source: untouched
```

The isolated worktree was created from the verified canonical HEAD without copying or importing canonical dirty files. No writer overlap was found on the approved paths during preflight.

## Frozen canonical dirty baseline

The approved baseline was frozen before worktree creation as the complete 87-entry status/path manifest. The exact baseline manifest digest recorded during preflight was:

```yaml
entry_count: 87
staged_files: 0
manifest_sha256: 18752a5384204fe6e41fd34d0df951f71b43893d36f6c9b7bc08d6e554ff6740
treatment: PRESERVE_NOT_IMPORT
```

The final canonical readback remained 87 entries, with no staged files. The complete status/path list was unchanged:

```text
 M apps/browser-extension/src/content/chatgpt/quickActionBar.ts
 M apps/browser-extension/tests/unit/quickActionBar.test.ts
 M apps/cloud/src/app.ts
 M apps/cloud/src/controlPlaneService.ts
 M apps/cloud/src/deviceService.ts
 M apps/cloud/src/providerBinding.ts
 M apps/cloud/src/runtimeConfig.ts
 M apps/cloud/src/server.ts
 M apps/cloud/src/stores/prismaControlPlaneStore.ts
 M apps/cloud/src/stores/prismaDeviceStore.ts
 M apps/cloud/src/stores/prismaMembershipStore.ts
 M apps/cloud/src/stores/prismaProviderCandidateStore.ts
 M apps/cloud/tests/apiContract.test.ts
 M apps/cloud/tests/controlPlane.test.ts
 M apps/cloud/tests/deviceService.test.ts
 M apps/cloud/tests/helpers/prismaFixtures.ts
 M apps/cloud/tests/prismaDeviceLifecycle.integration.test.ts
 M apps/cloud/tests/prismaProviderMembership.integration.test.ts
 M apps/cloud/tests/providerBinding.test.ts
 M apps/cloud/tests/runtimeConfig.test.ts
 M apps/desktop-macos/README.md
 M apps/desktop-macos/Runtime/runtime-manifest.json
 M apps/desktop-macos/Sources/PlanLoopDesktop/Models/AppModels.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Services/BundleRuntimeLocator.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Services/CloudDeviceClient.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Services/DesktopIdentityLifecycleService.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Services/DeviceIdentityStore.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Services/KeychainStore.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Services/OAuthPKCEClient.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Services/PlanLoopRuntimeService.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Services/RuntimeCommandBuilder.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Stores/DesktopStore.swift
 M apps/desktop-macos/Sources/PlanLoopDesktop/Views/SettingsView.swift
 M apps/desktop-macos/Tests/PlanLoopDesktopTests/DesktopIdentityLifecycleServiceTests.swift
 M apps/desktop-macos/Tests/PlanLoopDesktopTests/OAuthPKCEClientTests.swift
 M apps/desktop-macos/Tests/PlanLoopDesktopTests/RuntimeCommandBuilderTests.swift
 M apps/desktop-macos/script/build_and_run.sh
 M components/planloop-mcp/README.md
 M components/planloop-mcp/README.zh-TW.md
 M components/planloop-mcp/docs/runtime-capability-matrix.md
 M components/planloop-mcp/docs/status-contract.md
 M components/planloop-mcp/scripts/manage-mcp-roots.sh
 M components/planloop-mcp/src/config.ts
 M components/planloop-mcp/src/controlPlaneClient.ts
 M components/planloop-mcp/src/controlledAuthority.ts
 M components/planloop-mcp/src/index.ts
 M components/planloop-mcp/src/policy.ts
 M components/planloop-mcp/src/status.ts
 M components/planloop-mcp/src/tools/searchText.ts
 M components/planloop-mcp/tests/controlPlaneClient.test.ts
 M components/planloop-mcp/tests/controlledAuthority.test.ts
 M components/planloop-mcp/tests/root-manager.test.sh
 M components/planloop-mcp/tests/status.test.ts
 M docs/PL_CONTROL_PLANE_G1_CLOSEOUT_GATE_V1.yaml
 M packages/shared-contracts/src/controlPlane.ts
 M packages/shared-contracts/tests/contracts.test.ts
?? .codebase-memory/.gitattributes
?? .codebase-memory/artifact.json
?? .codebase-memory/graph.db.zst
?? apps/desktop-macos/Sources/PlanLoopDesktop/Services/LifecycleTraceFileChannel.swift
?? apps/desktop-macos/Sources/PlanLoopDesktop/Services/ManagedMCPRuntimeConfigurationStore.swift
?? apps/desktop-macos/Tests/PlanLoopDesktopTests/CloudDeviceClientTests.swift
?? apps/desktop-macos/Tests/PlanLoopDesktopTests/DeviceIdentityStoreTests.swift
?? apps/desktop-macos/Tests/PlanLoopDesktopTests/KeychainStoreTests.swift
?? apps/desktop-macos/Tests/PlanLoopDesktopTests/LifecycleTraceFileChannelTests.swift
?? apps/desktop-macos/Tests/PlanLoopDesktopTests/ManagedMCPRuntimeConfigurationStoreTests.swift
?? apps/desktop-macos/Tests/PlanLoopDesktopTests/PlanLoopRuntimeServiceTests.swift
?? components/planloop-mcp/src/searchEngine.ts
?? components/planloop-mcp/tests/searchEngine.test.ts
?? docs/PL_CONTROL_PLANE_G1_A_EXACT_CLOUD_ENDPOINT_RESTORATION_AND_VERIFICATION_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_A_INTERNAL_BETA_RUNTIME_AND_TUNNEL_RESOURCE_BOOTSTRAP_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_CANONICAL_LIVE_EVIDENCE_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_CLEAN_COMMITTED_MCP_SNAPSHOT_PROVENANCE_REBIND_AND_PARENT_RECOVERY_RESUME_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_DESKTOP_ENROLLMENT_403_NONSECRET_TRACE_AND_LOCALIZATION_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_DESKTOP_KEYCHAIN_INTERACTION_RUNTIME_REPAIR_V2.yaml
?? docs/PL_CONTROL_PLANE_G1_DESKTOP_KEYCHAIN_OPERATION_LOCALIZATION_AND_REPAIR_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_DESKTOP_LIFECYCLE_RUNTIME_INSTRUMENTATION_AND_REGRESSION_REPAIR_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_DESKTOP_OAUTH_FACTORY_MAIN_ACTOR_BOUNDARY_AND_PARENT_RECOVERY_RESUME_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_DESKTOP_PROVIDER_DISCOVERY_RUNTIME_REPAIR_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_ENROLLMENT_CHALLENGE_MEMBERSHIP_RESOLUTION_NONSECRET_TRACE_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_EXPIRED_ENROLLMENT_IDEMPOTENT_RENEWAL_AND_V3_RESUME_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_FINAL_CLOSEOUT_ACCEPTANCE_CANDIDATE_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_INTERNAL_BETA_OAUTH_PRINCIPAL_OWNER_MEMBERSHIP_CLAIM_AND_V3_RESUME_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_PENDING_ENROLLMENT_IN_PROCESS_APPROVAL_CONTEXT_AND_V3_RESUME_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_PROVIDER_DISCOVERY_RESPONSE_CONTRACT_REPAIR_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_WEB_GPT_DEVICE_BOUND_ACCESS_OAUTH_TRANSPORT_V1.yaml
?? docs/PL_CONTROL_PLANE_G1_WEB_GPT_DEVICE_BOUND_ACCESS_OAUTH_TRANSPORT_V1_ACCEPTANCE.yaml
```

Quick Actions baseline hashes were unchanged in the canonical worktree:

```yaml
apps/browser-extension/src/content/chatgpt/quickActionBar.ts: be191c226fa63ad515409644fe96c86c6dca16b7bdf6ca40e69fcbbacc8749e2
apps/browser-extension/tests/unit/quickActionBar.test.ts: 6ff10e43468de49d045ab6bf661f3719a6d4e15ebc755ff26f45177d8d46dfa9
```

## Reconstructed scope

### C — packaging and Edge parity

- Added explicit `manifest.edge.json` with `minimum_edge_version: 141` and parity permissions/hosts.
- Made manifest generation select `PLANLOOP_BROWSER=chrome|edge` with Chrome as the default.
- Added deterministic Chrome and Edge ZIP packaging and package verification scripts.
- Added manifest/package contract coverage without changing dependencies, lockfile, permissions, or production host scope.

### D — trust and control UX

- Added first-use onboarding, local-only privacy copy, keyboard tab navigation, and closed-by-default optional diagnostics.
- Added visible collapsed count, direct restore compatibility, and an explicit review-before-restore confirmation path.
- Added fail-open copy and once-per-runtime status behavior.
- Added diagnostic marker opt-in behavior; optional details are absent when diagnostics are disabled.

### E — Edge Playwright runtime

- Added explicit Edge executable selection with absolute executable validation and fail-closed invalid/missing runtime handling.
- Preserved bundled Chromium default behavior when no selector is provided.
- Made persistent E2E profiles disposable and removed after each fixture.

## Verification evidence

```yaml
node: v26.5.0
npm: 11.17.0
playwright: 1.61.1
edge: Microsoft Edge 150.0.4078.99
external_requests: 0
```

Commands and results:

```text
npm ci --ignore-scripts --no-audit --no-fund             PASS (isolated worktree only)
npm run check                                            PASS
npm test -- --reporter=dot                              PASS — 30 files / 139 tests
npm run build                                            PASS
npm run verify:packages                                 PASS
npm run package:extensions                              PASS
deterministic ZIP hash comparison                       PASS
  chrome: 65d1f49604f68b0ae8f1bff454f6c7d4a8ae4844f2e614fbf21763d23953205e
  edge:   c3c8e329563e07bdeab48999925aeb4e83fb8eee6db38da42af50e0a73b7e700
PLANLOOP_E2E_BROWSER=edge npm run test:e2e              PASS — 36 passed / 1 skip / 0 failed
Edge local rendered smoke                               PASS — Side Panel structure/privacy/tabs visible
Edge version readback                                   PASS — 150.0.4078.99
```

The one skipped E2E is the pre-existing measurement relock benchmark. The initial sandbox launch failure was an environment permission issue on Edge Crashpad storage; the same approved test command was rerun with local execution permission and passed. No Chromium download occurred.

## Final state

The final isolated worktree contains only the approved C/D/E source, tests, generated package artifacts, roadmap update, and this closeout document. The canonical 87-entry dirty baseline was preserved and not imported. No stage, commit, push, merge, release, deploy, dependency change, package-lock change, managed Chrome policy change, permission expansion, or host expansion was performed.

Execution evidence 已完成，現在交由 PM／Web GPT 進行 read-only acceptance review。
