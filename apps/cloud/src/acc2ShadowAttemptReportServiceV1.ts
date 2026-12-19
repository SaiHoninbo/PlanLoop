import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  canonicalAcc2ShadowAttemptReportV1Bytes,
  parseAcc2ShadowAttemptReportV1,
  type Acc2ShadowAttemptReportEnvelopeV1,
  type Acc2ShadowAttemptReportFactsV1,
  type InformationGainKeyV1,
} from "@planloop/shared-contracts";
import { readAuthoritativeGoalRepoBindingInTransaction } from "./goalBindingService.js";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;

const ACTION = "ACC2_SHADOW_ATTEMPT_REPORTED";
const RESOURCE_TYPE = "ACC2_SHADOW_ATTEMPT_REPORT_V1";
const PURPOSE = "ACC2_SHADOW_ATTEMPT_REPORT_V1";
const MAX_PROOF_AGE_MS = 5 * 60_000;
const NONCE_RETENTION_MS = 15 * 60_000;
const MAX_REPORTS_PER_GOAL = 4_096;
const DEFAULT_READBACK_LIMIT = 64;
const MAX_READBACK_LIMIT = 128;

function reject(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function sha256(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function iso(value: unknown): string | null {
  const milliseconds = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function reportScope(facts: Acc2ShadowAttemptReportFactsV1) {
  return {
    organizationId: facts.organizationId,
    workspaceId: facts.workspaceId,
    sessionId: facts.sessionId,
    membershipId: null as string | null,
    deviceId: facts.deviceId,
    goalId: facts.goalId,
    goalVersionId: facts.goalVersionId,
    goalVersionDigest: facts.goalVersionDigest,
    repositoryId: facts.repositoryId,
    repositoryBindingId: facts.repositoryBindingId,
    authorityRevision: facts.authorityRevision,
    jobId: facts.jobId,
    executionRunId: facts.executionRunId,
  };
}

function digestEnvelope(envelope: Acc2ShadowAttemptReportEnvelopeV1): { requestDigest: string; reportDigest: string } {
  const requestDigest = sha256(canonicalAcc2ShadowAttemptReportV1Bytes(envelope.facts));
  return { requestDigest, reportDigest: sha256(`${requestDigest}:${envelope.deviceKeySignature}`) };
}

function verifyDeviceSignature(envelope: Acc2ShadowAttemptReportEnvelopeV1, publicKeyPem: unknown): void {
  if (typeof publicKeyPem !== "string" || publicKeyPem.length === 0) reject("ACC2_SHADOW_DEVICE_KEY_UNAVAILABLE", "the bound device signing key is unavailable", 401);
  try {
    const signature = Buffer.from(envelope.deviceKeySignature, "base64url");
    const publicKey = createPublicKey(publicKeyPem);
    const bytes = Buffer.from(canonicalAcc2ShadowAttemptReportV1Bytes(envelope.facts));
    if (publicKey.asymmetricKeyType !== "ed25519" || signature.length !== 64
      || signature.toString("base64url") !== envelope.deviceKeySignature
      || !verify(null, bytes, publicKey, signature)) {
      reject("ACC2_SHADOW_DEVICE_PROOF_INVALID", "the ACC-2 report is not signed by the bound device", 401);
    }
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    reject("ACC2_SHADOW_DEVICE_PROOF_INVALID", "the ACC-2 report signature is invalid", 401);
  }
}

function parseStoredEvent(row: any): {
  id: string;
  sequence: number;
  acceptedAt: string;
  requestDigest: string;
  reportDigest: string;
  previousReportDigest: string | null;
  envelope: Acc2ShadowAttemptReportEnvelopeV1;
} {
  if (!row || typeof row.id !== "string" || row.action !== ACTION || row.resourceType !== RESOURCE_TYPE
    || typeof row.resourceId !== "string" || !record(row.metadata)) {
    reject("ACC2_SHADOW_LEDGER_INVALID", "the ACC-2 Shadow audit ledger contains a malformed event", 500);
  }
  const metadata = row.metadata as Record<string, unknown>;
  const allowedKeys = ["schemaVersion", "organizationId", "workspaceId", "goalId", "sequence", "acceptedAt", "source",
    "attemptAttribution", "enforcement", "executionControl", "requestDigest", "reportDigest", "previousReportDigest", "envelope"];
  if (Object.keys(metadata).length !== allowedKeys.length || allowedKeys.some(key => !Object.hasOwn(metadata, key))
    || metadata.schemaVersion !== 1 || metadata.source !== "DEVICE_SIGNED_REPORT"
    || metadata.attemptAttribution !== "NOT_PROVEN" || metadata.enforcement !== "DISABLED" || metadata.executionControl !== "NONE"
    || typeof metadata.organizationId !== "string" || typeof metadata.workspaceId !== "string" || typeof metadata.goalId !== "string"
    || !Number.isSafeInteger(metadata.sequence) || Number(metadata.sequence) < 1
    || typeof metadata.acceptedAt !== "string" || iso(metadata.acceptedAt) !== metadata.acceptedAt
    || typeof metadata.requestDigest !== "string" || !/^[a-f0-9]{64}$/u.test(metadata.requestDigest)
    || typeof metadata.reportDigest !== "string" || !/^[a-f0-9]{64}$/u.test(metadata.reportDigest)
    || !(metadata.previousReportDigest === null || typeof metadata.previousReportDigest === "string" && /^[a-f0-9]{64}$/u.test(metadata.previousReportDigest))) {
    reject("ACC2_SHADOW_LEDGER_INVALID", "the ACC-2 Shadow audit metadata is invalid", 500);
  }
  let envelope: Acc2ShadowAttemptReportEnvelopeV1;
  try { envelope = parseAcc2ShadowAttemptReportV1(metadata.envelope); }
  catch { return reject("ACC2_SHADOW_LEDGER_INVALID", "the stored ACC-2 report envelope is invalid", 500); }
  const { requestDigest, reportDigest } = digestEnvelope(envelope);
  if (row.organizationId !== metadata.organizationId
    || requestDigest !== metadata.requestDigest || reportDigest !== metadata.reportDigest
    || envelope.facts.organizationId !== metadata.organizationId || envelope.facts.workspaceId !== metadata.workspaceId
    || envelope.facts.goalId !== metadata.goalId || row.resourceId !== metadata.goalId
    || iso(row.createdAt) !== metadata.acceptedAt) {
    reject("ACC2_SHADOW_LEDGER_INVALID", "the ACC-2 event identity or digest does not match its stored envelope", 500);
  }
  return {
    id: row.id,
    sequence: Number(metadata.sequence),
    acceptedAt: metadata.acceptedAt,
    requestDigest,
    reportDigest,
    previousReportDigest: metadata.previousReportDigest as string | null,
    envelope,
  };
}

function validateLedger(rows: readonly any[], organizationId: string, workspaceId: string, goalId: string): ReturnType<typeof parseStoredEvent>[] {
  if (rows.length > MAX_REPORTS_PER_GOAL) reject("ACC2_SHADOW_LEDGER_CAPACITY", "the ACC-2 Shadow report ledger reached its bounded read limit", 409);
  const parsed = rows.map(parseStoredEvent).sort((left, right) => left.sequence - right.sequence);
  const requestIds = new Set<string>();
  for (let index = 0; index < parsed.length; index += 1) {
    const item = parsed[index];
    const facts = item.envelope.facts;
    if (item.sequence !== index + 1 || item.previousReportDigest !== (index === 0 ? null : parsed[index - 1].reportDigest)
      || facts.organizationId !== organizationId || facts.workspaceId !== workspaceId || facts.goalId !== goalId
      || requestIds.has(facts.requestId)) reject("ACC2_SHADOW_LEDGER_INVALID", "the ACC-2 Shadow sequence or idempotency history is ambiguous", 500);
    requestIds.add(facts.requestId);
  }
  return parsed;
}

function reportReadback(item: ReturnType<typeof parseStoredEvent>, actorMembershipId: string | null) {
  const facts = item.envelope.facts;
  const scope = { ...reportScope(facts), membershipId: actorMembershipId };
  const unprovenGain = () => ({
    value: "NOT_PROVEN" as const,
    sourceRefs: [],
    observedAt: item.acceptedAt,
  });
  const gains = {
    NEW_EVIDENCE: unprovenGain(),
    NEW_STATE: unprovenGain(),
    NEW_CLAIM: unprovenGain(),
    NEW_ARTIFACT: unprovenGain(),
    NEW_FAILURE_CLASS: unprovenGain(),
    NEW_DEPENDENCY: unprovenGain(),
  } satisfies Record<InformationGainKeyV1, ReturnType<typeof unprovenGain>>;
  return {
    reportId: item.id,
    sequence: item.sequence,
    requestId: facts.requestId,
    reportDigest: item.reportDigest,
    acceptedAt: item.acceptedAt,
    source: "DEVICE_SIGNED_REPORT" as const,
    attemptAttribution: "NOT_PROVEN" as const,
    scope,
    attempt: facts.attempt,
    gains,
    executionControl: "NONE" as const,
    enforcement: "DISABLED" as const,
  };
}

async function lockReportScope(tx: any, organizationId: string, workspaceId: string, goalId: string): Promise<void> {
  if (typeof tx.$executeRaw !== "function") reject("ACC2_SHADOW_PERSISTENCE_UNAVAILABLE", "transaction-scoped advisory locking is required", 503);
  // One serialized sequence for this Goal. This is telemetry ordering only,
  // never a semantic revision, lease, or execution capability.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`acc2-shadow-attempt-report-v1:${organizationId}:${workspaceId}:${goalId}`}, 0))`;
}

async function lockAuthorityRows(tx: any, facts: Acc2ShadowAttemptReportFactsV1, actorUserId: string): Promise<void> {
  if (typeof tx.$queryRaw !== "function") reject("ACC2_SHADOW_PERSISTENCE_UNAVAILABLE", "transaction-local authority locks are required", 503);
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${facts.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${facts.workspaceId}::uuid AND "organizationId" = ${facts.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${actorUserId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${facts.sessionId}::uuid AND "organizationId" = ${facts.organizationId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${facts.deviceId}::uuid AND "organizationId" = ${facts.organizationId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${facts.goalId}::uuid AND "organizationId" = ${facts.organizationId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "GoalVersion" WHERE "id" = ${facts.goalVersionId}::uuid AND "organizationId" = ${facts.organizationId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${facts.repositoryBindingId}::uuid AND "organizationId" = ${facts.organizationId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${facts.jobId}::uuid AND "organizationId" = ${facts.organizationId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
}

function assertSameCurrentAuthority(input: {
  facts: Acc2ShadowAttemptReportFactsV1;
  identityOrganizationId: string;
  actorUserId: string;
  actorMembershipId: string;
  session: any;
  device: any;
  membership: any;
  goal: any;
  goalVersion: any;
  job: any;
  binding: any;
  now: number;
}): void {
  const { facts, session, device, membership, goal, goalVersion, job, binding } = input;
  if (facts.organizationId !== input.identityOrganizationId || facts.workspaceId !== session.workspaceId
    || session.organizationId !== facts.organizationId || session.id !== facts.sessionId || session.status !== "ACTIVE"
    || session.membershipId !== input.actorMembershipId || membership?.id !== input.actorMembershipId
    || membership?.userId !== input.actorUserId || membership?.workspaceId !== facts.workspaceId || membership?.status !== "ACTIVE"
    || !["workspace_owner", "workspace_admin"].includes(membership?.role)
    || facts.deviceId !== session.deviceId || device?.id !== session.deviceId || device?.status !== "ACTIVE"
    || device?.organizationId !== facts.organizationId || device?.workspaceId !== facts.workspaceId
    || device?.membershipId !== input.actorMembershipId || !device?.desktopLeaseExpiresAt
    || new Date(device.desktopLeaseExpiresAt).getTime() <= input.now
    || session.currentGoalRepoBindingId !== facts.repositoryBindingId || session.authorityRevision !== facts.authorityRevision
    || session.repositoryId !== facts.repositoryId || session.activeGoalRef !== binding.binding?.legacyActiveGoalRef
    || goal?.id !== facts.goalId || goal?.organizationId !== facts.organizationId || goal?.workspaceId !== facts.workspaceId
    || goal?.status !== "ACTIVE" || !Number.isSafeInteger(goal.semanticRevision)
    || facts.baselineSemanticRevision > goal.semanticRevision
    || goalVersion?.id !== facts.goalVersionId || goalVersion?.goalId !== facts.goalId
    || goalVersion?.organizationId !== facts.organizationId || goalVersion?.workspaceId !== facts.workspaceId
    || goalVersion?.status !== "ACTIVE" || goalVersion?.contractDigest?.toLowerCase() !== facts.goalVersionDigest
    || binding?.binding?.bindingId !== facts.repositoryBindingId || binding?.binding?.sessionId !== facts.sessionId
    || binding?.goal?.goalId !== facts.goalId || binding?.goalVersion?.goalVersionId !== facts.goalVersionId
    || binding?.binding?.repositoryId !== facts.repositoryId || binding?.binding?.authorityRevision !== facts.authorityRevision
    || job?.id !== facts.jobId || job?.organizationId !== facts.organizationId || job?.workspaceId !== facts.workspaceId
    || job?.goalId !== facts.goalId || job?.goalVersionId !== facts.goalVersionId
    || job?.repositoryBindingId !== facts.repositoryBindingId || job?.repositoryId !== facts.repositoryId
    || job?.targetDeviceId !== facts.deviceId || job?.executionRunId !== facts.executionRunId
    || !["RUNNING", "COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"].includes(job?.status)) {
    reject("ACC2_SHADOW_AUTHORITY_MISMATCH", "the signed report does not match the authenticated current Goal, session, device, and Job scope", 409);
  }
}

function assertFreshReport(envelope: Acc2ShadowAttemptReportEnvelopeV1, now: number): void {
  const facts = envelope.facts;
  const issuedAt = Date.parse(facts.issuedAt), startedAt = Date.parse(facts.attempt.startedAt), completedAt = Date.parse(facts.attempt.completedAt);
  if (!Number.isFinite(now) || issuedAt > now || now - issuedAt > MAX_PROOF_AGE_MS || completedAt > issuedAt || startedAt > completedAt) {
    reject("ACC2_SHADOW_REPORT_STALE", "the signed attempt report is outside its bounded device proof window", 401);
  }
}

async function readLedger(tx: any, organizationId: string, workspaceId: string, goalId: string): Promise<ReturnType<typeof parseStoredEvent>[]> {
  const rows = await tx.auditEvent.findMany({
    where: { organizationId, action: ACTION, resourceType: RESOURCE_TYPE, resourceId: goalId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_REPORTS_PER_GOAL + 1,
  });
  return validateLedger(rows, organizationId, workspaceId, goalId);
}

async function verifyLedgerSignatures(tx: any, events: readonly ReturnType<typeof parseStoredEvent>[]): Promise<void> {
  const publicKeys = new Map<string, string>();
  for (const item of events) {
    const facts = item.envelope.facts;
    let publicKeyPem = publicKeys.get(facts.deviceId);
    if (publicKeyPem === undefined) {
      const device = await tx.device.findUnique({ where: { id: facts.deviceId } });
      if (!device || device.id !== facts.deviceId || device.organizationId !== facts.organizationId
        || device.workspaceId !== facts.workspaceId || typeof device.publicKeyPem !== "string") {
        reject("ACC2_SHADOW_LEDGER_INVALID", "a report device key is unavailable in its tenant scope", 500);
      }
      publicKeyPem = device.publicKeyPem as string;
      publicKeys.set(facts.deviceId, publicKeyPem);
    }
    verifyDeviceSignature(item.envelope, publicKeyPem);
  }
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "P2002");
}

export interface RecordAcc2ShadowAttemptReportInputV1 {
  organizationId: string;
  actorUserId: string;
  actorMembershipId: string;
  envelope: unknown;
  now?: number;
}

export async function recordAcc2ShadowAttemptReportV1(prisma: PrismaClient, input: RecordAcc2ShadowAttemptReportInputV1) {
  let envelope: Acc2ShadowAttemptReportEnvelopeV1;
  try { envelope = parseAcc2ShadowAttemptReportV1(input.envelope); }
  catch { reject("ACC2_SHADOW_REPORT_INVALID", "the ACC-2 Shadow attempt report is invalid", 400); }
  const facts = envelope.facts;
  const now = input.now ?? Date.now();
  assertFreshReport(envelope, now);
  if (!input.organizationId || !input.actorUserId || !input.actorMembershipId) reject("MEMBERSHIP_NOT_AUTHORIZED", "an authenticated workspace owner or administrator is required", 403);
  const { requestDigest, reportDigest } = digestEnvelope(envelope);
  const db = prisma as Db;
  try {
    return await db.$transaction(async (tx: any) => {
    await lockAuthorityRows(tx, facts, input.actorUserId);
    const binding = await readAuthoritativeGoalRepoBindingInTransaction(tx, facts.sessionId, 2);
    const [session, device, membership, goal, goalVersion, job] = await Promise.all([
      tx.controlSession.findUnique({ where: { id: facts.sessionId } }),
      tx.device.findUnique({ where: { id: facts.deviceId } }),
      tx.membership.findUnique({ where: { id_workspaceId: { id: input.actorMembershipId, workspaceId: facts.workspaceId } } }),
      tx.goal.findUnique({ where: { id: facts.goalId } }),
      tx.goalVersion.findUnique({ where: { id: facts.goalVersionId } }),
      tx.engineeringExecutionJob.findUnique({ where: { id: facts.jobId } }),
    ]);
    assertSameCurrentAuthority({ facts, identityOrganizationId: input.organizationId, actorUserId: input.actorUserId,
      actorMembershipId: input.actorMembershipId, session, device, membership, goal, goalVersion, job, binding, now });
    verifyDeviceSignature(envelope, device.publicKeyPem);

    await lockReportScope(tx, facts.organizationId, facts.workspaceId, facts.goalId);
    const events = await readLedger(tx, facts.organizationId, facts.workspaceId, facts.goalId);
    await verifyLedgerSignatures(tx, events);
    const existing = events.find(item => item.envelope.facts.requestId === facts.requestId);
    if (existing) {
      if (existing.requestDigest !== requestDigest || existing.reportDigest !== reportDigest) {
        reject("ACC2_SHADOW_REQUEST_ID_CONFLICT", "the request ID was already used for a different signed report", 409);
      }
      return { ...reportReadback(existing, input.actorMembershipId), state: "REPLAY" as const };
    }

    const nonce = await tx.authoritySnapshotNonce.findUnique({ where: { deviceId_nonce: { deviceId: facts.deviceId, nonce: facts.nonce } } });
    if (nonce) reject("ACC2_SHADOW_NONCE_REPLAY", "the device report nonce was already consumed", 409);
    const acceptedAt = new Date(now).toISOString();
    const sequence = events.length + 1;
    const previousReportDigest = events.at(-1)?.reportDigest ?? null;
    const reportId = randomUUID();
    await tx.authoritySnapshotNonce.create({ data: {
      id: randomUUID(), deviceId: facts.deviceId, sessionId: facts.sessionId, nonce: facts.nonce,
      requestId: facts.requestId, runId: facts.executionRunId, purpose: PURPOSE,
      expectedAuthorityRevision: facts.authorityRevision, issuedAt: new Date(facts.issuedAt),
      retentionExpiresAt: new Date(now + NONCE_RETENTION_MS), consumedAt: new Date(now),
    } });
    const metadata = {
      schemaVersion: 1,
      organizationId: facts.organizationId,
      workspaceId: facts.workspaceId,
      goalId: facts.goalId,
      sequence,
      acceptedAt,
      source: "DEVICE_SIGNED_REPORT",
      attemptAttribution: "NOT_PROVEN",
      enforcement: "DISABLED",
      executionControl: "NONE",
      requestDigest,
      reportDigest,
      previousReportDigest,
      envelope,
    };
    await tx.auditEvent.create({ data: {
      id: reportId, organizationId: facts.organizationId, actorUserId: input.actorUserId,
      action: ACTION, resourceType: RESOURCE_TYPE, resourceId: facts.goalId, metadata, createdAt: new Date(now),
    } });
    return {
      ...reportReadback({ id: reportId, sequence, acceptedAt, requestDigest, reportDigest, previousReportDigest, envelope }, input.actorMembershipId),
      state: "RECORDED" as const,
    };
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (isUniqueViolation(error)) reject("ACC2_SHADOW_NONCE_REPLAY", "the device report nonce or request identity was already consumed", 409);
    throw error;
  }
}

export interface ReadAcc2ShadowAttemptReportsInputV1 {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  actorUserId: string;
  actorMembershipId: string;
  goalId: string;
  /** The default is exact Session history; MCP may request Goal-shared historical context. */
  scopeMode?: "SESSION" | "GOAL_SHARED";
  limit?: number;
  beforeSequence?: number;
  now?: number;
}

export async function readAcc2ShadowAttemptReportsV1(prisma: PrismaClient, input: ReadAcc2ShadowAttemptReportsInputV1) {
  const limit = input.limit ?? DEFAULT_READBACK_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_READBACK_LIMIT) {
    reject("ACC2_SHADOW_READBACK_LIMIT_INVALID", `limit must be an integer from 1 to ${MAX_READBACK_LIMIT}`, 400);
  }
  if (input.beforeSequence !== undefined && (!Number.isSafeInteger(input.beforeSequence) || input.beforeSequence < 1)) {
    reject("ACC2_SHADOW_READBACK_CURSOR_INVALID", "beforeSequence must be a positive integer", 400);
  }
  const db = prisma as Db;
  return db.$transaction(async (tx: any) => {
    const binding = await readAuthoritativeGoalRepoBindingInTransaction(tx, input.sessionId, 2);
    if (binding.goal.organizationId !== input.organizationId || binding.goal.workspaceId !== input.workspaceId
      || binding.goal.goalId !== input.goalId) reject("ACC2_SHADOW_AUTHORITY_MISMATCH", "the readback session is outside the requested Goal scope", 403);
    const [session, membership] = await Promise.all([
      tx.controlSession.findUnique({ where: { id: input.sessionId } }),
      tx.membership.findUnique({ where: { id_workspaceId: { id: input.actorMembershipId, workspaceId: input.workspaceId } } }),
    ]);
    const actualDevice = session?.deviceId ? await tx.device.findUnique({ where: { id: session.deviceId } }) : null;
    if (!session || session.organizationId !== input.organizationId || session.workspaceId !== input.workspaceId
      || session.status !== "ACTIVE" || session.membershipId !== input.actorMembershipId
      || !membership || membership.userId !== input.actorUserId || membership.status !== "ACTIVE"
      || !["workspace_owner", "workspace_admin"].includes(membership.role)
      || !actualDevice || actualDevice.id !== session.deviceId || actualDevice.status !== "ACTIVE"
      || actualDevice.membershipId !== input.actorMembershipId || !actualDevice.desktopLeaseExpiresAt
      || new Date(actualDevice.desktopLeaseExpiresAt).getTime() <= (input.now ?? Date.now())) {
      reject("ACC2_SHADOW_AUTHORITY_MISMATCH", "the readback session or device is not currently authorized", 403);
    }
    const events = await readLedger(tx, input.organizationId, input.workspaceId, input.goalId);
    await verifyLedgerSignatures(tx, events);
    const scopedReports = [];
    for (const item of events) {
      const facts = item.envelope.facts;
      if (facts.organizationId !== input.organizationId || facts.workspaceId !== input.workspaceId || facts.goalId !== input.goalId) {
        reject("ACC2_SHADOW_LEDGER_INVALID", "an ACC-2 report is outside its Goal tenant scope", 500);
      }
      if (facts.goalVersionId === binding.goalVersion.goalVersionId
        && facts.goalVersionDigest === binding.goalVersion.contractDigest.toLowerCase()
        && facts.repositoryId === binding.binding.repositoryId
        && (input.scopeMode === "GOAL_SHARED"
          || (facts.sessionId === input.sessionId && facts.deviceId === actualDevice.id
            && facts.repositoryBindingId === binding.binding.bindingId
            && facts.authorityRevision === binding.binding.authorityRevision))) {
        // A shared historical entry has no membership claim: its signed
        // attempt metadata remains context only across sessions.
        scopedReports.push(reportReadback(item, input.scopeMode === "GOAL_SHARED" ? null : input.actorMembershipId));
      }
    }
    const cursorScopedReports = input.beforeSequence === undefined
      ? scopedReports
      : scopedReports.filter(report => report.sequence < input.beforeSequence!);
    const hasMore = cursorScopedReports.length > limit;
    const reports = cursorScopedReports.slice(Math.max(0, cursorScopedReports.length - limit));
    return {
      schemaVersion: 1,
      state: "PROJECTED" as const,
      scope: {
        organizationId: input.organizationId, workspaceId: input.workspaceId, sessionId: input.sessionId,
        membershipId: input.actorMembershipId, deviceId: actualDevice.id, goalId: input.goalId,
        goalVersionId: binding.goalVersion.goalVersionId, goalVersionDigest: binding.goalVersion.contractDigest.toLowerCase(),
        repositoryId: binding.binding.repositoryId, repositoryBindingId: binding.binding.bindingId,
        authorityRevision: binding.binding.authorityRevision,
      },
      observedThrough: new Date(input.now ?? Date.now()).toISOString(),
      reports,
      nextBeforeSequence: hasMore && reports.length > 0 ? reports[0].sequence : null,
      hasMore,
      truncated: hasMore,
      executionControl: "NONE" as const,
      enforcement: "DISABLED" as const,
    };
  }, { isolationLevel: "Serializable" });
}
