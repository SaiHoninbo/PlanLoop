import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/goalBinding.js";
import {
  evaluateGoalGitCustody,
  goalGitCustodyIdentityDigest,
  parseGoalGitCustodyEvaluationInput,
  type GoalGitCustodyCurrentIdentity,
  type GoalGitCustodyEvaluationInput,
  type GoalGitCustodyIdentity,
  type GoalGitCustodyObservation,
  type GoalGitCustodyProofs,
  type GoalGitCustodyWriterAuthority,
} from "../src/goalGitCustody.js";
import {
  evaluateGoalGitLifecycleReconciliation,
  evaluateGoalGitLifecycleReconciliationV2,
} from "../src/goalGitLifecycle.js";
import { createCompleteV2Facts, createV2Envelope } from "./goalGitCustodyV2Fixture.js";

const HASH = "a".repeat(64);
const HASH_B = "b".repeat(64);
const COMMIT = "c".repeat(40);
const COMMIT_B = "d".repeat(40);
const deviceAttestation = createV2Envelope(createCompleteV2Facts(COMMIT));
const lifecyclePass = evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation, classifications: [] });

function historicalV1LifecyclePass() {
  const { contentDigest: _digest, ...summary } = evaluateGoalGitLifecycleReconciliation({
    sourceCustodyClosed: true,
    classifications: [],
  });
  const historical = { ...summary, status: "PASS" as const, sourceCustodyClosed: true, reasons: [] };
  return {
    ...historical,
    contentDigest: createHash("sha256").update(canonicalJson(historical), "utf8").digest("hex"),
  };
}

function identity(): GoalGitCustodyIdentity {
  return {
    repositoryBindingId: "88888888-8888-4888-8888-888888888888",
    goalId: "66666666-6666-4666-8666-666666666666",
    goalVersionId: "77777777-7777-4777-8777-777777777777",
    custodyRevision: 3,
    writerLease: {
      leaseId: "writer-lease-custody-1",
      epoch: 3,
      fencingToken: 7,
      leaseDigest: HASH,
    },
    acceptedCandidate: {
      baselineCommit: "a".repeat(40),
      escrowDigest: "e".repeat(64),
      diffSha256: "f".repeat(64),
      changedPathsDigest: "1".repeat(64),
    },
  };
}

function currentIdentity(source = identity()): GoalGitCustodyCurrentIdentity {
  return {
    repositoryBindingId: source.repositoryBindingId,
    goalId: source.goalId,
    goalVersionId: source.goalVersionId,
    custodyRevision: source.custodyRevision,
    acceptedCandidate: { ...source.acceptedCandidate },
  };
}

function observation(overrides: Partial<GoalGitCustodyObservation> = {}): GoalGitCustodyObservation {
  return {
    branchRef: "phase-a-candidate",
    worktreeRealpath: "/private/tmp/planloop-phase-a.eSuWNS",
    worktreeStatusDigest: HASH,
    worktreeState: "CLEAN",
    indexState: "EMPTY",
    currentHead: COMMIT,
    canonicalHead: COMMIT,
    remoteHead: COMMIT,
    committedSha: null,
    containment: "NOT_PROVEN",
    uniqueCommits: [],
    untrackedState: "NONE",
    ...overrides,
  };
}

function writerAuthority(overrides: Partial<GoalGitCustodyWriterAuthority> = {}): GoalGitCustodyWriterAuthority {
  return {
    status: "ACTIVE",
    referencedLeaseId: "writer-lease-custody-1",
    referencedLeaseDigest: HASH,
    currentEpoch: 3,
    currentFencingToken: 7,
    transitionProof: {
      valid: false,
      transition: "NONE",
      referencesAcceptedLease: false,
      occurredAfterIntegration: false,
    },
    supersedingWriterActive: false,
    ...overrides,
  };
}

