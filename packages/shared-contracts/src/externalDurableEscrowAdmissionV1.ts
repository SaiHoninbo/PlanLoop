import type { AcceptedCandidateEscrowFileManifest } from "./candidateEscrow.js";

export const EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_SCHEMA_VERSION = 1 as const;
export const EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_PURPOSE = "EXTERNAL_DURABLE_ESCROW_ADMISSION" as const;

/** Identity scope for the exact accepted candidate whose bytes are admitted. */
export interface ExternalDurableEscrowAdmissionV1Scope {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  repositoryId: string;
  jobId: string;
  executionRunId: string;
  writerLeaseId: string;
  writerEpoch: number;
  writerFencingToken: number;
  terminalProofDigest: string;
  custodyRevision: number;
  baselineCommit: string;
}

export interface ExternalDurableEscrowAdmissionV1Candidate {
  candidateContentDigest: string;
  acceptedEscrowDigest: string;
  acceptedDiffSha256: string;
  changedPathsDigest: string;
  files: readonly AcceptedCandidateEscrowFileManifest[];
}

/**
 * Provider-neutral facts collected around one write and a later independent read.
 * These facts are evidence input, not an authority decision and contain no booleans
 * that a Desktop caller can use to self-approve durability.
 */
export interface ExternalDurableEscrowAdmissionV1Evidence {
  schemaVersion: typeof EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_SCHEMA_VERSION;
  purpose: typeof EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_PURPOSE;
  scope: ExternalDurableEscrowAdmissionV1Scope;
  candidate: ExternalDurableEscrowAdmissionV1Candidate;
  object: {
    providerId: string;
    providerAccountScopeDigest: string;
    objectIdentityDigest: string;
    objectVersion: string;
    objectBytesSha256: string;
  };
  writeAcknowledgement: {
    receiptDigest: string;
    objectIdentityDigest: string;
    objectVersion: string;
    objectBytesSha256: string;
    acknowledgedAt: string;
  };
  independentReadback: {
    readbackDigest: string;
    objectIdentityDigest: string;
    objectVersion: string;
    objectBytesSha256: string;
    manifestDigest: string;
    candidateContentDigest: string;
    acceptedDiffSha256: string;
    changedPathsDigest: string;
    files: readonly AcceptedCandidateEscrowFileManifest[];
    observedAt: string;
  };
  durabilityProvenance: {
    authorityId: string;
    evidenceDigest: string;
    immutabilityMode: "CONTENT_ADDRESSED" | "VERSIONED_IMMUTABLE";
    retainUntil: string;
  };
}

export interface ExternalDurableEscrowAdmissionV1Expected {
  scope: ExternalDurableEscrowAdmissionV1Scope;
  candidate: ExternalDurableEscrowAdmissionV1Candidate;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA256 = /^[a-f0-9]{64}$/iu;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const OPAQUE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/u;
const PATH = /^[^\u0000-\u001f\u007f\\]+$/u;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;

function invalid(field: string): never {
  throw new Error(`EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_INVALID:${field}`);
}

function record(value: unknown, field: string, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field);
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || Object.keys(result).some(key => !keys.includes(key))) invalid(`${field}.keys`);
  return result;
}

function text(value: unknown, field: string, pattern: RegExp, max = 512): string {
  if (typeof value !== "string" || value.length < 1 || value.length > max || value !== value.trim() || !pattern.test(value)) return invalid(field);
  return value;
}

function digest(value: unknown, field: string): string {
  return text(value, field, SHA256, 64).toLowerCase();
}

function date(value: unknown, field: string): { value: string; milliseconds: number } {
  const normalized = text(value, field, RFC3339, 64);
  const milliseconds = Date.parse(normalized);
  if (!Number.isFinite(milliseconds)) return invalid(field);
  return { value: normalized, milliseconds };
}

function fileIdentities(value: unknown, field: string): AcceptedCandidateEscrowFileManifest[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2_048) return invalid(field);
  const files = value.map((item, index) => {
    const row = record(item, `${field}[${index}]`, ["path", "sha256", "byteLength"]);
    const path = text(row.path, `${field}[${index}].path`, PATH, 512);
    if (new TextEncoder().encode(path).length > 512
      || path.startsWith("/") || path.includes("//") || path.normalize("NFC") !== path
      || path.split("/").some(part => part.length === 0 || part === "." || part === "..")) return invalid(`${field}[${index}].path`);
    if (typeof row.byteLength !== "number" || !Number.isSafeInteger(row.byteLength) || row.byteLength < 0) return invalid(`${field}[${index}].byteLength`);
    return { path, sha256: digest(row.sha256, `${field}[${index}].sha256`), byteLength: row.byteLength };
  });
  const paths = files.map(file => file.path);
  if (new Set(paths).size !== paths.length) return invalid(`${field}.duplicate_path`);
  const sorted = paths.slice().sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));
  if (JSON.stringify(paths) !== JSON.stringify(sorted)) return invalid(`${field}.order`);
  return files;
}

