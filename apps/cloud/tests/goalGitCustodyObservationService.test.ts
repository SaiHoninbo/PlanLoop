import { describe, expect, it } from "vitest";
import {
  deriveGoalGitCustodyDurableEscrowProof,
  deriveGoalGitCustodyCommitProofs,
  deriveGoalGitCustodyExternalDurableAdmissionProof,
  deriveGoalGitCustodyEscrowProofs,
  externalDurableAdmissionMatchesCustody,
  goalGitCustodyPmAcceptanceProof,
} from "../src/goalGitCustodyObservationService.js";
import type { ExternalDurableEscrowAdmissionReadback } from "../src/externalDurableEscrowAdmissionService.js";
import type { GoalGitCustodyObservationV1Facts } from "@planloop/shared-contracts";

const candidateBytes = "a".repeat(64);
const otherBytes = "b".repeat(64);
const acceptedManifest = "c".repeat(64);
const otherManifest = "d".repeat(64);
const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const goalVersionId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
const repositoryId = "66666666-6666-4666-8666-666666666666";
const deviceId = "77777777-7777-4777-8777-777777777777";
const jobId = "88888888-8888-4888-8888-888888888888";
const executionRunId = "99999999-9999-4999-8999-999999999999";
const terminalProofDigest = "1".repeat(64);
const acceptedDiffSha256 = "2".repeat(64);
const changedPathsDigest = "3".repeat(64);
const acceptedEscrowDigest = "4".repeat(64);
const baselineCommit = "5".repeat(40);
const writerLeaseId = "lease-exact-1";
const fileIdentities = [{ path: "Sources/example.swift", sha256: "6".repeat(64), byteLength: 12 }];

function externalDurableFacts() {
  return {
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    repositoryId,
    deviceId,
    engineeringExecutionJobId: jobId,
    executionRunId,
    writerLeaseId,
    terminalProofDigest,
    custodyRevision: 3,
    baselineCommit,
    diffSha256: acceptedDiffSha256,
    changedPathsDigest,
    escrowDigest: acceptedEscrowDigest,
    expectedCommitTreeOid: "f".repeat(40),
    observation: {
      currentCandidateBytesDigest: candidateBytes,
      escrowBytesDigest: candidateBytes,
      escrowStorageClass: "EXTERNAL_DURABLE",
      escrowManifestDigest: acceptedEscrowDigest,
    },
  } as unknown as GoalGitCustodyObservationV1Facts;
}

function externalDurableAdmission(overrides: Partial<ExternalDurableEscrowAdmissionReadback> = {}): ExternalDurableEscrowAdmissionReadback {
  return {
    schemaVersion: 1,
    purpose: "EXTERNAL_DURABLE_ESCROW_ADMISSION",
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    repositoryId,
    deviceId,
    jobId,
    executionRunId,
    writerLeaseId,
    writerEpoch: 3,
    writerFencingToken: 7,
    terminalProofDigest,
    custodyRevision: 3,
    baselineCommit,
    candidateContentDigest: candidateBytes,
    acceptedDiffSha256,
    changedPathsDigest,
    acceptedEscrowDigest,
    manifestDigest: acceptedEscrowDigest,
    files: fileIdentities,
    providerAccountScopeDigest: "7".repeat(64),
    objectIdentityDigest: "8".repeat(64),
    objectVersionDigest: "9".repeat(64),
    writeAcknowledgementDigest: "a".repeat(64),
    writeObjectBytesDigest: candidateBytes,
    independentReadbackDigest: "b".repeat(64),
    readbackObjectBytesDigest: candidateBytes,
    durabilityProvenanceDigest: "c".repeat(64),
    verifiedAt: "2026-10-03T00:00:00.000Z",
    durableEscrowProven: true,
    ...overrides,
  };
}

function acceptedCandidateAuthority(overrides: Record<string, unknown> = {}) {
  return {
    durableEscrowProven: false,
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    repositoryId,
    deviceId,
    jobId,
    executionRunId,
    terminalProofDigest,
    candidateContentDigest: candidateBytes,
    custodyRevision: 3,
    baselineCommit,
    acceptedDiffSha256,
    changedPathsDigest,
    acceptedEscrowDigest,
    manifest: {
      durableEscrowProven: false,
      escrowDigest: acceptedEscrowDigest,
      candidateContentDigest: candidateBytes,
      files: fileIdentities,
    },
    ...overrides,
  };
}

