# V2 Explicit Executable Verifier Mapping V1

This is a source composition inside the existing GoalVersion contract, not
a new verifier model, permission, runtime registry, schema, or authority.

## Immutable selection

V2 remains a semantic claim/obligation contract. A TEST evidence class or
requirement text alone never selects a verifier. The optional, explicitly
named extension lives in the existing `verificationPolicy` JSON and is part
of the existing `contractDigest`:

```json
{
  "executableVerifierBindingsV1": {
    "schemaVersion": 1,
    "bindings": [
      {
        "obligationId": "candidate-test-obligation",
        "verification": {
          "verifierId": "planloop.qemu.readonly.candidate.v1",
          "verifierVersion": "1.0.0",
          "verifierPolicyVersion": "readonly-candidate-v1",
          "typedParameters": { "timeoutMs": 2000 },
          "expectedResult": { "status": "PASS" },
          "freeFormCommand": false
        }
      }
    ]
  }
}
```

The referenced obligation must exist in the same contract, explicitly include
`TEST` among its acceptable classes, and reference an applicable
claim in that contract. A binding cannot refer to another GoalVersion or an
unrelated claim. Selection count is 1–16; duplicate obligation selections,
unknown fields/versions, invalid contracts and free-form commands reject at
the V2 parser/canonicalization boundary. Other unbound obligations stay
semantic obligations; no executable default is generated for them. Existing
V1 criteria reuse the same extracted `GoalVerificationContract` parser.

## Readonly product projection

The existing capability-authenticated candidate-verifier GET joins the exact
current GoalVersion/binding/Job/run/terminal lease and validates the persisted
contract digest. For V2 it returns:

- `contractSchemaVersion = 2` and the existing `contractDigest`;
- `verificationCriteria`, reusing the current executable criterion shape,
  where `criterionId` is exactly the selected `obligationId`;
- `proofObligationBindings`, carrying each exact `obligationId + claimId`.

Criterion description and required flags are labels copied from the bound
claim. They are not executable text. The Cloud projection does not approve
an implementation or take filesystem paths from the contract. The product
registry remains the only implementation source. V1 projection fields and
the frozen ordinary binding readback V1/V2 shapes remain unchanged.

Desktop validates the bounded one-to-one criterion/obligation correlation
and all existing terminal/repository identities. It validates every explicitly
selected V2 contract against the product registry before materializing bytes;
unsupported selections are not silently dropped. A bounded local result
retains its exact obligation and claim identifiers. Changed selection,
parameters, contract digest or claim correlation on the second fresh
authenticated authority read invalidates the result.

## Proof ceiling

Targeted tests cover shared parsing/canonicalization, existing V1 compatibility,
Cloud service/HTTP injection, and Desktop product composition with isolated
Git/E1 bytes plus a synthetic bundle and fake QEMU process. These are source
and local fixture proofs. They do not prove approved bundled artifacts,
guest boot, real QEMU execution, authenticated live Cloud joining, TEST
Evidence production or Acceleration reuse. Fast Path stays off.

## Local verification checkpoint

- Shared Contracts: 56 targeted tests (mapping, legacy binding, semantic
  convergence and contradiction search) and standard `npm run check` pass.
- Cloud: 46 targeted service/HTTP-injection/binding tests and source-mapped
  TypeScript check pass. Standard workspace check remains unclean because
  the installed shared-contracts copy lacks new module declaration files;
  dependency repair is outside this source-only scope.
- Desktop: 75 affected tests and Swift build pass. These include V2 readonly
  client, formal product selection, invalid/Unicode-alias mapping, runtime
  override denial and fresh mapping-drift rejection.
- `git diff --check` plus whitespace checks for untracked source pass.
- Host SwiftPM tests use the previously accepted `--disable-sandbox` test
  environment exception; product sandbox policy is unchanged.

No approved QEMU/guest, real execution or TEST Evidence result is claimed.
