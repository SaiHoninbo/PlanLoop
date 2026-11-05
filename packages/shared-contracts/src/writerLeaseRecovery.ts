import type { WriterLease } from "./executionCompanionBridge.js";
import { computePayloadDigest, parseWriterLease } from "./executionCompanionBridge.js";

export const WRITER_LEASE_RECOVERY_CONTRACT_VERSION = 1 as const;
export const WRITER_LEASE_RECOVERY_MAX_TTL_MS = 15 * 60_000;
export const WRITER_LEASE_RECOVERY_CLOCK_SKEW_MS = 5 * 60_000;

export type WriterLeaseCustodyResolutionStatus = "ACTIVE" | "EXPIRED" | "SUPERSEDED" | "FENCED" | "NOT_FOUND";
export type WriterLeaseAuthorityStatus = "ACTIVE" | "RELEASED" | "UNPROVEN";
export type WriterLeaseAuthorityScope = "CUSTODY_LEDGER_ONLY";
export type WriterLeaseCustodyReason =
  | "LEASE_ACTIVE"
  | "LEASE_EXPIRED_REQUIRES_FENCING"
  | "LEASE_EXPIRED_AND_FENCED"
  | "LEASE_SUPERSEDED_AND_FENCED"
  | "LEASE_RELEASED"
  | "NO_CHANGE_CLOSED"
  | "LEASE_NOT_FOUND"
  | "LEASE_ALREADY_FENCED";

export interface WriterLeaseRecoveryRequest {
  contractVersion: typeof WRITER_LEASE_RECOVERY_CONTRACT_VERSION;
  messageType: "writer.lease.recovery.request";
  requestId: string;
  correlationId: string;
  idempotencyKey: string;
  organizationId: string;
  workspaceId: string;
  repositoryBindingId: string;
  leaseId: string;
  expectedEpoch: number;
  expectedFencingToken: number;
  expectedLeaseDigest: string;
  canonicalHead: string;
  canonicalStatusDigest: string;
  fencedWorktreeDigests: readonly string[];
  overlappingPaths: readonly string[];
  requestedAt: string;
  expiresAt: string;
}

export interface WriterLeasePredecessorProjection {
  completion: "NOT_CLAIMED";
  pmPass: "NOT_CLAIMED";
  disposition: "INTERRUPTED_ORPHANED";
}

export interface WriterLeaseRecoveryProjection {
  recoveryId: string;
  idempotencyKey: string;
  requestDigest: string;
  occurredAt: string;
}

export interface WriterLeaseNoChangeClosureProjection {
  eventId: string;
  closureDigest: string;
  requestId: string;
  requestDigest: string;
  terminalAuditEventId: string;
  terminalEventDigest: string;
  terminalProofDigest: string;
  observationDigest: string;
  occurredAt: string;
}

export interface WriterLeaseCustodyReadback {
  contractVersion: typeof WRITER_LEASE_RECOVERY_CONTRACT_VERSION;
  messageType: "writer.lease.custody.readback";
  repositoryBindingId: string;
  resolutionStatus: WriterLeaseCustodyResolutionStatus;
  lease: WriterLease | null;
  writerAuthority: WriterLeaseAuthorityStatus;
  authorityScope: WriterLeaseAuthorityScope;
  reason: WriterLeaseCustodyReason;
  currentEpoch: number | null;
  currentFencingToken: number | null;
  renewalAfterRenewByObserved: boolean;
  predecessor: WriterLeasePredecessorProjection;
  nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE" | "HOLD";
  recovery: WriterLeaseRecoveryProjection | null;
  noChangeClosure?: WriterLeaseNoChangeClosureProjection;
}

