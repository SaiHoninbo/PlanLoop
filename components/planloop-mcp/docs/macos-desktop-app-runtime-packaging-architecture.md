# macOS Desktop App Runtime Packaging Architecture

## Purpose

This document defines the docs-only architecture contract for the future macOS
desktop app, local runtime packaging boundary, and desktop/runtime/cloud
responsibility split for PlanLoopMCP internal beta.

It defines:

- app/runtime/cloud responsibility boundary
- menu bar and main-window surface architecture
- first-run and onboarding states
- workspace and folder selection boundary
- local validation and device-local path boundary
- runtime process lifecycle
- tunnel lifecycle
- health and protocol readiness separation
- process ownership and failure recovery semantics
- Keychain and local configuration boundary
- diagnostics model
- app/runtime/config compatibility model
- runtime packaging alternatives
- implementation sequencing
- explicit non-goals
- stop conditions

This is a specification only.
It does not authorize Swift implementation, Xcode project creation, app
bundling, runtime bundling, build scripting, signing, notarization, DMG
creation, staging, commit, or push.

## System Context

The accepted product direction remains:

- `SwiftUI macOS menu bar app + main window`
- `local Node.js/TypeScript readonly filesystem MCP runtime`
- `Cloudflare Tunnel as HTTPS reachability layer only`
- `metadata-only cloud boundary`

This document preserves those architecture decisions without treating them as
implemented features.

## Responsibility Boundary

### Desktop Application

The desktop app is responsible for:

- user interaction
- workspace selection
- folder selection
- local validation request flow
- runtime lifecycle request flow
- tunnel lifecycle request flow
- diagnostics display
- app/runtime compatibility visibility

The desktop app must not:

- re-implement MCP path authorization
- treat tunnel reachability as authorization
- expose raw tokens beyond one bounded display/copy flow
- claim remote control authority for the cloud layer

### Local Runtime

The local runtime is responsible for:

- readonly MCP serving
- path and scope enforcement
- HTTP/session/protocol handling
- audit generation
- MCP readiness determination

The desktop app must not replace runtime allowlist, canonical-path safety, or
workspace-bound scope enforcement with UI-only checks.

### Cloud Layer

The cloud layer is responsible for:

- metadata visibility
- workspace metadata
- device metadata
- tunnel and heartbeat summaries
- admin/event visibility

The cloud layer is not responsible for:

- reading local files
- holding absolute local paths
- remote runtime control
- local secret storage

## Desktop Surface Architecture

The architecture must recognize these conceptual surfaces:

- `MenuBarSurface`
- `MainWindowSurface`
- `FirstRunFlow`
- `WorkspaceSelector`
- `FolderSourceSelector`
- `RuntimeStatusView`
- `TunnelStatusView`
- `DiagnosticsView`
- `VersionCompatibilityView`

These are conceptual surfaces only, not authorized SwiftUI types.

Required rules:

- menu bar provides bounded status and navigation only
- main window owns setup, lifecycle actions, and diagnostics context
- destructive or privileged actions must not hide behind silent single-click
  background behavior
- runtime and tunnel actions must present explicit state and failure feedback
- tunnel URL must not be treated as a private secret
- Cloudflare Tunnel must not be treated as an authorization boundary

## First-Run And Onboarding States

The onboarding model must distinguish at least:

- `NOT_CONFIGURED`
- `DEVICE_BINDING_REQUIRED`
- `WORKSPACE_SELECTION_REQUIRED`
- `FOLDER_SELECTION_REQUIRED`
- `RUNTIME_SETUP_REQUIRED`
- `TUNNEL_SETUP_REQUIRED`
- `READY`
- `BLOCKED`

Each state must eventually define:

- entry condition
- required user action
- local or cloud dependency
- failure behavior
- retry behavior
- data written locally
- data written to cloud
- secret-handling boundary

Required onboarding rules:

- login/provider implementation is not chosen in this lane
- onboarding state must not imply implementation authorization
- `READY` must require both local setup completion and bounded readiness checks
- `BLOCKED` must preserve diagnostics visibility rather than silently fail

## Workspace And Folder Selection Boundary

Required rules:

- folder selection must come from explicit user action
- true absolute path remains device-local
- cloud receives only logical identifiers, bounded display metadata, or path
  hash
- selected folder must pass local validation
- canonical/realpath safety remains runtime-owned
- the desktop app must not replace runtime enforcement with string-prefix checks
- workspace switching must invalidate the previous scope
- alias or display name must not be treated as authorization proof
- the app must not silently expand root scope

