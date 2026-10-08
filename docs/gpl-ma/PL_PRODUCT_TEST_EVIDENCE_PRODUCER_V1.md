# Product Test Evidence Producer V1

## Current source node

`ExecutionCommandObservationV1` records bounded app-server `item/completed`
metadata for one active Companion thread/turn. It keeps the exact command
representation as a digest, item identity, completion status, exit code or
unknown disposition, and the local observation time. A batch binds those
receipts to the existing GoalVersion, repository binding, run, lease epoch and
fencing context.

The batch is returned only as an in-memory terminal-proof sidecar. It has no
persistence or execution effect. It does not retain command text, stdout,
stderr or test files. Its `testEvidenceDisposition` is fixed to `NOT_PROVEN`.
The existing aggregate `testSummary` remains display metadata.

## Evidence boundary

A test-like command name and zero exit status do not establish a successful
test suite, runner semantics, obligation coverage or tested source scope.
Shell wrappers and compound commands are categorized as `OTHER`; even a direct
runner-shaped command is only an observation. `changedPaths` is not a test
`sourcePaths` mapping. No claim or Verification obligation is inferred from a
command.

## Exact upstream dependencies before a TEST Evidence producer

The current runtime observes final repository state after the turn, not the
repository/candidate identity at each test command. A later terminal HEAD or
candidate digest therefore cannot prove that a preceding command tested that
candidate. The current app-server path also has no trusted runner result
mapping, report artifact identity, or source dependency mapping.

Until those sources exist, the observations must not create `EvidenceClass.TEST`
or a typed dependency attestation. Missing or ambiguous correlation remains
`NOT_PROVEN`. Existing Cloud claim/obligation correlation remains the consumer;
it cannot manufacture the absent producer facts.

## Verification

- Shared command observation contract: 3 targeted tests pass.
- Companion command-completion host path: 12 targeted tests pass.
- Companion source-mapped TypeScript check: pass.
- Existing normal terminal proof, aggregate summaries and WriterLease flow are
  unchanged; command observation errors are isolated to the optional sidecar.

No database, schema, migration, dependency, lockfile, Cloud route, Custody,
signing, push or deployment change is part of this node.
