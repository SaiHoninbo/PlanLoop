# S1 Session-Scoped Read Authority

S1 adds an explicit controlled readonly mode. It is separate from the legacy local readonly mode; a single configured root does not implicitly enable controlled behavior.

## Cloud authority

The Cloud control plane stores logical repositories, control sessions, and short-lived readonly capabilities. A capability is issued only after the session has an active device, a bound logical repository, and an active goal. Repository rebinding, goal changes, capability revocation, and session close invalidate existing capabilities by advancing session authority state or revoking the capability.

The MCP-facing endpoint is:

```text
POST /v1/control-capabilities/introspect
Authorization: Bearer <opaque-readonly-capability>
```

The response contains only the bounded session, workspace, device, repository, goal, revision, scope, and expiry metadata. Raw capability values and hashes are not returned by introspection.

## MCP controlled mode

Configure the MCP process with:

```text
MCP_CONTROLLED_MODE=true
MCP_CONTROL_PLANE_URL=https://<planloop-cloud>
MCP_DEVICE_REPO_MAPPINGS_FILE=/absolute/path/to/device-repo-mappings.json
```

Every MCP POST must contain exactly one opaque Bearer capability. MCP introspects it on every request, then selects exactly one `ACTIVE` local mapping matching the authorized device, workspace, and logical repository. The request gets a single-repository policy context; aliases and multi-root routing are disabled in this mode.

Missing, malformed, expired, revoked, stale, unavailable, or ambiguous authority fails closed. The legacy readonly mode remains available only when controlled mode is not enabled.

S2 device-proof transport, Desktop authority brokering, Plan/handoff identity verification, and write containment are not part of S1.
