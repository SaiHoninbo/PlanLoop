import { createHash } from "node:crypto";
import { canonicalBytesWithHeader, canonicalContractBytes } from "./canonical.js";
import { computePayloadDigest } from "./executionCompanionBridge.js";

export const ACCEPTED_CANDIDATE_ESCROW_SCHEMA_VERSION = 1 as const;
export const ACCEPTED_CANDIDATE_ESCROW_STATUS = "PM_ACCEPTED" as const;

const SHA256 = /^[a-f0-9]{64}$/i;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const SECRET_PATH = /(^|\/)(?:\.env(?:\..*)?|\.npmrc|\.pypirc|(?:credentials?|secrets?|private[-_]?keys?|passwords?|tokens?|cookies?|auth(?:entication|orization)?)(?:\.[^/]*)?|[^/]+\.(?:pem|key|p12|pfx))$/i;

export interface AcceptedCandidateEscrowFile {
  path: string;
  bytes: Uint8Array;
}

/** Evidence is stored as opaque bytes and only its digest is placed in the manifest. */
export interface AcceptedCandidateEscrowEvidence {
  reviewer: Uint8Array;
  verifier: Uint8Array;
  pmAcceptance: Uint8Array;
}

export interface AcceptedCandidateEscrowFileManifest {
  path: string;
  sha256: string;
  byteLength: number;
}

/** Exact candidate bytes used to derive Candidate Content Identity V1. */
export interface CandidateContentIdentityV1Input {
  baselineCommit: string;
  binaryPatch: Uint8Array;
  files: readonly AcceptedCandidateEscrowFile[];
}

export interface AcceptedCandidateEscrowManifest {
  schemaVersion: typeof ACCEPTED_CANDIDATE_ESCROW_SCHEMA_VERSION;
  status: typeof ACCEPTED_CANDIDATE_ESCROW_STATUS;
  acceptedDiffSha256: string;
  baselineCommit: string;
  changedPaths: string[];
  changedPathsDigest: string;
  files: AcceptedCandidateEscrowFileManifest[];
  reviewerEvidenceDigest: string;
  verifierEvidenceDigest: string;
  pmAcceptanceDigest: string;
  candidateIdentityPreserved: true;
  exactBytesRecovered: true;
  durableEscrowProven: boolean;
  escrowDigest: string;
}

export interface AcceptedCandidateEscrowBundle {
  manifest: AcceptedCandidateEscrowManifest;
  binaryPatch: Uint8Array;
  files: AcceptedCandidateEscrowFile[];
  evidence: AcceptedCandidateEscrowEvidence;
}

export interface AcceptedCandidateEscrowInput {
  acceptedDiffSha256: string;
  baselineCommit: string;
  changedPaths: readonly string[];
  binaryPatch: Uint8Array;
  files: readonly AcceptedCandidateEscrowFile[];
  evidence: AcceptedCandidateEscrowEvidence;
}

export interface AcceptedCandidateEscrowVerification {
  valid: true;
  escrowDigest: string;
  acceptedDiffSha256: string;
  changedPaths: string[];
  durableEscrowProven: boolean;
}

/** Evidence materialized from Cloud-owned review, verifier and PM records. */
export interface AcceptedCandidateEscrowV2Evidence {
  reviewEvidenceSet: Uint8Array;
  verifier: Uint8Array;
  pmAcceptance: Uint8Array;
}

export interface AcceptedCandidateEscrowV2Identity {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  repositoryId: string;
  deviceId: string;
  jobId: string;
  executionRunId: string;
  terminalProofDigest: string;
  candidateContentDigest: string;
  custodyRevision: number;
  baselineCommit: string;
  acceptedDiffSha256: string;
  changedPathsDigest: string;
}

export interface AcceptedCandidateEscrowV2Manifest extends AcceptedCandidateEscrowV2Identity {
  schemaVersion: 2;
  status: typeof ACCEPTED_CANDIDATE_ESCROW_STATUS;
  changedPaths: string[];
  files: AcceptedCandidateEscrowFileManifest[];
  reviewEvidenceSetDigest: string;
  verifierEvidenceDigest: string;
  pmAcceptanceDigest: string;
  candidateIdentityPreserved: true;
  exactBytesRecovered: true;
  durableEscrowProven: false;
  escrowDigest: string;
}

export interface AcceptedCandidateEscrowV2Bundle {
  manifest: AcceptedCandidateEscrowV2Manifest;
  binaryPatch: Uint8Array;
  files: AcceptedCandidateEscrowFile[];
  evidence: AcceptedCandidateEscrowV2Evidence;
}

export interface AcceptedCandidateEscrowV2Input extends AcceptedCandidateEscrowV2Identity {
  changedPaths: readonly string[];
  binaryPatch: Uint8Array;
  files: readonly AcceptedCandidateEscrowFile[];
  evidence: AcceptedCandidateEscrowV2Evidence;
}

/** File identity projection used when exact bytes remain in the local E1 sink. */
export interface CandidateContentIdentityV1FileManifest {
  path: string;
  byteLength: number;
  sha256: string;
}

/** Metadata-only composition input; it never claims that bytes are externally durable. */
export interface AcceptedCandidateEscrowV2ManifestInput extends AcceptedCandidateEscrowV2Identity {
  changedPaths: readonly string[];
  files: readonly CandidateContentIdentityV1FileManifest[];
  evidence: AcceptedCandidateEscrowV2Evidence;
}

