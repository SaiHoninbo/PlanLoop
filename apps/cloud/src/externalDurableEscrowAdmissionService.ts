import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  assertExternalDurableEscrowAdmissionV1Matches,
  canonicalContractBytes,
  verifyAcceptedCandidateEscrowManifestV2,
  type ExternalDurableEscrowAdmissionV1Expected,
  type ExternalDurableEscrowAdmissionV1Evidence,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { readAcceptedCandidateEscrowAuthority } from "./acceptedCandidateEscrowAuthorityService.js";
import { readWriterLeaseCustody, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Record<string, any>;
type Row = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DIGEST = /^[a-f0-9]{64}$/iu;

/**
 * A server-configured provider adapter. It must authenticate its configured
 * provider authority, independently read the exact immutable object, hash the
 * returned bytes, and recompute Candidate Content Identity V1 from those bytes.
 * This adapter is never accepted from an HTTP request and raw bytes are not
 * returned to or stored by this service.
 */
export interface ExternalDurableEscrowProviderVerifier {
  verifyIndependentReadback(input: {
    evidence: unknown;
    expected: ExternalDurableEscrowAdmissionV1Expected;
    now: Date;
  }): Promise<{
    evidence: unknown;
    objectByteLength: number;
    recomputedCandidateContentDigest: string;
  }>;
}

export interface ComposeExternalDurableEscrowAdmissionInput {
  organizationId: string;
  workspaceId: string;
  jobId: string;
  executionRunId: string;
  evidence: unknown;
  idempotencyKey: string;
  actorUserId: string;
  now?: Date;
}

export interface ExternalDurableEscrowAdmissionReadback {
  schemaVersion: 1;
  purpose: "EXTERNAL_DURABLE_ESCROW_ADMISSION";
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  repositoryId: string;
  deviceId: string;
  jobId: string;
  executionRunId: string;
  writerLeaseId: string;
  writerEpoch: number;
  writerFencingToken: number;
  terminalProofDigest: string;
  custodyRevision: number;
  baselineCommit: string;
  candidateContentDigest: string;
  acceptedDiffSha256: string;
  changedPathsDigest: string;
  acceptedEscrowDigest: string;
  manifestDigest: string;
  files: readonly { path: string; sha256: string; byteLength: number }[];
  providerAccountScopeDigest: string;
  objectIdentityDigest: string;
  objectVersionDigest: string;
  writeAcknowledgementDigest: string;
  writeObjectBytesDigest: string;
  independentReadbackDigest: string;
  readbackObjectBytesDigest: string;
  durabilityProvenanceDigest: string;
  verifiedAt: string;
  durableEscrowProven: true;
}

function reject(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function isRecord(value: unknown): value is Row {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalDigest(domain: string, entries: readonly (readonly [string, string])[]): string {
  return sha256(canonicalContractBytes(domain, entries));
}

function canonicalEntries(value: Record<string, unknown>): [string, string][] {
  return Object.keys(value).sort().map((key) => [key, String(value[key])] as [string, string]);
}

function iso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(value as string | number);
  if (!Number.isFinite(date.getTime())) reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_INTEGRITY_FAILURE", `${field} is invalid`, 500);
  return date.toISOString();
}

function requiredDigest(value: unknown, field: string): string {
  if (typeof value !== "string" || !DIGEST.test(value)) reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_INVALID", `${field} must be SHA-256`, 400);
  return value.toLowerCase();
}

function requestDigest(fields: Record<string, unknown>): string {
  // Verification time is a server observation, not part of the replayed
  // provider facts. Excluding it keeps an exact idempotent replay stable.
  const { verifiedAt: _verifiedAt, ...requestFields } = fields;
  return canonicalDigest("EXTERNAL_DURABLE_ESCROW_ADMISSION_RECORD_V1", canonicalEntries(requestFields));
}

function acknowledgementDigest(evidence: ExternalDurableEscrowAdmissionV1Evidence): string {
  return canonicalDigest("EXTERNAL_DURABLE_ESCROW_WRITE_ACKNOWLEDGEMENT_V1", [
    ["receipt_digest", evidence.writeAcknowledgement.receiptDigest],
    ["object_identity_digest", evidence.writeAcknowledgement.objectIdentityDigest],
    ["object_version", evidence.writeAcknowledgement.objectVersion],
    ["object_bytes_sha256", evidence.writeAcknowledgement.objectBytesSha256],
    ["acknowledged_at", evidence.writeAcknowledgement.acknowledgedAt],
  ]);
}

function retentionPolicyDigest(evidence: ExternalDurableEscrowAdmissionV1Evidence): string {
  return canonicalDigest("EXTERNAL_DURABLE_ESCROW_RETENTION_POLICY_V1", [
    ["immutability_mode", evidence.durabilityProvenance.immutabilityMode],
    ["retain_until", evidence.durabilityProvenance.retainUntil],
  ]);
}

function durabilityProvenanceDigest(evidence: ExternalDurableEscrowAdmissionV1Evidence, retentionDigest: string): string {
  return canonicalDigest("EXTERNAL_DURABLE_ESCROW_DURABILITY_PROVENANCE_V1", [
    ["authority_id", evidence.durabilityProvenance.authorityId],
    ["evidence_digest", evidence.durabilityProvenance.evidenceDigest],
    ["retention_policy_digest", retentionDigest],
  ]);
}

function persistedDigestFields(row: Row): Record<string, unknown> {
  return {
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    goalId: row.goalId,
    goalVersionId: row.goalVersionId,
    repositoryBindingId: row.repositoryBindingId,
    repositoryId: row.repositoryId,
    deviceId: row.deviceId,
    jobId: row.jobId,
    executionRunId: row.executionRunId,
    acceptedCandidateEscrowAuthorityId: row.acceptedCandidateEscrowAuthorityId,
    writerLeaseId: row.writerLeaseId,
    writerEpoch: row.writerEpoch,
    writerFencingToken: row.writerFencingToken,
    terminalProofDigest: row.terminalProofDigest,
    candidateContentDigest: row.candidateContentDigest,
    custodyRevision: row.custodyRevision,
    baselineCommit: row.baselineCommit,
    acceptedEscrowDigest: row.acceptedEscrowDigest,
    acceptedDiffSha256: row.acceptedDiffSha256,
    changedPathsDigest: row.changedPathsDigest,
    providerKind: row.providerKind,
    providerAuthorityDigest: row.providerAuthorityDigest,
    objectIdentityDigest: row.objectIdentityDigest,
    objectVersion: row.objectVersion,
    objectByteLength: String(row.objectByteLength),
    objectContentDigest: row.objectContentDigest,
    writeAcknowledgementDigest: row.writeAcknowledgementDigest,
    writeAcknowledgedAt: iso(row.writeAcknowledgedAt, "writeAcknowledgedAt"),
    readbackContentDigest: row.readbackContentDigest,
    independentReadbackDigest: row.independentReadbackDigest,
    readbackObservedAt: iso(row.readbackObservedAt, "readbackObservedAt"),
    durabilityProvenanceDigest: row.durabilityProvenanceDigest,
    retentionPolicyDigest: row.retentionPolicyDigest,
    durableEscrowProven: row.durableEscrowProven,
    idempotencyKey: row.idempotencyKey,
    verifiedAt: iso(row.verifiedAt, "verifiedAt"),
  };
}

function validatePersistedRow(row: Row, authority: Row): void {
  const fields: Array<[unknown, unknown]> = [
    [row.acceptedCandidateEscrowAuthorityId, authority.id],
    [row.organizationId, authority.organizationId], [row.workspaceId, authority.workspaceId],
    [row.goalId, authority.goalId], [row.goalVersionId, authority.goalVersionId],
    [row.repositoryBindingId, authority.repositoryBindingId], [row.repositoryId, authority.repositoryId],
    [row.deviceId, authority.deviceId], [row.jobId, authority.jobId], [row.executionRunId, authority.executionRunId],
    [row.terminalProofDigest, authority.terminalProofDigest], [row.candidateContentDigest, authority.candidateContentDigest],
    [row.custodyRevision, authority.custodyRevision], [row.baselineCommit, authority.baselineCommit],
    [row.acceptedEscrowDigest, authority.acceptedEscrowDigest], [row.acceptedDiffSha256, authority.acceptedDiffSha256],
    [row.changedPathsDigest, authority.changedPathsDigest], [row.durableEscrowProven, true],
    [row.objectContentDigest, row.readbackContentDigest],
  ];
  if (fields.some(([left, right]) => left !== right)
    || !DIGEST.test(String(row.requestDigest))
    || requestDigest(persistedDigestFields(row)) !== String(row.requestDigest).toLowerCase()) {
    reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_INTEGRITY_FAILURE", "persisted external admission does not match its accepted candidate authority", 500);
  }
}

function readback(row: Row, authority: Row): ExternalDurableEscrowAdmissionReadback {
  validatePersistedRow(row, authority);
  let manifest: Row;
  try { manifest = verifyAcceptedCandidateEscrowManifestV2(authority.manifest) as unknown as Row; }
  catch { reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_INTEGRITY_FAILURE", "accepted candidate manifest failed canonical verification", 500); }
  return {
    schemaVersion: 1,
    purpose: "EXTERNAL_DURABLE_ESCROW_ADMISSION",
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    goalId: row.goalId,
    goalVersionId: row.goalVersionId,
    repositoryBindingId: row.repositoryBindingId,
    repositoryId: row.repositoryId,
    deviceId: row.deviceId,
    jobId: row.jobId,
    executionRunId: row.executionRunId,
    writerLeaseId: row.writerLeaseId,
    writerEpoch: row.writerEpoch,
    writerFencingToken: row.writerFencingToken,
    terminalProofDigest: row.terminalProofDigest,
    custodyRevision: row.custodyRevision,
    baselineCommit: row.baselineCommit,
    candidateContentDigest: row.candidateContentDigest,
    acceptedDiffSha256: row.acceptedDiffSha256,
    changedPathsDigest: row.changedPathsDigest,
    acceptedEscrowDigest: row.acceptedEscrowDigest,
    manifestDigest: row.acceptedEscrowDigest,
    files: manifest.files as ExternalDurableEscrowAdmissionReadback["files"],
    providerAccountScopeDigest: row.providerAuthorityDigest,
    objectIdentityDigest: row.objectIdentityDigest,
    objectVersionDigest: sha256(new TextEncoder().encode(row.objectVersion)),
    writeAcknowledgementDigest: row.writeAcknowledgementDigest,
    writeObjectBytesDigest: row.objectContentDigest,
    independentReadbackDigest: row.independentReadbackDigest,
    readbackObjectBytesDigest: row.readbackContentDigest,
    durabilityProvenanceDigest: row.durabilityProvenanceDigest,
    verifiedAt: iso(row.verifiedAt, "verifiedAt"),
    durableEscrowProven: true,
  };
}

async function resolveExpected(
  prisma: PrismaClient,
  input: Pick<ComposeExternalDurableEscrowAdmissionInput, "organizationId" | "workspaceId" | "jobId" | "executionRunId">,
  writerLeaseCustody: WriterLeaseCustodyStore,
): Promise<{ authority: Row; expected: ExternalDurableEscrowAdmissionV1Expected }> {
  const authority = await readAcceptedCandidateEscrowAuthority(prisma, input);
  if (!authority) reject("ACCEPTED_ESCROW_AUTHORITY_REQUIRED", "the exact accepted candidate escrow authority is missing", 409);
  if (authority.durableEscrowProven !== false) reject("ACCEPTED_ESCROW_AUTHORITY_INVALID", "the accepted candidate authority must retain its non-durable classification", 409);

  const job = await (prisma as Db).engineeringExecutionJob.findFirst({
    where: { id: input.jobId, organizationId: input.organizationId, workspaceId: input.workspaceId },
  });
  const rawTerminalResult = job?.terminalResult;
  if (!isRecord(rawTerminalResult)) reject("EXTERNAL_DURABLE_ESCROW_TERMINAL_BINDING_MISMATCH", "the persisted terminal execution is invalid", 409);
  const terminal = rawTerminalResult as Row;
  if (!job || job.status !== "COMPLETED" || job.executionRunId !== input.executionRunId
    || job.goalId !== authority.goalId || job.goalVersionId !== authority.goalVersionId
    || job.repositoryBindingId !== authority.repositoryBindingId || job.repositoryId !== authority.repositoryId
    || job.targetDeviceId !== authority.deviceId || !terminal
    || terminal.jobId !== job.id || terminal.executionRunId !== input.executionRunId
    || terminal.terminalProofDigest !== authority.terminalProofDigest
    || terminal.candidateContentDigest !== authority.candidateContentDigest
    || terminal.changedPathsDigest !== authority.changedPathsDigest) {
    reject("EXTERNAL_DURABLE_ESCROW_TERMINAL_BINDING_MISMATCH", "the persisted terminal execution does not match accepted escrow authority", 409);
  }

  const events = await writerLeaseCustody.listEvents({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: authority.repositoryBindingId,
  });
  const matchingTerminals = events.filter((event) => event.action === "WRITER_LEASE_TERMINAL_RECORDED"
    && event.organizationId === input.organizationId
    && event.workspaceId === input.workspaceId
    && event.repositoryBindingId === authority.repositoryBindingId
    && event.lease.executionRunId === input.executionRunId
    && event.terminal?.terminalProofDigest === authority.terminalProofDigest
    && event.terminal?.candidateContentDigest === authority.candidateContentDigest
    && event.terminal?.changedPathsDigest === authority.changedPathsDigest);
  if (matchingTerminals.length !== 1) reject("EXTERNAL_DURABLE_ESCROW_WRITER_TERMINAL_REQUIRED", "one exact immutable terminal WriterLease record is required", 409);
  const writerLease = matchingTerminals[0]!.lease as unknown as Row;
  if (writerLease.leaseId !== job.writerLeaseId || writerLease.expectedHead?.toLowerCase() !== authority.baselineCommit.toLowerCase()
    || !Number.isSafeInteger(writerLease.epoch) || writerLease.epoch < 1
    || !Number.isSafeInteger(writerLease.fencingToken) || writerLease.fencingToken < 1) {
    reject("EXTERNAL_DURABLE_ESCROW_WRITER_TERMINAL_MISMATCH", "terminal WriterLease identity does not match the accepted candidate job", 409);
  }
  const currentLease = await readWriterLeaseCustody(writerLeaseCustody, {
    organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: authority.repositoryBindingId,
  });
  if (currentLease.resolutionStatus !== "ACTIVE" || currentLease.writerAuthority !== "ACTIVE"
    || currentLease.lease?.leaseId !== writerLease.leaseId
    || currentLease.lease?.epoch !== writerLease.epoch
    || currentLease.lease?.fencingToken !== writerLease.fencingToken
    || currentLease.currentEpoch !== writerLease.epoch
    || currentLease.currentFencingToken !== writerLease.fencingToken) {
    reject("EXTERNAL_DURABLE_ESCROW_WRITER_NOT_ACTIVE", "the exact terminal WriterLease must remain active through custody integration", 409);
  }

  const scope = {
    organizationId: authority.organizationId,
    workspaceId: authority.workspaceId,
    goalId: authority.goalId,
    goalVersionId: authority.goalVersionId,
    repositoryBindingId: authority.repositoryBindingId,
    repositoryId: authority.repositoryId,
    jobId: authority.jobId,
    executionRunId: authority.executionRunId,
    writerLeaseId: writerLease.leaseId,
    writerEpoch: writerLease.epoch,
    writerFencingToken: writerLease.fencingToken,
    terminalProofDigest: authority.terminalProofDigest,
    custodyRevision: authority.custodyRevision,
    baselineCommit: authority.baselineCommit,
  };
  const candidate = {
    candidateContentDigest: authority.candidateContentDigest,
    acceptedEscrowDigest: authority.acceptedEscrowDigest,
    acceptedDiffSha256: authority.acceptedDiffSha256,
    changedPathsDigest: authority.changedPathsDigest,
    // Normalize property insertion order to the shared strict parser's
    // canonical `{ path, sha256, byteLength }` projection before exact compare.
    files: authority.manifest.files.map((file: Row) => ({
      path: file.path,
      sha256: file.sha256,
      byteLength: file.byteLength,
    })),
  };
  return { authority: authority as unknown as Row, expected: { scope, candidate } };
}

function makePersistedFields(input: {
  authority: Row;
  expected: ExternalDurableEscrowAdmissionV1Expected;
  evidence: ExternalDurableEscrowAdmissionV1Evidence;
  objectByteLength: number;
  idempotencyKey: string;
  now: Date;
}): Record<string, unknown> {
  const evidence = input.evidence;
  const retentionDigest = retentionPolicyDigest(evidence);
  const durableProofDigest = durabilityProvenanceDigest(evidence, retentionDigest);
  return {
    organizationId: input.authority.organizationId,
    workspaceId: input.authority.workspaceId,
    goalId: input.authority.goalId,
    goalVersionId: input.authority.goalVersionId,
    repositoryBindingId: input.authority.repositoryBindingId,
    repositoryId: input.authority.repositoryId,
    deviceId: input.authority.deviceId,
    jobId: input.authority.jobId,
    executionRunId: input.authority.executionRunId,
    acceptedCandidateEscrowAuthorityId: input.authority.id,
    writerLeaseId: input.expected.scope.writerLeaseId,
    writerEpoch: input.expected.scope.writerEpoch,
    writerFencingToken: input.expected.scope.writerFencingToken,
    terminalProofDigest: evidence.scope.terminalProofDigest,
    candidateContentDigest: evidence.candidate.candidateContentDigest,
    custodyRevision: evidence.scope.custodyRevision,
    baselineCommit: evidence.scope.baselineCommit,
    acceptedEscrowDigest: evidence.candidate.acceptedEscrowDigest,
    acceptedDiffSha256: evidence.candidate.acceptedDiffSha256,
    changedPathsDigest: evidence.candidate.changedPathsDigest,
    providerKind: evidence.object.providerId,
    providerAuthorityDigest: evidence.object.providerAccountScopeDigest,
    objectIdentityDigest: evidence.object.objectIdentityDigest,
    objectVersion: evidence.object.objectVersion,
    objectByteLength: input.objectByteLength,
    objectContentDigest: evidence.object.objectBytesSha256,
    writeAcknowledgementDigest: acknowledgementDigest(evidence),
    writeAcknowledgedAt: new Date(evidence.writeAcknowledgement.acknowledgedAt).toISOString(),
    readbackContentDigest: evidence.independentReadback.objectBytesSha256,
    independentReadbackDigest: evidence.independentReadback.readbackDigest,
    readbackObservedAt: new Date(evidence.independentReadback.observedAt).toISOString(),
    durabilityProvenanceDigest: durableProofDigest,
    retentionPolicyDigest: retentionDigest,
    durableEscrowProven: true,
    idempotencyKey: input.idempotencyKey,
    verifiedAt: input.now.toISOString(),
  };
}

function validateComposeInput(input: ComposeExternalDurableEscrowAdmissionInput): void {
  for (const [field, value] of Object.entries({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    executionRunId: input.executionRunId,
    actorUserId: input.actorUserId,
  })) {
    if (typeof value !== "string" || !UUID.test(value)) reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_INVALID", `${field} must be a UUID`, 400);
  }
  if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.length < 1 || input.idempotencyKey.length > 256
    || input.idempotencyKey !== input.idempotencyKey.trim()) {
    reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_INVALID", "idempotencyKey must be bounded", 400);
  }
}

export async function composeExternalDurableEscrowAdmission(
  prisma: PrismaClient,
  writerLeaseCustody: WriterLeaseCustodyStore,
  providerVerifier: ExternalDurableEscrowProviderVerifier | null | undefined,
  input: ComposeExternalDurableEscrowAdmissionInput,
): Promise<ExternalDurableEscrowAdmissionReadback> {
  validateComposeInput(input);
  if (!providerVerifier) reject("EXTERNAL_DURABLE_ESCROW_PROVIDER_NOT_CONFIGURED", "Cloud has no configured external durability verifier", 503);
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_INVALID", "now is invalid", 400);
  const { authority, expected } = await resolveExpected(prisma, input, writerLeaseCustody);
  const verified = await providerVerifier.verifyIndependentReadback({ evidence: input.evidence, expected, now });
  if (!Number.isSafeInteger(verified.objectByteLength) || verified.objectByteLength < 1
    || requiredDigest(verified.recomputedCandidateContentDigest, "recomputedCandidateContentDigest") !== expected.candidate.candidateContentDigest.toLowerCase()) {
    reject("EXTERNAL_DURABLE_ESCROW_READBACK_MISMATCH", "Cloud provider readback did not reproduce the accepted candidate identity", 409);
  }
  let evidence: ExternalDurableEscrowAdmissionV1Evidence;
  try { evidence = assertExternalDurableEscrowAdmissionV1Matches(verified.evidence, expected, now.getTime()); }
  catch { reject("EXTERNAL_DURABLE_ESCROW_EVIDENCE_REJECTED", "Cloud provider verification did not return exact fresh admission evidence", 409); }
  if (evidence.object.objectBytesSha256 !== evidence.independentReadback.objectBytesSha256
    || evidence.writeAcknowledgement.objectBytesSha256 !== evidence.object.objectBytesSha256
    || evidence.writeAcknowledgement.objectIdentityDigest !== evidence.object.objectIdentityDigest
    || evidence.independentReadback.objectIdentityDigest !== evidence.object.objectIdentityDigest
    || evidence.writeAcknowledgement.objectVersion !== evidence.object.objectVersion
    || evidence.independentReadback.objectVersion !== evidence.object.objectVersion) {
    reject("EXTERNAL_DURABLE_ESCROW_READBACK_MISMATCH", "write acknowledgement and independent readback identify different object bytes", 409);
  }

  const fields = makePersistedFields({ authority, expected, evidence, objectByteLength: verified.objectByteLength, idempotencyKey: input.idempotencyKey, now });
  const digest = requestDigest(fields);
  const db = prisma as Db;
  return db.$transaction(async (tx: Tx) => {
    const existing = await tx.externalDurableEscrowAdmission.findFirst({
      where: { jobId: input.jobId, executionRunId: input.executionRunId },
    });
    if (existing) {
      if (existing.requestDigest !== digest) reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_CONFLICT", "this job/run already has a different immutable external admission", 409);
      return readback(existing, authority);
    }
    const currentAuthority = await tx.acceptedCandidateEscrowAuthority.findFirst({
      where: {
        id: authority.id,
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        jobId: input.jobId,
        executionRunId: input.executionRunId,
      },
    });
    if (!currentAuthority || currentAuthority.durableEscrowProven !== false
      || currentAuthority.candidateContentDigest !== expected.candidate.candidateContentDigest
      || currentAuthority.acceptedEscrowDigest !== expected.candidate.acceptedEscrowDigest) {
      reject("ACCEPTED_ESCROW_AUTHORITY_CHANGED", "accepted candidate authority changed during external verification", 409);
    }
    const auditEventId = randomUUID();
    const id = randomUUID();
    await tx.auditEvent.create({ data: {
      id: auditEventId,
      organizationId: authority.organizationId,
      actorUserId: input.actorUserId,
      action: "EXTERNAL_DURABLE_ESCROW_ADMISSION_VERIFIED",
      resourceType: "EXTERNAL_DURABLE_ESCROW_ADMISSION",
      resourceId: id,
      metadata: {
        schemaVersion: 1,
        requestDigest: digest,
        acceptedCandidateEscrowAuthorityId: authority.id,
        jobId: authority.jobId,
        executionRunId: authority.executionRunId,
        candidateContentDigest: authority.candidateContentDigest,
        acceptedEscrowDigest: authority.acceptedEscrowDigest,
        objectIdentityDigest: evidence.object.objectIdentityDigest,
        objectContentDigest: evidence.object.objectBytesSha256,
      },
    } });
    const created = await tx.externalDurableEscrowAdmission.create({ data: {
      id,
      ...fields,
      objectByteLength: BigInt(verified.objectByteLength),
      requestDigest: digest,
      auditEventId,
      createdAt: now,
    } });
    return readback(created, authority);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function readExternalDurableEscrowAdmission(
  prisma: PrismaClient,
  input: { organizationId: string; workspaceId: string; jobId: string; executionRunId: string },
): Promise<ExternalDurableEscrowAdmissionReadback | null> {
  for (const [field, value] of Object.entries(input)) {
    if (typeof value !== "string" || !UUID.test(value)) reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_READBACK_INVALID", `${field} must be a UUID`, 400);
  }
  const db = prisma as Db;
  const row = await db.externalDurableEscrowAdmission.findFirst({
    where: input,
  });
  if (!row) return null;
  const authority = await readAcceptedCandidateEscrowAuthority(prisma, {
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    executionRunId: input.executionRunId,
  });
  if (!authority) reject("EXTERNAL_DURABLE_ESCROW_ADMISSION_INTEGRITY_FAILURE", "the linked accepted candidate authority is missing", 500);
  return readback(row, authority as unknown as Row);
}
