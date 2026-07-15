# macOS DMG Signing Notarization Update Lifecycle Matrix

## Purpose

This document defines the docs-only distribution, release-lifecycle, and
clean-Mac acceptance matrix for a future internal-beta macOS desktop app
distribution flow in PlanLoopMCP.

It does not authorize `.app` builds, `.dmg` creation, signing, notarization,
stapling, Gatekeeper execution, update logic, uninstall tooling, or release
automation.

## Release Stages

The architecture must distinguish app and DMG artifact tracks explicitly.

### App Artifact Track

- `APP_UNSIGNED`
- `APP_SIGNED`
- `APP_HARDENED_RUNTIME_VALIDATED`
- `APP_NOTARIZATION_SUBMITTED`
- `APP_NOTARIZATION_ACCEPTED`
- `APP_STAPLED`
- `APP_GATEKEEPER_VERIFIED`

### DMG Artifact Track

- `DMG_CREATED_FROM_VERIFIED_APP`
- `DMG_SIGNED`
- `DMG_NOTARIZATION_SUBMITTED`
- `DMG_NOTARIZATION_ACCEPTED`
- `DMG_STAPLED`
- `DMG_GATEKEEPER_VERIFIED`
- `INTERNAL_BETA_RELEASED`

Each stage must eventually preserve:

- stage
- artifact type
- input artifact
- input hash
- output artifact
- output hash
- signing identity
- notarization submission reference
- ticket target
- verification target
- mutation after verification
- release eligible
- tool/result evidence
- failure behavior
- publication eligibility

Required rules:

- unsigned artifacts must not be released as internal beta
- app and DMG notarization evidence must remain separate
- app and DMG Gatekeeper verification evidence must remain separate
- notarization accepted does not equal stapling complete
- stapling complete does not equal Gatekeeper verification complete
- release artifact hash must remain traceable
- signing and notarization credentials must not enter the repository
- the release pipeline is not implemented by this docs lane
- `INTERNAL_BETA_RELEASED` is a terminal publication state, not a build-only
  state

## App Bundle Stages

The future release flow must treat the app bundle as a distinct artifact layer.

Required conceptual stages:

- pre-sign app bundle assembly
- signed app artifact
- hardened runtime validation
- stapled app artifact

The app bundle contract must preserve:

- embedded resource inventory
- runtime packaging reference
- version metadata
- signing state
- compatibility visibility

This document does not create a bundle structure.

## Signing And Hardened Runtime Boundary

Signing stages must remain distinct from notarization and DMG construction.

Required rules:

- signing identity must be explicitly attributable
- hardened runtime validation must be visible as its own stage
- least-privilege principles apply to entitlement decisions
- signing state does not prove runtime correctness

## Entitlement Classification

Entitlement classification is docs-only in this lane.

Allowed classifications:

- `REQUIRED`
- `OPTIONAL`
- `PROHIBITED`
- `UNRESOLVED`

Required rules:

- principle of least privilege
- network client and server needs must be evaluated separately
- Keychain-related needs must depend on actual future access model
- filesystem scope must not rely on entitlement in place of runtime allowlist
- Apple Events, automation, and accessibility entitlements are prohibited by
  default
- entitlement changes require later security review

This lane must not create `.entitlements` files.

## Notarization, Stapling, And Gatekeeper

The future release contract must preserve distinct states for:

- app notarization submission and acceptance
- app stapling
- app Gatekeeper verification
- DMG signing
- DMG notarization submission and acceptance
- DMG stapling
- DMG Gatekeeper verification

Required rules:

- `GATEKEEPER_VERIFIED` must not be inferred from signing alone
- Gatekeeper acceptance is an acceptance target, not present-tense proof
- notarization/stapling credentials must stay outside repo history
- app verification evidence must not be reused as DMG verification evidence
- post-verification artifact mutation must invalidate prior verification

## DMG Distribution Boundary

Internal-beta DMG distribution must eventually define:

- application artifact
- `Applications` symlink or equivalent install instruction
- version identifier
- checksum
- release-notes reference
- support or diagnostics reference
- uninstall reference

Required rules:

- internal beta DMG does not imply public App Store distribution
- DMG is not a package installer `.pkg`
- no automatic privileged installer is assumed
- no LaunchAgent or daemon is implied
- future system-extension or daemon use requires a separate gate

## Artifact Provenance And Hash Traceability

Each future release artifact must be traceable through:

- artifact type
- stage name
- artifact hash
- source stage
- result evidence
- release-channel eligibility

Required rules:

- release artifact hash must remain attributable across stages
- provenance must survive app/DMG stage separation
- missing provenance must fail release eligibility

### App Artifact Lineage

- `source_hash`
- `signed_hash`
- `notarized_hash`
- `stapled_hash`
- `gatekeeper_verified_hash`

