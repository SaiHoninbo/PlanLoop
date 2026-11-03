# Writer Lease No-Change Termination Contract V1

## Purpose and status

This contract defines how a completed execution that made no repository change may end its Writer Lease. It keeps terminal recording separate from lease release and does not grant a no-change run a candidate identity.

**No-change closure implementation status: NOT IMPLEMENTED.** This candidate can record a completed terminal without a candidate content digest and can carry an empty claimed changed-path list while leaving the lease active. That proof shape does not establish a clean index/worktree or the absence of untracked paths, and a candidate-less terminal may also contain changed paths. Existing `GOAL_GIT_CUSTODY_OBSERVATION_V1` cannot supply the missing closure evidence as-is: it requires `expectedCommitTreeOid`, `escrowDigest`, `diffSha256`, `currentCandidateBytesDigest`, and `escrowBytesDigest`, and its Cloud recorder constructs `SOURCE_CHANGE` custody. Filling those fields with empty or sentinel digests would manufacture candidate identity. The PR #39 base allowed Goal-level `NO_SOURCE_CHANGE` custody to admit a successor without Writer Lease closure. This candidate now blocks that path, including legacy custody records marked `ALLOWED`. Until a candidate-free signed observation and closure flow are implemented, a candidate-less terminal is not proof of no change and successor admission remains on HOLD.

## Terms

- **Candidate-less terminal:** an immutable completed terminal record with `candidateContentDigest` absent. This does not, by itself, assert that no source changed.
- **Verified no-change observation:** a fresh device-bound observation, with complete source-status evidence and exact Goal/job/run/lease/worktree bindings, that proves the required no-change conditions below.
- **No-change closure:** the separate durable transition named `WRITER_LEASE_NO_CHANGE_CLOSED` below. It consumes a candidate-less terminal and a verified no-change observation, fences the predecessor lease, and records the decision without a candidate digest.

## Required states

1. **Candidate-less terminal recorded.** The terminal is persisted with status exactly `completed` and `candidateContentDigest` absent. It remains only a terminal record; it does not release the lease.
2. **Verified no-change observation accepted.** The observation binds the exact terminal and lease identities and proves `HEAD == expectedHead == canonicalHead`, an empty changed-path list, a clean index/worktree, and no untracked source. Its `changedPathsDigest` binds the canonical empty path list. The implementation must not substitute a digest of an empty tree or any other synthetic candidate identity.
3. **No-change closure committed.** Under the rules below, Cloud appends a `WRITER_LEASE_NO_CHANGE_CLOSED` event distinct from `WRITER_LEASE_TERMINAL_RECORDED` and `WRITER_LEASE_RELEASED`. The closure is not reported as a source-change integration release.
4. **Successor admission.** Every Goal successor path, including Goal-level `NO_SOURCE_CHANGE` custody, must consume the exact committed no-change closure event. A successor is eligible only after the closure has fenced the predecessor, then obtains a fresh repository baseline readback and strictly advanced epoch and fencing token. A Goal custody record containing only `explicitTerminalProof: true` is insufficient.

The future versioned Goal custody record must persist the exact closure event ID and digest plus its lease, terminal, and observation identities. Its identity digest must bind those fields, and Cloud must resolve and validate the referenced ledger event in the successor transaction. A caller-supplied event ID, `explicitTerminalProof`, or an old `successorAdmission: ALLOWED` value is not authority. Until then, this candidate rejects all `NO_SOURCE_CHANGE` admissions, including exact idempotent retries of a previously stored successor request.

The no-change observation must use a new schema version and a distinct signature purpose/domain pair so a V1 source-change envelope cannot be replayed across verification lanes. It must omit the V1 `expectedCommitTreeOid`, `escrowDigest`, `diffSha256`, `currentCandidateBytesDigest`, and `escrowBytesDigest` fields; empty or sentinel values in those fields are not acceptable substitutes. Its device signature must bind the request ID and nonce, issued time, Goal/version, repository binding, job/run, exact lease identity and counters, terminal proof, repository/worktree identity, baseline/current HEAD, complete status digest, clean index/worktree state, and explicit changed-path, untracked-path, and `untrackedState` evidence. Cloud must validate and consume that signed observation under the serialized closure transaction.

Already-created legacy successor rows are historical records and are not deleted by this interim gate; they require explicit reconciliation. Historical custody readbacks may also retain a persisted `successorAdmission: ALLOWED` projection. Consumers must treat that field as observational legacy data, not executable authority; only the transactional successor admission check can authorize a new result or replay.

## No-change closure preconditions

Obtain the signed device observation before opening the database transaction; do not make a network or device call while holding the transaction. In one serialized database transaction, verify, bind, and consume the already-persisted observation and check all of the following:

