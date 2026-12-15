import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  GOAL_GIT_CUSTODY_CONTRACT_VERSION,
  canonicalGoalVersionBytes,
  computeWriterLeaseDigest,
  evaluateGoalGitCustody,
  goalGitCustodyIdentityDigest,
  goalGitLifecycleReconciliationV2MatchesObservation,
  parseWriterLease,
  parseGoalContractPayloadByVersion,
  parseGoalVersionPredecessorAnchor,
  parseGoalGitCustodyEvaluationInput,
  parseGoalGitCustodyObservationV1,
  parseGoalGitCustodyObservationV2,
  type GoalVersionPredecessorAnchor,
  type GoalGitCustodyDecision,
  type GoalGitCustodyEvaluationInput,
  type GoalGitCustodyObservationV2Envelope,
  type GoalGitCustodyWriterAuthority,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import {
  computeWriterLeaseTerminalEventDigest,
  PrismaWriterLeaseCustodyStore,
  readWriterLeaseCustody,
  WRITER_LEASE_LEDGER_ACTIONS,
  type WriterLeaseCustodyScope,
} from "./writerLeaseRecoveryService.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Record<string, any>;

export interface GoalGitCustodyAssertion {
  custodyId: string;
  revision: number;
  identityDigest: string;
}

export interface RecordGoalGitCustodyRevisionInput {
  organizationId: string;
  workspaceId: string;
  idempotencyKey: string;
  evaluation: GoalGitCustodyEvaluationInput;
  writerLeaseAuditEventId?: string | null;
  recordedByUserId?: string | null;
  expectedCurrentRevision?: number;
}

export interface GoalGitCustodyReadback {
  custodyId: string;
  organizationId: string;
  workspaceId: string;
  goalId: string;
  repositoryId: string;
  repositoryBindingId: string;
  goalVersionId: string;
  mode: "SOURCE_CHANGE" | "NO_SOURCE_CHANGE";
  custodyRevision: number | null;
  identityDigest: string;
  currentRevision: number;
  currentState: string;
  currentDecisionDigest: string;
  revisionId: string;
  revision: number;
  evaluation: GoalGitCustodyEvaluationInput;
  signedObservationBinding: GoalGitCustodyObservationBindingV1 | GoalGitCustodyObservationBindingV2 | null;
  decision: GoalGitCustodyDecision;
  auditEventId: string;
  writerLeaseAuditEventId: string | null;
  recordedByUserId: string | null;
  observedAt: string;
  createdAt: string;
}

export interface GoalGitCustodyObservationBindingV1 {
  schemaVersion: 1;
  purpose: "GOAL_GIT_CUSTODY_OBSERVATION_BINDING";
  signedObservation: NonNullable<Extract<GoalGitCustodyEvaluationInput, { mode: "SOURCE_CHANGE" }>["deviceAttestation"]>;
  writerLease: { leaseId: string; epoch: number; fencingToken: number };
  custody: { custodyId: string; revisionId: string; revision: number };
  integrity: {
    requestDigest: string;
    evaluationDigest: string;
    decisionDigest: string;
    auditEventId: string;
    writerLeaseAuditEventId: string | null;
  };
  bindingDigest: string;
}

