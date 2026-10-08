import { describe, expect, it } from "vitest";
import {
  CLAIM_EPISTEMIC_STATES,
  deriveGoalOperability,
  evaluateCanonicalAdmission,
  evaluateGoalClosureAdmission,
  evaluateGoalClosure,
  projectGoalClaimCoverage,
  parseGoalContractPayload,
  parseGoalContractPayloadByVersion,
  parseGoalContractV2Payload,
  parseSemanticEventEnvelope,
  parseResourceLedgerEntry,
  projectHistoricalCriterionState,
  projectResourceLedger,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  parseEngineeringIntentV2,
  type Claim,
  type EvidenceItem,
  type Verification,
} from "../src/index.js";

const v1 = {
  objective: "ship",
  acceptanceCriteria: [{ criterionId: "c1", description: "works", required: true, verification: { verifierId: "tests", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { passed: true }, freeFormCommand: false } }],
  constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
};

const v2 = {
  objective: "ship",
  acceptanceClaims: [{ claimId: "c1", proposition: "the change works", scope: ["repo"], required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
  proofObligations: [{ obligationId: "p1", claimId: "c1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: false }, completenessRequirement: { required: true } }],
  constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
};

const claim = (overrides: Partial<Claim> = {}): Claim => ({ id: "c1", goalId: "g1", claimKey: "c1", proposition: "works", scope: ["repo"], required: true, criticality: "CRITICAL", applicability: "APPLICABLE", epistemicState: "SUPPORTED", sourceV1State: null, classificationReason: "NONE", ...overrides });
const evidence = (overrides: Partial<EvidenceItem> = {}): EvidenceItem => ({ id: "e1", goalId: "g1", evidenceClass: "TEST", payloadDigest: "a".repeat(64), observedAt: "2026-09-25T00:00:00.000Z", freshnessExpiresAt: "2099-01-01T00:00:00.000Z", provenance: { source: "test" }, scope: ["repo"], sourceRef: null, artifactRefs: [], ...overrides });
const verification = (overrides: Partial<Verification> = {}): Verification => ({ id: "v1", goalId: "g1", claimId: "c1", epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds: ["e1"], evaluatedAt: "2026-09-25T00:00:00.000Z", verifierId: null, verifierVersion: null, independent: true, complete: true, fresh: true, obligationIds: ["p1"], ...overrides });

describe("semantic runtime convergence", () => {
  it("keeps the V1 parser exact while dispatching V2 explicitly", () => {
    expect(parseGoalContractPayload(v1).objective).toBe("ship");
    expect(() => parseGoalContractPayload({ ...v1, acceptanceClaims: [] })).toThrow();
    expect(parseGoalContractPayloadByVersion(v2, 2)).toMatchObject({ objective: "ship", acceptanceClaims: [{ claimId: "c1" }] });
    expect(() => parseGoalContractPayloadByVersion(v1, 2)).toThrow();
  });

  it("does not require a verifier identity in a Claim", () => {
    const parsed = parseGoalContractPayloadByVersion(v2, 2) as any;
    expect(parsed.acceptanceClaims[0]).not.toHaveProperty("verifierId");
    expect(CLAIM_EPISTEMIC_STATES).toEqual(["UNVERIFIED", "SUPPORTED", "CONTRADICTED"]);
  });

  it("compiles a ready Engineering Intent incrementally into V2 claims and obligations", () => {
    const intent = {
      kind: "planloop.engineering-intent" as const,
      version: 1 as const,
      intentId: "intent-v2",
      state: "INTENT_READY" as const,
      originalHumanIntentReference: "human-request",
      problem: "semantic drift",
      desiredOutcome: "one converged Goal",
      currentReality: "legacy V1 path",
      targetCapability: "claim graph",
      engineeringDelta: "add V2 semantics",
      nonGoals: [],
      acceptance: [{ ...v1.acceptanceCriteria[0], verification: { ...v1.acceptanceCriteria[0].verification, freeFormCommand: false as const } }],
      assumptions: ["the repository is fresh"],
      unresolvedMaterialDecisions: [],
      engineeringQuestions: [],
      revisionIdentity: { revisionId: "revision-v2", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" as const },
    };
    const compiled = engineeringIntentToGoalContractPayloadV2(intent);
    expect(compiled.acceptanceClaims[0]).toMatchObject({ claimId: "c1", criticality: "REQUIRED" });
    expect(compiled.proofObligations[0].claimId).toBe("c1");
    expect(compiled.assumptions).toContain("the repository is fresh");
    expect(compiled.invariants).toEqual([]);
    expect(compiled.forbiddenEffects).toEqual([]);
    expect(compiled).not.toHaveProperty("semanticDeclarations");
  });

  it("materializes V2 semantic identity deterministically and requires proof only for closure blockers", () => {
    const base = {
      kind: "planloop.engineering-intent" as const,
      version: 2 as const,
      intentId: "intent-v2-semantics",
      state: "INTENT_READY" as const,
      originalHumanIntentReference: "human-request-semantics",
      problem: "resolved product semantics must survive compilation",
      desiredOutcome: "Goal contract preserves stable semantics",
      currentReality: "the V1 compiler drops semantic identity",
      targetCapability: "deterministic semantic materialization",
      engineeringDelta: "add EngineeringIntent V2",
      nonGoals: [],
      acceptance: [{ ...v1.acceptanceCriteria[0], verification: { ...v1.acceptanceCriteria[0].verification, freeFormCommand: false as const } }],
      assumptions: [],
      unresolvedMaterialDecisions: [],
      engineeringQuestions: [],
      revisionIdentity: { revisionId: "revision-v2-semantics", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" as const },
      semanticRequirements: [
        { semanticId: "sem.fill", statement: "The secondary action fills only.", semanticClass: "ACCEPTANCE_REQUIREMENT", closureBlocking: false },
        { semanticId: "sem.send-once", statement: "Sending occurs exactly once after content is ready.", semanticClass: "INVARIANT", closureBlocking: true },
        { semanticId: "sem.documented-invariant", statement: "The semantic declaration remains canonical without blocking closure.", semanticClass: "INVARIANT", closureBlocking: false },
        { semanticId: "sem.no-duplicate-effects", statement: "No duplicate send effect is permitted.", semanticClass: "FORBIDDEN_EFFECT", closureBlocking: true },
        { semanticId: "sem.note", statement: "This is an informative assumption only.", semanticClass: "ASSUMPTION", closureBlocking: false },
      ],
    };
    const intent = parseEngineeringIntentV2(base);
    const compiled = engineeringIntentToGoalContractPayloadV2(intent);
    const reversed = engineeringIntentToGoalContractPayloadV2(parseEngineeringIntentV2({ ...base, semanticRequirements: [...base.semanticRequirements].reverse() }));
    expect(compiled).toEqual(reversed);
    expect(compiled.semanticDeclarations?.map(item => item.semanticId)).toEqual(["sem.documented-invariant", "sem.fill", "sem.no-duplicate-effects", "sem.note", "sem.send-once"]);
    expect(compiled.invariants).toEqual([
      "The semantic declaration remains canonical without blocking closure.",
      "Sending occurs exactly once after content is ready.",
    ]);
    expect(compiled.forbiddenEffects).toEqual(["No duplicate send effect is permitted."]);
    expect(compiled.assumptions).toContain("This is an informative assumption only.");
    expect(compiled.acceptanceClaims.filter(item => item.claimId.startsWith("semantic:"))).toEqual([
      expect.objectContaining({ claimId: "semantic:sem.no-duplicate-effects", proposition: "No duplicate send effect is permitted.", required: true }),
      expect.objectContaining({ claimId: "semantic:sem.send-once", proposition: "Sending occurs exactly once after content is ready.", required: true }),
    ]);
    expect(compiled.proofObligations.filter(item => item.obligationId.startsWith("semantic:"))).toEqual([
      expect.objectContaining({ obligationId: "semantic:sem.no-duplicate-effects:proof", claimId: "semantic:sem.no-duplicate-effects" }),
      expect.objectContaining({ obligationId: "semantic:sem.send-once:proof", claimId: "semantic:sem.send-once" }),
    ]);
    expect(compiled.acceptanceClaims.some(item => item.claimId === "semantic:sem.fill")).toBe(false);
    expect(compiled.acceptanceClaims.some(item => item.claimId === "semantic:sem.documented-invariant")).toBe(false);
    expect(compiled.proofObligations.some(item => item.obligationId === "semantic:sem.documented-invariant:proof")).toBe(false);
    expect(compiled.verificationPolicy).toMatchObject({ engineeringIntentVersion: 2 });

    const missingClaim = {
      ...compiled,
      acceptanceClaims: compiled.acceptanceClaims.filter(item => item.claimId !== "semantic:sem.send-once"),
    };
    expect(() => parseGoalContractV2Payload(missingClaim)).toThrow();
    const missingObligation = {
      ...compiled,
      proofObligations: compiled.proofObligations.filter(item => item.obligationId !== "semantic:sem.send-once:proof"),
    };
    expect(() => parseGoalContractPayloadByVersion(missingObligation, 2)).toThrow(/closure-blocking.*proof obligation/i);
    const optionalBlockingClaim = {
      ...compiled,
      acceptanceClaims: compiled.acceptanceClaims.map(item => item.claimId === "semantic:sem.send-once" ? { ...item, required: false } : item),
    };
    expect(() => parseGoalContractV2Payload(optionalBlockingClaim)).toThrow(/closure-blocking.*acceptance claim/i);
    const mismatchedClaim = {
      ...compiled,
      acceptanceClaims: compiled.acceptanceClaims.map(item => item.claimId === "semantic:sem.send-once"
        ? { ...item, scope: { semanticId: "sem.other", semanticClass: "INVARIANT" } }
        : item),
    };
    expect(() => parseGoalContractV2Payload(mismatchedClaim)).toThrow(/closure-blocking.*acceptance claim/i);
    const misboundObligation = {
      ...compiled,
      proofObligations: compiled.proofObligations.map(item => item.obligationId === "semantic:sem.send-once:proof"
        ? { ...item, claimId: "c1" }
        : item),
    };
    expect(() => parseGoalContractV2Payload(misboundObligation)).toThrow(/closure-blocking.*proof obligation/i);
  });

  it("projects UI identity references into GoalContractV2 without duplicating semantics", () => {
    const base = {
      kind: "planloop.engineering-intent" as const,
      version: 2 as const,
      intentId: "intent-v2-ui-identity",
      state: "INTENT_READY" as const,
      originalHumanIntentReference: "human-request-ui-identity",
      problem: "UI semantic identity is not represented in the Goal contract.",
      desiredOutcome: "The existing semantic model has stable UI identity references.",
      currentReality: "EngineeringIntent V2 contains semantic requirements only.",
      targetCapability: "typed UI semantic identity",
      engineeringDelta: "add UI identities as references to semantic requirements",
      nonGoals: [],
      acceptance: [{ ...v1.acceptanceCriteria[0], verification: { ...v1.acceptanceCriteria[0].verification, freeFormCommand: false as const } }],
      assumptions: [],
      unresolvedMaterialDecisions: [],
      engineeringQuestions: [],
      revisionIdentity: { revisionId: "revision-ui-identity", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" as const },
      semanticRequirements: [
        { semanticId: "ui.compose", statement: "The composer is available.", semanticClass: "ACCEPTANCE_REQUIREMENT", closureBlocking: false },
        { semanticId: "ui.send", statement: "Sending transitions from ready to sent.", semanticClass: "INVARIANT", closureBlocking: true },
      ],
      uiSemanticIdentities: [
        { semanticId: "ui.send", uiSurfaceId: "composer", transitionId: "send", fromStateId: "ready", toStateId: "sent" },
        { semanticId: "ui.compose", uiSurfaceId: "composer", stateId: "ready" },
      ],
    };
    const intent = parseEngineeringIntentV2(base);
    const reorderedIntent = parseEngineeringIntentV2({
      ...base,
      semanticRequirements: [...base.semanticRequirements].reverse(),
      uiSemanticIdentities: [...base.uiSemanticIdentities].reverse(),
    });
    const compiled = engineeringIntentToGoalContractPayloadV2(intent);

    expect(compiled.uiSemanticIdentities).toEqual([
      { semanticId: "ui.compose", uiSurfaceId: "composer", stateId: "ready" },
      { semanticId: "ui.send", uiSurfaceId: "composer", transitionId: "send", fromStateId: "ready", toStateId: "sent" },
    ]);
    expect(compiled.semanticDeclarations).toEqual(intent.semanticRequirements);
    expect(compiled.uiSemanticIdentities?.[0]).not.toHaveProperty("closureBlocking");
    expect(engineeringIntentDigest(intent)).toBe(engineeringIntentDigest(reorderedIntent));
    expect(engineeringIntentToGoalContractPayloadV2(intent)).toEqual(engineeringIntentToGoalContractPayloadV2(reorderedIntent));

    expect(() => parseGoalContractV2Payload({
      ...compiled,
      uiSemanticIdentities: [{ semanticId: "ui.missing", uiSurfaceId: "composer" }],
    })).toThrow(/unknown semanticId/i);
    expect(() => parseGoalContractV2Payload({
      ...compiled,
      semanticDeclarations: [],
    })).toThrow(/require semanticDeclarations/i);
  });

  it("keeps historical BLOCKED projection separate from provider operability", () => {
    expect(projectHistoricalCriterionState("BLOCKED")).toEqual({ epistemicState: "UNVERIFIED", applicability: "APPLICABLE", sourceV1State: "BLOCKED", classificationReason: "HISTORICAL_BLOCKED_NOT_MAPPED" });
    expect(deriveGoalOperability({ goalState: "ACTIVE", providerState: "BLOCKED" })).toMatchObject({ operability: "AUTO_WAIT", reasonCode: "DISCOVERY_REQUIRED" });
    expect(deriveGoalOperability({ goalState: "ACTIVE", providerState: "BLOCKED", providerBlockClassification: "CI_PENDING" })).toMatchObject({ operability: "AUTO_WAIT", reasonCode: "CI_PENDING" });
    expect(deriveGoalOperability({ goalState: "ACTIVE", providerState: "BLOCKED", providerBlockClassification: "OAUTH_CONSENT_REQUIRED" })).toMatchObject({ operability: "HUMAN_REQUIRED", humanGateReason: "AUTHORITY_REQUIRED" });
    expect(deriveGoalOperability({ goalState: "ACTIVE", providerState: "BLOCKED", providerBlockClassification: "EXTERNAL_OWNER_REQUIRED" })).toMatchObject({ operability: "HUMAN_REQUIRED", humanGateReason: "EXTERNAL_OWNERSHIP_REQUIRED" });
    expect(deriveGoalOperability({ goalState: "ACTIVE", providerState: "BLOCKED", providerTerminationConfirmed: true, providerSuccessorAvailable: false })).toMatchObject({ operability: "TERMINAL", reasonCode: "PROVIDER_TERMINATED_NO_SUCCESSOR" });
  });

  it("maps recoverable conditions to AUTO_WAIT and only genuine gates to HUMAN_REQUIRED", () => {
    expect(deriveGoalOperability({ pendingKind: "CI_PENDING" }).operability).toBe("AUTO_WAIT");
    expect(deriveGoalOperability({ discoveryRequired: true }).reasonCode).toBe("DISCOVERY_REQUIRED");
    expect(deriveGoalOperability({ pendingKind: "MISSING_PUBLIC_ARTIFACT" }).reasonCode).toBe("DISCOVERY_REQUIRED");
    expect(deriveGoalOperability({ missingCredentialMaterial: true }).humanGateReason).toBe("CUSTODY_MATERIAL_REQUIRED");
    expect(deriveGoalOperability({ authorityUnknown: true }).humanGateReason).toBe("AUTHORITY_REQUIRED");
  });

  it("denies mutation when authority is unknown even if capability is present", () => {
    expect(evaluateCanonicalAdmission({ capabilityAvailable: true, providerCapabilityAvailable: true, authorityValid: "UNKNOWN", policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true })).toEqual({ decision: "DENIED", executionAuthorized: false, reasonCodes: ["AUTHORITY_UNVERIFIED"] });
  });

  it.each(["CLOSED_PASS", "CLOSED_PASS_WITH_DECLARED_LIMITS", "CLOSED_NOT_ACHIEVED", "CANCELLED"])("fences mutation after Goal status %s", goalState => {
    expect(evaluateCanonicalAdmission({ goalState, capabilityAvailable: true, authorityValid: true, policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true })).toEqual({ decision: "DENIED", executionAuthorized: false, reasonCodes: ["GOAL_TERMINAL"] });
  });

  it("keeps closure admission action-specific", () => {
    expect(evaluateGoalClosureAdmission({ goalState: "ACTIVE", closureAuthorityValid: true }, true)).toEqual({ decision: "EXECUTABLE", executionAuthorized: true, reasonCodes: [] });
    expect(evaluateGoalClosureAdmission({ goalState: "ACTIVE", closureAuthorityValid: false }, true).reasonCodes).toEqual(["CLOSURE_AUTHORITY_INVALID"]);
    expect(evaluateGoalClosureAdmission({ goalState: "ACTIVE", closureAuthorityValid: true }, false).reasonCodes).toEqual(["CLOSURE_EVIDENCE_INCOMPLETE"]);
  });

  it("requires an explicit reconciliation classification for an unknown outcome", () => {
    const unclassified = evaluateCanonicalAdmission({ capabilityAvailable: true, authorityValid: true, policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true, executionOutcome: "UNKNOWN" });
    expect(unclassified).toEqual({ decision: "DENIED", executionAuthorized: false, reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", "RECONCILIATION_CLASSIFICATION_REQUIRED"] });
    const reobserve = evaluateCanonicalAdmission({ capabilityAvailable: true, authorityValid: true, policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true, executionOutcome: "UNKNOWN", unknownOutcomeReconciliation: "SAFE" });
    expect(reobserve).toEqual({ decision: "AUTO_WAIT", executionAuthorized: false, reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", "REOBSERVE_REQUIRED"] });
    const irreversible = evaluateCanonicalAdmission({ capabilityAvailable: true, authorityValid: true, policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true, executionOutcome: "UNKNOWN", unknownOutcomeReconciliation: "UNAVAILABLE", unknownOutcomeIrreversibleEffect: true });
    expect(irreversible).toEqual({ decision: "HUMAN_REQUIRED", executionAuthorized: false, reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", "IRREVERSIBLE_AMBIGUITY"] });
  });

  it("requires fresh evidence for SUPPORTED closure", () => {
    const result = evaluateGoalClosure({ claims: [claim()], evidenceItems: [evidence({ freshnessExpiresAt: "2026-09-24T00:00:00.000Z" })], verifications: [verification()], proofObligations: [], now: "2026-09-25T00:00:00.000Z", authoritySensitiveState: "RECONCILED", freshRealityJoin: "MATCH" });
    expect(result.disposition).toBe("CLOSED_NOT_ACHIEVED");
    expect(result.reasonCodes).toContain("STALE_EVIDENCE");
  });

  it("projects Goal claim coverage separately from proof-obligation coverage", () => {
    const input = {
      claims: [claim()],
      proofObligations: [{ obligationId: "p1", claimId: "c1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: "REQUIRED" as const, independenceRequirement: "OPTIONAL" as const, completenessRequirement: "REQUIRED" as const }],
      verifications: [verification()],
      evidenceItems: [evidence()],
      authoritySensitiveState: "RECONCILED" as const,
      freshRealityJoin: "MATCH" as const,
      now: "2026-09-25T12:00:00.000Z",
    };
    expect(projectGoalClaimCoverage(input)).toMatchObject({
      coverageNumerator: 1,
      coverageDenominator: 1,
      coverageRatio: 1,
      coverageState: "COMPLETE",
      requiredObligationCount: 1,
      satisfiedObligationCount: 1,
      obligationCoverageRatio: 1,
      unresolvedObligationIds: [],
      closureCoverageState: "COMPLETE",
    });

    const wrongObligationBinding = { ...input, verifications: [verification({ obligationIds: [] })] };
    expect(evaluateGoalClosure(wrongObligationBinding).unresolvedObligations).toEqual(["p1"]);
    expect(projectGoalClaimCoverage(wrongObligationBinding)).toMatchObject({
      coverageNumerator: 1,
      coverageDenominator: 1,
      coverageState: "COMPLETE",
      requiredObligationCount: 1,
      satisfiedObligationCount: 0,
      obligationCoverageRatio: 0,
      unresolvedObligationIds: ["p1"],
      closureCoverageState: "PARTIAL",
    });
  });

  it("does not report complete coverage for an unsupported required claim without obligations", () => {
    expect(projectGoalClaimCoverage({ claims: [claim()], proofObligations: [], verifications: [], evidenceItems: [] })).toMatchObject({
      coverageNumerator: 0,
      coverageDenominator: 1,
      coverageRatio: 0,
      coverageState: "PARTIAL",
      requiredObligationCount: 0,
      satisfiedObligationCount: 0,
      obligationCoverageRatio: null,
      closureCoverageState: "PARTIAL",
    });
  });

  it("marks contradicted required claims as conflicted rather than covered", () => {
    const projected = projectGoalClaimCoverage({
      claims: [claim()],
      proofObligations: [],
      verifications: [verification()],
      evidenceItems: [evidence()],
      claimEvidenceEdges: [{ id: "edge-contradiction", goalId: "g1", claimId: "c1", evidenceItemId: "e1", relation: "CONTRADICTS" }],
    });
    expect(projected).toMatchObject({
      coverageNumerator: 0,
      coverageDenominator: 1,
      coverageRatio: 0,
      coverageState: "CONFLICTED",
      conflictedRequiredClaimIds: ["c1"],
      closureCoverageState: "CONFLICTED",
    });
  });

  it("separates requiredness from criticality", () => {
    const optionalCritical = claim({ required: false, criticality: "OPTIONAL" });
    const requiredQuality = claim({ required: true, criticality: "OPTIONAL" });
    expect(evaluateGoalClosure({ claims: [optionalCritical], evidenceItems: [], verifications: [], proofObligations: [], authoritySensitiveState: "RECONCILED", freshRealityJoin: "MATCH" }).disposition).toBe("CLOSED_PASS");
    expect(evaluateGoalClosure({ claims: [requiredQuality], evidenceItems: [], verifications: [], proofObligations: [], authoritySensitiveState: "RECONCILED", freshRealityJoin: "MATCH" }).reasonCodes).toContain("REQUIRED_CLAIM_UNSUPPORTED");
  });

  it("keeps open resource reservations out of closure", () => {
    const result = evaluateGoalClosure({ claims: [], evidenceItems: [], verifications: [], proofObligations: [], resourceBalances: [{ goalId: "g1", resourceType: "TOKEN", reserved: 1, consumed: 0, adjusted: 2, available: 1 }], authoritySensitiveState: "RECONCILED", freshRealityJoin: "MATCH" });
    expect(result.disposition).toBe("CLOSED_NOT_ACHIEVED");
    expect(result.reasonCodes).toContain("OPEN_RESOURCE_RESERVATION");
  });

  it("treats a durable CONTRADICTS edge as a closure contradiction", () => {
    const result = evaluateGoalClosure({ claims: [claim()], evidenceItems: [evidence()], verifications: [verification()], claimEvidenceEdges: [{ id: "edge-1", goalId: "g1", claimId: "c1", evidenceItemId: "e1", relation: "CONTRADICTS" }], authoritySensitiveState: "RECONCILED", freshRealityJoin: "MATCH" });
    expect(result.disposition).toBe("CLOSED_NOT_ACHIEVED");
    expect(result.reasonCodes).toContain("CRITICAL_CONTRADICTION");
  });

  it("does not require universal PM approval for an objective graph", () => {
    const result = evaluateGoalClosure({ claims: [claim()], evidenceItems: [evidence()], verifications: [verification()], proofObligations: [], authoritySensitiveState: "RECONCILED", freshRealityJoin: "MATCH" });
    expect(result.disposition).toBe("CLOSED_PASS");
  });

  it("isolates resource balances by Goal", () => {
    const base = { organizationId: "o", workspaceId: "w", operation: "ADJUST" as const, resourceType: "TOKEN" as const, quantity: 10, unit: "token", attributionRef: "a", occurredAt: "2026-09-25T00:00:00.000Z" };
    const balances = projectResourceLedger([
      parseResourceLedgerEntry({ ...base, id: "1", goalId: "g1", idempotencyKey: "g1-1" }),
      parseResourceLedgerEntry({ ...base, id: "2", goalId: "g2", idempotencyKey: "g1-1" }),
    ]);
    expect(balances).toHaveLength(2);
    expect(new Set(balances.map((item) => item.goalId))).toEqual(new Set(["g1", "g2"]));
  });

  it("permits signed non-zero ADJUST entries while keeping reservations positive", () => {
    const base = { organizationId: "o", workspaceId: "w", operation: "ADJUST" as const, resourceType: "TOKEN" as const, unit: "token", attributionRef: "a", occurredAt: "2026-09-25T00:00:00.000Z" };
    const entries = [
      parseResourceLedgerEntry({ ...base, id: "adjust-up", goalId: "g", quantity: 10, idempotencyKey: "adjust-up" }),
      parseResourceLedgerEntry({ ...base, id: "adjust-down", goalId: "g", quantity: -3, idempotencyKey: "adjust-down" }),
    ];
    expect(projectResourceLedger(entries)).toEqual([{ goalId: "g", resourceType: "TOKEN", reserved: 0, consumed: 0, adjusted: 7, available: 7 }]);
    expect(() => parseResourceLedgerEntry({ ...base, id: "adjust-zero", goalId: "g", quantity: 0, idempotencyKey: "adjust-zero" })).toThrow(/non-zero/);
    expect(() => projectResourceLedger([
      parseResourceLedgerEntry({ ...base, id: "reserve-envelope", goalId: "g", quantity: 2, idempotencyKey: "reserve-envelope" }),
      parseResourceLedgerEntry({ ...base, id: "reserve", goalId: "g", operation: "RESERVE", quantity: 2, idempotencyKey: "reserve" }),
      parseResourceLedgerEntry({ ...base, id: "consume", goalId: "g", operation: "CONSUME", quantity: 3, idempotencyKey: "consume" }),
    ])).toThrow(/exceeds reserved/);
    expect(() => projectResourceLedger([parseResourceLedgerEntry({ ...base, id: "reserve-without-envelope", goalId: "g", operation: "RESERVE", quantity: 1, idempotencyKey: "reserve-without-envelope" })])).toThrow(/available envelope/);
    expect(() => projectResourceLedger([
      parseResourceLedgerEntry({ ...base, id: "adjust-up-2", goalId: "g2", quantity: 2, idempotencyKey: "adjust-up-2" }),
      parseResourceLedgerEntry({ ...base, id: "adjust-down-3", goalId: "g2", quantity: -3, idempotencyKey: "adjust-down-3" }),
    ])).toThrow(/available envelope/);
  });

  it("uses one semantic event envelope and rejects duplicated payload forms", () => {
    const event = parseSemanticEventEnvelope({ envelopeVersion: 1, eventId: "e1", objectReference: { objectType: "GOAL", objectId: "g1" }, eventType: "CLAIM_VERIFIED", actorReference: { actorType: "SYSTEM", actorId: "system" }, causedByReference: null, occurredAt: "2026-09-25T00:00:00.000Z", provenance: { source: "test" }, payload: { claimId: "c1" } });
    expect(event.payload?.claimId).toBe("c1");
    expect(() => parseSemanticEventEnvelope({ envelopeVersion: 1, eventId: "e1", objectReference: { objectType: "GOAL", objectId: "g1" }, eventType: "CLAIM_VERIFIED", actorReference: { actorType: "SYSTEM", actorId: "system" }, causedByReference: null, occurredAt: "2026-09-25T00:00:00.000Z", provenance: { source: "test" }, payload: {}, payloadReference: "ref" })).toThrow();
  });
});
