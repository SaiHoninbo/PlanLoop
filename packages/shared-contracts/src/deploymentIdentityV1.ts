import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

export const DEPLOYMENT_IDENTITY_V1_SCHEMA = "planloop.deployment-identity" as const;
export const RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA = "planloop.runtime-deployment-identity" as const;
export const APPROVED_DEPLOYMENT_IDENTITY_V1_SCHEMA = "planloop.approved-deployment-identity" as const;

export const DEPLOYMENT_TARGET_V1_VALUES = ["CLOUD", "NATIVE_MCP"] as const;
export type DeploymentTargetV1 = typeof DEPLOYMENT_TARGET_V1_VALUES[number];

export interface DeploymentTargetBindingV1 {
  target: DeploymentTargetV1;
  providerId: "RAILWAY";
  projectId: string;
  projectName: string;
  environmentId: string;
  environmentName: string;
  serviceId: string;
  serviceName: string;
  repository: string;
  branch: string;
}

/** A target binding plus optional event identity expected for one deployment. */
export interface DeploymentIdentityExpectationV1 extends DeploymentTargetBindingV1 {
  deploymentId?: string;
  commitSha?: string;
  sourceTree?: string | null;
}

export interface DeploymentTargetBindingsV1 {
  CLOUD: DeploymentTargetBindingV1 & { target: "CLOUD" };
  NATIVE_MCP: DeploymentTargetBindingV1 & { target: "NATIVE_MCP" };
}

export interface DeploymentIdentityV1 extends DeploymentTargetBindingV1 {
  deploymentId: string;
  commitSha: string;
  sourceTree: string | null;
}

export interface RuntimeDeploymentIdentityV1 {
  schema: typeof RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA;
  version: 1;
  target: DeploymentTargetV1;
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
  target: DeploymentTargetV1;
  identity: DeploymentIdentityV1;
  identityDigest: string;
  sourceCustodyRecordDigest: string;
  recordDigest: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const OBJECT_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const SAFE_BRANCH = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,253}[A-Za-z0-9])?$/u;
const SAFE_REPOSITORY_PART = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/u;

function fail(field: string, reason: string): never {
  throw new Error(`DEPLOYMENT_IDENTITY_INVALID:${field}:${reason}`);
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail(field, "MUST_BE_OBJECT");
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[], field: string): void {
  const keys = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  if (keys.length !== sortedExpected.length || keys.some((key, index) => key !== sortedExpected[index])) {
    fail(field, "KEYS_MISMATCH");
  }
}

function safeText(value: unknown, field: string): string {
  if (typeof value !== "string") return fail(field, "MUST_BE_STRING");
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > 256 || /[\u0000-\u001f\u007f]/u.test(normalized)) return fail(field, "MUST_BE_BOUNDED_TEXT");
  return normalized;
}

function uuid(value: unknown, field: string): string {
  const normalized = safeText(value, field).toLowerCase();
  if (!UUID.test(normalized)) return fail(field, "MUST_BE_UUID");
  return normalized;
}

