import { createHash, createPublicKey, randomUUID, verify as verifySignature } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { canonicalGoalVersionBytes, ENGINEERING_INTENT_KIND, parseGoalContractPayloadByVersion, predecessorAnchorFromVerificationPolicy } from "@planloop/shared-contracts";
import type { ControlSessionRecord } from "./controlPlaneService.js";
import { linkEngineeringIntentGoalInTransaction } from "./engineeringIntentService.js";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Record<string, any>;

const ADMIN_ROLES = new Set(["workspace_owner", "workspace_admin"]);
const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NONCE = /^[A-Za-z0-9_-]{8,256}$/;
const MAX_CLOCK_SKEW_MS = 5 * 60_000;
const GENESIS_INPUT_KEYS = new Set([
  "operationId", "organizationId", "workspaceId", "repositoryId", "sessionId", "deviceId", "membershipId", "goalId", "goalVersionId", "goalVersion",
  "goalContractDigest", "goalContractPayload", "goalContractSchemaVersion", "goalRef", "goalRepoBindingId", "expectedAuthorityRevision", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest",
  "providerGoalId", "providerThreadId", "providerThreadBindingId", "providerAttestationId", "providerEvidenceDigest", "deviceRepositoryLocationId",
  "deviceRepositoryLocationRevision", "deviceRepositoryPathDigest", "deviceRepositoryObservedAt", "proofRequestId", "proofNonce", "proofIssuedAt",
  "deviceProofDigest", "deviceKeySignature", "requestDigest", "linkReadyIntent",
]);

export interface GenesisAdmissionRequest {
  operationId: string;
  organizationId: string;
  workspaceId: string;
  repositoryId: string;
  sessionId: string;
  deviceId: string;
  membershipId: string;
  goalId?: string;
  goalVersionId?: string;
  goalVersion?: number;
  goalContractDigest?: string;
  goalContractPayload?: unknown;
  goalContractSchemaVersion?: number;
  goalRef?: string;
  goalRepoBindingId?: string;
  expectedAuthorityRevision: number;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
  providerGoalId?: string;
  providerThreadId?: string;
  providerThreadBindingId?: string;
  providerAttestationId?: string;
  providerEvidenceDigest?: string;
  deviceRepositoryLocationId: string;
  deviceRepositoryLocationRevision: number;
  deviceRepositoryPathDigest: string;
  deviceRepositoryObservedAt: string;
  proofRequestId?: string;
  proofNonce?: string;
  proofIssuedAt?: string;
  deviceProofDigest?: string;
  deviceKeySignature?: string;
  requestDigest?: string;
  /** Signed opt-in for linking the exact ready Intent before provider adoption. */
  linkReadyIntent?: true;
}

export interface GenesisAdmissionReadback {
  created: boolean;
  genesisId: string;
  guardId: string;
  operationId: string;
  organizationId: string;
  workspaceId: string;
  repositoryId: string;
  actorUserId: string;
  status: "ACTIVE";
  goalId: string;
  goalVersionId: string;
  goalVersion: number;
  goalContractDigest?: string;
  goalRepoBindingId: string;
  authorityRevision: number;
  requestDigest: string;
  resultDigest: string;
  auditDigest: string;
  createdAt: string;
}

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function stableSerialize(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function digest(value: unknown): string {
  return createHash("sha256").update(stableSerialize(value)).digest("hex");
}

function assertUuid(value: string, name: string): void {
  if (typeof value !== "string" || !UUID.test(value)) fail("GENESIS_REQUEST_INVALID", `${name} must be a UUID`, 400);
}

function assertDigest(value: string, name: string): void {
  if (typeof value !== "string" || !SHA256.test(value)) fail("GENESIS_REQUEST_INVALID", `${name} must be a lowercase SHA-256 digest`, 400);
}

function assertText(value: string, name: string, max = 2048): void {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > max) fail("GENESIS_REQUEST_INVALID", `${name} is invalid`, 400);
}

function assertTimestamp(value: string, name: string): void {
  assertText(value, name, 128);
  if (!Number.isFinite(Date.parse(value))) fail("GENESIS_REQUEST_INVALID", `${name} must be a valid timestamp`, 400);
}

function isZeroToOneRequest(input: GenesisAdmissionRequest): boolean {
  return input.goalId === undefined && input.goalVersionId === undefined && input.goalVersion === undefined && input.goalRepoBindingId === undefined;
}

function hasAnyExistingChainField(input: GenesisAdmissionRequest): boolean {
  return [input.goalId, input.goalVersionId, input.goalVersion, input.goalRepoBindingId].some((value) => value !== undefined);
}

function hasProviderBinding(input: GenesisAdmissionRequest): boolean {
  return [input.providerGoalId, input.providerThreadId, input.providerThreadBindingId, input.providerAttestationId, input.providerEvidenceDigest].some((value) => value !== undefined);
}

function assertProofGroup(input: GenesisAdmissionRequest): void {
  const proofValues = [input.proofRequestId, input.proofNonce, input.proofIssuedAt, input.deviceProofDigest];
  if (proofValues.some((value) => value === undefined)) {
    fail("GENESIS_REQUEST_INVALID", "all device proof fields are required together", 400);
  }
  assertUuid(input.proofRequestId as string, "proofRequestId");
  assertTimestamp(input.proofIssuedAt as string, "proofIssuedAt");
  assertDigest(input.deviceProofDigest as string, "deviceProofDigest");
  if (!NONCE.test(input.proofNonce as string)) fail("GENESIS_REQUEST_INVALID", "proofNonce is invalid", 400);
}

