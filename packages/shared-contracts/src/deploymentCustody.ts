import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";
import { createDeploymentIdentityV1, deploymentIdentityV1Digest, type DeploymentIdentityV1 } from "./deploymentIdentityV1.js";

export const DEPLOYMENT_CUSTODY_CONTRACT_VERSION = "DEPLOYMENT_CUSTODY_V1" as const;
export const DEPLOYMENT_CUSTODY_TARGET_IDENTITY_CONTRACT_VERSION = "DEPLOYMENT_CUSTODY_V2" as const;

export const DEPLOYMENT_CUSTODY_MISSING_EDGES = [
  "SOURCE_COMMIT",
  "SOURCE_TREE",
  "SOURCE_DIFF",
  "BUILD_CONTEXT",
  "IMAGE_DIGEST",
  "RUNTIME_MANIFEST",
] as const;
export type DeploymentCustodyMissingEdge = typeof DEPLOYMENT_CUSTODY_MISSING_EDGES[number];

export type DeploymentCustodyClassification = "COMPLETE" | "PARTIAL" | "NOT_PROVEN";

export interface DeploymentCustodyTrustEvidenceV1 {
  issuer: "https://token.actions.githubusercontent.com";
  repository: string;
  repositoryId: string;
  repositoryOwnerId: string;
  ref: string;
  workflowRef: string;
  environment: string;
  /** Exact audience binding this evidence to the workflow run and deployment-status event. */
  audience: string;
  runId: string;
  runAttempt: string;
  /** GitHub's status event is a repository/environment/commit trigger, not a per-service attestation. */
  statusScope: "REPOSITORY_ENVIRONMENT_COMMIT";
  /** Exact service identity independently confirmed by the Railway API and bound to this record. */
  targetServiceId: string;
  targetEnvironmentId: string;
  githubDeploymentId: string;
  githubDeploymentStatusId: string;
}

export interface DeploymentCustodyInput {
  deploymentId: string;
  environment: string;
  service: string;
  sourceCommit: string | null;
  sourceTree: string | null;
  sourceDiffDigest: string | null;
  buildContextDigest: string | null;
  imageDigest: string | null;
  runtimeManifestDigest: string | null;
  /** Exact target/service binding added by V2 OIDC producer records. */
  targetIdentity?: DeploymentIdentityV1;
  /** Non-secret claim and successful deployment-status evidence for V2 records. */
  trustEvidence?: DeploymentCustodyTrustEvidenceV1;
}

export interface DeploymentCustodyRecord extends DeploymentCustodyInput {
  contractVersion: typeof DEPLOYMENT_CUSTODY_CONTRACT_VERSION | typeof DEPLOYMENT_CUSTODY_TARGET_IDENTITY_CONTRACT_VERSION;
  organizationId: string;
  classification: DeploymentCustodyClassification;
  missingEdges: readonly DeploymentCustodyMissingEdge[];
  recordDigest: string;
  recordedAt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const SHA256 = /^(?:sha256:)?[a-f0-9]{64}$/iu;
const SAFE_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/u;

function fail(field: string, reason: string): never {
  throw new Error(`DEPLOYMENT_CUSTODY_INVALID:${field}:${reason}`);
}

function text(value: unknown, field: string, max = 256): string {
  if (typeof value !== "string") fail(field, "MUST_BE_STRING");
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > max || /[\u0000-\u001f\u007f]/u.test(normalized)) fail(field, "MUST_BE_BOUNDED_TEXT");
  return normalized;
}

function nullable(value: unknown, field: string, pattern: RegExp): string | null {
  if (value === null || value === undefined) return null;
  const normalized = text(value, field, 256).toLowerCase();
  if (!pattern.test(normalized)) fail(field, "MUST_BE_DIGEST");
  return normalized;
}

function immutableText(value: unknown, field: string): string {
  const normalized = text(value, field);
  if (!SAFE_IDENTITY.test(normalized)) fail(field, "MUST_BE_SAFE_IDENTITY");
  return normalized;
}

function source(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  const normalized = text(value, field, 64).toLowerCase();
  if (!COMMIT.test(normalized)) fail(field, "MUST_BE_COMMIT_OR_TREE");
  return normalized;
}