function fail(message: string): never {
  throw new Error(`CANDIDATE_ESCROW_INVALID:${message}`);
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) fail(`${field}_REQUIRED`);
  return value.trim();
}

function digest(value: unknown, field: string): string {
  const normalized = nonEmpty(value, field).toLowerCase();
  if (!SHA256.test(normalized)) fail(`${field}_MUST_BE_SHA256`);
  return normalized;
}

function baselineCommit(value: unknown): string {
  const normalized = nonEmpty(value, "baselineCommit");
  if (!COMMIT.test(normalized)) fail("baselineCommit_MUST_BE_FULL_GIT_COMMIT");
  return normalized.toLowerCase();
}

export function normalizeCandidatePath(value: unknown, field = "path"): string {
  const candidate = nonEmpty(value, field);
  if (
    candidate.startsWith("/") ||
    candidate.includes("\\") ||
    candidate.includes("\0") ||
    candidate.split("/").some(part => part.length === 0 || part === "." || part === "..")
  ) {
    fail(`${field}_MUST_BE_NORMALIZED_RELATIVE_PATH`);
  }
  if (candidate === ".git" || candidate.startsWith(".git/") || SECRET_PATH.test(candidate)) {
    fail(`${field}_SECRET_BEARING_OR_GIT_PATH_FORBIDDEN`);
  }
  return candidate;
}

function comparePath(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareUtf8Path(left: string, right: string): number {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const sharedLength = Math.min(leftBytes.byteLength, rightBytes.byteLength);
  for (let index = 0; index < sharedLength; index += 1) {
    if (leftBytes[index] !== rightBytes[index]) return leftBytes[index]! - rightBytes[index]!;
  }
  return leftBytes.byteLength - rightBytes.byteLength;
}

function candidateContentIdentityPathV1(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) fail("candidatePath_REQUIRED");
  const candidate = value;
  if (
    candidate !== candidate.normalize("NFC") ||
    candidate !== candidate.trim() ||
    new TextEncoder().encode(candidate).byteLength > 512 ||
    candidate.startsWith("/") ||
    candidate.includes("\\") ||
    candidate.includes("\0") ||
    candidate.split("/").some(part => part.length === 0 || part === "." || part === "..") ||
    candidate === ".git" ||
    candidate.startsWith(".git/")
  ) {
    fail("candidatePath_MUST_BE_NORMALIZED_RELATIVE_NFC_PATH");
  }
  return candidate;
}

function sortedUniquePaths(values: readonly unknown[], field: string): string[] {
  const normalized = values.map((value, index) => normalizeCandidatePath(value, `${field}[${index}]`));
  const sorted = [...normalized].sort(comparePath);
  if (new Set(sorted).size !== sorted.length) fail(`${field}_MUST_BE_UNIQUE`);
  return sorted;
}

function assertBytes(value: unknown, field: string, allowEmpty = false): Uint8Array {
  if (!(value instanceof Uint8Array) || (!allowEmpty && value.byteLength === 0)) fail(`${field}_MUST_BE_${allowEmpty ? "BYTES" : "NON_EMPTY_BYTES"}`);
  return value;
}