function proofs(overrides: Partial<GoalGitCustodyProofs> = {}): GoalGitCustodyProofs {
  return {
    pmAcceptance: "VALID",
    verifier: "PASS",
    durableEscrowVerified: true,
    currentCandidateBytesMatchEscrow: true,
    observedGoalOwnedDeltaMatches: true,
    outOfScopeBytes: false,
    overlappingWriter: false,
    canonicalAncestryAdmissible: true,
    matchingCommitObserved: false,
    commitTreeMatchesAcceptedRevision: true,
    expectedParentMatches: true,
    extraLocalCommits: false,
    freshRemoteReadback: true,
    remoteContainsMatchingCommit: false,
    forcePushRequired: false,
    explicitPushAuthority: true,
    canonicalLineageAdvanced: false,
    remoteLineageAdvanced: false,
    integrationContainmentProven: false,
    remoteContainmentProven: false,
    ambiguousUniqueSourceBytes: false,
    childGoalReferencesCustody: false,
    durableEscrowOutsideDisposableWorkspace: true,
    retirementObserved: false,
    ...overrides,
  };
}

function sourceInput(overrides: {
  acceptedIdentity?: Partial<GoalGitCustodyIdentity>;
  currentAuthorityReadback?: Partial<GoalGitCustodyCurrentIdentity>;
  currentWriterAuthority?: Partial<GoalGitCustodyWriterAuthority>;
  observation?: Partial<GoalGitCustodyObservation>;
  proofs?: Partial<GoalGitCustodyProofs>;
  deviceAttestation?: Extract<GoalGitCustodyEvaluationInput, { mode: "SOURCE_CHANGE" }>["deviceAttestation"];
  lifecycleReconciliation?: Extract<GoalGitCustodyEvaluationInput, { mode: "SOURCE_CHANGE" }>["lifecycleReconciliation"];
} = {}): Extract<GoalGitCustodyEvaluationInput, { mode: "SOURCE_CHANGE" }> {
  const accepted = { ...identity(), ...overrides.acceptedIdentity };
  return {
    mode: "SOURCE_CHANGE",
    acceptedIdentity: accepted,
    currentAuthorityReadback: {
      ...currentIdentity(accepted),
      ...overrides.currentAuthorityReadback,
    },
    currentWriterAuthority: {
      ...writerAuthority(),
      ...overrides.currentWriterAuthority,
    },
    observation: observation(overrides.observation),
    proofs: proofs(overrides.proofs),
    deviceAttestation: overrides.deviceAttestation ?? deviceAttestation,
    ...(overrides.lifecycleReconciliation === undefined
      ? {}
      : { lifecycleReconciliation: overrides.lifecycleReconciliation }),
  };
}

