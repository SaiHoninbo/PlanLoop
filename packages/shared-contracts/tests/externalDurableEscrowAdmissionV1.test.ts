import { describe, expect, it } from "vitest";
import {
  assertExternalDurableEscrowAdmissionV1Matches,
  parseExternalDurableEscrowAdmissionV1,
  type ExternalDurableEscrowAdmissionV1Evidence,
} from "../src/externalDurableEscrowAdmissionV1.js";

const d = (char: string) => char.repeat(64);
const files = [{ path: "src/main.ts", sha256: d("a"), byteLength: 10 }];
const scope = {
  organizationId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "10000000-0000-4000-8000-000000000002",
  goalId: "10000000-0000-4000-8000-000000000003",
  goalVersionId: "10000000-0000-4000-8000-000000000004",
  repositoryBindingId: "10000000-0000-4000-8000-000000000005",
  repositoryId: "10000000-0000-4000-8000-000000000006",
  jobId: "10000000-0000-4000-8000-000000000007",
  executionRunId: "10000000-0000-4000-8000-000000000008",
  writerLeaseId: "lease-epoch-3",
  writerEpoch: 3,
  writerFencingToken: 9,
  terminalProofDigest: d("b"),
  custodyRevision: 1,
  baselineCommit: "c473de2950a046317fca29d05cfa7ecb67486c34",
};
const candidate = {
  candidateContentDigest: d("c"),
  acceptedEscrowDigest: d("d"),
  acceptedDiffSha256: d("e"),
  changedPathsDigest: d("f"),
  files,
};

function evidence(): ExternalDurableEscrowAdmissionV1Evidence {
  const candidateFiles = files.map(file => ({ ...file }));
  return {
    schemaVersion: 1,
    purpose: "EXTERNAL_DURABLE_ESCROW_ADMISSION",
    scope,
    candidate: { ...candidate, files: candidateFiles },
    object: {
      providerId: "provider.example",
      providerAccountScopeDigest: d("1"),
      objectIdentityDigest: d("2"),
      objectVersion: "version-17",
      objectBytesSha256: d("3"),
    },
    writeAcknowledgement: {
      receiptDigest: d("4"),
      objectIdentityDigest: d("2"),
      objectVersion: "version-17",
      objectBytesSha256: d("3"),
      acknowledgedAt: "2026-10-03T00:00:00Z",
    },
    independentReadback: {
      readbackDigest: d("5"),
      objectIdentityDigest: d("2"),
      objectVersion: "version-17",
      objectBytesSha256: d("3"),
      manifestDigest: candidate.acceptedEscrowDigest,
      candidateContentDigest: candidate.candidateContentDigest,
      acceptedDiffSha256: candidate.acceptedDiffSha256,
      changedPathsDigest: candidate.changedPathsDigest,
      files: candidateFiles.map(file => ({ ...file })),
      observedAt: "2026-10-03T00:00:05Z",
    },
    durabilityProvenance: {
      authorityId: "provider-policy-v1",
      evidenceDigest: d("6"),
      immutabilityMode: "VERSIONED_IMMUTABLE",
      retainUntil: "2027-10-03T00:00:00Z",
    },
  };
}

describe("External Durable Escrow Admission V1", () => {
  it("accepts exact goal/job/run/lease/candidate and manifest bindings without emitting a proof boolean", () => {
    const parsed = assertExternalDurableEscrowAdmissionV1Matches(evidence(), { scope, candidate }, Date.parse("2026-10-03T00:01:00Z"));
    expect(parsed.independentReadback.candidateContentDigest).toBe(candidate.candidateContentDigest);
    expect(parsed.independentReadback.manifestDigest).toBe(candidate.acceptedEscrowDigest);
    expect("durableEscrowProven" in parsed).toBe(false);
  });

  it("rejects another run, terminal proof, candidate, or accepted manifest", () => {
    for (const expected of [
      { scope: { ...scope, executionRunId: "10000000-0000-4000-8000-000000000009" }, candidate },
      { scope: { ...scope, writerEpoch: 4 }, candidate },
      { scope: { ...scope, writerFencingToken: 10 }, candidate },
      { scope: { ...scope, terminalProofDigest: d("9") }, candidate },
      { scope, candidate: { ...candidate, candidateContentDigest: d("8") } },
      { scope, candidate: { ...candidate, acceptedEscrowDigest: d("7") } },
    ]) {
      expect(() => assertExternalDurableEscrowAdmissionV1Matches(evidence(), expected, Date.parse("2026-10-03T00:01:00Z"))).toThrow(/expected_binding_mismatch/);
    }
  });

  it("rejects missing, substituted, or stale provider readback evidence", () => {
    const wrongObject = evidence();
    wrongObject.independentReadback.objectVersion = "version-18";
    expect(() => parseExternalDurableEscrowAdmissionV1(wrongObject)).toThrow(/object_write_readback_mismatch/);

    const wrongBytes = evidence();
    wrongBytes.independentReadback.objectBytesSha256 = d("8");
    expect(() => parseExternalDurableEscrowAdmissionV1(wrongBytes)).toThrow(/object_write_readback_mismatch/);

    const earlyReadback = evidence();
    earlyReadback.independentReadback.observedAt = "2026-10-02T23:59:59Z";
    expect(() => parseExternalDurableEscrowAdmissionV1(earlyReadback)).toThrow(/must_follow_write_acknowledgement/);
  });

  it("rejects file identity or path-set drift and expired durability provenance", () => {
    const wrongFiles = evidence();
    wrongFiles.independentReadback.files = [{ ...files[0]!, sha256: d("9") }];
    expect(() => parseExternalDurableEscrowAdmissionV1(wrongFiles)).toThrow(/candidate_readback_mismatch/);

    const unsorted = evidence();
    unsorted.candidate.files = [
      { path: "z.ts", sha256: d("a"), byteLength: 1 },
      { path: "a.ts", sha256: d("b"), byteLength: 1 },
    ];
    expect(() => parseExternalDurableEscrowAdmissionV1(unsorted)).toThrow(/files.order/);

    const emptySegment = evidence();
    emptySegment.candidate.files[0]!.path = "src//main.ts";
    expect(() => parseExternalDurableEscrowAdmissionV1(emptySegment)).toThrow(/candidate.files\[0\].path/);

    expect(() => assertExternalDurableEscrowAdmissionV1Matches(evidence(), { scope, candidate }, Date.parse("2028-01-01T00:00:00Z"))).toThrow(/durability_provenance_expired/);
  });

  it("rejects evidence timestamps that are ahead of the verifier clock", () => {
    const futureAck = evidence();
    futureAck.writeAcknowledgement.acknowledgedAt = "2027-01-01T00:00:00Z";
    futureAck.independentReadback.observedAt = "2027-01-01T00:00:05Z";
    expect(() => assertExternalDurableEscrowAdmissionV1Matches(
      futureAck,
      { scope, candidate },
      Date.parse("2026-10-03T00:01:00Z"),
    )).toThrow(/evidence.from_future/);
  });

  it("rejects unknown proof fields so caller-supplied claims cannot be smuggled in", () => {
    expect(() => parseExternalDurableEscrowAdmissionV1({ ...evidence(), durableEscrowProven: true })).toThrow(/evidence.keys/);
  });
});
