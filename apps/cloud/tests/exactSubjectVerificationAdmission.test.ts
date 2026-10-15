import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes } from "@planloop/shared-contracts";
import { evaluateAndPersistGoalClosure, readGoalClaimGraph, recordGoalEvidence, recordGoalVerification } from "../src/claimEvidenceService.js";
import { makeEvidenceAttestationPrisma, evidenceIds, evidenceTestTime } from "./helpers/evidenceDependencyAttestationFixture.js";

const ids = evidenceIds;

function replaceContract(fixture: ReturnType<typeof makeEvidenceAttestationPrisma>, update: (contract: any) => void): void {
  const contract = structuredClone(fixture.state.version.contractPayload);
  update(contract);
  fixture.state.version.contractPayload = contract;
  fixture.state.version.contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex");
}

async function addEvidence(
  fixture: ReturnType<typeof makeEvidenceAttestationPrisma>,
  scope: Record<string, unknown>,
  freshnessExpiresAt: string | null = null,
) {
  return recordGoalEvidence(fixture, {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    goalId: ids.goalId,
    evidenceClass: "TEST",
    payloadDigest: "a".repeat(64),
    observedAt: evidenceTestTime,
    freshnessExpiresAt,
    provenance: { source: "exact-subject-admission-test" },
    scope,
    sourceRef: null,
    artifactRefs: [],
  } as any);
}

function makeCloseableFixture() {
  const fixture = makeEvidenceAttestationPrisma();
  replaceContract(fixture, contract => {
    contract.proofObligations = contract.proofObligations.map(({ requiredContradictionSearches: _searches, ...obligation }: any) => obligation);
  });
  fixture.membership.findFirst = async () => fixture.state.membership;
  const transaction = fixture.$transaction;
  fixture.$transaction = (callback: (tx: any) => unknown, options?: unknown) => transaction((tx: any) => {
    tx.$queryRaw = async () => [];
    return callback(tx);
  }, options);
  return fixture;
}

function closureInput() {
  return {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    goalId: ids.goalId,
    actorUserId: ids.actorUserId,
    closureAuthority: { actorUserId: ids.actorUserId, requiredCapability: "goal.close" as const },
    authoritySensitiveState: "RECONCILED" as const,
    freshRealityJoin: "MATCH" as const,
    now: Date.parse(evidenceTestTime) + 1_000,
  };
}

function verificationInput(evidenceId: string, overrides: Record<string, unknown> = {}) {
  return {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    goalId: ids.goalId,
    claimId: ids.claimId,
    epistemicState: "SUPPORTED",
    classificationReason: "NONE",
    sourceV1State: null,
    evidenceItemIds: [evidenceId],
    evaluatedAt: evidenceTestTime,
    verifierId: "test-verifier",
    verifierVersion: "1",
    independent: true,
    complete: true,
    fresh: true,
    obligationIds: ["obligation-1"],
    ...overrides,
  } as any;
}

function declareVerifierBinding(fixture: ReturnType<typeof makeEvidenceAttestationPrisma>): void {
  replaceContract(fixture, contract => {
    contract.verificationPolicy = {
      executableVerifierBindingsV1: {
        schemaVersion: 1,
        bindings: [{
          obligationId: "obligation-1",
          verification: {
            verifierId: "approved-verifier",
            verifierVersion: "7.2.1",
            verifierPolicyVersion: "policy-3",
            typedParameters: {},
            expectedResult: { status: "PASS" },
            freeFormCommand: false,
          },
        }],
      },
    };
  });
}