function parseScope(value: unknown): ExternalDurableEscrowAdmissionV1Scope {
  const row = record(value, "scope", [
    "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryBindingId", "repositoryId",
    "jobId", "executionRunId", "writerLeaseId", "writerEpoch", "writerFencingToken", "terminalProofDigest", "custodyRevision", "baselineCommit",
  ]);
  const uuid = (field: string) => text(row[field], `scope.${field}`, UUID, 64).toLowerCase();
  if (typeof row.custodyRevision !== "number" || !Number.isSafeInteger(row.custodyRevision) || row.custodyRevision < 1) invalid("scope.custodyRevision");
  if (typeof row.writerEpoch !== "number" || !Number.isSafeInteger(row.writerEpoch) || row.writerEpoch < 1) invalid("scope.writerEpoch");
  if (typeof row.writerFencingToken !== "number" || !Number.isSafeInteger(row.writerFencingToken) || row.writerFencingToken < 1) invalid("scope.writerFencingToken");
  return {
    organizationId: uuid("organizationId"), workspaceId: uuid("workspaceId"), goalId: uuid("goalId"),
    goalVersionId: uuid("goalVersionId"), repositoryBindingId: uuid("repositoryBindingId"), repositoryId: uuid("repositoryId"),
    jobId: uuid("jobId"), executionRunId: uuid("executionRunId"),
    writerLeaseId: text(row.writerLeaseId, "scope.writerLeaseId", OPAQUE, 128),
    writerEpoch: row.writerEpoch,
    writerFencingToken: row.writerFencingToken,
    terminalProofDigest: digest(row.terminalProofDigest, "scope.terminalProofDigest"),
    custodyRevision: row.custodyRevision,
    baselineCommit: text(row.baselineCommit, "scope.baselineCommit", COMMIT, 64).toLowerCase(),
  };
}

