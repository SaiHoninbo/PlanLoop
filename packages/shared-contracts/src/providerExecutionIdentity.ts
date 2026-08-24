import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";
import { canonicalJson } from "./goalBinding.js";

/**
 * A provider execution identity is deliberately separate from PlanLoop's
 * `codexGoalId` field.  In particular, a provider-native thread is a valid
 * execution identity, but it is never a Goal identity.
 */
export const PROVIDER_EXECUTION_IDENTITY_CONTRACT_VERSION = 1 as const;
export const PROVIDER_EXECUTION_IDENTITY_TYPES = ["GOAL_ID", "THREAD_ID"] as const;
export type ProviderExecutionIdentityType = typeof PROVIDER_EXECUTION_IDENTITY_TYPES[number];

export const PROVIDER_EXECUTION_LIFECYCLE_STATES = ["ACTIVE", "BLOCKED", "COMPLETE"] as const;
export type ProviderExecutionLifecycleState = typeof PROVIDER_EXECUTION_LIFECYCLE_STATES[number];

export const PROVIDER_EXECUTION_GPL_MA_MODES = ["MULTI_AGENT", "HYBRID", "SERIAL_DEGRADED"] as const;
export type ProviderExecutionGplMaMode = typeof PROVIDER_EXECUTION_GPL_MA_MODES[number];

export interface ProviderExecutionPlanLoopBinding {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  membershipId: string;
  repositoryId: string;
  goalId: string;
  goalVersionId: string;
  goalRepoBindingId: string;
  providerGoalId: string | null;
  providerThreadId: string;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
}

export interface ProviderExecutionDurableReadback {
  confirmed: true;
  source: "PROVIDER_NATIVE";
  observedAt: string;
}

export interface ProviderExecutionObjectiveBinding {
  objective: string;
  exact: true;
}

export interface ProviderExecutionLifecycleStateReadback {
  state: ProviderExecutionLifecycleState;
  readable: true;
  observedAt: string;
}

export interface ProviderExecutionAttestation {
  attestationId: string;
  evidenceDigest: string;
  provenance: "DEVICE_ATTESTED_PROVIDER_OBSERVATION" | "PROVIDER_NATIVE_DURABLE_READBACK";
  observedAt: string;
  expiresAt: string;
}

export interface ProviderExecutionSingleWriter {
  enforced: true;
  writerId: string;
}

export interface ProviderExecutionGplMa {
  admitted: true;
  mode: ProviderExecutionGplMaMode;
  sourceWriterId: string;
  reviewerIds: string[];
  verifierIds: string[];
}

export interface ProviderExecutionHistoryPreservation {
  preserved: true;
  predecessorIdentityDigest: string | null;
}

export interface ProviderExecutionCollisionGuard {
  scope: "PROVIDER_EXECUTION_IDENTITY";
  identityKey: string;
  identityDigest: string;
}

export interface ProviderExecutionIdentity {
  contractVersion: typeof PROVIDER_EXECUTION_IDENTITY_CONTRACT_VERSION;
  provider: string;
  identityType: ProviderExecutionIdentityType;
  identityValue: string;
  providerNative: true;
  durableReadback: ProviderExecutionDurableReadback;
  objectiveBinding: ProviderExecutionObjectiveBinding;
  lifecycleStateReadback: ProviderExecutionLifecycleStateReadback;
  planloopBinding: ProviderExecutionPlanLoopBinding;
  authorityRevision: number;
  attestation: ProviderExecutionAttestation;
  historyPreservation: ProviderExecutionHistoryPreservation;
  singleWriter: ProviderExecutionSingleWriter;
  gplMa: ProviderExecutionGplMa;
  collisionGuard: ProviderExecutionCollisionGuard;
}

type IdentityCore = Omit<ProviderExecutionIdentity, "collisionGuard">;
type IdentityDigestInput = IdentityCore | ProviderExecutionIdentity;