function trustEvidence(value: unknown, targetIdentity: DeploymentIdentityV1): DeploymentCustodyTrustEvidenceV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("trustEvidence", "MUST_BE_OBJECT");
  const raw = value as Record<string, unknown>;
  const expectedKeys = ["issuer", "repository", "repositoryId", "repositoryOwnerId", "ref", "workflowRef", "environment", "audience", "runId", "runAttempt", "statusScope", "targetServiceId", "targetEnvironmentId", "githubDeploymentId", "githubDeploymentStatusId"];
  if (Object.keys(raw).length !== expectedKeys.length || expectedKeys.some(key => !Object.hasOwn(raw, key))) fail("trustEvidence", "KEYS_MISMATCH");
  const issuer = text(raw.issuer, "trustEvidence.issuer", 256);
  const repository = text(raw.repository, "trustEvidence.repository", 200).toLowerCase();
  const repositoryId = text(raw.repositoryId, "trustEvidence.repositoryId", 32);
  const repositoryOwnerId = text(raw.repositoryOwnerId, "trustEvidence.repositoryOwnerId", 32);
  const ref = text(raw.ref, "trustEvidence.ref", 256);
  const workflowRef = text(raw.workflowRef, "trustEvidence.workflowRef", 512).toLowerCase();
  const environment = text(raw.environment, "trustEvidence.environment", 128);
  const audience = text(raw.audience, "trustEvidence.audience", 256);
  const runId = text(raw.runId, "trustEvidence.runId", 20);
  const runAttempt = text(raw.runAttempt, "trustEvidence.runAttempt", 20);
  const statusScope = raw.statusScope;
  const targetServiceId = text(raw.targetServiceId, "trustEvidence.targetServiceId", 64).toLowerCase();
  const targetEnvironmentId = text(raw.targetEnvironmentId, "trustEvidence.targetEnvironmentId", 64).toLowerCase();
  const githubDeploymentId = text(raw.githubDeploymentId, "trustEvidence.githubDeploymentId", 20);
  const githubDeploymentStatusId = text(raw.githubDeploymentStatusId, "trustEvidence.githubDeploymentStatusId", 20);
  const eventAudience = `planloop.deployment-custody.${targetIdentity.target.toLowerCase()}:run:${runId}:attempt:${runAttempt}:deployment:${githubDeploymentId}:status:${githubDeploymentStatusId}`;
  if (issuer !== "https://token.actions.githubusercontent.com"
    || repository !== targetIdentity.repository
    || !/^[1-9][0-9]{0,15}$/u.test(repositoryId)
    || !/^[1-9][0-9]{0,15}$/u.test(repositoryOwnerId)
    || !ref.startsWith("refs/heads/")
    || ref.slice("refs/heads/".length) !== targetIdentity.branch
    || !workflowRef.startsWith(`${repository}/.github/workflows/`)
    || !workflowRef.endsWith(`@${ref}`)
    || !environment
    || audience !== eventAudience
    || !/^[1-9][0-9]{0,19}$/u.test(runId)
    || !/^[1-9][0-9]{0,19}$/u.test(runAttempt)
    || statusScope !== "REPOSITORY_ENVIRONMENT_COMMIT"
    || targetServiceId !== targetIdentity.serviceId.toLowerCase()
    || targetEnvironmentId !== targetIdentity.environmentId.toLowerCase()
    || !/^[1-9][0-9]{0,15}$/u.test(githubDeploymentId)
    || !/^[1-9][0-9]{0,15}$/u.test(githubDeploymentStatusId)) {
    fail("trustEvidence", "CLAIM_BINDING_MISMATCH");
  }
  return {
    issuer: "https://token.actions.githubusercontent.com", repository, repositoryId, repositoryOwnerId,
    ref, workflowRef, environment, audience, runId, runAttempt, statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
    targetServiceId, targetEnvironmentId, githubDeploymentId, githubDeploymentStatusId,
  };
}