function assertInput(input: GenesisAdmissionRequest): void {
  for (const key of Object.keys(input as unknown as Record<string, unknown>)) {
    if (!GENESIS_INPUT_KEYS.has(key)) fail("GENESIS_REQUEST_INVALID", `unknown Genesis request field: ${key}`, 400);
  }
  for (const name of ["operationId", "organizationId", "workspaceId", "repositoryId", "sessionId", "deviceId", "membershipId", "deviceRepositoryLocationId"] as const) assertUuid(input[name], name);
  for (const name of ["goalId", "goalVersionId", "goalRepoBindingId", "providerThreadBindingId", "providerAttestationId"] as const) if (input[name] !== undefined) assertUuid(input[name] as string, name);
  const zeroToOne = isZeroToOneRequest(input);
  if (input.linkReadyIntent !== undefined
    && (input.linkReadyIntent !== true || !zeroToOne || input.goalContractSchemaVersion !== 2)) {
    fail("GENESIS_REQUEST_INVALID", "linkReadyIntent requires an explicit initial Goal V2 admission", 400);
  }
  if (!zeroToOne && hasAnyExistingChainField(input)) {
    if (!input.goalId || !input.goalVersionId || input.goalVersion === undefined || !input.goalContractDigest || !input.goalRepoBindingId) fail("GENESIS_REQUEST_INVALID", "existing Goal, GoalVersion, and GoalRepoBinding identifiers must be supplied together", 400);
  }
  if (zeroToOne) {
    assertText(input.goalRef as string, "goalRef", 256);
    if (!input.goalContractPayload || input.goalContractSchemaVersion === undefined) fail("GENESIS_REQUEST_INVALID", "zero-to-one Genesis requires a Goal contract payload and schema version", 400);
    try {
      const goalContractPayload = parseGoalContractPayloadByVersion(input.goalContractPayload, input.goalContractSchemaVersion as number);
      // Zero-to-one Genesis creates the first GoalVersion; an explicit
      // predecessor anchor is therefore outside this admission's chain and
      // must not be persisted as an unvalidated historical reference.
      if (predecessorAnchorFromVerificationPolicy(goalContractPayload.verificationPolicy)) {
        fail("GENESIS_PREDECESSOR_NOT_ALLOWED", "zero-to-one Genesis cannot declare a predecessor GoalVersion", 409);
      }
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      fail("GENESIS_REQUEST_INVALID", "goalContractPayload is invalid", 400);
    }
    if (!Number.isInteger(input.goalContractSchemaVersion) || input.goalContractSchemaVersion < 1) fail("GENESIS_REQUEST_INVALID", "goalContractSchemaVersion must be positive", 400);
    if (input.goalContractDigest !== undefined) assertDigest(input.goalContractDigest, "goalContractDigest");
    if (typeof input.deviceKeySignature !== "string" || !/^[A-Za-z0-9_-]{80,128}$/.test(input.deviceKeySignature)) fail("GENESIS_REQUEST_INVALID", "zero-to-one Genesis requires a device signature", 400);
    const proofDigest = createHash("sha256").update(canonicalGenesisDeviceProofBytes(input)).digest("hex");
    if (input.deviceProofDigest !== proofDigest) fail("INVALID_DEVICE_PROOF", "device proof digest does not match the canonical Genesis request", 401);
  } else {
    if (input.deviceKeySignature !== undefined) fail("GENESIS_REQUEST_INVALID", "deviceKeySignature is only valid for zero-to-one Genesis", 400);
    if (input.goalRef !== undefined || input.goalContractPayload !== undefined || input.goalContractSchemaVersion !== undefined) fail("GENESIS_REQUEST_INVALID", "zero-to-one Goal fields are not valid with an existing Goal chain", 400);
    assertDigest(input.goalContractDigest as string, "goalContractDigest");
  }
  if (input.goalContractPayload !== undefined && input.goalContractSchemaVersion === undefined) fail("GENESIS_REQUEST_INVALID", "goalContractSchemaVersion is required with goalContractPayload", 400);
  if (input.goalContractSchemaVersion !== undefined && (!Number.isInteger(input.goalContractSchemaVersion) || input.goalContractSchemaVersion < 1)) fail("GENESIS_REQUEST_INVALID", "goalContractSchemaVersion must be positive", 400);
  assertDigest(input.inheritedStatusDigest, "inheritedStatusDigest");
  assertDigest(input.deviceRepositoryPathDigest, "deviceRepositoryPathDigest");
  assertProofGroup(input);
  if (input.requestDigest !== undefined) assertDigest(input.requestDigest, "requestDigest");
  if (!zeroToOne && (!Number.isInteger(input.goalVersion) || (input.goalVersion as number) < 1)) fail("GENESIS_REQUEST_INVALID", "goalVersion must be positive", 400);
  if (!Number.isInteger(input.expectedAuthorityRevision) || input.expectedAuthorityRevision < 1) fail("GENESIS_REQUEST_INVALID", "expectedAuthorityRevision must be positive", 400);
  if (!Number.isInteger(input.deviceRepositoryLocationRevision) || input.deviceRepositoryLocationRevision < 1) fail("GENESIS_REQUEST_INVALID", "deviceRepositoryLocationRevision must be positive", 400);
  assertText(input.canonicalRemoteIdentity, "canonicalRemoteIdentity");
  assertText(input.branch, "branch", 255);
  assertText(input.inheritedHead, "inheritedHead", 256);
  const providerFields = [input.providerGoalId, input.providerThreadId, input.providerThreadBindingId, input.providerAttestationId, input.providerEvidenceDigest];
  if (providerFields.some((value) => value !== undefined) && providerFields.some((value) => value === undefined)) fail("GENESIS_REQUEST_INVALID", "provider binding fields are required together", 400);
  if (hasProviderBinding(input)) {
    if (zeroToOne) fail("PROVIDER_ZERO_TO_ONE_UNSUPPORTED", "provider-attested zero-to-one Genesis requires an existing provider readback", 409);
    assertText(input.providerGoalId as string, "providerGoalId", 256);
    assertText(input.providerThreadId as string, "providerThreadId", 512);
    assertDigest(input.providerEvidenceDigest as string, "providerEvidenceDigest");
  }
  assertTimestamp(input.deviceRepositoryObservedAt, "deviceRepositoryObservedAt");
}

