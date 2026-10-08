# Candidate Integrity Evidence Producer V1

## Purpose and evidence ceiling

This producer publishes only the fixed QEMU verifier's bounded claim about
candidate integrity and its isolated read-only runtime. A passing result means
the registered runtime checked the exact candidate identity/tree and the
declared isolation properties. It does **not** establish application behavior,
business-rule correctness, a successful project test suite, UI behavior, or a
generic `TEST` result.

The Cloud evidence class is `CANDIDATE_INTEGRITY`, bound to the exact
`CANDIDATE_INTEGRITY_V1` obligation/claim pair. It is not `TEST`. Product
functional-test evidence remains a separate producer gap.

## Product path

```text
candidate-bound QEMU VerifierResultV1
        ↓
Desktop projects bounded facts and signs them with the enrolled Device key
        ↓
POST /v1/goals/:goalId/candidate-integrity-evidence
        ↓
Cloud verifies signature, configured runtime pins, exact GoalVersion contract,
GoalRepoBinding, active session/device/membership/lease, terminal Job/Run,
WriterLease fencing, candidate identity and verifier-obligation mapping
        ↓
Cloud atomically creates EvidenceItem + Verification + claim edge
  and Cloud-owned typed dependency attestation
        ↓
readGoalClaimGraph revalidates the producer record and current applicability
```

The signed request contains bounded identities, result metadata, runtime
digests and timestamps. It contains no candidate bytes, host paths, arbitrary
artifact references, credentials or caller-authored dependency attestation.
Cloud derives `independent`, `complete`, `fresh`, the evidence class and the
dependency attestation from the validated producer policy and current
authority; it does not trust Desktop assertions for those properties.

The verifier's semantic admission requires the exact registered verifier
identity and policy, explicit obligation-to-claim binding, and the
`CANDIDATE_INTEGRITY_V1` semantic scope. A generic functional claim cannot be
bound to this verifier merely because its obligation accepts `TEST`.

## Generic write-path protections

- Generic Evidence writes reject the reserved `CANDIDATE_INTEGRITY` class,
  producer kind, and caller-supplied dependency attestations.
- Generic Verification writes reject the reserved QEMU verifier identity and
  any reference to reserved candidate-integrity Evidence.
- Generic claim-evidence linking cannot attach reserved candidate-integrity
  Evidence.
- The signed `issuedAt` timestamp is truncated to millisecond precision before
  encoding. It is never rounded into the future, so the producer's own strict
  freshness check accepts a freshly created proof without widening the
  freshness window.
- Goal closure resolves the current ACTIVE GoalVersion when the optional
  version selector is omitted, then evaluates that version's exact proof
  obligations. An ordinary generic `TEST` Verification cannot satisfy the
  candidate-integrity-only obligation.
- Producer readback returns reusable applicability only after revalidating the
  exact producer record, candidate, runtime approval, session and
  GoalVersion/repository-binding context. Missing correlation remains
  `NOT_PROVEN`; expiry becomes stale. Older supported evidence is not used as a
  fallback for a different candidate.

## Verification record and limits

Targeted local verification for this source delta:

- Shared Contracts: `51` test files and `533` tests passed, including the
  cross-language candidate-integrity contract/vector cases.
- Cloud candidate-integrity producer, Cloud-owned generic-write boundaries,
  dependency-attestation consumers and API paths: `4` targeted Vitest files,
  `131` tests passed.
- Cloud source-mapped TypeScript check: `tsc --noEmit` passed.
- Desktop candidate-integrity fact projection, authenticated lifecycle caller,
  authority drift rejection, exact signed-body retry, and candidate-bound QEMU
  runner: `34` targeted Swift cases; `33` passed and the staged-runtime-only
  local product test was skipped because runtime artifacts were not staged.
- The host required SwiftPM's `--disable-sandbox` test option; this is a test
  environment constraint and does not change the product runtime sandbox.
- `git diff --check` passed.

The source and targeted tests do not establish an authenticated live Cloud
end-to-end run. The QEMU runtime product test uses a local fixture authority;
it is not production Cloud evidence. This producer does not create generic
project `TEST` evidence, change Custody, activate acceleration controls, or
authorize deployment or production mutation.