export interface GoalGitCustodyObservationBindingV2 {
  schemaVersion: 2;
  purpose: "GOAL_GIT_CUSTODY_OBSERVATION_BINDING_V2";
  signedObservation: GoalGitCustodyObservationV2Envelope;
  writerLease: { leaseId: string; epoch: number; fencingToken: number };
  custody: { custodyId: string; revisionId: string; revision: number };
  integrity: {
    requestDigest: string;
    evaluationDigest: string;
    decisionDigest: string;
    auditEventId: string;
    writerLeaseAuditEventId: string | null;
  };
  bindingDigest: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function bounded(value: unknown, field: string, max = 256): string {
  if (typeof value !== "string") fail("GOAL_GIT_CUSTODY_REQUEST_INVALID", `${field} must be a string`, 400);
  const normalized = value.trim();
  if (!normalized || normalized.length > max) fail("GOAL_GIT_CUSTODY_REQUEST_INVALID", `${field} must be bounded and non-empty`, 400);
  return normalized;
}

function uuid(value: unknown, field: string): string {
  const normalized = bounded(value, field, 64);
  if (!UUID.test(normalized)) fail("GOAL_GIT_CUSTODY_REQUEST_INVALID", `${field} must be a UUID`, 400);
  return normalized;
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function digest(value: unknown): string {
  return createHash("sha256").update(stableSerialize(value)).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function iso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", `${field} is invalid`, 500);
  return date.toISOString();
}

function hasModel(tx: Tx): boolean {
  return Boolean(tx.goalGitCustody && tx.goalGitCustodyRevision);
}

function scopeOf(evaluation: GoalGitCustodyEvaluationInput): {
  mode: "SOURCE_CHANGE" | "NO_SOURCE_CHANGE";
  goalId: string;
  repositoryBindingId: string;
  goalVersionId: string;
} {
  if (evaluation.mode === "NO_SOURCE_CHANGE") {
    return {
      mode: evaluation.mode,
      goalId: uuid(evaluation.goalId, "goalId"),
      repositoryBindingId: uuid(evaluation.repositoryBindingId, "repositoryBindingId"),
      goalVersionId: uuid(evaluation.goalVersionId, "goalVersionId"),
    };
  }
  return {
    mode: evaluation.mode,
    goalId: uuid(evaluation.acceptedIdentity.goalId, "acceptedIdentity.goalId"),
    repositoryBindingId: uuid(evaluation.acceptedIdentity.repositoryBindingId, "acceptedIdentity.repositoryBindingId"),
    goalVersionId: uuid(evaluation.acceptedIdentity.goalVersionId, "acceptedIdentity.goalVersionId"),
  };
}

function evaluationIdentityDigest(evaluation: GoalGitCustodyEvaluationInput): string {
  if (evaluation.mode === "SOURCE_CHANGE") return goalGitCustodyIdentityDigest(evaluation.acceptedIdentity);
  if (evaluation.mode === "NO_SOURCE_CHANGE" && "schemaVersion" in evaluation && evaluation.schemaVersion === 2) return digest({
    domain: "GOAL_GIT_CUSTODY_NO_SOURCE_CHANGE_CLOSED_V2",
    ...evaluation,
  });
  return digest({
    domain: "GOAL_GIT_CUSTODY_NO_SOURCE_CHANGE",
    mode: evaluation.mode,
    repositoryBindingId: evaluation.repositoryBindingId,
    goalId: evaluation.goalId,
    goalVersionId: evaluation.goalVersionId,
    explicitTerminalProof: evaluation.explicitTerminalProof,
  });
}

async function lockGoal(tx: Tx, goalId: string): Promise<any | null> {
  if (typeof tx.$queryRaw === "function") {
    await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${goalId}::uuid FOR UPDATE`;
  }
  return tx.goal?.findUnique ? tx.goal.findUnique({ where: { id: goalId } }) : null;
}

async function findCustody(tx: Tx, where: Record<string, unknown>): Promise<any | null> {
  if (!tx.goalGitCustody || typeof tx.goalGitCustody.findFirst !== "function") return null;
  return tx.goalGitCustody.findFirst({ where });
}

async function findRevision(tx: Tx, custodyId: string, where: Record<string, unknown>): Promise<any | null> {
  if (!tx.goalGitCustodyRevision || typeof tx.goalGitCustodyRevision.findFirst !== "function") return null;
  return tx.goalGitCustodyRevision.findFirst({ where: { ...where, custodyId }, orderBy: { revision: "desc" } });
}

async function lockCustody(tx: Tx, custodyId: string): Promise<any | null> {
  if (typeof tx.$queryRaw === "function") {
    await tx.$queryRaw`SELECT "id" FROM "GoalGitCustody" WHERE "id" = ${custodyId}::uuid FOR UPDATE`;
  }
  return tx.goalGitCustody.findUnique ? tx.goalGitCustody.findUnique({ where: { id: custodyId } }) : null;
}

function assertIdentityMatchesAggregate(aggregate: any, evaluation: GoalGitCustodyEvaluationInput, identityDigest: string, scope: ReturnType<typeof scopeOf>): void {
  const expectedAcceptedIdentity = evaluation.mode === "SOURCE_CHANGE" ? evaluation.acceptedIdentity : null;
  const pairs: Array<[string, unknown, unknown]> = [
    ["organizationId", aggregate.organizationId, undefined],
    ["workspaceId", aggregate.workspaceId, undefined],
    ["goalId", aggregate.goalId, scope.goalId],
    ["repositoryId", aggregate.repositoryId, undefined],
    ["repositoryBindingId", aggregate.repositoryBindingId, scope.repositoryBindingId],
    ["goalVersionId", aggregate.goalVersionId, scope.goalVersionId],
    ["mode", aggregate.mode, scope.mode],
    ["custodyRevision", aggregate.custodyRevision, evaluation.mode === "SOURCE_CHANGE" ? evaluation.acceptedIdentity.custodyRevision : null],
    ["identityDigest", aggregate.identityDigest, identityDigest],
  ];
  for (const [field, actual, expected] of pairs) {
    if (expected !== undefined && actual !== expected) fail("GOAL_GIT_CUSTODY_IDENTITY_CONFLICT", `${field} does not match the durable custody identity`);
  }
  const storedAcceptedIdentity = aggregate.acceptedIdentity === Prisma.DbNull ? null : aggregate.acceptedIdentity ?? null;
  if (stableSerialize(storedAcceptedIdentity) !== stableSerialize(expectedAcceptedIdentity)) {
    fail("GOAL_GIT_CUSTODY_IDENTITY_CONFLICT", "acceptedIdentity does not match the durable custody identity");
  }
}

async function assertWriterLeaseAuditEvent(tx: Tx, input: RecordGoalGitCustodyRevisionInput, evaluation: GoalGitCustodyEvaluationInput): Promise<void> {
  const eventId = input.writerLeaseAuditEventId ?? null;
  if (evaluation.mode === "NO_SOURCE_CHANGE") {
    if (!("schemaVersion" in evaluation) || evaluation.schemaVersion !== 2) {
      if (eventId !== null) fail("WRITER_LEASE_AUDIT_SCOPE_INVALID", "legacy NO_SOURCE_CHANGE cannot reference a writer lease audit event");
      return;
    }
    if (eventId === null || eventId !== evaluation.closureEventId) {
      fail("WRITER_LEASE_AUDIT_REQUIRED", "closed NO_SOURCE_CHANGE custody must reference its exact closure AuditEvent");
    }
    if (!tx.auditEvent?.findUnique) fail("WRITER_LEASE_AUDIT_UNAVAILABLE", "writer lease audit authority is unavailable", 503);
    const row = await tx.auditEvent.findUnique({ where: { id: eventId } });
    if (!row || row.id !== evaluation.closureEventId || row.organizationId !== input.organizationId
      || row.resourceType !== "WRITER_LEASE" || row.resourceId !== evaluation.repositoryBindingId
      || row.action !== "WRITER_LEASE_NO_CHANGE_CLOSED") {
      fail("WRITER_LEASE_AUDIT_INVALID", "the exact no-change closure AuditEvent is missing or outside the custody scope");
    }
    const scope: WriterLeaseCustodyScope = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      repositoryBindingId: evaluation.repositoryBindingId,
    };
    const store = new PrismaWriterLeaseCustodyStore(tx as PrismaClient);
    const events = await store.listEvents(scope);
    const closureEvents = events.filter(event => event.action === "WRITER_LEASE_NO_CHANGE_CLOSED"
      && event.auditEventId === evaluation.closureEventId);
    if (closureEvents.length !== 1) fail("WRITER_LEASE_AUDIT_INVALID", "the closure event is not uniquely present in the append-only ledger");
    const closureEvent = closureEvents[0]!;
    const closure = closureEvent.noChangeClosure;
    const facts = closure?.observation.facts;
    const terminalEvents = events.filter(event => event.auditEventId === evaluation.terminalAuditEventId);
    const terminalEvent = terminalEvents.length === 1 ? terminalEvents[0] : null;
    if (!closure || !facts || !terminalEvent || terminalEvent.action !== "WRITER_LEASE_TERMINAL_RECORDED"
      || computeWriterLeaseTerminalEventDigest(terminalEvent) !== evaluation.terminalEventDigest
      || terminalEvent.terminal?.terminalProofDigest !== evaluation.terminalProofDigest
      || terminalEvent.terminal?.candidateContentDigest !== undefined
      || terminalEvent.terminal?.executionStatus !== "completed"
      || closureEvent.action !== "WRITER_LEASE_NO_CHANGE_CLOSED"
      || closure.closureEventId !== evaluation.closureEventId || closure.closureDigest !== evaluation.closureDigest
      || closure.terminalAuditEventId !== evaluation.terminalAuditEventId || closure.terminalEventDigest !== evaluation.terminalEventDigest
      || closure.terminalProofDigest !== evaluation.terminalProofDigest || closure.observationDigest !== evaluation.observationDigest
      || closure.requestId !== evaluation.requestId || closure.requestDigest !== evaluation.requestDigest
      || facts.organizationId !== input.organizationId || facts.workspaceId !== input.workspaceId
      || facts.goalId !== evaluation.goalId || facts.goalVersionId !== evaluation.goalVersionId
      || facts.repositoryBindingId !== evaluation.repositoryBindingId || facts.repositoryId !== evaluation.repositoryId
      || facts.engineeringExecutionJobId !== evaluation.jobId || facts.executionRunId !== evaluation.executionRunId
      || facts.writerLeaseId !== evaluation.writerLeaseId || facts.writerEpoch !== evaluation.writerEpoch
      || facts.writerFencingToken !== evaluation.writerFencingToken || facts.writerLeaseDigest !== evaluation.writerLeaseDigest
      || facts.terminalProofDigest !== evaluation.terminalProofDigest || facts.expectedHead !== evaluation.baselineHead
      || facts.head !== evaluation.baselineHead) {
      fail("WRITER_LEASE_AUDIT_INVALID", "the closure event does not match the exact no-change custody identity");
    }
    const readOnlyStore = {
      listEvents: (requestedScope: WriterLeaseCustodyScope) => store.listEvents(requestedScope),
      appendEvent: async () => { fail("WRITER_LEASE_AUDIT_INVALID", "custody verification cannot append WriterLease events"); },
    };
    try {
      await readWriterLeaseCustody(readOnlyStore, scope);
    } catch {
      fail("WRITER_LEASE_AUDIT_INVALID", "the WriterLease AuditEvent ledger is stale, ambiguous, or malformed");
    }
    return;
  }
  const authorityStatus = evaluation.currentWriterAuthority.status;
  if (authorityStatus === "UNPROVEN") {
    if (eventId !== null) fail("WRITER_LEASE_AUDIT_SCOPE_INVALID", "UNPROVEN writer authority cannot reference a writer lease audit event");
    return;
  }
  if (eventId === null) fail("WRITER_LEASE_AUDIT_REQUIRED", "writer authority observations require an existing WriterLease AuditEvent identity");
  if (!tx.auditEvent?.findUnique) fail("WRITER_LEASE_AUDIT_UNAVAILABLE", "writer lease audit authority is unavailable", 503);
  const event = await tx.auditEvent.findUnique({ where: { id: eventId } });
  const acceptedLease = evaluation.acceptedIdentity.writerLease;
  const bindingId = evaluation.acceptedIdentity.repositoryBindingId;
  if (!event || event.organizationId !== input.organizationId || event.resourceType !== "WRITER_LEASE" || event.resourceId !== bindingId || !(WRITER_LEASE_LEDGER_ACTIONS as readonly string[]).includes(event.action)) {
    fail("WRITER_LEASE_AUDIT_INVALID", "the referenced WriterLease AuditEvent is missing or outside the custody scope");
  }
  if (!event.metadata || typeof event.metadata !== "object" || Array.isArray(event.metadata)) {
    fail("WRITER_LEASE_AUDIT_INVALID", "the WriterLease AuditEvent metadata is missing");
  }
  const metadata = event.metadata as Record<string, unknown>;
  if (metadata.organizationId !== input.organizationId || metadata.workspaceId !== input.workspaceId || metadata.repositoryBindingId !== bindingId || metadata.action !== event.action) {
    fail("WRITER_LEASE_AUDIT_INVALID", "the WriterLease AuditEvent scope metadata is invalid");
  }
  let lease: ReturnType<typeof parseWriterLease>;
  try {
    lease = parseWriterLease(metadata.lease);
  } catch {
    fail("WRITER_LEASE_AUDIT_INVALID", "the WriterLease AuditEvent lease payload is invalid");
  }
  if (lease.repositoryBindingId !== bindingId || lease.leaseId !== acceptedLease.leaseId || lease.epoch !== acceptedLease.epoch || lease.fencingToken !== acceptedLease.fencingToken || computeWriterLeaseDigest(lease) !== acceptedLease.leaseDigest) {
    fail("WRITER_LEASE_AUDIT_INVALID", "the WriterLease AuditEvent lease identity or fence is invalid");
  }
  const scope: WriterLeaseCustodyScope = {
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: bindingId,
  };
  const store = new PrismaWriterLeaseCustodyStore(tx as PrismaClient);
  const readOnlyStore = {
    listEvents: (requestedScope: WriterLeaseCustodyScope) => store.listEvents(requestedScope),
    appendEvent: async () => { fail("WRITER_LEASE_AUDIT_INVALID", "custody verification cannot append WriterLease events"); },
  };
  let custody;
  try {
    custody = await readWriterLeaseCustody(readOnlyStore, scope);
  } catch {
    fail("WRITER_LEASE_AUDIT_INVALID", "the WriterLease AuditEvent ledger is stale, ambiguous, or malformed");
  }
  if (!custody.lease || custody.lease.leaseId !== acceptedLease.leaseId || computeWriterLeaseDigest(custody.lease) !== acceptedLease.leaseDigest) {
    fail("WRITER_LEASE_AUDIT_INVALID", "the WriterLease custody readback does not match the accepted lease");
  }
  const authority = evaluation.currentWriterAuthority;
  if (authority.status === "ACTIVE") {
    if (custody.resolutionStatus !== "ACTIVE" || custody.writerAuthority !== "ACTIVE" || custody.currentEpoch !== acceptedLease.epoch || custody.currentFencingToken !== acceptedLease.fencingToken) {
      fail("WRITER_LEASE_AUDIT_INVALID", "the active WriterLease custody readback is stale or fenced");
    }
  } else if (authority.status === "RELEASED" || authority.status === "FENCED" || authority.status === "SUPERSEDED") {
    if (custody.resolutionStatus !== "FENCED" || custody.writerAuthority !== "RELEASED" || (custody.currentEpoch ?? 0) <= acceptedLease.epoch || (custody.currentFencingToken ?? 0) <= acceptedLease.fencingToken) {
      fail("WRITER_LEASE_AUDIT_INVALID", "the terminal WriterLease custody readback is stale or unproven");
    }
  }
}

function sameValue(left: unknown, right: unknown): boolean {
  return stableSerialize(left) === stableSerialize(right);
}

function assertV1CannotAuthorizeLifecycleCloseout(
  evaluation: GoalGitCustodyEvaluationInput,
  record?: Record<string, unknown>,
): void {
  if (evaluation.mode !== "SOURCE_CHANGE" || evaluation.deviceAttestation?.requestVersion !== 1) return;
  const decision = isRecord(record?.decision) ? record.decision : record;
  const closed = record?.sourceCustodyClosed === true
    || record?.retirementEligible === true
    || decision?.sourceCustodyClosed === true
    || decision?.retirementEligible === true
    || ["SOURCE_CUSTODY_CLOSED", "RETIREMENT_ELIGIBLE", "RETIRED"].includes(String(record?.state ?? decision?.state));
  if (evaluation.lifecycleReconciliation?.status === "PASS" || closed) {
    fail("GOAL_GIT_CUSTODY_V1_CANNOT_AUTHORIZE_LIFECYCLE_CLOSEOUT", "V1 custody observations remain readable but cannot authorize lifecycle closeout");
  }
}

async function readback(tx: Tx, aggregate: any, revision: any, allowHistoricalRevision = false): Promise<GoalGitCustodyReadback> {
  if (!aggregate || !revision) fail("GOAL_GIT_CUSTODY_NOT_PROVEN", "the Goal has no authoritative durable custody revision");
  const historical = allowHistoricalRevision && Number.isSafeInteger(revision.revision)
    && revision.revision > 0 && revision.revision < aggregate.currentRevision;
  if (aggregate.identityDigest !== revision.identityDigest
    || (!historical && (aggregate.currentRevision !== revision.revision || aggregate.currentDecisionDigest !== revision.decisionDigest || aggregate.currentState !== revision.state))
    || (allowHistoricalRevision && (revision.custodyId !== aggregate.id
      || revision.organizationId !== aggregate.organizationId || revision.workspaceId !== aggregate.workspaceId
      || revision.goalId !== aggregate.goalId))) {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the durable custody aggregate and revision ledger disagree", 500);
  }
  if (digest(revision.evaluation) !== revision.evaluationDigest || digest(revision.decision) !== revision.decisionDigest) {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the durable custody payload digest is invalid", 500);
  }
  let evaluation: GoalGitCustodyEvaluationInput;
  try {
    evaluation = parseGoalGitCustodyEvaluationInput(revision.evaluation);
  } catch {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the durable custody evaluation payload is invalid", 500);
  }
  if (allowHistoricalRevision) {
    try {
      assertIdentityMatchesAggregate(aggregate, evaluation, evaluationIdentityDigest(evaluation), scopeOf(evaluation));
    } catch {
      fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the durable custody identity does not match its revision", 500);
    }
  }
  assertV1CannotAuthorizeLifecycleCloseout(evaluation, revision);
  if (evaluation.mode === "SOURCE_CHANGE" && evaluation.deviceAttestation?.requestVersion === 2
    && (!evaluation.lifecycleReconciliation
      || evaluation.lifecycleReconciliation.contractVersion !== "GOAL_GIT_LIFECYCLE_V2"
      || !isRecord(revision.decision)
      || (revision.decision.lifecycleReconciliation !== undefined
        && !sameValue(revision.decision.lifecycleReconciliation, evaluation.lifecycleReconciliation))
      || (revision.decision.sourceCustodyClosed === true && evaluation.lifecycleReconciliation.status !== "PASS"))) {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the V2 lifecycle result is missing or does not match its signed-attestation evaluation", 500);
  }
  if (evaluation.mode !== revision.mode) fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the durable custody mode is invalid", 500);
  const expectedRequestDigest = digest({ evaluation: revision.evaluation, writerLeaseAuditEventId: revision.writerLeaseAuditEventId ?? null });
  if (typeof revision.requestDigest !== "string" || revision.requestDigest !== expectedRequestDigest) {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the durable custody request digest is invalid", 500);
  }
  const auditEvent = typeof tx.auditEvent?.findUnique === "function"
    ? await tx.auditEvent.findUnique({ where: { id: revision.auditEventId } })
    : null;
  const auditMetadata = auditEvent?.metadata;
  const expectedAuditMetadata = {
    custodyId: aggregate.id,
    goalId: aggregate.goalId,
    mode: revision.mode,
    revision: revision.revision,
    identityDigest: revision.identityDigest,
    state: revision.state,
    decisionDigest: revision.decisionDigest,
    evaluationDigest: revision.evaluationDigest,
    requestDigest: revision.requestDigest,
    writerLeaseAuditEventId: revision.writerLeaseAuditEventId ?? null,
  };
  if (!auditEvent || auditEvent.id !== revision.auditEventId || auditEvent.organizationId !== revision.organizationId
    || auditEvent.resourceType !== "GOAL_GIT_CUSTODY" || auditEvent.resourceId !== aggregate.id
    || auditEvent.action !== "GOAL_GIT_CUSTODY_REVISION_RECORDED" || auditEvent.actorUserId !== (revision.recordedByUserId ?? null)
    || !isRecord(auditMetadata) || !sameValue(auditMetadata, expectedAuditMetadata)) {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the durable custody audit metadata does not match its revision", 500);
  }
  const releaseTransition = typeof revision.idempotencyKey === "string" && revision.idempotencyKey.startsWith("writer-release:");
  if (releaseTransition) await verifyGoalGitCustodyReleaseTransition(tx, aggregate, revision, evaluation);
  const decision = revision.decision as GoalGitCustodyDecision;
  const signedObservationBinding = makeSignedObservationBinding(aggregate, revision, evaluation, releaseTransition);
  return {
    custodyId: aggregate.id,
    organizationId: aggregate.organizationId,
    workspaceId: aggregate.workspaceId,
    goalId: aggregate.goalId,
    repositoryId: aggregate.repositoryId,
    repositoryBindingId: aggregate.repositoryBindingId,
    goalVersionId: aggregate.goalVersionId,
    mode: aggregate.mode,
    custodyRevision: aggregate.custodyRevision ?? null,
    identityDigest: aggregate.identityDigest,
    currentRevision: aggregate.currentRevision,
    currentState: aggregate.currentState,
    currentDecisionDigest: aggregate.currentDecisionDigest,
    revisionId: revision.id,
    revision: revision.revision,
    evaluation,
    signedObservationBinding,
    decision,
    auditEventId: revision.auditEventId,
    writerLeaseAuditEventId: revision.writerLeaseAuditEventId ?? null,
    recordedByUserId: revision.recordedByUserId ?? null,
    observedAt: iso(revision.observedAt, "observedAt"),
    createdAt: iso(revision.createdAt, "createdAt"),
  };
}

/** Verify an immutable historical receipt using the same audit and digest checks as current readback. */
export async function verifyGoalGitCustodyRevisionReceipt(prisma: PrismaClient, aggregate: unknown, revision: unknown): Promise<void> {
  await readback(prisma as Tx, aggregate, revision, true);
}

/** Read and validate an immutable revision while retaining its aggregate scope. */
export async function readGoalGitCustodyHistoricalRevision(tx: Tx, aggregate: unknown, revision: unknown): Promise<GoalGitCustodyReadback> {
  return readback(tx, aggregate, revision, true);
}

/** Resolve the actual release audit and its original signed integration.
 * The original request, signature and observation timestamps are unchanged. */
async function loadGoalGitCustodyReleaseSource(tx: Tx, aggregate: any, releaseAuditId: string): Promise<{
  source: GoalGitCustodyReadback;
  authority: GoalGitCustodyWriterAuthority;
}> {
  const invalid = (): never => fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the custody release transition is not bound to its immutable integration and WriterLease release", 500);
  const audit = await tx.auditEvent?.findUnique({ where: { id: releaseAuditId } });
  const meta = audit?.metadata;
  const proof = meta?.integrationProof;
  if (!audit || audit.id !== releaseAuditId || audit.organizationId !== aggregate.organizationId
    || audit.resourceType !== "WRITER_LEASE" || audit.resourceId !== aggregate.repositoryBindingId
    || audit.action !== "WRITER_LEASE_RELEASED" || !isRecord(meta) || meta.schemaVersion !== 7
    || meta.action !== audit.action || meta.organizationId !== aggregate.organizationId
    || meta.workspaceId !== aggregate.workspaceId || meta.repositoryBindingId !== aggregate.repositoryBindingId
    || !isRecord(proof) || proof.custodyId !== aggregate.id || proof.goalId !== aggregate.goalId
    || proof.organizationId !== aggregate.organizationId || proof.workspaceId !== aggregate.workspaceId
    || proof.repositoryBindingId !== aggregate.repositoryBindingId || !Number.isSafeInteger(proof.revision)) return invalid();
  const sourceRow = await tx.goalGitCustodyRevision.findUnique({
    where: { custodyId_revision: { custodyId: aggregate.id, revision: proof.revision } },
  });
  if (!sourceRow || sourceRow.state !== "INTEGRATION_PROVEN" || sourceRow.decisionDigest !== proof.decisionDigest
    || String(sourceRow.idempotencyKey).startsWith("writer-release:")) return invalid();
  const source = await readback(tx, aggregate, sourceRow, true);
  const evaluation = source.evaluation;
  if (evaluation.mode !== "SOURCE_CHANGE" || evaluation.deviceAttestation?.requestVersion !== 2
    || evaluation.currentWriterAuthority.status !== "ACTIVE"
    || !evaluation.lifecycleReconciliation || evaluation.lifecycleReconciliation.contractVersion !== "GOAL_GIT_LIFECYCLE_V2"
    || evaluation.lifecycleReconciliation.status !== "PASS" || !evaluation.proofs.explicitPushAuthority
    || !evaluation.proofs.integrationContainmentProven || !evaluation.proofs.remoteContainmentProven
    || !evaluation.proofs.freshRemoteReadback || !evaluation.proofs.commitTreeMatchesAcceptedRevision
    || !evaluation.proofs.expectedParentMatches || evaluation.proofs.overlappingWriter || evaluation.proofs.outOfScopeBytes) return invalid();
  const facts = evaluation.deviceAttestation.facts;
  const lease = evaluation.acceptedIdentity.writerLease;
  let releasedLease: ReturnType<typeof parseWriterLease>;
  try { releasedLease = parseWriterLease(meta.lease); } catch { return invalid(); }
  const remoteAt = Date.parse(facts.observation.remoteObservedAt ?? "");
  const sourceAt = Date.parse(source.observedAt);
  const releasedAt = Date.parse(String(meta.occurredAt));
  if (proof.goalId !== facts.goalId || proof.jobId !== facts.engineeringExecutionJobId
    || proof.executionRunId !== facts.executionRunId || proof.writerLeaseId !== lease.leaseId
    || proof.writerEpoch !== lease.epoch || proof.writerFencingToken !== lease.fencingToken
    || proof.terminalProofDigest !== facts.terminalProofDigest
    || proof.candidateContentDigest !== facts.observation.currentCandidateBytesDigest
    || proof.observedAt !== source.observedAt || releasedLease.leaseId !== lease.leaseId
    || releasedLease.executionRunId !== facts.executionRunId || releasedLease.repositoryBindingId !== facts.repositoryBindingId
    || computeWriterLeaseDigest(releasedLease) !== lease.leaseDigest
    || !isRecord(meta.terminal) || meta.terminal.terminalProofDigest !== facts.terminalProofDigest
    || meta.terminal.candidateContentDigest !== facts.observation.currentCandidateBytesDigest
    || typeof meta.currentEpoch !== "number" || !Number.isSafeInteger(meta.currentEpoch) || meta.currentEpoch <= lease.epoch
    || typeof meta.currentFencingToken !== "number" || !Number.isSafeInteger(meta.currentFencingToken) || meta.currentFencingToken <= lease.fencingToken
    || !Number.isFinite(remoteAt) || !Number.isFinite(sourceAt) || !Number.isFinite(releasedAt)
    || remoteAt > sourceAt || releasedAt < sourceAt || releasedAt <= remoteAt) return invalid();
  return {
    source,
    authority: {
      status: "RELEASED", referencedLeaseId: lease.leaseId, referencedLeaseDigest: lease.leaseDigest,
      currentEpoch: meta.currentEpoch as number, currentFencingToken: meta.currentFencingToken as number,
      transitionProof: { valid: true, transition: "RELEASE", referencesAcceptedLease: true, occurredAfterIntegration: true },
      supersedingWriterActive: false,
    },
  };
}

async function verifyGoalGitCustodyReleaseTransition(tx: Tx, aggregate: any, revision: any, evaluation: GoalGitCustodyEvaluationInput): Promise<void> {
  const auditId = revision.writerLeaseAuditEventId;
  if (typeof auditId !== "string" || revision.idempotencyKey !== `writer-release:${auditId}`) {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the internal release transition key is invalid", 500);
  }
  const { source, authority } = await loadGoalGitCustodyReleaseSource(tx, aggregate, auditId);
  if (source.revision + 1 !== revision.revision || source.evaluation.mode !== "SOURCE_CHANGE"
    || evaluation.mode !== "SOURCE_CHANGE"
    || !sameValue({ ...source.evaluation, currentWriterAuthority: authority }, evaluation)
    || revision.state !== "SOURCE_CUSTODY_CLOSED" || revision.sourceCustodyClosed !== true) {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the release revision differs from its signed integration evidence", 500);
  }
}

/** Called only inside the WriterLease release transaction after its audit append. */
export async function finalizeGoalGitCustodyAfterWriterRelease(tx: Tx, releaseAuditId: string, custodyId: string, integrationRevision: number): Promise<void> {
  const aggregate = await tx.goalGitCustody.findUnique({ where: { id: custodyId } });
  if (!aggregate) fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the released custody aggregate is missing", 500);
  const { source, authority } = await loadGoalGitCustodyReleaseSource(tx, aggregate, releaseAuditId);
  if (source.revision !== integrationRevision || source.evaluation.mode !== "SOURCE_CHANGE"
    || source.evaluation.deviceAttestation?.requestVersion !== 2 || !source.evaluation.lifecycleReconciliation
    || source.evaluation.lifecycleReconciliation.contractVersion !== "GOAL_GIT_LIFECYCLE_V2"
    || !goalGitLifecycleReconciliationV2MatchesObservation(source.evaluation.lifecycleReconciliation, source.evaluation.deviceAttestation)) {
    fail("SOURCE_CUSTODY_NOT_CLOSED", "the signed V2 integration evidence is incomplete or expired");
  }
  const key = `writer-release:${releaseAuditId}`;
  if (aggregate.currentRevision === integrationRevision + 1) {
    const existing = await findRevision(tx, custodyId, { revision: aggregate.currentRevision });
    if (!existing || existing.idempotencyKey !== key) fail("GOAL_GIT_CUSTODY_REVISION_STALE", "the custody advanced after integration");
    await readback(tx, aggregate, existing);
    return;
  }
  if (aggregate.currentRevision !== integrationRevision || aggregate.currentState !== "INTEGRATION_PROVEN") {
    fail("GOAL_GIT_CUSTODY_REVISION_STALE", "the exact integration revision is no longer current");
  }
  const result = await recordWithinTransaction(tx, {
    organizationId: aggregate.organizationId, workspaceId: aggregate.workspaceId,
    idempotencyKey: key, expectedCurrentRevision: integrationRevision,
    writerLeaseAuditEventId: releaseAuditId,
    evaluation: { ...source.evaluation, currentWriterAuthority: authority },
  });
  if (!result.decision.sourceCustodyClosed || result.decision.state !== "SOURCE_CUSTODY_CLOSED") {
    fail("SOURCE_CUSTODY_NOT_CLOSED", "the verified release did not close source custody");
  }
}

function makeSignedObservationBinding(
  aggregate: any,
  revision: any,
  evaluation: GoalGitCustodyEvaluationInput,
  verifiedReleaseTransition = false,
): GoalGitCustodyObservationBindingV1 | GoalGitCustodyObservationBindingV2 | null {
  if (evaluation.mode !== "SOURCE_CHANGE" || !evaluation.deviceAttestation) return null;
  const rawAttestation: unknown = evaluation.deviceAttestation;
  if (isRecord(rawAttestation) && rawAttestation.requestVersion === 2) {
    let signedObservation: GoalGitCustodyObservationV2Envelope;
    try {
      signedObservation = parseGoalGitCustodyObservationV2(rawAttestation);
    } catch {
      fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the persisted signed V2 custody observation is invalid", 500);
    }
    const facts = signedObservation.facts;
    const acceptedIdentity = evaluation.acceptedIdentity;
    if (facts.organizationId !== aggregate.organizationId || facts.workspaceId !== aggregate.workspaceId
      || facts.goalId !== aggregate.goalId || facts.repositoryId !== aggregate.repositoryId
      || facts.repositoryBindingId !== aggregate.repositoryBindingId || facts.goalVersionId !== aggregate.goalVersionId
      || facts.custodyRevision !== aggregate.custodyRevision || (facts.requestId !== revision.idempotencyKey && !verifiedReleaseTransition)
      || facts.goalId !== acceptedIdentity.goalId || facts.repositoryBindingId !== acceptedIdentity.repositoryBindingId
      || facts.goalVersionId !== acceptedIdentity.goalVersionId || facts.custodyRevision !== acceptedIdentity.custodyRevision
      || facts.writerLeaseId !== acceptedIdentity.writerLease.leaseId
      || facts.baselineCommit !== acceptedIdentity.acceptedCandidate.baselineCommit.toLowerCase()
      || facts.escrowDigest !== acceptedIdentity.acceptedCandidate.escrowDigest.toLowerCase()
      || facts.diffSha256 !== acceptedIdentity.acceptedCandidate.diffSha256.toLowerCase()
      || facts.changedPathsDigest !== acceptedIdentity.acceptedCandidate.changedPathsDigest.toLowerCase()
      || !Number.isSafeInteger(acceptedIdentity.writerLease.epoch) || acceptedIdentity.writerLease.epoch < 0
      || !Number.isSafeInteger(acceptedIdentity.writerLease.fencingToken) || acceptedIdentity.writerLease.fencingToken < 0) {
      fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the persisted signed V2 observation does not match its accepted custody identity", 500);
    }
    const writerLease = {
      leaseId: acceptedIdentity.writerLease.leaseId,
      epoch: acceptedIdentity.writerLease.epoch,
      fencingToken: acceptedIdentity.writerLease.fencingToken,
    };
    const custody = { custodyId: aggregate.id, revisionId: revision.id, revision: revision.revision };
    const integrity = {
      requestDigest: revision.requestDigest,
      evaluationDigest: revision.evaluationDigest,
      decisionDigest: revision.decisionDigest,
      auditEventId: revision.auditEventId,
      writerLeaseAuditEventId: revision.writerLeaseAuditEventId ?? null,
    };
    const digestInput = {
      domain: "PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_BINDING_V2",
      schemaVersion: 2 as const,
      purpose: "GOAL_GIT_CUSTODY_OBSERVATION_BINDING_V2" as const,
      signedObservation,
      writerLease,
      custody,
      integrity,
    };
    return {
      schemaVersion: digestInput.schemaVersion,
      purpose: digestInput.purpose,
      signedObservation: digestInput.signedObservation,
      writerLease: digestInput.writerLease,
      custody: digestInput.custody,
      integrity: digestInput.integrity,
      bindingDigest: digest(digestInput),
    };
  }
  let signedObservation: NonNullable<Extract<GoalGitCustodyEvaluationInput, { mode: "SOURCE_CHANGE" }>["deviceAttestation"]>;
  try {
    signedObservation = parseGoalGitCustodyObservationV1(evaluation.deviceAttestation);
  } catch {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the persisted signed custody observation is invalid", 500);
  }
  const facts = signedObservation.facts;
  const acceptedIdentity = evaluation.acceptedIdentity;
  if (facts.organizationId !== aggregate.organizationId || facts.workspaceId !== aggregate.workspaceId
    || facts.goalId !== aggregate.goalId || facts.repositoryId !== aggregate.repositoryId
    || facts.repositoryBindingId !== aggregate.repositoryBindingId || facts.goalVersionId !== aggregate.goalVersionId
    || facts.custodyRevision !== aggregate.custodyRevision || facts.requestId !== revision.idempotencyKey
    || facts.goalId !== acceptedIdentity.goalId || facts.repositoryBindingId !== acceptedIdentity.repositoryBindingId
    || facts.goalVersionId !== acceptedIdentity.goalVersionId || facts.custodyRevision !== acceptedIdentity.custodyRevision
    || facts.writerLeaseId !== acceptedIdentity.writerLease.leaseId
    || facts.baselineCommit !== acceptedIdentity.acceptedCandidate.baselineCommit.toLowerCase()
    || facts.escrowDigest !== acceptedIdentity.acceptedCandidate.escrowDigest.toLowerCase()
    || facts.diffSha256 !== acceptedIdentity.acceptedCandidate.diffSha256.toLowerCase()
    || facts.changedPathsDigest !== acceptedIdentity.acceptedCandidate.changedPathsDigest.toLowerCase()
    || !Number.isSafeInteger(acceptedIdentity.writerLease.epoch) || acceptedIdentity.writerLease.epoch < 0
    || !Number.isSafeInteger(acceptedIdentity.writerLease.fencingToken) || acceptedIdentity.writerLease.fencingToken < 0) {
    fail("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the persisted signed observation does not match its accepted custody identity", 500);
  }
  const writerLease = {
    leaseId: acceptedIdentity.writerLease.leaseId,
    epoch: acceptedIdentity.writerLease.epoch,
    fencingToken: acceptedIdentity.writerLease.fencingToken,
  };
  const custody = { custodyId: aggregate.id, revisionId: revision.id, revision: revision.revision };
  const integrity = {
    requestDigest: revision.requestDigest,
    evaluationDigest: revision.evaluationDigest,
    decisionDigest: revision.decisionDigest,
    auditEventId: revision.auditEventId,
    writerLeaseAuditEventId: revision.writerLeaseAuditEventId ?? null,
  };
  const digestInput = {
    domain: "PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_BINDING_V1",
    schemaVersion: 1 as const,
    purpose: "GOAL_GIT_CUSTODY_OBSERVATION_BINDING" as const,
    signedObservation,
    writerLease,
    custody,
    integrity,
  };
  return {
    schemaVersion: digestInput.schemaVersion,
    purpose: digestInput.purpose,
    signedObservation: digestInput.signedObservation,
    writerLease: digestInput.writerLease,
    custody: digestInput.custody,
    integrity: digestInput.integrity,
    bindingDigest: digest(digestInput),
  };
}

async function readbackForCustody(tx: Tx, aggregate: any): Promise<GoalGitCustodyReadback> {
  const revision = await findRevision(tx, aggregate.id, { revision: aggregate.currentRevision });
  return readback(tx, aggregate, revision);
}

async function recordWithinTransaction(tx: Tx, input: RecordGoalGitCustodyRevisionInput): Promise<GoalGitCustodyReadback> {
  if (!hasModel(tx)) fail("RUNTIME_NOT_READY", "Goal Git custody persistence is not configured", 503);
  const evaluation = parseGoalGitCustodyEvaluationInput(input.evaluation);
  assertV1CannotAuthorizeLifecycleCloseout(evaluation);
  if (evaluation.mode === "SOURCE_CHANGE" && evaluation.deviceAttestation?.requestVersion === 2
    && (!evaluation.lifecycleReconciliation || evaluation.lifecycleReconciliation.contractVersion !== "GOAL_GIT_LIFECYCLE_V2")) {
    fail("GOAL_GIT_CUSTODY_V2_LIFECYCLE_REQUIRED", "V2 custody observations require a lifecycle reconciliation result");
  }
  const scope = scopeOf(evaluation);
  const identityDigest = evaluationIdentityDigest(evaluation);
  const requestDigest = digest({ evaluation, writerLeaseAuditEventId: input.writerLeaseAuditEventId ?? null });
  const goal = await lockGoal(tx, scope.goalId);
  if (!goal || goal.organizationId !== input.organizationId || goal.workspaceId !== input.workspaceId) fail("GOAL_NOT_FOUND", "the Goal was not found in the requested scope", 404);

  if (tx.organization?.findUnique && tx.workspace?.findUnique) {
    const [organization, workspace] = await Promise.all([
      tx.organization.findUnique({ where: { id: input.organizationId }, select: { id: true, active: true } }),
      tx.workspace.findUnique({ where: { id: input.workspaceId }, select: { id: true, organizationId: true, active: true } }),
    ]);
    if (!organization?.active || !workspace?.active || workspace.organizationId !== input.organizationId) fail("WORKSPACE_AUTHORITY_INVALID", "organization and workspace authority must be active", 403);
  }

  const binding = tx.goalRepoBinding?.findUnique
    ? await tx.goalRepoBinding.findUnique({ where: { id: scope.repositoryBindingId } })
    : null;
  if (tx.goalRepoBinding?.findUnique && (!binding || binding.organizationId !== input.organizationId || binding.workspaceId !== input.workspaceId || binding.goalId !== scope.goalId || binding.goalVersionId !== scope.goalVersionId)) {
    fail("GOAL_REPOSITORY_BINDING_NOT_FOUND", "the custody identity references no matching GoalRepoBinding", 404);
  }
  const version = tx.goalVersion?.findUnique
    ? await tx.goalVersion.findUnique({ where: { id: scope.goalVersionId } })
    : null;
  if (tx.goalVersion?.findUnique && (!version || version.organizationId !== input.organizationId || version.workspaceId !== input.workspaceId || version.goalId !== scope.goalId || version.id !== scope.goalVersionId)) {
    fail("GOAL_VERSION_NOT_FOUND", "the custody identity references no matching GoalVersion", 404);
  }
  const repositoryId = binding?.repositoryId ?? (tx.logicalRepository?.findUnique ? undefined : scope.repositoryBindingId);
  const repository = tx.logicalRepository?.findUnique && repositoryId
    ? await tx.logicalRepository.findUnique({ where: { id: repositoryId } })
    : null;
  if (tx.logicalRepository?.findUnique && (!repository || repository.organizationId !== input.organizationId || repository.workspaceId !== input.workspaceId)) {
    fail("REPOSITORY_NOT_FOUND", "the custody identity references no repository in the requested scope", 404);
  }

  let aggregate = await findCustody(tx, { goalId: scope.goalId, organizationId: input.organizationId, workspaceId: input.workspaceId, mode: scope.mode, identityDigest });
  if (!aggregate) {
    if (!tx.goalGitCustody?.create) fail("RUNTIME_NOT_READY", "Goal Git custody persistence is not configured", 503);
    aggregate = await tx.goalGitCustody.create({ data: {
      id: randomUUID(),
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      goalId: scope.goalId,
      repositoryId: repositoryId ?? scope.repositoryBindingId,
      repositoryBindingId: scope.repositoryBindingId,
      goalVersionId: scope.goalVersionId,
      contractVersion: GOAL_GIT_CUSTODY_CONTRACT_VERSION,
      mode: scope.mode,
      custodyRevision: evaluation.mode === "SOURCE_CHANGE" ? evaluation.acceptedIdentity.custodyRevision : null,
      // Prisma's DbNull is SQL NULL. Passing JS null would write JSON null and
      // violate the NO_SOURCE_CHANGE source-identity check.
      acceptedIdentity: evaluation.mode === "SOURCE_CHANGE" ? evaluation.acceptedIdentity : Prisma.DbNull,
      identityDigest,
      currentRevision: 0,
      currentState: null,
      currentDecisionDigest: null,
    } });
  }
  aggregate = await lockCustody(tx, aggregate.id) ?? aggregate;
  assertIdentityMatchesAggregate(aggregate, evaluation, identityDigest, scope);

  const existingRevision = await findRevision(tx, aggregate.id, { idempotencyKey: input.idempotencyKey });
  if (existingRevision) {
    if (existingRevision.requestDigest !== requestDigest) fail("GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT", "the custody idempotency key was reused with different evidence");
    return readback(tx, aggregate, existingRevision);
  }
  if (input.expectedCurrentRevision !== undefined && input.expectedCurrentRevision !== aggregate.currentRevision) fail("GOAL_GIT_CUSTODY_REVISION_STALE", "the custody aggregate revision is stale");

  const decision = evaluateGoalGitCustody(evaluation);
  await assertWriterLeaseAuditEvent(tx, input, evaluation);
  const revision = aggregate.currentRevision + 1;
  const evaluationDigest = digest(evaluation);
  const decisionDigest = digest(decision);
  const auditEventId = randomUUID();
  const revisionData = {
    id: randomUUID(),
    custodyId: aggregate.id,
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    goalId: scope.goalId,
    revision,
    contractVersion: GOAL_GIT_CUSTODY_CONTRACT_VERSION,
    mode: scope.mode,
    identityDigest,
    evaluation,
    evaluationDigest,
    state: decision.state,
    commitEligible: decision.commitEligible,
    pushEligible: decision.pushEligible,
    sourceCustodyClosed: decision.sourceCustodyClosed,
    retirementEligible: decision.retirementEligible,
    successorAdmission: decision.successorAdmission,
    decision,
    decisionDigest,
    idempotencyKey: bounded(input.idempotencyKey, "idempotencyKey"),
    requestDigest,
    observedAt: new Date(),
    auditEventId,
    writerLeaseAuditEventId: input.writerLeaseAuditEventId ?? null,
    recordedByUserId: input.recordedByUserId ?? null,
  };
  await tx.auditEvent.create({ data: {
    id: auditEventId,
    organizationId: input.organizationId,
    actorUserId: input.recordedByUserId ?? null,
    action: "GOAL_GIT_CUSTODY_REVISION_RECORDED",
    resourceType: "GOAL_GIT_CUSTODY",
    resourceId: aggregate.id,
    metadata: {
      custodyId: aggregate.id,
      goalId: scope.goalId,
      mode: scope.mode,
      revision,
      identityDigest,
      state: decision.state,
      decisionDigest,
      evaluationDigest,
      requestDigest,
      writerLeaseAuditEventId: input.writerLeaseAuditEventId ?? null,
    },
  } });
  const created = await tx.goalGitCustodyRevision.create({ data: revisionData });
  const updated = await tx.goalGitCustody.update({
    where: { id: aggregate.id },
    data: { currentRevision: revision, currentState: decision.state, currentDecisionDigest: decisionDigest },
  });
  return readback(tx, updated, created);
}

async function serializable<T>(prisma: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  let lastError: unknown;
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await prisma.$transaction(work, { isolationLevel: "Serializable" });
    } catch (error: any) {
      // Prisma surfaces a serialization failure raised by an explicit
      // SELECT ... FOR UPDATE as P2010 with PostgreSQL SQLSTATE 40001,
      // while transaction-level conflicts may be reported as P2034. Treat
      // both forms (plus the unique-race P2002) as safe, bounded retries so
      // concurrent custody writers converge on monotonic revisions.
      const sqlState = typeof error?.meta?.code === "string" ? error.meta.code : undefined;
      const retryable = error?.code === "P2002"
        || error?.code === "P2034"
        || (error?.code === "P2010" && (sqlState === "40001" || sqlState === "40P01"));
      if (!retryable) throw error;
      if (attempt === maxAttempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5 * (attempt + 1)));
    }
  }
  throw new Error("GOAL_GIT_CUSTODY_TRANSACTION_RETRY_EXHAUSTED");
}

export async function recordGoalGitCustodyRevision(prisma: PrismaClient, input: RecordGoalGitCustodyRevisionInput): Promise<GoalGitCustodyReadback> {
  return serializable(prisma as Db, (tx) => recordWithinTransaction(tx, input));
}

/**
 * Appends a custody revision inside a caller-owned serializable transaction.
 * Callers use this only when another authority transition must commit atomically
 * with the exact custody revision it references.
 */
export async function recordGoalGitCustodyRevisionInTransaction(
  tx: Prisma.TransactionClient,
  input: RecordGoalGitCustodyRevisionInput,
): Promise<GoalGitCustodyReadback> {
  return recordWithinTransaction(tx as Tx, input);
}

/** Runs related Goal custody operations in one serializable transaction with
 * the same bounded retry rules as a single custody revision write. */
export async function withSerializableGoalGitCustodyTransaction<T>(
  prisma: PrismaClient,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return serializable(prisma as Db, (tx) => work(tx as Prisma.TransactionClient));
}

export async function readGoalGitCustody(prisma: PrismaClient, input: { organizationId: string; workspaceId: string; goalId: string; custodyId?: string; revision?: number }): Promise<GoalGitCustodyReadback> {
  return serializable(prisma as Db, async (tx) => {
    if (!hasModel(tx)) fail("RUNTIME_NOT_READY", "Goal Git custody persistence is not configured", 503);
    const goalId = uuid(input.goalId, "goalId");
    let aggregate: any | null;
    if (input.custodyId) {
      aggregate = await findCustody(tx, { id: input.custodyId, organizationId: input.organizationId, workspaceId: input.workspaceId, goalId });
    } else if (typeof tx.goalGitCustody.findMany === "function") {
      const aggregates = await tx.goalGitCustody.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId }, orderBy: { createdAt: "asc" } });
      if (aggregates.length > 1) fail("GOAL_GIT_CUSTODY_AMBIGUOUS", "the Goal has multiple durable custody identities; an explicit custodyId is required");
      aggregate = aggregates[0] ?? null;
    } else {
      aggregate = await findCustody(tx, { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId });
    }
    if (!aggregate) fail("GOAL_GIT_CUSTODY_NOT_PROVEN", "the Goal has no authoritative durable custody aggregate");
    if (input.revision !== undefined && input.revision !== aggregate.currentRevision) fail("GOAL_GIT_CUSTODY_REVISION_STALE", "the requested custody revision is not current");
    return readbackForCustody(tx, aggregate);
  });
}

async function assertionForGoal(tx: Tx, goalId: string, assertion: GoalGitCustodyAssertion): Promise<GoalGitCustodyReadback> {
  if (!hasModel(tx)) return null as never;
  const located = await findCustody(tx, { id: assertion.custodyId, goalId: uuid(goalId, "goalId") });
  const aggregate = located ? await lockCustody(tx, located.id) ?? located : null;
  if (!aggregate || aggregate.goalId !== goalId || aggregate.identityDigest !== assertion.identityDigest) fail("GOAL_GIT_CUSTODY_ASSERTION_INVALID", "the custody assertion does not match the predecessor Goal");
  if (aggregate.currentRevision !== assertion.revision) fail("CUSTODY_STALE", "the predecessor custody revision is stale");
  return readbackForCustody(tx, aggregate);
}

/**
 * Validate an explicit same-Goal predecessor anchor without applying the
 * cross-Goal successor admission policy.  This is intentionally a separate
 * path from assertAuthoritativePredecessorCustody: continuation needs the
 * exact historical identity, while successor admission additionally requires
 * terminal source-custody policy.
 */
export async function assertAuthoritativePredecessorAnchor(
  prismaOrTx: PrismaClient | Tx,
  goalId: string,
  anchor: GoalVersionPredecessorAnchor,
): Promise<void> {
  const db = prismaOrTx as Db;
  const work = async (tx: Tx) => {
    if (!hasModel(tx)) fail("RUNTIME_NOT_READY", "Goal Git custody persistence is not configured", 503);
    try {
      // Keep the public validator fail-closed even when called directly from a
      // JavaScript boundary rather than through parseGoalContractPayload.
      anchor = parseGoalVersionPredecessorAnchor(anchor);
    } catch {
      fail("GOAL_PREDECESSOR_ANCHOR_INVALID", "the same-Goal predecessor anchor is invalid", 409);
    }

    const goal = tx.goal?.findUnique ? await tx.goal.findUnique({ where: { id: goalId } }) : null;
    if (!goal || goal.id !== goalId) fail("GOAL_PREDECESSOR_NOT_FOUND", "the predecessor Goal was not found", 404);
    if (typeof tx.$queryRaw === "function") {
      // Lock every explicitly named historical row before validating the
      // cross-table identity.  This prevents a concurrent append/rebind from
      // producing a mixed predecessor state during admission.
      await tx.$queryRaw`SELECT "id" FROM "GoalVersion" WHERE "id" = ${anchor.predecessorGoalVersionId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid AND "goalId" = ${goalId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${anchor.predecessorGoalRepoBindingId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid AND "goalId" = ${goalId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "GoalGitCustody" WHERE "id" = ${anchor.custodyId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid AND "goalId" = ${goalId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "GoalGitCustodyRevision" WHERE "custodyId" = ${anchor.custodyId}::uuid AND "revision" = ${anchor.revision} FOR UPDATE`;
    }

    const findExactlyOne = async (
      model: any,
      where: Record<string, unknown>,
      missingCode: string,
      label: string,
    ): Promise<any> => {
      if (!model) fail("RUNTIME_NOT_READY", `${label} persistence is not configured`, 503);
      if (typeof model.findMany === "function") {
        const rows = await model.findMany({ where });
        if (rows.length === 0) fail(missingCode, `the predecessor ${label} was not found`, 404);
        if (rows.length !== 1) fail("GOAL_PREDECESSOR_ANCHOR_AMBIGUOUS", `the predecessor ${label} is ambiguous`);
        return rows[0];
      }
      const row = typeof model.findUnique === "function" ? await model.findUnique({ where: { id: where.id } }) : null;
      if (!row) fail(missingCode, `the predecessor ${label} was not found`, 404);
      return row;
    };

    const version = await findExactlyOne(tx.goalVersion, {
      id: anchor.predecessorGoalVersionId,
      organizationId: goal.organizationId,
      workspaceId: goal.workspaceId,
      goalId,
    }, "GOAL_PREDECESSOR_GOAL_VERSION_NOT_FOUND", "GoalVersion");
    if (version.id !== anchor.predecessorGoalVersionId || version.goalId !== goalId || version.organizationId !== goal.organizationId || version.workspaceId !== goal.workspaceId) {
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor GoalVersion is outside the Goal scope");
    }
    if (!["ACTIVE", "SUPERSEDED", "ARCHIVED"].includes(version.status)) {
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor GoalVersion is not an accepted historical state");
    }
    if (typeof version.contractDigest !== "string" || !/^[a-f0-9]{64}$/i.test(version.contractDigest) || !Number.isInteger(version.contractSchemaVersion) || version.contractSchemaVersion < 1) {
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor GoalVersion contract authority is invalid");
    }
    try {
      const contractPayload = parseGoalContractPayloadByVersion(version.contractPayload, version.contractSchemaVersion);
      const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractPayload, version.contractSchemaVersion)).digest("hex");
      if (contractDigest !== version.contractDigest.toLowerCase()) {
        fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor GoalVersion contract digest is invalid");
      }
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor GoalVersion contract is invalid");
    }

    const binding = await findExactlyOne(tx.goalRepoBinding, {
      id: anchor.predecessorGoalRepoBindingId,
      organizationId: goal.organizationId,
      workspaceId: goal.workspaceId,
      goalId,
    }, "GOAL_PREDECESSOR_GOAL_REPO_BINDING_NOT_FOUND", "GoalRepoBinding");
    if (binding.id !== anchor.predecessorGoalRepoBindingId || binding.organizationId !== goal.organizationId || binding.workspaceId !== goal.workspaceId || binding.goalId !== goalId || binding.goalVersionId !== version.id || binding.goalVersion !== version.version) {
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor GoalRepoBinding does not match the GoalVersion");
    }

    const custodyWhere = {
      id: anchor.custodyId,
      organizationId: goal.organizationId,
      workspaceId: goal.workspaceId,
      goalId,
    };
    let custody: any | null = null;
    if (typeof tx.goalGitCustody.findMany === "function") {
      const rows = await tx.goalGitCustody.findMany({ where: custodyWhere });
      if (rows.length === 0) fail("GOAL_PREDECESSOR_CUSTODY_NOT_FOUND", "the predecessor custody identity was not found", 404);
      if (rows.length !== 1) fail("GOAL_PREDECESSOR_ANCHOR_AMBIGUOUS", "the predecessor custody identity is ambiguous");
      custody = rows[0];
    } else if (typeof tx.goalGitCustody.findFirst === "function") {
      custody = await tx.goalGitCustody.findFirst({ where: custodyWhere });
      if (!custody) fail("GOAL_PREDECESSOR_CUSTODY_NOT_FOUND", "the predecessor custody identity was not found", 404);
    }
    custody = custody ? (await lockCustody(tx, custody.id) ?? custody) : null;
    if (!custody || custody.id !== anchor.custodyId) fail("GOAL_PREDECESSOR_CUSTODY_NOT_FOUND", "the predecessor custody identity was not found", 404);
    if (custody.organizationId !== goal.organizationId || custody.workspaceId !== goal.workspaceId || custody.goalId !== goalId || custody.repositoryId !== binding.repositoryId || custody.repositoryBindingId !== binding.id || custody.goalVersionId !== version.id) {
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor custody identity does not match the Goal, GoalVersion, and GoalRepoBinding");
    }
    if (custody.identityDigest !== anchor.identityDigest) fail("GOAL_PREDECESSOR_IDENTITY_MISMATCH", "the predecessor custody identity digest does not match the anchor");
    if (!Number.isInteger(custody.currentRevision) || custody.currentRevision < 1 || custody.currentRevision !== anchor.revision) {
      fail("GOAL_PREDECESSOR_CUSTODY_STALE", "the predecessor custody revision is stale");
    }

    let revision: any | null = null;
    if (typeof tx.goalGitCustodyRevision.findMany === "function") {
      const rows = await tx.goalGitCustodyRevision.findMany({ where: { custodyId: custody.id, revision: anchor.revision } });
      if (rows.length === 0) fail("GOAL_PREDECESSOR_CUSTODY_REVISION_NOT_FOUND", "the predecessor custody revision was not found", 404);
      if (rows.length !== 1) fail("GOAL_PREDECESSOR_ANCHOR_AMBIGUOUS", "the predecessor custody revision is ambiguous");
      revision = rows[0];
    } else {
      revision = await findRevision(tx, custody.id, { revision: anchor.revision });
      if (!revision) fail("GOAL_PREDECESSOR_CUSTODY_REVISION_NOT_FOUND", "the predecessor custody revision was not found", 404);
    }
    if (revision.custodyId !== custody.id || revision.revision !== anchor.revision || revision.identityDigest !== anchor.identityDigest || revision.goalId !== goalId || revision.organizationId !== goal.organizationId || revision.workspaceId !== goal.workspaceId || revision.mode !== custody.mode) {
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor custody revision is mixed with another historical state");
    }

    let read: GoalGitCustodyReadback;
    try {
      read = await readback(tx, custody, revision);
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor custody ledger is invalid", 500);
    }
    const evaluation = read.evaluation;
    if (evaluation.mode === "NO_SOURCE_CHANGE" && "schemaVersion" in evaluation && evaluation.schemaVersion === 2) {
      await assertWriterLeaseAuditEvent(tx, {
        organizationId: goal.organizationId,
        workspaceId: goal.workspaceId,
        idempotencyKey: revision.idempotencyKey,
        evaluation,
        writerLeaseAuditEventId: revision.writerLeaseAuditEventId ?? null,
      }, evaluation);
    }
    const evaluationScope = evaluation.mode === "SOURCE_CHANGE"
      ? { goalId: evaluation.acceptedIdentity.goalId, goalVersionId: evaluation.acceptedIdentity.goalVersionId, repositoryBindingId: evaluation.acceptedIdentity.repositoryBindingId }
      : { goalId: evaluation.goalId, goalVersionId: evaluation.goalVersionId, repositoryBindingId: evaluation.repositoryBindingId };
    if (evaluationScope.goalId !== goalId || evaluationScope.goalVersionId !== version.id || evaluationScope.repositoryBindingId !== binding.id) {
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor custody evaluation references mixed historical revisions");
    }
    if (evaluationIdentityDigest(evaluation) !== anchor.identityDigest) {
      fail("GOAL_PREDECESSOR_IDENTITY_MISMATCH", "the predecessor custody evaluation identity does not match the anchor");
    }
    const storedAcceptedIdentity = custody.acceptedIdentity === Prisma.DbNull ? null : custody.acceptedIdentity ?? null;
    const expectedAcceptedIdentity = evaluation.mode === "SOURCE_CHANGE" ? evaluation.acceptedIdentity : null;
    if (stableSerialize(storedAcceptedIdentity) !== stableSerialize(expectedAcceptedIdentity)) {
      fail("GOAL_PREDECESSOR_HISTORICAL_STATE_MISMATCH", "the predecessor custody accepted identity is mixed with another historical state");
    }
    if (evaluation.mode === "SOURCE_CHANGE") {
      if (custody.custodyRevision !== evaluation.acceptedIdentity.custodyRevision || goalGitCustodyIdentityDigest(evaluation.acceptedIdentity) !== anchor.identityDigest) {
        fail("GOAL_PREDECESSOR_IDENTITY_MISMATCH", "the predecessor accepted custody identity does not match the anchor");
      }
    }
  };
  if (typeof db.$transaction === "function") await serializable(db, work);
  else await work(db);
}

function successorAllowed(read: GoalGitCustodyReadback): void {
  const decision = read.decision;
  if (decision.successorAdmission !== "ALLOWED") fail("CUSTODY_STALE", "successor admission is blocked by authoritative source custody");
  if (decision.state === "CUSTODY_STALE" || decision.state === "RECONCILIATION_REQUIRED") fail("CUSTODY_STALE", "successor admission is blocked by authoritative source custody");
  if (read.evaluation.mode === "NO_SOURCE_CHANGE") {
    if (!read.evaluation.explicitTerminalProof) fail("RECONCILIATION_REQUIRED", "NO_SOURCE_CHANGE requires explicit terminal proof");
    return;
  }
  if (!decision.sourceCustodyClosed || !["SOURCE_CUSTODY_CLOSED", "RETIREMENT_ELIGIBLE", "RETIRED"].includes(decision.state)) {
    fail("RECONCILIATION_REQUIRED", "successor admission requires closed source custody");
  }
}

export function assertNoChangeClosureIsCurrent(
  current: Awaited<ReturnType<typeof readWriterLeaseCustody>>,
  evaluation: Extract<GoalGitCustodyEvaluationInput, { mode: "NO_SOURCE_CHANGE"; schemaVersion: 2 }>,
): void {
  const closure = current.noChangeClosure;
  if (current.resolutionStatus !== "FENCED" || current.reason !== "NO_CHANGE_CLOSED"
    || current.nextGoalAdmission !== "ALLOWED_AFTER_FRESH_BASELINE"
    || !current.lease || current.lease.leaseId !== evaluation.writerLeaseId
    || current.lease.epoch !== evaluation.writerEpoch || current.lease.fencingToken !== evaluation.writerFencingToken
    || computeWriterLeaseDigest(current.lease) !== evaluation.writerLeaseDigest
    || (current.currentEpoch ?? 0) <= evaluation.writerEpoch || (current.currentFencingToken ?? 0) <= evaluation.writerFencingToken
    || !closure || closure.eventId !== evaluation.closureEventId || closure.closureDigest !== evaluation.closureDigest
    || closure.terminalProofDigest !== evaluation.terminalProofDigest || closure.observationDigest !== evaluation.observationDigest) {
    fail("WRITER_LEASE_NO_CHANGE_CLOSURE_STALE", "a later WriterLease event or active successor invalidated the referenced no-change closure");
  }
}

export async function assertAuthoritativePredecessorCustody(
  prismaOrTx: PrismaClient | Tx,
  goalId: string,
  assertion?: GoalGitCustodyAssertion,
  options: { requireCurrentNoChangeClosure?: boolean } = {},
): Promise<void> {
  const db = prismaOrTx as Db;
  const work = async (tx: Tx) => {
    if (!hasModel(tx)) fail("RUNTIME_NOT_READY", "Goal Git custody persistence is not configured", 503);
    if (!assertion) fail("GOAL_GIT_CUSTODY_REQUIRED", "authoritative predecessor custody is required for successor admission");
    const read = await assertionForGoal(tx, goalId, assertion);
    successorAllowed(read);
    if (options.requireCurrentNoChangeClosure && read.evaluation.mode === "NO_SOURCE_CHANGE") {
      const scope: WriterLeaseCustodyScope = {
        organizationId: read.organizationId,
        workspaceId: read.workspaceId,
        repositoryBindingId: read.repositoryBindingId,
      };
      const store = new PrismaWriterLeaseCustodyStore(tx as PrismaClient);
      const readOnlyStore = {
        listEvents: (requestedScope: WriterLeaseCustodyScope) => store.listEvents(requestedScope),
        appendEvent: async () => { fail("WRITER_LEASE_AUDIT_INVALID", "closure freshness verification cannot append WriterLease events"); },
      };
      const current = await readWriterLeaseCustody(readOnlyStore, scope);
      if ("schemaVersion" in read.evaluation && read.evaluation.schemaVersion === 2) {
        assertNoChangeClosureIsCurrent(current, read.evaluation);
      } else if (current.lease && !(current.resolutionStatus === "FENCED" && current.reason === "LEASE_RELEASED")) {
        fail("WRITER_LEASE_NO_CHANGE_CLOSURE_REQUIRED", "a legacy no-source-change evaluation cannot admit a successor while a Writer Lease is still open");
      }
    }
  };
  if (typeof db.$transaction === "function") await serializable(db, work);
  else await work(db);
}

export async function assertAuthoritativeCloseoutCustody(tx: Tx, goalId: string, assertion?: GoalGitCustodyAssertion): Promise<GoalGitCustodyReadback | null> {
  if (!hasModel(tx)) fail("RUNTIME_NOT_READY", "Goal Git custody persistence is not configured", 503);
  if (!assertion) fail("GOAL_GIT_CUSTODY_REQUIRED", "authoritative source custody is required for lifecycle closeout");
  const read = await assertionForGoal(tx, goalId, assertion);
  if (read.evaluation.mode === "SOURCE_CHANGE" && read.evaluation.deviceAttestation?.requestVersion === 2) {
    const lifecycle = read.evaluation.lifecycleReconciliation;
    if (!lifecycle || lifecycle.contractVersion !== "GOAL_GIT_LIFECYCLE_V2"
      || !goalGitLifecycleReconciliationV2MatchesObservation(lifecycle, read.evaluation.deviceAttestation)) {
      fail("SOURCE_CUSTODY_NOT_CLOSED", "lifecycle closeout requires a current, fresh V2 observation bound to this custody record");
    }
  }
  if (!read.decision.sourceCustodyClosed || !["SOURCE_CUSTODY_CLOSED", "RETIREMENT_ELIGIBLE", "RETIRED"].includes(read.decision.state)) {
    fail("SOURCE_CUSTODY_NOT_CLOSED", "lifecycle closeout requires SOURCE_CUSTODY_CLOSED authority");
  }
  return read;
}
