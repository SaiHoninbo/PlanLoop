import { describe, expect, it } from "vitest";
import {
  ENGINEERING_INTENT_KIND,
  ENGINEERING_INTENT_VERSION,
  ENGINEERING_INTENT_VERSION_V3,
  PM_OPERATING_CONTRACT,
  buildEngineeringReadonlyConsultRequest,
  createGoalContinuationOrphanSuccessorIntentV3,
  createGoalContinuationSuccessorIntentV3,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayload,
  engineeringIntentToGoalContractPayloadV2,
  getPmOperatingContract,
  isEngineeringIntentReady,
  parseEngineeringIntent,
  parseEngineeringIntentByVersion,
  parseEngineeringIntentV2,
  parseEngineeringIntentV3,
  parseEngineeringReadonlyConsultReadback,
  parseEngineeringReadonlyConsultRequest,
  parsePmOperatingContract,
  pmOperatingContractDigest,
  projectEngineeringIntentForCodex,
  projectEngineeringIntentForPm,
  validateEngineeringIntentRevision,
  type EngineeringIntent,
} from "../src/engineeringIntent.js";
import {
  createGoalContinuationSuccessorLineageV1,
  disabledGoalContinuationSuccessorAuthorizationV1,
  goalContinuationSuccessorAuthorizationDigestV1,
} from "../src/goalContinuationSuccessorV1.js";
import { createOrphanGoalContinuationLineageV2 } from "../src/orphanGoalContinuationV2.js";
import { CANDIDATE_INTEGRITY_SCOPE_V1, CANDIDATE_INTEGRITY_VERIFIER_V1 } from "../src/candidateIntegrityEvidenceV1.js";
import { projectGoalV2ExecutableVerification } from "../src/goalExecutableVerifierBindingV1.js";

const criterion = {
  criterionId: "criterion-1",
  description: "The resolved capability is covered by the independent verifier.",
  required: true,
  verification: {
    verifierId: "planloop.verifier",
    verifierVersion: "1",
    verifierPolicyVersion: "1",
    typedParameters: { mode: "bounded" },
    expectedResult: { outcome: "PASS" },
    freeFormCommand: false,
  },
};

