import { describe, expect, it } from "vitest";
import {
  ENGINEERING_INTENT_KIND,
  ENGINEERING_INTENT_VERSION,
  PM_OPERATING_CONTRACT,
  buildEngineeringReadonlyConsultRequest,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayload,
  engineeringIntentToGoalContractPayloadV2,
  getPmOperatingContract,
  isEngineeringIntentReady,
  parseEngineeringIntent,
  parseEngineeringIntentByVersion,
  parseEngineeringIntentV2,
  parseEngineeringReadonlyConsultReadback,
  parseEngineeringReadonlyConsultRequest,
  parsePmOperatingContract,
  pmOperatingContractDigest,
  projectEngineeringIntentForCodex,
  projectEngineeringIntentForPm,
  validateEngineeringIntentRevision,
  type EngineeringIntent,
} from "../src/engineeringIntent.js";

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

  it("binds explicit donor ACCEPT/REJECT decisions to the pinned profile without promoting donor evidence", () => {
    const base = intent();
    const profileDigest = "a".repeat(64);
    const accept = {
      candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_FOCUS_VISIBILITY",
      profileDigest,
      decision: "ACCEPT" as const,
      targetSemanticId: "target.hud.focus-visibility",
      finalStatement: "PlanLoop's PM explicitly accepted this target-side focus visibility rule.",
      semanticClass: "INVARIANT" as const,
      closureBlocking: true,
    };
    const reject = {
      candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_MENU_BAR_APP_OWNERSHIP",
      profileDigest,
      decision: "REJECT" as const,
    };
    const semanticRequirements = [
      { semanticId: accept.targetSemanticId, statement: accept.finalStatement, semanticClass: accept.semanticClass, closureBlocking: accept.closureBlocking },
      { semanticId: "intent.existing-note", statement: "An unrelated target note remains independent.", semanticClass: "ASSUMPTION" as const, closureBlocking: false },
    ];
    const parsed = parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements, provenDonorAdmissions: [accept, reject] });
    const reordered = parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements: [...semanticRequirements].reverse(), provenDonorAdmissions: [reject, accept] });

    expect(engineeringIntentDigest(parsed)).toBe(engineeringIntentDigest(reordered));
    expect(parsed.provenDonorAdmissions).toEqual([accept, reject]);
    expect(projectEngineeringIntentForPm(parsed).provenDonorAdmissions).toEqual(parsed.provenDonorAdmissions);
    expect(projectEngineeringIntentForCodex(parsed).provenDonorAdmissions).toEqual(parsed.provenDonorAdmissions);
    expect(() => parseEngineeringIntent({ ...base, provenDonorAdmissions: [reject] })).toThrow(/unknown field/i);
    expect(() => parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements, provenDonorAdmissions: [{ ...reject, donorEvidence: [{ path: "private" }] }] })).toThrow(/unknown field/i);
    expect(() => parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements, provenDonorAdmissions: [accept, accept] })).toThrow(/duplicate/i);
    expect(() => parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements, provenDonorAdmissions: [{ ...accept, closureBlocking: false }] })).toThrow(/inconsistent/i);
    expect(() => parseEngineeringIntentV2({ ...base, version: 2, semanticRequirements, provenDonorAdmissions: [{ ...reject, decision: "ACCEPT" }] })).toThrow();

    const contract = engineeringIntentToGoalContractPayloadV2(parsed);
    expect(contract.acceptanceClaims).toContainEqual(expect.objectContaining({
      claimId: `semantic:${accept.targetSemanticId}`,
      proposition: accept.finalStatement,
      required: true,
    }));
    expect(contract.acceptanceClaims.some((claim) => claim.proposition.includes("DONOR_MENU_BAR_APP_OWNERSHIP"))).toBe(false);
    expect(JSON.stringify(contract)).not.toContain("provenDonorAdmissions");
    expect(JSON.stringify(contract)).not.toContain(profileDigest);
  });

  it("preserves accepted and rejected donor decisions across later EngineeringIntent revisions", () => {
    const profileDigest = "b".repeat(64);
    const accept = {
      candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_GEOMETRY_RETENTION",
      profileDigest,
      decision: "ACCEPT" as const,
      targetSemanticId: "target.hud.geometry",
      finalStatement: "Target geometry retains its own accepted invariant.",
      semanticClass: "INVARIANT" as const,
      closureBlocking: true,
    };
    const reject = {
      candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_NOTE",
      profileDigest,
      decision: "REJECT" as const,
    };
    const previous = parseEngineeringIntentV2({ ...intent(), version: 2, semanticRequirements: [{ semanticId: accept.targetSemanticId, statement: accept.finalStatement, semanticClass: accept.semanticClass, closureBlocking: accept.closureBlocking }], provenDonorAdmissions: [accept, reject] });
    const next = parseEngineeringIntentV2({ ...previous, revisionIdentity: { revisionId: "revision-2-donor-preserved", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } });
    expect(() => validateEngineeringIntentRevision(previous, next)).not.toThrow();
    expect(() => validateEngineeringIntentRevision(previous, parseEngineeringIntentV2({ ...next, provenDonorAdmissions: [accept] }))).toThrow(/retain prior proven-donor admission/i);
    expect(() => validateEngineeringIntentRevision(previous, parseEngineeringIntentV2({ ...next, provenDonorAdmissions: [{ ...reject, profileDigest: "c".repeat(64) }, accept] }))).toThrow(/retain prior proven-donor admission/i);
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
});
