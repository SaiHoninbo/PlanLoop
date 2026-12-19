import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  computePayloadDigest,
  isExactGoalGitCustodyCandidateCommit,
  isRelativePathWithinAllowedPath,
  parseGoalGitCustodyEvaluationInput,
  parseGoalGitCustodyObservationV1,
  parseGoalGitCustodyObservationV2,
  goalGitLifecycleReconciliationV2MatchesObservation,
  parseWriterLease,
  parseWriterLeaseNoChangeObservationV1,
  parseWriterLeaseNoChangeTerminalWorkspaceObservation,
  writerLeaseNoChangeObservationV1EnvelopeDigest,
  remoteContainsGoalGitCustodyCommit,
  type ExecutionAdmissionObservationV1ProofPayload,
  type WriterLease,
  type WriterLeaseNoChangeObservationV1Envelope,
  type WriterLeaseNoChangeTerminalWorkspaceObservationV1,
} from "@planloop/shared-contracts";
import {
  computeWriterLeaseDigest,
  parseWriterLeaseRecoveryRequest,
  WRITER_LEASE_RECOVERY_MAX_TTL_MS,
  WRITER_LEASE_RECOVERY_CLOCK_SKEW_MS,
  canonicalWriterLeaseRenewalProofV1Bytes,
  type WriterLeaseCustodyReadback,
  type WriterLeaseRecoveryReadback,
  type WriterLeaseRecoveryRequest,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { RepositoryObservationNonceInput } from "./authoritySnapshotService.js";
import { expectedCommitTreeAuthorityMatchesFacts } from "./expectedCommitTreeAuthorityService.js";
import { GOAL_GIT_CUSTODY_OBSERVATION_V1_PROFILE, verifySignedRepositoryObservationV2 } from "./repositoryObservationV2.js";

export const WRITER_LEASE_LEDGER_ACTIONS = [
  "WRITER_LEASE_ISSUED",
  "WRITER_LEASE_RENEWED",
  "WRITER_LEASE_TERMINAL_RECORDED",
  "WRITER_LEASE_FENCED",
  "WRITER_LEASE_RELEASED",
  "WRITER_LEASE_NO_CHANGE_CLOSED",
] as const;
export type WriterLeaseLedgerAction = typeof WRITER_LEASE_LEDGER_ACTIONS[number];
export const WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS = "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS";
export const WRITER_LEASE_RENEWAL_EARLY_WINDOW_MS = 60_000;
export const UNSTARTED_WRITER_RECOVERY_AUTHORIZATION_PREFIX = "unstarted-writer-recovery:";
const WRITER_LEASE_LEDGER_KEYS = new Set(["schemaVersion", "action", "organizationId", "workspaceId", "repositoryBindingId", "lease", "occurredAt", "actorUserId", "currentEpoch", "currentFencingToken", "recovery", "terminal"]);
const WRITER_LEASE_LEDGER_V2_KEYS = new Set([...WRITER_LEASE_LEDGER_KEYS, "admission"]);
const WRITER_LEASE_LEDGER_V3_KEYS = WRITER_LEASE_LEDGER_V2_KEYS;
const WRITER_LEASE_LEDGER_V4_KEYS = WRITER_LEASE_LEDGER_V2_KEYS;
const WRITER_LEASE_LEDGER_V5_KEYS = WRITER_LEASE_LEDGER_V2_KEYS;
const WRITER_LEASE_LEDGER_V6_KEYS = WRITER_LEASE_LEDGER_V2_KEYS;
const WRITER_LEASE_LEDGER_V7_KEYS = new Set([...WRITER_LEASE_LEDGER_KEYS, "integrationProof"]);
const WRITER_LEASE_LEDGER_V10_KEYS = new Set([...WRITER_LEASE_LEDGER_KEYS, "renewalProof", "noChangeClosure"]);
const WRITER_LEASE_LEDGER_V11_KEYS = new Set([...WRITER_LEASE_LEDGER_KEYS, "admission"]);
const WRITER_LEASE_RENEWAL_PROOF_KEYS = new Set([
  "proofVersion", "purpose", "httpMethod", "requestPath", "requestId", "nonce", "issuedAt",
  "organizationId", "workspaceId", "sessionId", "deviceId", "goalId", "goalVersionId", "repositoryId",
  "repositoryBindingId", "jobId", "executionRunId", "leaseId", "expectedEpoch", "expectedFencingToken",
  "expectedExpiresAt", "expectedRenewBy", "locationRevision", "locationPathDigest", "devicePublicKeyHash",
  "requestDigest", "proofDigest", "deviceKeySignature",
]);
const WRITER_LEASE_REPLACEMENT_KEYS = new Set([...WRITER_LEASE_LEDGER_V3_KEYS, "replacement"]);
const FIRST_REPLACEMENT_KEYS = new Set(["jobId", "predecessorLeaseId", "fenceRecoveryId", "companionObservationDigest"]);
const SECOND_REPLACEMENT_KEYS = new Set([...FIRST_REPLACEMENT_KEYS, "recoveryStage", "authorizationRef"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const WRITER_LEASE_RECOVERY_KEYS = new Set(["recoveryId", "idempotencyKey", "requestDigest", "reason", "canonicalHead", "canonicalStatusDigest", "fencedWorktreeDigests", "overlappingPaths"]);
const WRITER_LEASE_TERMINAL_KEYS = new Set(["terminalProofDigest", "canonicalHead", "changedPathsDigest", "terminalAt"]);
const WRITER_LEASE_TERMINAL_V4_KEYS = new Set([...WRITER_LEASE_TERMINAL_KEYS, "executionStatus"]);
const WRITER_LEASE_TERMINAL_V5_KEYS = new Set([...WRITER_LEASE_TERMINAL_V4_KEYS, "testSummary", "buildSummary"]);
const WRITER_LEASE_TERMINAL_V6_KEYS = new Set([...WRITER_LEASE_TERMINAL_V5_KEYS, "candidateContentDigest"]);
const WRITER_LEASE_INTEGRATION_PROOF_KEYS = new Set([
  "organizationId", "workspaceId", "repositoryBindingId", "goalId", "jobId", "executionRunId",
  "writerLeaseId", "writerEpoch", "writerFencingToken", "terminalProofDigest", "candidateContentDigest", "custodyId",
  "revision", "decisionDigest", "observedAt",
]);
const WRITER_LEASE_NO_CHANGE_CLOSURE_KEYS = new Set([
  "schemaVersion", "closureEventId", "closureDigest", "closedAt", "requestId", "requestDigest",
  "terminalAuditEventId", "terminalEventDigest", "terminalProofDigest", "observationDigest", "observation",
]);
const RFC3339_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PATH = /^[^\u0000\u0001-\u001f\u007f\\]+$/;

export interface WriterLeaseLedgerEvent {
  action: WriterLeaseLedgerAction;
  organizationId: string;
  workspaceId: string;
  repositoryBindingId: string;
  lease: WriterLease;
  occurredAt: string;
  actorUserId: string | null;
  currentEpoch: number;
  currentFencingToken: number;
  recovery: {
    recoveryId: string;
    idempotencyKey: string;
    requestDigest: string;
    reason: "LEASE_EXPIRED_AND_FENCED" | "LEASE_SUPERSEDED_AND_FENCED" | "LEASE_ALREADY_FENCED";
    canonicalHead: string;
    canonicalStatusDigest: string;
    fencedWorktreeDigests: readonly string[];
    overlappingPaths: readonly string[];
  } | null;
  terminal?: {
    terminalProofDigest: string;
    canonicalHead: string;
    changedPathsDigest: string;
    terminalAt: string;
    executionStatus?: "completed" | "interrupted" | "failed" | "cancelled";
    testSummary?: string | null;
    buildSummary?: string | null;
    candidateContentDigest?: string;
  } | null;
  /** Present only on a versioned WRITER_LEASE_ISSUED admission event. */
  admission?: WriterLeaseAdmissionReceipt;
  /** Present on new releases after Cloud has read the exact latest integration custody revision. */
  integrationProof?: WriterLeaseIntegrationProof;
  /** Verifiable device-signed request that authorized a same-Run renewal. */
  renewalProof?: WriterLeaseRenewalProofReceipt;
  replacement?: UnstartedWriterLeaseReplacement;
  /** Present only on a candidate-free WRITER_LEASE_NO_CHANGE_CLOSED V10 event. */
  noChangeClosure?: WriterLeaseNoChangeClosure;
  /** Persisted AuditEvent row ID; omitted from the legacy event metadata payload. */
  auditEventId?: string;
}

export interface WriterLeaseNoChangeClosure {
  schemaVersion: 1;
  closureEventId: string;
  closureDigest: string;
  closedAt: string;
  requestId: string;
  requestDigest: string;
  terminalAuditEventId: string;
  terminalEventDigest: string;
  terminalProofDigest: string;
  observationDigest: string;
  observation: WriterLeaseNoChangeObservationV1Envelope;
}

export interface WriterLeaseRenewalProofReceipt {
  proofVersion: 1;
  purpose: "PLANLOOP_WRITER_LEASE_RENEWAL_V1";
  httpMethod: "POST";
  requestPath: "/v1/writer-leases/renew";
  requestId: string;
  nonce: string;
  issuedAt: string;
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryId: string;
  repositoryBindingId: string;
  jobId: string;
  executionRunId: string;
  leaseId: string;
  expectedEpoch: number;
  expectedFencingToken: number;
  expectedExpiresAt: string;
  expectedRenewBy: string;
  locationRevision: number;
  locationPathDigest: string;
  devicePublicKeyHash: string;
  requestDigest: string;
  proofDigest: string;
  deviceKeySignature: string;
}

export type UnstartedWriterLeaseReplacement = {
  jobId: string;
  predecessorLeaseId: string;
  fenceRecoveryId: string;
  companionObservationDigest: string;
} & ({ recoveryStage?: undefined; authorizationRef?: undefined } | { recoveryStage: 2; authorizationRef: string });

export interface WriterLeaseIntegrationProofRequest {
  organizationId: string;
  workspaceId: string;
  repositoryBindingId: string;
  goalId: string;
  jobId: string;
  executionRunId: string;
  leaseId: string;
  expectedEpoch: number;
  expectedFencingToken: number;
  expectedLeaseDigest: string;
  terminalProofDigest: string;
  candidateContentDigest: string;
  integrationCustodyRevision: number;
}

export interface WriterLeaseIntegrationProof {
  organizationId: string;
  workspaceId: string;
  repositoryBindingId: string;
  goalId: string;
  jobId: string;
  executionRunId: string;
  writerLeaseId: string;
  writerEpoch: number;
  writerFencingToken: number;
  terminalProofDigest: string;
  candidateContentDigest: string;
  custodyId: string;
  revision: number;
  decisionDigest: string;
  observedAt: string;
}

export interface WriterLeaseAdmissionReceipt {
  requestId: string;
  requestDigest: string;
  scopeApprovalId: string;
  scopeDigest: string;
  /** Present on V3 and later admission receipts. */
  sessionId?: string;
  repositoryObservation?: WriterLeaseAdmissionRepositoryObservation;
}

export type WriterLeaseAdmissionRepositoryObservation = Pick<
  ExecutionAdmissionObservationV1ProofPayload, "branch" | "head" | "statusDigest" | "worktreeIdentity"
>;

export interface WriterLeaseCustodyScope {
  organizationId: string;
  workspaceId: string;
  repositoryBindingId: string;
  actorUserId?: string;
}

export interface WriterLeaseRecoveryInput extends Omit<WriterLeaseRecoveryRequest, "contractVersion" | "messageType" | "requestId" | "correlationId" | "requestedAt" | "expiresAt"> {
  actorUserId: string;
  requestId?: string;
  correlationId?: string;
  requestedAt?: string;
  expiresAt?: string;
  now?: number;
}

export interface WriterLeaseLedgerStore {
  listEvents(scope: WriterLeaseCustodyScope): Promise<readonly WriterLeaseLedgerEvent[]>;
  appendEvent(event: WriterLeaseLedgerEvent, appendGuard?: (appendAt: number) => void): Promise<void>;
  findAdmissionIssue?(input: { organizationId: string; requestId: string }): Promise<WriterLeaseLedgerEvent | null>;
  withScopeLock?<T>(scope: WriterLeaseCustodyScope, work: (store: WriterLeaseLedgerStore) => Promise<T>): Promise<T>;
  readIntegrationProof?(input: WriterLeaseIntegrationProofRequest): Promise<WriterLeaseIntegrationProof | null>;
  readNoChangeTerminalBinding?(input: WriterLeaseNoChangeTerminalBindingQuery): Promise<WriterLeaseNoChangeTerminalBinding | null>;
  consumeNoChangeObservationNonce?(input: RepositoryObservationNonceInput): Promise<void>;
}
export type WriterLeaseCustodyStore = WriterLeaseLedgerStore;
export type WriterLeaseCustodyReadStore = Pick<WriterLeaseLedgerStore, "listEvents"> & {
  withScopeLock?: WriterLeaseLedgerStore["withScopeLock"];
};

export function requireScopeLock(store: WriterLeaseLedgerStore): NonNullable<WriterLeaseLedgerStore["withScopeLock"]> {
  if (!store.withScopeLock) throw domain("WRITER_LEASE_SERIALIZATION_REQUIRED", "writer lease mutation requires a serializable custody scope lock", 503);
  return store.withScopeLock.bind(store);
}

function domain(code: string, message: string, status = 409): CloudDomainError {
  return new CloudDomainError(code, message, status);
}

function scopeKey(scope: WriterLeaseCustodyScope): string {
  return `${scope.organizationId}:${scope.workspaceId}:${scope.repositoryBindingId}`;
}

function eventSchemaVersion(event: WriterLeaseLedgerEvent): 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 {
  if (event.admission?.repositoryObservation !== undefined) return 11;
  if (event.renewalProof !== undefined || event.noChangeClosure !== undefined) return 10;
  if (event.replacement?.recoveryStage === 2) return 9;
  if (event.replacement !== undefined) return 8;
  if (event.integrationProof !== undefined) return 7;
  if (event.terminal?.candidateContentDigest !== undefined) return 6;
  if (event.terminal?.testSummary !== undefined || event.terminal?.buildSummary !== undefined) return 5;
  if (event.terminal?.executionStatus) return 4;
  return event.admission?.sessionId ? 3 : event.admission ? 2 : 1;
}

function eventMetadata(event: WriterLeaseLedgerEvent): Record<string, unknown> {
  return {
    schemaVersion: eventSchemaVersion(event),
    action: event.action,
    organizationId: event.organizationId,
    workspaceId: event.workspaceId,
    repositoryBindingId: event.repositoryBindingId,
    lease: event.lease,
    occurredAt: event.occurredAt,
    currentEpoch: event.currentEpoch,
    currentFencingToken: event.currentFencingToken,
    recovery: event.recovery,
    terminal: event.terminal,
    ...(event.admission ? { admission: event.admission } : {}),
    ...(event.integrationProof ? { integrationProof: event.integrationProof } : {}),
    ...(event.renewalProof ? { renewalProof: event.renewalProof } : {}),
    ...(event.replacement ? { replacement: event.replacement } : {}),
    ...(event.noChangeClosure ? { noChangeClosure: event.noChangeClosure } : {}),
  };
}

function noChangeClosureRequestDigest(observationDigest: string): string {
  return computePayloadDigest({
    domain: "WRITER_LEASE_NO_CHANGE_CLOSURE_REQUEST_V1",
    observationDigest,
  });
}

function noChangeClosureEventDigest(closure: WriterLeaseNoChangeClosure): string {
  const { closureDigest: _closureDigest, ...payload } = closure;
  return computePayloadDigest({
    domain: "WRITER_LEASE_NO_CHANGE_CLOSED_EVENT_V1",
    ...payload,
  });
}

export function computeWriterLeaseTerminalEventDigest(event: WriterLeaseLedgerEvent): string {
  if (!event.auditEventId) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "terminal WriterLease event has no persisted AuditEvent identity", 500);
  return computePayloadDigest({
    domain: "WRITER_LEASE_TERMINAL_AUDIT_EVENT_V1",
    auditEventId: event.auditEventId,
    action: event.action,
    organizationId: event.organizationId,
    workspaceId: event.workspaceId,
    repositoryBindingId: event.repositoryBindingId,
    lease: event.lease,
    occurredAt: event.occurredAt,
    actorUserId: event.actorUserId,
    currentEpoch: event.currentEpoch,
    currentFencingToken: event.currentFencingToken,
    recovery: event.recovery,
    terminal: event.terminal,
  });
}

function parseNoChangeClosure(value: unknown): WriterLeaseNoChangeClosure {
  if (!isRecord(value) || !hasExactKeys(value, WRITER_LEASE_NO_CHANGE_CLOSURE_KEYS)) {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "no-change closure metadata has missing or unknown fields", 500);
  }
  let observation: WriterLeaseNoChangeObservationV1Envelope;
  try {
    observation = parseWriterLeaseNoChangeObservationV1(value.observation);
  } catch {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "no-change closure observation is invalid", 500);
  }
  const closure: WriterLeaseNoChangeClosure = {
    schemaVersion: value.schemaVersion as 1,
    closureEventId: value.closureEventId as string,
    closureDigest: value.closureDigest as string,
    closedAt: value.closedAt as string,
    requestId: value.requestId as string,
    requestDigest: value.requestDigest as string,
    terminalAuditEventId: value.terminalAuditEventId as string,
    terminalEventDigest: value.terminalEventDigest as string,
    terminalProofDigest: value.terminalProofDigest as string,
    observationDigest: value.observationDigest as string,
    observation,
  };
  const isUUID = (candidate: unknown) => typeof candidate === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(candidate);
  if (closure.schemaVersion !== 1 || !isUUID(closure.closureEventId) || !isUUID(closure.terminalAuditEventId)
    || closure.closedAt !== strictTimestamp(closure.closedAt, "no-change closure closedAt")
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(closure.requestId)
    || !/^[a-f0-9]{64}$/u.test(closure.requestDigest)
    || !/^[a-f0-9]{64}$/u.test(closure.terminalEventDigest)
    || !/^[a-f0-9]{64}$/u.test(closure.terminalProofDigest)
    || !/^[a-f0-9]{64}$/u.test(closure.observationDigest)
    || closure.requestId !== observation.facts.requestId
    || closure.terminalProofDigest !== observation.facts.terminalProofDigest
    || closure.observationDigest !== writerLeaseNoChangeObservationV1EnvelopeDigest(observation)
    || closure.requestDigest !== noChangeClosureRequestDigest(closure.observationDigest)
    || closure.closureDigest !== noChangeClosureEventDigest(closure)) {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "no-change closure event identity or digest is invalid", 500);
  }
  return closure;
}

