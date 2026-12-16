import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import { CAPABILITY_OPERATION_REQUIREMENTS, CAPABILITY_OPERATION_RUNTIME_IDS } from "./capabilityOperation.js";
import { REGISTERED_CAPABILITY_IDS, type RegisteredCapabilityId } from "./capabilityPolicy.js";
import type { DeploymentTargetV1 } from "./deploymentIdentityV1.js";

export const CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1 = 1 as const;
export const CAPABILITY_LIFECYCLE_SOURCE_V1 = "CLOUD_AUTHORITATIVE" as const;

export type CapabilityLifecycleStatusV1 =
  | "CANDIDATE"
  | "INTEGRATION_IN_PROGRESS"
  | "PUBLISHED"
  | "WITHDRAWN"
  | "RETIRED";

export interface CapabilityIntegrationReferenceV1 {
  runtimeId: string;
  sourceCommit: string;
  integrationDigest: string;
}

export interface CapabilityPublicationRecordV1 {
  publicationRevision: number;
  /** Catalog revision whose integration references the evidence attests. */
  sourceRevision: number;
  publishedAt: string;
  publishedByPlatformOwnerId: string;
  evidenceDigest: string;
}

/** A catalog item is discoverable independently of whether it is selectable. */
export interface CapabilityLifecycleRecordV1 {
  contractVersion: typeof CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1;
  capabilityId: string;
  parentCapabilityId: string | null;
  categoryId: string;
  displayName: string;
  summary: string;
  status: CapabilityLifecycleStatusV1;
  revision: number;
  supportedRuntimeIds: readonly string[];
  integrations: readonly CapabilityIntegrationReferenceV1[];
  publication: CapabilityPublicationRecordV1 | null;
}

export interface CapabilityLifecycleGraphV1 {
  contractVersion: typeof CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1;
  revision: number;
  capabilities: readonly CapabilityLifecycleRecordV1[];
}

/**
 * This readback is an internal Cloud projection of independently stored
 * integration, deployment, and verifier evidence. Request bodies must never
 * be used as this value. Parsing validates its shape; the Cloud service must
 * source it from its authoritative evidence stores.
 */
export interface CapabilityRuntimeEvidenceReadbackV1 {
  contractVersion: typeof CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1;
  source: typeof CAPABILITY_LIFECYCLE_SOURCE_V1;
  executionAuthority: false;
  capabilityId: string;
  runtimeId: string;
  readAt: string;
  validUntil: string;
  integration: {
    sourceCommit: string;
    integrationDigest: string;
  };
  deployment: {
    status: "PROVEN" | "UNPROVEN";
    target: DeploymentTargetV1;
    deploymentId: string;
    sourceCommit: string;
    sourceTree: string;
    identityDigest: string;
    approvedIdentityDigest: string;
    artifactDigest: string;
  };
  verification: {
    status: "PASS" | "FAIL" | "UNAVAILABLE";
    sourceCommit: string;
    integrationDigest: string;
    deploymentIdentityDigest: string;
    artifactDigest: string;
    verifierId: string;
    verifierVersion: string;
    policyDigest: string;
    reportDigest: string;
    verifiedAt: string;
  };
}

export type CapabilityPublicationBlockerV1 =
  | "CAPABILITY_NOT_PUBLISHABLE"
  | "RUNTIME_OPERATION_NOT_MAPPED"
  | "SUPPORTED_RUNTIME_REQUIRED"
  | "INTEGRATION_REFERENCE_MISSING"
  | "RUNTIME_READBACK_MISSING"
  | "RUNTIME_READBACK_AMBIGUOUS"
  | "INTEGRATION_EVIDENCE_MISMATCH"
  | "DEPLOYMENT_NOT_PROVEN"
  | "DEPLOYMENT_EVIDENCE_MISMATCH"
  | "VERIFICATION_NOT_PASSED"
  | "VERIFICATION_EVIDENCE_MISMATCH"
  | "EVIDENCE_EXPIRED";

export interface CapabilityPublicationReadinessV1 {
  contractVersion: typeof CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1;
  capabilityId: string;
  evaluatedAt: string;
  canPublish: boolean;
  blockers: readonly CapabilityPublicationBlockerV1[];
  evidenceDigest: string | null;
}