### DMG Artifact Lineage

- `embedded_app_hash`
- `created_hash`
- `signed_hash`
- `notarized_hash`
- `stapled_hash`
- `gatekeeper_verified_hash`
- `released_hash`

Required lineage rules:

- DMG must reference a previously verified app artifact hash
- release eligibility must point to the final DMG hash
- app pass plus DMG fail must block release
- DMG pass plus embedded app hash mismatch must block release
- any mutation after signing, notarization, stapling, or verification must
  record:
  - previous hash
  - new hash
  - mutation reason
  - invalidated prior evidence
  - required revalidation
- repackaging creates a new hash and requires corresponding revalidation

## Artifact-Specific Stage Matrix

| Stage | Artifact type | Input artifact | Input hash | Output artifact | Output hash | Signing identity reference | Notarization submission reference | Ticket target | Verification target | Mutation after verification | Release eligible | Failure disposition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `APP_UNSIGNED` | `APP` | local build output | required | unsigned app bundle | required | none | none | none | none | not allowed | no | fail closed |
| `APP_SIGNED` | `APP` | unsigned app bundle | required | signed app bundle | required | required | none | none | none | invalidates prior signature evidence on any mutation | no | fail closed |
| `APP_HARDENED_RUNTIME_VALIDATED` | `APP` | signed app bundle | required | validated signed app bundle | required | required | none | none | app artifact | invalidates validation on mutation | no | fail closed |
| `APP_NOTARIZATION_SUBMITTED` | `APP` | hardened app bundle | required | notarization submission record | same artifact hash plus submission reference | required | required | app artifact | none | invalidates submission lineage if artifact changes | no | fail closed |
| `APP_NOTARIZATION_ACCEPTED` | `APP` | notarized app candidate | required | accepted notarization evidence | same artifact hash plus accepted ticket lineage | required | required | app artifact | none | invalidates acceptance on artifact mutation | no | fail closed |
| `APP_STAPLED` | `APP` | notarization-accepted app | required | stapled app bundle | required | required | required | app artifact | app artifact | any mutation requires revalidation | no | fail closed |
| `APP_GATEKEEPER_VERIFIED` | `APP` | stapled app bundle | required | verified app artifact | required | required | required | app artifact | app artifact | any mutation invalidates verification | no by itself | fail closed |
| `DMG_CREATED_FROM_VERIFIED_APP` | `DMG` | Gatekeeper-verified app artifact | verified app hash required | unsigned DMG | required | none | none | none | embedded app artifact reference | DMG mutation creates new lineage | no | fail closed |
| `DMG_SIGNED` | `DMG` | unsigned DMG | required | signed DMG | required | required | none | none | none | invalidates prior signature evidence on mutation | no | fail closed |
| `DMG_NOTARIZATION_SUBMITTED` | `DMG` | signed DMG | required | DMG notarization submission record | same artifact hash plus submission reference | required | required | DMG artifact | none | invalidates submission lineage if artifact changes | no | fail closed |
| `DMG_NOTARIZATION_ACCEPTED` | `DMG` | notarized DMG candidate | required | accepted DMG notarization evidence | same artifact hash plus accepted ticket lineage | required | required | DMG artifact | none | invalidates acceptance on artifact mutation | no | fail closed |
| `DMG_STAPLED` | `DMG` | notarization-accepted DMG | required | stapled DMG | required | required | required | DMG artifact | DMG artifact | any mutation requires revalidation | no | fail closed |
| `DMG_GATEKEEPER_VERIFIED` | `DMG` | stapled DMG | required | verified DMG artifact | required | required | required | DMG artifact | DMG artifact | any mutation invalidates verification | yes, if all other release conditions pass | fail closed |
| `INTERNAL_BETA_RELEASED` | `DMG` | Gatekeeper-verified DMG | released hash required | released internal-beta DMG lineage | released hash required | required | required where applicable | DMG artifact | released DMG artifact | any post-release content change creates new release lineage | terminal state | fail closed |

## Version Compatibility Matrix

The release contract must preserve visibility for:

- app version
- runtime version
- config schema version
- minimum supported runtime
- maximum tested runtime
- compatibility status

Allowed compatibility statuses:

- `COMPATIBLE`
- `UPGRADE_REQUIRED`
- `RUNTIME_TOO_OLD`
- `APP_TOO_OLD`
- `CONFIG_MIGRATION_REQUIRED`
- `INCOMPATIBLE`
- `UNKNOWN`

Required rules:

- `UNKNOWN` must not be treated as compatible
- incompatible runtime must not be auto-started
- compatibility must be visible to the operator
- rollback must check config and runtime compatibility before use

## Upgrade Contract

Upgrade must eventually define:

- app replacement
- runtime replacement
- config migration
- secret preservation
- compatibility validation
- interrupted-upgrade recovery

