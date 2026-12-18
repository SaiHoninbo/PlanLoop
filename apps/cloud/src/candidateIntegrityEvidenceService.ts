import { createHash, createPublicKey, verify } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  CANDIDATE_INTEGRITY_BINDING_FIELDS_V1, CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1, CANDIDATE_INTEGRITY_EVIDENCE_PURPOSE_V1,
  CANDIDATE_INTEGRITY_VERIFIER_V1, ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY,
  admitCandidateIntegrityObligationV1, canonicalCandidateIntegrityEvidenceV1Bytes, canonicalJson,
  candidateIntegrityEvidenceRequestDigestV1, candidateIntegrityRuntimeApprovalDigestV1,
  createEngineeringEvidenceDependencyAttestationV1, parseCandidateIntegrityApprovedRuntimeV1,
  parseCandidateIntegrityEvidenceEnvelopeV1, parseEngineeringEvidenceDependencyAttestationV1,
  evaluateEngineeringEvidenceApplicability,
  type CandidateIntegrityApprovedRuntimeV1, type CandidateIntegrityEvidenceEnvelopeV1,
  type CandidateIntegrityEvidenceFactsV1,
  type EngineeringEvidenceApplicability,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { readCandidateVerifierAuthorityInTransaction } from "./candidateVerifierAuthorityService.js";