function repository(value: unknown, field: string): string {
  if (typeof value !== "string") return fail(field, "MUST_BE_REPOSITORY");
  const parts = value.trim().split("/");
  if (parts.length !== 2 || parts.some(part => !SAFE_REPOSITORY_PART.test(part))) return fail(field, "MUST_BE_REPOSITORY");
  return `${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
}

function branch(value: unknown, field: string): string {
  const normalized = safeText(value, field);
  if (!SAFE_BRANCH.test(normalized)
      || normalized.includes("..")
      || normalized.includes("//")
      || normalized.includes("@{")
      || normalized.includes("/.")
      || normalized.endsWith(".lock")) {
    return fail(field, "MUST_BE_SAFE_BRANCH");
  }
  return normalized;
}

function objectSha(value: unknown, field: string): string {
  const normalized = safeText(value, field).toLowerCase();
  if (!OBJECT_SHA.test(normalized) || /^0+$/.test(normalized)) return fail(field, "MUST_BE_NONZERO_OBJECT_SHA");
  return normalized;
}

function nullableObjectSha(value: unknown, field: string): string | null {
  if (value === null) return null;
  return objectSha(value, field);
}

function isDeploymentTarget(value: unknown): value is DeploymentTargetV1 {
  return typeof value === "string" && DEPLOYMENT_TARGET_V1_VALUES.includes(value as DeploymentTargetV1);
}

function bindingFields(binding: DeploymentTargetBindingV1): readonly (readonly [string, string])[] {
  return [
    ["target", binding.target],
    ["providerId", binding.providerId],
    ["projectId", binding.projectId],
    ["projectName", binding.projectName],
    ["environmentId", binding.environmentId],
    ["environmentName", binding.environmentName],
    ["serviceId", binding.serviceId],
    ["serviceName", binding.serviceName],
    ["repository", binding.repository],
    ["branch", binding.branch],
  ];
}

function identityFields(identity: DeploymentIdentityV1): readonly (readonly [string, string])[] {
  return [
    ...bindingFields(identity),
    ["deploymentId", identity.deploymentId],
    ["commitSha", identity.commitSha],
    ["sourceTree", identity.sourceTree ?? ""],
  ];
}

function sameBinding(left: DeploymentTargetBindingV1, right: DeploymentTargetBindingV1): boolean {
  const leftFields = bindingFields(left);
  const rightFields = bindingFields(right);
  return leftFields.every(([, value], index) => value === rightFields[index]?.[1]);
}

export function createDeploymentIdentityExpectationV1(value: unknown): DeploymentIdentityExpectationV1 {
  const record = object(value, "expectation");
  const allowed = [
    "target", "providerId", "projectId", "projectName", "environmentId", "environmentName", "serviceId", "serviceName", "repository", "branch",
    "deploymentId", "commitSha", "sourceTree",
  ];
  if (Object.keys(record).some(key => !allowed.includes(key))) return fail("expectation.keys", "UNKNOWN_FIELD");
  const binding = createDeploymentTargetBindingV1({
    target: record.target,
    providerId: record.providerId,
    projectId: record.projectId,
    projectName: record.projectName,
    environmentId: record.environmentId,
    environmentName: record.environmentName,
    serviceId: record.serviceId,
    serviceName: record.serviceName,
    repository: record.repository,
    branch: record.branch,
  });
  return {
    ...binding,
    ...(Object.hasOwn(record, "deploymentId") ? { deploymentId: uuid(record.deploymentId, "deploymentId") } : {}),
    ...(Object.hasOwn(record, "commitSha") ? { commitSha: objectSha(record.commitSha, "commitSha") } : {}),
    ...(Object.hasOwn(record, "sourceTree") ? { sourceTree: nullableObjectSha(record.sourceTree, "sourceTree") } : {}),
  };
}

export function createDeploymentTargetBindingV1(value: unknown): DeploymentTargetBindingV1 {
  const record = object(value, "binding");
  exactKeys(record, [
    "target", "providerId", "projectId", "projectName", "environmentId", "environmentName", "serviceId", "serviceName", "repository", "branch",
  ], "binding.keys");
  if (!isDeploymentTarget(record.target)) return fail("target", "UNSUPPORTED");
  if (record.providerId !== "RAILWAY") return fail("providerId", "UNSUPPORTED");
  return {
    target: record.target,
    providerId: "RAILWAY",
    projectId: uuid(record.projectId, "projectId"),
    projectName: safeText(record.projectName, "projectName"),
    environmentId: uuid(record.environmentId, "environmentId"),
    environmentName: safeText(record.environmentName, "environmentName"),
    serviceId: uuid(record.serviceId, "serviceId"),
    serviceName: safeText(record.serviceName, "serviceName"),
    repository: repository(record.repository, "repository"),
    branch: branch(record.branch, "branch"),
  };
}

export function createDeploymentTargetBindingsV1(value: unknown): DeploymentTargetBindingsV1 {
  const record = object(value, "bindings");
  exactKeys(record, ["CLOUD", "NATIVE_MCP"], "bindings.keys");
  const cloud = createDeploymentTargetBindingV1(record.CLOUD);
  const nativeMcp = createDeploymentTargetBindingV1(record.NATIVE_MCP);
  if (cloud.target !== "CLOUD") return fail("bindings.CLOUD.target", "MUST_BE_CLOUD");
  if (nativeMcp.target !== "NATIVE_MCP") return fail("bindings.NATIVE_MCP.target", "MUST_BE_NATIVE_MCP");
  if (cloud.serviceId === nativeMcp.serviceId) return fail("bindings.serviceId", "TARGETS_MUST_BE_DISTINCT");
  return { CLOUD: cloud as DeploymentTargetBindingsV1["CLOUD"], NATIVE_MCP: nativeMcp as DeploymentTargetBindingsV1["NATIVE_MCP"] };
}

export function createDeploymentIdentityV1(
  value: unknown,
  expectedBinding?: DeploymentIdentityExpectationV1,
): DeploymentIdentityV1 {
  const record = object(value, "identity");
  exactKeys(record, [
    "target", "providerId", "projectId", "projectName", "environmentId", "environmentName", "serviceId", "serviceName", "repository", "branch",
    "deploymentId", "commitSha", "sourceTree",
  ], "identity.keys");
  const binding = createDeploymentTargetBindingV1({
    target: record.target,
    providerId: record.providerId,
    projectId: record.projectId,
    projectName: record.projectName,
    environmentId: record.environmentId,
    environmentName: record.environmentName,
    serviceId: record.serviceId,
    serviceName: record.serviceName,
    repository: record.repository,
    branch: record.branch,
  });
  if (expectedBinding) {
    const expectation = createDeploymentIdentityExpectationV1(expectedBinding);
    if (!sameBinding(binding, expectation)) return fail("identity.binding", "TARGET_MISMATCH");
    if (expectation.deploymentId !== undefined && expectation.deploymentId !== uuid(record.deploymentId, "deploymentId")) {
      return fail("identity.deploymentId", "MISMATCH");
    }
    if (expectation.commitSha !== undefined && expectation.commitSha !== objectSha(record.commitSha, "commitSha")) {
      return fail("identity.commitSha", "MISMATCH");
    }
    if (Object.hasOwn(expectation, "sourceTree") && expectation.sourceTree !== nullableObjectSha(record.sourceTree, "sourceTree")) {
      return fail("identity.sourceTree", "MISMATCH");
    }
  }
  return {
    ...binding,
    deploymentId: uuid(record.deploymentId, "deploymentId"),
    commitSha: objectSha(record.commitSha, "commitSha"),
    sourceTree: nullableObjectSha(record.sourceTree, "sourceTree"),
  };
}

export function parseDeploymentIdentityV1(
  value: unknown,
  expectedBinding?: DeploymentIdentityExpectationV1,
): DeploymentIdentityV1 {
  return createDeploymentIdentityV1(value, expectedBinding);
}

export function deploymentIdentityV1Digest(value: unknown): string {
  const identity = createDeploymentIdentityV1(value);
  return createHash("sha256")
    .update(canonicalContractBytes("DEPLOYMENT_IDENTITY", identityFields(identity)))
    .digest("hex");
}

export function createRuntimeDeploymentIdentityV1(
  target: DeploymentTargetV1,
  identityValue: unknown | null,
  expectedBinding?: DeploymentIdentityExpectationV1,
): RuntimeDeploymentIdentityV1 {
  if (!isDeploymentTarget(target)) return fail("target", "UNSUPPORTED");
  if (identityValue === null) {
    return { schema: RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA, version: 1, target, status: "UNPROVEN", identity: null, identityDigest: null };
  }
  const identity = createDeploymentIdentityV1(identityValue, expectedBinding);
  if (identity.target !== target) return fail("target", "IDENTITY_TARGET_MISMATCH");
  return {
    schema: RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA,
    version: 1,
    target,
    status: "PROVEN",
    identity,
    identityDigest: deploymentIdentityV1Digest(identity),
  };
}

export function parseRuntimeDeploymentIdentityV1(
  value: unknown,
  expectedBinding?: DeploymentIdentityExpectationV1,
): RuntimeDeploymentIdentityV1 {
  const record = object(value, "runtime");
  exactKeys(record, ["schema", "version", "target", "status", "identity", "identityDigest"], "runtime.keys");
  if (record.schema !== RUNTIME_DEPLOYMENT_IDENTITY_V1_SCHEMA || record.version !== 1) return fail("runtime.version", "UNSUPPORTED");
  if (!isDeploymentTarget(record.target)) return fail("runtime.target", "UNSUPPORTED");
  if (record.status === "UNPROVEN" && record.identity === null && record.identityDigest === null) {
    if (expectedBinding && createDeploymentIdentityExpectationV1(expectedBinding).target !== record.target) {
      return fail("runtime.target", "BINDING_MISMATCH");
    }
    return createRuntimeDeploymentIdentityV1(record.target, null);
  }
  if (record.status !== "PROVEN" || typeof record.identityDigest !== "string" || !/^[a-f0-9]{64}$/u.test(record.identityDigest)) {
    return fail("runtime.status", "INVALID");
  }
  const identity = createDeploymentIdentityV1(record.identity, expectedBinding);
  if (record.target !== identity.target) return fail("runtime.target", "IDENTITY_TARGET_MISMATCH");
  const identityDigest = deploymentIdentityV1Digest(identity);
  if (record.identityDigest !== identityDigest) return fail("runtime.digest", "MISMATCH");
  return createRuntimeDeploymentIdentityV1(record.target, identity, expectedBinding);
}


export function createApprovedDeploymentIdentityV1(input: {
  approvalId: string;
  organizationId: string;
  workspaceId: string;
  approvedByUserId: string;
  approvedAt: string;
  target: DeploymentTargetV1;
  identity: unknown;
  sourceCustodyRecordDigest: string;
}): ApprovedDeploymentIdentityV1 {
  const approvalId = uuid(input.approvalId, "approvalId");
  const organizationId = uuid(input.organizationId, "organizationId");
  const workspaceId = uuid(input.workspaceId, "workspaceId");
  const approvedByUserId = uuid(input.approvedByUserId, "approvedByUserId");
  if (!isDeploymentTarget(input.target)) return fail("approved.target", "UNSUPPORTED");
  if (typeof input.approvedAt !== "string" || !Number.isFinite(Date.parse(input.approvedAt)) || new Date(input.approvedAt).toISOString() !== input.approvedAt) {
    return fail("approved.approvedAt", "INVALID_TIMESTAMP");
  }
  const identity = createDeploymentIdentityV1(input.identity);
  if (identity.target !== input.target) return fail("approved.target", "IDENTITY_TARGET_MISMATCH");
  if (identity.environmentName !== "production" || identity.branch !== "main") return fail("approved.identity", "PRODUCTION_MAIN_REQUIRED");
  if (!identity.sourceTree) return fail("approved.sourceTree", "REQUIRED");
  const sourceCustodyRecordDigest = safeText(input.sourceCustodyRecordDigest, "sourceCustodyRecordDigest").toLowerCase();
  if (!/^[a-f0-9]{64}$/u.test(sourceCustodyRecordDigest)) return fail("sourceCustodyRecordDigest", "MUST_BE_SHA256");
  const identityDigest = deploymentIdentityV1Digest(identity);
  const recordDigest = createHash("sha256").update(canonicalContractBytes("APPROVED_DEPLOYMENT_IDENTITY", [
    ["approvalId", approvalId],
    ["organizationId", organizationId],
    ["workspaceId", workspaceId],
    ["approvedByUserId", approvedByUserId],
    ["approvedAt", input.approvedAt],
    ["target", input.target],
    ["identityDigest", identityDigest],
    ["sourceCustodyRecordDigest", sourceCustodyRecordDigest],
  ])).digest("hex");
  return {
    schema: APPROVED_DEPLOYMENT_IDENTITY_V1_SCHEMA,
    version: 1,
    status: "APPROVED",
    approvalId,
    organizationId,
    workspaceId,
    approvedByUserId,
    approvedAt: input.approvedAt,
    target: input.target,
    identity,
    identityDigest,
    sourceCustodyRecordDigest,
    recordDigest,
  };
}

export function parseApprovedDeploymentIdentityV1(value: unknown): ApprovedDeploymentIdentityV1 {
  const record = object(value, "approvedDeploymentIdentity");
  exactKeys(record, [
    "schema", "version", "status", "approvalId", "organizationId", "workspaceId", "approvedByUserId", "approvedAt",
    "target", "identity", "identityDigest", "sourceCustodyRecordDigest", "recordDigest",
  ], "approvedDeploymentIdentity.keys");
  if (record.schema !== APPROVED_DEPLOYMENT_IDENTITY_V1_SCHEMA || record.version !== 1 || record.status !== "APPROVED") {
    return fail("approvedDeploymentIdentity.version", "UNSUPPORTED");
  }
  const approved = createApprovedDeploymentIdentityV1({
    approvalId: record.approvalId as string,
    organizationId: record.organizationId as string,
    workspaceId: record.workspaceId as string,
    approvedByUserId: record.approvedByUserId as string,
    approvedAt: record.approvedAt as string,
    target: record.target as DeploymentTargetV1,
    identity: record.identity,
    sourceCustodyRecordDigest: record.sourceCustodyRecordDigest as string,
  });
  if (record.identityDigest !== approved.identityDigest || record.recordDigest !== approved.recordDigest) {
    return fail("approvedDeploymentIdentity.digest", "MISMATCH");
  }
  return approved;
}
