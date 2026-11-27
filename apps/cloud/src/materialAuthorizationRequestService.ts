import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import { readMaterialAuthorization } from "./materialAuthorizationService.js";

export const PENDING_MATERIAL_OPERATION_RESOURCE_TYPE = "PENDING_MATERIAL_OPERATION" as const;
export const PENDING_MATERIAL_OPERATION_ACTIONS = {
  requested: "MATERIAL_OPERATION_REQUESTED",
  approved: "MATERIAL_OPERATION_APPROVED",
  cancelled: "MATERIAL_OPERATION_CANCELLED",
} as const;

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const MAX_EVENT_TTL_MS = 5 * 60_000;
const MAX_PENDING_READ = 500;

export interface PendingMaterialOperation {
  readonly eventId: string;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly repositoryId: string;
  readonly goalId: string;
  readonly operation: string;
  readonly scopeDigest: string;
  readonly targetDigest: string;
  readonly planDigest: string;
  readonly authorityRevision: number;
  readonly targetDescription: string;
  readonly scopeDescription: string;
  readonly planDescription: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly source: "CLOUD_AUTHORITATIVE";
}

export interface CreatePendingMaterialOperationInput {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  repositoryId: string;
  goalId: string;
  operation: string;
  authorityRevision: number;
  targetDescription: string;
  scopeDescription: string;
  planDescription: string;
  actorUserId: string;
  requestedAt?: Date;
}

type AuditEventPrisma = Pick<PrismaClient, "auditEvent">;

function assertIdentifier(value: string, name: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_INVALID", name + " is invalid", 400);
  }
  return value;
}

function assertUuid(value: string, name: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_INVALID", name + " is invalid", 400);
  }
  return value.toLowerCase();
}

function assertDescription(value: string, name: string): string {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > 2048 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_INVALID", name + " is invalid", 400);
  }
  return value.trim();
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function digest(parts: readonly string[]): string {
  return sha256(JSON.stringify(parts));
}

function metadata(event: PendingMaterialOperation): Record<string, string | number> {
  return {
    version: 1,
    eventId: event.eventId,
    organizationId: event.organizationId,
    workspaceId: event.workspaceId,
    sessionId: event.sessionId,
    deviceId: event.deviceId,
    repositoryId: event.repositoryId,
    goalId: event.goalId,
    operation: event.operation,
    scopeDigest: event.scopeDigest,
    targetDigest: event.targetDigest,
    planDigest: event.planDigest,
    authorityRevision: event.authorityRevision,
    targetDescription: event.targetDescription,
    scopeDescription: event.scopeDescription,
    planDescription: event.planDescription,
    createdAt: event.createdAt,
    expiresAt: event.expiresAt,
    source: event.source,
  };
}

function parseEvent(row: { organizationId: string; resourceId: string | null; metadata: unknown; createdAt: Date }): PendingMaterialOperation {
  const value = row.metadata as Record<string, unknown>;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_CORRUPT", "pending material operation metadata is invalid", 503);
  }
  const expectedKeys = [
    "version", "eventId", "organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId",
    "goalId", "operation", "scopeDigest", "targetDigest", "planDigest", "authorityRevision",
    "targetDescription", "scopeDescription", "planDescription", "createdAt", "expiresAt", "source",
  ];
  if (Object.keys(value).sort().join("|") !== [...expectedKeys].sort().join("|")
      || value.version !== 1 || value.source !== "CLOUD_AUTHORITATIVE"
      || value.organizationId !== row.organizationId || value.eventId !== row.resourceId
      || typeof value.authorityRevision !== "number" || !Number.isSafeInteger(value.authorityRevision) || value.authorityRevision < 1
      || typeof value.operation !== "string" || typeof value.scopeDigest !== "string" || !DIGEST.test(value.scopeDigest)
      || typeof value.targetDigest !== "string" || !DIGEST.test(value.targetDigest)
      || typeof value.planDigest !== "string" || !DIGEST.test(value.planDigest)
      || typeof value.createdAt !== "string" || typeof value.expiresAt !== "string"
      || typeof value.targetDescription !== "string" || typeof value.scopeDescription !== "string" || typeof value.planDescription !== "string") {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_CORRUPT", "pending material operation fields are invalid", 503);
  }
  const createdAt = new Date(value.createdAt);
  const expiresAt = new Date(value.expiresAt);
  if (!Number.isFinite(createdAt.getTime()) || !Number.isFinite(expiresAt.getTime())
      || expiresAt.getTime() <= createdAt.getTime() || expiresAt.getTime() - createdAt.getTime() > MAX_EVENT_TTL_MS
      || row.createdAt.toISOString() !== createdAt.toISOString()) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_CORRUPT", "pending material operation time bounds are invalid", 503);
  }
  return {
    eventId: assertUuid(String(value.eventId), "eventId"),
    organizationId: assertUuid(String(value.organizationId), "organizationId"),
    workspaceId: assertUuid(String(value.workspaceId), "workspaceId"),
    sessionId: assertUuid(String(value.sessionId), "sessionId"),
    deviceId: assertUuid(String(value.deviceId), "deviceId"),
    repositoryId: assertUuid(String(value.repositoryId), "repositoryId"),
    goalId: assertUuid(String(value.goalId), "goalId"),
    operation: assertIdentifier(String(value.operation), "operation"),
    scopeDigest: String(value.scopeDigest),
    targetDigest: String(value.targetDigest),
    planDigest: String(value.planDigest),
    authorityRevision: value.authorityRevision,
    targetDescription: assertDescription(String(value.targetDescription), "targetDescription"),
    scopeDescription: assertDescription(String(value.scopeDescription), "scopeDescription"),
    planDescription: assertDescription(String(value.planDescription), "planDescription"),
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    source: "CLOUD_AUTHORITATIVE",
  };
}

