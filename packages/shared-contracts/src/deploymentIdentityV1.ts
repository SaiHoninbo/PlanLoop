import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

export const DEPLOYMENT_IDENTITY_V1_SCHEMA = "planloop.deployment-identity" as const;
export const RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA = "planloop.runtime-deployment-identity" as const;
export const APPROVED_DEPLOYMENT_IDENTITY_V1_SCHEMA = "planloop.approved-deployment-identity" as const;

export interface DeploymentIdentityV1 {
  providerId: string;
  projectId: string;
  projectName: string;
  environmentId: string;
  environmentName: string;
  serviceId: string;
  serviceName: string;
  deploymentId: string;
  commitSha: string;
  branch: string;
}

export interface RuntimeDeploymentIdentityV1 {
  schema: typeof RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA;
  version: 1;
  status: "PROVEN" | "UNPROVEN";
  identity: DeploymentIdentityV1 | null;
  identityDigest: string | null;
}

export interface ApprovedDeploymentIdentityV1 {
  schema: typeof APPROVED_DEPLOYMENT_IDENTITY_V1_SCHEMA;
  version: 1;
  status: "APPROVED";
  approvalId: string;
  organizationId: string;
  workspaceId: string;
  approvedByUserId: string;
  approvedAt: string;
  identity: DeploymentIdentityV1;
  identityDigest: string;
  sourceCustodyRecordDigest: string;
  recordDigest: string;
}

const SHA1 = /^[a-f0-9]{40}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/u;
const SAFE_BRANCH = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,253}[A-Za-z0-9])?$/u;

function invalid(field: string): never {
  throw new Error(`DEPLOYMENT_IDENTITY_INVALID:${field}`);
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") return invalid(field);
  const result = value.trim();
  if (!result || result.length > 256 || /[\u0000-\u001f\u007f]/u.test(result) || !SAFE_ID.test(result)) return invalid(field);
  return result;
}

function branch(value: unknown): string {
  const result = text(value, "branch");
  if (!SAFE_BRANCH.test(result) || result.includes("..") || result.includes("//") || result.includes("@{") || result.includes("/.") || result.endsWith(".lock")) return invalid("branch");
  return result;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[], field: string): void {
  const keys = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  if (keys.length !== sortedExpected.length || keys.some((key, index) => key !== sortedExpected[index])) invalid(field);
}

function identityFields(identity: DeploymentIdentityV1): readonly (readonly [string, string])[] {
  return [
    ["providerId", identity.providerId],
    ["projectId", identity.projectId],
    ["projectName", identity.projectName],
    ["environmentId", identity.environmentId],
    ["environmentName", identity.environmentName],
    ["serviceId", identity.serviceId],
    ["serviceName", identity.serviceName],
    ["deploymentId", identity.deploymentId],
    ["commitSha", identity.commitSha],
    ["branch", identity.branch],
  ];
}

export function parseDeploymentIdentityV1(value: unknown): DeploymentIdentityV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("identity");
  const record = value as Record<string, unknown>;
  exactKeys(record, ["providerId", "projectId", "projectName", "environmentId", "environmentName", "serviceId", "serviceName", "deploymentId", "commitSha", "branch"], "identity.keys");
  const commitSha = text(record.commitSha, "commitSha").toLowerCase();
  if (!SHA1.test(commitSha)) invalid("commitSha");
  return {
    providerId: text(record.providerId, "providerId").toUpperCase(),
    projectId: text(record.projectId, "projectId"),
    projectName: text(record.projectName, "projectName"),
    environmentId: text(record.environmentId, "environmentId"),
    environmentName: text(record.environmentName, "environmentName"),
    serviceId: text(record.serviceId, "serviceId"),
    serviceName: text(record.serviceName, "serviceName"),
    deploymentId: text(record.deploymentId, "deploymentId"),
    commitSha,
    branch: branch(record.branch),
  };
}

export function deploymentIdentityV1Digest(value: unknown): string {
  const identity = parseDeploymentIdentityV1(value);
  return createHash("sha256").update(canonicalContractBytes("DEPLOYMENT_IDENTITY", identityFields(identity))).digest("hex");
}

export function createRuntimeDeploymentIdentityV1(identityValue: unknown | null): RuntimeDeploymentIdentityV1 {
  if (identityValue === null) {
    return { schema: RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA, version: 1, status: "UNPROVEN", identity: null, identityDigest: null };
  }
  const identity = parseDeploymentIdentityV1(identityValue);
  return {
    schema: RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA,
    version: 1,
    status: "PROVEN",
    identity,
    identityDigest: deploymentIdentityV1Digest(identity),
  };
}