type UnknownRecord = Record<string, unknown>;

const ID = /^[A-Za-z][A-Za-z0-9._:-]{1,127}$/u;
const ACTOR_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DIGEST = /^[a-f0-9]{64}$/u;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const STATUSES = ["CANDIDATE", "INTEGRATION_IN_PROGRESS", "PUBLISHED", "WITHDRAWN", "RETIRED"] as const;

function object(value: unknown, name: string): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value as UnknownRecord;
}

function exactKeys(value: UnknownRecord, keys: readonly string[], name: string): void {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${name} has an unexpected shape`);
  }
}

function text(value: unknown, name: string, maxBytes = 512): string {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()
    || Buffer.byteLength(value, "utf8") > maxBytes || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${name} is invalid`);
  }
  return value;
}

function identifier(value: unknown, name: string): string {
  const result = text(value, name, 128);
  if (!ID.test(result)) throw new Error(`${name} is invalid`);
  return result;
}

function deploymentIdentifier(value: unknown, name: string): string {
  const result = text(value, name, 128);
  if (!ID.test(result) && !UUID.test(result)) throw new Error(`${name} is invalid`);
  return result;
}

function actorIdentifier(value: unknown, name: string): string {
  const result = text(value, name, 128);
  if (!ACTOR_ID.test(result)) throw new Error(`${name} is invalid`);
  return result;
}

function digest(value: unknown, name: string): string {
  if (typeof value !== "string" || !DIGEST.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function commit(value: unknown, name: string): string {
  if (typeof value !== "string" || !COMMIT.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function timestamp(value: unknown, name: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))
    || new Date(value).toISOString() !== value) {
    throw new Error(`${name} is invalid`);
  }
  return value;
}

function positiveInteger(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) throw new Error(`${name} is invalid`);
  return Number(value);
}

function parseIntegration(value: unknown, index: number): CapabilityIntegrationReferenceV1 {
  const raw = object(value, `integrations[${index}]`);
  exactKeys(raw, ["runtimeId", "sourceCommit", "integrationDigest"], `integrations[${index}]`);
  return Object.freeze({
    runtimeId: identifier(raw.runtimeId, `integrations[${index}].runtimeId`),
    sourceCommit: commit(raw.sourceCommit, `integrations[${index}].sourceCommit`),
    integrationDigest: digest(raw.integrationDigest, `integrations[${index}].integrationDigest`),
  });
}

function parsePublication(value: unknown): CapabilityPublicationRecordV1 | null {
  if (value === null) return null;
  const raw = object(value, "publication");
  exactKeys(raw, ["publicationRevision", "sourceRevision", "publishedAt", "publishedByPlatformOwnerId", "evidenceDigest"], "publication");
  return Object.freeze({
    publicationRevision: positiveInteger(raw.publicationRevision, "publication.publicationRevision"),
    sourceRevision: positiveInteger(raw.sourceRevision, "publication.sourceRevision"),
    publishedAt: timestamp(raw.publishedAt, "publication.publishedAt"),
    publishedByPlatformOwnerId: actorIdentifier(raw.publishedByPlatformOwnerId, "publication.publishedByPlatformOwnerId"),
    evidenceDigest: digest(raw.evidenceDigest, "publication.evidenceDigest"),
  });
}

const LIFECYCLE_TRANSITIONS: Readonly<Record<CapabilityLifecycleStatusV1, readonly CapabilityLifecycleStatusV1[]>> = {
  CANDIDATE: ["CANDIDATE", "INTEGRATION_IN_PROGRESS", "RETIRED"],
  INTEGRATION_IN_PROGRESS: ["CANDIDATE", "INTEGRATION_IN_PROGRESS", "PUBLISHED", "WITHDRAWN", "RETIRED"],
  PUBLISHED: ["WITHDRAWN", "RETIRED"],
  WITHDRAWN: ["WITHDRAWN", "CANDIDATE", "INTEGRATION_IN_PROGRESS", "RETIRED"],
  RETIRED: [],
};