describe("exact subject verification admission", () => {
  it("rejects mismatched evidence scope and projects known legacy mismatch as INAPPLICABLE", async () => {
    const fixture = makeEvidenceAttestationPrisma();
    const wrongEvidence = await addEvidence(fixture, { repository: "other-repository" });

    await expect(recordGoalVerification(fixture, verificationInput(wrongEvidence.id)))
      .rejects.toMatchObject({ code: "VERIFICATION_SUBJECT_SCOPE_MISMATCH" });
    expect(fixture.state.verifications).toHaveLength(0);

    // Simulate a legacy row that predates admission. A known subject conflict
    // must project as a positive inapplicability finding, not uncertainty.
    fixture.state.verifications.push({
      id: "legacy-mismatched-subject-verification",
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      claimId: ids.claimId,
      epistemicState: "SUPPORTED",
      classificationReason: "NONE",
      sourceV1State: null,
      evidenceItemIds: [wrongEvidence.id],
      evaluatedAt: new Date(evidenceTestTime),
      verifierId: "legacy-verifier",
      verifierVersion: "1",
      independent: true,
      complete: true,
      fresh: true,
      obligationIds: ["obligation-1"],
    });
    const graph = await readGoalClaimGraph(fixture, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      now: evidenceTestTime,
    });
    expect(graph.claimEvidenceApplicability).toContainEqual(expect.objectContaining({
      applicability: "INAPPLICABLE",
      reasons: ["PROOF_EVIDENCE_SUBJECT_SCOPE_MISMATCH"],
    }));
  });

  it("rejects obligation IDs that do not exist in the active contract", async () => {
    const fixture = makeEvidenceAttestationPrisma();
    const evidence = await addEvidence(fixture, { repository: "planloop" });

    await expect(recordGoalVerification(fixture, verificationInput(evidence.id, { obligationIds: ["unknown-obligation"] })))
      .rejects.toMatchObject({ code: "VERIFICATION_OBLIGATION_BINDING_INVALID" });
    expect(fixture.state.verifications).toHaveLength(0);
  });

  it("rejects an authoritative obligation owned by a different acceptance claim", async () => {
    const fixture = makeEvidenceAttestationPrisma();
    const secondClaimId = "99999999-9999-4999-8999-999999999999";
    replaceContract(fixture, contract => {
      contract.acceptanceClaims.push({
        claimId: "claim-2",
        proposition: "The second acceptance claim is independently proven.",
        scope: { repository: "planloop" },
        required: true,
        criticality: "REQUIRED",
        applicability: "APPLICABLE",
      });
      contract.proofObligations.push({
        obligationId: "obligation-2",
        claimId: "claim-2",
        acceptableEvidenceClasses: ["TEST"],
        freshnessRequirement: { required: true },
        independenceRequirement: { required: true },
        completenessRequirement: { required: true },
      });
    });
    fixture.state.claims.push({
      ...structuredClone(fixture.state.claims[0]),
      id: secondClaimId,
      claimKey: "claim-2",
      proposition: "The second acceptance claim is independently proven.",
      criticality: "REQUIRED",
    });
    const evidence = await addEvidence(fixture, { repository: "planloop" });

    await expect(recordGoalVerification(fixture, verificationInput(evidence.id, { obligationIds: ["obligation-2"] })))
      .rejects.toMatchObject({ code: "VERIFICATION_OBLIGATION_CLAIM_MISMATCH" });
    expect(fixture.state.verifications).toHaveLength(0);
  });

  it.each([
    ["verifier ID", { verifierId: "unapproved-verifier", verifierVersion: "7.2.1" }],
    ["verifier version", { verifierId: "approved-verifier", verifierVersion: "7.2.0" }],
  ])("rejects a declared verifier binding with mismatched %s", async (_field, verifierIdentity) => {
    const fixture = makeEvidenceAttestationPrisma();
    declareVerifierBinding(fixture);
    const evidence = await addEvidence(fixture, { repository: "planloop" });

    await expect(recordGoalVerification(fixture, verificationInput(evidence.id, verifierIdentity)))
      .rejects.toMatchObject({ code: "VERIFICATION_VERIFIER_BINDING_MISMATCH" });
    expect(fixture.state.verifications).toHaveLength(0);
  });

  it("admits a correct subject, claim, obligation and verifier binding through a passing closure", async () => {
    const fixture = makeCloseableFixture();
    declareVerifierBinding(fixture);
    const evidence = await addEvidence(fixture, { repository: "planloop" }, "2035-01-01T00:00:00.000Z");

    await expect(recordGoalVerification(fixture, verificationInput(evidence.id, {
      verifierId: "approved-verifier",
      verifierVersion: "7.2.1",
    }))).resolves.toMatchObject({
      claimId: ids.claimId,
      obligationIds: ["obligation-1"],
      evidenceItemIds: [evidence.id],
    });

    const closure = await evaluateAndPersistGoalClosure(fixture, closureInput());
    expect(closure.disposition).toBe("CLOSED_PASS");
    expect(closure.accepted).toBe(true);
    expect(fixture.state.goal.status).toBe("CLOSED_PASS");
  });

  it("blocks CLOSED_PASS when a direct legacy Verification points at wrong-subject evidence", async () => {
    const fixture = makeCloseableFixture();
    declareVerifierBinding(fixture);
    const evidence = await addEvidence(fixture, { repository: "other-repository" }, "2035-01-01T00:00:00.000Z");
    fixture.state.verifications.push({
      id: "legacy-direct-verification",
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      claimId: ids.claimId,
      epistemicState: "SUPPORTED",
      classificationReason: "NONE",
      sourceV1State: null,
      evidenceItemIds: [evidence.id],
      evaluatedAt: new Date(evidenceTestTime),
      verifierId: "approved-verifier",
      verifierVersion: "7.2.1",
      independent: true,
      complete: true,
      fresh: true,
      obligationIds: ["obligation-1"],
    });
    Object.assign(fixture.state.claims[0], { epistemicState: "SUPPORTED", classificationReason: "NONE" });

    const closure = await evaluateAndPersistGoalClosure(fixture, closureInput());
    expect(closure.disposition).toBe("CLOSED_NOT_ACHIEVED");
    expect(closure.accepted).toBe(false);
    expect(closure.reasonCodes).toContain("PROOF_EVIDENCE_SUBJECT_SCOPE_MISMATCH");
    expect(fixture.state.goal.status).toBe("ACTIVE");
  });
});