export async function createPendingMaterialOperation(
  prisma: AuditEventPrisma,
  input: CreatePendingMaterialOperationInput,
): Promise<PendingMaterialOperation> {
  const createdAt = input.requestedAt ?? new Date();
  if (!Number.isFinite(createdAt.getTime())) throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_INVALID", "requestedAt is invalid", 400);
  const organizationId = assertUuid(input.organizationId, "organizationId");
  const workspaceId = assertUuid(input.workspaceId, "workspaceId");
  const sessionId = assertUuid(input.sessionId, "sessionId");
  const deviceId = assertUuid(input.deviceId, "deviceId");
  const repositoryId = assertUuid(input.repositoryId, "repositoryId");
  const goalId = assertUuid(input.goalId, "goalId");
  const operation = assertIdentifier(input.operation, "operation");
  const targetDescription = assertDescription(input.targetDescription, "targetDescription");
  const scopeDescription = assertDescription(input.scopeDescription, "scopeDescription");
  const planDescription = assertDescription(input.planDescription, "planDescription");
  const actorUserId = assertUuid(input.actorUserId, "actorUserId");
  if (!Number.isSafeInteger(input.authorityRevision) || input.authorityRevision < 1) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_INVALID", "authorityRevision is invalid", 400);
  }
  const event: PendingMaterialOperation = {
    eventId: randomUUID(),
    organizationId,
    workspaceId,
    sessionId,
    deviceId,
    repositoryId,
    goalId,
    operation,
    scopeDigest: digest([goalId, operation, scopeDescription, String(input.authorityRevision)]),
    targetDigest: digest([repositoryId, targetDescription]),
    planDigest: digest([operation, planDescription]),
    authorityRevision: input.authorityRevision,
    targetDescription,
    scopeDescription,
    planDescription,
    createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + MAX_EVENT_TTL_MS).toISOString(),
    source: "CLOUD_AUTHORITATIVE",
  };
  const run = async (tx: any): Promise<PendingMaterialOperation> => {
    const existing = await listPendingMaterialOperations(tx, {
      organizationId,
      workspaceId,
      sessionId,
      deviceId,
      repositoryId,
      authorityRevision: input.authorityRevision,
      now: createdAt,
    });
    if (existing.length > 0) {
      throw new CloudDomainError("MATERIAL_OPERATION_ALREADY_PENDING", "resolve the existing pending operation before creating another", 409);
    }
    await (tx.auditEvent as any).create({
      data: {
        organizationId,
        actorUserId,
        action: PENDING_MATERIAL_OPERATION_ACTIONS.requested,
        resourceType: PENDING_MATERIAL_OPERATION_RESOURCE_TYPE,
        resourceId: event.eventId,
        metadata: metadata(event),
        createdAt,
      },
    });
    return readPendingMaterialOperation(tx, organizationId, event.eventId);
  };
  return (prisma as any).$transaction
    ? (prisma as any).$transaction(run, { isolationLevel: "Serializable" })
    : run(prisma);
}

