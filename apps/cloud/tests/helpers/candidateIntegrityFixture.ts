import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  canonicalGoalVersionBytes, canonicalCandidateIntegrityEvidenceV1Bytes, CANDIDATE_INTEGRITY_VERIFIER_V1,
  type CandidateIntegrityEvidenceFactsV1, type CandidateIntegrityApprovedRuntimeV1,
} from "@planloop/shared-contracts";
import { makeEvidenceAttestationPrisma, evidenceIds as ids, evidenceTestTime } from "./evidenceDependencyAttestationFixture.js";

export { ids };
export function makeCandidateIntegrityFixture() {
  const base = makeEvidenceAttestationPrisma();
  const state = base.state;
  const now = Date.parse(evidenceTestTime) + 2000;
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  state.device.publicKeyPem = publicKey.export({ format: "pem", type: "spki" }).toString();
  state.device.desktopLeaseExpiresAt = new Date(now + 600_000);
  state.claims[0].scope = { kind: "CANDIDATE_INTEGRITY_V1" };
  const contract = state.version.contractPayload;
  contract.acceptanceClaims[0].scope = structuredClone(state.claims[0].scope);
  contract.proofObligations[0] = { obligationId: "obligation-1", claimId: "claim-1", acceptableEvidenceClasses: ["CANDIDATE_INTEGRITY"],
    freshnessRequirement: { required: true }, independenceRequirement: { required: false }, completenessRequirement: { required: true, kind: "CANDIDATE_INTEGRITY_V1" } };
  contract.verificationPolicy = { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{ obligationId: "obligation-1", verification: {
    ...CANDIDATE_INTEGRITY_VERIFIER_V1, typedParameters: { timeoutMs: 2000 }, expectedResult: { status: "PASS" }, freeFormCommand: false,
  } }] } };
  state.version.contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex");
  const jobId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", executionRunId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const terminal = { jobId, executionRunId, deviceId: ids.deviceId, repositoryId: ids.repositoryId, repositoryBindingId: ids.bindingId,
    status: "COMPLETED", finalHead: state.binding.inheritedHead, terminalProofDigest: "b".repeat(64), changedPathsDigest: "d".repeat(64), candidateContentDigest: "c".repeat(64) };
  state.job = { id: jobId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, goalVersionId: ids.goalVersionId,
    repositoryId: ids.repositoryId, repositoryBindingId: ids.bindingId, targetDeviceId: ids.deviceId, executionRunId, writerLeaseId: "candidate-lease", status: "COMPLETED", terminalResult: terminal };
  state.audit = { id: "terminal-audit", organizationId: ids.organizationId, resourceType: "WRITER_LEASE", resourceId: ids.bindingId,
    action: "WRITER_LEASE_TERMINAL_RECORDED", actorUserId: null, createdAt: new Date(evidenceTestTime), metadata: {
      schemaVersion: 6, action: "WRITER_LEASE_TERMINAL_RECORDED", organizationId: ids.organizationId, workspaceId: ids.workspaceId, repositoryBindingId: ids.bindingId,
      lease: { contractVersion: 1, messageType: "writer.lease", leaseId: "candidate-lease", ownerId: ids.deviceId, repositoryBindingId: ids.bindingId,
        executionRunId, scopeDigest: "a".repeat(64), expectedHead: terminal.finalHead, allowedRelativePaths: ["Sources"], epoch: 2, fencingToken: 3,
        issuedAt: "2026-10-03T23:00:00.000Z", expiresAt: "2026-10-04T00:30:00.000Z", renewBy: "2026-10-04T00:20:00.000Z" },
      currentEpoch: 2, currentFencingToken: 3, occurredAt: evidenceTestTime, recovery: null,
      terminal: { terminalProofDigest: terminal.terminalProofDigest, canonicalHead: terminal.finalHead, changedPathsDigest: terminal.changedPathsDigest,
        candidateContentDigest: terminal.candidateContentDigest, executionStatus: "completed", terminalAt: evidenceTestTime, testSummary: null, buildSummary: null },
    } };
  state.nonces = [];
  const approved: CandidateIntegrityApprovedRuntimeV1 = { schemaVersion: 1, approvalRef: "product-fixed-runtime-fixture", qemuExecutableSha256: "1".repeat(64), qemuDependencyManifestSha256: "2".repeat(64), guestKernelSha256: "3".repeat(64), guestInitrdSha256: "4".repeat(64) };
  const facts: CandidateIntegrityEvidenceFactsV1 = {
    organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, membershipId: ids.membershipId, deviceId: ids.deviceId,
    goalId: ids.goalId, goalVersionId: ids.goalVersionId, repositoryId: ids.repositoryId, repositoryBindingId: ids.bindingId, authorityRevision: 7,
    jobId, executionRunId, writerLeaseId: "candidate-lease", writerEpoch: 2, writerFencingToken: 3, baselineCommit: terminal.finalHead,
    terminalProofDigest: terminal.terminalProofDigest, changedPathsDigest: terminal.changedPathsDigest, candidateContentDigest: terminal.candidateContentDigest,
    contractDigest: state.version.contractDigest, obligationId: "obligation-1", claimId: "claim-1", ...CANDIDATE_INTEGRITY_VERIFIER_V1,
    executionResult: "PASS", exitStatus: 0, startedAt: evidenceTestTime, completedAt: new Date(now - 1000).toISOString(),
    runtimeIdentity: { qemuExecutableSha256: approved.qemuExecutableSha256, qemuDependencyManifestSha256: approved.qemuDependencyManifestSha256,
      guestKernelSha256: approved.guestKernelSha256, guestInitrdSha256: approved.guestInitrdSha256, verificationInputDigest: "5".repeat(64), candidateTreeSha256: "6".repeat(64), candidateMountMode: "ro", scratchMountMode: "rw" },
    requestId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", nonce: "candidate_nonce_0001", issuedAt: new Date(now).toISOString(),
  };
  const envelopeFor = (f: CandidateIntegrityEvidenceFactsV1 = facts) => ({ schemaVersion: 1 as const, purpose: "CANDIDATE_INTEGRITY_EVIDENCE_V1" as const, facts: f,
    signature: sign(null, canonicalCandidateIntegrityEvidenceV1Bytes(f), privateKey).toString("base64url") });
  const matches = (row: any, where: any) => row && Object.entries(where ?? {}).every(([key, value]: [string, any]) => value && typeof value === "object" && "in" in value ? value.in.includes(row[key]) : row[key] === value);
  const overrides: any = {
    $queryRaw: async () => [], engineeringExecutionJob: { findUnique: async ({ where }: any) => matches(state.job, where) ? state.job : null },
    auditEvent: { findMany: async () => [state.audit] },
    authoritySnapshotNonce: { findUnique: async ({ where }: any) => state.nonces.find((row: any) => matches(row, where.deviceId_nonce)) ?? null,
      create: async ({ data }: any) => { state.nonces.push(structuredClone(data)); return data; } },
    evidenceItem: { ...base.evidenceItem, findUnique: async ({ where }: any) => state.evidence.find((row: any) => matches(row, where)) ?? null },
    verification: { ...base.verification, findUnique: async ({ where }: any) => state.verifications.find((row: any) => matches(row, where)) ?? null },
    claimEvidenceEdge: { ...base.claimEvidenceEdge, findUnique: async ({ where }: any) => state.edges.find((row: any) => matches(row, where)) ?? null,
      create: async ({ data }: any) => { state.edges.push(structuredClone(data)); return data; } },
  };
  const prisma: any = { ...base, ...overrides, $transaction: (callback: any, options: any) => base.$transaction((tx: any) => callback(Object.assign(tx, overrides)), options) };
  return { prisma, state, now, facts, approved, envelopeFor, envelope: envelopeFor(), overrides,
    readInput: { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, sessionId: ids.sessionId,
      actorMembershipId: ids.membershipId, goalVersionId: ids.goalVersionId, jobId, executionRunId, candidateIntegrityApprovedRuntime: approved, now } };
}
