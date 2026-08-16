# PlanLoop MCP dual-protocol architecture

> Evidence classification: HISTORICAL_EVIDENCE_ONLY. The Goal, HEAD, path, and
> status claims in this document describe the captured 2026-07-28 design
> snapshot; they are not current Group5 acceptance evidence and require an
> explicit, provenance-backed rebaseline before reuse.

Status: stable-readiness design for `PL_MCP_2026_07_28_DUAL_PROTOCOL_READINESS_V1`.

The production component remains a legacy `2025-11-25` compatibility lane. The
installed `@modelcontextprotocol/sdk` is v1.29.0, so the executable path is a
fresh stateless `StreamableHTTPServerTransport` per POST. `GET /mcp` and
`DELETE /mcp` remain 405, `/health` and `/status` remain readonly metadata, and
no endpoint claims modern support.

The new `src/protocolAdapter.ts` is deliberately a narrow seam immediately
around transport construction. It records whether a request names the current
stable `2026-07-28` era, but reports that era as `modern-runtime-gated` because
no v2 artifact is installed. It never fabricates `server/discover`,
`subscriptions/listen`, Tasks, MCP Apps, Roots, Sampling, or modern `_meta`
responses. A future v2 adapter must be a separately isolated artifact and must
be selected by an explicit host capability gate; the default remains legacy.

Request isolation is preserved in three layers:

1. PlanLoop access exchange or controlled capability introspection runs before
   server construction and produces a request-local policy context.
2. The adapter creates a new stateless transport for every request.
3. Tool registration receives that request-local policy context; no transport,
   server, authority, or filesystem state is shared across concurrent requests.

PlanLoop authority is not MCP OAuth authority. Cloudflare Access, control-plane
exchange, device/workspace/repository binding, and bounded trace records remain
owned by the existing PlanLoop modules. Filesystem roots are policy roots, not
an automatic MCP Roots capability. MCP Tasks must not be mapped onto a PlanLoop
Goal or Durable Run without a separately reviewed adapter contract.

The rollback path is fail-closed: if a modern artifact or host capability gate
is absent, route to the unchanged legacy adapter; if a future modern adapter
fails initialization, return its bounded error without falling back through an
HTTP 401/403/5xx status into another protocol era. Production ports, connector
configuration, Cloudflare, DNS, Access, dependency files, and lockfiles are
outside this change.

## Local host policy

The disposable `start-mcp-local.sh` lane intentionally sets `HOST=127.0.0.1`
and therefore binds only the loopback interface. Its
`ALLOWED_HOSTS=127.0.0.1,localhost,[::1],mcp.foodiebro.tech` value is an HTTP
`Host`-header validation list for a pre-existing named-tunnel route; it does
not bind the process to `mcp.foodiebro.tech`, create DNS, or enable production
traffic. The shell regression test pins both values so this authority boundary
cannot be narrowed to a local-only host check or widened into a public bind.

## Disposable execution-companion fixture build order

`tools/execution-companion-bridge-fixture/adapter.mjs` imports generated
`packages/shared-contracts/dist/index.js`. Run the Shared Contracts build first,
then execute the fixture tests:

```text
npm --prefix packages/shared-contracts run build
node --test tools/execution-companion-bridge-fixture/adapter.test.mjs
```

The fixture is an in-memory, read-only test seam. It does not install
dependencies, mutate a package or lockfile, start MCP, or grant production
authority. The fixture test fails with an explicit build-order diagnostic when
the generated dist entry is absent.
