# PLANLOOP_CODEBASE_MEMORY_EXTERNAL_READONLY_PROVIDER_ENDPOINT_CONTRACT_REVIEW

## Summary

**Decision:** `PASS_DIRECT_DUAL_MCP_SERVER_CONTRACT_LOCKED`

This contract defines a client-side integration between two independent readonly
MCP servers. It does not add an external endpoint, graph tool, proxy, transport,
or runtime dependency to PlanLoopMCP.

The title retains `EXTERNAL_READONLY_PROVIDER_ENDPOINT` for traceability. In this
contract, that endpoint is configured by the client as its second MCP server; it
is not contacted, proxied, or managed by the PlanLoop runtime.

## Scope and ownership

| Server | Role | Authority |
| --- | --- | --- |
| PlanLoop MCP | Live filesystem truth provider | Canonical live-source evidence within its readonly scope |
| Codebase Memory MCP | Readonly graph advisory provider | Advisory evidence only |
| Client workflow | Freshness decision and cross-validation owner | Determines whether graph results may be used |

PlanLoop public MCP tools remain exactly:

- `list_dir`
- `read_file`
- `search_text`

The Codebase Memory provider exposes capability classes for provider status,
symbol search, references, callers, callees, dependency paths, and impact
analysis. Actual tool names, schemas, and server identity must be discovered
from the connected provider and must not be invented by this contract.

## Required client workflow

Before using a graph result in an analysis, the client must:

1. Obtain the live Git HEAD and working-tree state from authorised live-repository
   evidence.
2. Obtain the Codebase Memory project's exact identifier, index status, indexed
   commit, source fingerprint, and index generation identity.
3. Confirm the requested project binding exactly matches the target repository;
   project fallback is forbidden.
4. Apply the dirty-aware freshness decision below.
5. Only if freshness passes, query the graph.
6. Verify every conclusion material to a decision against live source, Git, or
   runtime evidence.

Graph output cannot supersede conflicting live source, Git, or runtime evidence.

## Dirty-aware freshness decision

The following preconditions are always required:

- provider index status is `ready`;
- project identifier exactly matches the intended repository;
- `indexed_commit` equals the live HEAD.

If the working tree is clean, these preconditions make the index usable as
advisory evidence.

If the working tree is dirty, both the provider's indexed-source fingerprint and
a comparable live-source fingerprint are required, and they must match exactly.
Without comparable fingerprints, graph evidence is unavailable with
`INDEX_FRESHNESS_UNPROVEN_DIRTY_WORKTREE`.

If the provider cannot return an indexed-source fingerprint or generation
identity, record `PROVIDER_METADATA_GAP`. Do not infer freshness from a matching
HEAD alone.

## Advisory metadata

Every graph-backed conclusion must carry, or be accompanied by, this metadata:

```yaml
graph_advisory:
  provider: codebase-memory
  authority: advisory_only
  project_id: required
  indexed_commit: required
  live_head: required
  worktree_state: required
  freshness_result: required
  verified_against_live_source: required
```

## Failure semantics

The client must surface a graph advisory as unavailable, without treating the
PlanLoop filesystem provider as unavailable, when any of these applies:

- `PROVIDER_NOT_CONFIGURED`
- `PROVIDER_UNREACHABLE`
- `PROVIDER_IDENTITY_MISMATCH`
- `PROJECT_NOT_FOUND`
- `INDEX_NOT_READY`
- `INDEX_HEAD_MISMATCH`
- `INDEX_FRESHNESS_UNPROVEN_DIRTY_WORKTREE`
- `SOURCE_FINGERPRINT_MISMATCH`
- `TOOL_SURFACE_UNSUPPORTED`
- `GRAPH_QUERY_FAILED`

## Explicit exclusions

This contract does not authorise:

- PlanLoop proxying graph payloads;
- graph tools being registered under PlanLoop's existing `/mcp` surface;
- changes to PlanLoop's existing three filesystem tool contracts;
- Codebase Memory becoming a governance authority;
- automatic reindexing;
- automatic project selection or stale-index acceptance; or
- a new PlanLoop runtime configuration for an external graph provider.

Future central enforcement, provider identity pinning, result redaction, audit,
or a shared failure schema requires a separate
`PLANLOOP_CODEBASE_MEMORY_READONLY_ADVISORY_PROXY_GATE` review.

## Client presentation

Clients should display two separately named providers:

```text
PlanLoop — live filesystem truth
Codebase Memory — graph advisory
```

They must not present both as a single undifferentiated set of “Repo tools”.

## Review outcome

This review authorises only the direct dual-MCP client integration contract. It
does not authorise a PlanLoop implementation change. Its sole passing outcome is
`PASS_DIRECT_DUAL_MCP_SERVER_CONTRACT_LOCKED`.