function requestMaterial(input: GenesisAdmissionRequest): Record<string, unknown> {
  const { requestDigest: _requestDigest, ...material } = input;
  return material;
}

function requestDigest(input: GenesisAdmissionRequest): string {
  return digest(requestMaterial(input));
}

function proofMaterial(input: GenesisAdmissionRequest): Record<string, unknown> {
  const { requestDigest: _requestDigest, deviceProofDigest: _deviceProofDigest, deviceKeySignature: _deviceKeySignature, ...material } = input;
  return material;
}

export function canonicalGenesisDeviceProofBytes(input: GenesisAdmissionRequest): Uint8Array {
  return new TextEncoder().encode(stableSerialize(proofMaterial(input)));
}

function payloadMaterial(row: any): Record<string, unknown> {
  const fields = [
    "guardId", "organizationId", "workspaceId", "repositoryId", "sessionId", "sessionActiveGoalRef", "deviceId", "membershipId", "actorUserId",
    "goalId", "goalVersionId", "goalVersion", "goalContractDigest", "goalRepoBindingId", "authorityRevision",
    "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest", "providerGoalId", "providerThreadId",
    "providerThreadBindingId", "providerAttestationId", "providerEvidenceDigest", "deviceRepositoryLocationId",
    "deviceRepositoryLocationRevision", "deviceRepositoryPathDigest", "deviceRepositoryObservedAt", "proofRequestId",
    "proofNonce", "proofIssuedAt", "deviceProofDigest", "operationId", "requestDigest", "status",
  ];
  return Object.fromEntries(fields.map(field => [field, row[field] instanceof Date ? row[field].toISOString() : row[field]]));
}

function payloadDigest(row: any): string {
  return digest(payloadMaterial(row));
}

function auditMetadata(row: any): Record<string, string | null> {
  return {
    providerEvidenceDigest: row.providerEvidenceDigest ?? null,
    proofRequestId: row.proofRequestId ?? null,
    proofNonce: row.proofNonce ?? null,
  };
}

function auditDigest(row: any, payload: string, metadata: Record<string, string | null>): string {
  return digest({
    version: 1,
    action: "GENESIS_ADMITTED",
    genesisId: row.id,
    guardId: row.guardId,
    operationId: row.operationId,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    actorUserId: row.actorUserId,
    requestDigest: row.requestDigest,
    payloadDigest: payload,
    resultDigest: row.resultDigest,
    metadata,
  });
}

