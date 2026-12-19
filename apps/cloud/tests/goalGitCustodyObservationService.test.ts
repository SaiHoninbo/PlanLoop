import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  deriveGoalGitCustodyDurableEscrowProof,
  deriveGoalGitCustodyCommitProofs,
  deriveGoalGitCustodyExternalDurableAdmissionProof,
  deriveGoalGitCustodyEscrowProofs,
  externalDurableAdmissionMatchesCustody,
  goalGitCustodyPmAcceptanceProof,
  goalGitCustodyTerminalHeadMatchesObservation,
  goalGitCustodyCanonicalLineageAdvanced,
  deriveGoalGitCustodyLifecycleV2,
} from "../src/goalGitCustodyObservationService.js";
import type { ExternalDurableEscrowAdmissionReadback } from "../src/externalDurableEscrowAdmissionService.js";
import {
  goalGitCustodyIdentityDigest,
  parseGoalGitCustodyObservationV1,
  parseGoalGitCustodyObservationV2,
  type GoalGitCustodyIdentity,
  type GoalGitCustodyObservationV1Facts,
} from "@planloop/shared-contracts";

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

function lifecycleV2Input(partial = false) {
  const fixture = JSON.parse(readFileSync(new URL("../../../packages/shared-contracts/fixtures/goalGitCustodyObservationV1.json", import.meta.url), "utf8")) as { payload: unknown };
  const issuedAt = new Date().toISOString();
  const v1 = parseGoalGitCustodyObservationV1({
    requestVersion: 1,
    purpose: "GOAL_GIT_CUSTODY_OBSERVATION",
    facts: { ...(fixture.payload as Record<string, unknown>), issuedAt },
    signature: "A".repeat(86),
  }).facts;
  const writerWorktreeIdentity = { pathDigest: "a".repeat(64), device: "12", inode: "34" };
  const acceptedIdentity: GoalGitCustodyIdentity = {
    repositoryBindingId: v1.repositoryBindingId,
    goalId: v1.goalId,
    goalVersionId: v1.goalVersionId,
    custodyRevision: v1.custodyRevision,
    writerLease: {
      leaseId: v1.writerLeaseId,
      epoch: 3,
      fencingToken: 7,
      leaseDigest: "f".repeat(64),
    },
    acceptedCandidate: {
      baselineCommit: v1.baselineCommit,
      escrowDigest: v1.escrowDigest,
      diffSha256: v1.diffSha256,
      changedPathsDigest: v1.changedPathsDigest,
    },
  };
  const authorityDigest = goalGitCustodyIdentityDigest(acceptedIdentity);
  const writerAuthority = {
    status: "ACTIVE" as const,
    referencedLeaseId: acceptedIdentity.writerLease.leaseId,
    referencedLeaseDigest: acceptedIdentity.writerLease.leaseDigest,
    currentEpoch: acceptedIdentity.writerLease.epoch,
    currentFencingToken: acceptedIdentity.writerLease.fencingToken,
    transitionProof: { valid: true, transition: "NONE" as const, referencesAcceptedLease: true, occurredAfterIntegration: false },
    supersedingWriterActive: false,
  };
  const binding = {
    repositoryBindingId: v1.repositoryBindingId,
    goalId: v1.goalId,
    goalVersionId: v1.goalVersionId,
    custodyRevision: v1.custodyRevision,
    writerLeaseId: v1.writerLeaseId,
    writerEpoch: acceptedIdentity.writerLease.epoch,
    writerFencingToken: acceptedIdentity.writerLease.fencingToken,
    authorityDigest,
  };
  const writerWorktree = {
    head: v1.observation.currentHead,
    branchRef: v1.observation.branchRef,
    detached: false,
    bare: false,
    locked: false,
    prunable: false,
    statusCompleteness: "COMPLETE" as const,
    cleanliness: "CLEAN" as const,
    stagedPaths: [] as string[],
    unstagedPaths: [] as string[],
    untrackedPaths: [] as string[],
    changedPaths: [] as string[],
    changedPathDigest: "c".repeat(64),
    owner: "CURRENT_GOAL" as const,
    bindingStatus: "MATCHED" as const,
    goalId: v1.goalId,
    goalState: "ACTIVE" as const,
    writerCustody: "ACTIVE" as const,
    overlap: "NONE" as const,
    retirement: "NOT_APPLICABLE" as const,
    canonicalPathDigest: writerWorktreeIdentity.pathDigest,
    device: writerWorktreeIdentity.device,
    inode: writerWorktreeIdentity.inode,
    rawStatusDigest: v1.statusDigest,
    identityStatus: "PROVEN" as const,
    binding,
  };
  const facts = {
    ...v1,
    writerWorktreeIdentity,
    readObservationAnchors: {
      observedAt: v1.issuedAt,
      headAnchor: v1.observation.currentHead,
      statusDigest: v1.statusDigest,
      observationId: v1.requestId,
      observationCoherence: "COHERENT" as const,
      gitProbeStatus: "COMPLETE" as const,
      worktreeIdentity: { status: "PROVEN" as const, ...writerWorktreeIdentity },
    },
    companionInventory: {
      contractVersion: 2 as const,
      repositoryPathDigest: v1.worktreeIdentity.pathDigest,
      observedAt: v1.issuedAt,
      status: "PASS" as const,
      completeness: "COMPLETE" as const,
      worktrees: [writerWorktree],
    },
  };
  if (partial) {
    const withoutBinding = Object.fromEntries(Object.entries(writerWorktree).filter(([key]) => key !== "binding"));
    const inventoryItem = {
      ...withoutBinding,
      statusCompleteness: "PARTIAL" as const,
      cleanliness: "UNKNOWN" as const,
      changedPathDigest: null,
      rawStatusDigest: null,
      identityStatus: "PARTIAL" as const,
      owner: "UNKNOWN_OWNER" as const,
      bindingStatus: "NOT_PROVEN" as const,
      goalId: null,
      goalState: "UNKNOWN" as const,
      writerCustody: "UNPROVEN" as const,
    };
    const partialFacts = {
      ...facts,
      readObservationAnchors: {
        ...facts.readObservationAnchors,
        headAnchor: null,
        statusDigest: null,
        observationId: null,
        observationCoherence: "NOT_PROVEN" as const,
        gitProbeStatus: "NOT_REQUESTED" as const,
        worktreeIdentity: { status: "NOT_PROVEN" as const, pathDigest: null, device: null, inode: null },
      },
      companionInventory: {
        ...facts.companionInventory,
        status: "PARTIAL" as const,
        completeness: "PARTIAL" as const,
        worktrees: [inventoryItem],
      },
    };
    return {
      envelope: parseGoalGitCustodyObservationV2({
        requestVersion: 2,
        purpose: "GOAL_GIT_CUSTODY_OBSERVATION_V2",
        facts: partialFacts,
        signature: "A".repeat(86),
      }),
      acceptedIdentity,
      writerAuthority,
    };
  }
  return {
    envelope: parseGoalGitCustodyObservationV2({
      requestVersion: 2,
      purpose: "GOAL_GIT_CUSTODY_OBSERVATION_V2",
      facts,
      signature: "A".repeat(86),
    }),
    acceptedIdentity,
    writerAuthority,
  };
}

