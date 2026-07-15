# PlanLoop Local Reader Tunnel Authentication Contract

> Historical source-boundary document.
>
> Preserved for provenance only.
>
> Not canonical for the new PlanLoop monorepo or current commercial product boundary.

## Status

```yaml
stage: LR0_DOCS_ONLY
implementation_authorized: false
tunnel_is_authorization_boundary: false
```

## Reachability versus authorization

Cloudflare Tunnel or another tunnel may provide HTTPS reachability to a local
runtime. A reachable URL does not prove user identity, device ownership,
workspace scope, local owner approval, or permission to read a root.

The existing tunnel scripts remain operational helpers. They do not change the
MCP tool contract and must not be treated as an authorization service.

## LR1 boundary

LR1 is local-only. It uses the local app/runtime lifecycle and local
`127.0.0.1` transport. No remote connector, cloud session, tunnel token, or
workspace binding is required for LR1.

## LR3 requirements

Before remote readonly access is implemented, a separate gate must bind:

- authenticated connector identity
- device identity and workspace identity
- local owner approval
- request freshness and replay protection
- connector/session expiry and revoke behavior
- exact mapping from authenticated request to an approved local root alias
- bounded error and diagnostic redaction

The authenticated connector must not permit anonymous public MCP access,
arbitrary absolute paths, remote root expansion, shell execution, or write
operations.

## Data boundary

Cloud or connector services must not receive:

- true absolute local paths
- local file contents
- full filesystem listings
- raw tunnel or connector tokens
- local credentials

Only bounded logical identifiers, device/workspace metadata, health summaries,
revocation state, and audit metadata may cross the cloud boundary.

## Failure semantics

Tunnel connected does not mean runtime ready. Runtime failure must remain
visible even when tunnel reachability is healthy. Authentication failure,
device mismatch, workspace mismatch, stale session, or revoked access must
fail closed without expanding local scope.
