import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  admitCandidateIntegrityObligationV1, canonicalCandidateIntegrityEvidenceV1Bytes, candidateIntegrityEvidenceRequestDigestV1,
  parseCandidateIntegrityEvidenceEnvelopeV1, parseCandidateIntegrityEvidenceFactsV1, parseCandidateIntegrityApprovedRuntimeV1,
  parseCandidateIntegrityRunEvidenceReadbackV1,
} from "../src/candidateIntegrityEvidenceV1.js";
const golden = JSON.parse(readFileSync(new URL("../fixtures/candidate-integrity-evidence-v1.json", import.meta.url), "utf8"));
function policy() {
  return {
    claim: { claimId: "candidate", proposition: "Integrity, not functional correctness", scope: { kind: "CANDIDATE_INTEGRITY_V1" }, applicability: "APPLICABLE", required: true, criticality: "REQUIRED" },
    obligation: { obligationId: "integrity", claimId: "candidate", acceptableEvidenceClasses: ["CANDIDATE_INTEGRITY"], completenessRequirement: { required: true, kind: "CANDIDATE_INTEGRITY_V1" }, independenceRequirement: { required: false }, freshnessRequirement: { required: true } },
    verifier: { verifierId: golden.facts.verifierId, verifierVersion: golden.facts.verifierVersion, verifierPolicyVersion: golden.facts.verifierPolicyVersion, typedParameters: { timeoutMs: 2000 }, expectedResult: { status: "PASS" }, freeFormCommand: false as const },
  };
}
describe("candidate integrity evidence semantic boundary and canonical proof", () => {
  it("matches the shared Unicode byte-level golden vector exactly", () => {
    const facts = parseCandidateIntegrityEvidenceFactsV1(golden.facts);
    expect(Buffer.from(canonicalCandidateIntegrityEvidenceV1Bytes(facts)).toString("base64")).toBe(golden.canonicalBytesBase64);
    expect(candidateIntegrityEvidenceRequestDigestV1(facts)).toBe(golden.requestDigest);
  });
  it("admits only the explicit fixed integrity policy", () => { const p = policy(); expect(() => admitCandidateIntegrityObligationV1(p.claim as any, p.obligation, p.verifier)).not.toThrow(); });
  it.each([
    ["functional scope", (p: any) => p.claim.scope = { kind: "LOGIN_FUNCTIONAL" }],
    ["generic TEST", (p: any) => p.obligation.acceptableEvidenceClasses = ["TEST"]],
    ["mixed classes", (p: any) => p.obligation.acceptableEvidenceClasses.push("TEST")],
    ["independence laundering", (p: any) => p.obligation.independenceRequirement.required = true],
    ["wrong claim", (p: any) => p.obligation.claimId = "other"],
    ["inapplicable", (p: any) => p.claim.applicability = "NOT_APPLICABLE"],
    ["incomplete policy", (p: any) => p.obligation.completenessRequirement.required = false],
    ["prose policy", (p: any) => p.obligation.completenessRequirement = "complete"],
    ["arbitrary executable", (p: any) => p.verifier.typedParameters.qemuExecutablePath = "/tmp/evil"],
    ["unknown tuple", (p: any) => p.verifier.verifierVersion = "1.0.0"],
    ["free command", (p: any) => p.verifier.freeFormCommand = true],
  ])("rejects %s", (_label, mutate) => { const p = policy(); mutate(p); expect(() => admitCandidateIntegrityObligationV1(p.claim as any, p.obligation, p.verifier)).toThrow(); });
  it.each([
    ["raw bytes", (p: any) => p.binaryPatch = "canary"],
    ["host path", (p: any) => p.runtimeIdentity.qemuExecutablePath = "/tmp/private"],
    ["client authority flag", (p: any) => p.independent = true],
    ["invalid nonce type", (p: any) => p.nonce = 12345678],
    ["unsafe fencing", (p: any) => p.writerFencingToken = Number.MAX_SAFE_INTEGER + 1],
    ["boolean revision", (p: any) => p.authorityRevision = true],
    ["nonzero exit", (p: any) => p.exitStatus = 1],
    ["FAIL", (p: any) => p.executionResult = "FAIL"],
    ["rw candidate", (p: any) => p.runtimeIdentity.candidateMountMode = "rw"],
    ["readonly scratch", (p: any) => p.runtimeIdentity.scratchMountMode = "ro"],
    ["invalid scalar", (p: any) => p.claimId = "\ud800"],
    ["U+0085 boundary", (p: any) => p.claimId = "\u0085claim"],
    ["U+FEFF boundary", (p: any) => p.claimId = "\uFEFFclaim"],
    ["overlong identity", (p: any) => p.claimId = "🧪".repeat(65)],
    ["reversed time", (p: any) => p.completedAt = "2026-10-03T00:00:00.000Z"],
  ])("rejects proof %s", (_label, mutate) => { const p = structuredClone(golden.facts); mutate(p); expect(() => parseCandidateIntegrityEvidenceFactsV1(p)).toThrow(); });
  it("rejects padded/noncanonical signatures and envelope additions", () => {
    const envelope = { schemaVersion: 1, purpose: "CANDIDATE_INTEGRITY_EVIDENCE_V1", facts: golden.facts, signature: Buffer.alloc(64).toString("base64url") };
    expect(parseCandidateIntegrityEvidenceEnvelopeV1(envelope).facts).toEqual(golden.facts);
    expect(() => parseCandidateIntegrityEvidenceEnvelopeV1({ ...envelope, signature: envelope.signature + "==" })).toThrow();
    expect(() => parseCandidateIntegrityEvidenceEnvelopeV1({ ...envelope, fresh: true })).toThrow();
  });
  it("server runtime approval accepts identities only, never executable paths", () => {
    const runtime = { schemaVersion: 1, approvalRef: "product-runtime-fixture-v1", ...Object.fromEntries(Object.entries(golden.facts.runtimeIdentity).filter(([key]) => ["qemuExecutableSha256", "qemuDependencyManifestSha256", "guestKernelSha256", "guestInitrdSha256"].includes(key))) };
    expect(parseCandidateIntegrityApprovedRuntimeV1(runtime).approvalRef).toBe("product-runtime-fixture-v1");
    expect(() => parseCandidateIntegrityApprovedRuntimeV1({ ...runtime, qemuExecutablePath: "/tmp/evil" })).toThrow();
  });

  it("parses a complete exact Run readback without promoting producer completion or Attempt attribution", () => {
    const run = {
      schemaVersion: 1,
      state: "PROVEN_COMPLETE",
      scope: {
        organizationId: golden.facts.organizationId,
        workspaceId: golden.facts.workspaceId,
        sessionId: golden.facts.sessionId,
        goalId: golden.facts.goalId,
        goalVersionId: golden.facts.goalVersionId,
        repositoryId: golden.facts.repositoryId,
        repositoryBindingId: golden.facts.repositoryBindingId,
        authorityRevision: golden.facts.authorityRevision,
        jobId: golden.facts.jobId,
        executionRunId: golden.facts.executionRunId,
      },
      readbackAt: "2026-10-04T00:00:05.000Z",
      sourceSnapshotDigest: "a".repeat(64),
      candidateIntegrityEvidenceCount: 1,
      matchingRunEvidenceCount: 1,
      producerCompletion: "NOT_PROVEN",
      attemptAttribution: "NOT_PROVEN",
      evidence: [{
        evidenceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        requestId: golden.facts.requestId,
        laneId: `verifier:${golden.facts.obligationId}`,
        obligationId: golden.facts.obligationId,
        claimId: golden.facts.claimId,
        verifierId: golden.facts.verifierId,
        verifierVersion: golden.facts.verifierVersion,
        verifierPolicyVersion: golden.facts.verifierPolicyVersion,
        candidateContentDigest: golden.facts.candidateContentDigest,
        terminalProofDigest: golden.facts.terminalProofDigest,
        payloadDigest: golden.requestDigest,
        eventStartedAt: golden.facts.startedAt,
        eventCompletedAt: golden.facts.completedAt,
        cloudAcceptedAt: "2026-10-04T00:00:03.000Z",
        readbackAt: "2026-10-04T00:00:04.000Z",
        sourceRef: `CandidateIntegrityProof:${golden.requestDigest}`,
        freshnessExpiresAt: "2026-10-04T00:05:02.000Z",
        applicability: "REUSABLE",
        applicabilityReasons: ["DECLARED_DEPENDENCIES_MATCH"],
        applicabilityDigest: "b".repeat(64),
        attemptAttribution: "NOT_PROVEN",
      }],
    };
    const parsed = parseCandidateIntegrityRunEvidenceReadbackV1(run);
    expect(parsed.state).toBe("PROVEN_COMPLETE");
    expect(parsed.evidence[0].laneId).toBe(`verifier:${golden.facts.obligationId}`);
    expect(parsed.evidence[0].terminalProofDigest).toBe(golden.facts.terminalProofDigest);
    expect(parsed.producerCompletion).toBe("NOT_PROVEN");
    expect(parsed.attemptAttribution).toBe("NOT_PROVEN");
    const legacyReadback = {
      ...run,
      evidence: run.evidence.map(({ terminalProofDigest: _terminalProofDigest, ...item }) => item),
    };
    expect(parseCandidateIntegrityRunEvidenceReadbackV1(legacyReadback).evidence[0]).not.toHaveProperty("terminalProofDigest");
    expect(() => parseCandidateIntegrityRunEvidenceReadbackV1({
      ...run,
      evidence: [{ ...run.evidence[0], terminalProofDigest: "invalid" }],
    })).toThrow();
  });

  it("rejects incomplete, mismatched, or causally overclaimed Run snapshots", () => {
    const base = {
      schemaVersion: 1,
      state: "PROVEN_COMPLETE",
      scope: {
        organizationId: golden.facts.organizationId, workspaceId: golden.facts.workspaceId, sessionId: golden.facts.sessionId,
        goalId: golden.facts.goalId, goalVersionId: golden.facts.goalVersionId, repositoryId: golden.facts.repositoryId,
        repositoryBindingId: golden.facts.repositoryBindingId, authorityRevision: golden.facts.authorityRevision,
        jobId: golden.facts.jobId, executionRunId: golden.facts.executionRunId,
      },
      readbackAt: "2026-10-04T00:00:05.000Z", sourceSnapshotDigest: "a".repeat(64),
      candidateIntegrityEvidenceCount: 0, matchingRunEvidenceCount: 0,
      producerCompletion: "NOT_PROVEN", attemptAttribution: "NOT_PROVEN", evidence: [],
    };
    expect(() => parseCandidateIntegrityRunEvidenceReadbackV1({ ...base, sourceSnapshotDigest: null })).toThrow();
    expect(() => parseCandidateIntegrityRunEvidenceReadbackV1({ ...base, attemptAttribution: "PROVEN" })).toThrow();
    expect(() => parseCandidateIntegrityRunEvidenceReadbackV1({ ...base, matchingRunEvidenceCount: 1 })).toThrow();
  });
});