function intent(overrides: Partial<EngineeringIntent> = {}): EngineeringIntent {
  return parseEngineeringIntent({
    kind: ENGINEERING_INTENT_KIND,
    version: ENGINEERING_INTENT_VERSION,
    intentId: "intent-1",
    state: "INTENT_READY",
    originalHumanIntentReference: "human-request-1",
    problem: "Engineering handoff loses the resolved scope.",
    desiredOutcome: "A typed intent can be handed to the existing Goal flow.",
    currentReality: "Goal and handoff contracts exist, but no shared intent state exists.",
    targetCapability: "Versioned Human to PM to Codex intent resolution.",
    engineeringDelta: "Add strict shared intent/projection contracts without adding an execution engine.",
    nonGoals: ["parallel planning", "new UI"],
    acceptance: [criterion],
    assumptions: ["Low-risk reversible ambiguity can remain an explicit assumption."],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: { revisionId: "revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
    ...overrides,
  });
}

describe("PM operating contract and Engineering Intent", () => {
  it("preserves an explicit candidate verifier through draft revision and Goal compilation", () => {
    const draft = intent({ state: "INTENT_DRAFT", acceptance: [] });
    const verification = {
      ...CANDIDATE_INTEGRITY_VERIFIER_V1,
      typedParameters: { timeoutMs: 60_000 },
      expectedResult: { status: "PASS" },
      freeFormCommand: false,
    };
    const candidate = { criterionId: "candidate", description: "Verify the exact candidate in the approved isolated runtime.", required: true, verification };
    const legacy = parseEngineeringIntentV2({
      ...draft, state: "INTENT_READY", version: 2, acceptance: [criterion, candidate],
      semanticRequirements: [{ semanticId: "isolated", statement: "Use the authorized checkout.", semanticClass: "INVARIANT", closureBlocking: false }],
      revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "VERIFICATION_GAP" },
    });
    const oldContract = engineeringIntentToGoalContractPayloadV2(legacy);
    expect(projectGoalV2ExecutableVerification(oldContract)).toBeNull();
    expect(oldContract.acceptanceClaims.find(claim => claim.claimId === "candidate")?.scope).toEqual({ criterionId: "candidate" });

    const ready = parseEngineeringIntentV2({ ...legacy, candidateIntegrityCriterionId: "candidate" });
    expect(() => validateEngineeringIntentRevision(draft, ready)).not.toThrow();
    expect(projectEngineeringIntentForPm(ready).candidateIntegrityCriterionId).toBe("candidate");
    expect(projectEngineeringIntentForCodex(ready)).toMatchObject({ candidateIntegrityCriterionId: "candidate", executionAuthorized: false });
    const contract = engineeringIntentToGoalContractPayloadV2(ready);
    expect(contract.acceptanceClaims.find(claim => claim.claimId === "candidate")?.scope).toEqual({ kind: CANDIDATE_INTEGRITY_SCOPE_V1 });
    expect(contract.proofObligations.find(proof => proof.claimId === "candidate")).toMatchObject({
      acceptableEvidenceClasses: ["CANDIDATE_INTEGRITY"], completenessRequirement: { required: true, kind: CANDIDATE_INTEGRITY_SCOPE_V1 },
    });
    expect(contract.proofObligations.find(proof => proof.claimId === criterion.criterionId))
      .toEqual(oldContract.proofObligations.find(proof => proof.claimId === criterion.criterionId));
    expect(projectGoalV2ExecutableVerification(contract)).toEqual({
      proofObligationBindings: [{ obligationId: "candidate:proof", claimId: "candidate", semanticScope: CANDIDATE_INTEGRITY_SCOPE_V1 }],
      verificationCriteria: [{ criterionId: "candidate:proof", description: candidate.description, required: true, verification }],
    });
    expect(engineeringIntentDigest(parseEngineeringIntentByVersion(JSON.parse(JSON.stringify(ready))))).toBe(engineeringIntentDigest(ready));

    expect(() => parseEngineeringIntentV2({ ...legacy, candidateIntegrityCriterionId: "missing" })).toThrow("required acceptance criterion");
    expect(() => parseEngineeringIntentV2({ ...legacy, candidateIntegrityCriterionId: criterion.criterionId })).toThrow("CANDIDATE_INTEGRITY_SEMANTIC_SCOPE_REJECTED");
    expect(() => parseEngineeringIntentV2({
      ...legacy, candidateIntegrityCriterionId: "candidate",
      acceptance: [criterion, { ...candidate, verification: { ...verification, typedParameters: { timeoutMs: 60_000, command: "override" } } }],
    })).toThrow("CANDIDATE_INTEGRITY_SEMANTIC_SCOPE_REJECTED");
  });

  it("exposes one versioned responsibility contract with fail-closed routing", () => {
    expect(getPmOperatingContract()).toEqual(PM_OPERATING_CONTRACT);
    expect(parsePmOperatingContract(PM_OPERATING_CONTRACT)).toEqual(PM_OPERATING_CONTRACT);
    expect(PM_OPERATING_CONTRACT.routing).toEqual({
      materialProductAmbiguity: "NEEDS_HUMAN_DECISION",
      engineeringFactMissing: "NEEDS_ENGINEERING_READBACK",
      lowRiskReversibleAmbiguity: "BOUNDED_ASSUMPTION",
      executionEntry: "INTENT_READY",
    });
    expect(pmOperatingContractDigest()).toHaveLength(64);
    expect(() => parsePmOperatingContract({ ...PM_OPERATING_CONTRACT, version: 2 })).toThrow();
    expect(() => parsePmOperatingContract({
      ...PM_OPERATING_CONTRACT,
      responsibilities: { ...PM_OPERATING_CONTRACT.responsibilities, codex: ["PRODUCT_DECISIONS"] },
    })).toThrow();
  });

  it("keeps the original human reference separate and gates readiness", () => {
    const ready = intent();
    expect(isEngineeringIntentReady(ready)).toBe(true);
    const pmProjection = projectEngineeringIntentForPm(ready);
    const codexProjection = projectEngineeringIntentForCodex(ready);
    expect(pmProjection).toMatchObject({
      role: "WEB_GPT_PM",
      state: "INTENT_READY",
      nextAction: "ADMIT_GOAL",
      originalHumanIntentReference: "human-request-1",
    });
    expect(codexProjection).toMatchObject({
      role: "EXECUTION_PROVIDER",
      readonlyConsultRequired: false,
      goalAdmissionEligible: true,
      executionAuthority: "NOT_PROVEN",
      executionAuthorized: false,
      consultMode: "GOAL_ADMISSION",
    });
    expect(codexProjection).not.toHaveProperty("executionAllowed");
    expect(codexProjection).not.toHaveProperty("readonlyConsultOnly");
    expect(pmProjection.intentDigest).toBe(codexProjection.intentDigest);

    const needsEngineering = intent({
      state: "NEEDS_ENGINEERING_READBACK",
      engineeringQuestions: [{ questionId: "q-1", question: "Which existing boundary owns this state?" }],
      revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" },
    });
    expect(projectEngineeringIntentForPm(needsEngineering).nextAction).toBe("REQUEST_ENGINEERING_READBACK");
    expect(projectEngineeringIntentForCodex(needsEngineering)).toMatchObject({
      readonlyConsultRequired: true,
      goalAdmissionEligible: false,
      executionAuthority: "NOT_PROVEN",
      executionAuthorized: false,
      consultMode: "READ_ONLY",
    });
    expect(() => parseEngineeringIntent({ ...ready, state: "INTENT_READY", engineeringQuestions: [{ questionId: "q-1", question: "unresolved" }] })).toThrow();
    expect(() => parseEngineeringIntent({
      ...needsEngineering,
      unresolvedMaterialDecisions: [{ decisionId: "d-1", question: "Choose a product policy", impact: "Changes user-visible behavior." }],
    })).toThrow();
    expect(() => parseEngineeringIntent({ ...ready, acceptance: [criterion, criterion] })).toThrow();
    expect(() => parseEngineeringIntent({ ...ready, acceptance: [] })).toThrow();
    expect(() => parseEngineeringIntent({
      ...ready,
      acceptance: [{ ...criterion, required: false }],
    })).toThrow();
    expect(() => engineeringIntentToGoalContractPayload({ ...ready, acceptance: [] })).toThrow();
  });

  it("binds a bounded canonical requested path set to the immutable Engineering Intent revision", () => {
    const scoped = intent({ requestedPaths: ["tests/FeatureTests.swift", "Sources/Feature.swift"] });
    expect(scoped.requestedPaths).toEqual(["Sources/Feature.swift", "tests/FeatureTests.swift"]);
    expect(engineeringIntentDigest(scoped)).not.toBe(engineeringIntentDigest(intent()));
    expect(() => intent({ requestedPaths: [] })).toThrow(/requestedPaths/i);
    expect(() => intent({ requestedPaths: ["src/a.swift", "src/a.swift"] })).toThrow(/duplicate/i);
    expect(() => intent({ requestedPaths: ["../outside.swift"] })).toThrow(/canonical|invalid/i);
    expect(() => intent({ requestedPaths: ["src\\outside.swift"] })).toThrow(/invalid/i);
    expect(() => intent({ requestedPaths: Array.from({ length: 65 }, (_, index) => `src/${index}.swift`) })).toThrow(/bounded/i);
  });

  it("keeps V1 exact and parses V2 semantic requirements with stable identity", () => {
    const base = intent();
    const semanticRequirements = [
      { semanticId: "ui.primary-send", statement: "The primary action sends once.", semanticClass: "INVARIANT", closureBlocking: true },
      { semanticId: "ui.secondary-fill", statement: "The secondary action fills without sending.", semanticClass: "ACCEPTANCE_REQUIREMENT", closureBlocking: false },
    ];
    const parsed = parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements });
    expect(parsed.semanticRequirements.map(item => item.semanticId)).toEqual(["ui.primary-send", "ui.secondary-fill"]);
    expect(parseEngineeringIntentByVersion(parsed)).toEqual(parsed);
    expect(() => parseEngineeringIntent({ ...base, version: 2, semanticRequirements })).toThrow();
    expect(() => parseEngineeringIntentV2({ ...parsed, semanticRequirements: [...semanticRequirements, semanticRequirements[0]] })).toThrow(/duplicate/i);
    expect(() => parseEngineeringIntentV2({ ...parsed, unknown: true })).toThrow(/unknown field/i);
    expect(() => parseEngineeringIntentV2({ ...parsed, semanticRequirements: [{ ...semanticRequirements[0], semanticClass: "NEW_AUTHORITY" }] })).toThrow(/semanticClass/i);
    expect(() => parseEngineeringIntentV2({ ...parsed, semanticRequirements: [{ ...semanticRequirements[0], unexpected: true }] })).toThrow(/unknown field/i);
    const reversed = parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements: [...semanticRequirements].reverse() });
    expect(engineeringIntentDigest(parsed)).toBe(engineeringIntentDigest(reversed));
    expect(projectEngineeringIntentForPm(parsed).semanticRequirements).toEqual(parsed.semanticRequirements);
    expect(projectEngineeringIntentForCodex(parsed).semanticRequirements).toEqual(parsed.semanticRequirements);
    expect(projectEngineeringIntentForPm(base)).not.toHaveProperty("semanticRequirements");
  });

  it("parses UI semantic identities as references with deterministic identity and transition validation", () => {
    const base = intent();
    const semanticRequirements = [
      { semanticId: "action.send", statement: "The send action submits exactly once.", semanticClass: "INVARIANT", closureBlocking: true },
      { semanticId: "action.fill", statement: "The fill action only populates the composer.", semanticClass: "ACCEPTANCE_REQUIREMENT", closureBlocking: false },
    ];
    const uiSemanticIdentities = [
      { semanticId: "action.send", uiSurfaceId: "composer", transitionId: "submit", fromStateId: "ready", toStateId: "sent" },
      { semanticId: "action.fill", uiSurfaceId: "composer", stateId: "ready" },
      { semanticId: "action.send", uiSurfaceId: "composer", transitionId: "retry", fromStateId: "failed", toStateId: "sending" },
      { semanticId: "action.send", uiSurfaceId: "toolbar", stateId: "idle" },
    ];
    const parsed = parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements, uiSemanticIdentities });
    const reordered = parseEngineeringIntentV2({
      ...base,
      version: 2,
      semanticRequirements: [...semanticRequirements].reverse(),
      uiSemanticIdentities: [...uiSemanticIdentities].reverse(),
    });

    expect(parsed.uiSemanticIdentities).toEqual([
      { semanticId: "action.fill", uiSurfaceId: "composer", stateId: "ready" },
      { semanticId: "action.send", uiSurfaceId: "composer", transitionId: "retry", fromStateId: "failed", toStateId: "sending" },
      { semanticId: "action.send", uiSurfaceId: "composer", transitionId: "submit", fromStateId: "ready", toStateId: "sent" },
      { semanticId: "action.send", uiSurfaceId: "toolbar", stateId: "idle" },
    ]);
    expect(parsed.uiSemanticIdentities?.[0]).not.toHaveProperty("closureBlocking");
    expect(engineeringIntentDigest(parsed)).toBe(engineeringIntentDigest(reordered));
    expect(projectEngineeringIntentForPm(parsed).uiSemanticIdentities).toEqual(parsed.uiSemanticIdentities);
    expect(projectEngineeringIntentForCodex(parsed).uiSemanticIdentities).toEqual(parsed.uiSemanticIdentities);

    expect(() => parseEngineeringIntentV2({
      ...base,
      version: 2,
      semanticRequirements,
      uiSemanticIdentities: [{ semanticId: "action.missing", uiSurfaceId: "composer" }],
    })).toThrow(/unknown semanticId/i);
    expect(() => parseEngineeringIntentV2({
      ...base,
      version: 2,
      semanticRequirements,
      uiSemanticIdentities: [
        { semanticId: "action.send", uiSurfaceId: "composer", stateId: "ready" },
        { semanticId: "action.send", uiSurfaceId: "composer", stateId: "ready" },
      ],
    })).toThrow(/duplicate/i);
    expect(() => parseEngineeringIntentV2({
      ...base,
      version: 2,
      semanticRequirements,
      uiSemanticIdentities: [
        { semanticId: "action.send", uiSurfaceId: "composer", transitionId: "submit", fromStateId: "ready", toStateId: "sent" },
        { semanticId: "action.fill", uiSurfaceId: "composer", transitionId: "submit", fromStateId: "ready", toStateId: "filled" },
      ],
    })).toThrow(/duplicate.*transition/i);
    expect(() => parseEngineeringIntentV2({
      ...base,
      version: 2,
      semanticRequirements,
      uiSemanticIdentities: [{ semanticId: "action.send", uiSurfaceId: "composer", transitionId: "submit" }],
    })).toThrow(/provided together/i);
    expect(() => parseEngineeringIntentV2({
      ...base,
      version: 2,
      semanticRequirements,
      uiSemanticIdentities: [{ semanticId: "action.send", uiSurfaceId: "composer", fromStateId: "ready", toStateId: "sent" }],
    })).toThrow(/provided together/i);
    expect(() => parseEngineeringIntentV2({
      ...base,
      version: 2,
      semanticRequirements,
      uiSemanticIdentities: [{ semanticId: "action.send", surfaceId: "composer" }],
    })).toThrow(/unknown field/i);
    expect(() => parseEngineeringIntent({ ...base, uiSemanticIdentities: [] })).toThrow(/unknown field/i);
    const withoutUiIdentity = parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements });
    expect(withoutUiIdentity).not.toHaveProperty("uiSemanticIdentities");
  });

  it("converts only INTENT_READY into the existing Goal contract shape", () => {
    const payload = engineeringIntentToGoalContractPayload(intent());
    expect(payload.objective).toBe(intent().desiredOutcome);
    expect(payload.acceptanceCriteria).toEqual([criterion]);
    expect(payload.nonGoals).toEqual(["parallel planning", "new UI"]);
    expect(payload.verificationPolicy).toMatchObject({
      source: ENGINEERING_INTENT_KIND,
      intentId: "intent-1",
      intentRevisionId: "revision-1",
    });
    expect(() => engineeringIntentToGoalContractPayload(intent({
      state: "NEEDS_HUMAN_DECISION",
      unresolvedMaterialDecisions: [{ decisionId: "d-1", question: "Choose a product policy", impact: "Changes user-visible behavior." }],
      revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "HUMAN_REQUIREMENT_CHANGED" },
    }))).toThrow();
  });

  it("creates and parses an explicit readonly engineering consult boundary", () => {
    const consultIntent = intent({
      state: "NEEDS_ENGINEERING_READBACK",
      engineeringQuestions: [{ questionId: "q-1", question: "What is the current repository lifecycle boundary?" }],
      revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" },
    });
    const request = buildEngineeringReadonlyConsultRequest(consultIntent, { requestId: "consult-1", repositoryAlias: "planloop" });
    expect(parseEngineeringReadonlyConsultRequest(request)).toEqual(request);
    expect(request.authority).toBe("READ_ONLY");

    const unavailable = {
      kind: request.kind,
      version: request.version,
      requestId: request.requestId,
      intentId: request.intentId,
      intentRevisionId: request.intentRevisionId,
      state: "UNAVAILABLE" as const,
      source: "LOCAL_READONLY_MCP" as const,
      authority: "NOT_PROVEN" as const,
      observedAt: null,
      answers: [],
      limitations: ["Fresh repository observation was unavailable."],
    };
    expect(parseEngineeringReadonlyConsultReadback(unavailable)).toEqual(unavailable);
    expect(() => parseEngineeringReadonlyConsultReadback({ ...unavailable, limitations: [] })).toThrow();
    expect(() => parseEngineeringReadonlyConsultReadback({
      ...unavailable,
      state: "AVAILABLE",
      observedAt: "2026-09-07T00:00:00.000Z",
    })).toThrow();
    expect(() => parseEngineeringReadonlyConsultReadback({
      ...unavailable,
      answers: [{ questionId: "q-1", answer: "found", evidenceReference: "/Users/boss/private" }],
    })).toThrow();
    expect(() => buildEngineeringReadonlyConsultRequest(intent(), { requestId: "consult-2", repositoryAlias: "planloop" })).toThrow();
  });

  it("requires explicit revision continuity and reason semantics", () => {
    const previous = intent();
    const next = intent({ revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } });
    expect(() => validateEngineeringIntentRevision(previous, next)).not.toThrow();
    expect(() => validateEngineeringIntentRevision(previous, intent({ revisionIdentity: { revisionId: "revision-3", revisionNumber: 3, reason: "PM_INTENT_RESOLUTION_ERROR" } }))).toThrow();
    expect(() => validateEngineeringIntentRevision(previous, intent({ originalHumanIntentReference: "human-request-2", revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } }))).toThrow();
    expect(engineeringIntentDigest(previous)).toHaveLength(64);
  });

  it("allows additive V1-to-V2 revision upgrades and rejects a schema downgrade", () => {
    const previous = intent();
    const upgraded = parseEngineeringIntentV2({
      ...previous,
      version: 2,
      revisionIdentity: { revisionId: "revision-2-v2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" },
      semanticRequirements: [{ semanticId: "revision.upgrade", statement: "New semantics are now explicit.", semanticClass: "INVARIANT", closureBlocking: true }],
    });
    expect(() => validateEngineeringIntentRevision(previous, upgraded)).not.toThrow();
    const downgrade = intent({ revisionIdentity: { revisionId: "revision-3-v1", revisionNumber: 3, reason: "VERIFICATION_GAP" } });
    expect(() => validateEngineeringIntentRevision(upgraded, downgrade)).toThrow(/downgrade/i);
  });

  it("binds a V3 successor Intent to its Cloud lineage while preserving the exact root GoalVersion contract", () => {
    const rootV2 = parseEngineeringIntentV2({
      ...intent(),
      version: 2,
      semanticRequirements: [{ semanticId: "goal.invariant", statement: "The accepted Goal remains unchanged.", semanticClass: "INVARIANT", closureBlocking: true }],
    });
    expect(engineeringIntentToGoalContractPayloadV2(rootV2).verificationPolicy).not.toHaveProperty("successorExecutionV1");
    const successorExecutionV1 = {
      contractVersion: 1 as const,
      mode: "SAME_GOAL_BOUNDED" as const,
      expiresAt: "2026-12-01T00:00:00.000Z",
      maxSuccessorJobs: 8,
      allowedCapabilities: ["AUTO_REPAIR", "LOCAL_SOURCE_WRITE", "TEST_BUILD"],
    };
    const root = parseEngineeringIntentV3({ ...rootV2, version: ENGINEERING_INTENT_VERSION_V3, successorExecutionV1 });
    const lineage = createGoalContinuationSuccessorLineageV1({
      rootIntentId: root.intentId,
      rootIntentRevisionId: root.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(root),
      predecessorJobId: "job-predecessor",
      predecessorRunId: "run-predecessor",
      predecessorTerminalProofDigest: "b".repeat(64),
      goalId: "goal-1",
      goalVersionId: "goal-version-1",
      goalVersionDigest: "c".repeat(64),
      repositoryId: "repository-1",
      repositoryBindingId: "binding-1",
      authorityRevision: 7,
      executionScopeApprovalId: "scope-approval-1",
      scopeDigest: "d".repeat(64),
      authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(successorExecutionV1),
      sourceGraphDigest: "a".repeat(64),
      dispatchPlan: [{ laneId: "verify:goal", mode: "VERIFIER", strategyId: "strategy:verify", dependencies: [], scope: ["src"], requiredCapabilities: ["INDEPENDENT_VERIFIER", "LOCAL_REPO_READONLY"], materialGate: false }],
    });
    expect(engineeringIntentToGoalContractPayloadV2(root).verificationPolicy.successorExecutionV1).toEqual(successorExecutionV1);
    const successor = createGoalContinuationSuccessorIntentV3(root, lineage);

    expect(successor.successorV1).toEqual(lineage);
    expect(parseEngineeringIntentByVersion(JSON.parse(JSON.stringify(successor)))).toEqual(successor);
    expect(() => parseEngineeringIntentV2(successor)).toThrow();
    expect(engineeringIntentToGoalContractPayloadV2(successor)).toEqual(engineeringIntentToGoalContractPayloadV2(root));
    expect(() => parseEngineeringIntentV3({ ...successor, successorV1: { ...lineage, rootIntentId: "different-root" } })).toThrow();
    expect(successor.revisionIdentity.revisionId).toBe(`successor-revision-v1-${lineage.dispatchDigest}`);
  });

  it("does not let a V3 lineage activate a disabled GoalVersion grant", () => {
    const rootV2 = parseEngineeringIntentV2({
      ...intent(),
      version: 2,
      semanticRequirements: [{ semanticId: "goal.invariant", statement: "The root contract remains fixed.", semanticClass: "INVARIANT", closureBlocking: true }],
    });
    const disabled = disabledGoalContinuationSuccessorAuthorizationV1();
    const root = parseEngineeringIntentV3({ ...rootV2, version: ENGINEERING_INTENT_VERSION_V3, successorExecutionV1: disabled });
    const lineage = createGoalContinuationSuccessorLineageV1({
      rootIntentId: root.intentId,
      rootIntentRevisionId: root.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(root),
      predecessorJobId: "job-predecessor",
      predecessorRunId: "run-predecessor",
      predecessorTerminalProofDigest: "b".repeat(64),
      goalId: "goal-1",
      goalVersionId: "goal-version-1",
      goalVersionDigest: "c".repeat(64),
      repositoryId: "repository-1",
      repositoryBindingId: "binding-1",
      authorityRevision: 7,
      executionScopeApprovalId: "scope-approval-1",
      scopeDigest: "d".repeat(64),
      authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(disabled),
      sourceGraphDigest: "a".repeat(64),
      dispatchPlan: [{ laneId: "verify:goal", mode: "VERIFIER", strategyId: "strategy:verify", dependencies: [], scope: ["src"], requiredCapabilities: ["INDEPENDENT_VERIFIER", "LOCAL_REPO_READONLY"], materialGate: false }],
    });
    expect(() => parseEngineeringIntentV3({
      ...root,
      intentId: lineage.successorIntentId,
      revisionIdentity: { revisionId: "successor-revision-1", revisionNumber: 1, reason: "VERIFICATION_GAP" },
      successorV1: lineage,
    })).toThrow(/enabled GoalVersion authorization/);
  });

  it("carries orphan continuation in a separate V2 tag without reinterpreting V1 terminal lineage", () => {
    const rootV2 = parseEngineeringIntentV2({ ...intent(), version: 2,
      semanticRequirements: [{ semanticId: "goal.invariant", statement: "The root goal remains unchanged.", semanticClass: "INVARIANT", closureBlocking: true }] });
    const root = parseEngineeringIntentV3({ ...rootV2, version: ENGINEERING_INTENT_VERSION_V3,
      successorExecutionV1: disabledGoalContinuationSuccessorAuthorizationV1() });
    const lineage = createOrphanGoalContinuationLineageV2({
      rootIntentId: root.intentId, rootIntentRevisionId: root.revisionIdentity.revisionId, rootIntentPayloadDigest: engineeringIntentDigest(root),
      predecessorJobId: "job-old", predecessorRunId: "run-old", predecessorLeaseId: "lease-old", predecessorBindingId: "binding-old",
    sourceWriterEpoch: 4, sourceWriterFencingToken: 5, sourceCurrentEpoch: 5, sourceCurrentFencingToken: 6,
      dispositionId: "disposition-1", dispositionDigest: "a".repeat(64), fenceRecoveryId: "recovery-1", fenceEventDigest: "b".repeat(64),
      goalId: "goal-1", sourceGoalVersionId: "goal-version-1", sourceGoalVersion: 1, sourceContractSchemaVersion: 2, sourceGoalVersionDigest: "9".repeat(64),
      goalVersionId: "goal-version-2", goalVersion: 2, contractSchemaVersion: 2, goalVersionDigest: "c".repeat(64), repositoryId: "repo-1",
      successorBindingId: "binding-current", authorityRevision: 5, executionScopeApprovalId: "scope-1", scopeDigest: "d".repeat(64),
      authorizationDigest: "e".repeat(64), sourceGraphDigest: "f".repeat(64), dispatchPlan: [{ laneId: "writer:goal", mode: "WRITER", strategyId: "strategy:writer", dependencies: [],
        scope: ["src"], requiredCapabilities: ["LOCAL_SOURCE_WRITE", "TEST_BUILD"], materialGate: false }],
    });
    const child = createGoalContinuationOrphanSuccessorIntentV3(root, lineage);
    expect(child.orphanSuccessorV2).toEqual(lineage);
    expect(child.successorV1).toBeUndefined();
    expect(child.successorExecutionV1.mode).toBe("DISABLED");
    expect(parseEngineeringIntentByVersion(JSON.parse(JSON.stringify(child)))).toEqual(child);
    expect(() => parseEngineeringIntentV3({ ...child, successorV1: { ...lineage } })).toThrow(/both V1 and orphan V2/u);
    expect(engineeringIntentToGoalContractPayloadV2(child)).toEqual(engineeringIntentToGoalContractPayloadV2(root));
  });
});