function parseCandidate(value: unknown): ExternalDurableEscrowAdmissionV1Candidate {
  const row = record(value, "candidate", ["candidateContentDigest", "acceptedEscrowDigest", "acceptedDiffSha256", "changedPathsDigest", "files"]);
  return {
    candidateContentDigest: digest(row.candidateContentDigest, "candidate.candidateContentDigest"),
    acceptedEscrowDigest: digest(row.acceptedEscrowDigest, "candidate.acceptedEscrowDigest"),
    acceptedDiffSha256: digest(row.acceptedDiffSha256, "candidate.acceptedDiffSha256"),
    changedPathsDigest: digest(row.changedPathsDigest, "candidate.changedPathsDigest"),
    files: fileIdentities(row.files, "candidate.files"),
  };
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Strict parser for provider-neutral write/readback evidence. */
export function parseExternalDurableEscrowAdmissionV1(value: unknown): ExternalDurableEscrowAdmissionV1Evidence {
  const root = record(value, "evidence", ["schemaVersion", "purpose", "scope", "candidate", "object", "writeAcknowledgement", "independentReadback", "durabilityProvenance"]);
  if (root.schemaVersion !== EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_SCHEMA_VERSION
    || root.purpose !== EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_PURPOSE) return invalid("version_or_purpose");
  const object = record(root.object, "object", ["providerId", "providerAccountScopeDigest", "objectIdentityDigest", "objectVersion", "objectBytesSha256"]);
  const write = record(root.writeAcknowledgement, "writeAcknowledgement", ["receiptDigest", "objectIdentityDigest", "objectVersion", "objectBytesSha256", "acknowledgedAt"]);
  const read = record(root.independentReadback, "independentReadback", ["readbackDigest", "objectIdentityDigest", "objectVersion", "objectBytesSha256", "manifestDigest", "candidateContentDigest", "acceptedDiffSha256", "changedPathsDigest", "files", "observedAt"]);
  const provenance = record(root.durabilityProvenance, "durabilityProvenance", ["authorityId", "evidenceDigest", "immutabilityMode", "retainUntil"]);
  const evidence: ExternalDurableEscrowAdmissionV1Evidence = {
    schemaVersion: EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_SCHEMA_VERSION,
    purpose: EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_PURPOSE,
    scope: parseScope(root.scope),
    candidate: parseCandidate(root.candidate),
    object: {
      providerId: text(object.providerId, "object.providerId", OPAQUE, 128),
      providerAccountScopeDigest: digest(object.providerAccountScopeDigest, "object.providerAccountScopeDigest"),
      objectIdentityDigest: digest(object.objectIdentityDigest, "object.objectIdentityDigest"),
      objectVersion: text(object.objectVersion, "object.objectVersion", OPAQUE, 256),
      objectBytesSha256: digest(object.objectBytesSha256, "object.objectBytesSha256"),
    },
    writeAcknowledgement: {
      receiptDigest: digest(write.receiptDigest, "writeAcknowledgement.receiptDigest"),
      objectIdentityDigest: digest(write.objectIdentityDigest, "writeAcknowledgement.objectIdentityDigest"),
      objectVersion: text(write.objectVersion, "writeAcknowledgement.objectVersion", OPAQUE, 256),
      objectBytesSha256: digest(write.objectBytesSha256, "writeAcknowledgement.objectBytesSha256"),
      acknowledgedAt: date(write.acknowledgedAt, "writeAcknowledgement.acknowledgedAt").value,
    },
    independentReadback: {
      readbackDigest: digest(read.readbackDigest, "independentReadback.readbackDigest"),
      objectIdentityDigest: digest(read.objectIdentityDigest, "independentReadback.objectIdentityDigest"),
      objectVersion: text(read.objectVersion, "independentReadback.objectVersion", OPAQUE, 256),
      objectBytesSha256: digest(read.objectBytesSha256, "independentReadback.objectBytesSha256"),
      manifestDigest: digest(read.manifestDigest, "independentReadback.manifestDigest"),
      candidateContentDigest: digest(read.candidateContentDigest, "independentReadback.candidateContentDigest"),
      acceptedDiffSha256: digest(read.acceptedDiffSha256, "independentReadback.acceptedDiffSha256"),
      changedPathsDigest: digest(read.changedPathsDigest, "independentReadback.changedPathsDigest"),
      files: fileIdentities(read.files, "independentReadback.files"),
      observedAt: date(read.observedAt, "independentReadback.observedAt").value,
    },
    durabilityProvenance: {
      authorityId: text(provenance.authorityId, "durabilityProvenance.authorityId", OPAQUE, 256),
      evidenceDigest: digest(provenance.evidenceDigest, "durabilityProvenance.evidenceDigest"),
      immutabilityMode: provenance.immutabilityMode === "CONTENT_ADDRESSED" || provenance.immutabilityMode === "VERSIONED_IMMUTABLE"
        ? provenance.immutabilityMode
        : invalid("durabilityProvenance.immutabilityMode"),
      retainUntil: date(provenance.retainUntil, "durabilityProvenance.retainUntil").value,
    },
  };
  const ackAt = Date.parse(evidence.writeAcknowledgement.acknowledgedAt);
  const readAt = Date.parse(evidence.independentReadback.observedAt);
  if (readAt < ackAt) invalid("independentReadback.must_follow_write_acknowledgement");
  if (evidence.writeAcknowledgement.objectIdentityDigest !== evidence.object.objectIdentityDigest
    || evidence.independentReadback.objectIdentityDigest !== evidence.object.objectIdentityDigest
    || evidence.writeAcknowledgement.objectVersion !== evidence.object.objectVersion
    || evidence.independentReadback.objectVersion !== evidence.object.objectVersion
    || evidence.writeAcknowledgement.objectBytesSha256 !== evidence.object.objectBytesSha256
    || evidence.independentReadback.objectBytesSha256 !== evidence.object.objectBytesSha256) invalid("object_write_readback_mismatch");
  if (evidence.independentReadback.manifestDigest !== evidence.candidate.acceptedEscrowDigest
    || evidence.independentReadback.candidateContentDigest !== evidence.candidate.candidateContentDigest
    || evidence.independentReadback.acceptedDiffSha256 !== evidence.candidate.acceptedDiffSha256
    || evidence.independentReadback.changedPathsDigest !== evidence.candidate.changedPathsDigest
    || !sameJson(evidence.independentReadback.files, evidence.candidate.files)) invalid("candidate_readback_mismatch");
  return evidence;
}

/**
 * Verifies exact scope and candidate binding plus evidence consistency.
 * This is not a provider-authentication routine and MUST NOT itself set a
 * durable proof bit. Cloud must authenticate the configured provider authority,
 * perform the independent object readback, recompute Candidate Content Identity
 * V1, and only then derive its authoritative proof projection.
 */
export function assertExternalDurableEscrowAdmissionV1Matches(
  value: unknown,
  expected: ExternalDurableEscrowAdmissionV1Expected,
  now = Date.now(),
): ExternalDurableEscrowAdmissionV1Evidence {
  const evidence = parseExternalDurableEscrowAdmissionV1(value);
  if (!Number.isFinite(now) || Date.parse(evidence.durabilityProvenance.retainUntil) <= now) invalid("durability_provenance_expired");
  if (Date.parse(evidence.writeAcknowledgement.acknowledgedAt) > now
    || Date.parse(evidence.independentReadback.observedAt) > now) invalid("evidence.from_future");
  if (!sameJson(evidence.scope, expected.scope) || !sameJson(evidence.candidate, expected.candidate)) invalid("expected_binding_mismatch");
  return evidence;
}