function missingEdges(input: DeploymentCustodyInput): readonly DeploymentCustodyMissingEdge[] {
  const missing: DeploymentCustodyMissingEdge[] = [];
  if (!input.sourceCommit) missing.push("SOURCE_COMMIT");
  if (!input.sourceTree) missing.push("SOURCE_TREE");
  if (!input.sourceDiffDigest) missing.push("SOURCE_DIFF");
  if (!input.buildContextDigest) missing.push("BUILD_CONTEXT");
  if (!input.imageDigest) missing.push("IMAGE_DIGEST");
  if (!input.runtimeManifestDigest) missing.push("RUNTIME_MANIFEST");
  return missing;
}

function classification(input: DeploymentCustodyInput, missing: readonly DeploymentCustodyMissingEdge[]): DeploymentCustodyClassification {
  if (missing.length === 0) return "COMPLETE";
  if (input.sourceCommit && input.sourceTree) return "PARTIAL";
  return "NOT_PROVEN";
}

function digestFields(record: DeploymentCustodyInput): readonly (readonly [string, string])[] {
  const fields: Array<readonly [string, string]> = [
    ["deploymentId", record.deploymentId],
    ["environment", record.environment],
    ["service", record.service],
    ["sourceCommit", record.sourceCommit ?? ""],
    ["sourceTree", record.sourceTree ?? ""],
    ["sourceDiffDigest", record.sourceDiffDigest ?? ""],
    ["buildContextDigest", record.buildContextDigest ?? ""],
    ["imageDigest", record.imageDigest ?? ""],
    ["runtimeManifestDigest", record.runtimeManifestDigest ?? ""],
  ];
  if (record.targetIdentity && record.trustEvidence) {
    fields.push(["contractVersion", DEPLOYMENT_CUSTODY_TARGET_IDENTITY_CONTRACT_VERSION]);
    fields.push(["targetIdentityDigest", deploymentIdentityV1Digest(record.targetIdentity)]);
    fields.push(["trustEvidenceDigest", createHash("sha256").update(canonicalContractBytes("DEPLOYMENT_CUSTODY_TRUST_EVIDENCE", Object.entries(record.trustEvidence).sort(([left], [right]) => left.localeCompare(right)) as Array<readonly [string, string]>)).digest("hex")]);
  }
  return fields;
}

export function deploymentCustodyRecordDigest(input: DeploymentCustodyInput): string {
  return createHash("sha256")
    .update(canonicalContractBytes("DEPLOYMENT_CUSTODY", digestFields(input)))
    .digest("hex");
}

export function createDeploymentCustodyRecord(
  organizationId: string,
  input: DeploymentCustodyInput,
  recordedAt = new Date().toISOString(),
): DeploymentCustodyRecord {
  const organization = text(organizationId, "organizationId", 64).toLowerCase();
  if (!UUID.test(organization)) fail("organizationId", "MUST_BE_UUID");
  const normalized: DeploymentCustodyInput = {
    deploymentId: immutableText(input.deploymentId, "deploymentId"),
    environment: immutableText(input.environment, "environment"),
    service: immutableText(input.service, "service"),
    sourceCommit: source(input.sourceCommit, "sourceCommit"),
    sourceTree: source(input.sourceTree, "sourceTree"),
    sourceDiffDigest: nullable(input.sourceDiffDigest, "sourceDiffDigest", SHA256),
    buildContextDigest: nullable(input.buildContextDigest, "buildContextDigest", SHA256),
    imageDigest: nullable(input.imageDigest, "imageDigest", SHA256),
    runtimeManifestDigest: nullable(input.runtimeManifestDigest, "runtimeManifestDigest", SHA256),
    ...(input.targetIdentity ? { targetIdentity: createDeploymentIdentityV1(input.targetIdentity) } : {}),
    ...(input.targetIdentity && input.trustEvidence ? { trustEvidence: trustEvidence(input.trustEvidence, createDeploymentIdentityV1(input.targetIdentity)) } : {}),
  };
  if (Boolean(input.targetIdentity) !== Boolean(input.trustEvidence)) fail("targetIdentity", "TARGET_AND_TRUST_EVIDENCE_REQUIRED_TOGETHER");
  if (normalized.targetIdentity
    && (normalized.targetIdentity.deploymentId !== normalized.deploymentId
      || normalized.targetIdentity.commitSha !== normalized.sourceCommit
      || normalized.targetIdentity.sourceTree !== normalized.sourceTree
      || normalized.targetIdentity.environmentName !== normalized.environment
      || normalized.targetIdentity.serviceName !== normalized.service)) {
    fail("targetIdentity", "MUST_MATCH_CUSTODY_IDENTITY");
  }
  if (!Number.isFinite(Date.parse(recordedAt))) fail("recordedAt", "MUST_BE_ISO_DATE");
  const missing = missingEdges(normalized);
  return {
    contractVersion: normalized.targetIdentity && normalized.trustEvidence ? DEPLOYMENT_CUSTODY_TARGET_IDENTITY_CONTRACT_VERSION : DEPLOYMENT_CUSTODY_CONTRACT_VERSION,
    organizationId: organization,
    ...normalized,
    classification: classification(normalized, missing),
    missingEdges: missing,
    recordDigest: deploymentCustodyRecordDigest(normalized),
    recordedAt: new Date(recordedAt).toISOString(),
  };
}