export async function readPendingMaterialOperation(
  prisma: AuditEventPrisma,
  organizationId: string,
  eventId: string,
): Promise<PendingMaterialOperation> {
  const rows = await (prisma.auditEvent as any).findMany({
    where: {
      organizationId: assertUuid(organizationId, "organizationId"),
      resourceType: PENDING_MATERIAL_OPERATION_RESOURCE_TYPE,
      resourceId: assertUuid(eventId, "eventId"),
      action: { in: [PENDING_MATERIAL_OPERATION_ACTIONS.requested, PENDING_MATERIAL_OPERATION_ACTIONS.approved, PENDING_MATERIAL_OPERATION_ACTIONS.cancelled] },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (!Array.isArray(rows) || rows.length === 0) throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_NOT_FOUND", "pending material operation was not found", 404);
  const requests = rows.filter((row: any) => row.action === PENDING_MATERIAL_OPERATION_ACTIONS.requested);
  if (requests.length !== 1) throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_CORRUPT", "pending material operation has multiple or missing request records", 503);
  const event = parseEvent(requests[0]);
  if (event.organizationId !== organizationId || event.eventId !== eventId) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_SCOPE_MISMATCH", "pending material operation is outside the requested scope", 404);
  }
  if (rows.some((row: any) => row.action === PENDING_MATERIAL_OPERATION_ACTIONS.cancelled)) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_NOT_PENDING", "pending material operation was cancelled", 409);
  }
  return event;
}

export async function listPendingMaterialOperations(
  prisma: AuditEventPrisma,
  input: {
    organizationId: string;
    workspaceId: string;
    sessionId: string;
    deviceId: string;
    repositoryId: string;
    authorityRevision: number;
    now?: Date;
  },
): Promise<PendingMaterialOperation[]> {
  const organizationId = assertUuid(input.organizationId, "organizationId");
  const workspaceId = assertUuid(input.workspaceId, "workspaceId");
  const sessionId = assertUuid(input.sessionId, "sessionId");
  const deviceId = assertUuid(input.deviceId, "deviceId");
  const repositoryId = assertUuid(input.repositoryId, "repositoryId");
  if (!Number.isSafeInteger(input.authorityRevision) || input.authorityRevision < 1) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_INVALID", "authorityRevision is invalid", 400);
  }
  const now = input.now ?? new Date();
  const rows = await (prisma.auditEvent as any).findMany({
    where: {
      organizationId,
      resourceType: PENDING_MATERIAL_OPERATION_RESOURCE_TYPE,
      action: PENDING_MATERIAL_OPERATION_ACTIONS.requested,
      // Filter by the live authority scope before applying the bound. A
      // workspace-wide page could otherwise hide an older request from this
      // session behind requests belonging to other sessions/devices.
      createdAt: { gt: new Date(now.getTime() - MAX_EVENT_TTL_MS) },
      AND: [
        { metadata: { path: ["workspaceId"], equals: workspaceId } },
        { metadata: { path: ["sessionId"], equals: sessionId } },
        { metadata: { path: ["deviceId"], equals: deviceId } },
        { metadata: { path: ["repositoryId"], equals: repositoryId } },
        { metadata: { path: ["authorityRevision"], equals: input.authorityRevision } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_PENDING_READ + 1,
  });
  if (!Array.isArray(rows)) throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_UNAVAILABLE", "pending material operation source is unavailable", 503);
  if (rows.length > MAX_PENDING_READ) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_UNAVAILABLE", "pending material operation scope exceeds the bounded read limit", 503);
  }
  const requestIds = rows
    .map((row: { resourceId: string | null }) => row.resourceId)
    .filter((resourceId: unknown): resourceId is string => typeof resourceId === "string");
  const terminalRows = requestIds.length === 0 ? [] : await (prisma.auditEvent as any).findMany({
    where: {
      organizationId,
      resourceType: PENDING_MATERIAL_OPERATION_RESOURCE_TYPE,
      resourceId: { in: requestIds },
      action: { in: [PENDING_MATERIAL_OPERATION_ACTIONS.approved, PENDING_MATERIAL_OPERATION_ACTIONS.cancelled] },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_PENDING_READ * 2 + 1,
  });
  if (!Array.isArray(terminalRows)) throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_UNAVAILABLE", "pending material operation status is unavailable", 503);
  if (terminalRows.length > MAX_PENDING_READ * 2) {
    throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_UNAVAILABLE", "pending material operation status exceeds the bounded read limit", 503);
  }
  const terminalActions = new Map<string, Set<string>>();
  for (const row of terminalRows) {
    if (typeof row.resourceId !== "string") continue;
    const actions = terminalActions.get(row.resourceId) ?? new Set<string>();
    actions.add(row.action);
    terminalActions.set(row.resourceId, actions);
  }
  const nowMs = now.getTime();
  const result: PendingMaterialOperation[] = [];
  for (const row of rows) {
    const event = parseEvent(row);
    const actions = terminalActions.get(event.eventId) ?? new Set<string>();
    if (actions.has(PENDING_MATERIAL_OPERATION_ACTIONS.cancelled)
        || event.workspaceId !== workspaceId
        || event.sessionId !== sessionId
        || event.deviceId !== deviceId
        || event.repositoryId !== repositoryId
        || event.authorityRevision !== input.authorityRevision
        || Date.parse(event.expiresAt) <= nowMs) continue;
    if (actions.has(PENDING_MATERIAL_OPERATION_ACTIONS.approved)) {
      try {
        const grant = await readMaterialAuthorization(prisma, organizationId, event.eventId, now);
        if (grant.status === "ACTIVE" && grant.replayPolicy === "SINGLE_USE") result.push(event);
      } catch (error) {
        if (!(error instanceof CloudDomainError) || error.code !== "MATERIAL_AUTHORIZATION_NOT_FOUND") throw error;
      }
      continue;
    }
    result.push(event);
  }
  return result;
}

export async function markPendingMaterialOperationApproved(
  prisma: AuditEventPrisma,
  input: { organizationId: string; eventId: string; actorUserId: string; approvedAt?: Date },
): Promise<void> {
  const run = async (tx: any): Promise<void> => {
    const event = await readPendingMaterialOperation(tx, input.organizationId, input.eventId);
    const existing = await (tx.auditEvent as any).findMany({
      where: {
        organizationId: event.organizationId,
        resourceType: PENDING_MATERIAL_OPERATION_RESOURCE_TYPE,
        resourceId: event.eventId,
        action: PENDING_MATERIAL_OPERATION_ACTIONS.approved,
      },
      take: 1,
    });
    if (Array.isArray(existing) && existing.length > 0) return;
    await (tx.auditEvent as any).create({
      data: {
        organizationId: event.organizationId,
        actorUserId: assertUuid(input.actorUserId, "actorUserId"),
        action: PENDING_MATERIAL_OPERATION_ACTIONS.approved,
        resourceType: PENDING_MATERIAL_OPERATION_RESOURCE_TYPE,
        resourceId: event.eventId,
        metadata: {
          version: 1,
          eventId: event.eventId,
          approvalRef: event.eventId,
          workspaceId: event.workspaceId,
          sessionId: event.sessionId,
          deviceId: event.deviceId,
          operation: event.operation,
          scopeDigest: event.scopeDigest,
          targetDigest: event.targetDigest,
          planDigest: event.planDigest,
          authorityRevision: event.authorityRevision,
          status: "APPROVED",
        },
        createdAt: input.approvedAt ?? new Date(),
      },
    });
  };
  if ((prisma as any).$transaction) {
    await (prisma as any).$transaction(run, { isolationLevel: "Serializable" });
  } else {
    await run(prisma);
  }
}

export async function markPendingMaterialOperationCancelled(
  prisma: AuditEventPrisma,
  input: { organizationId: string; eventId: string; actorUserId: string; cancelledAt?: Date },
): Promise<void> {
  const run = async (tx: any): Promise<void> => {
    const event = await readPendingMaterialOperation(tx, input.organizationId, input.eventId);
    const existing = await (tx.auditEvent as any).findMany({
      where: {
        organizationId: event.organizationId,
        resourceType: PENDING_MATERIAL_OPERATION_RESOURCE_TYPE,
        resourceId: event.eventId,
        action: { in: [PENDING_MATERIAL_OPERATION_ACTIONS.approved, PENDING_MATERIAL_OPERATION_ACTIONS.cancelled] },
      },
      take: 1,
    });
    if (Array.isArray(existing) && existing.length > 0) {
      throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_NOT_PENDING", "material operation request is no longer pending", 409);
    }
    await (tx.auditEvent as any).create({
      data: {
        organizationId: event.organizationId,
        actorUserId: assertUuid(input.actorUserId, "actorUserId"),
        action: PENDING_MATERIAL_OPERATION_ACTIONS.cancelled,
        resourceType: PENDING_MATERIAL_OPERATION_RESOURCE_TYPE,
        resourceId: event.eventId,
        metadata: {
          version: 1,
          eventId: event.eventId,
          workspaceId: event.workspaceId,
          sessionId: event.sessionId,
          deviceId: event.deviceId,
          status: "CANCELLED",
        },
        createdAt: input.cancelledAt ?? new Date(),
      },
    });
  };
  if ((prisma as any).$transaction) {
    await (prisma as any).$transaction(run, { isolationLevel: "Serializable" });
  } else {
    await run(prisma);
  }
}