const IDENTITY_TYPES: readonly string[] = PROVIDER_EXECUTION_IDENTITY_TYPES;
const LIFECYCLE_STATES: readonly string[] = PROVIDER_EXECUTION_LIFECYCLE_STATES;
const GPL_MA_MODES: readonly string[] = PROVIDER_EXECUTION_GPL_MA_MODES;
const DIGEST = /^[a-f0-9]{64}$/;
const MAX_TEXT = 512;

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!(key in value)) throw new Error(`${name} is missing ${key}`);
}

function text(value: unknown, name: string, max = MAX_TEXT): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max || value.trim() !== value) throw new Error(`${name} must be a bounded non-empty string`);
  return value;
}

function digest(value: unknown, name: string): string {
  if (typeof value !== "string" || !DIGEST.test(value)) throw new Error(`${name} must be a lowercase SHA-256 digest`);
  return value;
}

function timestamp(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${name} must be an ISO timestamp with an explicit offset`);
  return value;
}

function positive(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
  const list = value.map((entry, index) => text(entry, `${name}[${index}]`));
  if (new Set(list).size !== list.length) throw new Error(`${name} must not contain duplicates`);
  return list;
}

function parsePlanLoopBinding(input: unknown): ProviderExecutionPlanLoopBinding {
  const value = record(input, "planloopBinding");
  exact(value, [
    "organizationId", "workspaceId", "sessionId", "deviceId", "membershipId", "repositoryId",
    "goalId", "goalVersionId", "goalRepoBindingId", "providerGoalId", "providerThreadId",
    "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest",
  ], "planloopBinding");
  const binding = {
    organizationId: text(value.organizationId, "planloopBinding.organizationId"),
    workspaceId: text(value.workspaceId, "planloopBinding.workspaceId"),
    sessionId: text(value.sessionId, "planloopBinding.sessionId"),
    deviceId: text(value.deviceId, "planloopBinding.deviceId"),
    membershipId: text(value.membershipId, "planloopBinding.membershipId"),
    repositoryId: text(value.repositoryId, "planloopBinding.repositoryId"),
    goalId: text(value.goalId, "planloopBinding.goalId"),
    goalVersionId: text(value.goalVersionId, "planloopBinding.goalVersionId"),
    goalRepoBindingId: text(value.goalRepoBindingId, "planloopBinding.goalRepoBindingId"),
    providerGoalId: value.providerGoalId === null ? null : text(value.providerGoalId, "planloopBinding.providerGoalId"),
    providerThreadId: text(value.providerThreadId, "planloopBinding.providerThreadId"),
    canonicalRemoteIdentity: text(value.canonicalRemoteIdentity, "planloopBinding.canonicalRemoteIdentity", 2048),
    branch: text(value.branch, "planloopBinding.branch", 255),
    inheritedHead: text(value.inheritedHead, "planloopBinding.inheritedHead"),
    inheritedStatusDigest: digest(value.inheritedStatusDigest, "planloopBinding.inheritedStatusDigest"),
  };
  if (binding.providerGoalId !== null && binding.providerGoalId === binding.providerThreadId) throw new Error("provider Goal and thread identities must remain distinct");
  return binding;
}

function parseDurableReadback(input: unknown): ProviderExecutionDurableReadback {
  const value = record(input, "durableReadback");
  exact(value, ["confirmed", "source", "observedAt"], "durableReadback");
  if (value.confirmed !== true || value.source !== "PROVIDER_NATIVE") throw new Error("durable provider-native readback is required");
  return { confirmed: true, source: "PROVIDER_NATIVE", observedAt: timestamp(value.observedAt, "durableReadback.observedAt") };
}

function parseObjectiveBinding(input: unknown): ProviderExecutionObjectiveBinding {
  const value = record(input, "objectiveBinding");
  exact(value, ["objective", "exact"], "objectiveBinding");
  if (value.exact !== true) throw new Error("objective binding must be exact");
  return { objective: text(value.objective, "objectiveBinding.objective", 4096), exact: true };
}

function parseLifecycleStateReadback(input: unknown): ProviderExecutionLifecycleStateReadback {
  const value = record(input, "lifecycleStateReadback");
  exact(value, ["state", "readable", "observedAt"], "lifecycleStateReadback");
  if (typeof value.state !== "string" || !LIFECYCLE_STATES.includes(value.state)) throw new Error("invalid provider lifecycle state");
  if (value.readable !== true) throw new Error("lifecycle state readback must be readable");
  return { state: value.state as ProviderExecutionLifecycleState, readable: true, observedAt: timestamp(value.observedAt, "lifecycleStateReadback.observedAt") };
}

function parseAttestation(input: unknown): ProviderExecutionAttestation {
  const value = record(input, "attestation");
  exact(value, ["attestationId", "evidenceDigest", "provenance", "observedAt", "expiresAt"], "attestation");
  if (value.provenance !== "DEVICE_ATTESTED_PROVIDER_OBSERVATION" && value.provenance !== "PROVIDER_NATIVE_DURABLE_READBACK") throw new Error("invalid provider attestation provenance");
  const observedAt = timestamp(value.observedAt, "attestation.observedAt");
  const expiresAt = timestamp(value.expiresAt, "attestation.expiresAt");
  if (Date.parse(expiresAt) <= Date.parse(observedAt)) throw new Error("provider attestation must expire after observation");
  return {
    attestationId: text(value.attestationId, "attestation.attestationId"),
    evidenceDigest: digest(value.evidenceDigest, "attestation.evidenceDigest"),
    provenance: value.provenance as ProviderExecutionAttestation["provenance"],
    observedAt,
    expiresAt,
  };
}

function parseHistoryPreservation(input: unknown): ProviderExecutionHistoryPreservation {
  const value = record(input, "historyPreservation");
  exact(value, ["preserved", "predecessorIdentityDigest"], "historyPreservation");
  if (value.preserved !== true) throw new Error("provider identity history must be preserved");
  return { preserved: true, predecessorIdentityDigest: value.predecessorIdentityDigest === null ? null : digest(value.predecessorIdentityDigest, "historyPreservation.predecessorIdentityDigest") };
}

function parseSingleWriter(input: unknown): ProviderExecutionSingleWriter {
  const value = record(input, "singleWriter");
  exact(value, ["enforced", "writerId"], "singleWriter");
  if (value.enforced !== true) throw new Error("single-writer enforcement is required");
  return { enforced: true, writerId: text(value.writerId, "singleWriter.writerId") };
}

function parseGplMa(input: unknown): ProviderExecutionGplMa {
  const value = record(input, "gplMa");
  exact(value, ["admitted", "mode", "sourceWriterId", "reviewerIds", "verifierIds"], "gplMa");
  if (value.admitted !== true || typeof value.mode !== "string" || !GPL_MA_MODES.includes(value.mode)) throw new Error("valid GPL-MA admission is required");
  const reviewerIds = stringList(value.reviewerIds, "gplMa.reviewerIds");
  const verifierIds = stringList(value.verifierIds, "gplMa.verifierIds");
  if (value.mode === "MULTI_AGENT" && (!reviewerIds.length || !verifierIds.length)) throw new Error("MULTI_AGENT requires reviewers and verifiers");
  return { admitted: true, mode: value.mode as ProviderExecutionGplMaMode, sourceWriterId: text(value.sourceWriterId, "gplMa.sourceWriterId"), reviewerIds, verifierIds };
}

function identityKey(identity: Pick<ProviderExecutionIdentity, "provider" | "identityType" | "identityValue">): string {
  return canonicalJson([identity.provider, identity.identityType, identity.identityValue]);
}

function coreForDigest(identity: IdentityDigestInput): IdentityCore {
  const { collisionGuard: _collisionGuard, ...core } = identity as ProviderExecutionIdentity;
  return core;
}

/**
 * The collision guard is intentionally excluded from the bytes being hashed:
 * it carries the digest and including it would create a circular value.  A
 * parser validates that the supplied guard exactly matches these bytes.
 */
export function canonicalProviderExecutionIdentityBytes(identity: IdentityDigestInput): Uint8Array {
  const core = coreForDigest(identity);
  return canonicalContractBytes("PROVIDER_EXECUTION_IDENTITY", [
    ["contractVersion", String(core.contractVersion)],
    ["identity", canonicalJson(core)],
  ]);
}

export function digestProviderExecutionIdentity(identity: IdentityDigestInput): string {
  return createHash("sha256").update(canonicalProviderExecutionIdentityBytes(identity)).digest("hex");
}

export function providerExecutionIdentityKey(identity: Pick<ProviderExecutionIdentity, "provider" | "identityType" | "identityValue">): string {
  return identityKey(identity);
}

export function parseProviderExecutionIdentity(input: unknown): ProviderExecutionIdentity {
  const value = record(input, "providerExecutionIdentity");
  exact(value, [
    "contractVersion", "provider", "identityType", "identityValue", "providerNative", "durableReadback",
    "objectiveBinding", "lifecycleStateReadback", "planloopBinding", "authorityRevision", "attestation",
    "historyPreservation", "singleWriter", "gplMa", "collisionGuard",
  ], "providerExecutionIdentity");
  if (value.contractVersion !== PROVIDER_EXECUTION_IDENTITY_CONTRACT_VERSION) throw new Error("unsupported provider execution identity contract version");
  if (value.providerNative !== true) throw new Error("provider-native identity is required");
  if (typeof value.identityType !== "string" || !IDENTITY_TYPES.includes(value.identityType)) throw new Error("unsupported provider execution identity type");

  const provider = text(value.provider, "provider", 128);
  const identityType = value.identityType as ProviderExecutionIdentityType;
  const identityValue = text(value.identityValue, "identityValue");
  const planloopBinding = parsePlanLoopBinding(value.planloopBinding);
  if (identityType === "THREAD_ID" && planloopBinding.providerThreadId !== identityValue) throw new Error("THREAD_ID must map to providerThreadId, never codexGoalId");
  if (identityType === "GOAL_ID" && (planloopBinding.providerGoalId === null || planloopBinding.providerGoalId !== identityValue)) throw new Error("GOAL_ID must map to a non-null providerGoalId");
  if (identityType === "THREAD_ID" && planloopBinding.providerGoalId !== null && planloopBinding.providerGoalId === identityValue) throw new Error("THREAD_ID must not be written as providerGoalId or codexGoalId");

  const core: IdentityCore = {
    contractVersion: PROVIDER_EXECUTION_IDENTITY_CONTRACT_VERSION,
    provider,
    identityType,
    identityValue,
    providerNative: true,
    durableReadback: parseDurableReadback(value.durableReadback),
    objectiveBinding: parseObjectiveBinding(value.objectiveBinding),
    lifecycleStateReadback: parseLifecycleStateReadback(value.lifecycleStateReadback),
    planloopBinding,
    authorityRevision: positive(value.authorityRevision, "authorityRevision"),
    attestation: parseAttestation(value.attestation),
    historyPreservation: parseHistoryPreservation(value.historyPreservation),
    singleWriter: parseSingleWriter(value.singleWriter),
    gplMa: parseGplMa(value.gplMa),
  };
  if (core.singleWriter.writerId !== core.gplMa.sourceWriterId) throw new Error("single-writer and GPL-MA source writer identities must match");

  const collision = record(value.collisionGuard, "collisionGuard");
  exact(collision, ["scope", "identityKey", "identityDigest"], "collisionGuard");
  if (collision.scope !== "PROVIDER_EXECUTION_IDENTITY") throw new Error("invalid provider execution identity collision scope");
  const expectedKey = identityKey(core);
  if (collision.identityKey !== expectedKey) throw new Error("provider execution identity collision key mismatch");
  if (collision.identityDigest !== digestProviderExecutionIdentity(core)) throw new Error("provider execution identity digest mismatch");

  return {
    ...core,
    collisionGuard: {
      scope: "PROVIDER_EXECUTION_IDENTITY",
      identityKey: expectedKey,
      identityDigest: collision.identityDigest as string,
    },
  };
}