/** Enforces monotonic revision and terminal retirement across catalog writes. */
export function assertCapabilityLifecycleTransitionV1(previousValue: unknown, nextValue: unknown): void {
  const previous = parseCapabilityLifecycleRecordV1(previousValue);
  const next = parseCapabilityLifecycleRecordV1(nextValue);
  if (next.capabilityId !== previous.capabilityId) throw new Error("capability identity cannot change during lifecycle transition");
  if (next.revision !== previous.revision + 1) throw new Error("capability lifecycle revision must advance by exactly one");
  if (!LIFECYCLE_TRANSITIONS[previous.status].includes(next.status)) {
    throw new Error(previous.status === "RETIRED"
      ? "retired capabilities are terminal"
      : `capability lifecycle transition is invalid: ${previous.status} -> ${next.status}`);
  }
}

export function parseCapabilityLifecycleRecordV1(value: unknown): CapabilityLifecycleRecordV1 {
  const raw = object(value, "CapabilityLifecycleRecordV1");
  exactKeys(raw, [
    "contractVersion", "capabilityId", "parentCapabilityId", "categoryId", "displayName", "summary",
    "status", "revision", "supportedRuntimeIds", "integrations", "publication",
  ], "CapabilityLifecycleRecordV1");
  if (raw.contractVersion !== CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1
    || !(STATUSES as readonly unknown[]).includes(raw.status)) {
    throw new Error("CapabilityLifecycleRecordV1 version or status is invalid");
  }
  const capabilityId = identifier(raw.capabilityId, "capabilityId");
  const parentCapabilityId = raw.parentCapabilityId === null ? null : identifier(raw.parentCapabilityId, "parentCapabilityId");
  if (parentCapabilityId === capabilityId) throw new Error("a capability cannot be its own parent");
  if (!Array.isArray(raw.supportedRuntimeIds) || raw.supportedRuntimeIds.length > 128
    || !Array.isArray(raw.integrations) || raw.integrations.length > 128) {
    throw new Error("capability runtime collections are invalid");
  }
  const supportedRuntimeIds = raw.supportedRuntimeIds.map((item, index) => identifier(item, `supportedRuntimeIds[${index}]`));
  const integrations = raw.integrations.map(parseIntegration);
  if (new Set(supportedRuntimeIds).size !== supportedRuntimeIds.length
    || new Set(integrations.map(item => item.runtimeId)).size !== integrations.length
    || integrations.some(item => !supportedRuntimeIds.includes(item.runtimeId))) {
    throw new Error("capability runtime declarations are duplicated or inconsistent");
  }
  const publication = parsePublication(raw.publication);
  const status = raw.status as CapabilityLifecycleStatusV1;
  if ((status === "PUBLISHED") !== (publication !== null)) {
    throw new Error("published capability state must match its publication record");
  }
  if (publication && publication.sourceRevision !== positiveInteger(raw.revision, "revision") - 1) {
    throw new Error("published capability evidence must attest the immediately preceding catalog revision");
  }
  return Object.freeze({
    contractVersion: CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1,
    capabilityId,
    parentCapabilityId,
    categoryId: identifier(raw.categoryId, "categoryId"),
    displayName: text(raw.displayName, "displayName", 256),
    summary: text(raw.summary, "summary", 4_096),
    status,
    revision: positiveInteger(raw.revision, "revision"),
    supportedRuntimeIds: Object.freeze(supportedRuntimeIds),
    integrations: Object.freeze(integrations),
    publication,
  });
}

export function parseCapabilityLifecycleGraphV1(value: unknown): CapabilityLifecycleGraphV1 {
  const raw = object(value, "CapabilityLifecycleGraphV1");
  exactKeys(raw, ["contractVersion", "revision", "capabilities"], "CapabilityLifecycleGraphV1");
  if (raw.contractVersion !== CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1
    || !Array.isArray(raw.capabilities) || raw.capabilities.length > 10_000) {
    throw new Error("CapabilityLifecycleGraphV1 version or capabilities are invalid");
  }
  const capabilities = raw.capabilities.map(parseCapabilityLifecycleRecordV1);
  const byId = new Map(capabilities.map(capability => [capability.capabilityId, capability]));
  if (byId.size !== capabilities.length) throw new Error("capability IDs must be unique");
  for (const capability of capabilities) {
    if (capability.parentCapabilityId !== null && !byId.has(capability.parentCapabilityId)) {
      throw new Error(`capability parent is missing: ${capability.parentCapabilityId}`);
    }
  }
  const complete = new Set<string>();
  for (const capability of capabilities) {
    let current: CapabilityLifecycleRecordV1 | undefined = capability;
    const path = new Set<string>();
    while (current) {
      if (path.has(current.capabilityId)) throw new Error("capability graph contains a parent cycle");
      if (complete.has(current.capabilityId)) break;
      path.add(current.capabilityId);
      current = current.parentCapabilityId === null ? undefined : byId.get(current.parentCapabilityId);
    }
    for (const id of path) complete.add(id);
  }
  return Object.freeze({
    contractVersion: CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1,
    revision: positiveInteger(raw.revision, "revision"),
    capabilities: Object.freeze(capabilities),
  });
}