function rejectRawSecretMaterial(bytes: Uint8Array): void {
  const text = new TextDecoder().decode(bytes);
  if (
    /-----BEGIN (?:RSA|EC|OPENSSH|DSA|PRIVATE) KEY-----/i.test(text) ||
    /authorization\s*:\s*bearer\s+[a-z0-9._~-]{20,}/i.test(text) ||
    /(?:api[_-]?key|secret|password|token)\s*[:=]\s*["'][^"']{20,}["']/i.test(text)
  ) {
    fail("raw_secret_material_forbidden");
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Canonical bytes for one candidate's content identity. The digest binds the
 * baseline commit, exact binary patch, and sorted exact changed-file bytes.
 * PM/reviewer/verifier evidence, escrow manifest identity, and durability
 * metadata are excluded so this identity remains stable across escrow writes.
 */
export function candidateContentIdentityV1Bytes(input: CandidateContentIdentityV1Input): Uint8Array {
  if (typeof input.baselineCommit !== "string" || input.baselineCommit !== input.baselineCommit.trim()) {
    fail("candidateBaselineCommit_MUST_BE_CANONICAL");
  }
  const baseline = baselineCommit(input.baselineCommit);
  const binaryPatch = assertBytes(input.binaryPatch, "binaryPatch");
  const files = input.files.map(file => {
    const path = candidateContentIdentityPathV1(file.path);
    const bytes = assertBytes(file.bytes, `files.${path}`, true);
    return { path, byteLength: bytes.byteLength, sha256: sha256Hex(bytes) };
  }).sort((left, right) => compareUtf8Path(left.path, right.path));
  if (files.length === 0 || files.length > 2_048) fail("candidateFiles_OUT_OF_RANGE");
  if (new Set(files.map(file => file.path)).size !== files.length) fail("candidateFiles_MUST_BE_UNIQUE");

  const fields: [string, string][] = [
    ["baseline_commit", baseline],
    ["binary_patch_sha256", sha256Hex(binaryPatch)],
    ["file_count", String(files.length)],
  ];
  files.forEach((file, index) => {
    const prefix = `file_${String(index).padStart(6, "0")}`;
    fields.push(
      [`${prefix}_path`, file.path],
      [`${prefix}_byte_length`, String(file.byteLength)],
      [`${prefix}_sha256`, file.sha256],
    );
  });
  return canonicalBytesWithHeader("PLANLOOP_CANDIDATE_CONTENT_IDENTITY_V1", fields);
}

/**
 * Rebuild Candidate Content Identity V1 from its exact byte-identity facts.
 * File hashes and byte lengths must have been read from the exact E1 bytes;
 * this helper does not assert where those bytes are stored or prove durability.
 */
export function candidateContentIdentityV1DigestFromManifest(input: {
  baselineCommit: string;
  binaryPatchSha256: string;
  files: readonly CandidateContentIdentityV1FileManifest[];
}): string {
  if (typeof input.baselineCommit !== "string" || input.baselineCommit !== input.baselineCommit.trim()) {
    fail("candidateBaselineCommit_MUST_BE_CANONICAL");
  }
  const baseline = baselineCommit(input.baselineCommit);
  const patchDigest = digest(input.binaryPatchSha256, "binaryPatchSha256");
  const files = input.files.map((file, index) => {
    const path = candidateContentIdentityPathV1(file.path);
    if (!Number.isSafeInteger(file.byteLength) || file.byteLength < 0) fail(`files[${index}].byteLength_INVALID`);
    return { path, byteLength: file.byteLength, sha256: digest(file.sha256, `files[${index}].sha256`) };
  }).sort((left, right) => compareUtf8Path(left.path, right.path));
  if (files.length === 0 || files.length > 2_048) fail("candidateFiles_OUT_OF_RANGE");
  if (new Set(files.map(file => file.path)).size !== files.length) fail("candidateFiles_MUST_BE_UNIQUE");
  const fields: [string, string][] = [
    ["baseline_commit", baseline],
    ["binary_patch_sha256", patchDigest],
    ["file_count", String(files.length)],
  ];
  files.forEach((file, index) => {
    const prefix = `file_${String(index).padStart(6, "0")}`;
    fields.push([`${prefix}_path`, file.path], [`${prefix}_byte_length`, String(file.byteLength)], [`${prefix}_sha256`, file.sha256]);
  });
  return sha256Hex(canonicalBytesWithHeader("PLANLOOP_CANDIDATE_CONTENT_IDENTITY_V1", fields));
}

/** SHA-256 identity over Candidate Content Identity V1 canonical bytes. */
export function candidateContentIdentityV1Digest(input: CandidateContentIdentityV1Input): string {
  return sha256Hex(candidateContentIdentityV1Bytes(input));
}

/**
 * Computes content identity from a verified escrow bundle's persisted bytes.
 * This returns content identity only; it does not establish external storage
 * class or durable escrow authority.
 */
export function acceptedCandidateEscrowContentIdentityV1Digest(bundle: AcceptedCandidateEscrowBundle): string {
  verifyAcceptedCandidateEscrowBundle(bundle);
  if (bundle.files.some(file => normalizeCandidatePath(file.path) !== file.path)) {
    fail("candidateContentIdentity_PATH_MUST_BE_CANONICAL");
  }
  return candidateContentIdentityV1Digest({
    baselineCommit: bundle.manifest.baselineCommit,
    binaryPatch: bundle.binaryPatch,
    files: bundle.files,
  });
}

function acceptedCandidateEscrowV2CanonicalBytes(manifest: Omit<AcceptedCandidateEscrowV2Manifest, "escrowDigest">): Uint8Array {
  const fields: [string, string][] = [
    ["schema_version", String(manifest.schemaVersion)], ["status", manifest.status],
    ["organization_id", manifest.organizationId.toLowerCase()], ["workspace_id", manifest.workspaceId.toLowerCase()],
    ["goal_id", manifest.goalId.toLowerCase()], ["goal_version_id", manifest.goalVersionId.toLowerCase()],
    ["repository_binding_id", manifest.repositoryBindingId.toLowerCase()], ["repository_id", manifest.repositoryId.toLowerCase()],
    ["device_id", manifest.deviceId.toLowerCase()], ["job_id", manifest.jobId.toLowerCase()],
    ["execution_run_id", manifest.executionRunId.toLowerCase()], ["terminal_proof_digest", manifest.terminalProofDigest],
    ["candidate_content_digest", manifest.candidateContentDigest], ["custody_revision", String(manifest.custodyRevision)],
    ["baseline_commit", manifest.baselineCommit], ["accepted_diff_sha256", manifest.acceptedDiffSha256],
    ["changed_paths_digest", manifest.changedPathsDigest], ["changed_path_count", String(manifest.changedPaths.length)],
  ];
  manifest.changedPaths.forEach((path, index) => fields.push([`changed_path_${String(index).padStart(6, "0")}`, path]));
  fields.push(["file_count", String(manifest.files.length)]);
  manifest.files.forEach((file, index) => {
    const prefix = `file_${String(index).padStart(6, "0")}`;
    fields.push([`${prefix}_path`, file.path], [`${prefix}_byte_length`, String(file.byteLength)], [`${prefix}_sha256`, file.sha256]);
  });
  fields.push(
    ["review_evidence_set_digest", manifest.reviewEvidenceSetDigest],
    ["verifier_evidence_digest", manifest.verifierEvidenceDigest],
    ["pm_acceptance_digest", manifest.pmAcceptanceDigest],
    ["candidate_identity_preserved", "true"], ["exact_bytes_recovered", "true"], ["durable_escrow_proven", "false"],
  );
  return canonicalContractBytes("ACCEPTED_CANDIDATE_ESCROW_V2", fields);
}

function v2Digest(value: unknown, field: string): string {
  return digest(value, field);
}

function v2Uuid(value: unknown, field: string): string {
  const normalized = nonEmpty(value, field).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalized)) fail(`${field}_MUST_BE_UUID`);
  return normalized;
}

