import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { canonicalGoalVersionBytes, canonicalCandidateIntegrityEvidenceV1Bytes, candidateIntegrityRuntimeApprovalDigestV1, CANDIDATE_INTEGRITY_VERIFIER_V1, ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY } from "@planloop/shared-contracts";
import { recordCandidateIntegrityEvidence } from "../src/candidateIntegrityEvidenceService.js";
import { readGoalClaimGraph, recordGoalEvidence, recordGoalVerification, linkGoalClaimEvidence, evaluateAndPersistGoalClosure } from "../src/claimEvidenceService.js";
import { loadRuntimeConfig } from "../src/runtimeConfig.js";
import { buildCloudApp } from "../src/app.js";
import { makeCandidateIntegrityFixture, ids } from "./helpers/candidateIntegrityFixture.js";
import {
  projectCandidateIntegrityRunEvidenceReadbackV1,
  projectReusableCandidateIntegrityEvidenceV1,
} from "../src/candidateVerifierEvidenceReuseProjectionV1.js";

async function admit(f: ReturnType<typeof makeCandidateIntegrityFixture>) { return recordCandidateIntegrityEvidence(f.prisma, { envelope: f.envelope, approvedRuntime: f.approved, now: f.now }); }
describe("Cloud-owned candidate integrity evidence producer", () => {
  it("loads approval pins only from bounded server configuration; missing pins never approve", () => {
    const f = makeCandidateIntegrityFixture();
    expect(loadRuntimeConfig({ NODE_ENV: "test" }).candidateIntegrityApprovedRuntime).toBeNull();
    expect(loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_CANDIDATE_INTEGRITY_APPROVED_RUNTIME_V1: JSON.stringify(f.approved) }).candidateIntegrityApprovedRuntime).toEqual(f.approved);
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_CANDIDATE_INTEGRITY_APPROVED_RUNTIME_V1: JSON.stringify({ ...f.approved, credentials: "forbidden" }) })).toThrow();
  });
  it("atomically creates exact Evidence, Verification, edge, nonce and typed dependencies; reads REUSABLE only for current candidate", async () => {
    const f = makeCandidateIntegrityFixture(), receipt = await admit(f);
    expect(f.state.evidence).toHaveLength(1); expect(f.state.verifications).toHaveLength(1); expect(f.state.edges).toHaveLength(1); expect(f.state.nonces).toHaveLength(1);
    expect(f.state.claims[0].epistemicState).toBe("SUPPORTED"); expect(f.state.goal.semanticRevision).toBe(1);
    expect(f.state.verifications[0]).toMatchObject({ independent: false, complete: true, fresh: true, obligationIds: ["obligation-1"], claimId: ids.claimId });
    const evidence = f.state.evidence[0];
    expect(evidence.evidenceClass).toBe("CANDIDATE_INTEGRITY"); expect(evidence.artifactRefs).toEqual([]);
    const deps = evidence.provenance[ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY].dependencies;
    expect(deps.goalVersionId).toBe(ids.goalVersionId); expect(deps.repositoryBindingId).toBe(ids.bindingId);
    expect(deps).not.toHaveProperty("sourcePaths"); expect(deps).not.toHaveProperty("head");
    const graph = await readGoalClaimGraph(f.prisma, f.readInput);
    expect(graph.evidenceDependencyApplicability[0].applicability).toBe("REUSABLE");
    expect(graph.claimEvidenceApplicability[0].applicability).toBe("REUSABLE");
    expect(graph.evidenceItems[0].id).toBe(receipt.evidenceId);
    expect((await readGoalClaimGraph(f.prisma, { ...f.readInput, jobId: undefined, executionRunId: undefined })).evidenceDependencyApplicability[0].applicability).toBe("NOT_PROVEN");
  });
  it("exact ambiguous retry returns the immutable receipt after proof TTL without extra writes", async () => {
    const f = makeCandidateIntegrityFixture(); const receipt = await admit(f);
    expect(await recordCandidateIntegrityEvidence(f.prisma, { envelope: f.envelope, approvedRuntime: f.approved, now: f.now + 300_001 })).toEqual(receipt);
    expect(f.state.evidence).toHaveLength(1); expect(f.state.goal.semanticRevision).toBe(1);
  });
  it.each(["organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "jobId", "executionRunId", "writerLeaseId", "authorityRevision", "writerEpoch", "writerFencingToken", "baselineCommit", "terminalProofDigest", "changedPathsDigest", "candidateContentDigest", "contractDigest", "obligationId", "claimId"])("rejects signed %s mismatch without publishing", async key => {
    const f = makeCandidateIntegrityFixture(), facts: any = structuredClone(f.facts);
    facts[key] = typeof facts[key] === "number" ? facts[key] + 1 : key.endsWith("Digest") ? "0".repeat(64) : key === "baselineCommit" ? "0".repeat(40) : key.endsWith("Id") && key !== "writerLeaseId" && key !== "obligationId" && key !== "claimId" ? "ffffffff-ffff-4fff-8fff-ffffffffffff" : "wrong";
    await expect(recordCandidateIntegrityEvidence(f.prisma, { envelope: f.envelopeFor(facts), approvedRuntime: f.approved, now: f.now })).rejects.toThrow();
    expect(f.state.evidence).toHaveLength(0); expect(f.state.nonces).toHaveLength(0);
  });
  it.each(["qemuExecutableSha256", "qemuDependencyManifestSha256", "guestKernelSha256", "guestInitrdSha256"])("rejects self-reported runtime %s", async key => {
    const f = makeCandidateIntegrityFixture(), facts: any = structuredClone(f.facts); facts.runtimeIdentity[key] = "0".repeat(64);
    await expect(recordCandidateIntegrityEvidence(f.prisma, { envelope: f.envelopeFor(facts), approvedRuntime: f.approved, now: f.now })).rejects.toMatchObject({ code: "CANDIDATE_INTEGRITY_RUNTIME_NOT_APPROVED" });
    expect(f.state.evidence).toHaveLength(0);
  });
  it("missing configured runtime, invalid signature, expired Device lease and stale new proof fail closed", async () => {
    const f = makeCandidateIntegrityFixture();
    await expect(recordCandidateIntegrityEvidence(f.prisma, { envelope: f.envelope, now: f.now })).rejects.toMatchObject({ code: "CANDIDATE_INTEGRITY_RUNTIME_NOT_CONFIGURED" });
    await expect(recordCandidateIntegrityEvidence(f.prisma, { envelope: { ...f.envelope, signature: Buffer.alloc(64).toString("base64url") }, approvedRuntime: f.approved, now: f.now })).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
    await expect(recordCandidateIntegrityEvidence(f.prisma, { envelope: f.envelope, approvedRuntime: f.approved, now: f.now + 300_001 })).rejects.toMatchObject({ code: "STALE_DEVICE_PROOF" });
    f.state.device.desktopLeaseExpiresAt = new Date(f.now);
    await expect(admit(f)).rejects.toMatchObject({ code: "CANDIDATE_INTEGRITY_DEVICE_LEASE_REQUIRED" });
  });
  it("rejects an expired Device lease after waiting for the evidence transaction scope", async () => {
    const f = makeCandidateIntegrityFixture();
    f.state.device.desktopLeaseExpiresAt = new Date(f.now + 1);
    const clock = vi.spyOn(Date, "now").mockReturnValue(f.now);
    f.overrides.$queryRaw = async () => {
      clock.mockReturnValue(f.now + 2);
      return [];
    };
    try {
      await expect(recordCandidateIntegrityEvidence(f.prisma, { envelope: f.envelope, approvedRuntime: f.approved }))
        .rejects.toMatchObject({ code: "CANDIDATE_INTEGRITY_DEVICE_LEASE_REQUIRED" });
      expect(f.state.evidence).toHaveLength(0);
      expect(f.state.nonces).toHaveLength(0);
    } finally {
      clock.mockRestore();
    }
  });
  it("rejects a new proof that expires during the nonce read", async () => {
    const f = makeCandidateIntegrityFixture();
    const clock = vi.spyOn(Date, "now").mockReturnValue(f.now);
    f.overrides.authoritySnapshotNonce.findUnique = async () => {
      clock.mockReturnValue(Date.parse(f.facts.completedAt) + 300_000);
      return null;
    };
    try {
      await expect(recordCandidateIntegrityEvidence(f.prisma, { envelope: f.envelope, approvedRuntime: f.approved }))
        .rejects.toMatchObject({ code: "STALE_DEVICE_PROOF" });
      expect(f.state.evidence).toHaveLength(0);
      expect(f.state.nonces).toHaveLength(0);
    } finally {
      clock.mockRestore();
    }
  });
  it("same nonce with new request rejects; a transaction failure rolls back all partial writes", async () => {
    const f = makeCandidateIntegrityFixture(); await admit(f);
    await expect(recordCandidateIntegrityEvidence(f.prisma, { envelope: f.envelopeFor({ ...f.facts, requestId: "ffffffff-ffff-4fff-8fff-ffffffffffff" }), approvedRuntime: f.approved, now: f.now })).rejects.toMatchObject({ code: "CANDIDATE_INTEGRITY_NONCE_REPLAY" });
    const failed = makeCandidateIntegrityFixture(); failed.overrides.verification.create = async () => { throw new Error("fixture storage failure"); };
    await expect(admit(failed)).rejects.toThrow("fixture storage failure");
    expect(failed.state.nonces).toHaveLength(0); expect(failed.state.evidence).toHaveLength(0); expect(failed.state.goal.semanticRevision).toBe(0);
  });
  it("generic Evidence, Verification and edge routes cannot write or relink the reserved class", async () => {
    const f = makeCandidateIntegrityFixture(); const receipt = await admit(f);
    await expect(recordGoalEvidence(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
      evidenceClass: "CANDIDATE_INTEGRITY", payloadDigest: "1".repeat(64), observedAt: new Date(f.now).toISOString(), freshnessExpiresAt: null,
      provenance: {}, scope: {}, sourceRef: null, artifactRefs: [] } as any)).rejects.toMatchObject({ code: "CANDIDATE_INTEGRITY_EVIDENCE_CLOUD_OWNED" });
    const ordinary = await recordGoalEvidence(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
      evidenceClass: "TEST", payloadDigest: "2".repeat(64), observedAt: new Date(f.now).toISOString(), freshnessExpiresAt: null,
      provenance: { source: "test-fixture" }, scope: {}, sourceRef: null, artifactRefs: [] } as any);
    await expect(recordGoalVerification(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
      claimId: ids.claimId, epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds: [ordinary.id],
      evaluatedAt: new Date(f.now).toISOString(), verifierId: CANDIDATE_INTEGRITY_VERIFIER_V1.verifierId, verifierVersion: "1.1.0",
      independent: true, complete: true, fresh: true, obligationIds: ["obligation-1"] } as any))
      .rejects.toMatchObject({ code: "CANDIDATE_INTEGRITY_VERIFICATION_CLOUD_OWNED" });
    await expect(recordGoalVerification(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
      claimId: ids.claimId, epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds: [receipt.evidenceId],
      evaluatedAt: new Date(f.now).toISOString(), verifierId: "generic", verifierVersion: "1", independent: true, complete: true, fresh: true, obligationIds: ["obligation-1"] } as any)).rejects.toMatchObject({ code: "CANDIDATE_INTEGRITY_VERIFICATION_CLOUD_OWNED" });
    await expect(linkGoalClaimEvidence(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimId: ids.claimId, evidenceItemId: receipt.evidenceId, relation: "SUPPORTS" } as any)).rejects.toThrow();
  });
  it("generic verification service rejects caller-supplied independent provenance before persistence", async () => {
    const f = makeCandidateIntegrityFixture();
    const observedAt = new Date(f.now).toISOString();
    const evidence = await recordGoalEvidence(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
      evidenceClass: "TEST", payloadDigest: "3".repeat(64), observedAt, freshnessExpiresAt: new Date(f.now + 300_000).toISOString(),
      provenance: { source: "generic-test-fixture" }, scope: {}, sourceRef: null, artifactRefs: [] });

    await expect(recordGoalVerification(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
      claimId: ids.claimId, epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds: [evidence.id],
      evaluatedAt: observedAt, verifierId: "caller-asserted", verifierVersion: "1", independent: true, complete: true, fresh: true,
      obligationIds: ["obligation-1"] } as any)).rejects.toMatchObject({ code: "VERIFICATION_INDEPENDENCE_NOT_ATTESTED" });
    expect(f.state.verifications).toHaveLength(0);
    expect(f.state.claims[0].epistemicState).toBe("UNVERIFIED");
  });
  it("closure without a caller GoalVersion still enforces the active candidate-integrity obligation", async () => {
    const f = makeCandidateIntegrityFixture();
    // Model a generic producer claiming a Goal Claim from ordinary TEST
    // evidence. It must not satisfy the ACTIVE version's narrower integrity
    // obligation merely because closure omitted the optional version selector.
    f.prisma.membership.findFirst = async () => f.state.membership;
    const observedAt = new Date(f.now).toISOString();
    const ordinary = await recordGoalEvidence(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
      evidenceClass: "TEST", payloadDigest: "8".repeat(64), observedAt, freshnessExpiresAt: new Date(f.now + 300_000).toISOString(),
      provenance: { source: "generic-test-fixture" }, scope: {}, sourceRef: null, artifactRefs: [] });
    await recordGoalVerification(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
      claimId: ids.claimId, epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds: [ordinary.id],
      evaluatedAt: observedAt, verifierId: "generic-test-verifier", verifierVersion: "1", independent: false, complete: true, fresh: true, obligationIds: ["obligation-1"] } as any);
    let activeVersionReads = 0;
    const findActiveVersion = f.prisma.goalVersion.findFirst;
    f.prisma.goalVersion.findFirst = async (...args: any[]) => { activeVersionReads += 1; return findActiveVersion(...args); };

    const closure = await evaluateAndPersistGoalClosure(f.prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
      actorUserId: ids.actorUserId, closureAuthority: { actorUserId: ids.actorUserId, requiredCapability: "goal.close" },
      authoritySensitiveState: "RECONCILED", freshRealityJoin: "MATCH", now: f.now + 1_000 } as any);

    expect(activeVersionReads).toBe(1);
    expect(closure.accepted).toBe(false);
    expect(closure.unresolvedObligations).toContain("obligation-1");
    expect(f.state.goal.status).toBe("ACTIVE");
  });
  it("cannot accept a generic preseed at the deterministic Evidence ID as a producer receipt", async () => {
    const f = makeCandidateIntegrityFixture(); await admit(f);
    f.state.evidence[0].evidenceClass = "NOTE"; delete f.state.evidence[0].provenance.kind;
    f.state.verifications[0].independent = true;
    await expect(admit(f)).rejects.toMatchObject({ code: "CANDIDATE_INTEGRITY_REQUEST_CONFLICT" });
  });
  it.each(["signature", "receipt", "attestation", "verification", "edge", "scope", "runtime", "candidate", "lease"])("readback rejects %s drift and cannot produce current coverage", async variant => {
    const f = makeCandidateIntegrityFixture(); await admit(f);
    const row = f.state.evidence[0];
    if (variant === "signature") row.provenance.proof.signature = Buffer.alloc(64).toString("base64url");
    if (variant === "receipt") row.provenance.receipt.claimId = "different";
    if (variant === "attestation") row.provenance[ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY].dependencies.runtime = "0".repeat(64);
    if (variant === "verification") f.state.verifications[0].independent = true;
    if (variant === "edge") f.state.edges[0].relation = "CONTRADICTS";
    if (variant === "scope") row.scope.obligationId = "functional-login";
    if (variant === "runtime") f.readInput.candidateIntegrityApprovedRuntime = { ...f.approved, approvalRef: "new-runtime-approval" };
    if (variant === "candidate") f.state.job.terminalResult.candidateContentDigest = "0".repeat(64);
    if (variant === "lease") f.state.device.desktopLeaseExpiresAt = new Date(f.now);
    const graph = await readGoalClaimGraph(f.prisma, f.readInput);
    expect(graph.evidenceDependencyApplicability[0].applicability).not.toBe("REUSABLE");
    expect(graph.claimEvidenceApplicability[0].applicability).not.toBe("REUSABLE");
    expect(graph.goalClaimCoverage.projection?.unresolvedObligationIds).toContain("obligation-1");
    const runAuthority = {
      schemaVersion: 1,
      ...f.facts,
      contractSchemaVersion: 2,
      verificationCriteria: [{ criterionId: "obligation-1", verification: {
        ...CANDIDATE_INTEGRITY_VERIFIER_V1, typedParameters: { timeoutMs: 2_000 }, expectedResult: { status: "PASS" }, freeFormCommand: false,
      } }],
      proofObligationBindings: [{ obligationId: "obligation-1", claimId: "claim-1", semanticScope: "CANDIDATE_INTEGRITY_V1" }],
    };
    expect(projectCandidateIntegrityRunEvidenceReadbackV1(runAuthority, graph, f.now + 1).state).toBe("NOT_PROVEN");
  });
  it("expired proof becomes STALE without deleting durable receipt or falling back to an older supported candidate", async () => {
    const f = makeCandidateIntegrityFixture(); await admit(f);
    const graph = await readGoalClaimGraph(f.prisma, { ...f.readInput, now: f.now + 300_001 });
    expect(graph.evidenceDependencyApplicability[0].applicability).toBe("STALE");
    expect(graph.goalClaimCoverage.projection?.unresolvedObligationIds).toContain("obligation-1");
    expect(f.state.verifications[0].epistemicState).toBe("SUPPORTED");
  });
  it("projects only one exact reusable Candidate Integrity proof for its explicitly bound obligation", async () => {
    const f = makeCandidateIntegrityFixture(); await admit(f);
    const authority = {
      schemaVersion: 1,
      ...f.facts,
      contractSchemaVersion: 2,
      verificationCriteria: [{ criterionId: "obligation-1", verification: {
        ...CANDIDATE_INTEGRITY_VERIFIER_V1, typedParameters: { timeoutMs: 2_000 }, expectedResult: { status: "PASS" }, freeFormCommand: false,
      } }],
      proofObligationBindings: [{ obligationId: "obligation-1", claimId: "claim-1", semanticScope: "CANDIDATE_INTEGRITY_V1" }],
    };
    const graph = await readGoalClaimGraph(f.prisma, f.readInput);
    const projected = projectReusableCandidateIntegrityEvidenceV1(authority, graph, f.now + 1);
    expect(projected).toHaveLength(1);
    expect(projected[0]).toMatchObject({ schemaVersion: 1, evidenceId: f.state.evidence[0].id,
      obligationId: "obligation-1", claimId: "claim-1", candidateContentDigest: f.facts.candidateContentDigest,
      contractDigest: f.facts.contractDigest, verifierId: CANDIDATE_INTEGRITY_VERIFIER_V1.verifierId,
      runtimeIdentity: f.facts.runtimeIdentity });
    expect(projected[0]).not.toHaveProperty("signature");
    expect(projected[0]).not.toHaveProperty("proof");

    // A matching evidence row is not transferable across GoalVersion, Job,
    // Run, or RepoBinding identities, even when the proof itself is fresh.
    expect(projectReusableCandidateIntegrityEvidenceV1({ ...authority, goalVersionId: "other-goal-version" }, graph, f.now + 1)).toEqual([]);
    expect(projectReusableCandidateIntegrityEvidenceV1({ ...authority, jobId: "other-job" }, graph, f.now + 1)).toEqual([]);
    expect(projectReusableCandidateIntegrityEvidenceV1({ ...authority, executionRunId: "other-run" }, graph, f.now + 1)).toEqual([]);
    expect(projectReusableCandidateIntegrityEvidenceV1({ ...authority, repositoryBindingId: "other-binding" }, graph, f.now + 1)).toEqual([]);

    expect(projectReusableCandidateIntegrityEvidenceV1({ ...authority, candidateContentDigest: "0".repeat(64) }, graph, f.now + 1)).toEqual([]);
    expect(projectReusableCandidateIntegrityEvidenceV1({ ...authority, authorityRevision: authority.authorityRevision + 1 }, graph, f.now + 1)).toEqual([]);
    expect(projectReusableCandidateIntegrityEvidenceV1({ ...authority, proofObligationBindings: [{ obligationId: "obligation-1", claimId: "claim-1", semanticScope: "FUNCTIONAL_TEST" }] }, graph, f.now + 1)).toEqual([]);
  });
  it("does not project an expired or ambiguous Candidate Integrity applicability result", async () => {
    const f = makeCandidateIntegrityFixture(); await admit(f);
    const authority = {
      schemaVersion: 1,
      ...f.facts,
      contractSchemaVersion: 2,
      verificationCriteria: [{ criterionId: "obligation-1", verification: {
        ...CANDIDATE_INTEGRITY_VERIFIER_V1, typedParameters: { timeoutMs: 2_000 }, expectedResult: { status: "PASS" }, freeFormCommand: false,
      } }],
      proofObligationBindings: [{ obligationId: "obligation-1", claimId: "claim-1", semanticScope: "CANDIDATE_INTEGRITY_V1" }],
    };
    const expiredAt = f.now + 300_001;
    const expiredGraph = await readGoalClaimGraph(f.prisma, { ...f.readInput, now: expiredAt });
    expect(projectReusableCandidateIntegrityEvidenceV1(authority, expiredGraph, expiredAt)).toEqual([]);
    const expiredRunEvidence = projectCandidateIntegrityRunEvidenceReadbackV1(authority, expiredGraph, expiredAt);
    expect(expiredRunEvidence.state).toBe("PROVEN_COMPLETE");
    expect(expiredRunEvidence.evidence[0].applicability).toBe("STALE");
    expect(expiredRunEvidence.attemptAttribution).toBe("NOT_PROVEN");
    const graph = await readGoalClaimGraph(f.prisma, f.readInput);
    expect(projectReusableCandidateIntegrityEvidenceV1({ ...authority, proofObligationBindings: [
      ...authority.proofObligationBindings,
      { obligationId: "obligation-1", claimId: "claim-1", semanticScope: "CANDIDATE_INTEGRITY_V1" },
    ] }, graph, f.now + 1)).toEqual([]);
  });
  it("authenticated candidate verifier GET exposes only current sanitized Cloud-reusable evidence", async () => {
    const f = makeCandidateIntegrityFixture();
    const clock = vi.spyOn(Date, "now").mockReturnValue(f.now + 1);
    await admit(f);
    const capability = { sessionId: ids.sessionId, workspaceId: ids.workspaceId, repositoryId: ids.repositoryId,
      deviceId: ids.deviceId, authorityRevision: f.facts.authorityRevision, activeGoalRef: "candidate-goal", scope: ["readonly_filesystem"] };
    const app = buildCloudApp({ providerStore: {} as any, deviceStore: {} as any,
      controlPlaneStore: { introspectCapability: vi.fn(async () => capability) } as any,
      goalBindingPrisma: f.prisma,
      writerLeaseCustody: { listEvents: vi.fn(async () => [f.state.audit.metadata]) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
      candidateIntegrityApprovedRuntime: f.approved });
    try {
      const response = await app.inject({ method: "GET",
        url: `/v1/control-capabilities/goal-repo-bindings/current/${ids.sessionId}/candidate-verifier?jobId=${f.facts.jobId}&executionRunId=${f.facts.executionRunId}`,
        headers: { authorization: "Bearer candidate-verifier-readonly-capability-fixture" } });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      const body = response.json();
      expect(body.candidateIntegrityApprovedRuntimeV1).toEqual({
        schemaVersion: 1,
        state: "APPROVED",
        approvalDigest: candidateIntegrityRuntimeApprovalDigestV1(f.approved),
        qemuExecutableSha256: f.approved.qemuExecutableSha256,
        qemuDependencyManifestSha256: f.approved.qemuDependencyManifestSha256,
        guestKernelSha256: f.approved.guestKernelSha256,
        guestInitrdSha256: f.approved.guestInitrdSha256,
      });
      expect(response.payload).not.toContain(f.approved.approvalRef);
      expect(body.reusableCandidateIntegrityEvidence).toHaveLength(1);
      expect(body.reusableCandidateIntegrityEvidence[0]).toMatchObject({
        evidenceId: f.state.evidence[0].id,
        obligationId: f.facts.obligationId,
        claimId: f.facts.claimId,
        candidateContentDigest: f.facts.candidateContentDigest,
        contractDigest: f.facts.contractDigest,
        verifierId: f.facts.verifierId,
        verifierVersion: f.facts.verifierVersion,
        verifierPolicyVersion: f.facts.verifierPolicyVersion,
      });
      expect(body.reusableCandidateIntegrityEvidence[0]).not.toHaveProperty("proof");
      expect(body.reusableCandidateIntegrityEvidence[0]).not.toHaveProperty("signature");
      expect(body.reusableCandidateIntegrityEvidence[0]).not.toHaveProperty("sourcePaths");
      expect(body.reusableCandidateIntegrityEvidence[0]).not.toHaveProperty("payload");
      expect(body.candidateIntegrityRunEvidenceReadbackV1).toMatchObject({
        schemaVersion: 1,
        state: "PROVEN_COMPLETE",
        scope: {
          goalId: ids.goalId,
          goalVersionId: ids.goalVersionId,
          repositoryBindingId: f.facts.repositoryBindingId,
          jobId: f.facts.jobId,
          executionRunId: f.facts.executionRunId,
        },
        candidateIntegrityEvidenceCount: 1,
        matchingRunEvidenceCount: 1,
        producerCompletion: "NOT_PROVEN",
        attemptAttribution: "NOT_PROVEN",
        evidence: [{
          evidenceId: f.state.evidence[0].id,
          requestId: f.facts.requestId,
          laneId: `verifier:${f.facts.obligationId}`,
          obligationId: f.facts.obligationId,
          verifierId: f.facts.verifierId,
          verifierVersion: f.facts.verifierVersion,
          eventStartedAt: f.facts.startedAt,
          eventCompletedAt: f.facts.completedAt,
          sourceRef: f.state.evidence[0].sourceRef,
          applicability: "REUSABLE",
          attemptAttribution: "NOT_PROVEN",
        }],
      });
      const runEvidence = body.candidateIntegrityRunEvidenceReadbackV1.evidence[0];
      expect(runEvidence.cloudAcceptedAt).toBe(new Date(f.state.evidence[0].observedAt).toISOString());
      expect(runEvidence.readbackAt).toBe(body.candidateIntegrityRunEvidenceReadbackV1.readbackAt);
      expect(body.candidateIntegrityRunEvidenceReadbackV1.sourceSnapshotDigest).toMatch(/^[a-f0-9]{64}$/u);
      const wrongRun = await app.inject({ method: "GET",
        url: `/v1/control-capabilities/goal-repo-bindings/current/${ids.sessionId}/candidate-verifier?jobId=${f.facts.jobId}&executionRunId=eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee`,
        headers: { authorization: "Bearer candidate-verifier-readonly-capability-fixture" } });
      expect(wrongRun.statusCode).toBe(409);
      expect(wrongRun.json()).not.toHaveProperty("candidateIntegrityApprovedRuntimeV1");
    } finally { clock.mockRestore(); await app.close(); }
  });
  it("product POST authenticates the exact device proof and returns no-store producer receipt, rejecting raw bytes", async () => {
    const f = makeCandidateIntegrityFixture(); const clock = vi.spyOn(Date, "now").mockReturnValue(f.now);
    const capability = { sessionId: ids.sessionId, workspaceId: ids.workspaceId, repositoryId: ids.repositoryId,
      deviceId: ids.deviceId, authorityRevision: f.facts.authorityRevision, activeGoalRef: "candidate-goal", scope: ["readonly_filesystem"] };
    const app = buildCloudApp({ providerStore: {} as any, deviceStore: {} as any,
      controlPlaneStore: { introspectCapability: vi.fn(async () => capability) } as any,
      goalBindingPrisma: f.prisma,
      writerLeaseCustody: { listEvents: vi.fn(async () => [f.state.audit.metadata]) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }), candidateIntegrityApprovedRuntime: f.approved });
    try {
      const post = { method: "POST" as const, url: `/v1/goals/${ids.goalId}/candidate-integrity-evidence`, payload: f.envelope };
      const priorApprovalDigest = candidateIntegrityRuntimeApprovalDigestV1({ ...f.approved, approvalRef: "previous-approval-same-bytes" });
      const badSignature = await app.inject({ ...post, payload: { ...f.envelope, signature: Buffer.alloc(64).toString("base64url") },
        headers: { "if-match": `"${priorApprovalDigest}"` } });
      expect(badSignature.statusCode).toBe(401);
      const stale = await app.inject({ ...post, headers: { "if-match": `"${priorApprovalDigest}"` } });
      expect(stale.statusCode).toBe(412);
      expect(stale.json()).toEqual({ error: "CANDIDATE_INTEGRITY_RUNTIME_APPROVAL_CHANGED" });
      expect(f.state.evidence).toHaveLength(0);
      expect(f.state.nonces).toHaveLength(0);
      const response = await app.inject({ ...post, headers: { "if-match": `"${candidateIntegrityRuntimeApprovalDigestV1(f.approved)}"` } });
      expect(response.statusCode).toBe(201); expect(response.headers["cache-control"]).toBe("no-store");
      const receipt = response.json();
      expect(receipt).toMatchObject({ evidenceClass: "CANDIDATE_INTEGRITY", candidateContentDigest: f.facts.candidateContentDigest });
      expect(f.state.evidence).toHaveLength(1);
      expect(f.state.verifications).toHaveLength(1);
      expect(f.state.edges).toHaveLength(1);
      const legacyReplay = await app.inject(post);
      expect(legacyReplay.statusCode).toBe(201);
      expect(legacyReplay.json()).toEqual(receipt);

      // Recreate the Cloud app/route composition after POST. The shared fixture
      // persistence seam proves the reader does not depend on producer-instance
      // memory; it is not a real PostgreSQL process-restart test.
      clock.mockReturnValue(f.now + 1);
      const readbackApp = buildCloudApp({ providerStore: {} as any, deviceStore: {} as any,
        controlPlaneStore: { introspectCapability: vi.fn(async () => capability) } as any,
        goalBindingPrisma: f.prisma,
        writerLeaseCustody: { listEvents: vi.fn(async () => [f.state.audit.metadata]) } as any,
        resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }), candidateIntegrityApprovedRuntime: f.approved });
      try {
        const readback = await readbackApp.inject({ method: "GET",
          url: `/v1/control-capabilities/goal-repo-bindings/current/${ids.sessionId}/candidate-verifier?jobId=${f.facts.jobId}&executionRunId=${f.facts.executionRunId}`,
          headers: { authorization: "Bearer candidate-verifier-readonly-capability-fixture" } });
        expect(readback.statusCode).toBe(200);
        expect(readback.headers["cache-control"]).toBe("no-store");
        const projected = readback.json();
        expect(projected.candidateIntegrityApprovedRuntimeV1).toMatchObject({
          state: "APPROVED",
          approvalDigest: receipt.approvalDigest,
        });
        expect(projected.reusableCandidateIntegrityEvidence).toHaveLength(1);
        expect(projected.reusableCandidateIntegrityEvidence[0]).toMatchObject({
          evidenceId: receipt.evidenceId,
          obligationId: f.facts.obligationId,
          candidateContentDigest: f.facts.candidateContentDigest,
          verifierId: f.facts.verifierId,
          freshnessExpiresAt: new Date(Date.parse(f.facts.completedAt) + 300_000).toISOString(),
        });
        expect(projected.candidateIntegrityRunEvidenceReadbackV1).toMatchObject({
          state: "PROVEN_COMPLETE",
          scope: { goalVersionId: f.facts.goalVersionId, jobId: f.facts.jobId, executionRunId: f.facts.executionRunId },
          producerCompletion: "NOT_PROVEN",
          attemptAttribution: "NOT_PROVEN",
        });
        expect(projected.candidateIntegrityRunEvidenceReadbackV1.evidence[0]).toMatchObject({
          evidenceId: receipt.evidenceId,
          cloudAcceptedAt: new Date(f.state.evidence[0].observedAt).toISOString(),
          terminalProofDigest: f.facts.terminalProofDigest,
          applicability: "REUSABLE",
          attemptAttribution: "NOT_PROVEN",
        });
        expect(projected.postWriteGoalCoverageReadbackV1.scope).toMatchObject({
          goalVersionId: f.facts.goalVersionId,
          jobId: f.facts.jobId,
          executionRunId: f.facts.executionRunId,
        });
        expect(projected.postWriteGoalCoverageReadbackV1.state).toBe("PROJECTED");
        expect(projected.postWriteGoalDagReevaluationV1).toMatchObject({
          executionAuthority: "NONE",
          scope: { goalVersionId: f.facts.goalVersionId, jobId: f.facts.jobId, executionRunId: f.facts.executionRunId },
        });

        const wrongJob = await readbackApp.inject({ method: "GET",
          url: `/v1/control-capabilities/goal-repo-bindings/current/${ids.sessionId}/candidate-verifier?jobId=ffffffff-ffff-4fff-8fff-ffffffffffff&executionRunId=${f.facts.executionRunId}`,
          headers: { authorization: "Bearer candidate-verifier-readonly-capability-fixture" } });
        expect(wrongJob.statusCode).toBe(409);
        const wrongRun = await readbackApp.inject({ method: "GET",
          url: `/v1/control-capabilities/goal-repo-bindings/current/${ids.sessionId}/candidate-verifier?jobId=${f.facts.jobId}&executionRunId=ffffffff-ffff-4fff-8fff-ffffffffffff`,
          headers: { authorization: "Bearer candidate-verifier-readonly-capability-fixture" } });
        expect(wrongRun.statusCode).toBe(409);

        const boundGoalVersionId = f.state.job.goalVersionId;
        f.state.job.goalVersionId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
        try {
          const wrongGoalVersion = await readbackApp.inject({ method: "GET",
            url: `/v1/control-capabilities/goal-repo-bindings/current/${ids.sessionId}/candidate-verifier?jobId=${f.facts.jobId}&executionRunId=${f.facts.executionRunId}`,
            headers: { authorization: "Bearer candidate-verifier-readonly-capability-fixture" } });
          expect(wrongGoalVersion.statusCode).toBe(409);
        } finally {
          f.state.job.goalVersionId = boundGoalVersionId;
        }
      } finally { await readbackApp.close(); }
      const invalid = await app.inject({ method: "POST", url: `/v1/goals/${ids.goalId}/candidate-integrity-evidence`, payload: { ...f.envelope, binaryPatch: "raw-bytes-canary" } });
      expect(invalid.statusCode).toBe(400); expect(f.state.evidence).toHaveLength(1);
    } finally { clock.mockRestore(); await app.close(); }
  });
});