export interface WriterLeaseRecoveryReadback extends WriterLeaseCustodyReadback {
  status: "RECOVERED" | "ALREADY_APPLIED";
  recovery: WriterLeaseRecoveryProjection;
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const RFC3339_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PATH = /^[^\u0000\u0001-\u001f\u007f\\]+$/;
const SAFE_KEYS = new Set([
  "contractVersion", "messageType", "requestId", "correlationId", "idempotencyKey", "organizationId", "workspaceId",
  "repositoryBindingId", "leaseId", "expectedEpoch", "expectedFencingToken", "expectedLeaseDigest", "canonicalHead",
  "canonicalStatusDigest", "fencedWorktreeDigests", "overlappingPaths", "requestedAt", "expiresAt",
]);

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid writer recovery ${field}`);
  return value as Record<string, unknown>;
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) throw new Error(`Invalid writer recovery field: ${field}`);
  return value;
}

function digest(value: unknown, field: string): string {
  if (typeof value !== "string" || !SHA256.test(value)) throw new Error(`Invalid writer recovery digest: ${field}`);
  return value;
}

function positive(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid writer recovery revision: ${field}`);
  return value;
}

function timestamp(value: unknown, field: string): string {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (typeof value !== "string" || !RFC3339_UTC.test(value) || !Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) throw new Error(`Invalid writer recovery timestamp: ${field}`);
  return value;
}

function sortedPaths(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length > 256) throw new Error(`Invalid writer recovery paths: ${field}`);
  const paths = value.map((item) => {
    if (typeof item !== "string" || item.length === 0 || item.length > 512 || item.normalize("NFC") !== item || !PATH.test(item) || item.startsWith("/") || item.includes("//") || item.split("/").some((segment) => segment === "." || segment === "..")) throw new Error(`Invalid writer recovery path: ${field}`);
    return item;
  });
  if (new Set(paths).size !== paths.length) throw new Error(`Duplicate writer recovery path: ${field}`);
  const sorted = [...paths].sort();
  if (sorted.some((path, index) => path !== paths[index])) throw new Error(`Writer recovery paths must be sorted: ${field}`);
  return paths;
}

function shaList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length > 256 || value.some((item) => typeof item !== "string" || !SHA256.test(item))) throw new Error(`Invalid writer recovery digest list: ${field}`);
  if (new Set(value).size !== value.length) throw new Error(`Duplicate writer recovery digest: ${field}`);
  if ([...value].sort().some((item, index) => item !== value[index])) throw new Error(`Writer recovery digests must be sorted: ${field}`);
  return [...value] as string[];
}

function assertTimeWindow(requestedAt: string, expiresAt: string): void {
  const issued = Date.parse(requestedAt);
  const expires = Date.parse(expiresAt);
  if (expires <= issued || expires - issued > WRITER_LEASE_RECOVERY_MAX_TTL_MS) throw new Error("Writer recovery request TTL is outside the bounded range");
}

export function parseWriterLeaseRecoveryRequest(input: unknown): WriterLeaseRecoveryRequest {
  const value = record(input, "request");
  for (const key of Object.keys(value)) if (!SAFE_KEYS.has(key)) throw new Error(`Invalid writer recovery request: unknown field ${key}`);
  if (value.contractVersion !== WRITER_LEASE_RECOVERY_CONTRACT_VERSION || value.messageType !== "writer.lease.recovery.request") throw new Error("Unsupported writer recovery request version or type");
  const requestedAt = timestamp(value.requestedAt, "requestedAt");
  const expiresAt = timestamp(value.expiresAt, "expiresAt");
  assertTimeWindow(requestedAt, expiresAt);
  const result: WriterLeaseRecoveryRequest = {
    contractVersion: WRITER_LEASE_RECOVERY_CONTRACT_VERSION,
    messageType: "writer.lease.recovery.request",
    requestId: identifier(value.requestId, "requestId"),
    correlationId: identifier(value.correlationId, "correlationId"),
    idempotencyKey: identifier(value.idempotencyKey, "idempotencyKey"),
    organizationId: identifier(value.organizationId, "organizationId"),
    workspaceId: identifier(value.workspaceId, "workspaceId"),
    repositoryBindingId: identifier(value.repositoryBindingId, "repositoryBindingId"),
    leaseId: identifier(value.leaseId, "leaseId"),
    expectedEpoch: positive(value.expectedEpoch, "expectedEpoch"),
    expectedFencingToken: positive(value.expectedFencingToken, "expectedFencingToken"),
    expectedLeaseDigest: digest(value.expectedLeaseDigest, "expectedLeaseDigest"),
    canonicalHead: typeof value.canonicalHead === "string" && HEAD.test(value.canonicalHead) ? value.canonicalHead : (() => { throw new Error("Invalid writer recovery canonicalHead"); })(),
    canonicalStatusDigest: digest(value.canonicalStatusDigest, "canonicalStatusDigest"),
    fencedWorktreeDigests: shaList(value.fencedWorktreeDigests, "fencedWorktreeDigests"),
    overlappingPaths: sortedPaths(value.overlappingPaths, "overlappingPaths"),
    requestedAt,
    expiresAt,
  };
  return result;
}