Selected user folder content is never app-owned data.

## Local Validation And Data Boundary

Required local-only data:

- true absolute local paths
- local runtime state
- local logs
- local secrets
- connector-token local copy after initial display

Cloud-prohibited data remains:

- absolute local paths
- local file content
- raw connector token
- raw local secrets
- full filesystem listing

The app must not violate these boundaries through diagnostics, export, backup,
upgrade, or support flows.

## Runtime Process Lifecycle

The architecture must distinguish at least:

- `NOT_INSTALLED`
- `INSTALLED`
- `STARTING`
- `RUNNING`
- `DEGRADED`
- `STOPPING`
- `STOPPED`
- `FAILED`
- `INCOMPATIBLE`

Each runtime state must eventually define:

- observed source
- allowed transition
- timeout or failure semantics
- operator-visible message
- retry policy
- diagnostics evidence
- whether tunnel may run
- whether MCP may be advertised as ready

### Runtime Transition Matrix

| Current state | Allowed next states | Required evidence | Prohibited implication |
| --- | --- | --- | --- |
| `NOT_INSTALLED` | `INSTALLED` | bounded install evidence | absence does not imply permanent failure |
| `INSTALLED` | `STARTING`, `INCOMPATIBLE` | install presence and compatibility check result | installed does not imply startable |
| `STARTING` | `RUNNING`, `DEGRADED`, `FAILED`, `STOPPING` | process-launch evidence, timeout window, readiness evidence as available | process spawn does not imply ready service |
| `RUNNING` | `DEGRADED`, `STOPPING`, `FAILED`, `INCOMPATIBLE` | live process observation plus bounded readiness/compatibility evidence | running does not imply protocol readiness |
| `DEGRADED` | `RUNNING`, `STOPPING`, `FAILED`, `INCOMPATIBLE` | degradation evidence and latest recovery state | degraded does not imply ready service |
| `STOPPING` | `STOPPED`, `FAILED` | bounded stop request evidence and timeout result | stop request does not imply clean stop |
| `STOPPED` | `STARTING`, `INCOMPATIBLE` | confirmed process absence and latest compatibility state | stopped does not imply uninstall |
| `FAILED` | `STARTING`, `STOPPING`, `STOPPED`, `INCOMPATIBLE` | failure evidence, retry decision, or operator stop request | failed does not imply clean shutdown |
| `INCOMPATIBLE` | `INSTALLED`, `STOPPED` | explicit compatibility evidence | incompatible must not auto-start |

Required runtime rules:

- `INCOMPATIBLE` must not directly auto-transition to `STARTING`
- process existence does not equal `RUNNING`
- `RUNNING` does not equal MCP protocol ready
- crash must not be rewritten as clean `STOPPED`
- timeout must not be reported as silent success
- retry requires bounded attempts and operator-visible evidence
- stale PID and orphan-process recovery must not assume success

### Runtime Failure And Timeout Disposition

Required disposition rules:

- startup timeout must transition to `FAILED` or `DEGRADED`, not silent success
- stop timeout must transition to `FAILED`, not clean `STOPPED`
- readiness failure after process launch may produce `DEGRADED` even when the
  process still exists
- protocol failure and process failure must remain distinguishable in
  diagnostics

Required boundaries:

- app start/stop request does not imply cloud remote control
- runtime lifecycle remains device-local
- process crash must not be reported as a clean stop
- app-exit behavior for runtime ownership must be explicit
- stale PID or orphan process needs a future recovery policy
- runtime must not be presented as ready unless both liveness and protocol
  readiness pass

## Tunnel Lifecycle

The architecture must distinguish at least:

- `NOT_CONFIGURED`
- `STARTING`
- `CONNECTED`
- `DEGRADED`
- `DISCONNECTED`
- `STOPPING`
- `FAILED`

Required rules:

- tunnel availability does not equal MCP authorization
- tunnel connected does not equal service ready
- runtime not ready must block service-ready presentation even if tunnel is
  connected
- stale tunnel process must remain diagnosable
- token validation remains in the MCP layer
- Cloudflare Access may be an optional additional layer only
- v1 must not generalize tunnel provider abstraction

### Tunnel Transition Matrix

