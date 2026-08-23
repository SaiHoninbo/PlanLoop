import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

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
