import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson, ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY as KEY } from "@planloop/shared-contracts";
import { readGoalClaimGraph, recordGoalEvidence, scanGoalClaimGraphContradictions } from "../src/claimEvidenceService.js";
import { evidenceIds as ids, evidenceTestTime, makeEvidenceAttestationPrisma, scopedEvidenceInput as input } from "./helpers/evidenceDependencyAttestationFixture.js";

function reseal(row: any): void {
  const { contentDigest: _, ...core } = row.provenance[KEY];
  row.provenance[KEY].contentDigest = createHash("sha256").update(canonicalJson(core)).digest("hex");
}
function noteInput(extra = {}): any {
  return { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, evidenceClass: "NOTE", payloadDigest: "a".repeat(64), observedAt: evidenceTestTime, freshnessExpiresAt: null, provenance: { source: "human-note" }, scope: {}, sourceRef: null, artifactRefs: [], ...extra };
}

function verificationInput(evidenceItemIds: string[], extra = {}): any {
  return { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimId: ids.claimId,
    epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds, evaluatedAt: evidenceTestTime,
    verifierId: "fixture-verifier", verifierVersion: "1", independent: true, complete: true, fresh: true, obligationIds: ["obligation-1"], ...extra };
}

function seedTrustedVerification(db: any, input: any): any {
  // These tests consume a previously persisted independent verification.
  // The generic verification writer cannot self-assert that provenance.
  return db.verification.create({
    data: { id: randomUUID(), ...input, evaluatedAt: new Date(input.evaluatedAt) },
  });
}