/**
 * Strictly parse a record read from the append-only ledger.  Derived fields
 * are recomputed so a corrupted or hand-edited metadata projection fails
 * closed instead of being treated as evidence.
 */
export function parseDeploymentCustodyRecord(value: unknown): DeploymentCustodyRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("record", "MUST_BE_OBJECT");
  const raw = value as Record<string, unknown>;
  const allowed = new Set([
    "contractVersion", "organizationId", "deploymentId", "environment", "service", "sourceCommit", "sourceTree",
    "sourceDiffDigest", "buildContextDigest", "imageDigest", "runtimeManifestDigest", "classification", "missingEdges",
    "recordDigest", "recordedAt", "targetIdentity", "trustEvidence",
  ]);
  for (const key of Object.keys(raw)) if (!allowed.has(key)) fail("record", `UNKNOWN_FIELD_${key}`);
  if (raw.contractVersion !== DEPLOYMENT_CUSTODY_CONTRACT_VERSION
    && raw.contractVersion !== DEPLOYMENT_CUSTODY_TARGET_IDENTITY_CONTRACT_VERSION) fail("contractVersion", "UNSUPPORTED");
  const targetIdentityVersion = raw.contractVersion === DEPLOYMENT_CUSTODY_TARGET_IDENTITY_CONTRACT_VERSION;
  if (targetIdentityVersion !== (raw.targetIdentity !== undefined && raw.trustEvidence !== undefined)) {
    fail("contractVersion", "TARGET_IDENTITY_VERSION_MISMATCH");
  }
  const record = createDeploymentCustodyRecord(
    text(raw.organizationId, "organizationId", 64),
    {
      deploymentId: raw.deploymentId as string,
      environment: raw.environment as string,
      service: raw.service as string,
      sourceCommit: raw.sourceCommit as string | null,
      sourceTree: raw.sourceTree as string | null,
      sourceDiffDigest: raw.sourceDiffDigest as string | null,
      buildContextDigest: raw.buildContextDigest as string | null,
      imageDigest: raw.imageDigest as string | null,
      runtimeManifestDigest: raw.runtimeManifestDigest as string | null,
      ...(raw.targetIdentity ? { targetIdentity: raw.targetIdentity as DeploymentIdentityV1 } : {}),
      ...(raw.trustEvidence ? { trustEvidence: raw.trustEvidence as DeploymentCustodyTrustEvidenceV1 } : {}),
    },
    text(raw.recordedAt, "recordedAt", 64),
  );
  if (raw.contractVersion !== record.contractVersion) fail("contractVersion", "DERIVED_VALUE_MISMATCH");
  if (raw.classification !== record.classification) fail("classification", "DERIVED_VALUE_MISMATCH");
  if (!Array.isArray(raw.missingEdges) || raw.missingEdges.length !== record.missingEdges.length || raw.missingEdges.some((edge, index) => edge !== record.missingEdges[index])) fail("missingEdges", "DERIVED_VALUE_MISMATCH");
  if (raw.recordDigest !== record.recordDigest) fail("recordDigest", "DIGEST_MISMATCH");
  return record;
}
