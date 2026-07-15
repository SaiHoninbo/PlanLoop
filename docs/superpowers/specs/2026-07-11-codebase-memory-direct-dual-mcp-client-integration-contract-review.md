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
| PlanLoop MCP | Live filesystem truth provider | Canonical live-source evidence within its readonly scope; not a live Git evidence provider |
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
   evidence as defined in [Live repository evidence ownership](#live-repository-evidence-ownership).
2. Obtain the Codebase Memory project's exact identifier, index status, indexed
   commit, indexed-source fingerprint, and index generation identity.
3. Confirm the requested project binding exactly matches the target repository;
   project fallback is forbidden.
4. Apply the source freshness decision below.
5. Bind the graph query to the observed index generation.
6. Only if freshness and generation binding pass, query the graph.
7. Verify every conclusion material to a decision against live source, Git, or
   runtime evidence.

Graph output cannot supersede conflicting live source, Git, or runtime evidence.

## Source freshness decision

The following preconditions are always required:

- provider index status is `ready`;
- project identifier exactly matches the intended repository;
- `indexed_commit` equals the live HEAD.

Matching HEAD and a currently clean worktree are not source-provenance proof.
They do not establish that the index was built from the clean contents of that
HEAD, because an index may previously have been built from dirty contents.

For V1, both the provider's indexed-source fingerprint and a comparable
live-source fingerprint are required for every material graph use, regardless
of current working-tree state. They must describe the same declared source
scope and match exactly. A client must not substitute `HEAD`, a clean status,
or an artifact timestamp for either fingerprint.

If either fingerprint is missing, uses a non-comparable scope or algorithm, or
does not match, graph evidence is unavailable with
`INDEX_SOURCE_PROVENANCE_UNPROVEN` or `LIVE_SOURCE_CROSS_VALIDATION_FAILED`, as
applicable. If required provider metadata is absent, surface
`PROVIDER_METADATA_GAP`; it is not an informational warning when it prevents
freshness verification.

## Query generation binding

The client must record the provider's `pre_query_generation_id` after the
freshness decision and immediately before issuing each graph query.

- A graph response that carries a generation ID is usable only when that ID
  exactly matches `pre_query_generation_id`.
- When a graph response does not carry a generation ID, the client must perform
  an immediate post-query provider-status read and require the observed
  generation ID to exactly match `pre_query_generation_id`.
- A missing, changed, duplicate, or otherwise ambiguous generation result makes
  graph evidence unavailable with `INDEX_GENERATION_CHANGED_DURING_QUERY`.

The client must not apply a freshness decision from one index generation to a
graph response obtained from another generation.

## Live repository evidence ownership

The client must obtain both `live_head` and `working_tree_state` before using
graph advisory evidence. Acceptable owners are:

- a client-native Git capability;
- a separately authorised readonly Git observer; or
- a trusted host-side evidence artifact with explicit repository binding.

PlanLoop's public filesystem tools alone are insufficient for this requirement.
They may provide live-source cross-validation within their readonly scope, but
they do not establish Git HEAD or working-tree state. If live repository
evidence cannot be obtained, graph evidence is unavailable with
`LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE`. If the working-tree result is ambiguous,
use `WORKTREE_STATE_AMBIGUOUS`.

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
  indexed_source_fingerprint: required
  live_source_fingerprint: required
  source_fingerprint_scope: required
  source_fingerprint_algorithm: required
  pre_query_generation_id: required
  response_or_post_query_generation_id: required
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
- `LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE`
- `WORKTREE_STATE_AMBIGUOUS`
- `PROVIDER_METADATA_GAP`
- `INDEX_SOURCE_PROVENANCE_UNPROVEN`
- `LIVE_SOURCE_CROSS_VALIDATION_FAILED`
- `INDEX_GENERATION_CHANGED_DURING_QUERY`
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

## Implementation boundary

This contract authorises client-side integration planning only:

```yaml
implementation_boundary:
  client_configuration_planning: allowed
  client_workflow_validator_planning: allowed
  provider_metadata_extension_planning: separate_lane_required

  planloop_runtime_changes: forbidden
  planloop_public_tool_changes: forbidden
  planloop_proxy_changes: forbidden
```

In particular, this contract does not authorise changes under `src/**`,
`package.json`, `tsconfig.json`, PlanLoop runtime configuration, a graph proxy,
provider runtime changes, or automatic reindexing.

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
`PASS_DIRECT_DUAL_MCP_SERVER_CONTRACT_LOCKED`. Client-side integration
implementation planning may begin only after this contract is accepted; any
PlanLoop runtime, proxy, provider-runtime, or public-tool change requires a
separate gate.