export function computeWriterLeaseDigest(lease: WriterLease): string {
  return computePayloadDigest({
    leaseId: lease.leaseId,
    ownerId: lease.ownerId,
    repositoryBindingId: lease.repositoryBindingId,
    executionRunId: lease.executionRunId,
    scopeDigest: lease.scopeDigest,
    expectedHead: lease.expectedHead,
    allowedRelativePaths: [...lease.allowedRelativePaths],
    issuedAt: lease.issuedAt,
    expiresAt: lease.expiresAt,
    renewBy: lease.renewBy,
    epoch: lease.epoch,
    fencingToken: lease.fencingToken,
  });
}

const READBACK_KEYS = new Set([
  "contractVersion", "messageType", "repositoryBindingId", "resolutionStatus", "lease", "writerAuthority", "reason", "currentEpoch", "currentFencingToken",
  "authorityScope", "renewalAfterRenewByObserved", "predecessor", "nextGoalAdmission", "recovery", "noChangeClosure", "status",
]);
const PREDECESSOR_KEYS = new Set(["completion", "pmPass", "disposition"]);
const RECOVERY_KEYS = new Set(["recoveryId", "idempotencyKey", "requestDigest", "occurredAt"]);
const NO_CHANGE_CLOSURE_KEYS = new Set(["eventId", "closureDigest", "requestId", "requestDigest", "terminalAuditEventId", "terminalEventDigest", "terminalProofDigest", "observationDigest", "occurredAt"]);