export function parseCapabilityRuntimeEvidenceReadbackV1(value: unknown): CapabilityRuntimeEvidenceReadbackV1 {
  const raw = object(value, "CapabilityRuntimeEvidenceReadbackV1");
  exactKeys(raw, [
    "contractVersion", "source", "executionAuthority", "capabilityId", "runtimeId", "readAt", "validUntil",
    "integration", "deployment", "verification",
  ], "CapabilityRuntimeEvidenceReadbackV1");
  if (raw.contractVersion !== CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1
    || raw.source !== CAPABILITY_LIFECYCLE_SOURCE_V1 || raw.executionAuthority !== false) {
    throw new Error("capability evidence readback source or authority is invalid");
  }
  const readAt = timestamp(raw.readAt, "readAt");
  const validUntil = timestamp(raw.validUntil, "validUntil");
  if (Date.parse(validUntil) <= Date.parse(readAt)) throw new Error("capability evidence validity window is invalid");
  const integrationRaw = object(raw.integration, "integration");
  exactKeys(integrationRaw, ["sourceCommit", "integrationDigest"], "integration");
  const deploymentRaw = object(raw.deployment, "deployment");
  exactKeys(deploymentRaw, ["status", "target", "deploymentId", "sourceCommit", "sourceTree", "identityDigest", "approvedIdentityDigest", "artifactDigest"], "deployment");
  if (deploymentRaw.status !== "PROVEN" && deploymentRaw.status !== "UNPROVEN") throw new Error("deployment status is invalid");
  if (deploymentRaw.target !== "CLOUD" && deploymentRaw.target !== "NATIVE_MCP") throw new Error("deployment target is invalid");
  const verificationRaw = object(raw.verification, "verification");
  exactKeys(verificationRaw, [
    "status", "sourceCommit", "integrationDigest", "deploymentIdentityDigest", "artifactDigest",
    "verifierId", "verifierVersion", "policyDigest", "reportDigest", "verifiedAt",
  ], "verification");
  if (verificationRaw.status !== "PASS" && verificationRaw.status !== "FAIL" && verificationRaw.status !== "UNAVAILABLE") {
    throw new Error("verification status is invalid");
  }
  return Object.freeze({
    contractVersion: CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1,
    source: CAPABILITY_LIFECYCLE_SOURCE_V1,
    executionAuthority: false,
    capabilityId: identifier(raw.capabilityId, "capabilityId"),
    runtimeId: identifier(raw.runtimeId, "runtimeId"),
    readAt,
    validUntil,
    integration: Object.freeze({
      sourceCommit: commit(integrationRaw.sourceCommit, "integration.sourceCommit"),
      integrationDigest: digest(integrationRaw.integrationDigest, "integration.integrationDigest"),
    }),
    deployment: Object.freeze({
      status: deploymentRaw.status,
      target: deploymentRaw.target,
      deploymentId: deploymentIdentifier(deploymentRaw.deploymentId, "deployment.deploymentId"),
      sourceCommit: commit(deploymentRaw.sourceCommit, "deployment.sourceCommit"),
      sourceTree: commit(deploymentRaw.sourceTree, "deployment.sourceTree"),
      identityDigest: digest(deploymentRaw.identityDigest, "deployment.identityDigest"),
      approvedIdentityDigest: digest(deploymentRaw.approvedIdentityDigest, "deployment.approvedIdentityDigest"),
      artifactDigest: digest(deploymentRaw.artifactDigest, "deployment.artifactDigest"),
    }),
    verification: Object.freeze({
      status: verificationRaw.status,
      sourceCommit: commit(verificationRaw.sourceCommit, "verification.sourceCommit"),
      integrationDigest: digest(verificationRaw.integrationDigest, "verification.integrationDigest"),
      deploymentIdentityDigest: digest(verificationRaw.deploymentIdentityDigest, "verification.deploymentIdentityDigest"),
      artifactDigest: digest(verificationRaw.artifactDigest, "verification.artifactDigest"),
      verifierId: identifier(verificationRaw.verifierId, "verification.verifierId"),
      verifierVersion: text(verificationRaw.verifierVersion, "verification.verifierVersion", 128),
      policyDigest: digest(verificationRaw.policyDigest, "verification.policyDigest"),
      reportDigest: digest(verificationRaw.reportDigest, "verification.reportDigest"),
      verifiedAt: timestamp(verificationRaw.verifiedAt, "verification.verifiedAt"),
    }),
  });
}