import { withWriterLeaseScopeLockInTransaction, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";

const MAX_AGE_MS = 5 * 60_000;
const PRODUCER = "planloop.cloud.candidate-integrity.v1";
const sha = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function reject(code: string, status = 409): never { throw new CloudDomainError(code, "candidate integrity proof was not admitted", status); }
function identityId(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Exact existing authority join; the proof supplies observations, not permissions. */
async function validateBinding(tx: any, ledger: WriterLeaseCustodyStore, facts: CandidateIntegrityEvidenceFactsV1) {
  const authority = await readCandidateVerifierAuthorityInTransaction(tx, ledger, facts);
  if (authority.contractSchemaVersion !== 2
    || CANDIDATE_INTEGRITY_BINDING_FIELDS_V1.some(key => facts[key] !== authority[key as keyof typeof authority])) reject("CANDIDATE_INTEGRITY_AUTHORITY_MISMATCH");
  const version = await tx.goalVersion.findUnique({ where: { id: facts.goalVersionId } });
  const payload = version.contractPayload;
  const obligation = payload.proofObligations?.find((value: any) => value.obligationId === facts.obligationId);
  const claim = payload.acceptanceClaims?.find((value: any) => value.claimId === facts.claimId);
  const binding = authority.verificationCriteria.find(value => value.criterionId === facts.obligationId);
  if (!claim || !obligation || !binding || obligation.claimId !== facts.claimId) reject("CANDIDATE_INTEGRITY_SEMANTIC_SCOPE_REJECTED");
  try { admitCandidateIntegrityObligationV1(claim, obligation, binding.verification); }
  catch { reject("CANDIDATE_INTEGRITY_SEMANTIC_SCOPE_REJECTED"); }
  const graphClaims = await tx.claim.findMany({ where: { organizationId: facts.organizationId, workspaceId: facts.workspaceId, goalId: facts.goalId, claimKey: facts.claimId } });
  if (graphClaims.length !== 1 || ["proposition", "scope", "required", "criticality", "applicability"].some(key => canonicalJson(graphClaims[0][key]) !== canonicalJson(claim[key]))) reject("CANDIDATE_INTEGRITY_CLAIM_MISMATCH");
  return { authority, claim: graphClaims[0], timeoutMs: Number(binding.verification.typedParameters.timeoutMs) };
}

function validateRuntime(facts: CandidateIntegrityEvidenceFactsV1, approved: CandidateIntegrityApprovedRuntimeV1) {
  for (const key of ["qemuExecutableSha256", "qemuDependencyManifestSha256", "guestKernelSha256", "guestInitrdSha256"] as const) {
    if (approved[key] !== facts.runtimeIdentity[key]) reject("CANDIDATE_INTEGRITY_RUNTIME_NOT_APPROVED");
  }
}
function dependencies(facts: CandidateIntegrityEvidenceFactsV1, approvalDigest: string, expiresAt: string) {
  return {
    goalVersionId: facts.goalVersionId, repositoryBindingId: facts.repositoryBindingId,
    authorityRevision: facts.authorityRevision, deviceId: facts.deviceId, runtime: approvalDigest,
    observedAt: facts.completedAt, expiresAt,
  };
}
function attestation(facts: CandidateIntegrityEvidenceFactsV1, evidenceId: string, payloadDigest: string, approvalDigest: string, observedAt: string, expiresAt: string) {
  return createEngineeringEvidenceDependencyAttestationV1({
    organizationId: facts.organizationId, workspaceId: facts.workspaceId, goalId: facts.goalId,
    evidenceId, payloadDigest, producerId: PRODUCER, observedAt,
    sourceRevision: `${facts.jobId}:${facts.executionRunId}:${facts.writerLeaseId}:${facts.writerEpoch}:${facts.writerFencingToken}`,
    sourceDigest: sha({ candidateContentDigest: facts.candidateContentDigest, terminalProofDigest: facts.terminalProofDigest, contractDigest: facts.contractDigest, approvalDigest }),
    dependencies: dependencies(facts, approvalDigest, expiresAt),
    dependencySources: {
      goalVersionId: { kind: "CLOUD_GOAL_AUTHORITY", sourceRef: `GoalVersion:${facts.goalVersionId}` },
      repositoryBindingId: { kind: "CLOUD_REPOSITORY_BINDING", sourceRef: `GoalRepoBinding:${facts.repositoryBindingId}` },
      authorityRevision: { kind: "CLOUD_CONTROL_PLANE", sourceRef: `ControlSession:${facts.sessionId}` },
      deviceId: { kind: "VERIFIED_SESSION_BINDING", sourceRef: `Device:${facts.deviceId}` },
      runtime: { kind: "MANAGED_RUNTIME_OWNER", sourceRef: `ApprovedCandidateIntegrityRuntime:${approvalDigest}` },
      observedAt: { kind: "DESKTOP_ATTESTED_OBSERVATION", sourceRef: `CandidateIntegrityProof:${payloadDigest}` },
      expiresAt: { kind: "EVIDENCE_PRODUCER", sourceRef: `${PRODUCER}:freshness-v1` },
    },
  });
}

function verifyDeviceSignature(envelope: CandidateIntegrityEvidenceEnvelopeV1, publicKeyPem: string) {
  try {
    const key = createPublicKey(publicKeyPem), signature = Buffer.from(envelope.signature, "base64url");
    if (key.asymmetricKeyType !== "ed25519" || !verify(null, Buffer.from(canonicalCandidateIntegrityEvidenceV1Bytes(envelope.facts)), key, signature)) reject("INVALID_DEVICE_PROOF", 401);
  } catch (error) { if (error instanceof CloudDomainError) throw error; reject("INVALID_DEVICE_PROOF", 401); }
}
function receiptFor(facts: CandidateIntegrityEvidenceFactsV1, evidenceId: string, claimId: string, approvalDigest: string, observedAt: string, expiresAt: string) {
  return {
    schemaVersion: 1, purpose: CANDIDATE_INTEGRITY_EVIDENCE_PURPOSE_V1, evidenceClass: CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1,
    producerId: PRODUCER, requestId: facts.requestId, requestDigest: candidateIntegrityEvidenceRequestDigestV1(facts),
    evidenceId, verificationId: identityId(`${evidenceId}:verification`), graphClaimId: claimId,
    obligationId: facts.obligationId, claimId: facts.claimId, candidateContentDigest: facts.candidateContentDigest,
    approvalDigest, observedAt, freshnessExpiresAt: expiresAt,
  };
}
function scopeFor(facts: CandidateIntegrityEvidenceFactsV1) {
  return { kind: "CANDIDATE_INTEGRITY_V1", goalVersionId: facts.goalVersionId, repositoryBindingId: facts.repositoryBindingId,
    jobId: facts.jobId, executionRunId: facts.executionRunId, obligationId: facts.obligationId, claimId: facts.claimId,
    candidateContentDigest: facts.candidateContentDigest };
}
/** Reserved producer records cannot be impersonated by a generic Evidence row,
 * including during an exact retry. Check the entire correlation, not a caller receipt. */
async function validateStored(tx: any, row: any, envelope: CandidateIntegrityEvidenceEnvelopeV1, approved: CandidateIntegrityApprovedRuntimeV1, claimId: string) {
  const facts = envelope.facts, approvalDigest = candidateIntegrityRuntimeApprovalDigestV1(approved);
  const observedAt = new Date(row.observedAt).toISOString(), expiresAt = new Date(row.freshnessExpiresAt).toISOString();
  const evidenceId = identityId(`${facts.organizationId}:${facts.workspaceId}:${facts.goalId}:${facts.deviceId}:${facts.requestId}`);
  const receipt = receiptFor(facts, evidenceId, claimId, approvalDigest, observedAt, expiresAt);
  const expectedAttestation = attestation(facts, evidenceId, receipt.requestDigest, approvalDigest, observedAt, expiresAt);
  const expectedProvenance = { kind: CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1, producerId: PRODUCER, proof: envelope,
    approvedRuntime: approved, approvalDigest, receipt, [ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY]: expectedAttestation };
  if (row.id !== evidenceId || row.organizationId !== facts.organizationId || row.workspaceId !== facts.workspaceId || row.goalId !== facts.goalId
    || row.evidenceClass !== CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1 || row.payloadDigest !== receipt.requestDigest
    || canonicalJson(row.provenance) !== canonicalJson(expectedProvenance) || canonicalJson(row.scope) !== canonicalJson(scopeFor(facts))
    || row.sourceRef !== `CandidateIntegrityProof:${receipt.requestDigest}` || canonicalJson(row.artifactRefs) !== "[]"
    || Date.parse(observedAt) < Date.parse(facts.issuedAt) || Date.parse(observedAt) >= Date.parse(expiresAt)
    || Date.parse(expiresAt) !== Date.parse(facts.completedAt) + MAX_AGE_MS) reject("CANDIDATE_INTEGRITY_REQUEST_CONFLICT");
  const verification = await tx.verification.findUnique({ where: { id: receipt.verificationId } });
  const edge = await tx.claimEvidenceEdge.findUnique({ where: { id: identityId(`${evidenceId}:edge`) } });
  if (!verification || verification.organizationId !== facts.organizationId || verification.workspaceId !== facts.workspaceId || verification.goalId !== facts.goalId
    || verification.claimId !== claimId || verification.independent !== false || verification.complete !== true || verification.fresh !== true
    || verification.epistemicState !== "SUPPORTED" || verification.classificationReason !== "NONE" || verification.sourceV1State !== null
    || verification.verifierId !== CANDIDATE_INTEGRITY_VERIFIER_V1.verifierId || verification.verifierVersion !== CANDIDATE_INTEGRITY_VERIFIER_V1.verifierVersion
    || new Date(verification.evaluatedAt).toISOString() !== observedAt
    || canonicalJson(verification.evidenceItemIds) !== canonicalJson([evidenceId]) || canonicalJson(verification.obligationIds) !== canonicalJson([facts.obligationId])
    || !edge || edge.organizationId !== facts.organizationId || edge.workspaceId !== facts.workspaceId || edge.goalId !== facts.goalId
    || edge.claimId !== claimId || edge.evidenceItemId !== evidenceId || edge.relation !== "SUPPORTS") reject("CANDIDATE_INTEGRITY_RECEIPT_INCOMPLETE");
  return { receipt, attestation: expectedAttestation };
}

/** Atomic, restart-stable creation in existing tables. Nonce and proof receipt
 * commit with Evidence + Verification + edge; ambiguity retries the same body. */
export async function recordCandidateIntegrityEvidence(prisma: PrismaClient, input: {
  envelope: CandidateIntegrityEvidenceEnvelopeV1;
  approvedRuntime?: CandidateIntegrityApprovedRuntimeV1 | null;
  expectedApprovalDigest?: string;
  now?: number;
}) {
  if (!input.approvedRuntime) reject("CANDIDATE_INTEGRITY_RUNTIME_NOT_CONFIGURED", 503);
  const approved = parseCandidateIntegrityApprovedRuntimeV1(input.approvedRuntime);
  const approvalDigest = candidateIntegrityRuntimeApprovalDigestV1(approved);
  const envelope = parseCandidateIntegrityEvidenceEnvelopeV1(input.envelope), facts = envelope.facts;
  const requestDigest = candidateIntegrityEvidenceRequestDigestV1(facts);
  const evidenceId = identityId(`${facts.organizationId}:${facts.workspaceId}:${facts.goalId}:${facts.deviceId}:${facts.requestId}`);
  return prisma.$transaction(raw => withWriterLeaseScopeLockInTransaction(raw, facts, async ledger => {
    const tx = raw as any;
    const { authority, claim, timeoutMs } = await validateBinding(tx, ledger, facts);
    const device = await tx.device.findUnique({ where: { id: facts.deviceId } });
    if (!device || device.status !== "ACTIVE" || device.membershipId !== facts.membershipId
      || device.organizationId !== facts.organizationId || device.workspaceId !== facts.workspaceId) reject("CANDIDATE_INTEGRITY_DEVICE_LEASE_REQUIRED", 403);
    const leaseExpiresAt = new Date(device.desktopLeaseExpiresAt ?? "").getTime();
    const requireCurrentDeviceLease = (now: number) => {
      if (!Number.isFinite(now) || !Number.isFinite(leaseExpiresAt) || leaseExpiresAt <= now) {
        reject("CANDIDATE_INTEGRITY_DEVICE_LEASE_REQUIRED", 403);
      }
    };
    requireCurrentDeviceLease(input.now ?? Date.now());
    verifyDeviceSignature(envelope, device.publicKeyPem);
    if (input.expectedApprovalDigest !== undefined && input.expectedApprovalDigest !== approvalDigest) {
      reject("CANDIDATE_INTEGRITY_RUNTIME_APPROVAL_CHANGED", 412);
    }
    validateRuntime(facts, approved);
    const existing = await tx.evidenceItem.findUnique({ where: { id: evidenceId } });
    if (existing) {
      const { receipt } = await validateStored(tx, existing, envelope, approved, claim.id);
      requireCurrentDeviceLease(input.now ?? Date.now());
      return receipt;
    }
    const requireFreshProof = (now: number) => {
      if (Date.parse(facts.issuedAt) > now || now - Date.parse(facts.issuedAt) > MAX_AGE_MS
        || now - Date.parse(facts.completedAt) >= MAX_AGE_MS
        // Runner timestamps include preparation/cleanup; process timeout is separate.
        || Date.parse(facts.completedAt) - Date.parse(facts.startedAt) > timeoutMs + 60_000) reject("STALE_DEVICE_PROOF", 401);
    };
    requireFreshProof(input.now ?? Date.now());
    const nonce = await tx.authoritySnapshotNonce.findUnique({ where: { deviceId_nonce: { deviceId: facts.deviceId, nonce: facts.nonce } } });
    const now = input.now ?? Date.now();
    requireCurrentDeviceLease(now);
    requireFreshProof(now);
    if (nonce) reject("CANDIDATE_INTEGRITY_NONCE_REPLAY", 401);
    const observedAt = new Date(now).toISOString(), expiresAt = new Date(Date.parse(facts.completedAt) + MAX_AGE_MS).toISOString();
    const verificationId = identityId(`${evidenceId}:verification`), edgeId = identityId(`${evidenceId}:edge`);
    const receipt = receiptFor(facts, evidenceId, claim.id, approvalDigest, observedAt, expiresAt);
    const dependencyAttestation = attestation(facts, evidenceId, requestDigest, approvalDigest, observedAt, expiresAt);
    await tx.authoritySnapshotNonce.create({ data: { deviceId: facts.deviceId, sessionId: facts.sessionId, nonce: facts.nonce,
      requestId: facts.requestId, runId: facts.executionRunId, purpose: envelope.purpose, expectedAuthorityRevision: authority.authorityRevision,
      issuedAt: new Date(facts.issuedAt), retentionExpiresAt: new Date(now + 15 * 60_000) } });
    await tx.evidenceItem.create({ data: {
      id: evidenceId, organizationId: facts.organizationId, workspaceId: facts.workspaceId, goalId: facts.goalId,
      evidenceClass: CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1, payloadDigest: requestDigest, observedAt: new Date(observedAt), freshnessExpiresAt: new Date(expiresAt),
      provenance: { kind: CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1, producerId: PRODUCER, proof: envelope, approvedRuntime: approved, approvalDigest, receipt,
        [ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY]: dependencyAttestation },
      scope: scopeFor(facts), sourceRef: `CandidateIntegrityProof:${requestDigest}`, artifactRefs: [],
    } });
    await tx.verification.create({ data: { id: verificationId, organizationId: facts.organizationId, workspaceId: facts.workspaceId,
      goalId: facts.goalId, claimId: claim.id, epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null,
      evidenceItemIds: [evidenceId], evaluatedAt: new Date(observedAt), verifierId: CANDIDATE_INTEGRITY_VERIFIER_V1.verifierId,
      verifierVersion: CANDIDATE_INTEGRITY_VERIFIER_V1.verifierVersion,
      // Process isolation is not independent epistemic verification.
      independent: false, complete: true, fresh: true, obligationIds: [facts.obligationId] } });
    await tx.claimEvidenceEdge.create({ data: { id: edgeId, organizationId: facts.organizationId, workspaceId: facts.workspaceId,
      goalId: facts.goalId, claimId: claim.id, evidenceItemId: evidenceId, relation: "SUPPORTS" } });
    await tx.claim.update({ where: { id: claim.id }, data: { epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null } });
    const updated = await tx.goal.updateMany({ where: { id: facts.goalId, organizationId: facts.organizationId, workspaceId: facts.workspaceId, status: "ACTIVE" }, data: { semanticRevision: { increment: 1 } } });
    if (updated.count !== 1) reject("CANDIDATE_INTEGRITY_GOAL_CHANGED");
    return receipt;
  }), { isolationLevel: "Serializable" });
}

/** Producer dispatch for goal-graph readback. Valid JSON alone never attests.
 * Fresh authority and exact candidate/runtime binding precede REUSABLE. */
export async function readCandidateIntegrityEvidenceApplicability(tx: any, input: {
  row: any; sessionId?: string; jobId?: string; executionRunId?: string; organizationId: string; workspaceId: string; goalId: string;
  context: { goalVersionId: string; repositoryBindingId: string } | null;
  approvedRuntime?: CandidateIntegrityApprovedRuntimeV1 | null; now: number;
}) {
  const unavailable = (reason: string, applicability: EngineeringEvidenceApplicability = "NOT_PROVEN") => {
    const core = { applicability, reasons: [reason] };
    return { evidenceId: input.row.id, attestation: null, ...core, contentDigest: sha(core) };
  };
  try {
    if (!input.context || !input.sessionId || !input.approvedRuntime || !input.jobId || !input.executionRunId) return unavailable("CANDIDATE_INTEGRITY_CURRENT_AUTHORITY_REQUIRED");
    const { row } = input, provenance = row.provenance;
    const envelope = parseCandidateIntegrityEvidenceEnvelopeV1(provenance.proof), facts = envelope.facts;
    const requestDigest = candidateIntegrityEvidenceRequestDigestV1(facts);
    const approved = parseCandidateIntegrityApprovedRuntimeV1(input.approvedRuntime), approvalDigest = candidateIntegrityRuntimeApprovalDigestV1(approved);
    if (row.evidenceClass !== CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1 || provenance.kind !== CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1 || provenance.producerId !== PRODUCER
      || facts.sessionId !== input.sessionId || facts.jobId !== input.jobId || facts.executionRunId !== input.executionRunId
      || facts.organizationId !== input.organizationId || facts.workspaceId !== input.workspaceId || facts.goalId !== input.goalId
      || row.organizationId !== input.organizationId || row.workspaceId !== input.workspaceId || row.goalId !== input.goalId
      || row.payloadDigest !== requestDigest || provenance.approvalDigest !== approvalDigest
      || canonicalJson(provenance.approvedRuntime) !== canonicalJson(approved)) return unavailable("CANDIDATE_INTEGRITY_PRODUCER_PROOF_INVALID");
    if (facts.goalVersionId !== input.context.goalVersionId || facts.repositoryBindingId !== input.context.repositoryBindingId) return unavailable("CANDIDATE_INTEGRITY_BINDING_CHANGED", "INAPPLICABLE");
    const expiresAt = new Date(row.freshnessExpiresAt).toISOString(), observedAt = new Date(row.observedAt).toISOString();
    const expected = attestation(facts, row.id, requestDigest, approvalDigest, observedAt, expiresAt);
    const parsed = parseEngineeringEvidenceDependencyAttestationV1(provenance[ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY]);
    if (canonicalJson(expected) !== canonicalJson(parsed) || Date.parse(observedAt) > input.now
      || Date.parse(expiresAt) !== Date.parse(facts.completedAt) + MAX_AGE_MS) return unavailable("CANDIDATE_INTEGRITY_ATTESTATION_INVALID");
    validateRuntime(facts, approved);
    // Existing ledger reader is transaction-backed through the scope lock.
    return await withWriterLeaseScopeLockInTransaction(tx, facts, async store => {
      const { authority, claim } = await validateBinding(tx, store, facts);
      const device = await tx.device.findUnique({ where: { id: facts.deviceId } });
      if (!device?.publicKeyPem) return unavailable("CANDIDATE_INTEGRITY_DEVICE_PROOF_KEY_UNAVAILABLE");
      verifyDeviceSignature(envelope, device.publicKeyPem);
      await validateStored(tx, row, envelope, approved, claim.id);
      // Validate the signed producer row before classifying its freshness. A
      // stale timestamp must not allow a tampered historical proof to appear
      // as a verified stale event in Run readback.
      if (Date.parse(expiresAt) <= input.now) return unavailable("CANDIDATE_INTEGRITY_EVIDENCE_EXPIRED", "STALE");
      if (!device.desktopLeaseExpiresAt || new Date(device.desktopLeaseExpiresAt).getTime() <= input.now) return unavailable("CANDIDATE_INTEGRITY_DEVICE_LEASE_REQUIRED");
      const applicability = evaluateEngineeringEvidenceApplicability({ evidence: parsed.dependencies,
        current: { goalVersionId: authority.goalVersionId, repositoryBindingId: authority.repositoryBindingId,
          authorityRevision: authority.authorityRevision, deviceId: authority.deviceId, runtime: approvalDigest }, now: input.now });
      return { evidenceId: row.id, attestation: parsed, ...applicability };
    });
  } catch { return unavailable("CANDIDATE_INTEGRITY_PRODUCER_PROOF_NOT_PROVEN"); }
}