describe("Goal-bound Git custody contract", () => {
  it("keeps no-source-change separate from source-change identity", () => {
    const result = evaluateGoalGitCustody({
      mode: "NO_SOURCE_CHANGE",
      repositoryBindingId: "binding-1",
      goalId: "goal-1",
      goalVersionId: "goal-version-1",
      explicitTerminalProof: true,
    });
    expect(result).toEqual({
      state: "WORKING",
      commitEligible: false,
      pushEligible: false,
      sourceCustodyClosed: false,
      retirementEligible: false,
      successorAdmission: "ALLOWED",
      reasons: ["NO_SOURCE_CHANGE_TERMINAL"],
    });

    expect(() => parseGoalGitCustodyEvaluationInput({
      mode: "NO_SOURCE_CHANGE",
      repositoryBindingId: "binding-1",
      goalId: "goal-1",
      goalVersionId: "goal-version-1",
      explicitTerminalProof: true,
      acceptedIdentity: identity(),
    })).toThrow(/UNKNOWN_FIELD/);
  });

  it("allows successors only from a versioned no-change closure identity", () => {
    const evaluation = parseGoalGitCustodyEvaluationInput({
      mode: "NO_SOURCE_CHANGE",
      schemaVersion: 2,
      repositoryBindingId: "99999999-9999-4999-8999-999999999999",
      goalId: "77777777-7777-4777-8777-777777777777",
      goalVersionId: "88888888-8888-4888-8888-888888888888",
      explicitTerminalProof: true,
      closureEventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      closureDigest: HASH,
      terminalAuditEventId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      terminalEventDigest: HASH_B,
      terminalProofDigest: "e".repeat(64),
      observationDigest: "f".repeat(64),
      requestId: "no-change-request-1",
      requestDigest: HASH,
      writerLeaseId: "writer-lease-nochange-1",
      writerEpoch: 5,
      writerFencingToken: 8,
      writerLeaseDigest: HASH_B,
      jobId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      executionRunId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      repositoryId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      baselineHead: COMMIT,
    });
    expect(evaluation).toMatchObject({ mode: "NO_SOURCE_CHANGE", schemaVersion: 2 });
    expect(evaluateGoalGitCustody(evaluation)).toMatchObject({
      state: "SOURCE_CUSTODY_CLOSED",
      sourceCustodyClosed: true,
      successorAdmission: "ALLOWED",
      commitEligible: false,
      pushEligible: false,
    });
    expect(() => parseGoalGitCustodyEvaluationInput({
      ...evaluation,
      closureDigest: "not-a-digest",
    })).toThrow(/SHA256/u);
  });

  it("excludes branch and worktree metadata from the authoritative identity digest", () => {
    const left = sourceInput();
    const right = sourceInput({ observation: { branchRef: "renamed", worktreeRealpath: "/relocated/worktree" } });
    expect(goalGitCustodyIdentityDigest(left.acceptedIdentity)).toBe(goalGitCustodyIdentityDigest(right.acceptedIdentity));
    expect(() => parseGoalGitCustodyEvaluationInput({
      ...left,
      observation: { ...left.observation, writerLeaseAuthority: "ACTIVE" },
    })).toThrow(/UNKNOWN_FIELD_writerLeaseAuthority/);
  });

  it("requires an exact ACTIVE accepted lease for commit eligibility", () => {
    expect(evaluateGoalGitCustody(sourceInput()).state).toBe("COMMIT_ELIGIBLE");
    expect(evaluateGoalGitCustody(sourceInput({
      currentWriterAuthority: {
        status: "RELEASED",
        transitionProof: {
          valid: true,
          transition: "RELEASE",
          referencesAcceptedLease: true,
          occurredAfterIntegration: false,
        },
      },
    })).state).toBe("CUSTODY_STALE");
    const released = evaluateGoalGitCustody(sourceInput({
      currentWriterAuthority: {
        status: "RELEASED",
        currentEpoch: 4,
        currentFencingToken: 8,
        transitionProof: {
          valid: true,
          transition: "RELEASE",
          referencesAcceptedLease: true,
          occurredAfterIntegration: true,
        },
      },
      proofs: { integrationContainmentProven: true },
    }));
    expect(released.state).toBe("CUSTODY_STALE");
    expect(released.commitEligible).toBe(false);
  });

  it("classifies commit, push, and remote observation deterministically", () => {
    const committed = sourceInput({
      observation: { committedSha: COMMIT_B },
      proofs: { matchingCommitObserved: true },
    });
    expect(evaluateGoalGitCustody(committed).state).toBe("PUSH_ELIGIBLE");
    expect(evaluateGoalGitCustody({
      ...committed,
      proofs: { ...committed.proofs, remoteContainsMatchingCommit: true },
    }).state).toBe("PUSH_OBSERVED");
    expect(evaluateGoalGitCustody(committed).pushEligible).toBe(true);
  });

  it("keeps the exact writer active through commit, push, and integration before terminal release", () => {
    const accepted = sourceInput({
      observation: {
        worktreeState: "DIRTY",
        currentHead: COMMIT,
        canonicalHead: COMMIT,
        committedSha: null,
        containment: "NOT_PROVEN",
      },
    });
    expect(evaluateGoalGitCustody(accepted).state).toBe("COMMIT_ELIGIBLE");
    expect(accepted.currentWriterAuthority.status).toBe("ACTIVE");
    expect(accepted.currentWriterAuthority.currentEpoch).toBe(accepted.acceptedIdentity.writerLease.epoch);
    expect(accepted.currentWriterAuthority.currentFencingToken).toBe(accepted.acceptedIdentity.writerLease.fencingToken);

    const committed = {
      ...accepted,
      observation: {
        ...accepted.observation,
        worktreeState: "CLEAN" as const,
        currentHead: COMMIT_B,
        canonicalHead: COMMIT_B,
        committedSha: COMMIT_B,
      },
      proofs: { ...accepted.proofs, matchingCommitObserved: true },
    };
    expect(evaluateGoalGitCustody(committed).state).toBe("PUSH_ELIGIBLE");
    expect(committed.currentWriterAuthority.status).toBe("ACTIVE");

    const pushed = {
      ...committed,
      observation: { ...committed.observation, remoteHead: COMMIT_B },
      proofs: { ...committed.proofs, remoteContainsMatchingCommit: true },
    };
    expect(evaluateGoalGitCustody(pushed).state).toBe("PUSH_OBSERVED");
    expect(pushed.currentWriterAuthority.status).toBe("ACTIVE");

    const integrated = {
      ...pushed,
      observation: { ...pushed.observation, containment: "PROVEN" as const },
      proofs: { ...pushed.proofs, integrationContainmentProven: true },
    };
    expect(evaluateGoalGitCustody(integrated).state).toBe("INTEGRATION_PROVEN");
    expect(integrated.currentWriterAuthority.status).toBe("ACTIVE");

    const terminalAttestation = createV2Envelope(createCompleteV2Facts(COMMIT_B));
    const released = {
      ...integrated,
      deviceAttestation: terminalAttestation,
      lifecycleReconciliation: evaluateGoalGitLifecycleReconciliationV2({
        deviceAttestation: terminalAttestation,
        classifications: [],
      }),
      currentWriterAuthority: writerAuthority({
        status: "RELEASED",
        currentEpoch: accepted.acceptedIdentity.writerLease.epoch + 1,
        currentFencingToken: accepted.acceptedIdentity.writerLease.fencingToken + 1,
        transitionProof: {
          valid: true,
          transition: "RELEASE",
          referencesAcceptedLease: true,
          occurredAfterIntegration: true,
        },
      }),
    };
    const closed = evaluateGoalGitCustody(released);
    expect(closed.state).toBe("SOURCE_CUSTODY_CLOSED");
    expect(closed.sourceCustodyClosed).toBe(true);
  });

  it("requires the accepted/current identity comparison and classifies lineage drift", () => {
    expect(evaluateGoalGitCustody(sourceInput({
      currentAuthorityReadback: { custodyRevision: 4 },
    })).state).toBe("CUSTODY_STALE");
    expect(evaluateGoalGitCustody(sourceInput({
      proofs: { canonicalLineageAdvanced: true },
    })).state).toBe("RECONCILIATION_REQUIRED");
    expect(evaluateGoalGitCustody(sourceInput({
      proofs: { currentCandidateBytesMatchEscrow: false },
    })).state).toBe("CUSTODY_STALE");
    expect(evaluateGoalGitCustody(sourceInput({
      proofs: { pmAcceptance: "ABSENT", canonicalLineageAdvanced: true },
    })).state).toBe("WORKING");
  });

  it("closes custody only after integration and a valid terminal writer transition", () => {
    const integrated = sourceInput({
      observation: { committedSha: COMMIT_B, containment: "PROVEN" },
      currentWriterAuthority: {
        status: "RELEASED",
        currentEpoch: 4,
        currentFencingToken: 8,
        transitionProof: {
          valid: true,
          transition: "RELEASE",
          referencesAcceptedLease: true,
          occurredAfterIntegration: true,
        },
      },
      proofs: {
        matchingCommitObserved: true,
        remoteContainsMatchingCommit: true,
        integrationContainmentProven: true,
      },
      lifecycleReconciliation: lifecyclePass,
    });
    const result = evaluateGoalGitCustody(integrated);
    expect(result.state).toBe("SOURCE_CUSTODY_CLOSED");
    expect(result.sourceCustodyClosed).toBe(true);
    expect(result.successorAdmission).toBe("ALLOWED");
  });

  it("keeps closure monotonic through retirement eligibility and retirement observation", () => {
    const base = sourceInput({
      observation: { committedSha: COMMIT_B, containment: "PROVEN" },
      currentWriterAuthority: {
        status: "FENCED",
        currentEpoch: 4,
        currentFencingToken: 8,
        transitionProof: {
          valid: true,
          transition: "FENCE",
          referencesAcceptedLease: true,
          occurredAfterIntegration: true,
        },
      },
      proofs: {
        matchingCommitObserved: true,
        remoteContainsMatchingCommit: true,
        integrationContainmentProven: true,
        remoteContainmentProven: true,
      },
      lifecycleReconciliation: lifecyclePass,
    });
    const closed = evaluateGoalGitCustody(base);
    expect(closed.state).toBe("RETIREMENT_ELIGIBLE");
    expect(closed.sourceCustodyClosed).toBe(true);
    expect(closed.successorAdmission).toBe("ALLOWED");
    const retired = evaluateGoalGitCustody({ ...base, proofs: { ...base.proofs, retirementObserved: true } });
    expect(retired.state).toBe("RETIRED");
    expect(retired.sourceCustodyClosed).toBe(true);
    expect(retired.successorAdmission).toBe("ALLOWED");
  });

  it("requires lifecycle reconciliation at source closeout and rejects blocked or missing evidence", () => {
    const base = sourceInput({
      observation: { committedSha: COMMIT_B, containment: "PROVEN" },
      currentWriterAuthority: {
        status: "FENCED",
        currentEpoch: 4,
        currentFencingToken: 8,
        transitionProof: {
          valid: true,
          transition: "FENCE",
          referencesAcceptedLease: true,
          occurredAfterIntegration: true,
        },
      },
      proofs: {
        matchingCommitObserved: true,
        remoteContainsMatchingCommit: true,
        integrationContainmentProven: true,
      },
    });
    const lifecycleBlocked = evaluateGoalGitLifecycleReconciliation({
      sourceCustodyClosed: true,
      classifications: [{
        path: "src/unknown.ts",
        ownership: "UNKNOWN_ORPHANED",
        overlap: "OVERLAPPING_CURRENT_GOAL",
        disposition: "UNRESOLVED",
        evidenceRef: "custody/unknown",
        evidenceDigest: HASH,
        provenance: "AUTHORITATIVE_EVIDENCE",
      }],
    });
    const missing = evaluateGoalGitCustody(base);
    expect(missing.sourceCustodyClosed).toBe(false);
    expect(missing.reasons).toContain("GOAL_GIT_LIFECYCLE_RECONCILIATION_BLOCKED");
    expect(missing.lifecycleReconciliation).toBeUndefined();

    const blocked = evaluateGoalGitCustody({ ...base, lifecycleReconciliation: lifecycleBlocked });
    expect(blocked.sourceCustodyClosed).toBe(false);
    expect(blocked.reasons).toContain("GOAL_GIT_LIFECYCLE_RECONCILIATION_BLOCKED");
    expect(blocked.lifecycleReconciliation?.status).toBe("BLOCKED");

    const closed = evaluateGoalGitCustody({ ...base, lifecycleReconciliation: lifecyclePass });
    expect(closed.sourceCustodyClosed).toBe(true);
    expect(closed.lifecycleReconciliation?.status).toBe("PASS");
    expect(parseGoalGitCustodyEvaluationInput({ ...base, lifecycleReconciliation: lifecyclePass }).mode).toBe("SOURCE_CHANGE");

    const legacyPass = historicalV1LifecyclePass();
    const legacyCloseout = evaluateGoalGitCustody({ ...base, lifecycleReconciliation: legacyPass });
    expect(legacyCloseout.sourceCustodyClosed).toBe(false);
    expect(legacyCloseout.reasons).toContain("GOAL_GIT_LIFECYCLE_RECONCILIATION_BLOCKED");

    const withoutAttestation = { ...base };
    delete withoutAttestation.deviceAttestation;
    const missingV2Observation = evaluateGoalGitCustody({
      ...withoutAttestation,
      lifecycleReconciliation: lifecyclePass,
    });
    expect(missingV2Observation.sourceCustodyClosed).toBe(false);

    const differentObservation = createV2Envelope(createCompleteV2Facts(COMMIT));
    const mismatchedEnvelope = evaluateGoalGitCustody({
      ...base,
      deviceAttestation: differentObservation,
      lifecycleReconciliation: lifecyclePass,
    });
    expect(mismatchedEnvelope.sourceCustodyClosed).toBe(false);

    const mismatchedHead = evaluateGoalGitCustody({
      ...base,
      observation: { ...base.observation, currentHead: COMMIT_B },
      lifecycleReconciliation: lifecyclePass,
    });
    expect(mismatchedHead.sourceCustodyClosed).toBe(false);

    const mismatchedAuthority = evaluateGoalGitCustody({
      ...base,
      acceptedIdentity: { ...base.acceptedIdentity, custodyRevision: 4 },
      currentAuthorityReadback: { ...base.currentAuthorityReadback, custodyRevision: 4 },
      lifecycleReconciliation: lifecyclePass,
    });
    expect(mismatchedAuthority.sourceCustodyClosed).toBe(false);
  });

  it("does not let an unbound legacy V1 PASS close custody after integration and release", () => {
    const legacyPass = historicalV1LifecyclePass();
    const input = sourceInput({
      observation: { committedSha: COMMIT_B, containment: "PROVEN" },
      currentWriterAuthority: {
        status: "RELEASED",
        currentEpoch: 4,
        currentFencingToken: 8,
        transitionProof: {
          valid: true,
          transition: "RELEASE",
          referencesAcceptedLease: true,
          occurredAfterIntegration: true,
        },
      },
      proofs: {
        matchingCommitObserved: true,
        remoteContainsMatchingCommit: true,
        integrationContainmentProven: true,
        durableEscrowOutsideDisposableWorkspace: false,
      },
      lifecycleReconciliation: legacyPass,
    });
    delete input.deviceAttestation;

    const result = evaluateGoalGitCustody(input);
    expect(result.lifecycleReconciliation?.status).toBe("PASS");
    expect(result.sourceCustodyClosed).toBe(false);
    expect(result.successorAdmission).toBe("BLOCKED");
    expect(result.reasons).toContain("GOAL_GIT_LIFECYCLE_RECONCILIATION_BLOCKED");
  });

  it("does not let an unbound legacy V1 PASS authorize retirement with either escrow scope", () => {
    const legacyPass = historicalV1LifecyclePass();
    for (const durableEscrowOutsideDisposableWorkspace of [true, false]) {
      const input = sourceInput({
        observation: { committedSha: COMMIT_B, containment: "PROVEN" },
        currentWriterAuthority: {
          status: "FENCED",
          currentEpoch: 4,
          currentFencingToken: 8,
          transitionProof: {
            valid: true,
            transition: "FENCE",
            referencesAcceptedLease: true,
            occurredAfterIntegration: true,
          },
        },
        proofs: {
          matchingCommitObserved: true,
          remoteContainsMatchingCommit: true,
          integrationContainmentProven: true,
          remoteContainmentProven: true,
          durableEscrowOutsideDisposableWorkspace,
          retirementObserved: true,
        },
        lifecycleReconciliation: legacyPass,
      });
      delete input.deviceAttestation;

      const result = evaluateGoalGitCustody(input);
      expect(result.lifecycleReconciliation?.status).toBe("PASS");
      expect(result.sourceCustodyClosed).toBe(false);
      expect(result.retirementEligible).toBe(false);
      expect(result.successorAdmission).toBe("BLOCKED");
      expect(result.reasons).toContain("GOAL_GIT_LIFECYCLE_RECONCILIATION_BLOCKED");
      expect(result.reasons).toContain("RETIRED_WITHOUT_CLOSED_CUSTODY");
    }
  });

  it("does not accept a retirement observation without closed custody", () => {
    const result = evaluateGoalGitCustody(sourceInput({ proofs: { retirementObserved: true } }));
    expect(result.state).toBe("CUSTODY_STALE");
    expect(result.sourceCustodyClosed).toBe(false);
    expect(result.successorAdmission).toBe("BLOCKED");
    expect(result.reasons).toContain("RETIRED_WITHOUT_CLOSED_CUSTODY");
  });

  it("requires escrow outside the disposable workspace before retirement eligibility", () => {
    const base = sourceInput({
      observation: { committedSha: COMMIT_B, containment: "PROVEN" },
      currentWriterAuthority: {
        status: "FENCED",
        currentEpoch: 4,
        currentFencingToken: 8,
        transitionProof: {
          valid: true,
          transition: "FENCE",
          referencesAcceptedLease: true,
          occurredAfterIntegration: true,
        },
      },
      proofs: {
        matchingCommitObserved: true,
        remoteContainsMatchingCommit: true,
        integrationContainmentProven: true,
        remoteContainmentProven: true,
        durableEscrowOutsideDisposableWorkspace: false,
      },
      lifecycleReconciliation: lifecyclePass,
    });

    const result = evaluateGoalGitCustody(base);
    expect(result.state).toBe("SOURCE_CUSTODY_CLOSED");
    expect(result.sourceCustodyClosed).toBe(true);
    expect(result.retirementEligible).toBe(false);
    expect(result.successorAdmission).toBe("ALLOWED");
    expect(result.reasons).toContain("DURABLE_ESCROW_NOT_EXTERNAL");
  });

  it("does not accept retirement observation without external durable escrow", () => {
    const base = sourceInput({
      observation: { committedSha: COMMIT_B, containment: "PROVEN" },
      currentWriterAuthority: {
        status: "FENCED",
        currentEpoch: 4,
        currentFencingToken: 8,
        transitionProof: {
          valid: true,
          transition: "FENCE",
          referencesAcceptedLease: true,
          occurredAfterIntegration: true,
        },
      },
      proofs: {
        matchingCommitObserved: true,
        remoteContainsMatchingCommit: true,
        integrationContainmentProven: true,
        remoteContainmentProven: true,
        durableEscrowOutsideDisposableWorkspace: false,
        retirementObserved: true,
      },
      lifecycleReconciliation: lifecyclePass,
    });

    const result = evaluateGoalGitCustody(base);
    expect(result.state).toBe("SOURCE_CUSTODY_CLOSED");
    expect(result.sourceCustodyClosed).toBe(true);
    expect(result.retirementEligible).toBe(false);
    expect(result.successorAdmission).toBe("ALLOWED");
    expect(result.reasons).toContain("RETIREMENT_OBSERVATION_INCOMPLETE");
    expect(result.reasons).toContain("DURABLE_ESCROW_NOT_EXTERNAL");
  });

  it("blocks contaminated, ambiguous, and incomplete paths without side effects", () => {
    expect(evaluateGoalGitCustody(sourceInput({ observation: { indexState: "CONTAMINATED" } })).state).toBe("CANDIDATE_ACCEPTED");
    expect(evaluateGoalGitCustody(sourceInput({ proofs: { overlappingWriter: true } })).reasons).toContain("OVERLAPPING_WRITER");
    expect(evaluateGoalGitCustody(sourceInput({
      observation: { committedSha: COMMIT_B },
      proofs: { matchingCommitObserved: true, extraLocalCommits: true },
    })).reasons).toContain("EXTRA_LOCAL_COMMITS");
    const input = sourceInput({ observation: { worktreeRealpath: null } });
    expect(evaluateGoalGitCustody(input).state).toBe("COMMIT_ELIGIBLE");
    expect(input).toEqual(sourceInput({ observation: { worktreeRealpath: null } }));
  });

  it("emits stable reason ordering for identical input", () => {
    const input = sourceInput({
      proofs: {
        verifier: "FAIL",
        overlappingWriter: true,
        outOfScopeBytes: true,
      },
    });
    const first = evaluateGoalGitCustody(input);
    const second = evaluateGoalGitCustody(input);
    expect(first).toEqual(second);
    expect(first.reasons).toEqual([
      "VERIFIER_NOT_PASS",
      "OVERLAPPING_WRITER",
      "OUT_OF_SCOPE_BYTES",
      "COMMIT_NOT_OBSERVED",
    ]);
  });
});