/**
 * Build the post-acceptance V2 escrow manifest. Its evidence comes from
 * Cloud-owned canonical readbacks; local bundle input cannot claim review,
 * verifier, PM acceptance, or external durability.
 */
export function createAcceptedCandidateEscrowBundleV2(input: AcceptedCandidateEscrowV2Input): AcceptedCandidateEscrowV2Bundle {
  const binaryPatch = assertBytes(input.binaryPatch, "binaryPatch");
  rejectRawSecretMaterial(binaryPatch);
  const baseline = baselineCommit(input.baselineCommit);
  const acceptedDiffSha256 = v2Digest(input.acceptedDiffSha256, "acceptedDiffSha256");
  if (sha256Hex(binaryPatch) !== acceptedDiffSha256) fail("acceptedDiffSha256_MISMATCH");
  const changedPaths = verifyInputPaths(input.changedPaths, input.files);
  const actualChangedPathsDigest = computePayloadDigest({ changedPaths });
  if (actualChangedPathsDigest !== v2Digest(input.changedPathsDigest, "changedPathsDigest")) fail("changedPathsDigest_MISMATCH");
  const normalizedFiles = input.files.map(file => ({ path: normalizeCandidatePath(file.path), bytes: new Uint8Array(assertBytes(file.bytes, `files.${file.path}`, true)) }));
  normalizedFiles.forEach(file => rejectRawSecretMaterial(file.bytes));
  const identity: AcceptedCandidateEscrowV2Identity = {
    organizationId: v2Uuid(input.organizationId, "organizationId"), workspaceId: v2Uuid(input.workspaceId, "workspaceId"),
    goalId: v2Uuid(input.goalId, "goalId"), goalVersionId: v2Uuid(input.goalVersionId, "goalVersionId"),
    repositoryBindingId: v2Uuid(input.repositoryBindingId, "repositoryBindingId"), repositoryId: v2Uuid(input.repositoryId, "repositoryId"),
    deviceId: v2Uuid(input.deviceId, "deviceId"), jobId: v2Uuid(input.jobId, "jobId"), executionRunId: v2Uuid(input.executionRunId, "executionRunId"),
    terminalProofDigest: v2Digest(input.terminalProofDigest, "terminalProofDigest"),
    candidateContentDigest: v2Digest(input.candidateContentDigest, "candidateContentDigest"),
    custodyRevision: input.custodyRevision, baselineCommit: baseline, acceptedDiffSha256,
    changedPathsDigest: actualChangedPathsDigest,
  };
  if (!Number.isSafeInteger(identity.custodyRevision) || identity.custodyRevision < 1) fail("custodyRevision_INVALID");
  const computedCandidateDigest = candidateContentIdentityV1Digest({ baselineCommit: baseline, binaryPatch, files: normalizedFiles });
  if (computedCandidateDigest !== identity.candidateContentDigest) fail("candidateContentDigest_MISMATCH");
  const evidence = {
    reviewEvidenceSet: new Uint8Array(assertBytes(input.evidence.reviewEvidenceSet, "evidence.reviewEvidenceSet")),
    verifier: new Uint8Array(assertBytes(input.evidence.verifier, "evidence.verifier")),
    pmAcceptance: new Uint8Array(assertBytes(input.evidence.pmAcceptance, "evidence.pmAcceptance")),
  };
  rejectRawSecretMaterial(evidence.reviewEvidenceSet);
  rejectRawSecretMaterial(evidence.verifier);
  rejectRawSecretMaterial(evidence.pmAcceptance);
  const files = sortedFileManifests(normalizedFiles);
  const unsigned: Omit<AcceptedCandidateEscrowV2Manifest, "escrowDigest"> = {
    schemaVersion: 2,
    status: ACCEPTED_CANDIDATE_ESCROW_STATUS,
    ...identity,
    changedPaths,
    files,
    reviewEvidenceSetDigest: sha256Hex(evidence.reviewEvidenceSet),
    verifierEvidenceDigest: sha256Hex(evidence.verifier),
    pmAcceptanceDigest: sha256Hex(evidence.pmAcceptance),
    candidateIdentityPreserved: true,
    exactBytesRecovered: true,
    durableEscrowProven: false,
  };
  const manifest: AcceptedCandidateEscrowV2Manifest = {
    ...unsigned,
    escrowDigest: sha256Hex(acceptedCandidateEscrowV2CanonicalBytes(unsigned)),
  };
  return { manifest, binaryPatch: new Uint8Array(binaryPatch), files: normalizedFiles, evidence };
}

/**
 * Cloud-side accepted escrow identity composition from E1's file identity
 * projection and Cloud-materialized evidence. The raw candidate bytes remain
 * in the E1 store; this metadata record does not claim external durability.
 */