- Join the immutable completed terminal ledger event to exactly one persisted execution job and terminal result. Validate Goal/version, repository binding, device, job, run, lease, terminal reference, and terminal-proof digest; the Writer Lease terminal event alone does not carry all Goal/job identity fields.
- Verify that the signed observation was issued by the bound device through the approved custody mode and is tied to the exact Goal/version, repository binding, job, run, lease ID/digest/epoch/fencing token, terminal-proof digest, and worktree identity. Require a request ID and nonce, a bounded freshness window, and replay handling. Existing Goal `NO_SOURCE_CHANGE` custody without these bindings is not a substitute.
- Verify complete status evidence: `HEAD == expectedHead == canonicalHead`; the full changed-path list is empty; the index and worktree are clean; and no untracked source path is present. Bind the complete status digest, untracked-path enumeration, submodule state, observation ID, signature, and observed time. Apply an explicit policy for ignored/generated paths so they cannot hide a source change.
- Confirm the exact lease is still active and unexpired, the lease digest and fencing counters still match, and no conflicting writer or later terminal exists.
- Append `WRITER_LEASE_NO_CHANGE_CLOSED` with an explicit schema discriminator/version, exact terminal and observation identities/digests, request/idempotency key, and no `candidateContentDigest` field. Reject any present candidate digest for no-change. Update replay and backward-compatible ledger parsing so this event fences the predecessor exactly once, advances both epoch and fencing token beyond all current counters, and yields `resolutionStatus: FENCED`, `writerAuthority: RELEASED`, `terminalReason: NO_CHANGE_CLOSED`, and `nextGoalAdmission: ALLOWED_AFTER_FRESH_BASELINE`. Existing events retain their current meaning.
- Make Goal successor admission accept this result only when it references the exact closure event and digest. Remove or reject any `NO_SOURCE_CHANGE` successor path that bypasses this Writer Lease check.

Until that event and reference are implemented, this candidate's Goal successor gate rejects every `NO_SOURCE_CHANGE` custody, including legacy records that claim `successorAdmission: ALLOWED`. This fail-closed interim behavior is part of the current candidate and is not a completed no-change closure implementation.

If any precondition is missing, stale, ambiguous, or mismatched, closure fails closed and the lease remains held. Expiry alone is not proof of no change. Expiry recovery may fence the lease under its existing recovery contract, but that V1 path does not count as no-change closure or admit a successor.

**Expiry/recovery clarification:** existing V1 orphan recovery fences an expired lease; it is not a normal release and does not permit successor admission. It cannot substitute for `WRITER_LEASE_NO_CHANGE_CLOSED`. Until a separate recovery-to-successor contract is designed and verified, expiry or recovery leaves the Goal on HOLD.

## Retry, replay, and rejection rules

- An exact retry of the same closure request and evidence returns the original closure result without appending another event or advancing fencing counters again.
- A retry with changed terminal facts, observation identity/digest, lease identity, epoch, fencing token, or baseline is rejected as a conflict.
- Duplicate terminal or closure events are rejected or resolved idempotently to one immutable result; replay must never create a second release or successor admission.
- The observation is bound to the unique execution job/terminal result and is consumed at most once; an exact replay returns the recorded closure, while a different request ID, nonce, or observation for the same terminal is rejected unless the idempotency contract explicitly identifies it as the same request.
- Missing, expired, recovered, or mismatched lease custody; a dirty or incomplete worktree observation; any changed or untracked path; and any present candidate digest all reject no-change closure.
- A Goal-level `NO_SOURCE_CHANGE` result without the exact Writer Lease closure reference is rejected for successor admission.
- Source-change release remains on its existing path and continues to require a candidate digest plus exact integration custody.

## Required regression coverage

The implementation verifier must cover: candidate digest absent and any present candidate digest rejected; a candidate-less terminal with nonempty changed paths is not classified as no-change; terminal status exactly `completed`; terminal record leaves the lease active; no successor before closure or through the Goal-level bypass; exact no-change closure with fresh signed custody; missing and stale custody; retry and conflicting retry; idempotent replay of an existing legacy successor is denied without closure; expiry and recovery without successor admission; lease/run/repository/Goal identity mismatches; epoch and fencing mismatches; duplicate terminal and closure events; and concurrency under PostgreSQL using two independent connections and explicit synchronization. Mock and PGlite checks may cover shape and single-connection behavior but do not prove PostgreSQL lock or transaction behavior.

The implementation must use controlled clocks and explicit synchronization barriers for race coverage. Changing a timeout to alter test ordering is not evidence of a race fix.