export function parseRuntimeDeploymentIdentityV1(value: unknown): RuntimeDeploymentIdentityV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("runtime");
  const record = value as Record<string, unknown>;
  exactKeys(record, ["schema", "version", "status", "identity", "identityDigest"], "runtime.keys");
  if (record.schema !== RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA || record.version !== 1) return invalid("runtime.version");
  if (record.status === "UNPROVEN" && record.identity === null && record.identityDigest === null) return createRuntimeDeploymentIdentityV1(null);
  if (record.status !== "PROVEN" || typeof record.identityDigest !== "string" || !SHA256.test(record.identityDigest)) return invalid("runtime.status");
  const identity = parseDeploymentIdentityV1(record.identity);
  const identityDigest = deploymentIdentityV1Digest(identity);
  if (record.identityDigest !== identityDigest) return invalid("runtime.digest");
  return { schema: RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA, version: 1, status: "PROVEN", identity, identityDigest };
}

export function createApprovedDeploymentIdentityV1(input: {
  approvalId: string;
  organizationId: string;
  workspaceId: string;
  approvedByUserId: string;
  approvedAt: string;
  identity: unknown;
  sourceCustodyRecordDigest: string;
}): ApprovedDeploymentIdentityV1 {
  const approvalId = text(input.approvalId, "approvalId");
  const organizationId = text(input.organizationId, "organizationId").toLowerCase();
  const workspaceId = text(input.workspaceId, "workspaceId").toLowerCase();
  const approvedByUserId = text(input.approvedByUserId, "approvedByUserId").toLowerCase();
  if (!UUID.test(approvalId) || !UUID.test(organizationId) || !UUID.test(workspaceId) || !UUID.test(approvedByUserId)) invalid("approval.scope");
  if (typeof input.approvedAt !== "string" || !Number.isFinite(Date.parse(input.approvedAt)) || new Date(input.approvedAt).toISOString() !== input.approvedAt) invalid("approvedAt");
  const identity = parseDeploymentIdentityV1(input.identity);
  const sourceCustodyRecordDigest = text(input.sourceCustodyRecordDigest, "sourceCustodyRecordDigest").toLowerCase();
  if (!SHA256.test(sourceCustodyRecordDigest)) invalid("sourceCustodyRecordDigest");
  const identityDigest = deploymentIdentityV1Digest(identity);
  const recordFields = [
    ["approvalId", approvalId], ["organizationId", organizationId], ["workspaceId", workspaceId],
    ["approvedByUserId", approvedByUserId], ["approvedAt", input.approvedAt], ["identityDigest", identityDigest],
    ["sourceCustodyRecordDigest", sourceCustodyRecordDigest],
  ] as const;
  const recordDigest = createHash("sha256").update(canonicalContractBytes("APPROVED_DEPLOYMENT_IDENTITY", recordFields)).digest("hex");
  return {
    schema: APPROVED_DEPLOYMENT_IDENTITY_V1_SCHEMA,
    version: 1,
    status: "APPROVED",
    approvalId,
    organizationId,
    workspaceId,
    approvedByUserId,
    approvedAt: input.approvedAt,
    identity,
    identityDigest,
    sourceCustodyRecordDigest,
    recordDigest,
  };
}

export function parseApprovedDeploymentIdentityV1(value: unknown): ApprovedDeploymentIdentityV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("approval");
  const record = value as Record<string, unknown>;
  exactKeys(record, ["schema", "version", "status", "approvalId", "organizationId", "workspaceId", "approvedByUserId", "approvedAt", "identity", "identityDigest", "sourceCustodyRecordDigest", "recordDigest"], "approval.keys");
  if (record.schema !== APPROVED_DEPLOYMENT_IDENTITY_V1_SCHEMA || record.version !== 1 || record.status !== "APPROVED") return invalid("approval.version");
  const approved = createApprovedDeploymentIdentityV1({
    approvalId: text(record.approvalId, "approvalId"),
    organizationId: text(record.organizationId, "organizationId"),
    workspaceId: text(record.workspaceId, "workspaceId"),
    approvedByUserId: text(record.approvedByUserId, "approvedByUserId"),
    approvedAt: typeof record.approvedAt === "string" ? record.approvedAt : invalid("approvedAt"),
    identity: record.identity,
    sourceCustodyRecordDigest: text(record.sourceCustodyRecordDigest, "sourceCustodyRecordDigest"),
  });
  if (record.identityDigest !== approved.identityDigest || record.recordDigest !== approved.recordDigest) return invalid("approval.digest");
  return approved;
}