export function createAcceptedCandidateEscrowManifestV2(input: AcceptedCandidateEscrowV2ManifestInput): AcceptedCandidateEscrowV2Manifest {
  const baseline = baselineCommit(input.baselineCommit);
  const acceptedDiffSha256 = v2Digest(input.acceptedDiffSha256, "acceptedDiffSha256");
  const changedPaths = sortedUniquePaths(input.changedPaths, "changedPaths");
  const files = input.files.map((file, index) => ({
    path: candidateContentIdentityPathV1(file.path),
    byteLength: file.byteLength,
    sha256: digest(file.sha256, `files[${index}].sha256`),
  })).sort((left, right) => compareUtf8Path(left.path, right.path));
  if (files.length === 0 || files.length > 2_048 || new Set(files.map(file => file.path)).size !== files.length) fail("files_INVALID");
  if (JSON.stringify(changedPaths) !== JSON.stringify(files.map(file => file.path).sort(comparePath))) fail("changedPaths_MUST_MATCH_EXACT_FILE_SET");
  if (computePayloadDigest({ changedPaths }) !== v2Digest(input.changedPathsDigest, "changedPathsDigest")) fail("changedPathsDigest_MISMATCH");
  const identity: AcceptedCandidateEscrowV2Identity = {
    organizationId: v2Uuid(input.organizationId, "organizationId"), workspaceId: v2Uuid(input.workspaceId, "workspaceId"),
    goalId: v2Uuid(input.goalId, "goalId"), goalVersionId: v2Uuid(input.goalVersionId, "goalVersionId"),
    repositoryBindingId: v2Uuid(input.repositoryBindingId, "repositoryBindingId"), repositoryId: v2Uuid(input.repositoryId, "repositoryId"),
    deviceId: v2Uuid(input.deviceId, "deviceId"), jobId: v2Uuid(input.jobId, "jobId"), executionRunId: v2Uuid(input.executionRunId, "executionRunId"),
    terminalProofDigest: v2Digest(input.terminalProofDigest, "terminalProofDigest"),
    candidateContentDigest: v2Digest(input.candidateContentDigest, "candidateContentDigest"),
    custodyRevision: input.custodyRevision, baselineCommit: baseline, acceptedDiffSha256,
    changedPathsDigest: v2Digest(input.changedPathsDigest, "changedPathsDigest"),
  };
  if (!Number.isSafeInteger(identity.custodyRevision) || identity.custodyRevision < 1) fail("custodyRevision_INVALID");
  if (candidateContentIdentityV1DigestFromManifest({ baselineCommit: baseline, binaryPatchSha256: acceptedDiffSha256, files }) !== identity.candidateContentDigest) {
    fail("candidateContentDigest_MISMATCH");
  }
  const evidence = {
    reviewEvidenceSet: new Uint8Array(assertBytes(input.evidence.reviewEvidenceSet, "evidence.reviewEvidenceSet")),
    verifier: new Uint8Array(assertBytes(input.evidence.verifier, "evidence.verifier")),
    pmAcceptance: new Uint8Array(assertBytes(input.evidence.pmAcceptance, "evidence.pmAcceptance")),
  };
  rejectRawSecretMaterial(evidence.reviewEvidenceSet);
  rejectRawSecretMaterial(evidence.verifier);
  rejectRawSecretMaterial(evidence.pmAcceptance);
  const unsigned: Omit<AcceptedCandidateEscrowV2Manifest, "escrowDigest"> = {
    schemaVersion: 2,
    status: ACCEPTED_CANDIDATE_ESCROW_STATUS,
    ...identity,
    changedPaths,
    files,
    reviewEvidenceSetDigest: sha256Hex(evidence.reviewEvidenceSet),
    verifierEvidenceDigest: sha256Hex(evidence.verifier),
    pmAcceptanceDigest: sha256Hex(evidence.pmAcceptance),
    candidateIdentityPreserved: true,
    exactBytesRecovered: true,
    durableEscrowProven: false,
  };
  return { ...unsigned, escrowDigest: sha256Hex(acceptedCandidateEscrowV2CanonicalBytes(unsigned)) };
}