| Current state | Allowed next states | Required evidence | Prohibited implication |
| --- | --- | --- | --- |
| `NOT_CONFIGURED` | `STARTING` | explicit local configuration and operator request | absence of config does not imply runtime failure |
| `STARTING` | `CONNECTED`, `DEGRADED`, `FAILED`, `STOPPING` | launch evidence, timeout window, bounded connection evidence | start request does not imply connected service |
| `CONNECTED` | `DEGRADED`, `DISCONNECTED`, `STOPPING`, `FAILED` | tunnel-process evidence and bounded reachability observation | connected does not imply service ready or authorized |
| `DEGRADED` | `CONNECTED`, `DISCONNECTED`, `STOPPING`, `FAILED` | degraded tunnel evidence and latest recovery state | degraded does not rewrite runtime truth |
| `DISCONNECTED` | `STARTING`, `STOPPING` | disconnect evidence or operator stop intent | disconnected does not imply clean stop |
| `STOPPING` | `DISCONNECTED`, `FAILED` | bounded stop evidence and timeout result | stop request does not imply clean disconnected state |
| `FAILED` | `STARTING`, `STOPPING`, `DISCONNECTED` | failure evidence and retry or operator action | failed does not imply runtime failure |

Required tunnel rules:

- runtime not ready must prevent aggregate service readiness even if tunnel is
  `CONNECTED`
- tunnel failure must not rewrite runtime truth
- `CONNECTED` represents reachability only
- stale tunnel process must enter a diagnosable recovery path
- stop timeout must not silently become clean `DISCONNECTED`

## Health And Protocol Readiness Separation

Two readiness concepts must remain separate:

- `health_liveness`
- `mcp_protocol_readiness`

Required rules:

- `health_liveness != MCP protocol readiness`
- liveness alone must not advertise usable MCP service
- protocol readiness must include bounded session/protocol availability, not
  just running process state
- unknown readiness must fail closed rather than display healthy-by-default

### Readiness Aggregation

Aggregate service readiness must require all of:

- `runtime_process_state == RUNNING`
- `health_liveness == PASS`
- `mcp_protocol_readiness == PASS`
- `compatibility_status == COMPATIBLE`
- `tunnel_state == CONNECTED`
- `authorization_configuration == VALID`

Required readiness rules:

- `UNKNOWN != READY`
- `DEGRADED != READY`
- tunnel connected does not equal service ready
- runtime running does not equal protocol ready

## Process Ownership And Failure Recovery

The architecture must explicitly define ownership for:

- desktop process
- local runtime process
- tunnel process

Required rules:

- ownership boundaries must make orphaned processes diagnosable
- stop requests must have bounded timeout and failure messaging
- recovery semantics must distinguish clean stop, crash, stale state, and
  incompatible version
- future restart policy may exist, but is not implemented in this lane

### App-Exit Process Ownership Disposition

The architecture must explicitly record the future ownership decision as one of:

- `APP_OWNS_CHILD_PROCESSES`
- `MANAGED_BACKGROUND_LIFECYCLE`
- `UNRESOLVED_REQUIRES_LATER_GATE`

Current architecture disposition:

- `app_exit_process_ownership.status: UNRESOLVED_REQUIRES_LATER_GATE`

Required rules before a later gate resolves this:

- the app must not assume exit automatically terminates runtime or tunnel
- the app must not assume background processes may remain independently
  resident
- any future choice involving `LaunchAgent`, daemon, or equivalent background
  lifecycle requires a separate security/runtime gate

### Crash, Stale PID, And Orphan Recovery

Required future recovery semantics:

- crash evidence must remain distinct from operator-requested stop
- stale PID detection must not be treated as successful process ownership
- orphan-process recovery must remain diagnosable and must not assume success
- bounded retry attempts must be visible to the operator

## Keychain And Local Configuration Boundary

Accepted secret-storage targets remain:

- `macOS Keychain`
- `encrypted app-container configuration protected by a Keychain-stored key`

Keychain candidate materials may include:

- connector-token local copy
- device credential
- cloud session refresh material
- encryption key for local config

App-container configuration may include:

- logical workspace ID
- selected-folder local mapping
- display preferences
- non-secret runtime configuration
- version metadata
- redacted diagnostics settings

Required rules:

- raw secrets must not be written to `UserDefaults` or plaintext JSON
- absolute paths may exist in device-local config but must not be sent to cloud
- diagnostics export must default to redacted output
- uninstall policy must explicitly say whether Keychain items are preserved or
  removed
- upgrade must not silently lose or leak secrets
- Keychain access failure must fail closed