/** True only when a capability is part of the deployed source operation map. */
export function hasMappedCapabilityOperationV1(capabilityId: string): boolean {
  if (!(REGISTERED_CAPABILITY_IDS as readonly string[]).includes(capabilityId)) return false;
  return Object.values(CAPABILITY_OPERATION_REQUIREMENTS).some(requirement => {
    const required: readonly string[] = typeof requirement === "string" ? [requirement] : requirement;
    return required.includes(capabilityId as RegisteredCapabilityId);
  });
}

/** True only when a mapped operation for this capability is implemented by the declared runtime. */
export function hasMappedCapabilityRuntimeV1(capabilityId: string, runtimeId: string): boolean {
  if (!(REGISTERED_CAPABILITY_IDS as readonly string[]).includes(capabilityId)) return false;
  return (Object.keys(CAPABILITY_OPERATION_REQUIREMENTS) as Array<keyof typeof CAPABILITY_OPERATION_REQUIREMENTS>).some(operation => {
    const requirement = CAPABILITY_OPERATION_REQUIREMENTS[operation];
    const required: readonly string[] = typeof requirement === "string" ? [requirement] : requirement;
    const runtimes: readonly string[] = CAPABILITY_OPERATION_RUNTIME_IDS[operation];
    return required.includes(capabilityId) && runtimes.includes(runtimeId);
  });
}

/** Maps known Cloud service runtime labels to their explicit deployment target. */
export function deploymentTargetForCapabilityRuntimeV1(runtimeId: string): DeploymentTargetV1 | null {
  if (runtimeId === "planloop-cloud") return "CLOUD";
  if (runtimeId === "planloop-mcp" || runtimeId === "planloop-cloud-native-mcp") return "NATIVE_MCP";
  return null;
}

/** A published item stays selectable only while its current evidence is valid. */
export function isCapabilitySelectableV1(input: {
  capability: unknown;
  runtimeReadbacks: readonly unknown[];
  now?: number;
}): boolean {
  const capability = parseCapabilityLifecycleRecordV1(input.capability);
  if (capability.status !== "PUBLISHED" || !capability.publication) return false;
  const currentEvidence = evaluateCapabilityPublicationReadinessV1({
    capability: {
      ...capability,
      revision: capability.publication.sourceRevision,
      status: "INTEGRATION_IN_PROGRESS",
      publication: null,
    },
    runtimeReadbacks: input.runtimeReadbacks,
    now: input.now,
  });
  return currentEvidence.canPublish && currentEvidence.evidenceDigest === capability.publication.evidenceDigest;
}

