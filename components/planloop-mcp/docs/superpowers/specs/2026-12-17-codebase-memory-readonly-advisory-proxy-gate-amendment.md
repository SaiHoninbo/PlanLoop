# PLANLOOP_CODEBASE_MEMORY_READONLY_ADVISORY_PROXY_GATE — OWNER AUTHORIZED AMENDMENT

Date: 2026-12-17

Base contract: [`2026-07-11-codebase-memory-direct-dual-mcp-client-integration-contract-review.md`](./2026-07-11-codebase-memory-direct-dual-mcp-client-integration-contract-review.md)

## Decision and relationship to the base contract

The Owner's 2026-12-17 instruction authorizes a scoped, local, readonly
Codebase Memory adapter within the existing PlanLoop 8787 compute-optimization
Goal, and authorizes the necessary formal contract revision, candidate build,
isolated verification, and eventual local 8787 install after its conditions
pass.

This amendment preserves the 2026-07-11 contract as historical evidence and
supersedes only the implementation exclusions explicitly amended below. It
does not erase the original decision, its rejected assumptions, or the
remaining verification requirements.

```yaml
gate: PLANLOOP_CODEBASE_MEMORY_READONLY_ADVISORY_PROXY_GATE
owner_authorization: APPROVED
authorized_scope: IMPLEMENTATION_AND_LOCAL_VERIFICATION
technical_acceptance: NOT_PROVEN
formal_8787_install: AUTHORIZED_AFTER_CANDIDATE_CONDITIONS_PASS
```

Owner authorization grants scope; it is not evidence that an implementation,
provider connection, index, or installed runtime has passed acceptance.

## Amended provider and authority boundary

- PlanLoop 8787 remains the authority for live local file contents, complete
  source digests, path containment, and the observations it can prove.
- Codebase Memory remains an advisory structural index. Its graph results must
  never replace or override conflicting live source, Git, or runtime evidence.
- A thin, typed adapter inside the existing 8787 service may query the local
  Codebase Memory provider and may request a bounded, authorized incremental
  index update. It must discover the provider's actual local identity, endpoint,
  tool schemas, version, and storage mapping from installed metadata; it must
  not invent or assume them.
- The adapter does not grant arbitrary shell, arbitrary filesystem paths,
  arbitrary graph queries, source writes, Git writes, or authority over Goals,
  releases, or deployments.
- No second public service, tunnel, DNS name, Cloud service, or independent
  authorization store is authorized by this amendment.

## Freshness, provenance, and worktree isolation

A graph result may be used only when the adapter proves all of the following
for the exact requested repository and worktree:

1. Provider identity and project binding match exactly; no project fallback.
2. Provider index status is ready and its indexed commit matches live HEAD.
3. Live HEAD and working-tree state come from an authorized local Git observer;
   filesystem reads alone do not establish them.
4. Indexed-source and live-source fingerprints use the same declared scope and
   algorithm and match exactly, including relevant uncommitted source.
5. A pre-query index generation is recorded. The response generation, or an
   immediate post-query status read when the response omits it, must match.
6. Every material conclusion is cross-checked against live local source or
   other authoritative evidence.

Different worktrees must not write to the same index database unless the
provider proves that its native store is safely worktree-scoped. Index updates
may write only to an owner-authorized local index location and must use the
provider's native bounded update, single-writer, and failure-backoff behavior
where available. They must not modify source files, Git history, or engineering
evidence.

If any required provider or live-source metadata is unavailable, graph evidence
is unavailable with a precise reason such as `PROVIDER_METADATA_GAP`,
`LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE`,
`INDEX_SOURCE_PROVENANCE_UNPROVEN`, or
`INDEX_GENERATION_CHANGED_DURING_QUERY`. Fall back to existing local filesystem
tools and disclose completeness limits. Never accept `ready`, matching HEAD,
or an old timestamp alone as proof of freshness.

## Public tool contract evolution

Backward-compatible optional fields are authorized on existing readonly tools
within the same authorization and path policies:

- `read_file.response_mode`: full (default), digest, deterministic metadata
  summary, or metadata-only.
- `read_files` per-item `response_mode` plus batch-local
  `deduplicate_content` using `content_reference_index`.

Defaults retain their previous content behavior. Digest and summary responses
retain complete source digests. Metadata-only responses explicitly report that
content integrity and read coherence are unavailable. A content reference keeps
each item's own source digest, observation identity, requested range, and
returned range; it may share only the content projection. Invalid or
budget-removed targets must yield an error, never a dangling reference.

Structure-aware lookup must use the discovered Codebase Memory provider through
the typed adapter. Do not silently replace literal `search_text` semantics with
graph search. Add a separate tool only if the discovered provider contract and
host surface prove existing tools cannot represent the request; any such
addition must remain readonly, bounded, and backward compatible.

## Compute observability and host limits

Use the existing MCP trace and evidence facilities; do not create a parallel
cache or usage database. Record content-free per-call metrics for measured
duration, response bytes, request-size basis, tool name, call ID, success,
truncation, and local deduplication. Aggregate only with a reliable task/run/Goal
identity supplied by the host.

Actual model, reasoning, cache, and subscription token usage may be reported
only when trusted host metadata provides it. If the host provides no reliable
turn-completion event, do not claim automatic turn interception or a
task-complete footer; keep those fields `UNAVAILABLE` and use an explicit
task-end query only if it can be bound unambiguously to the task.

## Existing exclusions that remain

This amendment does not authorize:

- Cloud, Railway, Cloudflare, 8888, Tunnel, DNS, credentials, or Root Registry
  changes;
- remote push, merge, release, or deployment;
- unrelated dependency upgrades;
- all-repository automatic reindexing or a new index service;
- treating graph output, summaries, or token estimates as formal engineering
  acceptance;
- using bytes saved as a claim of equivalent ChatGPT compute or quota savings.

Formal 8787 installation is Owner-authorized only after the candidate source,
build provenance, compatibility, security tests, installed-file manifest, and
rollback evidence are verified. The current installed bundle's source snapshot
must not be guessed; a new candidate may use a different proven base only when
that difference is disclosed and its compatibility is validated.