function parseLedgerEventForWrite(event: WriterLeaseLedgerEvent): WriterLeaseLedgerEvent {
  const { auditEventId: _auditEventId, ...persisted } = event;
  return parseLedgerEvent({ schemaVersion: eventSchemaVersion(event), ...persisted });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (isRecord(value)) return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`)
    .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function jsonDigest(value: unknown): string {
  return createHash("sha256").update(stableSerialize(value)).digest("hex");
}

function hasExactKeys(value: Record<string, unknown>, keys: Set<string>): boolean {
  return keys.size === Object.keys(value).length && [...keys].every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function validRelativePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && value.normalize("NFC") === value && PATH.test(value) && !value.startsWith("/") && !value.includes("//") && !value.split("/").some((segment) => segment === "." || segment === "..");
}

function pathWithinLease(path: string, allowed: readonly string[]): boolean {
  return allowed.some((root) => isRelativePathWithinAllowedPath(path, root));
}

function strictTimestamp(value: unknown, field: string): string {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (typeof value !== "string" || !RFC3339_UTC.test(value) || !Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", `writer lease ${field} is invalid`, 500);
  return value;
}

function parseAdmissionRepositoryObservation(value: unknown, expectedHead: string): WriterLeaseAdmissionRepositoryObservation {
  const observationKeys = new Set(["branch", "head", "statusDigest", "worktreeIdentity"]);
  const identityKeys = new Set(["pathDigest", "device", "inode", "locationRevision"]);
  const validDigest = (digest: unknown): digest is string => typeof digest === "string" && /^[a-f0-9]{64}$/u.test(digest);
  const validIdentifier = (id: unknown): id is string => typeof id === "string" && /^\d{1,32}$/u.test(id);
  if (!isRecord(value) || !hasExactKeys(value, observationKeys) || typeof value.branch !== "string"
    || value.branch.length < 1 || value.branch.length > 256 || /[\u0000-\u001f\u007f]/u.test(value.branch)
    || typeof value.head !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value.head) || value.head !== expectedHead
    || !validDigest(value.statusDigest) || !isRecord(value.worktreeIdentity) || !hasExactKeys(value.worktreeIdentity, identityKeys)) {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease original repository observation is invalid", 500);
  }
  const { pathDigest, device, inode, locationRevision } = value.worktreeIdentity;
  if (!validDigest(pathDigest) || !validIdentifier(device) || !validIdentifier(inode)
    || typeof locationRevision !== "number" || !Number.isSafeInteger(locationRevision) || locationRevision < 1) {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease original worktree identity is invalid", 500);
  }
  return Object.freeze({
    branch: value.branch,
    head: value.head,
    statusDigest: value.statusDigest,
    worktreeIdentity: Object.freeze({ pathDigest, device, inode, locationRevision }),
  });
}

function parseLedgerEvent(value: unknown): WriterLeaseLedgerEvent {
  if (!isRecord(value)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger event is invalid", 500);
  const schemaVersion = value.schemaVersion;
  const action = value.action;
  if (typeof action !== "string" || !(WRITER_LEASE_LEDGER_ACTIONS as readonly string[]).includes(action)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger action is invalid", 500);
  const allowedKeys = schemaVersion === 11
    ? WRITER_LEASE_LEDGER_V11_KEYS
    : schemaVersion === 10
      ? WRITER_LEASE_LEDGER_V10_KEYS
      : schemaVersion === 8 || schemaVersion === 9
        ? WRITER_LEASE_REPLACEMENT_KEYS
        : schemaVersion === 7
          ? WRITER_LEASE_LEDGER_V7_KEYS
          : schemaVersion === 6
            ? WRITER_LEASE_LEDGER_V6_KEYS
            : schemaVersion === 5
              ? WRITER_LEASE_LEDGER_V5_KEYS
              : schemaVersion === 4
                ? WRITER_LEASE_LEDGER_V4_KEYS
                : schemaVersion === 3
                  ? WRITER_LEASE_LEDGER_V3_KEYS
                  : schemaVersion === 2
                    ? WRITER_LEASE_LEDGER_V2_KEYS
                    : WRITER_LEASE_LEDGER_KEYS;
  for (const key of Object.keys(value)) if (!allowedKeys.has(key)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", `writer lease ledger event has unknown field ${key}`, 500);
  const legacyKeys = new Set([...WRITER_LEASE_LEDGER_KEYS].filter((key) => key !== "terminal"));
  if (schemaVersion === 1) {
    if (!hasExactKeys(value, legacyKeys) && !hasExactKeys(value, WRITER_LEASE_LEDGER_KEYS)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger event has missing field", 500);
  } else if (schemaVersion === 2 || schemaVersion === 3 || schemaVersion === 11) {
    const v2RequiredKeys = new Set([...WRITER_LEASE_LEDGER_KEYS, "admission"]);
    if (!hasExactKeys(value, v2RequiredKeys)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger V2 event has missing field", 500);
  } else if (schemaVersion === 10) {
    const renewalKeys = new Set([...WRITER_LEASE_LEDGER_KEYS, "renewalProof"]);
    const noChangeClosureKeys = new Set([...WRITER_LEASE_LEDGER_KEYS, "noChangeClosure"]);
    const exactV10Shape = action === "WRITER_LEASE_RENEWED"
      ? hasExactKeys(value, renewalKeys)
      : action === "WRITER_LEASE_NO_CHANGE_CLOSED"
        ? hasExactKeys(value, noChangeClosureKeys)
        : false;
    if (!exactV10Shape) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger V10 action payload is invalid", 500);
  } else if (schemaVersion === 7 || schemaVersion === 8 || schemaVersion === 9) {
    if (!hasExactKeys(value, allowedKeys)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger event has missing field", 500);
  } else if (schemaVersion === 4 || schemaVersion === 5 || schemaVersion === 6) {
    const keysWithAdmission = new Set([...WRITER_LEASE_LEDGER_KEYS, "admission"]);
    if (!hasExactKeys(value, WRITER_LEASE_LEDGER_KEYS) && !hasExactKeys(value, keysWithAdmission)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger V4 event has missing field", 500);
  } else {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger schema version is invalid", 500);
  }
  const lease = parseWriterLease(value.lease);
  strictTimestamp(lease.issuedAt, "lease issuedAt");
  strictTimestamp(lease.expiresAt, "lease expiresAt");
  strictTimestamp(lease.renewBy, "lease renewBy");
  const occurredAt = strictTimestamp(value.occurredAt, "event timestamp");
  const organizationId = value.organizationId;
  const workspaceId = value.workspaceId;
  const repositoryBindingId = value.repositoryBindingId;
  if (typeof organizationId !== "string" || typeof workspaceId !== "string" || typeof repositoryBindingId !== "string") throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger scope is invalid", 500);
  if (lease.repositoryBindingId !== repositoryBindingId) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger binding scope is invalid", 500);
  if (typeof value.currentEpoch !== "number" || !Number.isSafeInteger(value.currentEpoch) || value.currentEpoch < 1 || typeof value.currentFencingToken !== "number" || !Number.isSafeInteger(value.currentFencingToken) || value.currentFencingToken < 1) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease ledger fence is invalid", 500);
  if (Date.parse(occurredAt) < Date.parse(lease.issuedAt)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease event predates lease issuance", 500);
  if (action === "WRITER_LEASE_ISSUED" || action === "WRITER_LEASE_RENEWED") {
    if (value.currentEpoch !== lease.epoch || value.currentFencingToken !== lease.fencingToken) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease issue or renewal counters must equal lease counters", 500);
  } else if ((action === "WRITER_LEASE_FENCED" || action === "WRITER_LEASE_RELEASED" || action === "WRITER_LEASE_NO_CHANGE_CLOSED") && (value.currentEpoch <= lease.epoch || value.currentFencingToken <= lease.fencingToken)) {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease fence counters must advance beyond the lease", 500);
  }
  let renewalProof: WriterLeaseRenewalProofReceipt | undefined;
  if (schemaVersion === 10 && action === "WRITER_LEASE_RENEWED") {
    const raw = value.renewalProof;
    if (action !== "WRITER_LEASE_RENEWED" || !isRecord(raw) || !hasExactKeys(raw, WRITER_LEASE_RENEWAL_PROOF_KEYS)) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease renewal proof receipt is invalid", 500);
    }
    const requestId = raw.requestId;
    const nonce = raw.nonce;
    const issuedAt = strictTimestamp(raw.issuedAt, "renewal proof issuedAt");
    const expectedExpiresAt = strictTimestamp(raw.expectedExpiresAt, "renewal proof expectedExpiresAt");
    const expectedRenewBy = strictTimestamp(raw.expectedRenewBy, "renewal proof expectedRenewBy");
    const uuidFields = ["requestId", "organizationId", "workspaceId", "sessionId", "deviceId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "jobId", "executionRunId"] as const;
    if (uuidFields.some(field => typeof raw[field] !== "string" || !UUID.test(raw[field] as string))
      || typeof nonce !== "string" || !/^[A-Za-z0-9_-]{16,256}$/u.test(nonce)
      || raw.proofVersion !== 1 || raw.purpose !== "PLANLOOP_WRITER_LEASE_RENEWAL_V1"
      || raw.httpMethod !== "POST" || raw.requestPath !== "/v1/writer-leases/renew"
      || raw.organizationId !== organizationId || raw.workspaceId !== workspaceId
      || raw.repositoryBindingId !== repositoryBindingId || raw.leaseId !== lease.leaseId
      || raw.executionRunId !== lease.executionRunId || raw.deviceId !== lease.ownerId
      || !Number.isSafeInteger(raw.expectedEpoch) || raw.expectedEpoch !== lease.epoch
      || !Number.isSafeInteger(raw.expectedFencingToken) || raw.expectedFencingToken !== lease.fencingToken
      || Date.parse(expectedExpiresAt) >= Date.parse(lease.expiresAt)
      || Date.parse(expectedRenewBy) >= Date.parse(lease.renewBy)
      || !Number.isSafeInteger(raw.locationRevision) || (raw.locationRevision as number) < 1
      || typeof raw.locationPathDigest !== "string" || !/^[a-f0-9]{64}$/u.test(raw.locationPathDigest)
      || typeof raw.devicePublicKeyHash !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(raw.devicePublicKeyHash)
      || typeof raw.requestDigest !== "string" || !/^[a-f0-9]{64}$/u.test(raw.requestDigest)
      || typeof raw.proofDigest !== "string" || !/^[a-f0-9]{64}$/u.test(raw.proofDigest)
      || typeof raw.deviceKeySignature !== "string" || !/^[A-Za-z0-9_-]{86}$/u.test(raw.deviceKeySignature)) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease renewal proof receipt identity is invalid", 500);
    }
    const proofFacts = {
      organizationId: raw.organizationId as string,
      workspaceId: raw.workspaceId as string,
      sessionId: raw.sessionId as string,
      deviceId: raw.deviceId as string,
      goalId: raw.goalId as string,
      goalVersionId: raw.goalVersionId as string,
      repositoryId: raw.repositoryId as string,
      repositoryBindingId: raw.repositoryBindingId as string,
      jobId: raw.jobId as string,
      executionRunId: raw.executionRunId as string,
      leaseId: raw.leaseId as string,
      expectedEpoch: raw.expectedEpoch as number,
      expectedFencingToken: raw.expectedFencingToken as number,
      expectedExpiresAt,
      expectedRenewBy,
      requestId: requestId as string,
      nonce,
      issuedAt,
      locationRevision: raw.locationRevision as number,
      locationPathDigest: raw.locationPathDigest as string,
    };
    const signatureBytes = Buffer.from(raw.deviceKeySignature as string, "base64url");
    const requestDigest = createHash("sha256").update(canonicalWriterLeaseRenewalProofV1Bytes(proofFacts)).digest("hex");
    const proofDigest = createHash("sha256").update(signatureBytes).digest("hex");
    if (signatureBytes.length !== 64 || signatureBytes.toString("base64url") !== raw.deviceKeySignature
      || raw.requestDigest !== requestDigest || raw.proofDigest !== proofDigest) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease renewal proof digest does not match its signed receipt", 500);
    }
    renewalProof = raw as unknown as WriterLeaseRenewalProofReceipt;
  } else if (Object.prototype.hasOwnProperty.call(value, "renewalProof")) {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "renewal proof receipt requires writer lease ledger V10", 500);
  }
  let recovery: WriterLeaseLedgerEvent["recovery"] = null;
  if (value.recovery !== null && value.recovery !== undefined) {
    const metadata = value.recovery;
    if (!isRecord(metadata)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease recovery metadata is invalid", 500);
    for (const key of Object.keys(metadata)) if (!WRITER_LEASE_RECOVERY_KEYS.has(key)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", `writer lease recovery metadata has unknown field ${key}`, 500);
    if (!hasExactKeys(metadata, WRITER_LEASE_RECOVERY_KEYS)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease recovery metadata has missing field", 500);
    const fencedWorktreeDigests = metadata.fencedWorktreeDigests;
    const overlappingPaths = metadata.overlappingPaths;
    if (typeof metadata.recoveryId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(metadata.recoveryId) || typeof metadata.idempotencyKey !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(metadata.idempotencyKey) || typeof metadata.requestDigest !== "string" || !/^[a-f0-9]{64}$/.test(metadata.requestDigest) || typeof metadata.reason !== "string" || !["LEASE_EXPIRED_AND_FENCED", "LEASE_SUPERSEDED_AND_FENCED", "LEASE_ALREADY_FENCED"].includes(metadata.reason) || typeof metadata.canonicalHead !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(metadata.canonicalHead) || typeof metadata.canonicalStatusDigest !== "string" || !/^[a-f0-9]{64}$/.test(metadata.canonicalStatusDigest) || !Array.isArray(fencedWorktreeDigests) || fencedWorktreeDigests.length > 256 || fencedWorktreeDigests.some((item) => typeof item !== "string" || !/^[a-f0-9]{64}$/.test(item)) || new Set(fencedWorktreeDigests).size !== fencedWorktreeDigests.length || [...fencedWorktreeDigests].sort().some((item, index) => item !== fencedWorktreeDigests[index]) || !Array.isArray(overlappingPaths) || overlappingPaths.length > 256 || overlappingPaths.some((item) => !validRelativePath(item)) || new Set(overlappingPaths).size !== overlappingPaths.length || [...overlappingPaths].sort().some((path, index) => path !== overlappingPaths[index]) || overlappingPaths.some((path) => !pathWithinLease(path, lease.allowedRelativePaths))) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease recovery metadata is invalid", 500);
    recovery = {
      recoveryId: metadata.recoveryId,
      idempotencyKey: metadata.idempotencyKey,
      requestDigest: metadata.requestDigest,
      reason: metadata.reason as NonNullable<WriterLeaseLedgerEvent["recovery"]>["reason"],
      canonicalHead: metadata.canonicalHead,
      canonicalStatusDigest: metadata.canonicalStatusDigest,
      fencedWorktreeDigests: fencedWorktreeDigests as string[],
      overlappingPaths: overlappingPaths as string[],
    };
  }
  const rawTerminal = value.terminal;
  let terminal: WriterLeaseLedgerEvent["terminal"] = null;
  if (rawTerminal !== undefined && rawTerminal !== null) {
    if (!isRecord(rawTerminal) || (!hasExactKeys(rawTerminal, WRITER_LEASE_TERMINAL_KEYS) && !hasExactKeys(rawTerminal, WRITER_LEASE_TERMINAL_V4_KEYS) && !hasExactKeys(rawTerminal, WRITER_LEASE_TERMINAL_V5_KEYS) && !hasExactKeys(rawTerminal, WRITER_LEASE_TERMINAL_V6_KEYS)) || typeof rawTerminal.terminalProofDigest !== "string" || !/^[a-f0-9]{64}$/.test(rawTerminal.terminalProofDigest) || typeof rawTerminal.canonicalHead !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(rawTerminal.canonicalHead) || typeof rawTerminal.changedPathsDigest !== "string" || !/^[a-f0-9]{64}$/.test(rawTerminal.changedPathsDigest)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease terminal metadata is invalid", 500);
    if (schemaVersion === 4 && action === "WRITER_LEASE_RELEASED" && !Object.prototype.hasOwnProperty.call(rawTerminal, "executionStatus")) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "V4 writer lease release requires the Companion execution status", 500);
    if ((schemaVersion === 5 || schemaVersion === 6 || schemaVersion === 7 || schemaVersion === 10) && (action === "WRITER_LEASE_RELEASED" || action === "WRITER_LEASE_TERMINAL_RECORDED" || action === "WRITER_LEASE_NO_CHANGE_CLOSED") && (!Object.prototype.hasOwnProperty.call(rawTerminal, "executionStatus") || !Object.prototype.hasOwnProperty.call(rawTerminal, "testSummary") || !Object.prototype.hasOwnProperty.call(rawTerminal, "buildSummary"))) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "V5+ terminal writer lease evidence requires execution status and bounded verification summaries", 500);
    if (schemaVersion < 4 && Object.prototype.hasOwnProperty.call(rawTerminal, "executionStatus")) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease execution status requires ledger V4", 500);
    if (schemaVersion < 5 && (Object.prototype.hasOwnProperty.call(rawTerminal, "testSummary") || Object.prototype.hasOwnProperty.call(rawTerminal, "buildSummary"))) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease verification summaries require ledger V5", 500);
    if (rawTerminal.executionStatus !== undefined && !["completed", "interrupted", "failed", "cancelled"].includes(String(rawTerminal.executionStatus))) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease execution status is invalid", 500);
    if (schemaVersion === 5 || schemaVersion === 6 || schemaVersion === 7 || schemaVersion === 10) {
      if ([rawTerminal.testSummary, rawTerminal.buildSummary].some((summary) => summary !== null && (typeof summary !== "string" || summary.length === 0 || summary.length > 512))) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease verification summary is invalid", 500);
    }
    if ((schemaVersion === 6 || schemaVersion === 7) && (typeof rawTerminal.candidateContentDigest !== "string" || !/^[a-f0-9]{64}$/.test(rawTerminal.candidateContentDigest))) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease candidate content identity is invalid", 500);
    if (schemaVersion === 10 && action === "WRITER_LEASE_NO_CHANGE_CLOSED" && Object.prototype.hasOwnProperty.call(rawTerminal, "candidateContentDigest")) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "no-change closure cannot contain a candidate content identity", 500);
    if (schemaVersion < 6 && Object.prototype.hasOwnProperty.call(rawTerminal, "candidateContentDigest")) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "candidate content identity requires writer lease ledger V6", 500);
    const terminalAt = strictTimestamp(rawTerminal.terminalAt, "terminalAt");
    if (Date.parse(terminalAt) < Date.parse(lease.issuedAt) || Date.parse(terminalAt) > Date.parse(occurredAt)) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease terminal timestamp is outside the transition window", 500);
    terminal = { terminalProofDigest: rawTerminal.terminalProofDigest, canonicalHead: rawTerminal.canonicalHead, changedPathsDigest: rawTerminal.changedPathsDigest, terminalAt, ...(rawTerminal.executionStatus !== undefined ? { executionStatus: rawTerminal.executionStatus as NonNullable<WriterLeaseLedgerEvent["terminal"]>["executionStatus"] } : {}), ...(schemaVersion >= 5 ? { testSummary: rawTerminal.testSummary as string | null, buildSummary: rawTerminal.buildSummary as string | null } : {}), ...((schemaVersion === 6 || schemaVersion === 7) ? { candidateContentDigest: rawTerminal.candidateContentDigest as string } : {}) };
  }
  if (action === "WRITER_LEASE_FENCED" && recovery === null) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "a fenced writer lease event requires recovery metadata", 500);
  if (action !== "WRITER_LEASE_FENCED" && recovery !== null) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "only a fenced writer lease event may carry recovery metadata", 500);
  if ((action === "WRITER_LEASE_RELEASED" || action === "WRITER_LEASE_TERMINAL_RECORDED" || action === "WRITER_LEASE_NO_CHANGE_CLOSED") && terminal === null) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "a terminal writer lease event requires terminal metadata", 500);
  if (action !== "WRITER_LEASE_RELEASED" && action !== "WRITER_LEASE_TERMINAL_RECORDED" && action !== "WRITER_LEASE_NO_CHANGE_CLOSED" && terminal !== null) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "only a terminal writer lease event may carry terminal metadata", 500);
  let admission: WriterLeaseAdmissionReceipt | undefined;
  if (schemaVersion === 2 || schemaVersion === 3 || schemaVersion === 8 || schemaVersion === 9 || schemaVersion === 11 || ((schemaVersion === 4 || schemaVersion === 5 || schemaVersion === 6 || schemaVersion === 7) && Object.prototype.hasOwnProperty.call(value, "admission"))) {
    const valueAdmission = value.admission;
    const admissionHasSession = schemaVersion !== 2;
    const admissionKeys = admissionHasSession
      ? new Set(["requestId", "requestDigest", "scopeApprovalId", "scopeDigest", "sessionId"])
      : new Set(["requestId", "requestDigest", "scopeApprovalId", "scopeDigest"]);
    if (schemaVersion === 11) admissionKeys.add("repositoryObservation");
    if (action !== "WRITER_LEASE_ISSUED" || !isRecord(valueAdmission) || !hasExactKeys(valueAdmission, admissionKeys)) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease admission receipt is invalid", 500);
    }
    if (
      typeof valueAdmission.requestId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(valueAdmission.requestId)
      || typeof valueAdmission.requestDigest !== "string" || !/^[a-f0-9]{64}$/u.test(valueAdmission.requestDigest)
      || typeof valueAdmission.scopeApprovalId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(valueAdmission.scopeApprovalId)
      || typeof valueAdmission.scopeDigest !== "string" || !/^[a-f0-9]{64}$/u.test(valueAdmission.scopeDigest)
      || (admissionHasSession && (typeof valueAdmission.sessionId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(valueAdmission.sessionId)))
      || valueAdmission.scopeDigest !== lease.scopeDigest
    ) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease admission receipt identity is invalid", 500);
    admission = Object.freeze({
      requestId: valueAdmission.requestId,
      requestDigest: valueAdmission.requestDigest,
      scopeApprovalId: valueAdmission.scopeApprovalId,
      scopeDigest: valueAdmission.scopeDigest,
      ...(admissionHasSession ? { sessionId: valueAdmission.sessionId as string } : {}),
      ...(schemaVersion === 11 ? { repositoryObservation: parseAdmissionRepositoryObservation(valueAdmission.repositoryObservation, lease.expectedHead) } : {}),
    });
  }
  if (value.actorUserId !== null && value.actorUserId !== undefined && typeof value.actorUserId !== "string") throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease actor is invalid", 500);
  let integrationProof: WriterLeaseIntegrationProof | undefined;
  if (schemaVersion === 7) {
    const rawProof = value.integrationProof;
    if (action !== "WRITER_LEASE_RELEASED" || !isRecord(rawProof) || !hasExactKeys(rawProof, WRITER_LEASE_INTEGRATION_PROOF_KEYS)) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "V7 release requires exact integration custody proof", 500);
    }
    const proofObservedAt = strictTimestamp(rawProof.observedAt, "integration observedAt");
    const uuid = (candidate: unknown) => typeof candidate === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(candidate);
    if (!uuid(rawProof.organizationId) || !uuid(rawProof.workspaceId) || !uuid(rawProof.goalId) || !uuid(rawProof.jobId)
      || !uuid(rawProof.executionRunId) || !uuid(rawProof.custodyId)
      || rawProof.organizationId !== organizationId || rawProof.workspaceId !== workspaceId
      || rawProof.repositoryBindingId !== repositoryBindingId
      || rawProof.executionRunId !== lease.executionRunId
      || rawProof.writerLeaseId !== lease.leaseId
      || rawProof.writerEpoch !== lease.epoch || rawProof.writerFencingToken !== lease.fencingToken
      || typeof rawProof.terminalProofDigest !== "string" || !/^[a-f0-9]{64}$/u.test(rawProof.terminalProofDigest)
      || rawProof.terminalProofDigest !== terminal?.terminalProofDigest
      || typeof rawProof.candidateContentDigest !== "string" || !/^[a-f0-9]{64}$/u.test(rawProof.candidateContentDigest)
      || rawProof.candidateContentDigest !== terminal?.candidateContentDigest
      || typeof rawProof.revision !== "number" || !Number.isSafeInteger(rawProof.revision) || rawProof.revision < 1
      || typeof rawProof.decisionDigest !== "string" || !/^[a-f0-9]{64}$/u.test(rawProof.decisionDigest)
      || Date.parse(proofObservedAt) > Date.parse(occurredAt)) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "V7 integration custody proof identity is invalid", 500);
    }
    integrationProof = {
      organizationId: rawProof.organizationId as string,
      workspaceId: rawProof.workspaceId as string,
      repositoryBindingId: rawProof.repositoryBindingId as string,
      goalId: rawProof.goalId as string,
      jobId: rawProof.jobId as string,
      executionRunId: rawProof.executionRunId as string,
      writerLeaseId: rawProof.writerLeaseId as string,
      writerEpoch: rawProof.writerEpoch as number,
      writerFencingToken: rawProof.writerFencingToken as number,
      terminalProofDigest: rawProof.terminalProofDigest as string,
      candidateContentDigest: rawProof.candidateContentDigest as string,
      custodyId: rawProof.custodyId as string,
      revision: rawProof.revision as number,
      decisionDigest: rawProof.decisionDigest as string,
      observedAt: proofObservedAt,
    };
  } else if (Object.prototype.hasOwnProperty.call(value, "integrationProof")) {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "integration custody proof requires writer lease ledger V7", 500);
  }
  if (action === "WRITER_LEASE_RELEASED" && schemaVersion === 7 && !integrationProof) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "V7 release has no integration custody proof", 500);
  let replacement: UnstartedWriterLeaseReplacement | undefined;
  if (schemaVersion === 8 || schemaVersion === 9) {
    const raw = value.replacement;
    if (action !== "WRITER_LEASE_ISSUED" || !admission || !isRecord(raw)
      || !hasExactKeys(raw, schemaVersion === 9 ? SECOND_REPLACEMENT_KEYS : FIRST_REPLACEMENT_KEYS)
      || typeof raw.jobId !== "string" || !UUID.test(raw.jobId)
      || typeof raw.predecessorLeaseId !== "string" || !UUID.test(raw.predecessorLeaseId) || raw.predecessorLeaseId === lease.leaseId
      || typeof raw.fenceRecoveryId !== "string" || !UUID.test(raw.fenceRecoveryId)
      || typeof raw.companionObservationDigest !== "string" || !/^[a-f0-9]{64}$/u.test(raw.companionObservationDigest)
      || (schemaVersion === 9 && (
        lease.allowedRelativePaths.length !== 1 || raw.recoveryStage !== 2 || typeof raw.authorizationRef !== "string"
        || raw.authorizationRef !== `${UNSTARTED_WRITER_RECOVERY_AUTHORIZATION_PREFIX}${raw.jobId}:${raw.predecessorLeaseId}:${Date.parse(lease.expiresAt)}`
      ))) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "replacement issue requires exact recovery evidence", 500);
    }
    const base = {
      jobId: raw.jobId, predecessorLeaseId: raw.predecessorLeaseId, fenceRecoveryId: raw.fenceRecoveryId,
      companionObservationDigest: raw.companionObservationDigest,
    };
    replacement = schemaVersion === 9 ? { ...base, recoveryStage: 2, authorizationRef: raw.authorizationRef as string } : base;
  }
  let noChangeClosure: WriterLeaseNoChangeClosure | undefined;
  if (action === "WRITER_LEASE_NO_CHANGE_CLOSED") {
    if (schemaVersion !== 10 || integrationProof !== undefined || renewalProof !== undefined) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "V10 no-change closure event payload is invalid", 500);
    }
    noChangeClosure = parseNoChangeClosure(value.noChangeClosure);
    const facts = noChangeClosure.observation.facts;
    if (!terminal || terminal.executionStatus !== "completed" || terminal.candidateContentDigest !== undefined
      || terminal.terminalProofDigest !== noChangeClosure.terminalProofDigest
      || facts.organizationId !== organizationId || facts.workspaceId !== workspaceId
      || facts.repositoryBindingId !== repositoryBindingId || facts.writerLeaseId !== lease.leaseId
      || facts.writerEpoch !== lease.epoch || facts.writerFencingToken !== lease.fencingToken
      || facts.writerLeaseDigest !== computeWriterLeaseDigest(lease) || facts.executionRunId !== lease.executionRunId
      || facts.expectedHead.toLowerCase() !== lease.expectedHead.toLowerCase()
      || facts.head.toLowerCase() !== lease.expectedHead.toLowerCase()
      || facts.expectedHead.toLowerCase() !== terminal.canonicalHead.toLowerCase()
      || facts.terminalChangedPathsDigest !== terminal.changedPathsDigest
      || noChangeClosure.closedAt !== occurredAt) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "no-change closure event does not bind the candidate-free completed terminal", 500);
    }
  } else if (Object.prototype.hasOwnProperty.call(value, "noChangeClosure")) {
    throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "no-change closure requires WriterLease ledger V10", 500);
  }
  return {
    action: action as WriterLeaseLedgerAction,
    organizationId,
    workspaceId,
    repositoryBindingId,
    lease,
    occurredAt,
    actorUserId: typeof value.actorUserId === "string" ? value.actorUserId : null,
    currentEpoch: value.currentEpoch,
    currentFencingToken: value.currentFencingToken,
    recovery,
    terminal,
    ...(admission ? { admission } : {}),
    ...(integrationProof ? { integrationProof } : {}),
    ...(renewalProof ? { renewalProof } : {}),
    ...(replacement ? { replacement } : {}),
    ...(noChangeClosure ? { noChangeClosure } : {}),
  };
}

function scopeEvents(events: readonly WriterLeaseLedgerEvent[], scope: WriterLeaseCustodyScope): WriterLeaseLedgerEvent[] {
  // Stores return append order (the Prisma adapter orders by AuditEvent.createdAt).
  // Do not reorder by the caller-provided occurredAt: a late event must not be
  // able to rewrite the ledger's state-transition order.
  for (const event of events) {
    if (event.organizationId !== scope.organizationId || event.workspaceId !== scope.workspaceId || event.repositoryBindingId !== scope.repositoryBindingId) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease store returned an event outside the requested scope", 500);
    }
  }
  return [...events];
}

function immutableLeaseDigest(lease: WriterLease): string {
  return computePayloadDigest({
    leaseId: lease.leaseId,
    ownerId: lease.ownerId,
    repositoryBindingId: lease.repositoryBindingId,
    executionRunId: lease.executionRunId,
    scopeDigest: lease.scopeDigest,
    expectedHead: lease.expectedHead,
    allowedRelativePaths: [...lease.allowedRelativePaths],
    epoch: lease.epoch,
    fencingToken: lease.fencingToken,
  });
}

interface LeaseState {
  lease: WriterLease;
  fenced: boolean;
  lastAction: WriterLeaseLedgerAction;
  terminalReason: "LEASE_RELEASED" | "NO_CHANGE_CLOSED" | null;
  terminal: WriterLeaseLedgerEvent["terminal"];
  recovery: WriterLeaseLedgerEvent["recovery"];
  recoveryOccurredAt: string | null;
  noChangeClosure: WriterLeaseNoChangeClosure | null;
  issuedOccurredAt: string;
  issuedActorUserId: string | null;
  admission?: WriterLeaseAdmissionReceipt;
  replacement?: UnstartedWriterLeaseReplacement;
  renewed?: true;
}

interface ReplayState {
  leases: Map<string, LeaseState>;
  currentEpoch: number;
  currentFencingToken: number;
  renewalAfterRenewByObserved: boolean;
  recoveryEvents: WriterLeaseLedgerEvent[];
  replacedLeaseIds: Set<string>;
}

function replay(events: readonly WriterLeaseLedgerEvent[], now: number): ReplayState {
  const leases = new Map<string, LeaseState>();
  let currentEpoch = 0;
  let currentFencingToken = 0;
  let previousEpoch = 0;
  let previousFencingToken = 0;
  let previousOccurredAt = Number.NEGATIVE_INFINITY;
  let renewalAfterRenewByObserved = false;
  const recoveryEvents: WriterLeaseLedgerEvent[] = [];
  const replacedLeaseIds = new Set<string>();
  for (const event of events) {
    const occurredAt = Date.parse(event.occurredAt);
    if (occurredAt < previousOccurredAt || occurredAt > now + WRITER_LEASE_RECOVERY_CLOCK_SKEW_MS) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease event time is out of append order or too far in the future", 500);
    }
    previousOccurredAt = occurredAt;
    if (event.currentEpoch < previousEpoch || event.currentFencingToken < previousFencingToken) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease fence counters moved backwards in the append-only ledger", 500);
    }
    const existing = leases.get(event.lease.leaseId);
    const previousRenewBy = existing?.lease.renewBy;
    const exactDuplicateIssue = existing && event.action === "WRITER_LEASE_ISSUED" && computeWriterLeaseDigest(existing.lease) === computeWriterLeaseDigest(event.lease) && event.currentEpoch === existing.lease.epoch && event.currentFencingToken === existing.lease.fencingToken && event.occurredAt === existing.issuedOccurredAt && event.actorUserId === existing.issuedActorUserId
      && stableSerialize(existing.admission) === stableSerialize(event.admission);
    if (existing && event.action === "WRITER_LEASE_ISSUED" && computeWriterLeaseDigest(existing.lease) === computeWriterLeaseDigest(event.lease) && !exactDuplicateIssue) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "duplicate writer lease issuance metadata changed", 500);
    }
    if (!exactDuplicateIssue && event.action === "WRITER_LEASE_ISSUED" && (event.currentEpoch <= previousEpoch || event.currentFencingToken <= previousFencingToken || event.lease.epoch <= previousEpoch || event.lease.fencingToken <= previousFencingToken)) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "a new writer lease did not advance the scope fence counters", 500);
    }
    if (event.replacement) {
      const predecessor = leases.get(event.replacement.predecessorLeaseId);
      const validPredecessorStage = event.replacement.recoveryStage === 2
        ? predecessor?.replacement?.jobId === event.replacement.jobId
          && predecessor.replacement.recoveryStage === undefined && !predecessor.renewed
        : predecessor?.replacement === undefined;
      if (existing || !predecessor || predecessor.lastAction !== "WRITER_LEASE_FENCED" || !predecessor.fenced
        || !validPredecessorStage || replacedLeaseIds.has(predecessor.lease.leaseId) || predecessor.terminal
        || predecessor.recovery?.recoveryId !== event.replacement.fenceRecoveryId
        || predecessor.recovery.reason !== "LEASE_EXPIRED_AND_FENCED"
        || !predecessor.recoveryOccurredAt || Date.parse(predecessor.recoveryOccurredAt) < Date.parse(predecessor.lease.expiresAt)
        || predecessor.recovery.canonicalHead !== event.lease.expectedHead
        || predecessor.recovery.fencedWorktreeDigests.length !== 0 || predecessor.recovery.overlappingPaths.length !== 0
        || predecessor.lease.executionRunId !== event.lease.executionRunId
        || predecessor.lease.ownerId !== event.lease.ownerId || predecessor.lease.expectedHead !== event.lease.expectedHead
        || predecessor.lease.scopeDigest !== event.lease.scopeDigest
        || predecessor.lease.allowedRelativePaths.length !== event.lease.allowedRelativePaths.length
        || predecessor.lease.allowedRelativePaths.some((path, index) => path !== event.lease.allowedRelativePaths[index])
        || !predecessor.admission?.sessionId || !event.admission
        || predecessor.admission.sessionId !== event.admission.sessionId
        || predecessor.admission.scopeApprovalId !== event.admission.scopeApprovalId
        || predecessor.admission.requestId === event.admission.requestId
        || !event.actorUserId || predecessor.issuedActorUserId !== event.actorUserId) {
        throw domain("WRITER_LEASE_SUCCESSOR_OUT_OF_SCOPE", "replacement does not match one expired and fenced predecessor", 409);
      }
      replacedLeaseIds.add(predecessor.lease.leaseId);
    }
    if (event.action === "WRITER_LEASE_ISSUED" && !existing && [...leases.values()].some((entry) =>
      entry.fenced && entry.terminalReason !== "LEASE_RELEASED" && entry.terminalReason !== "NO_CHANGE_CLOSED" && !replacedLeaseIds.has(entry.lease.leaseId))) {
      throw domain("WRITER_LEASE_SUCCESSOR_OUT_OF_SCOPE", "V1 does not permit successor issuance after a fenced predecessor", 409);
    }
    if (event.action === "WRITER_LEASE_ISSUED" && !existing && [...leases.values()].some((entry) => !entry.fenced)) {
      throw domain("WRITER_LEASE_MULTIPLE_UNFENCED", "a second unfenced writer lease cannot be issued for the repository binding", 409);
    }
    if ((event.action === "WRITER_LEASE_FENCED" || event.action === "WRITER_LEASE_RELEASED" || event.action === "WRITER_LEASE_NO_CHANGE_CLOSED") && (event.currentEpoch <= previousEpoch || event.currentFencingToken <= previousFencingToken)) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "a writer lease fence did not advance the scope fence counters", 500);
    }
    if ((event.action === "WRITER_LEASE_FENCED" || event.action === "WRITER_LEASE_RELEASED" || event.action === "WRITER_LEASE_NO_CHANGE_CLOSED") && (event.currentEpoch <= event.lease.epoch || event.currentFencingToken <= event.lease.fencingToken)) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "a writer lease fence did not advance beyond the lease counters", 500);
    }
    previousEpoch = event.currentEpoch;
    previousFencingToken = event.currentFencingToken;
    currentEpoch = Math.max(currentEpoch, event.currentEpoch);
    currentFencingToken = Math.max(currentFencingToken, event.currentFencingToken);
    if (!existing && event.action !== "WRITER_LEASE_ISSUED") {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease transition has no issued predecessor", 500);
    }
    if (existing) {
      if (existing.fenced) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease received an event after it was fenced", 500);
      }
      if (immutableLeaseDigest(existing.lease) !== immutableLeaseDigest(event.lease)) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease identity changed in the append-only ledger", 500);
      }
      if (event.action === "WRITER_LEASE_RENEWED") {
        if (event.lease.issuedAt !== existing.lease.issuedAt || event.lease.epoch !== existing.lease.epoch || event.lease.fencingToken !== existing.lease.fencingToken || Date.parse(event.lease.expiresAt) < Date.parse(existing.lease.expiresAt) || Date.parse(event.lease.renewBy) < Date.parse(existing.lease.renewBy)) {
          throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease renewal is not a monotonic extension", 500);
        }
        if (event.renewalProof) {
          const proof = event.renewalProof;
          if (proof.organizationId !== event.organizationId || proof.workspaceId !== event.workspaceId
            || proof.repositoryBindingId !== event.repositoryBindingId || proof.leaseId !== existing.lease.leaseId
            || proof.executionRunId !== existing.lease.executionRunId || proof.deviceId !== existing.lease.ownerId
            || proof.expectedEpoch !== existing.lease.epoch || proof.expectedFencingToken !== existing.lease.fencingToken
            || proof.expectedExpiresAt !== existing.lease.expiresAt || proof.expectedRenewBy !== existing.lease.renewBy
            || event.actorUserId !== existing.issuedActorUserId
            || Date.parse(proof.issuedAt) > Date.parse(event.occurredAt)
            || Date.parse(event.occurredAt) > Date.parse(existing.lease.renewBy)) {
            throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "signed renewal receipt does not bind the immediately preceding lease window", 500);
          }
        }
      } else if (computeWriterLeaseDigest(existing.lease) !== computeWriterLeaseDigest(event.lease)) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease identity changed in the append-only ledger", 500);
      }
      if (event.action === "WRITER_LEASE_TERMINAL_RECORDED"
        && (event.currentEpoch !== previousEpoch || event.currentFencingToken !== previousFencingToken)) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "terminal recording cannot advance WriterLease fencing counters", 500);
      }
    }
    const state: LeaseState = existing ?? {
      lease: event.lease, fenced: false, lastAction: event.action, terminalReason: null, terminal: null,
      recovery: null, recoveryOccurredAt: null, noChangeClosure: null, issuedOccurredAt: event.occurredAt,
      issuedActorUserId: event.actorUserId, admission: event.admission, replacement: event.replacement,
    };
    if (event.action === "WRITER_LEASE_RENEWED") {
      state.lease = event.lease;
      state.renewed = true;
    }
    state.lastAction = event.action;
    if (event.recovery) {
      state.recovery = event.recovery;
      state.recoveryOccurredAt = event.occurredAt;
    }
    if (event.action === "WRITER_LEASE_FENCED") {
      state.fenced = true;
      state.terminalReason = null;
      if (event.recovery) recoveryEvents.push(event);
    } else if (event.action === "WRITER_LEASE_RELEASED") {
      if (!state.terminal) {
        throw domain("WRITER_LEASE_TERMINAL_NOT_RECORDED", "WriterLease release requires a prior immutable terminal record while the lease was active", 409);
      }
      if (!sameTerminalFacts(state.terminal, event.terminal)) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "release terminal facts conflict with the immutable terminal recording", 500);
      }
      state.fenced = true;
      state.terminalReason = "LEASE_RELEASED";
    } else if (event.action === "WRITER_LEASE_NO_CHANGE_CLOSED") {
      if (!state.terminal || state.terminal.executionStatus !== "completed" || state.terminal.candidateContentDigest !== undefined
        || !sameTerminalFacts(state.terminal, event.terminal) || !event.noChangeClosure) {
        throw domain("WRITER_LEASE_TERMINAL_NOT_RECORDED", "no-change closure requires the exact candidate-free completed terminal", 409);
      }
      if (event.noChangeClosure.terminalProofDigest !== state.terminal.terminalProofDigest) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "no-change closure terminal proof does not match its predecessor", 500);
      }
      state.fenced = true;
      state.terminalReason = "NO_CHANGE_CLOSED";
      state.noChangeClosure = event.noChangeClosure;
    } else if (event.action === "WRITER_LEASE_TERMINAL_RECORDED") {
      if (state.terminal && !sameTerminalFacts(state.terminal, event.terminal)) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "WriterLease terminal facts are immutable", 500);
      }
      state.terminal = event.terminal;
    } else if (event.action === "WRITER_LEASE_RENEWED" && previousRenewBy !== undefined && Date.parse(event.occurredAt) > Date.parse(previousRenewBy)) {
      renewalAfterRenewByObserved = true;
    }
    leases.set(event.lease.leaseId, state);
  }
  return { leases, currentEpoch, currentFencingToken, renewalAfterRenewByObserved, recoveryEvents, replacedLeaseIds };
}

function sameTerminalFacts(
  left: WriterLeaseLedgerEvent["terminal"],
  right: WriterLeaseLedgerEvent["terminal"],
): boolean {
  return Boolean(sameTerminalProofFacts(left, right)
    && left?.terminalAt === right?.terminalAt);
}

/** Server receipt time may differ on a retry; the proof-bound terminal facts remain immutable. */
function sameTerminalProofFacts(
  left: WriterLeaseLedgerEvent["terminal"],
  right: WriterLeaseLedgerEvent["terminal"],
): boolean {
  return Boolean(left && right
    && left.terminalProofDigest === right.terminalProofDigest
    && left.canonicalHead.toLowerCase() === right.canonicalHead.toLowerCase()
    && left.changedPathsDigest === right.changedPathsDigest
    && (left.executionStatus ?? null) === (right.executionStatus ?? null)
    && (left.testSummary ?? null) === (right.testSummary ?? null)
    && (left.buildSummary ?? null) === (right.buildSummary ?? null)
    && (left.candidateContentDigest ?? null) === (right.candidateContentDigest ?? null));
}

function releaseRequestMatchesTerminal(
  terminal: WriterLeaseLedgerEvent["terminal"],
  input: WriterLeaseReleaseInput,
): boolean {
  return Boolean(terminal
    && terminal.terminalProofDigest === input.terminalProofDigest
    && terminal.canonicalHead.toLowerCase() === input.canonicalHead.toLowerCase()
    && terminal.changedPathsDigest === input.changedPathsDigest
    && terminal.executionStatus === input.executionStatus
    && (terminal.testSummary ?? null) === (input.testSummary ?? null)
    && (terminal.buildSummary ?? null) === (input.buildSummary ?? null)
    && (terminal.candidateContentDigest ?? null) === (input.candidateContentDigest?.toLowerCase() ?? null));
}

function integrationProofMatchesRequest(
  proof: WriterLeaseIntegrationProof,
  request: WriterLeaseIntegrationProofRequest,
): boolean {
  return proof.organizationId === request.organizationId
    && proof.workspaceId === request.workspaceId
    && proof.repositoryBindingId === request.repositoryBindingId
    && proof.goalId === request.goalId
    && proof.jobId === request.jobId
    && proof.executionRunId === request.executionRunId
    && proof.writerLeaseId === request.leaseId
    && proof.writerEpoch === request.expectedEpoch
    && proof.writerFencingToken === request.expectedFencingToken
    && proof.terminalProofDigest === request.terminalProofDigest
    && proof.candidateContentDigest === request.candidateContentDigest
    && proof.revision === request.integrationCustodyRevision;
}

function predecessor() {
  return { completion: "NOT_CLAIMED" as const, pmPass: "NOT_CLAIMED" as const, disposition: "INTERRUPTED_ORPHANED" as const };
}

function readbackFromState(scope: WriterLeaseCustodyScope, state: ReplayState, now: number): WriterLeaseCustodyReadback {
  const candidates = [...state.leases.values()];
  const active = candidates.filter((entry) => !entry.fenced && Date.parse(entry.lease.expiresAt) > now);
  if (active.length > 1) throw domain("WRITER_LEASE_MULTIPLE_ACTIVE", "more than one active writer lease exists for the repository binding", 409);
  if (active.length > 0 && candidates.some((entry) => entry.fenced && entry.terminalReason !== "LEASE_RELEASED" && entry.terminalReason !== "NO_CHANGE_CLOSED"
    && !state.replacedLeaseIds.has(entry.lease.leaseId))) throw domain("WRITER_LEASE_MULTIPLE_ACTIVE", "an active writer lease coexists with a fenced lease transition", 409);
  const latest = candidates.sort((left, right) => (right.lease.epoch - left.lease.epoch) || (right.lease.fencingToken - left.lease.fencingToken))[0];
  if (!latest) return {
    contractVersion: 1,
    messageType: "writer.lease.custody.readback",
    repositoryBindingId: scope.repositoryBindingId,
    resolutionStatus: "NOT_FOUND",
    lease: null,
    writerAuthority: "UNPROVEN",
    authorityScope: "CUSTODY_LEDGER_ONLY",
    reason: "LEASE_NOT_FOUND",
    currentEpoch: null,
    currentFencingToken: null,
    renewalAfterRenewByObserved: state.renewalAfterRenewByObserved,
    predecessor: predecessor(),
    nextGoalAdmission: "HOLD",
    recovery: null,
  };
  if (latest.fenced) return {
    contractVersion: 1,
    messageType: "writer.lease.custody.readback",
    repositoryBindingId: scope.repositoryBindingId,
    resolutionStatus: "FENCED",
    lease: latest.lease,
    writerAuthority: "RELEASED",
    authorityScope: "CUSTODY_LEDGER_ONLY",
    reason: latest.terminalReason ?? latest.recovery?.reason ?? "LEASE_ALREADY_FENCED",
    currentEpoch: state.currentEpoch,
    currentFencingToken: state.currentFencingToken,
    renewalAfterRenewByObserved: state.renewalAfterRenewByObserved,
    predecessor: predecessor(),
    nextGoalAdmission: latest.terminalReason === "LEASE_RELEASED" || latest.terminalReason === "NO_CHANGE_CLOSED"
      ? "ALLOWED_AFTER_FRESH_BASELINE"
      : "HOLD",
    recovery: latest.recovery ? { recoveryId: latest.recovery.recoveryId, idempotencyKey: latest.recovery.idempotencyKey, requestDigest: latest.recovery.requestDigest, occurredAt: latest.recoveryOccurredAt ?? new Date(now).toISOString() } : null,
    ...(latest.noChangeClosure ? { noChangeClosure: {
      eventId: latest.noChangeClosure.closureEventId,
      closureDigest: latest.noChangeClosure.closureDigest,
      requestId: latest.noChangeClosure.requestId,
      requestDigest: latest.noChangeClosure.requestDigest,
      terminalAuditEventId: latest.noChangeClosure.terminalAuditEventId,
      terminalEventDigest: latest.noChangeClosure.terminalEventDigest,
      terminalProofDigest: latest.noChangeClosure.terminalProofDigest,
      observationDigest: latest.noChangeClosure.observationDigest,
      occurredAt: latest.noChangeClosure.closedAt,
    } } : {}),
  } as WriterLeaseCustodyReadback;
  if (Date.parse(latest.lease.expiresAt) <= now) return {
    contractVersion: 1,
    messageType: "writer.lease.custody.readback",
    repositoryBindingId: scope.repositoryBindingId,
    resolutionStatus: "EXPIRED",
    lease: latest.lease,
    writerAuthority: "UNPROVEN",
    authorityScope: "CUSTODY_LEDGER_ONLY",
    reason: "LEASE_EXPIRED_REQUIRES_FENCING",
    currentEpoch: state.currentEpoch,
    currentFencingToken: state.currentFencingToken,
    renewalAfterRenewByObserved: state.renewalAfterRenewByObserved,
    predecessor: predecessor(),
    nextGoalAdmission: "HOLD",
    recovery: null,
  };
  return {
    contractVersion: 1,
    messageType: "writer.lease.custody.readback",
    repositoryBindingId: scope.repositoryBindingId,
    resolutionStatus: "ACTIVE",
    lease: latest.lease,
    writerAuthority: "ACTIVE",
    authorityScope: "CUSTODY_LEDGER_ONLY",
    reason: "LEASE_ACTIVE",
    currentEpoch: state.currentEpoch,
    currentFencingToken: state.currentFencingToken,
    renewalAfterRenewByObserved: state.renewalAfterRenewByObserved,
    predecessor: predecessor(),
    nextGoalAdmission: "HOLD",
    recovery: null,
  } as WriterLeaseCustodyReadback;
}

function requestDigest(input: WriterLeaseRecoveryRequest, actorUserId: string): string {
  return computePayloadDigest({
    actorUserId,
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: input.repositoryBindingId,
    leaseId: input.leaseId,
    expectedEpoch: input.expectedEpoch,
    expectedFencingToken: input.expectedFencingToken,
    expectedLeaseDigest: input.expectedLeaseDigest,
    canonicalHead: input.canonicalHead,
    canonicalStatusDigest: input.canonicalStatusDigest,
    fencedWorktreeDigests: [...input.fencedWorktreeDigests],
    overlappingPaths: [...input.overlappingPaths],
  });
}

function recoveryReadback(scope: WriterLeaseCustodyScope, lease: WriterLease, state: ReplayState, recovery: NonNullable<WriterLeaseLedgerEvent["recovery"]>, occurredAt: string, status: "RECOVERED" | "ALREADY_APPLIED", snapshotCounters?: { currentEpoch: number; currentFencingToken: number }): WriterLeaseRecoveryReadback {
  return {
    contractVersion: 1,
    messageType: "writer.lease.custody.readback",
    status,
    repositoryBindingId: scope.repositoryBindingId,
    resolutionStatus: "FENCED",
    lease,
    writerAuthority: "RELEASED",
    authorityScope: "CUSTODY_LEDGER_ONLY",
    reason: recovery.reason,
    currentEpoch: snapshotCounters?.currentEpoch ?? state.currentEpoch,
    currentFencingToken: snapshotCounters?.currentFencingToken ?? state.currentFencingToken,
    renewalAfterRenewByObserved: state.renewalAfterRenewByObserved,
    predecessor: predecessor(),
    nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE",
    recovery: { recoveryId: recovery.recoveryId, idempotencyKey: recovery.idempotencyKey, requestDigest: recovery.requestDigest, occurredAt },
  };
}

function contractRequest(input: WriterLeaseRecoveryInput, now: number): WriterLeaseRecoveryRequest {
  const { actorUserId: _actorUserId, now: _now, ...contractFields } = input;
  const requestedAt = input.requestedAt ?? new Date(now).toISOString();
  const expiresAt = input.expiresAt ?? new Date(now + 300_000).toISOString();
  return parseWriterLeaseRecoveryRequest({
    contractVersion: 1,
    messageType: "writer.lease.recovery.request",
    requestId: input.requestId ?? `recovery-${input.idempotencyKey}`,
    correlationId: input.correlationId ?? `recovery-${input.idempotencyKey}`,
    requestedAt,
    expiresAt,
    ...contractFields,
  });
}

export async function readWriterLeaseCustody(store: WriterLeaseCustodyReadStore, scope: WriterLeaseCustodyScope, now = Date.now()): Promise<WriterLeaseCustodyReadback> {
  // RELEASED below describes the authoritative custody ledger only. It does
  // not signal or terminate a running companion; bridge event admission must
  // separately observe the newer fencing token.
  const read = async (lockedStore: Pick<WriterLeaseLedgerStore, "listEvents">): Promise<WriterLeaseCustodyReadback> => {
    const events = scopeEvents(await lockedStore.listEvents(scope), scope);
    return readbackFromState(scope, replay(events, now), now);
  };
  return store.withScopeLock ? store.withScopeLock(scope, lockedStore => read(lockedStore)) : read(store);
}

export async function recoverOrphanedWriter(store: WriterLeaseLedgerStore, input: WriterLeaseRecoveryInput): Promise<WriterLeaseRecoveryReadback> {
  const withScopeLock = requireScopeLock(store);
  const scope = { organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: input.repositoryBindingId, actorUserId: input.actorUserId };
  return withScopeLock(scope, lockedStore => recoverOrphanedWriterWithinLockedTransaction(lockedStore, input));
}

export async function recoverOrphanedWriterWithinLockedTransaction(
  store: WriterLeaseLedgerStore, input: WriterLeaseRecoveryInput,
): Promise<WriterLeaseRecoveryReadback> {
  const now = input.now ?? Date.now();
  const request = contractRequest(input, now);
  if (now < Date.parse(request.requestedAt) - WRITER_LEASE_RECOVERY_CLOCK_SKEW_MS) throw domain("WRITER_LEASE_RECOVERY_REQUEST_FUTURE", "writer recovery request is too far in the future", 400);
  const scope: WriterLeaseCustodyScope = { organizationId: request.organizationId, workspaceId: request.workspaceId, repositoryBindingId: request.repositoryBindingId, actorUserId: input.actorUserId };
  const run = async (lockedStore: WriterLeaseLedgerStore): Promise<WriterLeaseRecoveryReadback> => {
    const events = scopeEvents(await lockedStore.listEvents(scope), scope);
    const state = replay(events, now);
    const digest = requestDigest(request, input.actorUserId);
    const sameKey = state.recoveryEvents.find((event) => event.recovery?.idempotencyKey === request.idempotencyKey);
    if (sameKey?.recovery) {
      if (sameKey.recovery.requestDigest !== digest) throw domain("WRITER_LEASE_RECOVERY_IDEMPOTENCY_CONFLICT", "writer recovery idempotency key was reused with different evidence", 409);
      return recoveryReadback(scope, sameKey.lease, state, sameKey.recovery, sameKey.occurredAt, "ALREADY_APPLIED", { currentEpoch: sameKey.currentEpoch, currentFencingToken: sameKey.currentFencingToken });
    }
    if (now - Date.parse(request.requestedAt) > WRITER_LEASE_RECOVERY_MAX_TTL_MS) throw domain("WRITER_LEASE_RECOVERY_REQUEST_STALE", "writer recovery request is too old", 400);
    // A durable exact retry remains idempotent after the original request TTL.
    // Only a new recovery attempt is rejected for an expired request.
    if (now >= Date.parse(request.expiresAt)) throw domain("WRITER_LEASE_RECOVERY_REQUEST_EXPIRED", "writer recovery request has expired", 400);
    if (state.renewalAfterRenewByObserved) {
      throw domain("WRITER_LEASE_RENEWAL_AFTER_RENEW_BY", "a renewal observed after renewBy prevents authoritative orphan recovery", 409);
    }
    const target = state.leases.get(request.leaseId);
    if (!target) throw domain("WRITER_LEASE_NOT_FOUND", "writer lease was not found", 404);
    // The lease digest authenticates the predecessor baseline (including its
    // expectedHead). The request's canonicalHead is an observation captured at
    // recovery time and may legitimately be newer than that predecessor.
    if (target.lease.repositoryBindingId !== request.repositoryBindingId || target.lease.epoch !== request.expectedEpoch || target.lease.fencingToken !== request.expectedFencingToken || computeWriterLeaseDigest(target.lease) !== request.expectedLeaseDigest) throw domain("WRITER_LEASE_TARGET_CHANGED", "writer lease target no longer matches the recovery request", 409);
    const overlapOutsideLease = request.overlappingPaths.some((path) => !pathWithinLease(path, target.lease.allowedRelativePaths));
    if (overlapOutsideLease) throw domain("WRITER_LEASE_EVIDENCE_SCOPE_MISMATCH", "overlapping paths exceed the predecessor lease scope", 409);
    const duplicateTarget = state.recoveryEvents.find((event) => event.lease.leaseId === request.leaseId && event.lease.epoch === request.expectedEpoch && event.lease.fencingToken === request.expectedFencingToken);
    if (duplicateTarget?.recovery) throw domain("WRITER_LEASE_ALREADY_FENCED", "writer lease recovery has already been applied", 409);
    if (target.fenced) throw domain("WRITER_LEASE_ALREADY_FENCED", "writer lease is already fenced", 409);
    const activeOther = [...state.leases.values()].some((entry) => !entry.fenced && entry.lease.leaseId !== target.lease.leaseId && Date.parse(entry.lease.expiresAt) > now);
    if (activeOther) throw domain("WRITER_LEASE_ACTIVE", "another active writer lease still owns this repository binding", 409);
    if (Date.parse(target.lease.expiresAt) > now) throw domain("WRITER_LEASE_STILL_ACTIVE", "writer lease has not expired", 409);
    const nextEpoch = Math.max(state.currentEpoch, target.lease.epoch) + 1;
    const nextFencingToken = Math.max(state.currentFencingToken, target.lease.fencingToken) + 1;
    const occurredAt = new Date(now).toISOString();
    const recovery: NonNullable<WriterLeaseLedgerEvent["recovery"]> = {
      recoveryId: randomUUID(),
      idempotencyKey: request.idempotencyKey,
      requestDigest: digest,
      reason: state.currentEpoch > target.lease.epoch || state.currentFencingToken > target.lease.fencingToken ? "LEASE_SUPERSEDED_AND_FENCED" : "LEASE_EXPIRED_AND_FENCED",
      canonicalHead: request.canonicalHead,
      canonicalStatusDigest: request.canonicalStatusDigest,
      fencedWorktreeDigests: request.fencedWorktreeDigests,
      overlappingPaths: request.overlappingPaths,
    };
    const fenceEvent: WriterLeaseLedgerEvent = { action: "WRITER_LEASE_FENCED", organizationId: scope.organizationId, workspaceId: scope.workspaceId, repositoryBindingId: scope.repositoryBindingId, lease: target.lease, occurredAt, actorUserId: input.actorUserId, currentEpoch: nextEpoch, currentFencingToken: nextFencingToken, recovery, terminal: null };
    replay([...events, fenceEvent], now);
    await lockedStore.appendEvent(fenceEvent);
    const after = replay([...events, fenceEvent], now);
    return recoveryReadback(scope, target.lease, after, recovery, occurredAt, "RECOVERED", { currentEpoch: nextEpoch, currentFencingToken: nextFencingToken });
  };
  return run(store);
}

/** Internal authority adapter hook. This is not an HTTP endpoint or a Goal admission API. */
export interface RecordWriterLeaseInput {
  organizationId: string;
  workspaceId: string;
  lease: WriterLease;
  actorUserId?: string | null;
  occurredAt?: string;
}

/**
 * Appends an issuance event when the caller already owns the custody-scope
 * lock inside its transaction. This deliberately does not open a transaction
 * or acquire a second lock boundary.
 */
export async function recordWriterLeaseWithinLockedTransaction(
  _store: WriterLeaseLedgerStore,
  _input: RecordWriterLeaseInput,
): Promise<void> {
  throw domain("WRITER_LEASE_ADMISSION_REQUIRED", "Writer Lease issuance must use signed Cloud Execution Admission", 403);
}

export interface IssueWriterLeaseWithinLockedTransactionInput {
  organizationId: string;
  workspaceId: string;
  repositoryBindingId: string;
  actorUserId: string;
  deviceId: string;
  executionRunId?: string;
  expectedHead: string;
  allowedRelativePaths: readonly string[];
  scopeApprovalId: string;
  scopeDigest: string;
  requestId: string;
  requestDigest: string;
  /** Exact active ControlSession validated from the signed observation. */
  sessionId?: string;
  repositoryObservation?: WriterLeaseAdmissionRepositoryObservation;
  replacement?: UnstartedWriterLeaseReplacement;
  now?: number;
  leaseTtlMs?: number;
}

export interface IssuedWriterLeaseResult {
  lease: WriterLease;
  admission: WriterLeaseAdmissionReceipt;
  reused: boolean;
}

const EXECUTION_ADMISSION_LEASE_TTL_MS = 15 * 60_000;

/**
 * Allocates fencing state from the existing append-only ledger and records an
 * admission receipt with the lease in the caller's already-locked transaction.
 */
export async function issueWriterLeaseWithinLockedTransaction(
  store: WriterLeaseLedgerStore,
  input: IssueWriterLeaseWithinLockedTransactionInput,
): Promise<IssuedWriterLeaseResult> {
  if (!store.findAdmissionIssue) throw domain("WRITER_LEASE_SERIALIZATION_REQUIRED", "writer lease admission idempotency storage is unavailable", 503);
  const scope: WriterLeaseCustodyScope = {
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: input.repositoryBindingId,
    actorUserId: input.actorUserId,
  };
  const admission: WriterLeaseAdmissionReceipt = {
    requestId: input.requestId,
    requestDigest: input.requestDigest,
    scopeApprovalId: input.scopeApprovalId,
    scopeDigest: input.scopeDigest,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.repositoryObservation ? { repositoryObservation: input.repositoryObservation } : {}),
  };
  const previous = await store.findAdmissionIssue({ organizationId: input.organizationId, requestId: input.requestId });
  if (previous?.admission) {
    if (previous.actorUserId !== input.actorUserId || previous.admission.requestDigest !== input.requestDigest) throw domain("ADMISSION_IDEMPOTENCY_CONFLICT", "execution admission requestId was reused with different signed content or actor", 409);
    return { lease: previous.lease, admission: previous.admission, reused: true };
  }

  const now = input.now ?? Date.now();
  const ttl = input.leaseTtlMs ?? EXECUTION_ADMISSION_LEASE_TTL_MS;
  if (!Number.isSafeInteger(ttl) || ttl < 60_000 || ttl > 60 * 60_000) throw domain("WRITER_LEASE_TTL_INVALID", "writer lease TTL is outside the bounded admission policy", 500);
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/iu.test(input.expectedHead)) throw domain("WRITER_LEASE_BASELINE_INVALID", "signed repository HEAD is invalid", 400);
  if (!/^[a-f0-9]{64}$/u.test(input.scopeDigest) || !/^[a-f0-9]{64}$/u.test(input.requestDigest)) throw domain("WRITER_LEASE_SCOPE_INVALID", "writer lease scope or admission digest is invalid", 400);
  const events = scopeEvents(await store.listEvents(scope), scope);
  const state = replay(events, now);
  const unfenced = [...state.leases.values()].filter(entry => !entry.fenced);
  if (unfenced.some(entry => Date.parse(entry.lease.expiresAt) > now)) throw domain("WRITER_LEASE_ACTIVE", "an active writer lease still owns this repository binding", 409);
  if (unfenced.length > 0) throw domain("WRITER_LEASE_EXPIRED_REQUIRES_FENCING", "an expired writer lease must be fenced before a successor can be issued", 409);
  if ([...state.leases.values()].some(entry => entry.fenced && entry.terminalReason !== "LEASE_RELEASED" && entry.terminalReason !== "NO_CHANGE_CLOSED"
    && !state.replacedLeaseIds.has(entry.lease.leaseId) && entry.lease.leaseId !== input.replacement?.predecessorLeaseId)) {
    throw domain("WRITER_LEASE_SUCCESSOR_OUT_OF_SCOPE", "V1 does not permit successor issuance after a fenced predecessor", 409);
  }
  const epoch = Math.max(0, state.currentEpoch) + 1;
  const fencingToken = Math.max(0, state.currentFencingToken) + 1;
  if (!Number.isSafeInteger(epoch) || !Number.isSafeInteger(fencingToken)) throw domain("WRITER_LEASE_COUNTER_EXHAUSTED", "writer lease fencing counters are exhausted", 409);
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + ttl).toISOString();
  const lease = parseWriterLease({
    contractVersion: 1,
    messageType: "writer.lease",
    leaseId: randomUUID(),
    ownerId: input.deviceId,
    repositoryBindingId: input.repositoryBindingId,
    executionRunId: input.executionRunId ?? randomUUID(),
    scopeDigest: input.scopeDigest,
    expectedHead: input.expectedHead,
    allowedRelativePaths: input.allowedRelativePaths,
    issuedAt,
    expiresAt,
    renewBy: new Date(now + Math.floor(ttl * 0.8)).toISOString(),
    epoch,
    fencingToken,
  });
  const event: WriterLeaseLedgerEvent = {
    action: "WRITER_LEASE_ISSUED",
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: input.repositoryBindingId,
    lease,
    occurredAt: issuedAt,
    actorUserId: input.actorUserId,
    currentEpoch: epoch,
    currentFencingToken: fencingToken,
    recovery: null,
    terminal: null,
    admission,
    ...(input.replacement ? { replacement: input.replacement } : {}),
  };
  replay([...events, parseLedgerEventForWrite(event)], now);
  await store.appendEvent(event);
  return { lease, admission, reused: false };
}

export async function recordWriterLease(store: WriterLeaseLedgerStore, input: RecordWriterLeaseInput): Promise<void> {
  const withScopeLock = requireScopeLock(store);
  const parsedLease = parseWriterLease(input.lease);
  if (parsedLease.repositoryBindingId.length === 0) throw domain("WRITER_LEASE_SCOPE_INVALID", "writer lease repository binding is required", 400);
  const scope: WriterLeaseCustodyScope = { organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: parsedLease.repositoryBindingId };
  await withScopeLock(scope, async () => {
    throw domain("WRITER_LEASE_ADMISSION_REQUIRED", "Writer Lease issuance must use signed Cloud Execution Admission", 403);
  });
}

export interface WriterLeaseReleaseInput {
  organizationId: string;
  workspaceId: string;
  repositoryBindingId: string;
  leaseId: string;
  expectedEpoch: number;
  expectedFencingToken: number;
  expectedLeaseDigest: string;
  terminalProofDigest: string;
  canonicalHead: string;
  changedPathsDigest: string;
  actorUserId?: string | null;
  occurredAt?: string;
  terminalAt?: string;
  executionStatus?: "completed" | "interrupted" | "failed" | "cancelled";
  testSummary?: string | null;
  buildSummary?: string | null;
  candidateContentDigest?: string;
  integrationProofRequest?: WriterLeaseIntegrationProofRequest;
  now?: number;
}

export interface WriterLeaseNoChangeClosureInput {
  observation: WriterLeaseNoChangeObservationV1Envelope;
  /** Digest and key identity returned by the pre-transaction signature verifier. */
  verifiedObservationDigest: string;
  verifiedDevicePublicKeyHash: string;
  actorUserId?: string | null;
  now?: number;
}

/** Exact immutable terminal facts read from the persisted Job/Goal binding. */
export interface WriterLeaseNoChangeTerminalBindingQuery {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  now: number;
  observationIssuedAt: string;
  worktreePathDigest: string;
  worktreeLocationRevision: number;
  verifiedDevicePublicKeyHash: string;
  jobId: string;
  executionRunId: string;
  deviceId: string;
  writerLeaseId: string;
}

export interface WriterLeaseNoChangeTerminalBinding extends Omit<WriterLeaseNoChangeTerminalBindingQuery, "now"> {
  repositoryId: string;
  intentId: string;
  repositoryBindingId: string;
  goalId: string;
  goalVersionId: string;
  branch: string;
  repositoryObservationId: string;
  repositoryObservationDigest: string;
  repositoryObservationHead: string;
  repositoryObservationBranch: string;
  terminalAt: string;
  terminalProofDigest: string;
  terminalWorkspaceObservationDigest: string;
  terminalWorkspaceObservation: WriterLeaseNoChangeTerminalWorkspaceObservationV1 | null;
  finalHead: string;
  changedPaths: readonly string[];
  changedPathsDigest: string;
  executionStatus: string;
  evidenceReference: string;
  candidateContentDigestPresent: boolean;
  terminalResultPresent: boolean;
  sessionActive: boolean;
  sessionBindingValid: boolean;
  deviceActive: boolean;
  desktopLeaseActive: boolean;
  devicePublicKeyHash: string;
  repositoryLocationValid: boolean;
}

export async function readNoChangeWriterLeaseClosureReceipt(
  store: WriterLeaseLedgerStore,
  scope: WriterLeaseCustodyScope,
  observationInput: WriterLeaseNoChangeObservationV1Envelope,
  now = Date.now(),
): Promise<WriterLeaseCustodyReadback | null> {
  const observation = parseWriterLeaseNoChangeObservationV1(observationInput);
  if (observation.facts.organizationId !== scope.organizationId || observation.facts.workspaceId !== scope.workspaceId
    || observation.facts.repositoryBindingId !== scope.repositoryBindingId) {
    throw domain("WRITER_LEASE_NO_CHANGE_SCOPE_MISMATCH", "signed no-change observation is outside the requested lease scope", 409);
  }
  const read = async (lockedStore: WriterLeaseLedgerStore): Promise<WriterLeaseCustodyReadback | null> => {
    const events = scopeEvents(await lockedStore.listEvents(scope), scope);
    const matching = events.filter(event => event.action === "WRITER_LEASE_NO_CHANGE_CLOSED"
      && event.noChangeClosure?.requestId === observation.facts.requestId);
    if (matching.length > 1) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "duplicate no-change closure receipts exist for one request", 500);
    if (matching.length === 0) return null;
    const receipt = matching[0]!.noChangeClosure!;
    const digest = writerLeaseNoChangeObservationV1EnvelopeDigest(observation);
    if (receipt.observationDigest !== digest || receipt.requestDigest !== noChangeClosureRequestDigest(digest)) {
      throw domain("WRITER_LEASE_NO_CHANGE_REQUEST_CONFLICT", "the no-change request ID was replayed with different signed evidence", 409);
    }
    const closureIndex = events.indexOf(matching[0]!);
    return readbackFromState(scope, replay(events.slice(0, closureIndex + 1), now), now);
  };
  return store.withScopeLock ? store.withScopeLock(scope, read) : read(store);
}

/**
 * Consumes a fresh signed no-change observation and closes its exact active
 * candidate-free terminal in one WriterLease scope transaction. Signature and
 * session verification are performed by the HTTP boundary before this call;
 * the nonce insert, terminal/job re-read, fencing append, and closure receipt
 * are serialized together here.
 */
export async function closeNoChangeWriterLease(
  store: WriterLeaseLedgerStore,
  input: WriterLeaseNoChangeClosureInput,
): Promise<WriterLeaseCustodyReadback> {
  const observation = parseWriterLeaseNoChangeObservationV1(input.observation);
  const facts = observation.facts;
  const scope: WriterLeaseCustodyScope = {
    organizationId: facts.organizationId,
    workspaceId: facts.workspaceId,
    repositoryBindingId: facts.repositoryBindingId,
  };
  const withScopeLock = requireScopeLock(store);
  const now = input.now ?? Date.now();
  const observedAt = Date.parse(facts.issuedAt);
  const observationDigest = writerLeaseNoChangeObservationV1EnvelopeDigest(observation);
  if (input.verifiedObservationDigest !== observationDigest
    || typeof input.verifiedDevicePublicKeyHash !== "string" || input.verifiedDevicePublicKeyHash.length < 16) {
    throw domain("INVALID_DEVICE_PROOF", "no-change signature verification does not match the exact observation or device key", 401);
  }

  return withScopeLock(scope, async lockedStore => {
    const events = scopeEvents(await lockedStore.listEvents(scope), scope);
    const replayed = replay(events, now);
    const requestDigest = noChangeClosureRequestDigest(observationDigest);
    const prior = events.filter(event => event.action === "WRITER_LEASE_NO_CHANGE_CLOSED"
      && event.noChangeClosure?.requestId === facts.requestId);
    if (prior.length > 1) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "duplicate no-change closure receipts exist for one request", 500);
    if (prior.length === 1) {
      const receipt = prior[0]!.noChangeClosure!;
      if (receipt.requestDigest !== requestDigest || receipt.observationDigest !== observationDigest) {
        throw domain("WRITER_LEASE_NO_CHANGE_REQUEST_CONFLICT", "the no-change request ID was replayed with different signed evidence", 409);
      }
      const closureIndex = events.indexOf(prior[0]!);
      return readbackFromState(scope, replay(events.slice(0, closureIndex + 1), now), now);
    }

    if (!Number.isFinite(observedAt) || observedAt > now || now - observedAt > 5 * 60_000) {
      throw domain("STALE_DEVICE_PROOF", "no-change observation is outside the bounded freshness window", 401);
    }

    const target = replayed.leases.get(facts.writerLeaseId);
    if (!target) throw domain("WRITER_LEASE_NOT_FOUND", "the signed observation WriterLease was not found", 404);
    if (target.fenced || target.terminalReason !== null) throw domain("WRITER_LEASE_NOT_ACTIVE", "no-change closure requires the exact unfenced WriterLease", 409);
    if (Date.parse(target.lease.expiresAt) <= now) throw domain("WRITER_LEASE_EXPIRED", "expired WriterLease cannot be closed as a normal no-change completion", 409);
    if (target.lease.epoch !== facts.writerEpoch || target.lease.fencingToken !== facts.writerFencingToken
      || target.lease.leaseId !== facts.writerLeaseId || target.lease.executionRunId !== facts.executionRunId
      || target.lease.ownerId !== facts.deviceId || target.lease.expectedHead.toLowerCase() !== facts.expectedHead.toLowerCase()
      || computeWriterLeaseDigest(target.lease) !== facts.writerLeaseDigest) {
      throw domain("WRITER_LEASE_TARGET_CHANGED", "signed no-change evidence does not match the exact active WriterLease", 409);
    }

    const terminalEvents = events.filter(event => event.lease.leaseId === facts.writerLeaseId
      && event.action === "WRITER_LEASE_TERMINAL_RECORDED" && event.terminal !== null && event.terminal !== undefined);
    if (terminalEvents.length !== 1) throw domain("WRITER_LEASE_TERMINAL_NOT_RECORDED", "no-change closure requires exactly one immutable terminal record", 409);
    const terminalEvent = terminalEvents[0]!;
    const terminal = terminalEvent.terminal!;
    const emptyChangedPathsDigest = computePayloadDigest({ changedPaths: [] });
    if (terminal.executionStatus !== "completed" || terminal.candidateContentDigest !== undefined
      || terminal.terminalProofDigest !== facts.terminalProofDigest
      || terminal.canonicalHead.toLowerCase() !== facts.expectedHead.toLowerCase()
      || terminal.changedPathsDigest !== emptyChangedPathsDigest
      || facts.terminalChangedPathsDigest !== emptyChangedPathsDigest
      || Date.parse(facts.issuedAt) < Date.parse(terminal.terminalAt)) {
      throw domain("WRITER_LEASE_NO_CHANGE_TERMINAL_MISMATCH", "the terminal is not the exact completed candidate-free no-change result", 409);
    }

    if (!lockedStore.readNoChangeTerminalBinding) {
      throw domain("WRITER_LEASE_TERMINAL_BINDING_UNAVAILABLE", "authoritative terminal Job readback is unavailable", 503);
    }
    const job = await lockedStore.readNoChangeTerminalBinding({
      organizationId: facts.organizationId,
      workspaceId: facts.workspaceId,
      sessionId: facts.sessionId,
      now,
      observationIssuedAt: facts.issuedAt,
      worktreePathDigest: facts.worktreeIdentity.pathDigest,
      worktreeLocationRevision: facts.worktreeIdentity.locationRevision,
      verifiedDevicePublicKeyHash: input.verifiedDevicePublicKeyHash,
      jobId: facts.engineeringExecutionJobId,
      executionRunId: facts.executionRunId,
      deviceId: facts.deviceId,
      writerLeaseId: facts.writerLeaseId,
    });
    if (!job || job.organizationId !== facts.organizationId || job.workspaceId !== facts.workspaceId
      || job.sessionId !== facts.sessionId || !job.sessionActive || !job.sessionBindingValid
      || !job.deviceActive || !job.desktopLeaseActive
      || job.repositoryId !== facts.repositoryId || job.intentId !== facts.intentId
      || job.repositoryBindingId !== facts.repositoryBindingId || job.goalId !== facts.goalId
      || job.goalVersionId !== facts.goalVersionId || job.branch !== facts.branch
      || job.repositoryObservationId.length === 0 || !/^[a-f0-9]{64}$/u.test(job.repositoryObservationDigest)
      || job.repositoryObservationHead.toLowerCase() !== facts.expectedHead.toLowerCase()
      || job.repositoryObservationBranch !== facts.branch
      || job.jobId !== facts.engineeringExecutionJobId || job.executionRunId !== facts.executionRunId
      || job.deviceId !== facts.deviceId || job.writerLeaseId !== facts.writerLeaseId
      || Date.parse(job.terminalAt) !== Date.parse(terminal.terminalAt)
      || job.terminalProofDigest !== facts.terminalProofDigest
      || job.terminalWorkspaceObservationDigest !== facts.terminalWorkspaceObservationDigest
      || !job.terminalWorkspaceObservation
      || job.terminalWorkspaceObservation.branchRef !== facts.branch
      || job.terminalWorkspaceObservation.currentHead.toLowerCase() !== facts.expectedHead.toLowerCase()
      || job.finalHead.toLowerCase() !== facts.expectedHead.toLowerCase()
      || job.changedPaths.length !== 0 || job.changedPathsDigest !== emptyChangedPathsDigest
      || job.executionStatus !== "COMPLETED" || job.evidenceReference !== `writer-lease-release:${facts.writerLeaseId}:${facts.terminalProofDigest}`
      || job.candidateContentDigestPresent || !job.terminalResultPresent
      || job.devicePublicKeyHash !== input.verifiedDevicePublicKeyHash || !job.repositoryLocationValid) {
      throw domain("WRITER_LEASE_NO_CHANGE_JOB_MISMATCH", "the persisted terminal Job does not prove the signed no-change result", 409);
    }
    if (facts.sourceStatus.ignoredPaths.some(path => pathWithinLease(path, target.lease.allowedRelativePaths))) {
      throw domain("WRITER_LEASE_NO_CHANGE_IGNORED_SOURCE", "ignored files overlap the WriterLease source scope", 409);
    }

    if (!lockedStore.consumeNoChangeObservationNonce) {
      throw domain("WRITER_LEASE_NONCE_PERSISTENCE_UNAVAILABLE", "transactional no-change observation nonce persistence is unavailable", 503);
    }
    await lockedStore.consumeNoChangeObservationNonce({
      deviceId: facts.deviceId,
      sessionId: facts.sessionId,
      requestId: facts.requestId,
      nonce: facts.nonce,
      purpose: observation.purpose,
      issuedAt: observedAt,
      retentionExpiresAt: now + 15 * 60_000,
    });

    const closureBase: Omit<WriterLeaseNoChangeClosure, "closureDigest"> = {
      schemaVersion: 1,
      closureEventId: randomUUID(),
      closedAt: new Date(now).toISOString(),
      requestId: facts.requestId,
      requestDigest,
      terminalAuditEventId: terminalEvent.auditEventId ?? "",
      terminalEventDigest: computeWriterLeaseTerminalEventDigest(terminalEvent),
      terminalProofDigest: facts.terminalProofDigest,
      observationDigest,
      observation,
    };
    const closure = {
      ...closureBase,
      closureDigest: noChangeClosureEventDigest({ ...closureBase, closureDigest: "" }),
    } satisfies WriterLeaseNoChangeClosure;
    const event: WriterLeaseLedgerEvent = {
      action: "WRITER_LEASE_NO_CHANGE_CLOSED",
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      repositoryBindingId: scope.repositoryBindingId,
      lease: target.lease,
      occurredAt: closure.closedAt,
      actorUserId: input.actorUserId ?? null,
      currentEpoch: replayed.currentEpoch + 1,
      currentFencingToken: replayed.currentFencingToken + 1,
      recovery: null,
      terminal,
      noChangeClosure: closure,
    };
    const next = replay([...events, parseLedgerEventForWrite(event)], now);
    await lockedStore.appendEvent(event);
    return readbackFromState(scope, next, now);
  });
}


export interface WriterLeaseRenewalInput {
  organizationId: string;
  workspaceId: string;
  repositoryBindingId: string;
  deviceId: string;
  executionRunId: string;
  leaseId: string;
  expectedEpoch: number;
  expectedFencingToken: number;
  expectedExpiresAt: string;
  expectedRenewBy: string;
  actorUserId: string;
  renewalProof: WriterLeaseRenewalProofReceipt;
  beforeAppend?: (appendAt: number) => void;
  /** Internal deterministic clock seam for service tests; the HTTP route never accepts it. */
  now?: number;
}

function assertRenewalWindow(lease: WriterLease, now: number): void {
  const expiresAt = Date.parse(lease.expiresAt);
  const renewBy = Date.parse(lease.renewBy);
  if (expiresAt <= now) throw domain("WRITER_LEASE_EXPIRED", "an expired WriterLease cannot be renewed", 409);
  if (renewBy - now > WRITER_LEASE_RENEWAL_EARLY_WINDOW_MS) {
    throw domain("WRITER_LEASE_RENEWAL_TOO_EARLY", "WriterLease renewal is not open yet", 409);
  }
  if (renewBy < now) throw domain("WRITER_LEASE_RENEWAL_WINDOW_CLOSED", "WriterLease renewal must arrive by its current renewBy deadline", 409);
}

function sameRenewalLeaseIdentity(left: WriterLease, right: WriterLease): boolean {
  return left.leaseId === right.leaseId
    && left.ownerId === right.ownerId
    && left.repositoryBindingId === right.repositoryBindingId
    && left.executionRunId === right.executionRunId
    && left.scopeDigest === right.scopeDigest
    && left.expectedHead === right.expectedHead
    && JSON.stringify(left.allowedRelativePaths) === JSON.stringify(right.allowedRelativePaths)
    && left.issuedAt === right.issuedAt
    && left.epoch === right.epoch
    && left.fencingToken === right.fencingToken;
}

/**
 * Appends a same-Run extension of the exact active WriterLease. Every
 * immutable identity field is retained; callers must revalidate current
 * execution authority in the surrounding transaction first.
 */
export async function renewWriterLeaseWithinLockedTransaction(
  store: WriterLeaseLedgerStore,
  input: WriterLeaseRenewalInput,
): Promise<WriterLeaseCustodyReadback> {
  if ((input.now !== undefined && !Number.isSafeInteger(input.now))
    || !RFC3339_UTC.test(input.expectedExpiresAt) || !RFC3339_UTC.test(input.expectedRenewBy)
    || !Number.isSafeInteger(input.expectedEpoch) || input.expectedEpoch < 1
    || !Number.isSafeInteger(input.expectedFencingToken) || input.expectedFencingToken < 1) {
    throw domain("WRITER_LEASE_RENEWAL_REQUEST_INVALID", "WriterLease renewal identity is invalid", 400);
  }
  const scope: WriterLeaseCustodyScope = {
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: input.repositoryBindingId,
  };
  const events = scopeEvents(await store.listEvents(scope), scope);
  const now = input.now ?? Date.now();
  const state = replay(events, now);
  const target = state.leases.get(input.leaseId);
  if (!target) throw domain("WRITER_LEASE_NOT_FOUND", "writer lease was not found", 404);
  const issue = events.find(event => event.action === "WRITER_LEASE_ISSUED" && event.lease.leaseId === input.leaseId);
  if (!issue || issue.actorUserId !== input.actorUserId || target.lease.ownerId !== input.deviceId
    || target.lease.executionRunId !== input.executionRunId) {
    throw domain("WRITER_LEASE_RENEWAL_IDENTITY_MISMATCH", "renewal caller is not the original owner of this exact Run", 403);
  }
  if (target.lease.epoch !== input.expectedEpoch || target.lease.fencingToken !== input.expectedFencingToken
    || state.currentEpoch !== target.lease.epoch || state.currentFencingToken !== target.lease.fencingToken) {
    throw domain("WRITER_LEASE_TARGET_CHANGED", "renewal does not match the current active WriterLease fencing identity", 409);
  }
  if (target.fenced || target.terminal || (target.lastAction !== "WRITER_LEASE_ISSUED" && target.lastAction !== "WRITER_LEASE_RENEWED")) {
    throw domain("WRITER_LEASE_NOT_ACTIVE", "a terminal or fenced WriterLease cannot be renewed", 409);
  }

  // A retry after a lost HTTP response is idempotent by the expected previous
  // expiry/deadline pair. It returns current custody without extending twice.
  let previousLease = issue.lease;
  let retryAlreadyApplied = false;
  for (const event of events) {
    if (event.action === "WRITER_LEASE_RENEWED" && event.lease.leaseId === input.leaseId) {
      if (event.actorUserId === input.actorUserId
        && sameRenewalLeaseIdentity(previousLease, event.lease)
        && previousLease.expiresAt === input.expectedExpiresAt
        && previousLease.renewBy === input.expectedRenewBy) retryAlreadyApplied = true;
      previousLease = event.lease;
    }
  }
  if (target.lease.expiresAt !== input.expectedExpiresAt || target.lease.renewBy !== input.expectedRenewBy) {
    if (retryAlreadyApplied && target.lastAction === "WRITER_LEASE_RENEWED" && Date.parse(target.lease.expiresAt) > now) {
      return readbackFromState(scope, state, now);
    }
    throw domain("WRITER_LEASE_TARGET_CHANGED", "renewal no longer names the current WriterLease expiry and renewBy", 409);
  }
  if (!sameRenewalLeaseIdentity(issue.lease, target.lease)) {
    throw domain("WRITER_LEASE_TARGET_CHANGED", "the active WriterLease immutable identity changed", 409);
  }
  const proof = input.renewalProof;
  if (!proof || proof.proofVersion !== 1 || proof.purpose !== "PLANLOOP_WRITER_LEASE_RENEWAL_V1"
    || proof.httpMethod !== "POST" || proof.requestPath !== "/v1/writer-leases/renew"
    || proof.organizationId !== input.organizationId || proof.workspaceId !== input.workspaceId
    || proof.repositoryBindingId !== input.repositoryBindingId || proof.leaseId !== input.leaseId
    || proof.executionRunId !== input.executionRunId || proof.deviceId !== input.deviceId
    || proof.expectedEpoch !== input.expectedEpoch || proof.expectedFencingToken !== input.expectedFencingToken
    || proof.expectedExpiresAt !== input.expectedExpiresAt || proof.expectedRenewBy !== input.expectedRenewBy) {
    throw domain("WRITER_LEASE_RENEWAL_PROOF_INVALID", "the signed proof must bind the exact current WriterLease", 401);
  }
  assertRenewalWindow(target.lease, now);

  const ttl = Date.parse(issue.lease.expiresAt) - Date.parse(issue.lease.issuedAt);
  if (!Number.isSafeInteger(ttl) || ttl < 60_000 || ttl > WRITER_LEASE_RECOVERY_MAX_TTL_MS) {
    throw domain("WRITER_LEASE_TTL_INVALID", "the original server-bounded WriterLease TTL cannot be renewed", 409);
  }
  const expiresAt = new Date(now + ttl).toISOString();
  const renewBy = new Date(now + Math.floor(ttl * 0.8)).toISOString();
  if (Date.parse(expiresAt) <= Date.parse(target.lease.expiresAt)
    || Date.parse(renewBy) <= Date.parse(target.lease.renewBy)) {
    throw domain("WRITER_LEASE_RENEWAL_NOT_MONOTONIC", "renewal must extend both expiry and renewal deadline", 409);
  }
  const lease = parseWriterLease({ ...target.lease, expiresAt, renewBy });
  const event: WriterLeaseLedgerEvent = {
    action: "WRITER_LEASE_RENEWED",
    organizationId: scope.organizationId,
    workspaceId: scope.workspaceId,
    repositoryBindingId: scope.repositoryBindingId,
    lease,
    occurredAt: new Date(now).toISOString(),
    actorUserId: input.actorUserId,
    currentEpoch: state.currentEpoch,
    currentFencingToken: state.currentFencingToken,
    recovery: null,
    terminal: null,
    renewalProof: proof,
  };
  const next = replay([...events, event], now);
  await store.appendEvent(event, appendAt => {
    assertRenewalWindow(target.lease, appendAt);
    if (Date.parse(lease.expiresAt) <= appendAt || Date.parse(lease.renewBy) <= appendAt) {
      throw domain("WRITER_LEASE_RENEWAL_WINDOW_CLOSED", "renewal expired before its custody event could be appended", 409);
    }
    input.beforeAppend?.(appendAt);
  });
  return readbackFromState(scope, next, now);
}

export async function renewWriterLease(
  store: WriterLeaseLedgerStore,
  input: WriterLeaseRenewalInput,
): Promise<WriterLeaseCustodyReadback> {
  const scope: WriterLeaseCustodyScope = {
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: input.repositoryBindingId,
  };
  return requireScopeLock(store)(scope, lockedStore => renewWriterLeaseWithinLockedTransaction(lockedStore, input));
}

/** Records verified terminal facts without changing the active WriterLease.
 * Commit, push and integration custody must complete under this exact lease;
 * the separate release transition happens only after integration. */
export async function recordWriterLeaseTerminal(
  store: WriterLeaseLedgerStore,
  input: WriterLeaseReleaseInput,
): Promise<WriterLeaseCustodyReadback> {
  const withScopeLock = requireScopeLock(store);
  const scope: WriterLeaseCustodyScope = {
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: input.repositoryBindingId,
  };
  const run = async (lockedStore: WriterLeaseLedgerStore): Promise<WriterLeaseCustodyReadback> => {
    const scopedEvents = scopeEvents(await lockedStore.listEvents(scope), scope);
    const now = input.now ?? Date.now();
    const occurredAt = input.occurredAt ?? new Date(now).toISOString();
    const terminalAt = input.terminalAt ? new Date(input.terminalAt).toISOString() : occurredAt;
    const state = replay(scopedEvents, now);
    const target = state.leases.get(input.leaseId);
    if (!target) throw domain("WRITER_LEASE_NOT_FOUND", "writer lease was not found", 404);
    if (target.lease.repositoryBindingId !== input.repositoryBindingId
      || target.lease.epoch !== input.expectedEpoch
      || target.lease.fencingToken !== input.expectedFencingToken
      || computeWriterLeaseDigest(target.lease) !== input.expectedLeaseDigest) {
      throw domain("WRITER_LEASE_TARGET_CHANGED", "WriterLease terminal target no longer matches the requested lease identity", 409);
    }

    if (!/^[a-f0-9]{64}$/.test(input.terminalProofDigest)
      || !/^[a-f0-9]{64}$/.test(input.changedPathsDigest)
      || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.canonicalHead)) {
      throw domain("WRITER_LEASE_TERMINAL_PROOF_INVALID", "terminal evidence is invalid", 400);
    }
    if (!input.executionStatus || !["completed", "interrupted", "failed", "cancelled"].includes(input.executionStatus)) {
      throw domain("WRITER_LEASE_TERMINAL_PROOF_INVALID", "terminal execution status is required", 400);
    }
    if ([input.testSummary, input.buildSummary].some(summary => summary !== undefined && summary !== null
      && (typeof summary !== "string" || summary.length === 0 || summary.length > 512))) {
      throw domain("WRITER_LEASE_TERMINAL_PROOF_INVALID", "terminal verification summary is invalid", 400);
    }
    if (input.candidateContentDigest !== undefined && !/^[a-f0-9]{64}$/.test(input.candidateContentDigest)) {
      throw domain("WRITER_LEASE_TERMINAL_PROOF_INVALID", "candidate content identity is invalid", 400);
    }
    if (input.candidateContentDigest !== undefined && input.executionStatus !== "completed") {
      throw domain("WRITER_LEASE_TERMINAL_PROOF_INVALID", "candidate content identity is only valid for a completed execution", 400);
    }
    if (Date.parse(occurredAt) > now || Date.parse(terminalAt) < Date.parse(target.lease.issuedAt)
      || Date.parse(terminalAt) > Date.parse(occurredAt)) {
      throw domain("WRITER_LEASE_TERMINAL_PROOF_INVALID", "terminal timestamp is outside the active lease interval", 400);
    }

    const terminal = {
      terminalProofDigest: input.terminalProofDigest,
      canonicalHead: input.canonicalHead.toLowerCase(),
      changedPathsDigest: input.changedPathsDigest,
      terminalAt,
      executionStatus: input.executionStatus,
      testSummary: input.testSummary ?? null,
      buildSummary: input.buildSummary ?? null,
      ...(input.candidateContentDigest !== undefined ? { candidateContentDigest: input.candidateContentDigest.toLowerCase() } : {}),
    } satisfies NonNullable<WriterLeaseLedgerEvent["terminal"]>;
    const priorTerminal = scopedEvents.find(event => event.lease.leaseId === input.leaseId
      && (event.action === "WRITER_LEASE_TERMINAL_RECORDED" || event.action === "WRITER_LEASE_RELEASED")
      && event.terminal !== null && event.terminal !== undefined);
    if (priorTerminal) {
      if (!sameTerminalProofFacts(priorTerminal.terminal, terminal)
        || priorTerminal.terminal?.terminalProofDigest !== input.terminalProofDigest) {
        throw domain("WRITER_LEASE_TERMINAL_CONFLICT", "WriterLease terminal facts are immutable", 409);
      }
      if (priorTerminal.action === "WRITER_LEASE_RELEASED") {
        throw domain("WRITER_LEASE_NOT_ACTIVE", "terminal facts were already released; no active terminal record can be added", 409);
      }
      return readbackFromState(scope, state, now);
    }

    if (target.fenced) throw domain("WRITER_LEASE_ALREADY_FENCED", "terminal facts must be recorded before WriterLease release", 409);
    if (Date.parse(target.lease.expiresAt) <= now) throw domain("WRITER_LEASE_EXPIRED", "expired WriterLease cannot accept terminal facts", 409);
    if (target.lease.epoch !== input.expectedEpoch || target.lease.fencingToken !== input.expectedFencingToken
      || computeWriterLeaseDigest(target.lease) !== input.expectedLeaseDigest) {
      throw domain("WRITER_LEASE_TARGET_CHANGED", "terminal evidence does not match the exact active WriterLease", 409);
    }
    if (input.canonicalHead.toLowerCase() !== target.lease.expectedHead.toLowerCase()) {
      throw domain("WRITER_LEASE_TERMINAL_HEAD_MISMATCH", "terminal HEAD must retain the admitted lease baseline until custody integration", 409);
    }
    const event: WriterLeaseLedgerEvent = {
      action: "WRITER_LEASE_TERMINAL_RECORDED",
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      repositoryBindingId: scope.repositoryBindingId,
      lease: target.lease,
      occurredAt,
      actorUserId: input.actorUserId ?? null,
      currentEpoch: state.currentEpoch,
      currentFencingToken: state.currentFencingToken,
      recovery: null,
      terminal,
    };
    const next = replay([...scopedEvents, event], now);
    await lockedStore.appendEvent(event, appendAt => {
      if (Date.parse(target.lease.expiresAt) <= (input.now ?? appendAt)) {
        throw domain("WRITER_LEASE_EXPIRED", "expired WriterLease cannot accept terminal facts", 409);
      }
    });
    return readbackFromState(scope, next, input.now ?? Date.now());
  };
  return withScopeLock(scope, run);
}

/**
 * Records a normal managed-execution terminal transition. This is deliberately
 * an append-only release in the existing writer lease ledger; it is not the
 * orphan-recovery endpoint and it does not mutate Goal lifecycle state.
 */
export async function releaseWriterLease(store: WriterLeaseLedgerStore, input: WriterLeaseReleaseInput): Promise<WriterLeaseCustodyReadback> {
  const withScopeLock = requireScopeLock(store);
  const scope: WriterLeaseCustodyScope = { organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: input.repositoryBindingId };
  const run = async (lockedStore: WriterLeaseLedgerStore): Promise<WriterLeaseCustodyReadback> => {
    const scopedEvents = scopeEvents(await lockedStore.listEvents(scope), scope);
    const now = input.now ?? Date.now();
    const state = replay(scopedEvents, now);
    const target = state.leases.get(input.leaseId);
    if (!target) throw domain("WRITER_LEASE_NOT_FOUND", "writer lease was not found", 404);
    if (target.lease.epoch !== input.expectedEpoch || target.lease.fencingToken !== input.expectedFencingToken || computeWriterLeaseDigest(target.lease) !== input.expectedLeaseDigest) throw domain("WRITER_LEASE_TARGET_CHANGED", "writer lease target no longer matches the release request", 409);
    if (target.fenced) {
      const prior = scopedEvents.find(event => event.action === "WRITER_LEASE_RELEASED"
        && event.lease.leaseId === input.leaseId && event.lease.executionRunId === target.lease.executionRunId);
      if (prior?.integrationProof && input.integrationProofRequest
        && integrationProofMatchesRequest(prior.integrationProof, input.integrationProofRequest)
        && prior.actorUserId === (input.actorUserId ?? null)
        && (input.occurredAt === undefined || input.occurredAt === prior.occurredAt)
        && releaseRequestMatchesTerminal(prior.terminal, input)
        && state.currentEpoch === prior.currentEpoch && state.currentFencingToken === prior.currentFencingToken) {
        const readback = readbackFromState(scope, state, now);
        if (readback.resolutionStatus === "FENCED" && readback.reason === "LEASE_RELEASED"
          && readback.lease?.leaseId === target.lease.leaseId) return readback;
      }
    }
    if (target.fenced) throw domain("WRITER_LEASE_ALREADY_FENCED", "writer lease is already terminal", 409);
    if (Date.parse(target.lease.expiresAt) <= now) throw domain("WRITER_LEASE_EXPIRED", "expired writer lease requires orphan recovery", 409);
    if (input.occurredAt !== undefined && Date.parse(input.occurredAt) > now) {
      throw domain("WRITER_LEASE_TERMINAL_PROOF_INVALID", "WriterLease release timestamp is in the future", 400);
    }
    if (input.executionStatus !== "completed" || !input.candidateContentDigest
      || !/^[a-f0-9]{64}$/u.test(input.candidateContentDigest)) {
      throw domain("WRITER_LEASE_INTEGRATION_CANDIDATE_REQUIRED", "integrated source custody release requires the exact completed candidate identity", 409);
    }
    if (!input.integrationProofRequest) throw domain("WRITER_LEASE_INTEGRATION_CUSTODY_REQUIRED", "WriterLease release requires an exact Cloud integration custody readback", 409);
    if (!lockedStore.readIntegrationProof) throw domain("WRITER_LEASE_INTEGRATION_READBACK_UNAVAILABLE", "authoritative integration custody readback is unavailable", 503);
    const request = input.integrationProofRequest;
    if (request.organizationId !== scope.organizationId || request.workspaceId !== scope.workspaceId
      || request.repositoryBindingId !== scope.repositoryBindingId || request.leaseId !== target.lease.leaseId
      || request.executionRunId !== target.lease.executionRunId || request.expectedEpoch !== target.lease.epoch
      || request.expectedFencingToken !== target.lease.fencingToken || request.expectedLeaseDigest !== computeWriterLeaseDigest(target.lease)
      || request.terminalProofDigest !== input.terminalProofDigest
      || request.candidateContentDigest !== input.candidateContentDigest.toLowerCase()
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(request.goalId)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(request.jobId)
      || !Number.isSafeInteger(request.integrationCustodyRevision) || request.integrationCustodyRevision < 1) {
      throw domain("WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH", "integration custody request does not bind the exact active terminal WriterLease", 409);
    }
    const priorTerminalEvent = scopedEvents.find(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED"
      && event.lease.leaseId === target.lease.leaseId && event.lease.executionRunId === target.lease.executionRunId);
    if (!priorTerminalEvent?.terminal || !target.terminal) {
      throw domain("WRITER_LEASE_TERMINAL_NOT_RECORDED", "WriterLease release requires terminal result persistence before integration", 409);
    }
    if (!releaseRequestMatchesTerminal(priorTerminalEvent.terminal, input)) {
      throw domain("WRITER_LEASE_TERMINAL_CONFLICT", "release request differs from the immutable active-lease terminal record", 409);
    }
    const integrationProof = await lockedStore.readIntegrationProof(request);
    if (!integrationProof || !integrationProofMatchesRequest(integrationProof, request)) {
      throw domain("WRITER_LEASE_INTEGRATION_CUSTODY_NOT_PROVEN", "Cloud has no exact current INTEGRATION_PROVEN custody revision for this terminal WriterLease", 409);
    }
    const integrationObservedAt = Date.parse(strictTimestamp(integrationProof.observedAt, "integration observedAt"));
    const decisionNow = input.now ?? Date.now();
    const occurredAt = input.occurredAt ?? new Date(decisionNow).toISOString();
    const assertReleaseLeaseActive = (sample: number): void => {
      if (Date.parse(target.lease.expiresAt) <= sample) {
        throw domain("WRITER_LEASE_EXPIRED", "expired writer lease requires orphan recovery", 409);
      }
    };
    assertReleaseLeaseActive(decisionNow);
    if (Date.parse(occurredAt) > decisionNow) {
      throw domain("WRITER_LEASE_TERMINAL_PROOF_INVALID", "WriterLease release timestamp is in the future", 400);
    }
    if (integrationObservedAt > Date.parse(occurredAt) || integrationObservedAt > decisionNow) {
      throw domain("WRITER_LEASE_INTEGRATION_CUSTODY_NOT_PROVEN", "integration custody readback was observed after the requested release", 409);
    }
    const nextEpoch = Math.max(state.currentEpoch, target.lease.epoch) + 1;
    const nextFencingToken = Math.max(state.currentFencingToken, target.lease.fencingToken) + 1;
    const releaseEvent: WriterLeaseLedgerEvent = { action: "WRITER_LEASE_RELEASED", organizationId: scope.organizationId, workspaceId: scope.workspaceId, repositoryBindingId: scope.repositoryBindingId, lease: target.lease, occurredAt, actorUserId: input.actorUserId ?? null, currentEpoch: nextEpoch, currentFencingToken: nextFencingToken, recovery: null, terminal: priorTerminalEvent.terminal, integrationProof };
    const next = replay([...scopedEvents, releaseEvent], decisionNow);
    await lockedStore.appendEvent(releaseEvent, appendAt => assertReleaseLeaseActive(input.now ?? appendAt));
    return readbackFromState(scope, next, input.now ?? Date.now());
  };
  return withScopeLock(scope, run);
}

export class InMemoryWriterLeaseCustodyStore implements WriterLeaseLedgerStore {
  private readonly events: WriterLeaseLedgerEvent[] = [];
  private readonly locks = new Map<string, Promise<void>>();
  private readonly consumedNoChangeNonces = new Set<string>();
  private integrationProofForTests: WriterLeaseIntegrationProof | null = null;
  private noChangeTerminalBindingForTests: WriterLeaseNoChangeTerminalBinding | null = null;

  setIntegrationProofForTests(proof: WriterLeaseIntegrationProof): void {
    this.integrationProofForTests = { ...proof };
  }

  async readIntegrationProof(input: WriterLeaseIntegrationProofRequest): Promise<WriterLeaseIntegrationProof | null> {
    const proof = this.integrationProofForTests;
    return proof && integrationProofMatchesRequest(proof, input) ? { ...proof } : null;
  }

  setNoChangeTerminalBindingForTests(binding: WriterLeaseNoChangeTerminalBinding): void {
    this.noChangeTerminalBindingForTests = { ...binding, changedPaths: [...binding.changedPaths] };
  }

  async readNoChangeTerminalBinding(input: WriterLeaseNoChangeTerminalBindingQuery): Promise<WriterLeaseNoChangeTerminalBinding | null> {
    const binding = this.noChangeTerminalBindingForTests;
    return binding && binding.organizationId === input.organizationId && binding.workspaceId === input.workspaceId
      && binding.sessionId === input.sessionId
      && binding.jobId === input.jobId && binding.executionRunId === input.executionRunId
      && binding.deviceId === input.deviceId && binding.writerLeaseId === input.writerLeaseId
      && binding.worktreePathDigest === input.worktreePathDigest
      && binding.worktreeLocationRevision === input.worktreeLocationRevision
      && binding.devicePublicKeyHash === input.verifiedDevicePublicKeyHash
      ? { ...binding, changedPaths: [...binding.changedPaths] }
      : null;
  }

  async consumeNoChangeObservationNonce(input: RepositoryObservationNonceInput): Promise<void> {
    const key = `${input.deviceId}\u0000${input.nonce}`;
    if (this.consumedNoChangeNonces.has(key)) {
      throw domain("REPOSITORY_OBSERVATION_PROOF_REPLAY", "repository observation proof nonce was already consumed", 409);
    }
    this.consumedNoChangeNonces.add(key);
  }

  seedLease(input: { organizationId: string; workspaceId: string; lease: WriterLease; occurredAt?: string }): void {
    const event = { action: "WRITER_LEASE_ISSUED" as const, organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: input.lease.repositoryBindingId, lease: parseWriterLease(input.lease), occurredAt: input.occurredAt ?? input.lease.issuedAt, actorUserId: null, currentEpoch: input.lease.epoch, currentFencingToken: input.lease.fencingToken, recovery: null, terminal: null };
    const parsed = parseLedgerEventForWrite(event);
    this.events.push({ ...parsed, auditEventId: randomUUID(), lease: { ...parsed.lease, allowedRelativePaths: [...parsed.lease.allowedRelativePaths] }, recovery: null, terminal: null });
  }

  async listEvents(scope: WriterLeaseCustodyScope): Promise<readonly WriterLeaseLedgerEvent[]> {
  return this.events.filter((event) => event.organizationId === scope.organizationId && event.workspaceId === scope.workspaceId && event.repositoryBindingId === scope.repositoryBindingId).map((event) => ({ ...event, lease: { ...event.lease, allowedRelativePaths: [...event.lease.allowedRelativePaths] }, recovery: event.recovery ? { ...event.recovery, fencedWorktreeDigests: [...event.recovery.fencedWorktreeDigests], overlappingPaths: [...event.recovery.overlappingPaths] } : null, terminal: event.terminal ? { ...event.terminal } : null, ...(event.integrationProof ? { integrationProof: { ...event.integrationProof } } : {}), ...(event.noChangeClosure ? { noChangeClosure: { ...event.noChangeClosure, observation: { ...event.noChangeClosure.observation, facts: { ...event.noChangeClosure.observation.facts } } } } : {}) }));
  }

  async appendEvent(event: WriterLeaseLedgerEvent, appendGuard?: (appendAt: number) => void): Promise<void> {
    const parsed = parseLedgerEventForWrite(event);
    const existing = this.events.filter((item) => item.organizationId === parsed.organizationId && item.workspaceId === parsed.workspaceId && item.repositoryBindingId === parsed.repositoryBindingId);
    const appendAt = Date.now();
    replay([...existing, parsed], appendAt);
    appendGuard?.(appendAt);
    const persisted = {
      ...parsed,
      auditEventId: parsed.noChangeClosure?.closureEventId ?? randomUUID(),
      lease: { ...parsed.lease, allowedRelativePaths: [...parsed.lease.allowedRelativePaths] },
      recovery: parsed.recovery ? { ...parsed.recovery, fencedWorktreeDigests: [...parsed.recovery.fencedWorktreeDigests], overlappingPaths: [...parsed.recovery.overlappingPaths] } : null,
      terminal: parsed.terminal ? { ...parsed.terminal } : null,
      ...(parsed.integrationProof ? { integrationProof: { ...parsed.integrationProof } } : {}),
      ...(parsed.noChangeClosure ? { noChangeClosure: { ...parsed.noChangeClosure, observation: { ...parsed.noChangeClosure.observation, facts: { ...parsed.noChangeClosure.observation.facts } } } } : {}),
    };
    this.events.push(persisted);
    try {
      // Match Prisma transaction rollback when the post-append renewal guard fails.
      appendGuard?.(Date.now());
    } catch (error) {
      if (this.events.at(-1) === persisted) this.events.pop();
      throw error;
    }
  }

  async findAdmissionIssue(input: { organizationId: string; requestId: string }): Promise<WriterLeaseLedgerEvent | null> {
    const matches = this.events.filter(event => event.organizationId === input.organizationId
      && event.action === "WRITER_LEASE_ISSUED"
      && event.admission?.requestId === input.requestId);
    if (matches.length > 1) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "duplicate admission receipts exist for one actor request", 500);
    return matches[0] ?? null;
  }

  async withScopeLock<T>(scope: WriterLeaseCustodyScope, work: (store: WriterLeaseLedgerStore) => Promise<T>): Promise<T> {
    const key = scopeKey(scope);
    const previous = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.locks.set(key, current);
    await previous;
    try { return await work(this); } finally { release(); if (this.locks.get(key) === current) this.locks.delete(key); }
  }
}

class PrismaWriterLeaseLedgerStore implements WriterLeaseLedgerStore {
  constructor(private readonly db: any) {}

  async readIntegrationProof(input: WriterLeaseIntegrationProofRequest): Promise<WriterLeaseIntegrationProof | null> {
    if (!this.db.$queryRaw || !this.db.engineeringExecutionJob?.findUnique
      || !this.db.goalGitCustody?.findMany || !this.db.goalGitCustodyRevision?.findUnique) return null;

    // Goal custody writers acquire this same Goal row lock before appending a
    // revision. Holding it inside the existing WriterLease scope transaction
    // makes the revision check exact through the release append.
    await this.db.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${input.goalId}::uuid FOR UPDATE`;
    const job = await this.db.engineeringExecutionJob.findUnique({ where: { id: input.jobId } });
    if (!job || job.id !== input.jobId || job.organizationId !== input.organizationId || job.workspaceId !== input.workspaceId
      || job.goalId !== input.goalId || job.repositoryBindingId !== input.repositoryBindingId
      || job.executionRunId !== input.executionRunId || job.writerLeaseId !== input.leaseId
      || job.status !== "COMPLETED") return null;

    const terminal = isRecord(job.terminalResult) ? job.terminalResult : null;
    // Terminal result persistence binds the lease in the Job's writerLeaseId
    // and in the proof reference. Its JSON does not repeat writerLeaseId.
    const expectedEvidenceReference = `writer-lease-release:${input.leaseId}:${input.terminalProofDigest}`;
    if (!terminal || terminal.jobId !== input.jobId || terminal.executionRunId !== input.executionRunId
      || terminal.evidenceReference !== expectedEvidenceReference
      || (terminal.writerLeaseId !== undefined && terminal.writerLeaseId !== input.leaseId)
      || terminal.terminalProofDigest !== input.terminalProofDigest
      || terminal.repositoryBindingId !== input.repositoryBindingId || terminal.deviceId !== job.targetDeviceId
      || terminal.status !== "COMPLETED" || typeof terminal.finalHead !== "string"
      || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(terminal.finalHead)
      || typeof terminal.changedPathsDigest !== "string" || !/^[a-f0-9]{64}$/u.test(terminal.changedPathsDigest)
      || terminal.candidateContentDigest !== input.candidateContentDigest) return null;

    const aggregates = await this.db.goalGitCustody.findMany({
      where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId },
      orderBy: { createdAt: "asc" },
      take: 2,
    });
    if (!Array.isArray(aggregates) || aggregates.length !== 1) return null;
    const aggregate = aggregates[0];
    if (!aggregate || aggregate.repositoryBindingId !== input.repositoryBindingId
      || aggregate.repositoryId !== job.repositoryId || aggregate.goalVersionId !== job.goalVersionId
      || aggregate.mode !== "SOURCE_CHANGE" || aggregate.currentRevision !== input.integrationCustodyRevision) return null;

    const revision = await this.db.goalGitCustodyRevision.findUnique({
      where: { custodyId_revision: { custodyId: aggregate.id, revision: input.integrationCustodyRevision } },
    });
    if (!revision || revision.custodyId !== aggregate.id || revision.goalId !== input.goalId
      || revision.organizationId !== input.organizationId || revision.workspaceId !== input.workspaceId
      || revision.revision !== input.integrationCustodyRevision || revision.state !== "INTEGRATION_PROVEN"
      || aggregate.currentState !== revision.state || aggregate.currentDecisionDigest !== revision.decisionDigest
      || aggregate.identityDigest !== revision.identityDigest
      || typeof revision.decisionDigest !== "string" || !/^[a-f0-9]{64}$/u.test(revision.decisionDigest)
      || jsonDigest(revision.evaluation) !== revision.evaluationDigest || jsonDigest(revision.decision) !== revision.decisionDigest
      || !isRecord(revision.decision) || revision.decision.state !== "INTEGRATION_PROVEN") return null;
    const { readGoalGitCustodyHistoricalRevision } = await import("./goalGitCustodyService.js");
    await readGoalGitCustodyHistoricalRevision(this.db, aggregate, revision);

    let evaluation: ReturnType<typeof parseGoalGitCustodyEvaluationInput>;
    try { evaluation = parseGoalGitCustodyEvaluationInput(revision.evaluation); } catch { return null; }
    if (evaluation.mode !== "SOURCE_CHANGE") return null;
    const accepted = evaluation.acceptedIdentity as unknown as Record<string, any>;
    const currentAuthority = evaluation.currentAuthorityReadback as unknown as Record<string, any>;
    const writerAuthority = evaluation.currentWriterAuthority as unknown as Record<string, any>;
    const proofs = evaluation.proofs as unknown as Record<string, any>;
    if (accepted.goalId !== input.goalId || accepted.goalVersionId !== job.goalVersionId
      || accepted.repositoryBindingId !== input.repositoryBindingId
      || accepted.custodyRevision <= 0
      || accepted.writerLease?.leaseId !== input.leaseId
      || accepted.writerLease?.epoch !== input.expectedEpoch
      || accepted.writerLease?.fencingToken !== input.expectedFencingToken
      || accepted.writerLease?.leaseDigest !== input.expectedLeaseDigest
      || currentAuthority.goalId !== input.goalId || currentAuthority.goalVersionId !== job.goalVersionId
      || currentAuthority.repositoryBindingId !== input.repositoryBindingId
      || currentAuthority.custodyRevision !== accepted.custodyRevision
      || writerAuthority.status !== "ACTIVE" || writerAuthority.referencedLeaseId !== input.leaseId
      || writerAuthority.referencedLeaseDigest !== input.expectedLeaseDigest
      || writerAuthority.currentEpoch !== input.expectedEpoch || writerAuthority.currentFencingToken !== input.expectedFencingToken
      || writerAuthority.transitionProof?.valid !== true || writerAuthority.transitionProof?.transition !== "NONE"
      || writerAuthority.transitionProof?.referencesAcceptedLease !== true
      || writerAuthority.transitionProof?.occurredAfterIntegration !== false || writerAuthority.supersedingWriterActive !== false
      || proofs.pmAcceptance !== "VALID" || proofs.verifier !== "PASS"
      || proofs.durableEscrowVerified !== true || proofs.integrationContainmentProven !== true
      || proofs.remoteContainmentProven !== true || proofs.remoteContainsMatchingCommit !== true
      || proofs.freshRemoteReadback !== true || proofs.matchingCommitObserved !== true
      || proofs.commitTreeMatchesAcceptedRevision !== true || proofs.expectedParentMatches !== true
      || proofs.canonicalAncestryAdmissible !== true || proofs.explicitPushAuthority !== true
      || proofs.canonicalLineageAdvanced !== true || proofs.remoteLineageAdvanced !== true
      || proofs.durableEscrowOutsideDisposableWorkspace !== true || proofs.overlappingWriter !== false
      || proofs.outOfScopeBytes !== false || proofs.extraLocalCommits !== false || proofs.forcePushRequired !== false) return null;

    let attestation: ReturnType<typeof parseGoalGitCustodyObservationV1> | ReturnType<typeof parseGoalGitCustodyObservationV2>;
    try {
      if (!evaluation.deviceAttestation) return null;
      attestation = evaluation.deviceAttestation.requestVersion === 2
        ? parseGoalGitCustodyObservationV2(evaluation.deviceAttestation)
        : parseGoalGitCustodyObservationV1(evaluation.deviceAttestation);
    } catch { return null; }
    const facts = attestation.facts;
    const v2 = attestation.requestVersion === 2;
    if (attestation.requestVersion === 2 && (!evaluation.lifecycleReconciliation
      || evaluation.lifecycleReconciliation.contractVersion !== "GOAL_GIT_LIFECYCLE_V2"
      || !goalGitLifecycleReconciliationV2MatchesObservation(evaluation.lifecycleReconciliation, attestation))) return null;
    if (facts.organizationId !== input.organizationId || facts.workspaceId !== input.workspaceId
      || facts.goalId !== input.goalId || facts.goalVersionId !== job.goalVersionId
      || facts.repositoryBindingId !== input.repositoryBindingId || facts.repositoryId !== job.repositoryId
      || facts.deviceId !== job.targetDeviceId || facts.engineeringExecutionJobId !== input.jobId
      || facts.executionRunId !== input.executionRunId || facts.writerLeaseId !== input.leaseId
      || facts.terminalProofDigest !== input.terminalProofDigest || facts.custodyRevision !== accepted.custodyRevision
      // The terminal head is the V1 pre-integration baseline. The signed
      // observation may describe the later accepted commit; the exact Tree
      // check below binds that HEAD, parent, and ancestry to the same custody.
      || (v2 && (
        facts.observation.expectedParent !== terminal.finalHead.toLowerCase()
          || facts.baselineCommit !== terminal.finalHead.toLowerCase()
          || facts.observation.committedSha === null
          || facts.observation.currentHead !== facts.observation.committedSha
          || facts.observation.canonicalHead !== facts.observation.committedSha
          || facts.observation.commitTree !== facts.expectedCommitTreeOid
          || facts.observation.uniqueCommits.length > 1
          || facts.observation.uniqueCommits.some(commit => commit !== facts.observation.committedSha)
      ))
      || facts.baselineCommit !== terminal.finalHead.toLowerCase()
      || facts.baselineCommit !== accepted.acceptedCandidate?.baselineCommit
      || facts.escrowDigest !== accepted.acceptedCandidate.escrowDigest
      || facts.diffSha256 !== accepted.acceptedCandidate.diffSha256
      || facts.changedPathsDigest !== accepted.acceptedCandidate.changedPathsDigest
      || facts.observation.changedPathsDigest !== terminal.changedPathsDigest
      || facts.observation.currentCandidateBytesDigest !== input.candidateContentDigest
      || facts.observation.escrowBytesDigest !== input.candidateContentDigest
      || facts.observation.escrowManifestDigest !== facts.escrowDigest
      || facts.observation.integrationContainment !== "PROVEN" || facts.observation.remoteContainment !== "PROVEN"
      || !remoteContainsGoalGitCustodyCommit(facts.observation)) return null;

    if (v2) {
      const binding = await this.db.goalRepoBinding?.findUnique({ where: { id: input.repositoryBindingId } });
      if (!binding || binding.organizationId !== input.organizationId || binding.workspaceId !== input.workspaceId
        || binding.goalId !== input.goalId || binding.goalVersionId !== job.goalVersionId
        || binding.repositoryId !== job.repositoryId || binding.sessionId !== facts.sessionId
        || typeof binding.canonicalRemoteIdentity !== "string" || typeof binding.branch !== "string") return null;
      const { hasGoalGitCustodyIssuedPushAuthority } = await import("./goalGitCustodyPushAuthorityService.js");
      if (!await hasGoalGitCustodyIssuedPushAuthority({
        prisma: this.db, facts, acceptedIdentity: evaluation.acceptedIdentity,
        registeredRemoteIdentity: binding.canonicalRemoteIdentity, registeredDefaultBranch: binding.branch,
        committedRevision: revision.revision - 1,
      })) return null;
    }

    const observedAt = revision.observedAt instanceof Date ? revision.observedAt.toISOString() : String(revision.observedAt);
    const observedAtMs = Date.parse(observedAt);
    const remoteAtMs = Date.parse(facts.observation.remoteObservedAt ?? "");
    const signedAtMs = Date.parse(facts.issuedAt);
    if (!Number.isFinite(observedAtMs) || !Number.isFinite(remoteAtMs)
      || remoteAtMs > signedAtMs || signedAtMs > observedAtMs
      || observedAtMs - remoteAtMs > WRITER_LEASE_RECOVERY_CLOCK_SKEW_MS) return null;

    // Re-read immutable producer records through the transaction that will
    // append the release. Stored proof flags do not establish the Tree.
    if (!this.db.expectedCommitTreeAuthority?.findUnique || !this.db.goalRepoBinding?.findUnique
      || !this.db.device?.findUnique) return null;
    const [tree, binding, device] = await Promise.all([
      this.db.expectedCommitTreeAuthority.findUnique({
        where: { jobId_executionRunId: { jobId: input.jobId, executionRunId: input.executionRunId } },
        include: { acceptedAuthority: true, auditEvent: true },
      }),
      this.db.goalRepoBinding.findUnique({ where: { id: input.repositoryBindingId } }),
      this.db.device.findUnique({ where: { id: facts.deviceId } }),
    ]);
    const escrow = tree?.acceptedAuthority;
    const treeAudit = tree?.auditEvent;
    const auditFacts = treeAudit?.metadata;
    if (!escrow || escrow.organizationId !== input.organizationId || escrow.workspaceId !== input.workspaceId
      || escrow.jobId !== input.jobId || escrow.executionRunId !== input.executionRunId
      || escrow.goalId !== input.goalId || escrow.goalVersionId !== facts.goalVersionId
      || escrow.repositoryBindingId !== input.repositoryBindingId || escrow.repositoryId !== facts.repositoryId
      || escrow.deviceId !== facts.deviceId || escrow.custodyRevision !== facts.custodyRevision
      || escrow.terminalProofDigest !== input.terminalProofDigest || escrow.candidateContentDigest !== input.candidateContentDigest
      || escrow.baselineCommit !== facts.baselineCommit || escrow.acceptedEscrowDigest !== facts.escrowDigest
      || escrow.acceptedDiffSha256 !== facts.diffSha256 || escrow.changedPathsDigest !== facts.changedPathsDigest
      || !expectedCommitTreeAuthorityMatchesFacts(tree, facts, {
        leaseId: input.leaseId, epoch: input.expectedEpoch, fencingToken: input.expectedFencingToken,
      }, escrow.id)
      || !isExactGoalGitCustodyCandidateCommit(facts, tree.expectedCommitTreeOid)
      || treeAudit?.id !== tree.auditEventId || treeAudit.organizationId !== input.organizationId
      || treeAudit.action !== "EXPECTED_COMMIT_TREE_AUTHORITY_ACCEPTED"
      || treeAudit.resourceType !== "EXPECTED_COMMIT_TREE_AUTHORITY" || treeAudit.resourceId !== tree.id
      || !isRecord(auditFacts) || auditFacts.authorityId !== tree.id || auditFacts.requestDigest !== tree.requestDigest
      || auditFacts.expectedCommitTreeOid !== tree.expectedCommitTreeOid
      || !(tree.observedAt instanceof Date) || !Number.isFinite(tree.observedAt.getTime())
      || !(treeAudit.createdAt instanceof Date) || treeAudit.createdAt.getTime() !== tree.observedAt.getTime()
      || tree.observedAt.getTime() > remoteAtMs) return null;
    if (!binding || binding.sessionId !== facts.sessionId || binding.organizationId !== input.organizationId
      || binding.workspaceId !== input.workspaceId || binding.goalId !== input.goalId
      || binding.goalVersionId !== facts.goalVersionId || binding.repositoryId !== facts.repositoryId || !device) return null;
    try {
      await verifySignedRepositoryObservationV2({
        profile: GOAL_GIT_CUSTODY_OBSERVATION_V1_PROFILE,
        envelope: attestation,
        session: { id: binding.sessionId, organizationId: binding.organizationId, workspaceId: binding.workspaceId, deviceId: job.targetDeviceId },
        deviceStore: { getDevice: async () => ({
          id: device.id, organizationId: device.organizationId, workspaceId: device.workspaceId,
          publicKeyPem: device.publicKeyPem, status: device.status, lastHeartbeatAt: null,
        }) },
        consumeNonce: false,
        now: observedAtMs,
      });
    } catch (error) {
      if (error instanceof CloudDomainError) return null;
      throw error;
    }
    return {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      repositoryBindingId: input.repositoryBindingId,
      goalId: input.goalId,
      jobId: input.jobId,
      executionRunId: input.executionRunId,
      writerLeaseId: input.leaseId,
      writerEpoch: input.expectedEpoch,
      writerFencingToken: input.expectedFencingToken,
      terminalProofDigest: input.terminalProofDigest,
      candidateContentDigest: input.candidateContentDigest,
      custodyId: aggregate.id,
      revision: revision.revision,
      decisionDigest: revision.decisionDigest,
      observedAt,
    };
  }

  async readNoChangeTerminalBinding(input: WriterLeaseNoChangeTerminalBindingQuery): Promise<WriterLeaseNoChangeTerminalBinding | null> {
    if (!this.db.$queryRaw || !this.db.engineeringExecutionJob?.findUnique || !this.db.goalRepoBinding?.findUnique
      || !this.db.deviceRepositoryLocation?.findUnique) return null;
    const seed = await this.db.engineeringExecutionJob.findUnique({ where: { id: input.jobId } });
    if (!seed || seed.organizationId !== input.organizationId || seed.workspaceId !== input.workspaceId
      || seed.executionRunId !== input.executionRunId || seed.targetDeviceId !== input.deviceId
      || seed.writerLeaseId !== input.writerLeaseId) return null;
    await this.db.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${seed.goalId}::uuid FOR UPDATE`;
    await this.db.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${input.jobId}::uuid FOR UPDATE`;
    const job = await this.db.engineeringExecutionJob.findUnique({ where: { id: input.jobId } });
    if (!job || job.organizationId !== input.organizationId || job.workspaceId !== input.workspaceId
      || job.executionRunId !== input.executionRunId || job.targetDeviceId !== input.deviceId
      || job.goalId !== seed.goalId || job.goalVersionId !== seed.goalVersionId
      || job.repositoryBindingId !== seed.repositoryBindingId || job.repositoryId !== seed.repositoryId
      || job.writerLeaseId !== input.writerLeaseId || job.status !== "COMPLETED") return null;
    const binding = await this.db.goalRepoBinding.findUnique({ where: { id: job.repositoryBindingId } });
    if (!binding || binding.organizationId !== input.organizationId || binding.workspaceId !== input.workspaceId
      || binding.sessionId !== input.sessionId || binding.goalId !== job.goalId
      || binding.goalVersionId !== job.goalVersionId || binding.repositoryId !== job.repositoryId) return null;
    await this.db.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
    await this.db.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${input.deviceId}::uuid FOR UPDATE`;
    await this.db.$queryRaw`SELECT "id" FROM "DeviceRepositoryLocation" WHERE "deviceId" = ${input.deviceId}::uuid AND "repositoryId" = ${job.repositoryId}::uuid FOR UPDATE`;
    const session = this.db.controlSession?.findUnique ? await this.db.controlSession.findUnique({ where: { id: input.sessionId } }) : null;
    const device = this.db.device?.findUnique ? await this.db.device.findUnique({ where: { id: input.deviceId } }) : null;
    const location = await this.db.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: input.deviceId, repositoryId: job.repositoryId } } });
    const terminal = isRecord(job.terminalResult) ? job.terminalResult : null;
    let terminalWorkspaceObservation: WriterLeaseNoChangeTerminalWorkspaceObservationV1 | null = null;
    try {
      terminalWorkspaceObservation = parseWriterLeaseNoChangeTerminalWorkspaceObservation(terminal?.workspaceObservation);
    } catch {
      // A candidate-less no-change terminal must persist its exact clean
      // managed-worktree observation. Missing or malformed legacy payloads
      // remain terminal-only and cannot close the lease.
    }
    const terminalWorkspaceObservationDigest = terminalWorkspaceObservation
      ? computePayloadDigest(terminalWorkspaceObservation)
      : "";
    const changedPaths = terminal && Array.isArray(terminal.changedPaths)
      && terminal.changedPaths.every((path: unknown) => typeof path === "string")
      ? terminal.changedPaths as string[]
      : ["<missing-or-invalid-changed-paths>"];
    const jobTerminalAt = job.terminalAt instanceof Date ? job.terminalAt.toISOString() : String(job.terminalAt ?? "");
    const resultTerminalAt = terminal && typeof terminal.terminalAt === "string" ? terminal.terminalAt : "";
    return {
      organizationId: job.organizationId,
      workspaceId: job.workspaceId,
      repositoryId: job.repositoryId,
      intentId: job.intentId,
      repositoryBindingId: job.repositoryBindingId,
      goalId: job.goalId,
      goalVersionId: job.goalVersionId,
      branch: binding.branch,
      observationIssuedAt: input.observationIssuedAt,
      worktreePathDigest: input.worktreePathDigest,
      worktreeLocationRevision: input.worktreeLocationRevision,
      verifiedDevicePublicKeyHash: input.verifiedDevicePublicKeyHash,
      repositoryObservationId: typeof job.repositoryObservationId === "string" ? job.repositoryObservationId : "",
      repositoryObservationDigest: typeof job.repositoryObservationDigest === "string" ? job.repositoryObservationDigest : "",
      repositoryObservationHead: typeof job.repositoryObservationHead === "string" ? job.repositoryObservationHead : "",
      repositoryObservationBranch: typeof job.repositoryObservationBranch === "string" ? job.repositoryObservationBranch : "",
      jobId: job.id,
      sessionId: input.sessionId,
      executionRunId: job.executionRunId,
      deviceId: job.targetDeviceId,
      writerLeaseId: job.writerLeaseId,
      terminalAt: resultTerminalAt || jobTerminalAt,
      terminalProofDigest: terminal && typeof terminal.terminalProofDigest === "string" ? terminal.terminalProofDigest : "",
      terminalWorkspaceObservationDigest,
      terminalWorkspaceObservation,
      finalHead: terminal && typeof terminal.finalHead === "string" ? terminal.finalHead : "",
      changedPaths,
      changedPathsDigest: terminal && typeof terminal.changedPathsDigest === "string" ? terminal.changedPathsDigest : "",
      executionStatus: terminal && typeof terminal.status === "string" ? terminal.status : "",
      evidenceReference: terminal && typeof terminal.evidenceReference === "string" ? terminal.evidenceReference : "",
      candidateContentDigestPresent: Boolean(terminal && Object.prototype.hasOwnProperty.call(terminal, "candidateContentDigest")),
      terminalResultPresent: terminal !== null && Array.isArray(terminal.changedPaths)
        && typeof terminal.terminalAt === "string" && terminal.terminalAt === jobTerminalAt,
      sessionActive: session?.status === "ACTIVE",
      sessionBindingValid: Boolean(session && session.organizationId === input.organizationId
        && session.workspaceId === input.workspaceId && session.deviceId === input.deviceId
        && session.repositoryId === job.repositoryId && session.currentGoalRepoBindingId === binding.id
        && session.currentGoalRepoBindingOrganizationId === input.organizationId
        && session.currentGoalRepoBindingWorkspaceId === input.workspaceId
        && session.authorityRevision === binding.authorityRevision
        && session.activeGoalRef === binding.legacyActiveGoalRef
        && session.membershipId !== null && session.membershipId === device?.membershipId),
      deviceActive: device?.status === "ACTIVE" && device.organizationId === input.organizationId
        && device.workspaceId === input.workspaceId,
      desktopLeaseActive: device?.desktopLeaseExpiresAt instanceof Date
        && device.desktopLeaseExpiresAt.getTime() > input.now,
      devicePublicKeyHash: typeof device?.publicKeyHash === "string" ? device.publicKeyHash : "",
      repositoryLocationValid: Boolean(location && location.organizationId === input.organizationId
        && location.workspaceId === input.workspaceId && location.membershipId === session?.membershipId
        && location.deviceId === input.deviceId && location.repositoryId === job.repositoryId
        && location.canonicalRepoPathHash?.toLowerCase() === input.worktreePathDigest.toLowerCase()
        && location.locationRevision === input.worktreeLocationRevision
        && location.observedAt instanceof Date && location.observedAt.getTime() <= Date.parse(input.observationIssuedAt)),
    };
  }

  async consumeNoChangeObservationNonce(input: RepositoryObservationNonceInput): Promise<void> {
    try {
      await this.db.authoritySnapshotNonce.create({
        data: {
          id: randomUUID(),
          deviceId: input.deviceId,
          sessionId: input.sessionId,
          nonce: input.nonce,
          requestId: input.requestId,
          runId: input.requestId,
          purpose: input.purpose,
          expectedAuthorityRevision: null,
          issuedAt: new Date(input.issuedAt),
          retentionExpiresAt: new Date(input.retentionExpiresAt),
          consumedAt: new Date(),
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw domain("REPOSITORY_OBSERVATION_PROOF_REPLAY", "repository observation proof nonce was already consumed", 409);
      }
      throw error;
    }
  }

  private async readLedger(scope: WriterLeaseCustodyScope): Promise<{ events: WriterLeaseLedgerEvent[]; lastCreatedAt: number | null }> {
    const rows = await this.db.auditEvent.findMany({ where: { organizationId: scope.organizationId, resourceType: "WRITER_LEASE", resourceId: scope.repositoryBindingId, action: { in: [...WRITER_LEASE_LEDGER_ACTIONS] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    let lastCreatedAt: number | null = null;
    const events = rows.map((row: any) => {
      if (row.resourceId !== scope.repositoryBindingId || row.organizationId !== scope.organizationId || !isRecord(row.metadata) || row.metadata.repositoryBindingId !== scope.repositoryBindingId || row.metadata.organizationId !== scope.organizationId || row.metadata.workspaceId !== scope.workspaceId || row.metadata.action !== row.action) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease audit event scope or action does not match its resource", 500);
      }
      const createdAt = row.createdAt instanceof Date ? row.createdAt.getTime() : Date.parse(String(row.createdAt));
      if (!Number.isFinite(createdAt)) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease audit creation time is invalid", 500);
      }
      if (lastCreatedAt !== null && createdAt <= lastCreatedAt) {
        // A random UUID cannot prove append order for same-millisecond rows.
        // In particular, do not use caller-supplied occurredAt to reorder them.
        throw domain(WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS, "writer lease audit append order is ambiguous", 409);
      }
      lastCreatedAt = createdAt;
      const occurredAt = row.metadata.occurredAt ?? (row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt));
      const event = parseLedgerEvent({ ...row.metadata, actorUserId: row.actorUserId, occurredAt });
      if (event.noChangeClosure && event.noChangeClosure.closureEventId !== row.id) {
        throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "no-change closure event ID does not match its immutable AuditEvent row", 500);
      }
      return { ...event, auditEventId: row.id };
    });
    return { events, lastCreatedAt };
  }

  async listEvents(scope: WriterLeaseCustodyScope): Promise<readonly WriterLeaseLedgerEvent[]> {
    return (await this.readLedger(scope)).events;
  }

  async appendEvent(event: WriterLeaseLedgerEvent, appendGuard?: (appendAt: number) => void): Promise<void> {
    if (event.action === "WRITER_LEASE_ISSUED" && !event.admission) {
      throw domain("WRITER_LEASE_ADMISSION_REQUIRED", "new persisted Writer Lease issue events require the signed Cloud Admission receipt", 403);
    }
    const parsed = parseLedgerEventForWrite(event);
    const ledger = await this.readLedger({ organizationId: parsed.organizationId, workspaceId: parsed.workspaceId, repositoryBindingId: parsed.repositoryBindingId });
    const now = Date.now();
    if (ledger.lastCreatedAt !== null && ledger.lastCreatedAt > now + WRITER_LEASE_RECOVERY_CLOCK_SKEW_MS) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "writer lease audit clock is too far ahead", 500);
    }
    // The caller holds the custody-scope lock. Prisma's timestamp has
    // millisecond precision, so reserve a distinct append key even if two
    // writes happen within the same millisecond or the wall clock regresses.
    const createdAt = new Date(Math.max(now, (ledger.lastCreatedAt ?? now - 1) + 1));
    replay([...ledger.events, parsed], createdAt.getTime());
    appendGuard?.(createdAt.getTime());
    const audit = await this.db.auditEvent.create({ data: { ...(parsed.noChangeClosure ? { id: parsed.noChangeClosure.closureEventId } : {}), organizationId: parsed.organizationId, actorUserId: parsed.actorUserId, action: parsed.action, resourceType: "WRITER_LEASE", resourceId: parsed.repositoryBindingId, metadata: eventMetadata(parsed), createdAt } });
    // This runs inside the same caller-held Prisma transaction as the insert.
    appendGuard?.(Date.now());
    if (parsed.action === "WRITER_LEASE_RELEASED" && parsed.integrationProof) {
      const source = await this.db.goalGitCustodyRevision.findUnique({
        where: { custodyId_revision: { custodyId: parsed.integrationProof.custodyId, revision: parsed.integrationProof.revision } },
      });
      if (source?.evaluation?.deviceAttestation?.requestVersion === 2) {
        const { finalizeGoalGitCustodyAfterWriterRelease } = await import("./goalGitCustodyService.js");
        await finalizeGoalGitCustodyAfterWriterRelease(this.db, audit.id, parsed.integrationProof.custodyId, parsed.integrationProof.revision);
      }
    }
  }

  async findAdmissionIssue(input: { organizationId: string; requestId: string }): Promise<WriterLeaseLedgerEvent | null> {
    const rows = await this.db.auditEvent.findMany({
      where: {
        organizationId: input.organizationId,
        action: "WRITER_LEASE_ISSUED",
        resourceType: "WRITER_LEASE",
        metadata: { path: ["admission", "requestId"], equals: input.requestId },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 2,
    });
    if (rows.length > 1) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "duplicate admission receipts exist for one actor request", 500);
    const row = rows[0];
    if (!row) return null;
    if (
      !isRecord(row.metadata)
      || ![2, 3, 8, 9, 11].some(version => version === row.metadata.schemaVersion)
      || row.organizationId !== input.organizationId
      || row.resourceType !== "WRITER_LEASE"
      || typeof row.resourceId !== "string"
      || row.action !== "WRITER_LEASE_ISSUED"
      || row.metadata.action !== row.action
      || row.metadata.organizationId !== row.organizationId
      || row.metadata.repositoryBindingId !== row.resourceId
      || !isRecord(row.metadata.admission)
      || row.metadata.admission.requestId !== input.requestId
    ) {
      throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "admission receipt audit event scope is invalid", 500);
    }
    const occurredAt = row.metadata.occurredAt ?? (row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt));
    const parsed = parseLedgerEvent({ ...row.metadata, actorUserId: row.actorUserId, occurredAt });
    if (
      parsed.action !== row.action
      || parsed.organizationId !== row.organizationId
      || parsed.repositoryBindingId !== row.resourceId
      || parsed.admission?.requestId !== input.requestId
    ) throw domain("WRITER_LEASE_LEDGER_INTEGRITY_FAILURE", "admission receipt audit event does not match its indexed row", 500);
    return parsed;
  }
}

/**
 * Acquires the canonical writer-custody lock order using a caller-owned Prisma
 * transaction, then exposes ledger reads/appends on that same transaction.
 * Admission can therefore commit its run, lease, and ledger event atomically.
 */
export async function withWriterLeaseScopeLockInTransaction<T>(
  tx: Prisma.TransactionClient,
  scope: WriterLeaseCustodyScope,
  work: (store: WriterLeaseLedgerStore) => Promise<T>,
): Promise<T> {
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${scope.organizationId}::uuid FOR UPDATE`;
  const organization = await tx.organization.findUnique({ where: { id: scope.organizationId }, select: { id: true, active: true } });
  if (!organization || !organization.active) throw domain("WRITER_LEASE_SCOPE_NOT_FOUND", "writer lease organization was not found or is inactive", 404);

  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${scope.workspaceId}::uuid AND "organizationId" = ${scope.organizationId}::uuid FOR UPDATE`;
  const workspace = await tx.workspace.findUnique({ where: { id: scope.workspaceId }, select: { id: true, organizationId: true, active: true } });
  if (!workspace || !workspace.active || workspace.organizationId !== scope.organizationId) throw domain("WRITER_LEASE_SCOPE_NOT_FOUND", "writer lease workspace was not found in the organization or is inactive", 404);

  if (scope.actorUserId) {
    await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${scope.actorUserId}::uuid AND "workspaceId" = ${scope.workspaceId}::uuid FOR UPDATE`;
    const membership = await tx.membership.findUnique({ where: { userId_workspaceId: { userId: scope.actorUserId, workspaceId: scope.workspaceId } }, select: { role: true, status: true } });
    if (!membership || membership.status !== "ACTIVE" || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw domain("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
  }

  return work(new PrismaWriterLeaseLedgerStore(tx));
}

export class PrismaWriterLeaseCustodyStore implements WriterLeaseLedgerStore {
  constructor(private readonly prisma: PrismaClient) {}

  listEvents(scope: WriterLeaseCustodyScope): Promise<readonly WriterLeaseLedgerEvent[]> {
    return new PrismaWriterLeaseLedgerStore(this.prisma).listEvents(scope);
  }

  appendEvent(event: WriterLeaseLedgerEvent): Promise<void> {
    // The standalone entry point must use the same lock as all other writers;
    // otherwise two processes could reserve the same millisecond.
    return this.withScopeLock({ organizationId: event.organizationId, workspaceId: event.workspaceId,
      repositoryBindingId: event.repositoryBindingId }, locked => locked.appendEvent(event));
  }

  findAdmissionIssue(input: { organizationId: string; requestId: string }): Promise<WriterLeaseLedgerEvent | null> {
    return new PrismaWriterLeaseLedgerStore(this.prisma).findAdmissionIssue(input);
  }

  async withScopeLock<T>(scope: WriterLeaseCustodyScope, work: (store: WriterLeaseLedgerStore) => Promise<T>): Promise<T> {
    return this.prisma.$transaction((tx) => withWriterLeaseScopeLockInTransaction(tx, scope, work));
  }
}

/** Read-only ledger access that shares a caller-owned Prisma snapshot. */
export function createWriterLeaseLedgerReaderInTransaction(tx: Prisma.TransactionClient): Pick<WriterLeaseCustodyStore, "listEvents"> {
  const ledger = new PrismaWriterLeaseLedgerStore(tx);
  return { listEvents: scope => ledger.listEvents(scope) };
}