export function evaluateCapabilityPublicationReadinessV1(input: {
  capability: unknown;
  runtimeReadbacks: readonly unknown[];
  now?: number;
}): CapabilityPublicationReadinessV1 {
  const capability = parseCapabilityLifecycleRecordV1(input.capability);
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error("now is invalid");
  const evaluatedAt = new Date(now).toISOString();
  const blockers = new Set<CapabilityPublicationBlockerV1>();
  const parsedReadbacks: CapabilityRuntimeEvidenceReadbackV1[] = [];
  for (const value of input.runtimeReadbacks) {
    try { parsedReadbacks.push(parseCapabilityRuntimeEvidenceReadbackV1(value)); }
    catch { /* Invalid readbacks cannot satisfy any publication requirement. */ }
  }

  if (capability.status === "PUBLISHED" || capability.status === "WITHDRAWN" || capability.status === "RETIRED") blockers.add("CAPABILITY_NOT_PUBLISHABLE");
  if (!hasMappedCapabilityOperationV1(capability.capabilityId)) blockers.add("RUNTIME_OPERATION_NOT_MAPPED");
  if (capability.supportedRuntimeIds.length === 0) blockers.add("SUPPORTED_RUNTIME_REQUIRED");
  const matchedEvidence: CapabilityRuntimeEvidenceReadbackV1[] = [];
  for (const runtimeId of capability.supportedRuntimeIds) {
    if (!hasMappedCapabilityRuntimeV1(capability.capabilityId, runtimeId)) blockers.add("RUNTIME_OPERATION_NOT_MAPPED");
    const integration = capability.integrations.find(item => item.runtimeId === runtimeId);
    if (!integration) {
      blockers.add("INTEGRATION_REFERENCE_MISSING");
      continue;
    }
    const candidates = parsedReadbacks.filter(readback => readback.capabilityId === capability.capabilityId && readback.runtimeId === runtimeId);
    if (candidates.length === 0) {
      blockers.add("RUNTIME_READBACK_MISSING");
      continue;
    }
    if (candidates.length !== 1) {
      blockers.add("RUNTIME_READBACK_AMBIGUOUS");
      continue;
    }
    const readback = candidates[0];
    const sourceMatches = readback.integration.integrationDigest === integration.integrationDigest
      && readback.integration.sourceCommit === integration.sourceCommit;
    if (!sourceMatches) blockers.add("INTEGRATION_EVIDENCE_MISMATCH");
    if (readback.deployment.status !== "PROVEN") blockers.add("DEPLOYMENT_NOT_PROVEN");
    if (readback.deployment.sourceCommit !== integration.sourceCommit
      || readback.deployment.target !== deploymentTargetForCapabilityRuntimeV1(runtimeId)
      || !readback.deployment.sourceTree) blockers.add("DEPLOYMENT_EVIDENCE_MISMATCH");
    if (readback.verification.status !== "PASS") blockers.add("VERIFICATION_NOT_PASSED");
    if (readback.verification.sourceCommit !== integration.sourceCommit
      || readback.verification.integrationDigest !== integration.integrationDigest
      || readback.verification.deploymentIdentityDigest !== readback.deployment.approvedIdentityDigest) {
      blockers.add("VERIFICATION_EVIDENCE_MISMATCH");
    }
    if (Date.parse(readback.validUntil) <= now) blockers.add("EVIDENCE_EXPIRED");
    matchedEvidence.push(readback);
  }

  const orderedBlockers = [...blockers].sort();
  const canPublish = orderedBlockers.length === 0;
  const evidenceDigest = canPublish
    ? createHash("sha256").update(canonicalJson({
      capabilityId: capability.capabilityId,
      revision: capability.revision,
      runtimeEvidence: matchedEvidence
        .sort((left, right) => left.runtimeId.localeCompare(right.runtimeId))
        .map(readback => ({
          capabilityId: readback.capabilityId,
          runtimeId: readback.runtimeId,
          integration: readback.integration,
          deployment: readback.deployment,
          verification: {
            status: readback.verification.status,
            sourceCommit: readback.verification.sourceCommit,
            integrationDigest: readback.verification.integrationDigest,
            deploymentIdentityDigest: readback.verification.deploymentIdentityDigest,
            artifactDigest: readback.verification.artifactDigest,
            verifierId: readback.verification.verifierId,
            verifierVersion: readback.verification.verifierVersion,
            policyDigest: readback.verification.policyDigest,
            reportDigest: readback.verification.reportDigest,
          },
        })),
    }), "utf8").digest("hex")
    : null;
  return Object.freeze({
    contractVersion: CAPABILITY_LIFECYCLE_CONTRACT_VERSION_V1,
    capabilityId: capability.capabilityId,
    evaluatedAt,
    canPublish,
    blockers: Object.freeze(orderedBlockers),
    evidenceDigest,
  });
}