export function parseWriterLeaseRecoveryReadback(input: unknown): WriterLeaseCustodyReadback | WriterLeaseRecoveryReadback {
  const value = record(input, "readback");
  for (const key of Object.keys(value)) if (!READBACK_KEYS.has(key)) throw new Error(`Invalid writer recovery readback: unknown field ${key}`);
  if (value.contractVersion !== WRITER_LEASE_RECOVERY_CONTRACT_VERSION || value.messageType !== "writer.lease.custody.readback") throw new Error("Unsupported writer recovery readback version or type");
  const resolutionStatus = value.resolutionStatus;
  if (typeof resolutionStatus !== "string" || !(["ACTIVE", "EXPIRED", "SUPERSEDED", "FENCED", "NOT_FOUND"] as const).includes(resolutionStatus as WriterLeaseCustodyResolutionStatus)) throw new Error("Invalid writer recovery resolution status");
  const writerAuthority = value.writerAuthority;
  if (value.authorityScope !== "CUSTODY_LEDGER_ONLY") throw new Error("Invalid writer recovery authority scope");
  if (typeof writerAuthority !== "string" || !(["ACTIVE", "RELEASED", "UNPROVEN"] as const).includes(writerAuthority as WriterLeaseAuthorityStatus)) throw new Error("Invalid writer recovery authority status");
  const reason = value.reason;
  if (typeof reason !== "string" || !(["LEASE_ACTIVE", "LEASE_EXPIRED_REQUIRES_FENCING", "LEASE_EXPIRED_AND_FENCED", "LEASE_SUPERSEDED_AND_FENCED", "LEASE_RELEASED", "NO_CHANGE_CLOSED", "LEASE_NOT_FOUND", "LEASE_ALREADY_FENCED"] as const).includes(reason as WriterLeaseCustodyReason)) throw new Error("Invalid writer recovery reason");
  const predecessor = record(value.predecessor, "predecessor");
  for (const key of Object.keys(predecessor)) if (!PREDECESSOR_KEYS.has(key)) throw new Error(`Invalid writer recovery predecessor: unknown field ${key}`);
  if (predecessor.completion !== "NOT_CLAIMED" || predecessor.pmPass !== "NOT_CLAIMED" || predecessor.disposition !== "INTERRUPTED_ORPHANED") throw new Error("Writer recovery predecessor must remain unclaimed");
  if (typeof value.renewalAfterRenewByObserved !== "boolean") throw new Error("Invalid writer recovery renewal observation");
  if (value.currentEpoch !== null && (typeof value.currentEpoch !== "number" || !Number.isSafeInteger(value.currentEpoch) || value.currentEpoch < 1)) throw new Error("Invalid writer recovery current epoch");
  if (value.currentFencingToken !== null && (typeof value.currentFencingToken !== "number" || !Number.isSafeInteger(value.currentFencingToken) || value.currentFencingToken < 1)) throw new Error("Invalid writer recovery current fencing token");
  const recovery = value.recovery === null ? null : (() => {
    const item = record(value.recovery, "recovery");
    for (const key of Object.keys(item)) if (!RECOVERY_KEYS.has(key)) throw new Error(`Invalid writer recovery projection: unknown field ${key}`);
    return { recoveryId: identifier(item.recoveryId, "recoveryId"), idempotencyKey: identifier(item.idempotencyKey, "idempotencyKey"), requestDigest: digest(item.requestDigest, "requestDigest"), occurredAt: timestamp(item.occurredAt, "occurredAt") } satisfies WriterLeaseRecoveryProjection;
  })();
  const noChangeClosure = value.noChangeClosure === undefined || value.noChangeClosure === null ? null : (() => {
    const item = record(value.noChangeClosure, "noChangeClosure");
    for (const key of Object.keys(item)) if (!NO_CHANGE_CLOSURE_KEYS.has(key)) throw new Error(`Invalid writer no-change closure projection: unknown field ${key}`);
    if (Object.keys(item).length !== NO_CHANGE_CLOSURE_KEYS.size) throw new Error("Invalid writer no-change closure projection: missing field");
    return {
      eventId: identifier(item.eventId, "noChangeClosure.eventId"),
      closureDigest: digest(item.closureDigest, "noChangeClosure.closureDigest"),
      requestId: identifier(item.requestId, "noChangeClosure.requestId"),
      requestDigest: digest(item.requestDigest, "noChangeClosure.requestDigest"),
      terminalAuditEventId: identifier(item.terminalAuditEventId, "noChangeClosure.terminalAuditEventId"),
      terminalEventDigest: digest(item.terminalEventDigest, "noChangeClosure.terminalEventDigest"),
      terminalProofDigest: digest(item.terminalProofDigest, "noChangeClosure.terminalProofDigest"),
      observationDigest: digest(item.observationDigest, "noChangeClosure.observationDigest"),
      occurredAt: timestamp(item.occurredAt, "noChangeClosure.occurredAt"),
    } satisfies WriterLeaseNoChangeClosureProjection;
  })();
  const parsedLease = value.lease === null ? null : parseWriterLease(value.lease);
  if (parsedLease && parsedLease.repositoryBindingId !== value.repositoryBindingId) throw new Error("Writer recovery lease scope does not match readback");
  if (parsedLease && value.currentEpoch !== null && value.currentEpoch < parsedLease.epoch) throw new Error("Writer recovery current epoch precedes lease epoch");
  if (parsedLease && value.currentFencingToken !== null && value.currentFencingToken < parsedLease.fencingToken) throw new Error("Writer recovery current fencing token precedes lease token");
  if (value.status !== undefined && (value.status !== "RECOVERED" && value.status !== "ALREADY_APPLIED")) throw new Error("Invalid writer recovery status");
  if (value.status !== undefined && recovery === null) throw new Error("Recovered writer lease readback requires recovery metadata");
  if (value.status !== undefined && (resolutionStatus !== "FENCED" || writerAuthority !== "RELEASED" || parsedLease === null || value.nextGoalAdmission !== "HOLD" || noChangeClosure !== null || (reason !== "LEASE_EXPIRED_AND_FENCED" && reason !== "LEASE_SUPERSEDED_AND_FENCED" && reason !== "LEASE_ALREADY_FENCED"))) throw new Error("Inconsistent writer recovery result");
  const nextGoalAdmission = value.nextGoalAdmission;
  if (nextGoalAdmission !== "ALLOWED_AFTER_FRESH_BASELINE" && nextGoalAdmission !== "HOLD") throw new Error("Invalid writer recovery admission state");
  if (resolutionStatus === "NOT_FOUND" && (parsedLease !== null || writerAuthority !== "UNPROVEN" || reason !== "LEASE_NOT_FOUND" || value.currentEpoch !== null || value.currentFencingToken !== null || recovery !== null || noChangeClosure !== null || nextGoalAdmission !== "HOLD")) throw new Error("Inconsistent missing writer lease readback");
  if (resolutionStatus === "ACTIVE" && (parsedLease === null || writerAuthority !== "ACTIVE" || reason !== "LEASE_ACTIVE" || value.currentEpoch === null || value.currentFencingToken === null || recovery !== null || noChangeClosure !== null || nextGoalAdmission !== "HOLD")) throw new Error("Inconsistent active writer lease readback");
  if (resolutionStatus === "EXPIRED" && (parsedLease === null || writerAuthority !== "UNPROVEN" || reason !== "LEASE_EXPIRED_REQUIRES_FENCING" || value.currentEpoch === null || value.currentFencingToken === null || recovery !== null || noChangeClosure !== null || nextGoalAdmission !== "HOLD")) throw new Error("Inconsistent expired writer lease readback");
  if (resolutionStatus === "FENCED") {
    const releaseReady = reason === "LEASE_RELEASED" && recovery === null && noChangeClosure === null && nextGoalAdmission === "ALLOWED_AFTER_FRESH_BASELINE";
    const noChangeReady = reason === "NO_CHANGE_CLOSED" && recovery === null && noChangeClosure !== null && nextGoalAdmission === "ALLOWED_AFTER_FRESH_BASELINE";
    const recoveryHeld = (reason === "LEASE_EXPIRED_AND_FENCED" || reason === "LEASE_SUPERSEDED_AND_FENCED" || reason === "LEASE_ALREADY_FENCED")
      && recovery !== null && noChangeClosure === null && nextGoalAdmission === "HOLD";
    if (parsedLease === null || writerAuthority !== "RELEASED" || value.currentEpoch === null || value.currentFencingToken === null
      || (!releaseReady && !noChangeReady && !recoveryHeld)) throw new Error("Inconsistent fenced writer lease readback");
  }
  if (resolutionStatus === "FENCED" && value.renewalAfterRenewByObserved) throw new Error("A fenced writer lease readback cannot contain a late renewal");
  if (resolutionStatus === "FENCED" && parsedLease && (value.currentEpoch === null || value.currentFencingToken === null || value.currentEpoch <= parsedLease.epoch || value.currentFencingToken <= parsedLease.fencingToken)) throw new Error("A fenced writer lease readback must carry advanced fence counters");
  if (resolutionStatus === "SUPERSEDED") throw new Error("SUPERSEDED writer lease readback is not emitted by this contract version");
  const base = {
    contractVersion: WRITER_LEASE_RECOVERY_CONTRACT_VERSION,
    messageType: "writer.lease.custody.readback" as const,
    repositoryBindingId: identifier(value.repositoryBindingId, "repositoryBindingId"),
    resolutionStatus: resolutionStatus as WriterLeaseCustodyResolutionStatus,
    lease: parsedLease,
    writerAuthority: writerAuthority as WriterLeaseAuthorityStatus,
    authorityScope: "CUSTODY_LEDGER_ONLY" as const,
    reason: reason as WriterLeaseCustodyReason,
    currentEpoch: value.currentEpoch as number | null,
    currentFencingToken: value.currentFencingToken as number | null,
    renewalAfterRenewByObserved: value.renewalAfterRenewByObserved,
    predecessor: { completion: "NOT_CLAIMED" as const, pmPass: "NOT_CLAIMED" as const, disposition: "INTERRUPTED_ORPHANED" as const },
    nextGoalAdmission: nextGoalAdmission as "ALLOWED_AFTER_FRESH_BASELINE" | "HOLD",
    recovery,
    ...(noChangeClosure ? { noChangeClosure } : {}),
  };
  return value.status === undefined ? base : { ...base, status: value.status as "RECOVERED" | "ALREADY_APPLIED", recovery: recovery as WriterLeaseRecoveryProjection };
}