describe("first Cloud-owned typed evidence producer", () => {
  it("executes the product scanner, persists only genuine core dependencies and reads typed applicability", async () => {
    const db = makeEvidenceAttestationPrisma();
    const result = await scanGoalClaimGraphContradictions(db, input);
    const typed = result.evidenceDependencyApplicability[0];
    expect(typed.applicability).toBe("REUSABLE");
    expect(typed.attestation?.dependencies).toEqual({ goalVersionId: ids.goalVersionId, repositoryBindingId: ids.bindingId });
    expect(result.claimEvidenceApplicability[0]).toMatchObject({ claimId: ids.claimId, applicability: "NOT_PROVEN", reasons: ["REQUIRED_PROOF_EVIDENCE_MISSING"], obligationIds: ["obligation-1"] });
    expect(typed.attestation?.dependencySources).toEqual({ goalVersionId: { kind: "CLOUD_GOAL_AUTHORITY", sourceRef: `GoalVersion:${ids.goalVersionId}` }, repositoryBindingId: { kind: "CLOUD_REPOSITORY_BINDING", sourceRef: `GoalRepoBinding:${ids.bindingId}` } });
    expect(db.state.evidence[0].provenance[KEY]).toEqual(typed.attestation);
    expect(db.transactions.every((options: any) => options?.isolationLevel === "Serializable")).toBe(true);
    const reloaded = makeEvidenceAttestationPrisma(JSON.parse(JSON.stringify(db.state)));
    expect((await readGoalClaimGraph(reloaded, input)).evidenceDependencyApplicability).toEqual(result.evidenceDependencyApplicability);
    await scanGoalClaimGraphContradictions(db, { ...input, now: "2026-10-04T00:00:05.000Z" });
    expect(db.state.evidence).toHaveLength(1);
    expect(db.state.goal.semanticRevision).toBe(1);
    expect(result.goalGovernanceConvergence.state).toBe("PROJECTED");
    if (result.goalGovernanceConvergence.state === "PROJECTED") {
      expect(result.goalGovernanceConvergence.projection.blockers).toContain("REQUIRED_CLAIM_GOVERNANCE_MISSING");
      expect(result.goalGovernanceConvergence.projection.projectionAuthority.canGrantExecution).toBe(false);
    }
  });

  it("does not turn generic caller JSON or the reserved envelope into dependency authority", async () => {
    const db = makeEvidenceAttestationPrisma();
    await expect(recordGoalEvidence(db, noteInput({ provenance: { [KEY]: { dependencies: { head: "c".repeat(40) } } } }))).rejects.toMatchObject({ code: "EVIDENCE_DEPENDENCY_ATTESTATION_CLOUD_OWNED" });
    await recordGoalEvidence(db, noteInput({ provenance: { dependencies: { goalVersionId: ids.goalVersionId, repositoryBindingId: ids.bindingId, head: "c".repeat(40), authorityRevision: 7 } } }));
    const result = await readGoalClaimGraph(db, input);
    expect(result.evidenceDependencyApplicability[0]).toMatchObject({ applicability: "NOT_PROVEN", reasons: ["DEPENDENCY_ATTESTATION_MISSING"] });
  });

  it("leaves legacy readback unattested until an explicit fresh scanner re-observes the source", async () => {
    const db = makeEvidenceAttestationPrisma();
    await scanGoalClaimGraphContradictions(db, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, now: evidenceTestTime });
    const original = structuredClone(db.state.evidence[0]);
    expect((await readGoalClaimGraph(db, input)).evidenceDependencyApplicability[0].applicability).toBe("NOT_PROVEN");
    expect(db.state.evidence[0].provenance).not.toHaveProperty(KEY);
    const result = await scanGoalClaimGraphContradictions(db, { ...input, now: "2026-10-04T00:00:05.000Z" });
    expect(result.evidenceDependencyApplicability[0].applicability).toBe("REUSABLE");
    expect(db.state.evidence).toHaveLength(1);
    expect(db.state.evidence[0]).toMatchObject({ id: original.id, payloadDigest: original.payloadDigest, observedAt: original.observedAt });
    expect(db.state.evidence[0].provenance.contradictionSearchProof).toEqual(original.provenance.contradictionSearchProof);
    expect(db.state.evidence[0].provenance[KEY].observedAt).toBe("2026-10-04T00:00:05.000Z");
    expect(result.contradictionSearch.evaluations[0].state).toBe("NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE");
  });

  it("requires current authenticated authority for readback and does not hydrate an unscoped read", async () => {
    const db = makeEvidenceAttestationPrisma(); await scanGoalClaimGraphContradictions(db, input);
    const result = await readGoalClaimGraph(db, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId });
    expect(result.evidenceDependencyApplicability[0]).toMatchObject({ applicability: "NOT_PROVEN", reasons: ["DEPENDENCY_AUTHORITY_CONTEXT_REQUIRED"] });
    await expect(readGoalClaimGraph(db, { ...input, actorMembershipId: undefined })).rejects.toMatchObject({ code: "EVIDENCE_DEPENDENCY_SESSION_REQUIRED" });
  });

  it("correlates real Verification evidence and preserves NOT_PROVEN despite ordinary claim coverage", async () => {
    const db = makeEvidenceAttestationPrisma();
    const evidence = await recordGoalEvidence(db, noteInput({ evidenceClass: "TEST" }));
    await seedTrustedVerification(db, verificationInput([evidence.id]));
    const result = await scanGoalClaimGraphContradictions(db, input);
    expect(result.goalClaimCoverage).toMatchObject({ state: "PROJECTED", projection: { closureCoverageState: "COMPLETE" } });
    expect(result.evidenceDependencyApplicability.find(item => item.attestation !== null)?.applicability).toBe("REUSABLE");
    expect(result.claimEvidenceApplicability[0]).toMatchObject({ claimId: ids.claimId, evidenceIds: [evidence.id], obligationIds: ["obligation-1"], applicability: "NOT_PROVEN", reasons: ["REQUIRED_PROOF_EVIDENCE_DEPENDENCY_NOT_PROVEN"] });
    expect(result.goalGovernanceConvergence).toMatchObject({ state: "PROJECTED", projection: { state: "PARTIAL", projectionAuthority: { canGrantExecution: false } } });
  });

  it("does not substitute an attested contradiction proof for the required TEST class", async () => {
    const db = makeEvidenceAttestationPrisma(); await scanGoalClaimGraphContradictions(db, input);
    await seedTrustedVerification(db, verificationInput([db.state.evidence[0].id]));
    const result = await readGoalClaimGraph(db, input);
    expect(result.claimEvidenceApplicability[0]).toMatchObject({ applicability: "NOT_PROVEN", reasons: ["REQUIRED_PROOF_OBLIGATION_NOT_PROVEN"] });
  });

  it.each(["wrong-obligation", "ambiguous-verification", "missing-evidence", "duplicate-evidence"])("fails closed for exact proof correlation %s", async kind => {
    const db = makeEvidenceAttestationPrisma();
    const evidence = await recordGoalEvidence(db, noteInput({ evidenceClass: "TEST" }));
    await seedTrustedVerification(db, verificationInput([evidence.id]));
    if (kind === "wrong-obligation") db.state.verifications[0].obligationIds = ["another-obligation"];
    if (kind === "ambiguous-verification") db.state.verifications.push({ ...db.state.verifications[0], id: "another-verification" });
    if (kind === "missing-evidence") db.state.verifications[0].evidenceItemIds = ["unknown-evidence"];
    if (kind === "duplicate-evidence") db.state.verifications[0].evidenceItemIds = [evidence.id, evidence.id];
    const result = await scanGoalClaimGraphContradictions(db, input);
    expect(result.claimEvidenceApplicability[0].applicability).toBe("NOT_PROVEN");
    expect(result.claimEvidenceApplicability[0].claimId).toBe(ids.claimId);
    expect(result.claimEvidenceApplicability[0].obligationIds).toEqual(["obligation-1"]);
  });

  it.each(["session", "membership", "workspace", "device", "revision", "assignment", "goal", "version"])("rejects wrong %s authority before writing", async kind => {
    const db = makeEvidenceAttestationPrisma();
    if (kind === "session") db.state.session.status = "CLOSED";
    if (kind === "membership") db.state.session.membershipId = "another-membership";
    if (kind === "workspace") db.state.session.workspaceId = "another-workspace";
    if (kind === "device") db.state.device.membershipId = "someone-else";
    if (kind === "revision") db.state.session.authorityRevision++;
    if (kind === "assignment") db.state.assignment.repositoryId = "another-repository";
    if (kind === "goal") db.state.binding.goalId = "another-goal";
    if (kind === "version") db.state.version.status = "DRAFT";
    await expect(scanGoalClaimGraphContradictions(db, input)).rejects.toMatchObject({ code: expect.stringMatching(/SESSION|BINDING|REVISION/) });
    expect(db.state.evidence).toHaveLength(0);
  });

  it("observes a binding replacement as stale, and re-attests only after a fresh exact scan", async () => {
    const db = makeEvidenceAttestationPrisma(); await scanGoalClaimGraphContradictions(db, input);
    const proof = structuredClone(db.state.evidence[0].provenance.contradictionSearchProof);
    const replacement = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    db.state.binding.id = replacement; db.state.session.currentGoalRepoBindingId = replacement;
    expect((await readGoalClaimGraph(db, input)).evidenceDependencyApplicability[0]).toMatchObject({ applicability: "STALE", reasons: ["REPOSITORYBINDINGID_CHANGED"] });
    const result = await scanGoalClaimGraphContradictions(db, { ...input, now: "2026-10-04T00:00:10.000Z" });
    expect(result.evidenceDependencyApplicability[0].applicability).toBe("REUSABLE");
    expect(result.evidenceDependencyApplicability[0].attestation?.dependencies.repositoryBindingId).toBe(replacement);
    expect(db.state.evidence).toHaveLength(1); expect(db.state.evidence[0].provenance.contradictionSearchProof).toEqual(proof);
  });

  it("observes a replacement GoalVersion as stale without deriving old dependencies from current context", async () => {
    const db = makeEvidenceAttestationPrisma(); await scanGoalClaimGraphContradictions(db, input);
    const replacement = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    db.state.version.id = replacement; db.state.version.version++; db.state.binding.goalVersionId = replacement; db.state.binding.goalVersion++;
    const result = await readGoalClaimGraph(db, input);
    expect(result.evidenceDependencyApplicability[0]).toMatchObject({ applicability: "STALE", reasons: ["GOALVERSIONID_CHANGED"] });
    expect(db.state.evidence[0].provenance[KEY].dependencies.goalVersionId).toBe(ids.goalVersionId);
  });

  it.each(["digest", "producer", "goal", "evidence", "source", "scope", "payload", "optional", "future"])("fails closed for %s tampering, including recomputed checksums", async kind => {
    const db = makeEvidenceAttestationPrisma(); await scanGoalClaimGraphContradictions(db, input);
    const row = db.state.evidence[0]; const envelope = row.provenance[KEY];
    if (kind === "digest") envelope.contentDigest = "0".repeat(64);
    if (kind === "producer") envelope.producerId = "caller-producer";
    if (kind === "goal") envelope.goalId = "different-goal";
    if (kind === "evidence") envelope.evidenceId = "different-evidence";
    if (kind === "source") envelope.sourceDigest = "0".repeat(64);
    if (kind === "scope") row.scope.claimId = "wrong-claim";
    if (kind === "payload") { row.payloadDigest = "0".repeat(64); envelope.payloadDigest = row.payloadDigest; }
    if (kind === "optional") { envelope.dependencies.head = "c".repeat(40); envelope.dependencySources.head = { kind: "DESKTOP_ATTESTED_OBSERVATION", sourceRef: "not-observed" }; }
    if (kind === "future") envelope.observedAt = "2026-10-05T00:00:00.000Z";
    if (kind !== "digest") reseal(row);
    expect((await readGoalClaimGraph(db, input)).evidenceDependencyApplicability[0].applicability).toBe("NOT_PROVEN");
    const before = structuredClone(row.provenance);
    await scanGoalClaimGraphContradictions(db, input);
    expect(db.state.evidence[0].provenance).toEqual(before);
  });

  it("revalidates actual contradiction edges rather than trusting a rehashed negative proof", async () => {
    const db = makeEvidenceAttestationPrisma();
    const note = await recordGoalEvidence(db, noteInput());
    db.state.edges.push({ id: "edge-1", organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimId: ids.claimId, evidenceItemId: note.id, relation: "CONTRADICTS" });
    await scanGoalClaimGraphContradictions(db, input);
    const row = db.state.evidence[1]; const proof = row.provenance.contradictionSearchProof;
    proof.result = "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE"; proof.contradictionEvidenceIds = [];
    row.payloadDigest = createHash("sha256").update(canonicalJson(proof)).digest("hex"); row.provenance[KEY].payloadDigest = row.payloadDigest; reseal(row);
    const result = await readGoalClaimGraph(db, input);
    expect(result.evidenceDependencyApplicability[1]).toMatchObject({ applicability: "NOT_PROVEN", reasons: ["DEPENDENCY_PRODUCER_PROOF_NOT_PROVEN"] });
  });

  it.each([null, false, 0, ""])("does not silently repair a malformed existing envelope %s", async malformed => {
    const db = makeEvidenceAttestationPrisma(); await scanGoalClaimGraphContradictions(db, input);
    db.state.evidence[0].provenance[KEY] = malformed;
    expect((await readGoalClaimGraph(db, input)).evidenceDependencyApplicability[0].applicability).toBe("NOT_PROVEN");
    await scanGoalClaimGraphContradictions(db, input);
    expect(db.state.evidence[0].provenance[KEY]).toBe(malformed);
    expect(db.state.evidence).toHaveLength(1);
  });

  it("invalidates evidence when the graph source changes and refuses an attestation write race", async () => {
    const db = makeEvidenceAttestationPrisma(); await scanGoalClaimGraphContradictions(db, input);
    await recordGoalEvidence(db, noteInput());
    expect((await readGoalClaimGraph(db, input)).evidenceDependencyApplicability[0]).toMatchObject({ applicability: "STALE", reasons: ["DEPENDENCY_SOURCE_CHANGED"] });
    const legacy = makeEvidenceAttestationPrisma();
    await scanGoalClaimGraphContradictions(legacy, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, now: evidenceTestTime });
    legacy.evidenceItem.updateMany = async () => ({ count: 0 });
    await expect(scanGoalClaimGraphContradictions(legacy, input)).rejects.toMatchObject({ code: "EVIDENCE_DEPENDENCY_SOURCE_CHANGED" });
    expect(legacy.state.evidence[0].provenance).not.toHaveProperty(KEY);
  });
});
