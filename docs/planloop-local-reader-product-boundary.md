# PlanLoop Local Reader Product Boundary

> Historical source-boundary document.
>
> Preserved for provenance only.
>
> Not canonical for the new PlanLoop monorepo or current commercial product boundary.

## Status

```yaml
artifact: PLANLOOP_LOCAL_READER_LR0_BOUNDARY
state: PASS_CLOSED_DOCS_ONLY
implementation_authorized: false
runtime_execution: false
```

This document defines the productization boundary for authenticated readonly
local access. It does not authorize SwiftUI, packaging, tunnel, cloud, or
runtime implementation.

## Fixed decisions

```yaml
canonical_repo: /Users/md/Antigravity MD/PlanLoopMCP
product: PLANLOOP_LOCAL_READER
capability: AUTHENTICATED_READONLY_LOCAL_ACCESS
existing_runtime_source_moved: false
second_filesystem_policy_created: false
B1_dependency: false
tunnel_is_authorization_boundary: false
cloud_metadata_only: true
remote_dynamic_root_expansion: false
hot_root_reload: false
```

The existing Node.js runtime remains the only filesystem authority. Its
`src/policy.ts`, `src/tools/listDir.ts`, `src/tools/readFile.ts`, and
`src/tools/searchText.ts` owners are not copied or reimplemented by the
desktop app.

## Responsibility split

### Local Reader app

The future macOS app may own user interaction, runtime lifecycle requests,
local approval presentation, local status, diagnostics, and local installation
identity. It must not read user files directly or replace runtime path policy.

### Existing readonly runtime

The runtime owns root validation, canonical path resolution, symlink and
traversal protection, deny patterns, text-file classification, output limits,
MCP transport, and the public readonly tools.

The following interfaces remain unchanged:

- MCP tools: `list_dir`, `read_file`, `search_text`
- HTTP endpoints: `/mcp`, `/health`, `/status`, `/console/**`

### Orchestrator and Codex lane

The orchestrator remains a planning, review, handoff, and authorization
artifact workflow. Codex execution capability is a separate proof lane and is
not a Local Reader dependency.

### Tunnel and cloud

Cloudflare Tunnel or another tunnel supplies reachability only. It is not an
authorization boundary. A future remote lane must add authenticated connector
requests, device binding, owner approval, and revocation. Cloud may retain
device, workspace, heartbeat, revocation, and audit metadata only; it must not
receive local file content, filesystem listings, true absolute paths, or raw
tokens.

## Revoke semantics

LR1 has local runtime revoke only:

```yaml
semantic: LOCAL_RUNTIME_ACCESS_REVOKE
behavior:
- stop_runtime
- terminate_managed_local_sessions
- reject_new_local_MCP_requests
- revalidate_root_approval_on_next_start
```

LR3 may define remote revoke:

```yaml
semantic: REMOTE_DEVICE_ACCESS_REVOKE
behavior:
- deny_new_connector_requests
- invalidate_device_or_connector_session
- stop_subsequent_remote_reads
```

LR1 must not claim that it provides remote device revocation.

## Staged boundary

- LR0: contracts and documentation only.
- LR1: single-Mac local app/runtime capability; no tunnel, cloud, DMG, or B1 dependency.
- LR1.5: reproducible local bundle and unsigned/ad-hoc install smoke.
- LR2: Developer ID signing, notarization, DMG, and clean-Mac installation.
- LR3: authenticated remote readonly access and two-Mac acceptance.

All later stages require separate implementation authorization.