function escrow(overrides: Record<string, unknown> = {}) {
  return deriveGoalGitCustodyEscrowProofs({
    currentCandidateBytesDigest: candidateBytes,
    escrowBytesDigest: candidateBytes,
    escrowManifestDigest: acceptedManifest,
    escrowStorageClass: "EXTERNAL_DURABLE",
    acceptedEscrowDigest: acceptedManifest,
    ...overrides,
  } as Parameters<typeof deriveGoalGitCustodyEscrowProofs>[0]);
}

describe("Goal Git custody observation composition", () => {
  it("binds candidate bytes to escrow bytes and the accepted identity to its manifest", () => {
    expect(escrow()).toEqual({ currentCandidateBytesMatchEscrow: true, durableEscrowVerified: true });
  });

  it("fails durable escrow proof when the manifest differs from the accepted identity", () => {
    expect(escrow({ escrowManifestDigest: otherManifest })).toEqual({
      currentCandidateBytesMatchEscrow: true,
      durableEscrowVerified: false,
    });
  });

  it("fails byte preservation when candidate bytes differ from escrow bytes", () => {
    expect(escrow({ currentCandidateBytesDigest: otherBytes })).toEqual({
      currentCandidateBytesMatchEscrow: false,
      durableEscrowVerified: false,
    });
  });

  it("does not confuse equal bytes and manifest digests when the signed manifest binding differs", () => {
    expect(escrow({
      escrowBytesDigest: acceptedManifest,
      currentCandidateBytesDigest: acceptedManifest,
      escrowManifestDigest: otherManifest,
    })).toEqual({ currentCandidateBytesMatchEscrow: true, durableEscrowVerified: false });
  });

  it("projects only positive PM decisions as valid custody acceptance", () => {
    expect(goalGitCustodyPmAcceptanceProof("ACCEPTED")).toBe("VALID");
    expect(goalGitCustodyPmAcceptanceProof("ACCEPTED_WITH_DECLARED_LIMITS")).toBe("VALID");
    expect(goalGitCustodyPmAcceptanceProof("NOT_ACCEPTED")).toBe("INVALID");
    expect(goalGitCustodyPmAcceptanceProof("NOT_PROVEN")).toBe("INVALID");
    expect(goalGitCustodyPmAcceptanceProof(null)).toBe("INVALID");
  });

  it("does not promote signed EXTERNAL_DURABLE claims without Cloud durable escrow authority", () => {
    expect(deriveGoalGitCustodyDurableEscrowProof({
      signedObservationProof: true,
      acceptedAuthorityDurableEscrowProven: false,
    })).toBe(false);
    expect(deriveGoalGitCustodyDurableEscrowProof({
      signedObservationProof: false,
      acceptedAuthorityDurableEscrowProven: true,
    })).toBe(false);
    expect(deriveGoalGitCustodyDurableEscrowProof({
      signedObservationProof: true,
      acceptedAuthorityDurableEscrowProven: true,
    })).toBe(true);
  });

  it("requires a positive signed observation and separate 0032 admission before deriving durable proof", () => {
    expect(deriveGoalGitCustodyExternalDurableAdmissionProof({
      signedObservationProof: true,
      externalAdmissionDurableEscrowProven: false,
    })).toBe(false);
    expect(deriveGoalGitCustodyExternalDurableAdmissionProof({
      signedObservationProof: false,
      externalAdmissionDurableEscrowProven: true,
    })).toBe(false);
    expect(deriveGoalGitCustodyExternalDurableAdmissionProof({
      signedObservationProof: true,
      externalAdmissionDurableEscrowProven: true,
    })).toBe(true);
  });

  it("derives post-commit proofs from signed observation facts without inferring accepted tree identity", () => {
    const baselineCommit = "5".repeat(40);
    const committedSha = "a".repeat(40);
    const facts = {
      ...externalDurableFacts(),
      baselineCommit,
      observation: {
        ...externalDurableFacts().observation,
        committedSha,
        canonicalHead: "b".repeat(40),
        canonicalAncestors: [committedSha, baselineCommit],
        expectedParent: baselineCommit,
        commitTree: "c".repeat(40),
      },
    } as unknown as GoalGitCustodyObservationV1Facts;

    expect(deriveGoalGitCustodyCommitProofs(facts)).toEqual({
      matchingCommitObserved: true,
      expectedParentMatches: true,
      commitTreeMatchesAcceptedRevision: false,
    });

    const staleParent = {
      ...facts,
      observation: { ...facts.observation, expectedParent: "d".repeat(40) },
    };
    expect(deriveGoalGitCustodyCommitProofs(staleParent)).toEqual({
      matchingCommitObserved: true,
      expectedParentMatches: false,
      commitTreeMatchesAcceptedRevision: false,
    });

    const absentCommit = {
      ...facts,
      observation: { ...facts.observation, committedSha: null, commitTree: null },
    };
    expect(deriveGoalGitCustodyCommitProofs(absentCommit)).toEqual({
      matchingCommitObserved: false,
      expectedParentMatches: true,
      commitTreeMatchesAcceptedRevision: false,
    });
  });

  it("accepts only the exact 0032 admission joined to candidate, manifest, lease, terminal and accepted authority", () => {
    const input = {
      admission: externalDurableAdmission(),
      facts: externalDurableFacts(),
      acceptedAuthority: acceptedCandidateAuthority(),
      writerLease: { leaseId: writerLeaseId, epoch: 3, fencingToken: 7 },
    };
    expect(externalDurableAdmissionMatchesCustody(input)).toBe(true);

    type AdmissionCustodyInput = Parameters<typeof externalDurableAdmissionMatchesCustody>[0];
    const mismatchCases: Array<[string, () => AdmissionCustodyInput]> = [
      ["absent admission", () => ({ ...input, admission: null })],
      ["wrong organization", () => ({ ...input, admission: externalDurableAdmission({ organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }) })],
      ["wrong workspace", () => ({ ...input, admission: externalDurableAdmission({ workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }) })],
      ["wrong goal", () => ({ ...input, admission: externalDurableAdmission({ goalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }) })],
      ["wrong goal version", () => ({ ...input, admission: externalDurableAdmission({ goalVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }) })],
      ["wrong repository binding", () => ({ ...input, admission: externalDurableAdmission({ repositoryBindingId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }) })],
      ["wrong repository", () => ({ ...input, admission: externalDurableAdmission({ repositoryId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }) })],
      ["wrong device", () => ({ ...input, admission: externalDurableAdmission({ deviceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }) })],
      ["wrong job", () => ({ ...input, admission: externalDurableAdmission({ jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }) })],
      ["wrong run", () => ({ ...input, admission: externalDurableAdmission({ executionRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }) })],
      ["wrong writer lease", () => ({ ...input, admission: externalDurableAdmission({ writerLeaseId: "lease-other" }) })],
      ["wrong lease epoch", () => ({ ...input, admission: externalDurableAdmission({ writerEpoch: 4 }) })],
      ["wrong fencing token", () => ({ ...input, admission: externalDurableAdmission({ writerFencingToken: 8 }) })],
      ["wrong terminal proof", () => ({ ...input, admission: externalDurableAdmission({ terminalProofDigest: "f".repeat(64) }) })],
      ["wrong custody revision", () => ({ ...input, admission: externalDurableAdmission({ custodyRevision: 4 }) })],
      ["wrong baseline", () => ({ ...input, admission: externalDurableAdmission({ baselineCommit: "f".repeat(40) }) })],
      ["wrong candidate bytes", () => ({ ...input, admission: externalDurableAdmission({ candidateContentDigest: otherBytes }) })],
      ["wrong accepted diff", () => ({ ...input, admission: externalDurableAdmission({ acceptedDiffSha256: "f".repeat(64) }) })],
      ["wrong changed paths", () => ({ ...input, admission: externalDurableAdmission({ changedPathsDigest: "f".repeat(64) }) })],
      ["wrong accepted escrow digest", () => ({ ...input, admission: externalDurableAdmission({ acceptedEscrowDigest: otherManifest }) })],
      ["wrong accepted manifest", () => ({ ...input, admission: externalDurableAdmission({ manifestDigest: otherManifest }) })],
      ["write/readback byte mismatch", () => ({ ...input, admission: externalDurableAdmission({ readbackObjectBytesDigest: otherBytes }) })],
      ["facts claim only local storage", () => ({ ...input, facts: { ...input.facts, observation: { ...input.facts.observation, escrowStorageClass: "LOCAL_PERSISTED" } } as unknown as GoalGitCustodyObservationV1Facts })],
      ["0031 authority cannot claim external durability", () => ({ ...input, acceptedAuthority: acceptedCandidateAuthority({ durableEscrowProven: true }) })],
      ["0031 manifest cannot claim external durability", () => ({ ...input, acceptedAuthority: acceptedCandidateAuthority({ manifest: { durableEscrowProven: true, escrowDigest: acceptedEscrowDigest, candidateContentDigest: candidateBytes, files: fileIdentities } }) })],
      ["accepted authority candidate mismatch", () => ({ ...input, acceptedAuthority: acceptedCandidateAuthority({ candidateContentDigest: otherBytes }) })],
    ];

    for (const [label, makeInput] of mismatchCases) {
      expect(externalDurableAdmissionMatchesCustody(makeInput()), label).toBe(false);
    }
  });
});
