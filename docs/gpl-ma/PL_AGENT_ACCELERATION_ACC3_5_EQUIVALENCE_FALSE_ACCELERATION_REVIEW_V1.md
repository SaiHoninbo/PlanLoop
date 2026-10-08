# PlanLoop Agent Acceleration ACC-3.5 Shadow Review V1

## Purpose

ACC-3.5 is a deterministic verifier artifact for reviewing ACC-1, ACC-2, and
ACC-3 shadow observations. It answers whether a hypothetical acceleration
decision would have been unsafe. It is an observation and has no authority,
checkpoint, scheduling, or execution effect.

The implementation is
[`agentAccelerationAcc35EquivalenceReviewV1.ts`](</Users/boss/MD Codex/PlanLoop/packages/shared-contracts/src/agentAccelerationAcc35EquivalenceReviewV1.ts>).

## Inputs and evidence boundary

The review accepts separate `FIXTURE` and `PRODUCT` evidence bundles. A bundle
contains the existing ACC-1 six-output semantic projections and comparison,
ACC-2 historical `WOULD_BLOCK_STRATEGY` observations with later Normal
progress, ACC-3 proposed omission proofs with later Normal verifier outcomes,
explicit verification-quality and regression dispositions, and paired ACC-0
trace observations.

The reviewer does not infer missing product producers, test mappings, evidence
quality, or regression coverage. Missing or ambiguous evidence remains
`NOT_PROVEN`. Fixture results never promote product results.

## Review rules

* ACC-1 semantic equivalence is read from the existing six-output comparator.
  Authority, Writer, and material-operation divergence is counted separately.
* A `SHADOW_ELIGIBLE` result is a false fast-path admission when the Normal
  authority is blocked, the Writer is ineligible, or a material operation is
  required. Eligibility is not permission.
* A false evidence reuse requires an exact ACC-3 omission and a correlated
  later Normal verifier failure or explicitly necessary, sourced new evidence.
  A Normal pass alone is not proof of safe reuse.
* A false strategy block requires the same goal, repository, run, authority
  revision, and strategy to produce a later sourced `PRESENT` information gain
  after the `WOULD_BLOCK_STRATEGY` completion ordinal.
* Verification quality and regression escape require explicit sourced
  dispositions. Unknown values remain `NOT_PROVEN`.
* Latency improvement requires paired, same-context ACC-0 events with observed
  provenance and explicit real elapsed observations. Event-duration sums and
  fixtures do not prove real acceleration.

## Activation boundary

`activationDisposition` is `ELIGIBLE`, `INELIGIBLE`, or `NOT_PROVEN`; it is not
an authority. Product activation remains `NOT_PROVEN` until product-level
ACC-1 projection, ACC-2 information gain, ACC-3 impact mapping, verification
quality, regression coverage, and paired runtime trace evidence are available.

`executionControl` is always `NONE`. ACC-2 enforcement remains disabled,
ACC-3 verification reduction remains inactive, and Fast Path activation is
forbidden in this phase. No database, schema, dependency, lockfile, Custody,
or production change is part of ACC-3.5.

## Targeted verification

The focused suite covers fixture equivalence, each authority/writer/material
drift case, false fast-path admission, false evidence reuse, false strategy
blocking, missing evidence, and the execution-control invariant. Product
equivalence and real acceleration remain unproven until the upstream product
evidence lanes are closed.
