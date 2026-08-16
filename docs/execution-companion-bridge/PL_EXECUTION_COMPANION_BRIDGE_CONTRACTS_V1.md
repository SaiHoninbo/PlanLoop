# Execution Companion Bridge Contracts V1

Status: contract-only readiness artifact; implementation is not a production rollout.

This contract defines the narrow transport boundary between the PlanLoop Control Plane, a local Execution Companion, and a disposable Codex App Server adapter fixture. It is deliberately independent of MCP SDK internals. The accepted MCP dual-protocol Goal under `components/planloop-mcp/**` is excluded from this Goal and remains preserved for sequential handoff.

## Ownership and authority

- PlanLoop Control Plane owns governance, authority revisions, Goal/Plan/Slice/ExecutionRun state, directive routing, and evidence verification.
- Execution Companion owns local worktree selection, typed check/test/build operations, runtime probes, and evidence collection.
- The Codex App Server adapter owns only transport and opaque thread interaction. It does not grant authority, write Cloud state, or become an arbitrary shell runner.
- The fixture in `tools/execution-companion-bridge-fixture/` is in-memory and dependency-free at the adapter boundary. It is disposable test code, not a production runtime or connector.

The bridge uses typed operation classes (`CHECK`, `TEST`, `BUILD`, `RUNTIME_PROBE`, and `EVIDENCE_COLLECTION`) plus bounded relative paths. There is no free-form command, caller-selected cwd, network scope, or shell field. Modern MCP capability is optional and fail-closed when the peer cannot negotiate a required feature; this Goal does not enable a modern runtime.

## Envelope rules

Every request is versioned, strictly parsed, and carries a message ID, correlation ID, idempotency key, bounded expiry, timeout, and canonical G2 identity references. Unknown fields, unsupported versions, malformed timestamps, path escapes, and unsafe error text are rejected.

- Directive requests carry a typed directive (`EXECUTE`, `READY_FOR_PM`, `AUTO_REPAIR`, `CONTINUE_CLOSEOUT`, `RESUME`, or `CANCEL`), operation class, expected HEAD, and allowed relative paths.
- Execution events are append-only and carry a parent request, lease/fencing token, idempotency key, bounded validity window, payload digest, and monotonic sequence. A duplicate sequence with the same digest is idempotently acknowledged; a conflicting duplicate or sequence gap is rejected/paused.
- Evidence envelopes are transport projections. `g2Reference` carries the frozen G2 evidence identity (`workspaceId`, `sessionId`, `goalVersionId`, `planVersionId`, `executionRunId`, `repositoryBindingId`, `criterionId`, authority revision, verifier identity, payload digest, artifact references, and idempotency key). Cloud-owned `receivedAt`, `verifiedAt`, and `expiresAt` are intentionally not caller fields. Raw Markdown is never authority evidence.
- Writer leases bind one owner to one repository binding, ExecutionRun, expected HEAD, and relative-path scope. Expiry or stale fencing fails closed.
- Capability negotiation requires contract version 1 and intersects features symmetrically. Both local and peer capability hellos must be unexpired; negotiation expiry is the earlier endpoint expiry, and a required feature missing on either side fails closed.
- Thread bindings contain an opaque binding ID, Codex provider/thread ID, repository/run identity, authority revision, expected HEAD, and a resume cursor. Bind and resume both revalidate the writer lease. Resume revalidates expiry, lease/identity, authority revision, and requires an exact event cursor (behind or ahead cursors fail closed); no bearer token is stored or transported.

## Redaction and replay

Command metadata is descriptive and marked redacted. Secret-like keys or values (`authorization`, `token`, `cookie`, `password`, `secret`, `private key`, and `credential`) are rejected or replaced before a safe error is emitted. Payload digests are deterministic SHA-256 over canonical contract bytes; the adapter compares canonical event and evidence envelope identity digests for replay, rather than trusting a caller-reused digest alone.

The collection lane is intentionally pre-verification: it accepts only `verificationStatus: UNVERIFIED` with an empty `verifierIds` list. The Control Plane or a registered verifier owns the later verified projection. Evidence collection additionally binds the G2 repository binding, canonical HEAD, execution run, and payload digest to the active writer lease.

The fixture never invokes a process, imports MCP, opens a socket, mutates a worktree, or changes a dependency/lockfile. Host integration must provide a registered verifier and preserve the frozen G2 completion/evidence gates.

## Non-goals and handoff

This Goal does not change `apps/cloud/**`, `apps/desktop-macos/**`, `apps/browser-extension/**`, `components/planloop-mcp/**`, production ports, Cloudflare/DNS/Access, schemas, migrations, or dependency manifests. The canonical worktree remains unchanged; integration is a later sequential handoff that must re-check HEAD, dirty baseline, exact-path overlap, patch applicability, and accepted artifact hashes.

## Group6 handoff revalidation

This contract is preserved as historical companion evidence. Its original
contract, scope, and declared limits remain intact and are not current PM
acceptance. A later sequential handoff must revalidate the current stored Goal
identity (`thread_goals.goal_id`, not a transport `thread_id`), canonical HEAD,
dirty baseline, exact allowed paths, writer lease, and registered verifier
before any promotion. A failed revalidation keeps the handoff blocked; it does
not create a source-authority fallback or a second writer.