/** Verify the canonical metadata manifest without claiming access to its local E1 byte store. */
export function verifyAcceptedCandidateEscrowManifestV2(value: unknown): AcceptedCandidateEscrowV2Manifest {
  const manifest = record(value, "acceptedCandidateEscrowV2Manifest");
  exact(manifest, [
    "schemaVersion", "status", "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryBindingId", "repositoryId",
    "deviceId", "jobId", "executionRunId", "terminalProofDigest", "candidateContentDigest", "custodyRevision", "baselineCommit",
    "acceptedDiffSha256", "changedPathsDigest", "changedPaths", "files", "reviewEvidenceSetDigest", "verifierEvidenceDigest",
    "pmAcceptanceDigest", "candidateIdentityPreserved", "exactBytesRecovered", "durableEscrowProven", "escrowDigest",
  ], "acceptedCandidateEscrowV2Manifest");
  if (manifest.schemaVersion !== 2 || manifest.status !== ACCEPTED_CANDIDATE_ESCROW_STATUS
    || !Array.isArray(manifest.changedPaths) || !Array.isArray(manifest.files)
    || manifest.candidateIdentityPreserved !== true || manifest.exactBytesRecovered !== true || manifest.durableEscrowProven !== false) {
    fail("V2_MANIFEST_INVALID");
  }
  const changedPaths = sortedUniquePaths(manifest.changedPaths, "changedPaths");
  const files = manifest.files.map((value, index) => {
    const file = record(value, `files[${index}]`);
    exact(file, ["path", "sha256", "byteLength"], `files[${index}]`);
    if (!Number.isSafeInteger(file.byteLength) || (file.byteLength as number) < 0) fail(`files[${index}].byteLength_INVALID`);
    return {
      path: candidateContentIdentityPathV1(file.path),
      byteLength: file.byteLength as number,
      sha256: digest(file.sha256, `files[${index}].sha256`),
    };
  }).sort((left, right) => compareUtf8Path(left.path, right.path));
  if (!files.length || files.length > 2_048 || new Set(files.map(file => file.path)).size !== files.length
    || JSON.stringify(changedPaths) !== JSON.stringify(files.map(file => file.path).sort(comparePath))) fail("V2_MANIFEST_PATH_SET_INVALID");
  const parsed: AcceptedCandidateEscrowV2Manifest = {
    schemaVersion: 2,
    status: ACCEPTED_CANDIDATE_ESCROW_STATUS,
    organizationId: v2Uuid(manifest.organizationId, "organizationId"),
    workspaceId: v2Uuid(manifest.workspaceId, "workspaceId"),
    goalId: v2Uuid(manifest.goalId, "goalId"),
    goalVersionId: v2Uuid(manifest.goalVersionId, "goalVersionId"),
    repositoryBindingId: v2Uuid(manifest.repositoryBindingId, "repositoryBindingId"),
    repositoryId: v2Uuid(manifest.repositoryId, "repositoryId"),
    deviceId: v2Uuid(manifest.deviceId, "deviceId"),
    jobId: v2Uuid(manifest.jobId, "jobId"),
    executionRunId: v2Uuid(manifest.executionRunId, "executionRunId"),
    terminalProofDigest: v2Digest(manifest.terminalProofDigest, "terminalProofDigest"),
    candidateContentDigest: v2Digest(manifest.candidateContentDigest, "candidateContentDigest"),
    custodyRevision: manifest.custodyRevision as number,
    baselineCommit: baselineCommit(manifest.baselineCommit),
    acceptedDiffSha256: v2Digest(manifest.acceptedDiffSha256, "acceptedDiffSha256"),
    changedPathsDigest: v2Digest(manifest.changedPathsDigest, "changedPathsDigest"),
    changedPaths,
    files,
    reviewEvidenceSetDigest: v2Digest(manifest.reviewEvidenceSetDigest, "reviewEvidenceSetDigest"),
    verifierEvidenceDigest: v2Digest(manifest.verifierEvidenceDigest, "verifierEvidenceDigest"),
    pmAcceptanceDigest: v2Digest(manifest.pmAcceptanceDigest, "pmAcceptanceDigest"),
    candidateIdentityPreserved: true,
    exactBytesRecovered: true,
    durableEscrowProven: false,
    escrowDigest: v2Digest(manifest.escrowDigest, "escrowDigest"),
  };
  if (!Number.isSafeInteger(parsed.custodyRevision) || parsed.custodyRevision < 1
    || computePayloadDigest({ changedPaths }) !== parsed.changedPathsDigest
    || candidateContentIdentityV1DigestFromManifest({
      baselineCommit: parsed.baselineCommit,
      binaryPatchSha256: parsed.acceptedDiffSha256,
      files,
    }) !== parsed.candidateContentDigest) fail("V2_MANIFEST_IDENTITY_MISMATCH");
  const { escrowDigest: _escrowDigest, ...unsigned } = parsed;
  if (sha256Hex(acceptedCandidateEscrowV2CanonicalBytes(unsigned)) !== parsed.escrowDigest) fail("V2_MANIFEST_DIGEST_MISMATCH");
  return parsed;
}

export function verifyAcceptedCandidateEscrowBundleV2(bundle: AcceptedCandidateEscrowV2Bundle): AcceptedCandidateEscrowV2Manifest {
  if (!bundle || !bundle.manifest || bundle.manifest.schemaVersion !== 2 || bundle.manifest.durableEscrowProven !== false) fail("V2_MANIFEST_INVALID");
  const expected = createAcceptedCandidateEscrowBundleV2({
    ...bundle.manifest,
    changedPaths: bundle.manifest.changedPaths,
    binaryPatch: bundle.binaryPatch,
    files: bundle.files,
    evidence: bundle.evidence,
  }).manifest;
  if (JSON.stringify(bundle.manifest) !== JSON.stringify(expected)) fail("V2_MANIFEST_MISMATCH");
  return expected;
}

function canonicalManifestBytes(manifest: Omit<AcceptedCandidateEscrowManifest, "escrowDigest">): Uint8Array {
  return canonicalContractBytes("ACCEPTED_CANDIDATE_ESCROW", [
    ["schema_version", String(manifest.schemaVersion)],
    ["status", manifest.status],
    ["accepted_diff_sha256", manifest.acceptedDiffSha256],
    ["baseline_commit", manifest.baselineCommit],
    ["changed_paths", JSON.stringify(manifest.changedPaths)],
    ["changed_paths_digest", manifest.changedPathsDigest],
    ["files", JSON.stringify(manifest.files)],
    ["reviewer_evidence_digest", manifest.reviewerEvidenceDigest],
    ["verifier_evidence_digest", manifest.verifierEvidenceDigest],
    ["pm_acceptance_digest", manifest.pmAcceptanceDigest],
    ["candidate_identity_preserved", String(manifest.candidateIdentityPreserved)],
    ["exact_bytes_recovered", String(manifest.exactBytesRecovered)],
    ["durable_escrow_proven", String(manifest.durableEscrowProven)],
  ]);
}

function unsignedManifest(manifest: AcceptedCandidateEscrowManifest): Omit<AcceptedCandidateEscrowManifest, "escrowDigest"> {
  const { escrowDigest: _escrowDigest, ...rest } = manifest;
  return rest;
}