Required rules:

- upgrade must not silently lose selected-folder mapping or secrets
- upgrade must not bypass compatibility checks
- upgrade documentation is part of future acceptance

This lane does not choose a specific updater.

## Rollback Contract

Rollback must eventually define:

- supported rollback window
- config compatibility behavior
- runtime compatibility behavior
- retained prior-artifact policy
- rollback failure state

Required rules:

- rollback must not treat future-only config as safe without checks
- rollback failure must remain visible rather than silently ignored
- this lane does not define retained version count

## Uninstall Modes

The future uninstall contract must distinguish:

- `APP_ONLY`
- `APP_AND_RUNTIME`
- `FULL_LOCAL_DATA_REMOVAL`
- `SECURITY_CREDENTIAL_REMOVAL`

Required rules:

- uninstall must not delete user-selected folder content by default
- selected user folders are never app-owned data
- Keychain cleanup must be an explicit user choice or bounded policy
- logs and diagnostics cleanup must remain redaction-aware
- cloud device revocation and local uninstall are different actions
- uninstall must not silently leave active runtime or tunnel processes

## Diagnostics Export Modes

The future diagnostics model must distinguish:

- `STANDARD_REDACTED`
- `SUPPORT_REVIEW`
- `LOCAL_ONLY_VERBOSE`

Diagnostics may include:

- app version
- runtime version
- compatibility status
- process state
- tunnel status category
- safe error categories
- redacted timestamps
- logical workspace/device IDs
- bounded logs

Diagnostics must not include:

- raw token
- credential
- browser cookie
- local file content
- full filesystem listing
- unredacted absolute path
- private source excerpts

Required rules:

- `LOCAL_ONLY_VERBOSE` still must not auto-include raw secrets
- diagnostics export must not violate device-local data boundaries

## Clean-Mac Acceptance Matrix

This future acceptance contract must cover at least:

| Acceptance area | Required outcome |
| --- | --- |
| DMG mount | succeeds |
| App copy/install | succeeds |
| Gatekeeper | accepts app |
| First launch | no Terminal required |
| Device binding | bounded internal-beta flow |
| Folder selection | explicit and local |
| Runtime start | succeeds without system Node dependency |
| Tunnel setup | bounded Cloudflare flow |
| MCP connection | readonly endpoint available |
| Out-of-scope read | rejected |
| Secret storage | Keychain boundary preserved |
| Upgrade | documented and compatibility checked |
| Uninstall | documented and folder content preserved |
| Diagnostics | redacted export available |
| Version visibility | app/runtime compatibility visible |

These are future acceptance targets only.
They are not current test results.

## Release Stop Conditions

Future release flow must stop if any of the following is unresolved:

- signing stage incomplete
- hardened runtime classification unresolved where required
- notarization incomplete where required
- artifact provenance or hash missing
- compatibility status unresolved
- diagnostics redaction boundary violated
- selected-folder preservation guarantee unclear
- Keychain or secret-handling boundary unclear

## Security Boundary

The following rules apply across all future release stages:

- true absolute paths remain device-local
- local file content must not be packaged or sent to cloud
- raw token must not appear in diagnostics, export, or release artifact
- raw secrets must not enter repo history, logs, or DMG-support artifacts
- signing and notarization credentials must not enter repo history
- selected user folder is never app-owned data
- uninstall must not delete selected-folder content by default
- Keychain failure must fail closed
- tunnel URL is not a private secret
- Cloudflare Tunnel is not an authorization boundary

## Explicit Non-Goals

This lane does not include:

- Swift source
- Xcode project
- Swift package
- `.app`
- `.dmg`
- `.pkg`
- build scripts
- CI workflow
- Developer ID credential handling
- notarization submission
- stapling
- Gatekeeper execution
- Keychain code
- Sparkle or other updater integration
- runtime bundle creation
- Cloudflare binary packaging
- LaunchAgent
- daemon
- system extension
- public distribution
- App Store work

## Required Generation Closeout

Successful generation in this lane must report:

- `result: PASS`
- `formal_state: PASS_MACOS_DESKTOP_APP_INSTALLER_DMG_ARCHITECTURE_GENERATED_UNCOMMITTED`
- `documents_generated` includes this file and the desktop/runtime architecture
  document
- `document_reviewed: pending`
- `artifact_state: GENERATED_IN_WORKING_TREE`
- `repository_history_state: NOT_COMMITTED`
- `remote_repository_state: NOT_UPDATED`
- `docs_only_lane: yes`
- `runtime_files_changed: no`
- `tests_run: no`
- `token_savings_sample_precounted: no`
- `quality_sample_precounted: no`
- `quality_preservation_proven: no`
- `staged: no`
- `commit: no`
- `push: no`
- `scope_drift: no`
