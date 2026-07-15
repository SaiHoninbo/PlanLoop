# PlanLoop Local Reader Threat Model

> Historical source-boundary document.
>
> Preserved for provenance only.
>
> Not canonical for the new PlanLoop monorepo or current commercial product boundary.

## Scope

This is the LR0 threat model for authenticated readonly local access. It
covers the existing readonly MCP runtime and future productization lanes. It
does not authorize implementation or claim that future controls are present.

## Protected assets

- approved local root scope
- local installation identity and runtime state
- root approval declarations and device-local configuration
- MCP request and response confidentiality in transit
- tunnel and connector credentials
- cloud metadata integrity
- availability and truthful runtime readiness status

Local file content remains device-local. Cloud systems must not store it.

## Trust boundaries

1. User-selected local folder to the readonly runtime.
2. macOS app to the local runtime process.
3. Local runtime to MCP clients over the configured transport.
4. Local runtime to tunnel reachability.
5. Authenticated remote connector to the local runtime.
6. Device and workspace metadata to the future cloud control plane.

Tunnel reachability does not cross the authorization boundary. The runtime
continues to enforce scope after a request reaches the machine.

## Threats and required controls

| Threat | Required control |
| --- | --- |
| Path traversal or absolute-path injection | Reuse existing scoped-path policy; reject outside-root paths. |
| Symlink escape | Reuse existing realpath and symlink protections. |
| Secret disclosure | Preserve deny patterns, binary checks, size limits, and cloud data minimization. |
| App bypasses runtime policy | App never reads files or implements a second filesystem policy. |
| Unapproved root becomes active | Preserve startup-only mapping and approval activation; no hot reload. |
| Tunnel is mistaken for authorization | Require connector authentication and owner/device approval in LR3. |
| Stale remote access after revoke | Invalidate connector/device session and deny new requests. |
| Runtime crash or stale readiness | Separate process state, `/health`, `/status`, and MCP readiness. |
| Credential leakage in logs or cloud | Keep credentials in Keychain or approved local secret storage; redact diagnostics. |
| Cloud receives local identity details | Send bounded logical metadata only; prohibit absolute paths and file content. |

## Revoke distinction

LR1 local revoke stops the managed local runtime and requires root approval
revalidation on the next start. LR3 remote revoke denies new connector
requests and invalidates remote session/device access. These are separate
security claims and must not be merged.

## Acceptance threat checks

Later implementation gates must test traversal, symlink escape, denied files,
binary and oversized files, unapproved roots, stale approvals, runtime crash,
local revoke, remote revoke, tunnel restart, and metadata-only cloud behavior.