function withDigest(manifest: Omit<AcceptedCandidateEscrowManifest, "escrowDigest">): AcceptedCandidateEscrowManifest {
  return { ...manifest, escrowDigest: acceptedCandidateEscrowDigest(manifest) };
}

/** Single canonical serializer used by both draft creation and durable store publication. */
export function acceptedCandidateEscrowDigest(manifest: Omit<AcceptedCandidateEscrowManifest, "escrowDigest">): string {
  return sha256Hex(canonicalManifestBytes(manifest));
}

export function changedPathsDigest(changedPaths: readonly string[]): string {
  const normalized = sortedUniquePaths(changedPaths, "changedPaths");
  return sha256Hex(new TextEncoder().encode(JSON.stringify(normalized)));
}

function fileManifest(file: AcceptedCandidateEscrowFile): AcceptedCandidateEscrowFileManifest {
  const bytes = assertBytes(file.bytes, `files.${file.path}`, true);
  rejectRawSecretMaterial(bytes);
  return { path: normalizeCandidatePath(file.path), sha256: sha256Hex(bytes), byteLength: bytes.byteLength };
}

function sortedFileManifests(files: readonly AcceptedCandidateEscrowFile[]): AcceptedCandidateEscrowFileManifest[] {
  const manifests = files.map(fileManifest).sort((left, right) => comparePath(left.path, right.path));
  if (manifests.length === 0) fail("files_REQUIRED");
  if (new Set(manifests.map(file => file.path)).size !== manifests.length) fail("files_MUST_BE_UNIQUE");
  return manifests;
}

function verifyInputPaths(changedPaths: readonly string[], files: readonly AcceptedCandidateEscrowFile[]): string[] {
  const normalizedChangedPaths = sortedUniquePaths(changedPaths, "changedPaths");
  const normalizedFilePaths = sortedUniquePaths(files.map(file => file.path), "files");
  if (JSON.stringify(normalizedChangedPaths) !== JSON.stringify(normalizedFilePaths)) {
    fail("changedPaths_MUST_MATCH_EXACT_FILE_SET");
  }
  return normalizedChangedPaths;
}