async function lockAuthorityRows(tx: Tx, actorUserId: string, request: GenesisAdmissionRequest): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${actorUserId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${request.sessionId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${request.deviceId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "LogicalRepository" WHERE "id" = ${request.repositoryId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "MembershipRepositoryAssignment" WHERE "membershipId" = ${request.membershipId}::uuid AND "repositoryId" = ${request.repositoryId}::uuid FOR UPDATE`;
  if (!isZeroToOneRequest(request)) {
    await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${request.goalId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "GoalVersion" WHERE "id" = ${request.goalVersionId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${request.goalRepoBindingId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
  }
  if (hasProviderBinding(request)) {
    await tx.$queryRaw`SELECT "id" FROM "ProviderThreadBinding" WHERE "id" = ${request.providerThreadBindingId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "ProviderGoalBindingAttestation" WHERE "id" = ${request.providerAttestationId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
  }
  await tx.$queryRaw`SELECT "id" FROM "DeviceRepositoryLocation" WHERE "id" = ${request.deviceRepositoryLocationId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
  if (hasProviderBinding(request)) await tx.$queryRaw`SELECT "id" FROM "ProviderGoalBindingAttestationNonce" WHERE "deviceId" = ${request.deviceId}::uuid AND "nonce" = ${request.proofNonce} FOR UPDATE`;
}

function resultDigest(row: any, payload: string): string {
  return digest({ genesisId: row.id, guardId: row.guardId, operationId: row.operationId, requestDigest: row.requestDigest, payloadDigest: payload });
}

function mapReadback(bootstrap: any, audit: any, created: boolean, linkReadyIntent: boolean): GenesisAdmissionReadback {
  return {
    created,
    genesisId: bootstrap.id,
    guardId: bootstrap.guardId,
    operationId: bootstrap.operationId,
    organizationId: bootstrap.organizationId,
    workspaceId: bootstrap.workspaceId,
    repositoryId: bootstrap.repositoryId,
    actorUserId: bootstrap.actorUserId,
    status: "ACTIVE",
    goalId: bootstrap.goalId,
    goalVersionId: bootstrap.goalVersionId,
    goalVersion: bootstrap.goalVersion,
    ...(linkReadyIntent ? { goalContractDigest: bootstrap.goalContractDigest } : {}),
    goalRepoBindingId: bootstrap.goalRepoBindingId,
    authorityRevision: bootstrap.authorityRevision,
    requestDigest: bootstrap.requestDigest,
    resultDigest: bootstrap.resultDigest,
    auditDigest: audit.auditDigest,
    createdAt: new Date(bootstrap.createdAt).toISOString(),
  };
}

/** Reads the unfinished provider handoff of this exact authenticated session. */
export async function readPendingProviderGenesis(prisma: PrismaClient, actorUserId: string, session: ControlSessionRecord) {
  const { projectRef, repositoryId, membershipId, currentGoalRepoBindingId } = session;
  if (!projectRef || session.activeGoalRef !== projectRef || !repositoryId || !membershipId || !currentGoalRepoBindingId) return undefined;
  return prisma.$transaction(async tx => {
    const bootstrap = await tx.genesisBootstrap.findFirst({
      where: {
        organizationId: session.organizationId, workspaceId: session.workspaceId, repositoryId,
        sessionId: session.id, deviceId: session.deviceId, membershipId, actorUserId,
        goalRepoBindingId: currentGoalRepoBindingId, authorityRevision: session.authorityRevision,
        sessionActiveGoalRef: projectRef, providerGoalId: null, providerThreadId: null, status: "ACTIVE",
        session: { status: "ACTIVE", activeGoalRef: projectRef, authorityRevision: session.authorityRevision, currentGoalRepoBindingId },
        goal: { status: "ACTIVE", codexGoalId: null, planloopGoalRef: projectRef },
        goalVersionRecord: { status: "ACTIVE", contractSchemaVersion: 2 },
      },
      include: { auditEvent: true, goalVersionRecord: true },
    });
    if (!bootstrap) return undefined;
    const payload = parseGoalContractPayloadByVersion(bootstrap.goalVersionRecord.contractPayload, 2);
    const { source, intentId, intentRevisionId } = payload.verificationPolicy;
    if (source !== ENGINEERING_INTENT_KIND || intentId !== projectRef || typeof intentRevisionId !== "string") return undefined;
    const intent = await tx.engineeringIntent.findUnique({
      where: { id: projectRef }, select: { organizationId: true, workspaceId: true, goalId: true, currentState: true, currentRevision: true },
    });
    const revision = await tx.engineeringIntentRevision.findUnique({
      where: { id: intentRevisionId }, select: { intentId: true, organizationId: true, workspaceId: true, revisionNumber: true },
    });
    if (!intent || intent.organizationId !== bootstrap.organizationId || intent.workspaceId !== bootstrap.workspaceId ||
        intent.goalId !== bootstrap.goalId || intent.currentState !== "INTENT_READY" || !revision ||
        revision.intentId !== projectRef || revision.organizationId !== bootstrap.organizationId ||
        revision.workspaceId !== bootstrap.workspaceId || revision.revisionNumber !== intent.currentRevision) return undefined;
    const audit = bootstrap.auditEvent;
    const payloadHash = payloadDigest(bootstrap);
    if (!audit || audit.action !== "GENESIS_ADMITTED" || audit.requestDigest !== bootstrap.requestDigest ||
        audit.payloadDigest !== payloadHash || resultDigest(bootstrap, payloadHash) !== bootstrap.resultDigest ||
        auditDigest(bootstrap, payloadHash, auditMetadata(bootstrap)) !== audit.auditDigest ||
        createHash("sha256").update(canonicalGoalVersionBytes(payload, 2)).digest("hex") !== bootstrap.goalContractDigest) {
      fail("GENESIS_INTEGRITY_FAILURE", "persisted Genesis authority could not be verified");
    }
    return {
      receipt: mapReadback(bootstrap, audit, false, true),
      goalContractPayload: payload,
      canonicalRemoteIdentity: bootstrap.canonicalRemoteIdentity,
      branch: bootstrap.branch,
      inheritedHead: bootstrap.inheritedHead,
      inheritedStatusDigest: bootstrap.inheritedStatusDigest,
    };
  }, { isolationLevel: "RepeatableRead" });
}

async function replayIfExact(tx: Tx, actorUserId: string, request: GenesisAdmissionRequest, digestValue: string, existingGuard: any | null): Promise<GenesisAdmissionReadback | null> {
  if (!existingGuard) return null;
  if (existingGuard.organizationId !== request.organizationId || existingGuard.workspaceId !== request.workspaceId || existingGuard.repositoryId !== request.repositoryId) fail("GENESIS_SCOPE_MISMATCH", "existing Genesis scope does not match the request", 403);
  const bootstrap = await tx.genesisBootstrap.findUnique({ where: { guardId: existingGuard.id } });
  const audit = bootstrap ? await tx.genesisAuditEvent.findUnique({ where: { genesisId: bootstrap.id } }) : null;
  if (!bootstrap || !audit) fail("GENESIS_INTEGRITY_FAILURE", "Genesis guard is missing its immutable bootstrap or audit record");
  if (bootstrap.actorUserId !== actorUserId || audit.actorUserId !== bootstrap.actorUserId) fail("GENESIS_ACTOR_MISMATCH", "Genesis retry actor does not match the original actor", 403);
  if (existingGuard.operationId !== request.operationId) fail("GENESIS_ALREADY_EXISTS", "an ACTIVE Genesis already exists for this workspace and repository");
  if (existingGuard.requestDigest !== digestValue || bootstrap.requestDigest !== digestValue || audit.requestDigest !== digestValue) fail("GENESIS_IDEMPOTENCY_CONFLICT", "operationId was reused with a different Genesis request");
  const payload = payloadDigest(bootstrap);
  if (payload !== audit.payloadDigest || resultDigest(bootstrap, payload) !== bootstrap.resultDigest || auditDigest(bootstrap, payload, auditMetadata(bootstrap)) !== audit.auditDigest) fail("GENESIS_INTEGRITY_FAILURE", "Genesis audit integrity verification failed");
  return mapReadback(bootstrap, audit, false, request.linkReadyIntent === true);
}

async function transact(prisma: Db, actorUserId: string, request: GenesisAdmissionRequest): Promise<GenesisAdmissionReadback> {
  const digestValue = requestDigest(request);
  if (request.requestDigest !== undefined && request.requestDigest !== digestValue) fail("GENESIS_REQUEST_DIGEST_MISMATCH", "requestDigest does not match the canonical request", 400);
  return prisma.$transaction(async (tx: Tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${request.workspaceId}::uuid AND "organizationId" = ${request.organizationId}::uuid FOR UPDATE`;
    const organization = await tx.organization.findUnique({ where: { id: request.organizationId } });
    const workspace = await tx.workspace.findUnique({ where: { id: request.workspaceId } });
    if (!organization?.active || !workspace?.active || workspace.organizationId !== request.organizationId) fail("WORKSPACE_AUTHORITY_INVALID", "organization and workspace authority must be active", 403);
    const membership = await tx.membership.findUnique({ where: { id_workspaceId: { id: request.membershipId, workspaceId: request.workspaceId } } });
    if (!membership || membership.status !== "ACTIVE" || !ADMIN_ROLES.has(membership.role) || membership.userId !== actorUserId) fail("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace administrator is required", 403);

    await tx.$queryRaw`SELECT "id" FROM "GenesisGuard" WHERE "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid AND "repositoryId" = ${request.repositoryId}::uuid FOR UPDATE`;
    const existingGuard = await tx.genesisGuard.findFirst({ where: { organizationId: request.organizationId, workspaceId: request.workspaceId, repositoryId: request.repositoryId } });
    const replay = await replayIfExact(tx, actorUserId, request, digestValue, existingGuard);
    if (replay) return replay;
    const operationGuard = await tx.genesisGuard.findUnique({ where: { operationId: request.operationId } });
    if (operationGuard) {
      if (operationGuard.organizationId !== request.organizationId || operationGuard.workspaceId !== request.workspaceId || operationGuard.repositoryId !== request.repositoryId) fail("GENESIS_OPERATION_REUSED", "operationId is already bound to another authority scope", 403);
      fail("GENESIS_IDEMPOTENCY_CONFLICT", "operationId was reused with a different Genesis request");
    }

    await lockAuthorityRows(tx, actorUserId, request);

    const zeroToOne = isZeroToOneRequest(request);
    const providerBinding = hasProviderBinding(request);
    const now = Date.now();
    const session = await tx.controlSession.findUnique({ where: { id: request.sessionId } });
    const device = await tx.device.findUnique({ where: { id: request.deviceId } });
    const repository = await tx.logicalRepository.findUnique({ where: { id: request.repositoryId } });
    const assignment = await tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId: request.membershipId, repositoryId: request.repositoryId } } });
    let goal = zeroToOne ? null : await tx.goal.findUnique({ where: { id: request.goalId } });
    let goalVersion = zeroToOne ? null : await tx.goalVersion.findUnique({ where: { id: request.goalVersionId } });
    let binding = zeroToOne ? null : await tx.goalRepoBinding.findUnique({ where: { id: request.goalRepoBindingId } });
    const thread = providerBinding ? await tx.providerThreadBinding.findUnique({ where: { id: request.providerThreadBindingId } }) : null;
    const attestation = providerBinding ? await tx.providerGoalBindingAttestation.findUnique({ where: { id: request.providerAttestationId } }) : null;
    const location = await tx.deviceRepositoryLocation.findUnique({ where: { id: request.deviceRepositoryLocationId } });
    const proofNonce = providerBinding ? await tx.providerGoalBindingAttestationNonce.findUnique({ where: { deviceId_nonce: { deviceId: request.deviceId, nonce: request.proofNonce } } }) : null;

    if (!session || session.organizationId !== request.organizationId || session.workspaceId !== request.workspaceId || session.status !== "ACTIVE" || session.deviceId !== request.deviceId || session.membershipId !== request.membershipId || session.repositoryId !== request.repositoryId || session.authorityRevision !== request.expectedAuthorityRevision) fail("STALE_AUTHORITY_REVISION", "control session authority is stale or mismatched");
    if (zeroToOne) {
      if (session.activeGoalRef !== null || session.currentGoalRepoBindingId !== null) fail("GENESIS_ALREADY_EXISTS", "the control session already has an active Goal");
    } else if (session.activeGoalRef !== request.providerGoalId || session.currentGoalRepoBindingId !== request.goalRepoBindingId) {
      fail("STALE_AUTHORITY_REVISION", "control session authority is stale or mismatched");
    }
    if (!device || device.organizationId !== request.organizationId || device.workspaceId !== request.workspaceId || device.status !== "ACTIVE" || device.membershipId !== request.membershipId || !device.desktopLeaseExpiresAt || new Date(device.desktopLeaseExpiresAt).getTime() <= now) fail("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required");
    if (!repository || repository.organizationId !== request.organizationId || repository.workspaceId !== request.workspaceId || repository.status !== "ACTIVE" || repository.normalizedRemoteIdentity !== request.canonicalRemoteIdentity || repository.defaultBranch !== request.branch) fail("REPOSITORY_AUTHORITY_INVALID", "repository authority does not match the request", 403);
    if (!assignment) fail("REPOSITORY_ASSIGNMENT_REQUIRED", "the active membership is not assigned to the repository", 403);
    if (!location || location.organizationId !== request.organizationId || location.workspaceId !== request.workspaceId || location.membershipId !== request.membershipId || location.deviceId !== request.deviceId || location.repositoryId !== request.repositoryId || location.locationRevision !== request.deviceRepositoryLocationRevision || location.canonicalRepoPathHash !== request.deviceRepositoryPathDigest || new Date(location.observedAt).toISOString() !== new Date(request.deviceRepositoryObservedAt).toISOString() || new Date(location.observedAt).getTime() > now) fail("REPOSITORY_AUTHORITY_INVALID", "device repository location authority does not match");
    const proofIssuedAtMs = new Date(request.proofIssuedAt as string).getTime();
    if (proofIssuedAtMs > now + MAX_CLOCK_SKEW_MS || now - proofIssuedAtMs > MAX_CLOCK_SKEW_MS) fail("STALE_DEVICE_PROOF", "device proof is outside the bounded clock window", 401);
    if (new Date(request.deviceRepositoryObservedAt).getTime() > proofIssuedAtMs) fail("REPOSITORY_AUTHORITY_INVALID", "repository location observation is newer than its device proof");
    if (zeroToOne) {
      try {
        const signature = Buffer.from(request.deviceKeySignature as string, "base64url");
        const publicKey = createPublicKey(device.publicKeyPem);
        if (publicKey.asymmetricKeyType !== "ed25519" || signature.length !== 64 || signature.toString("base64url") !== request.deviceKeySignature || !verifySignature(null, Buffer.from(canonicalGenesisDeviceProofBytes(request)), publicKey, signature)) fail("INVALID_DEVICE_PROOF", "device proof signature is invalid", 401);
      } catch (error) {
        if (error instanceof CloudDomainError) throw error;
        fail("INVALID_DEVICE_PROOF", "device proof signature is invalid", 401);
      }
    }

    if (!zeroToOne) {
      if (!goal || goal.organizationId !== request.organizationId || goal.workspaceId !== request.workspaceId || goal.status !== "ACTIVE" || goal.runtimeDisposition || goal.codexGoalId !== request.providerGoalId) fail("GOAL_AUTHORITY_INVALID", "an ACTIVE non-terminal Goal is required");
      if (!goalVersion || goalVersion.organizationId !== request.organizationId || goalVersion.workspaceId !== request.workspaceId || goalVersion.goalId !== request.goalId || goalVersion.version !== request.goalVersion || goalVersion.status !== "ACTIVE" || goalVersion.contractDigest !== request.goalContractDigest) fail("GOAL_VERSION_AUTHORITY_INVALID", "the requested ACTIVE GoalVersion is not current");
      if (!binding || binding.organizationId !== request.organizationId || binding.workspaceId !== request.workspaceId || binding.sessionId !== request.sessionId || binding.goalId !== request.goalId || binding.goalVersionId !== request.goalVersionId || binding.goalVersion !== request.goalVersion || binding.repositoryId !== request.repositoryId || binding.canonicalRemoteIdentity !== request.canonicalRemoteIdentity || binding.branch !== request.branch || binding.inheritedHead !== request.inheritedHead || binding.inheritedStatusDigest !== request.inheritedStatusDigest || binding.authorityRevision !== request.expectedAuthorityRevision || binding.legacyActiveGoalRef !== request.providerGoalId) fail("STALE_AUTHORITY_REVISION", "Goal repository binding authority is stale or mismatched");
      if (!providerBinding || !thread || thread.organizationId !== request.organizationId || thread.workspaceId !== request.workspaceId || thread.goalId !== request.goalId || thread.providerGoalId !== request.providerGoalId || thread.providerThreadId !== request.providerThreadId || !thread.reusable || thread.terminalDisposition || thread.terminalAt) fail("PROVIDER_THREAD_NOT_REUSABLE", "the provider thread is not an active reusable binding");
      if (!attestation || attestation.organizationId !== request.organizationId || attestation.workspaceId !== request.workspaceId || attestation.goalId !== request.goalId || attestation.goalRepoBindingId !== request.goalRepoBindingId || attestation.providerThreadBindingId !== request.providerThreadBindingId || attestation.sessionId !== request.sessionId || attestation.deviceId !== request.deviceId || attestation.membershipId !== request.membershipId || attestation.repositoryId !== request.repositoryId || attestation.goalVersionId !== request.goalVersionId || attestation.goalVersion !== request.goalVersion || attestation.goalContractDigest !== request.goalContractDigest || attestation.providerGoalId !== request.providerGoalId || attestation.providerThreadId !== request.providerThreadId || attestation.canonicalRemoteIdentity !== request.canonicalRemoteIdentity || attestation.branch !== request.branch || attestation.inheritedHead !== request.inheritedHead || attestation.inheritedStatusDigest !== request.inheritedStatusDigest || attestation.authorityRevision !== request.expectedAuthorityRevision || attestation.deviceRepositoryLocationId !== request.deviceRepositoryLocationId || attestation.deviceRepositoryLocationRevision !== request.deviceRepositoryLocationRevision || attestation.deviceRepositoryPathDigest !== request.deviceRepositoryPathDigest || new Date(attestation.deviceRepositoryObservedAt).toISOString() !== new Date(request.deviceRepositoryObservedAt).toISOString() || attestation.providerEvidenceDigest !== request.providerEvidenceDigest || attestation.observedState !== "ACTIVE" || attestation.provenanceKind !== "DEVICE_ATTESTED_PROVIDER_OBSERVATION" || new Date(attestation.expiresAt).getTime() <= now || attestation.proofRequestId !== request.proofRequestId || attestation.proofIssuedAt.toISOString() !== new Date(request.proofIssuedAt as string).toISOString() || attestation.deviceProofDigest !== request.deviceProofDigest) fail("PROVIDER_ATTESTATION_INVALID", "the provider attestation is missing, stale, or mismatched");
      if (!proofNonce || proofNonce.organizationId !== request.organizationId || proofNonce.workspaceId !== request.workspaceId || proofNonce.deviceId !== request.deviceId || proofNonce.sessionId !== request.sessionId || proofNonce.attestationId !== request.providerAttestationId || proofNonce.requestId !== request.proofRequestId || proofNonce.providerEvidenceDigest !== request.providerEvidenceDigest || proofNonce.proofIssuedAt.toISOString() !== new Date(request.proofIssuedAt as string).toISOString() || new Date(proofNonce.proofIssuedAt).getTime() > now + MAX_CLOCK_SKEW_MS || new Date(proofNonce.retentionExpiresAt).getTime() <= now) fail("INVALID_DEVICE_PROOF", "the durable provider proof nonce is missing, expired, or mismatched", 401);
    }

    // A NONE-state admission gets a local PlanLoop reference only. It never
    // occupies the provider-facing codexGoalId until a real provider readback
    // has been attested by the governed provider flow.
    let effectiveGoalRef = request.providerGoalId ?? request.goalRef as string;
    let effectiveAuthorityRevision = request.expectedAuthorityRevision;
    if (zeroToOne) {
      const payload = parseGoalContractPayloadByVersion(request.goalContractPayload, request.goalContractSchemaVersion as number);
      const contractSchemaVersion = request.goalContractSchemaVersion as number;
      const { source, intentId, intentRevisionId } = payload.verificationPolicy;
      if (request.linkReadyIntent && (source !== ENGINEERING_INTENT_KIND || typeof intentId !== "string"
          || typeof intentRevisionId !== "string" || intentId !== session.projectRef || intentId !== request.goalRef)) {
        fail("INTENT_GOAL_PROVENANCE_INVALID", "the confirmed Intent must be the current Desktop session work", 409);
      }
      const computedContractDigest = createHash("sha256").update(canonicalGoalVersionBytes(payload, contractSchemaVersion)).digest("hex");
      if (request.goalContractDigest !== undefined && request.goalContractDigest !== computedContractDigest) fail("GENESIS_CONTRACT_DIGEST_MISMATCH", "goalContractDigest does not match the canonical Goal contract", 400);
      const nextAuthorityRevision = request.expectedAuthorityRevision + 1;
      const createdGoal = await tx.goal.create({ data: { id: randomUUID(), organizationId: request.organizationId, workspaceId: request.workspaceId, codexGoalId: null, planloopGoalRef: effectiveGoalRef, status: "ACTIVE", createdByUserId: actorUserId } });
      const createdVersion = await tx.goalVersion.create({ data: { id: randomUUID(), organizationId: request.organizationId, workspaceId: request.workspaceId, goalId: createdGoal.id, version: 1, status: "ACTIVE", contractPayload: payload, contractDigest: computedContractDigest, contractSchemaVersion, createdByUserId: actorUserId } });
      const createdBinding = await tx.goalRepoBinding.create({ data: { id: randomUUID(), organizationId: request.organizationId, workspaceId: request.workspaceId, sessionId: request.sessionId, goalId: createdGoal.id, goalVersionId: createdVersion.id, goalVersion: 1, legacyActiveGoalRef: effectiveGoalRef, repositoryId: request.repositoryId, canonicalRemoteIdentity: request.canonicalRemoteIdentity, branch: request.branch, inheritedHead: request.inheritedHead, inheritedStatusDigest: request.inheritedStatusDigest, authorityRevision: nextAuthorityRevision, boundByUserId: actorUserId } });
      await tx.controlSession.update({ where: { id: request.sessionId }, data: { activeGoalRef: effectiveGoalRef, currentGoalRepoBindingId: createdBinding.id, currentGoalRepoBindingOrganizationId: request.organizationId, currentGoalRepoBindingWorkspaceId: request.workspaceId, repositoryId: request.repositoryId, authorityRevision: nextAuthorityRevision } });
      if (request.linkReadyIntent && typeof intentId === "string" && typeof intentRevisionId === "string") {
        await linkEngineeringIntentGoalInTransaction(tx, actorUserId, {
          organizationId: request.organizationId, workspaceId: request.workspaceId,
          actorMembershipId: request.membershipId, intentId, goalId: createdGoal.id,
        }, { revisionId: intentRevisionId });
      }
      goal = createdGoal;
      goalVersion = createdVersion;
      binding = createdBinding;
      effectiveAuthorityRevision = nextAuthorityRevision;
    }

    const createdAt = new Date();
    const guardId = randomUUID();
    const genesisId = randomUUID();
    const base = {
      id: genesisId, guardId, organizationId: request.organizationId, workspaceId: request.workspaceId, repositoryId: request.repositoryId,
      sessionId: request.sessionId, sessionActiveGoalRef: effectiveGoalRef, deviceId: request.deviceId, membershipId: request.membershipId, actorUserId,
      goalId: goal?.id, goalVersionId: goalVersion?.id, goalVersion: goalVersion?.version, goalContractDigest: goalVersion?.contractDigest,
      goalRepoBindingId: binding?.id, authorityRevision: effectiveAuthorityRevision, canonicalRemoteIdentity: request.canonicalRemoteIdentity,
      branch: request.branch, inheritedHead: request.inheritedHead, inheritedStatusDigest: request.inheritedStatusDigest, providerGoalId: request.providerGoalId ?? null,
      providerThreadId: request.providerThreadId ?? null, providerThreadBindingId: request.providerThreadBindingId ?? null, providerAttestationId: request.providerAttestationId ?? null,
      providerEvidenceDigest: request.providerEvidenceDigest ?? null, deviceRepositoryLocationId: request.deviceRepositoryLocationId, deviceRepositoryLocationRevision: request.deviceRepositoryLocationRevision,
      deviceRepositoryPathDigest: request.deviceRepositoryPathDigest, deviceRepositoryObservedAt: new Date(request.deviceRepositoryObservedAt), proofRequestId: request.proofRequestId ?? null,
      proofNonce: request.proofNonce ?? null, proofIssuedAt: new Date(request.proofIssuedAt as string), deviceProofDigest: request.deviceProofDigest ?? null, operationId: request.operationId,
      requestDigest: digestValue, status: "ACTIVE", createdAt,
    };
    const payload = payloadDigest(base);
    const finalResultDigest = resultDigest(base, payload);
    await tx.genesisGuard.create({ data: { id: guardId, organizationId: request.organizationId, workspaceId: request.workspaceId, repositoryId: request.repositoryId, operationId: request.operationId, requestDigest: digestValue, createdAt } });
    const bootstrap = await tx.genesisBootstrap.create({ data: { ...base, resultDigest: finalResultDigest } });
    const metadata = auditMetadata(bootstrap);
    const audit = await tx.genesisAuditEvent.create({ data: { id: randomUUID(), genesisId, guardId, operationId: request.operationId, organizationId: request.organizationId, workspaceId: request.workspaceId, actorUserId, action: "GENESIS_ADMITTED", requestDigest: digestValue, payloadDigest: payload, auditDigest: auditDigest(bootstrap, payload, metadata), metadata, sequence: 1, previousDigest: null, createdAt } });
    return mapReadback(bootstrap, audit, true, request.linkReadyIntent === true);
  }, { isolationLevel: "Serializable" });
}

function retryable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "P2002" || code === "P2034";
}

export async function admitGenesis(prisma: PrismaClient, actorUserId: string, input: GenesisAdmissionRequest): Promise<GenesisAdmissionReadback> {
  assertUuid(actorUserId, "actorUserId");
  assertInput(input);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await transact(prisma as Db, actorUserId, input);
    } catch (error) {
      if (!retryable(error) || attempt === 2) throw error;
    }
  }
  throw new CloudDomainError("GENESIS_RETRY_EXHAUSTED", "Genesis admission could not be serialized", 409);
}

export const createGenesisBootstrap = admitGenesis;

export function canonicalGenesisRequestDigest(input: GenesisAdmissionRequest): string {
  assertInput(input);
  return requestDigest(input);
}
