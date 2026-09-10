# `/status` Contract

## Purpose

`GET /status` exposes readonly context and audit metadata for this MCP server.
It is intended to help future consumers understand the current readonly server configuration without implying execution authority or repository state.

`GET /health` remains a minimal liveness endpoint for local scripts and process supervision.

## Canonical `/status` Sample Payload

```json
{
  "status": "ok",
  "mode": "readonly",
  "server": {
    "name": "readonly-filesystem-mcp",
    "version": "0.1.0"
  },
  "active_profile": {
    "name": "default",
    "root_label": "MCP_TEST",
    "root_count": 1
  },
  "transport": {
    "host": "127.0.0.1",
    "port": 8888,
    "mcp_path": "/mcp"
  },
  "runtime": {
    "search_engine": "ripgrep"
  },
  "limits": {
    "max_file_bytes": 262144,
    "max_output_bytes": 65536,
    "max_search_results": 50,
    "max_query_length": 256
  },
  "audit": {
    "deny_pattern_count": 14,
    "root_exists": true,
    "root_is_directory": true,
    "root_realpath_resolved": true
  }
}
```

## Canonical `/health` Sample Payload

```json
{
  "status": "ok",
  "mode": "readonly",
  "root_label": "MCP_TEST"
}
```

## Field Meaning

### Stable Contract Fields

- `status`: current server health status for the readonly context endpoint.
- `mode`: current server operating mode. In this repo it is `readonly`.
- `active_profile.name`: the single active profile name. The current value is `default`.
- `active_profile.root_label`: a consumer-facing label for the active readonly root.
- `active_profile.root_count`: the number of configured active roots. The public
  PlanLoop fixed-url profile requires this to be `1`.
- `transport.mcp_path`: the HTTP path for the MCP endpoint.
- `runtime.search_engine`: the search engine selected during MCP startup. It is
  either `ripgrep` or `filesystem_fallback`; the executable path is never
  exposed.
- `limits.max_file_bytes`: maximum allowed file size for readable text files.
- `limits.max_output_bytes`: maximum output budget for returned file content.
- `limits.max_search_results`: maximum number of search matches returned.
- `limits.max_query_length`: maximum allowed query length for `search_text`.
- `audit.deny_pattern_count`: count of deny rules currently enforced.
- `audit.root_exists`: whether the configured root exists.
- `audit.root_is_directory`: whether the configured root resolves to a directory.
- `audit.root_realpath_resolved`: whether root realpath resolution succeeded.

### Diagnostic Fields

- `server.name`: human-readable server identity.
- `server.version`: implementation version string for diagnostics and release tracking.
- `transport.host`: current local bind host.
- `transport.port`: current local bind port.

The formal Desktop-managed profile uses local port `8888` (the
`planloop-tunnel` lane). The temporary `.command`/`mcp-local` profile uses
loopback-only port `8787`; it is not a managed authority profile and must not
be treated as a public connector by consumers.

### Implementation-Detail Fields

- `server.version` is not capability negotiation.
- `transport.host` and `transport.port` are deployment-local details, not stable orchestration semantics.
- `audit.deny_pattern_count` is an audit signal, not a behavior contract for downstream consumers.

## Consumer Boundary

Future consumers, including a possible orchestrator planning layer, may treat `/status` as readonly context and audit metadata only.

Consumers must not infer from `/status`:

- Git state
- executor state
- orchestrator state
- write capability
- multi-profile support
- stable host/port semantics across environments

`active_profile` currently describes one single active readonly root only. This is not multi-profile support, and `/status` must not be read as a profile list or profile-selection API.

## Forbidden Fields

`/status` must not expose:

- Git dirty or clean state
- branch, commit, or remote state
- executor state
- orchestrator state
- write capability or write-capable tool inventory
- multi-profile list or profile switching state
- local root realpath
- secrets

## `/health` Boundary

`/health` is liveness-only.

It should remain limited to:

- `status`
- `mode`
- `root_label`

Consumers needing audit or configuration context should use `/status`, not `/health`.