This lane does not define Keychain API usage, entitlements, or migration code.

## Diagnostics Model

The desktop architecture must support operator-visible diagnostics for:

- app version
- runtime version
- compatibility status
- process state
- tunnel status category
- safe error categories
- redacted timestamps
- logical workspace and device identifiers
- bounded logs

Diagnostics must not expose:

- raw token
- credential material
- browser cookie
- local file content
- full filesystem listing
- unredacted absolute path
- private source excerpts

## App, Runtime, And Config Compatibility Contract

The compatibility model must define at least:

- `app_version`
- `runtime_version`
- `config_schema_version`
- `minimum_supported_runtime`
- `maximum_tested_runtime`
- `compatibility_status`

Allowed `compatibility_status` values:

- `COMPATIBLE`
- `UPGRADE_REQUIRED`
- `RUNTIME_TOO_OLD`
- `APP_TOO_OLD`
- `CONFIG_MIGRATION_REQUIRED`
- `INCOMPATIBLE`
- `UNKNOWN`

Required rules:

- `UNKNOWN != COMPATIBLE`
- incompatible runtime must not auto-start
- config migration must include backup and failure semantics
- app update and runtime update may ship together but remain separately visible
- rollback must not accept future-only config without compatibility checks

## Runtime Packaging Alternatives

This lane compares architecture options only.
It does not select or build a final packaging implementation.

### Bundled Node Runtime

Potential advantages:

- clean Mac does not depend on system Node
- runtime version can be controlled

Potential risks:

- larger app size
- signing complexity
- native dependency compatibility
- tighter runtime-update coupling

### Embedded Sidecar Distribution

Potential advantages:

- app/runtime process boundary is explicit
- diagnostics ownership can remain clearer

Potential risks:

- lifecycle ownership complexity
- code-signing complexity
- path resolution ambiguity
- update consistency risk

### Managed External Runtime

Potential advantages:

- smaller app artifact

Potential risks:

- weak clean-Mac acceptance
- external dependency drift
- stronger Terminal or installer dependency
- lower internal-beta operator simplicity

Preferred future candidate for internal beta:

- `preferred_architecture_candidate: BUNDLED_OR_EMBEDDED_MANAGED_RUNTIME`
- `system_node_dependency: prohibited_for_internal_beta_acceptance`

This remains an architecture recommendation only.

## Failure And Recovery Semantics

The architecture must distinguish:

- first-run configuration absence
- runtime install absence
- runtime startup failure
- tunnel startup failure
- compatibility failure
- stale process state
- Keychain access failure
- blocked authorization-dependent flow

Required rules:

- failure states must produce explicit diagnostics
- retry semantics must be state-specific
- failure must not be re-labeled as success because one lower layer is healthy
- recovery policy may be specified, but no automation is authorized here

## Implementation Sequencing

Recommended future sequencing:

1. finalize desktop/runtime architecture and lifecycle boundaries
2. finalize signing, notarization, and release-lifecycle contract
3. authorize a later Xcode/SwiftUI implementation lane
4. authorize a later runtime packaging lane
5. authorize a later signing/notarization execution lane
6. authorize a later clean-Mac acceptance lane

This lane must not collapse those later steps into one batch.

## Explicit Non-Goals

This lane does not include:

- Swift source
- Xcode project
- Swift package
- `.app`
- runtime bundle
- build scripts
- CI workflow
- Keychain code
- LaunchAgent
- daemon
- system extension
- signing implementation
- notarization submission
- stapling
- Gatekeeper execution
- auto-updater selection or integration
- App Store or public distribution work

## Stop Conditions

Stop and return `BLOCKED` if work would require:

- creating Swift or Xcode files
- creating app bundle or DMG artifacts
- adding build, signing, or notarization scripts
- adding entitlements files
- modifying package files
- modifying runtime code
- modifying tests
- modifying roadmap or Control Center architecture
- writing signing or notarization credentials
- selecting or implementing an auto-updater
- creating LaunchAgent, daemon, or system-extension artifacts
- adding a third tracked file
- pre-counting token or quality samples
- claiming the app, bundle, signing, or notarization already exists

## Required Generation Closeout

Successful generation in this lane must report:

- `result: PASS`
- `formal_state: PASS_MACOS_DESKTOP_APP_INSTALLER_DMG_ARCHITECTURE_GENERATED_UNCOMMITTED`
- `documents_generated` includes this file and the lifecycle matrix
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