function lifecycleV2ResultWithBranchRefs(
  input: ReturnType<typeof lifecycleV2Input>,
  companionBranchRef: string | null,
  observationBranchRef: string | null,
  detached: boolean,
) {
  const facts = {
    ...input.envelope.facts,
    observation: {
      ...input.envelope.facts.observation,
      branchRef: observationBranchRef,
    },
    companionInventory: {
      ...input.envelope.facts.companionInventory,
      worktrees: input.envelope.facts.companionInventory.worktrees.map((item, index) => index === 0
        ? { ...item, branchRef: companionBranchRef, detached }
        : item),
    },
  };
  const envelope = parseGoalGitCustodyObservationV2({ ...input.envelope, facts });
  return deriveGoalGitCustodyLifecycleV2({
    envelope,
    acceptedIdentity: input.acceptedIdentity,
    writerAuthority: input.writerAuthority,
    now: Date.parse(envelope.facts.issuedAt),
  });
}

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
  it("passes V2 lifecycle only with a complete, identity-bound raw observation", () => {
    const input = lifecycleV2Input();
    const result = deriveGoalGitCustodyLifecycleV2({
      envelope: input.envelope,
      acceptedIdentity: input.acceptedIdentity,
      writerAuthority: input.writerAuthority,
      now: Date.parse(input.envelope.facts.issuedAt),
    });

    expect(result.status).toBe("PASS");
    expect(result.sourceCustodyClosed).toBe(true);
    expect(result.currentGoalUncommittedBytes).toBeNull();
    expect(result.observationBinding).toMatchObject({
      repositoryBindingId: input.envelope.facts.repositoryBindingId,
      goalId: input.envelope.facts.goalId,
      goalVersionId: input.envelope.facts.goalVersionId,
      writerWorktreeIdentity: input.envelope.facts.writerWorktreeIdentity,
      writerBinding: input.envelope.facts.companionInventory.worktrees[0].binding,
    });
  });

  it("matches full and short heads refs on either observation source", () => {
    const input = lifecycleV2Input();
    const shortBranch = input.envelope.facts.observation.branchRef;
    expect(shortBranch).not.toBeNull();
    const fullBranch = `refs/heads/${shortBranch}`;
    for (const [companion, observation] of [
      [fullBranch, shortBranch], [fullBranch, fullBranch],
      [shortBranch, fullBranch], [shortBranch, shortBranch],
    ]) {
      const result = lifecycleV2ResultWithBranchRefs(input, companion, observation, false);
      expect(result.status).toBe("PASS");
      expect(result.reasons).not.toContain("COMPANION_WRITER_BRANCH_MISMATCH");
    }
  });

  it("matches detached worktrees only when both branch refs are null", () => {
    const input = lifecycleV2Input();
    const result = lifecycleV2ResultWithBranchRefs(input, null, null, true);

    expect(result.status).toBe("PASS");
    expect(result.reasons).not.toContain("COMPANION_WRITER_BRANCH_MISMATCH");
  });

  it("rejects tag refs, invalid branch refs, and branch mismatches", () => {
    const input = lifecycleV2Input();
    const shortBranch = input.envelope.facts.observation.branchRef;
    const cases: Array<{ companionBranchRef: string | null; observationBranchRef: string | null; detached: boolean }> = [
      { companionBranchRef: `refs/tags/${shortBranch}`, observationBranchRef: shortBranch, detached: false },
      { companionBranchRef: shortBranch, observationBranchRef: `refs/tags/${shortBranch}`, detached: false },
      { companionBranchRef: shortBranch, observationBranchRef: "refs/heads/", detached: false },
      { companionBranchRef: "refs/heads/", observationBranchRef: shortBranch, detached: false },
      { companionBranchRef: "refs/heads/other", observationBranchRef: shortBranch, detached: false },
      { companionBranchRef: null, observationBranchRef: null, detached: false },
    ];

    for (const branchCase of cases) {
      const result = lifecycleV2ResultWithBranchRefs(
        input,
        branchCase.companionBranchRef,
        branchCase.observationBranchRef,
        branchCase.detached,
      );
      expect(result.status).toBe("BLOCKED");
      expect(result.reasons).toContain("COMPANION_WRITER_BRANCH_MISMATCH");
    }
  });

  it("blocks lifecycle when MCP anchors were not requested or Companion inventory is partial", () => {
    const input = lifecycleV2Input(true);
    const result = deriveGoalGitCustodyLifecycleV2({
      envelope: input.envelope,
      acceptedIdentity: input.acceptedIdentity,
      writerAuthority: input.writerAuthority,
      now: Date.parse(input.envelope.facts.issuedAt),
    });

    expect(result.status).toBe("BLOCKED");
    expect(result.sourceCustodyClosed).toBe(false);
    expect(result.reasons).toContain("MCP_OBSERVATION_NOT_REQUESTED");
    expect(result.reasons).toContain("COMPANION_INVENTORY_NOT_COMPLETE");
  });

  it("blocks lifecycle when Companion writer authority does not match the Cloud identity digest", () => {
    const input = lifecycleV2Input();
    const facts = {
      ...input.envelope.facts,
      companionInventory: {
        ...input.envelope.facts.companionInventory,
        worktrees: input.envelope.facts.companionInventory.worktrees.map(item => ({
          ...item,
          ...(item.binding ? { binding: { ...item.binding, authorityDigest: "0".repeat(64) } } : {}),
        })),
      },
    };
    const envelope = parseGoalGitCustodyObservationV2({ ...input.envelope, facts });
    const result = deriveGoalGitCustodyLifecycleV2({
      envelope,
      acceptedIdentity: input.acceptedIdentity,
      writerAuthority: input.writerAuthority,
      now: Date.parse(envelope.facts.issuedAt),
    });

    expect(result.status).toBe("BLOCKED");
    expect(result.reasons).toContain("COMPANION_WRITER_AUTHORITY_MISMATCH");
  });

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
      exactCandidateCommit: false,
    });

    const staleParent = {
      ...facts,
      observation: { ...facts.observation, expectedParent: "d".repeat(40) },
    };
    expect(deriveGoalGitCustodyCommitProofs(staleParent)).toEqual({
      matchingCommitObserved: true,
      expectedParentMatches: false,
      commitTreeMatchesAcceptedRevision: false,
      exactCandidateCommit: false,
    });

    const absentCommit = {
      ...facts,
      observation: { ...facts.observation, committedSha: null, commitTree: null },
    };
    expect(deriveGoalGitCustodyCommitProofs(absentCommit)).toEqual({
      matchingCommitObserved: false,
      expectedParentMatches: true,
      commitTreeMatchesAcceptedRevision: false,
      exactCandidateCommit: false,
    });
  });

  it("recognizes only a sole clean candidate commit as an expected advance from the terminal baseline", () => {
    const facts = externalDurableFacts();
    const committedSha = "a".repeat(40);
    const observed = {
      ...facts.observation,
      currentHead: committedSha,
      canonicalHead: committedSha,
      committedSha,
      expectedParent: facts.baselineCommit,
      commitTree: facts.expectedCommitTreeOid,
      canonicalAncestors: [committedSha, facts.baselineCommit],
      uniqueCommits: [committedSha],
      worktreeState: "CLEAN" as const,
      indexState: "EMPTY" as const,
    };
    const postCommit = { ...facts, observation: observed };
    expect(deriveGoalGitCustodyCommitProofs(postCommit, facts.expectedCommitTreeOid))
      .toMatchObject({ exactCandidateCommit: true });
    expect(deriveGoalGitCustodyCommitProofs(postCommit)).toMatchObject({ exactCandidateCommit: false });
    for (const observation of [
      { ...observed, currentHead: facts.baselineCommit },
      { ...observed, canonicalHead: facts.baselineCommit },
      { ...observed, committedSha: facts.baselineCommit },
      { ...observed, expectedParent: committedSha },
      { ...observed, canonicalAncestors: [committedSha] },
      { ...observed, uniqueCommits: [] },
      { ...observed, uniqueCommits: [committedSha, "b".repeat(40)] },
      { ...observed, worktreeState: "DIRTY" as const },
      { ...observed, indexState: "CONTAMINATED" as const },
      { ...observed, commitTree: "c".repeat(40) },
    ]) {
      expect(deriveGoalGitCustodyCommitProofs({ ...postCommit, observation }, facts.expectedCommitTreeOid))
        .toMatchObject({ exactCandidateCommit: false });
    }

    const integrated = {
      ...observed,
      uniqueCommits: [],
      remoteHead: committedSha,
      remoteObservedAt: "2026-09-05T23:59:00.000Z",
      remoteAncestors: [committedSha, facts.baselineCommit],
      integrationContainment: "PROVEN" as const,
      remoteContainment: "PROVEN" as const,
    };
    expect(deriveGoalGitCustodyCommitProofs({ ...postCommit, observation: integrated }, facts.expectedCommitTreeOid))
      .toMatchObject({ exactCandidateCommit: true });
    for (const observation of [
      { ...integrated, remoteHead: null },
      { ...integrated, remoteObservedAt: null },
      { ...integrated, remoteAncestors: [facts.baselineCommit, committedSha] },
      { ...integrated, remoteContainment: "NOT_PROVEN" as const },
      { ...integrated, integrationContainment: "NOT_PROVEN" as const },
    ]) {
      expect(deriveGoalGitCustodyCommitProofs({ ...postCommit, observation }, facts.expectedCommitTreeOid))
        .toMatchObject({ exactCandidateCommit: false });
    }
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

describe("terminal HEAD and persisted commit-tree authority", () => {
  it("treats only the proven direct child as expected pre-integration canonical movement", () => {
    const original = lifecycleV2Input().envelope.facts;
    const committed = "9".repeat(40);
    const facts = {
      ...original,
      observation: { ...original.observation, currentHead: committed, canonicalHead: committed,
        committedSha: committed, commitTree: original.expectedCommitTreeOid,
        expectedParent: original.baselineCommit, uniqueCommits: [committed] },
    };
    const advanced = (value: GoalGitCustodyObservationV1Facts, authority = true, integrated = false) =>
      goalGitCustodyCanonicalLineageAdvanced({
        facts: value, commitProofs: deriveGoalGitCustodyCommitProofs(value, authority ? value.expectedCommitTreeOid : null),
        expectedTreeAuthorityMatches: authority, integrationContainmentProven: integrated,
      });
    expect(advanced(facts)).toBe(false);
    expect(advanced(facts, true, true)).toBe(true);
    expect(advanced(facts, false)).toBe(true);
    for (const change of [
      { expectedParent: "8".repeat(40) }, { commitTree: "8".repeat(40) },
      { currentHead: "8".repeat(40) }, { canonicalHead: "8".repeat(40) },
      { uniqueCommits: [committed, "8".repeat(40)] },
    ]) expect(advanced({ ...facts, observation: { ...facts.observation, ...change } })).toBe(true);
  });

  it("accepts only the exact pre-commit baseline or its proven direct child", () => {
    const original = lifecycleV2Input().envelope.facts;
    const baseline = original.baselineCommit;
    const committed = "9".repeat(40);
    const writerLease = { leaseId: original.writerLeaseId, epoch: 3, fencingToken: 7 };
    const terminal = { finalHead: baseline };
    const pre = {
      ...original,
      observation: { ...original.observation, currentHead: baseline, canonicalHead: baseline,
        committedSha: null, commitTree: null, expectedParent: null, uniqueCommits: [] },
    };
    const authority = {
      schemaVersion: 1,
      organizationId: original.organizationId, workspaceId: original.workspaceId,
      goalId: original.goalId, goalVersionId: original.goalVersionId,
      repositoryBindingId: original.repositoryBindingId, repositoryId: original.repositoryId,
      deviceId: original.deviceId, acceptedCandidateEscrowAuthorityId: "accepted-escrow-1",
      jobId: original.engineeringExecutionJobId, executionRunId: original.executionRunId,
      writerLeaseId: writerLease.leaseId, writerEpoch: 3, writerFencingToken: 7,
      terminalProofDigest: original.terminalProofDigest,
      candidateContentDigest: original.observation.currentCandidateBytesDigest,
      custodyRevision: original.custodyRevision, baselineCommit: baseline,
      expectedCommitTreeOid: original.expectedCommitTreeOid,
      acceptedEscrowDigest: original.escrowDigest, acceptedDiffSha256: original.diffSha256,
      changedPathsDigest: original.changedPathsDigest, eligibilityDecisionDigest: "a".repeat(64),
      requestDigest: "b".repeat(64), idempotencyKey: "precommit-request", auditEventId: "audit-1",
    };
    const post = {
      ...pre,
      observation: { ...pre.observation, currentHead: committed, canonicalHead: committed,
        committedSha: committed, commitTree: original.expectedCommitTreeOid,
        expectedParent: baseline, uniqueCommits: [committed] },
    };
    const check = (facts: GoalGitCustodyObservationV1Facts, expectedTreeAuthority: unknown = authority) =>
      goalGitCustodyTerminalHeadMatchesObservation({
        facts, terminal, expectedTreeAuthority, writerLease, acceptedAuthorityId: "accepted-escrow-1",
      });
    expect(check(pre, null)).toBe(true);
    expect(check(post)).toBe(true);
    expect(goalGitCustodyTerminalHeadMatchesObservation({
      facts: post, terminal: { finalHead: "d".repeat(40) }, expectedTreeAuthority: authority,
      writerLease, acceptedAuthorityId: "accepted-escrow-1",
    })).toBe(false);
    expect(check(post, null)).toBe(false);
    expect(check(post, { ...authority, writerFencingToken: 8 })).toBe(false);
    expect(check(post, { ...authority, terminalProofDigest: "f".repeat(64) })).toBe(false);
    expect(check(post, { ...authority, acceptedCandidateEscrowAuthorityId: "different" })).toBe(false);
    for (const change of [
      { expectedParent: "8".repeat(40) }, { commitTree: "8".repeat(40) },
      { currentHead: "8".repeat(40) }, { canonicalHead: "8".repeat(40) },
      { uniqueCommits: [committed, "8".repeat(40)] },
    ]) {
      expect(check({ ...post, observation: { ...post.observation, ...change } })).toBe(false);
    }
    expect(check({ ...post, baselineCommit: "8".repeat(40) })).toBe(false);
  });
});