function evidenceDigests(evidence: AcceptedCandidateEscrowEvidence): Pick<AcceptedCandidateEscrowManifest, "reviewerEvidenceDigest" | "verifierEvidenceDigest" | "pmAcceptanceDigest"> {
  const reviewer = assertBytes(evidence.reviewer, "evidence.reviewer");
  const verifier = assertBytes(evidence.verifier, "evidence.verifier");
  const pmAcceptance = assertBytes(evidence.pmAcceptance, "evidence.pmAcceptance");
  rejectRawSecretMaterial(reviewer);
  rejectRawSecretMaterial(verifier);
  rejectRawSecretMaterial(pmAcceptance);
  return {
    reviewerEvidenceDigest: sha256Hex(reviewer),
    verifierEvidenceDigest: sha256Hex(verifier),
    pmAcceptanceDigest: sha256Hex(pmAcceptance),
  };
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${name}_MUST_BE_OBJECT`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(`${name}_UNKNOWN_FIELD_${key}`);
}

function booleanTrue(value: unknown, field: string): true {
  if (value !== true) fail(`${field}_MUST_BE_TRUE`);
  return true;
}

function booleanFlag(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") fail(`${field}_MUST_BE_BOOLEAN`);
  return value;
}

function parseFileManifest(value: unknown, index: number): AcceptedCandidateEscrowFileManifest {
  const root = record(value, `files[${index}]`);
  exact(root, ["path", "sha256", "byteLength"], `files[${index}]`);
  if (!Number.isSafeInteger(root.byteLength) || (root.byteLength as number) < 0) fail(`files[${index}].byteLength_INVALID`);
  return {
    path: normalizeCandidatePath(root.path, `files[${index}].path`),
    sha256: digest(root.sha256, `files[${index}].sha256`),
    byteLength: root.byteLength as number,
  };
}

export function createAcceptedCandidateEscrowBundle(input: AcceptedCandidateEscrowInput): AcceptedCandidateEscrowBundle {
  const binaryPatch = assertBytes(input.binaryPatch, "binaryPatch");
  rejectRawSecretMaterial(binaryPatch);
  const acceptedDiffSha256 = digest(input.acceptedDiffSha256, "acceptedDiffSha256");
  if (sha256Hex(binaryPatch) !== acceptedDiffSha256) fail("acceptedDiffSha256_MISMATCH");
  const changedPaths = verifyInputPaths(input.changedPaths, input.files);
  const files = sortedFileManifests(input.files);
  const evidence: AcceptedCandidateEscrowEvidence = {
    reviewer: new Uint8Array(assertBytes(input.evidence.reviewer, "evidence.reviewer")),
    verifier: new Uint8Array(assertBytes(input.evidence.verifier, "evidence.verifier")),
    pmAcceptance: new Uint8Array(assertBytes(input.evidence.pmAcceptance, "evidence.pmAcceptance")),
  };
  const manifest = withDigest({
    schemaVersion: ACCEPTED_CANDIDATE_ESCROW_SCHEMA_VERSION,
    status: ACCEPTED_CANDIDATE_ESCROW_STATUS,
    acceptedDiffSha256,
    baselineCommit: baselineCommit(input.baselineCommit),
    changedPaths,
    changedPathsDigest: changedPathsDigest(changedPaths),
    files,
    ...evidenceDigests(evidence),
    candidateIdentityPreserved: true,
    exactBytesRecovered: true,
    durableEscrowProven: false,
  });
  return {
    manifest,
    binaryPatch: new Uint8Array(binaryPatch),
    files: input.files.map(file => ({
      path: normalizeCandidatePath(file.path),
      bytes: new Uint8Array(assertBytes(file.bytes, `files.${file.path}`, true)),
    })),
    evidence,
  };
}

export function parseAcceptedCandidateEscrowManifest(value: unknown): AcceptedCandidateEscrowManifest {
  const root = record(value, "acceptedCandidateEscrowManifest");
  exact(root, [
    "schemaVersion", "status", "acceptedDiffSha256", "baselineCommit", "changedPaths", "changedPathsDigest",
    "files", "reviewerEvidenceDigest", "verifierEvidenceDigest", "pmAcceptanceDigest", "candidateIdentityPreserved",
    "exactBytesRecovered", "durableEscrowProven", "escrowDigest",
  ], "acceptedCandidateEscrowManifest");
  if (root.schemaVersion !== ACCEPTED_CANDIDATE_ESCROW_SCHEMA_VERSION) fail("schemaVersion_UNSUPPORTED");
  if (root.status !== ACCEPTED_CANDIDATE_ESCROW_STATUS) fail("status_MUST_BE_PM_ACCEPTED");
  if (!Array.isArray(root.changedPaths)) fail("changedPaths_MUST_BE_ARRAY");
  if (!Array.isArray(root.files)) fail("files_MUST_BE_ARRAY");
  const changedPaths = sortedUniquePaths(root.changedPaths, "changedPaths");
  const files = root.files.map(parseFileManifest).sort((left, right) => comparePath(left.path, right.path));
  if (files.length === 0 || new Set(files.map(file => file.path)).size !== files.length) fail("files_MUST_BE_UNIQUE");
  if (JSON.stringify(changedPaths) !== JSON.stringify(files.map(file => file.path))) fail("changedPaths_MUST_MATCH_EXACT_FILE_SET");
  const parsed: AcceptedCandidateEscrowManifest = {
    schemaVersion: ACCEPTED_CANDIDATE_ESCROW_SCHEMA_VERSION,
    status: ACCEPTED_CANDIDATE_ESCROW_STATUS,
    acceptedDiffSha256: digest(root.acceptedDiffSha256, "acceptedDiffSha256"),
    baselineCommit: baselineCommit(root.baselineCommit),
    changedPaths,
    changedPathsDigest: digest(root.changedPathsDigest, "changedPathsDigest"),
    files,
    reviewerEvidenceDigest: digest(root.reviewerEvidenceDigest, "reviewerEvidenceDigest"),
    verifierEvidenceDigest: digest(root.verifierEvidenceDigest, "verifierEvidenceDigest"),
    pmAcceptanceDigest: digest(root.pmAcceptanceDigest, "pmAcceptanceDigest"),
    candidateIdentityPreserved: booleanTrue(root.candidateIdentityPreserved, "candidateIdentityPreserved"),
    exactBytesRecovered: booleanTrue(root.exactBytesRecovered, "exactBytesRecovered"),
    durableEscrowProven: booleanFlag(root.durableEscrowProven, "durableEscrowProven"),
    escrowDigest: digest(root.escrowDigest, "escrowDigest"),
  };
  if (parsed.changedPathsDigest !== changedPathsDigest(parsed.changedPaths)) fail("changedPathsDigest_MISMATCH");
  if (parsed.escrowDigest !== acceptedCandidateEscrowDigest(unsignedManifest(parsed))) fail("escrowDigest_MISMATCH");
  return parsed;
}

export function verifyAcceptedCandidateEscrowBundle(bundle: AcceptedCandidateEscrowBundle): AcceptedCandidateEscrowVerification {
  const manifest = parseAcceptedCandidateEscrowManifest(bundle.manifest);
  const binaryPatch = assertBytes(bundle.binaryPatch, "binaryPatch");
  rejectRawSecretMaterial(binaryPatch);
  if (sha256Hex(binaryPatch) !== manifest.acceptedDiffSha256) fail("binaryPatch_DIGEST_MISMATCH");
  const files = bundle.files.map(file => ({ path: normalizeCandidatePath(file.path), bytes: assertBytes(file.bytes, `files.${file.path}`, true) }));
  const actualManifests = sortedFileManifests(files);
  if (JSON.stringify(actualManifests) !== JSON.stringify(manifest.files)) fail("sourceFile_DIGEST_MISMATCH");
  if (JSON.stringify(files.map(file => file.path).sort(comparePath)) !== JSON.stringify(manifest.changedPaths)) fail("sourceFile_PATH_SET_MISMATCH");
  const evidence = evidenceDigests(bundle.evidence);
  if (evidence.reviewerEvidenceDigest !== manifest.reviewerEvidenceDigest || evidence.verifierEvidenceDigest !== manifest.verifierEvidenceDigest || evidence.pmAcceptanceDigest !== manifest.pmAcceptanceDigest) {
    fail("evidence_DIGEST_MISMATCH");
  }
  return { valid: true, escrowDigest: manifest.escrowDigest, acceptedDiffSha256: manifest.acceptedDiffSha256, changedPaths: [...manifest.changedPaths], durableEscrowProven: manifest.durableEscrowProven };
}
