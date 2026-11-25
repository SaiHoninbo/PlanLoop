import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";

export const MATERIAL_AUTHORIZATION_RESOURCE_TYPE = "MATERIAL_AUTHORIZATION" as const;
export const MATERIAL_AUTHORIZATION_ACTIONS = {
  issued: "MATERIAL_AUTHORIZATION_ISSUED",
  consumed: "MATERIAL_AUTHORIZATION_CONSUMED",
  expired: "MATERIAL_AUTHORIZATION_EXPIRED",
  revoked: "MATERIAL_AUTHORIZATION_REVOKED",
} as const;
export const MATERIAL_AUTHORIZATION_CONTRACT_VERSION = 1 as const;
export const MATERIAL_AUTHORIZATION_OPERATIONS = [
  "PUSH", "PR", "MERGE", "RELEASE", "DEPLOY", "PRODUCTION_MUTATION", "PRODUCTION_DB_MUTATION", "SCHEMA_MIGRATION", "SECRET_ACCESS", "EXTERNAL_INFRASTRUCTURE_MUTATION", "CLOUDFLARE_TUNNEL_DNS_MUTATION", "NEW_AUTHORITY_SCOPE", "NEW_CAPABILITY_AUTHORITY", "WRITER_RECOVERY_STAGE_2", "PRIVILEGED_SYSTEM_INTEGRATION", "TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "NATIVE_ACCOUNT_ACTIVATION", "PASSWORD_CREDENTIAL_MATERIALIZATION",
] as const;
const MATERIAL_OPERATIONS = MATERIAL_AUTHORIZATION_OPERATIONS;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const DIGEST = /^[a-f0-9]{64}$/iu;

export type MaterialAuthorizationStatus = "ACTIVE" | "CONSUMED" | "EXPIRED" | "REVOKED";
export type MaterialAuthorizationReplayPolicy = "REPLAYABLE_UNTIL_CONSUMED" | "SINGLE_USE";

export interface MaterialAuthorizationGrant {
  readonly contractVersion: typeof MATERIAL_AUTHORIZATION_CONTRACT_VERSION;
  readonly organizationId: string;
  readonly approvalRef: string;
  readonly goalId: string;
  readonly operation: string;
  readonly scopeDigest: string;
  readonly targetDigest: string | null;
  readonly planDigest: string | null;
  readonly authorityRevision: number;
  readonly status: MaterialAuthorizationStatus;
  readonly approvedAt: string;
  readonly expiresAt: string | null;
  readonly replayPolicy: MaterialAuthorizationReplayPolicy;
  readonly replayCount: number;
  readonly lastReplayedAt: string | null;
  readonly consumedAt: string | null;
  readonly consumedBy: string | null;
  readonly consumptionRef: string | null;
  readonly revokedAt: string | null;
  readonly revokedBy: string | null;
  readonly revocationReason: string | null;
}

export interface IssueMaterialAuthorizationInput {
  organizationId: string;
  approvalRef?: string;
  goalId: string;
  operation: string;
  scopeDigest: string;
  targetDigest?: string | null;
  planDigest?: string | null;
  authorityRevision: number;
  approvedAt?: Date;
  expiresAt?: Date | null;
  replayPolicy?: MaterialAuthorizationReplayPolicy;
  actorUserId?: string | null;
}

export interface MaterialAuthorizationExpectation {
  organizationId: string;
  goalId: string;
  operation: string;
  scopeDigest: string;
  targetDigest: string | null;
  planDigest: string | null;
  authorityRevision: number;
}

export interface ConsumeMaterialAuthorizationInput extends MaterialAuthorizationExpectation {
  approvalRef: string;
  consumedBy: string;
  consumptionRef: string;
  actorUserId?: string | null;
  consumedAt?: Date;
}

export interface RevokeMaterialAuthorizationInput {
  organizationId: string;
  approvalRef: string;
  revokedBy: string;
  reason: string;
  actorUserId?: string | null;
  revokedAt?: Date;
}

interface AuditEventRow {
  id: string;
  organizationId: string;
  actorUserId?: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadata: unknown;
  createdAt: Date;
}

type MaterialAuthorizationPrisma = Pick<PrismaClient, "auditEvent"> & Partial<Pick<PrismaClient, "$transaction">>;
const SERIALIZABLE_TRANSACTION_MAX_ATTEMPTS = 3;

function assertId(value: string, name: string): string {
  if (typeof value !== "string" || !ID.test(value)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_INVALID", `${name} is invalid`, 400);
  return value;
}

function assertDigest(value: string, name: string): string {
  if (typeof value !== "string" || !DIGEST.test(value)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_INVALID", `${name} is invalid`, 400);
  return value.toLowerCase();
}

function optionalDigest(value: string | null | undefined, name: string): string | null {
  return value === null || value === undefined ? null : assertDigest(value, name);
}

function assertOperation(value: string): string {
  if (!(MATERIAL_OPERATIONS as readonly string[]).includes(value)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_INVALID", "operation is not a registered material operation", 400);
  return value;
}

export function isMaterialAuthorizationOperation(value: string): boolean {
  return (MATERIAL_OPERATIONS as readonly string[]).includes(value);
}

function assertText(value: string, name: string): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_INVALID", `${name} is invalid`, 400);
  return value;
}

function assertRevision(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new CloudDomainError("MATERIAL_AUTHORIZATION_INVALID", "authorityRevision is invalid", 400);
  return value;
}

function timestamp(value: Date | string, name: string): string {
  const parsed = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new CloudDomainError("MATERIAL_AUTHORIZATION_INVALID", `${name} is invalid`, 400);
  return parsed.toISOString();
}

function nullableDateTimestamp(value: Date | string | null | undefined, name: string): string | null {
  return value === null || value === undefined ? null : timestamp(value, name);
}

function nullableTimestamp(value: unknown, name: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", `${name} is invalid`, 503);
  return timestamp(value, name);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) if (!expected.has(key)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", `unknown authorization metadata field: ${key}`, 503);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", `missing authorization metadata field: ${key}`, 503);
}

function metadataRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "authorization metadata is not an object", 503);
  return value as Record<string, unknown>;
}

function grantMetadata(grant: MaterialAuthorizationGrant): Record<string, string | number | null> {
  return {
    contractVersion: grant.contractVersion,
    approvalRef: grant.approvalRef,
    goalId: grant.goalId,
    operation: grant.operation,
    scopeDigest: grant.scopeDigest,
    targetDigest: grant.targetDigest,
    planDigest: grant.planDigest,
    authorityRevision: grant.authorityRevision,
    status: grant.status,
    approvedAt: grant.approvedAt,
    expiresAt: grant.expiresAt,
    replayPolicy: grant.replayPolicy,
    replayCount: grant.replayCount,
    lastReplayedAt: grant.lastReplayedAt,
    consumedAt: grant.consumedAt,
    consumedBy: grant.consumedBy,
    consumptionRef: grant.consumptionRef,
    revokedAt: grant.revokedAt,
    revokedBy: grant.revokedBy,
    revocationReason: grant.revocationReason,
  };
}

function parseIssuedMetadata(row: AuditEventRow): MaterialAuthorizationGrant {
  const value = metadataRecord(row.metadata);
  exactKeys(value, ["contractVersion", "approvalRef", "goalId", "operation", "scopeDigest", "targetDigest", "planDigest", "authorityRevision", "status", "approvedAt", "expiresAt", "replayPolicy", "replayCount", "lastReplayedAt", "consumedAt", "consumedBy", "consumptionRef", "revokedAt", "revokedBy", "revocationReason"]);
  if (value.contractVersion !== MATERIAL_AUTHORIZATION_CONTRACT_VERSION || value.status !== "ACTIVE") throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "issued authorization metadata is not ACTIVE v1", 503);
  const organizationId = assertId(row.organizationId, "organizationId");
  const approvalRef = assertId(String(value.approvalRef), "approvalRef");
  const goalId = assertId(String(value.goalId), "goalId");
  const operation = assertOperation(String(value.operation));
  const scopeDigest = assertDigest(String(value.scopeDigest), "scopeDigest");
  const targetDigest = optionalDigest(value.targetDigest as string | null, "targetDigest");
  const planDigest = optionalDigest(value.planDigest as string | null, "planDigest");
  const authorityRevision = assertRevision(Number(value.authorityRevision));
  const approvedAt = timestamp(String(value.approvedAt), "approvedAt");
  const expiresAt = nullableTimestamp(value.expiresAt, "expiresAt");
  if (expiresAt !== null && Date.parse(expiresAt) <= Date.parse(approvedAt)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "authorization expiry precedes approval", 503);
  const replayPolicy = value.replayPolicy === "REPLAYABLE_UNTIL_CONSUMED" || value.replayPolicy === "SINGLE_USE" ? value.replayPolicy : null;
  if (!replayPolicy || !Number.isSafeInteger(value.replayCount) || Number(value.replayCount) < 0) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "replay policy is invalid", 503);
  const lastReplayedAt = nullableTimestamp(value.lastReplayedAt, "lastReplayedAt");
  if (value.consumedAt !== null || value.consumedBy !== null || value.consumptionRef !== null || value.revokedAt !== null || value.revokedBy !== null || value.revocationReason !== null) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "issued authorization contains terminal state", 503);
  return { contractVersion: 1, organizationId, approvalRef, goalId, operation, scopeDigest, targetDigest, planDigest, authorityRevision, status: "ACTIVE", approvedAt, expiresAt, replayPolicy, replayCount: Number(value.replayCount), lastReplayedAt, consumedAt: null, consumedBy: null, consumptionRef: null, revokedAt: null, revokedBy: null, revocationReason: null };
}

function expectTransitionMetadata(row: AuditEventRow, grant: MaterialAuthorizationGrant): Record<string, unknown> {
  const value = metadataRecord(row.metadata);
  exactKeys(value, ["contractVersion", "approvalRef", "goalId", "operation", "scopeDigest", "targetDigest", "planDigest", "authorityRevision", "status", "approvedAt", "expiresAt", "replayPolicy", "replayCount", "lastReplayedAt", "consumedAt", "consumedBy", "consumptionRef", "revokedAt", "revokedBy", "revocationReason"]);
  const candidate = parseIssuedMetadata({ ...row, metadata: { ...value, status: "ACTIVE", consumedAt: null, consumedBy: null, consumptionRef: null, revokedAt: null, revokedBy: null, revocationReason: null } });
  if (candidate.approvalRef !== grant.approvalRef || candidate.goalId !== grant.goalId || candidate.operation !== grant.operation || candidate.scopeDigest !== grant.scopeDigest || candidate.targetDigest !== grant.targetDigest || candidate.planDigest !== grant.planDigest || candidate.authorityRevision !== grant.authorityRevision || candidate.replayPolicy !== grant.replayPolicy || candidate.replayCount !== grant.replayCount || candidate.lastReplayedAt !== grant.lastReplayedAt) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CONFLICT", "authorization transition changes immutable scope", 409);
  return value;
}

async function readRows(prisma: MaterialAuthorizationPrisma, organizationId: string, approvalRef: string): Promise<AuditEventRow[]> {
  const rows = await (prisma.auditEvent as any).findMany({
    where: { organizationId, resourceType: MATERIAL_AUTHORIZATION_RESOURCE_TYPE, resourceId: approvalRef, action: { in: Object.values(MATERIAL_AUTHORIZATION_ACTIONS) } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (!Array.isArray(rows)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_UNAVAILABLE", "authorization ledger is unavailable", 503);
  return rows as AuditEventRow[];
}

function deriveGrant(rows: AuditEventRow[], now: Date): MaterialAuthorizationGrant {
  if (rows.length === 0) throw new CloudDomainError("MATERIAL_AUTHORIZATION_NOT_FOUND", "material authorization was not found", 404);
  const issued = rows.filter(row => row.action === MATERIAL_AUTHORIZATION_ACTIONS.issued);
  if (issued.length !== 1) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CONFLICT", "authorization ledger has multiple or missing issue records", 409);
  let grant = parseIssuedMetadata(issued[0]!);
  let terminal = false;
  for (const row of rows) {
    if (row.resourceId !== grant.approvalRef || row.organizationId !== grant.organizationId) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "authorization ledger scope is inconsistent", 503);
    if (row === issued[0]) continue;
    if (row.action === MATERIAL_AUTHORIZATION_ACTIONS.consumed) {
      if (terminal || grant.status !== "ACTIVE") throw new CloudDomainError("MATERIAL_AUTHORIZATION_REPLAY", "authorization is already terminal", 409);
      const value = expectTransitionMetadata(row, grant);
      if (value.status !== "CONSUMED") throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "consumed ledger event has the wrong status", 503);
      const consumedAt = nullableTimestamp(value.consumedAt, "consumedAt");
      const consumedBy = assertId(String(value.consumedBy), "consumedBy");
      const consumptionRef = assertId(String(value.consumptionRef), "consumptionRef");
      if (!consumedAt || Date.parse(consumedAt) < Date.parse(grant.approvedAt)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "consumedAt is invalid", 503);
      grant = { ...grant, status: "CONSUMED", consumedAt, consumedBy, consumptionRef };
      terminal = true;
    } else if (row.action === MATERIAL_AUTHORIZATION_ACTIONS.revoked) {
      if (terminal || grant.status !== "ACTIVE") throw new CloudDomainError("MATERIAL_AUTHORIZATION_REPLAY", "authorization is already terminal", 409);
      const value = expectTransitionMetadata(row, grant);
      if (value.status !== "REVOKED") throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "revoked ledger event has the wrong status", 503);
      const revokedAt = nullableTimestamp(value.revokedAt, "revokedAt");
      const revokedBy = assertId(String(value.revokedBy), "revokedBy");
      const reason = assertText(String(value.revocationReason), "revocationReason");
      if (!revokedAt || Date.parse(revokedAt) < Date.parse(grant.approvedAt)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "revokedAt is invalid", 503);
      grant = { ...grant, status: "REVOKED", revokedAt, revokedBy, revocationReason: reason };
      terminal = true;
    } else if (row.action === MATERIAL_AUTHORIZATION_ACTIONS.expired) {
      if (terminal || grant.status !== "ACTIVE") throw new CloudDomainError("MATERIAL_AUTHORIZATION_REPLAY", "authorization is already terminal", 409);
      const value = expectTransitionMetadata(row, grant);
      if (value.status !== "EXPIRED") throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "expired ledger event has the wrong status", 503);
      if (grant.expiresAt === null || now.getTime() < Date.parse(grant.expiresAt)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "authorization is not expired", 503);
      grant = { ...grant, status: "EXPIRED" };
      terminal = true;
    } else {
      throw new CloudDomainError("MATERIAL_AUTHORIZATION_CORRUPT", "unknown authorization ledger action", 503);
    }
  }
  if (grant.status === "ACTIVE" && grant.expiresAt !== null && now.getTime() >= Date.parse(grant.expiresAt)) return { ...grant, status: "EXPIRED" };
  return grant;
}

function assertExpectation(grant: MaterialAuthorizationGrant, expected: MaterialAuthorizationExpectation): void {
  if (grant.organizationId !== expected.organizationId || grant.goalId !== expected.goalId || grant.operation !== expected.operation || grant.scopeDigest !== expected.scopeDigest || grant.targetDigest !== expected.targetDigest || grant.planDigest !== expected.planDigest || grant.authorityRevision !== expected.authorityRevision) throw new CloudDomainError("MATERIAL_AUTHORIZATION_SCOPE_MISMATCH", "authorization does not match the requested exact operation", 409);
}

async function appendEvent(prisma: any, input: { organizationId: string; actorUserId?: string | null; action: string; approvalRef: string; metadata: Record<string, unknown> }): Promise<void> {
  await prisma.auditEvent.create({ data: { organizationId: input.organizationId, actorUserId: input.actorUserId ?? null, action: input.action, resourceType: MATERIAL_AUTHORIZATION_RESOURCE_TYPE, resourceId: input.approvalRef, metadata: input.metadata } });
}

async function runSerializable<T>(
  prisma: MaterialAuthorizationPrisma,
  operation: (tx: any) => Promise<T>,
): Promise<T> {
  const transaction = (prisma as any).$transaction;
  if (typeof transaction !== "function") return operation(prisma);
  for (let attempt = 0; attempt < SERIALIZABLE_TRANSACTION_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await transaction.call(prisma, operation, { isolationLevel: "Serializable" });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== "P2034") throw error;
      if (attempt === SERIALIZABLE_TRANSACTION_MAX_ATTEMPTS - 1) {
        throw new CloudDomainError("MATERIAL_AUTHORIZATION_CONCURRENT_CONFLICT", "material authorization transaction could not be serialized", 409);
      }
      await new Promise(resolve => setTimeout(resolve, 5 * (attempt + 1)));
    }
  }
  throw new CloudDomainError("MATERIAL_AUTHORIZATION_CONCURRENT_CONFLICT", "material authorization transaction could not be serialized", 409);
}

export async function readMaterialAuthorization(prisma: MaterialAuthorizationPrisma, organizationId: string, approvalRef: string, now = new Date()): Promise<MaterialAuthorizationGrant> {
  assertId(organizationId, "organizationId");
  assertId(approvalRef, "approvalRef");
  return deriveGrant(await readRows(prisma, organizationId, approvalRef), now);
}

export async function issueMaterialAuthorization(prisma: MaterialAuthorizationPrisma, input: IssueMaterialAuthorizationInput): Promise<MaterialAuthorizationGrant> {
  assertId(input.organizationId, "organizationId");
  const approvalRef = input.approvalRef ? assertId(input.approvalRef, "approvalRef") : randomUUID();
  const approvedAt = input.approvedAt ?? new Date();
  if (input.expiresAt !== null && input.expiresAt !== undefined && input.expiresAt.getTime() <= approvedAt.getTime()) throw new CloudDomainError("MATERIAL_AUTHORIZATION_INVALID", "expiresAt must be after approvedAt", 400);
  const grant: MaterialAuthorizationGrant = { contractVersion: 1, organizationId: input.organizationId, approvalRef, goalId: assertId(input.goalId, "goalId"), operation: assertOperation(input.operation), scopeDigest: assertDigest(input.scopeDigest, "scopeDigest"), targetDigest: optionalDigest(input.targetDigest, "targetDigest"), planDigest: optionalDigest(input.planDigest, "planDigest"), authorityRevision: assertRevision(input.authorityRevision), status: "ACTIVE", approvedAt: timestamp(approvedAt, "approvedAt"), expiresAt: nullableDateTimestamp(input.expiresAt, "expiresAt"), replayPolicy: input.replayPolicy ?? "REPLAYABLE_UNTIL_CONSUMED", replayCount: 0, lastReplayedAt: null, consumedAt: null, consumedBy: null, consumptionRef: null, revokedAt: null, revokedBy: null, revocationReason: null };
  if (grant.replayPolicy !== "REPLAYABLE_UNTIL_CONSUMED" && grant.replayPolicy !== "SINGLE_USE") throw new CloudDomainError("MATERIAL_AUTHORIZATION_INVALID", "replayPolicy is invalid", 400);
  const run = async (tx: any): Promise<MaterialAuthorizationGrant> => {
    const existing = await readRows(tx, grant.organizationId, grant.approvalRef);
    if (existing.length > 0) {
      const current = deriveGrant(existing, approvedAt);
      assertExpectation(current, grant);
      return current;
    }
    await appendEvent(tx, { organizationId: grant.organizationId, actorUserId: input.actorUserId, action: MATERIAL_AUTHORIZATION_ACTIONS.issued, approvalRef: grant.approvalRef, metadata: grantMetadata(grant) });
    return grant;
  };
  // Serialize the exact-scope existence check with the append. Otherwise two
  // simultaneous approval clicks can both create a first issue record.
  return runSerializable(prisma, run);
}

export async function consumeMaterialAuthorization(prisma: MaterialAuthorizationPrisma, input: ConsumeMaterialAuthorizationInput): Promise<MaterialAuthorizationGrant> {
  const run = async (tx: any): Promise<MaterialAuthorizationGrant> => {
    const current = deriveGrant(await readRows(tx, input.organizationId, input.approvalRef), input.consumedAt ?? new Date());
    assertExpectation(current, input);
    if (current.status === "CONSUMED") {
      if (current.consumedBy === input.consumedBy && current.consumptionRef === input.consumptionRef) return current;
      throw new CloudDomainError("MATERIAL_AUTHORIZATION_REPLAY", "authorization was consumed by a different identity", 409);
    }
    if (current.status !== "ACTIVE") throw new CloudDomainError("MATERIAL_AUTHORIZATION_NOT_ACTIVE", "authorization is not active", 409);
    const consumedAt = input.consumedAt ?? new Date();
    if (current.expiresAt !== null && consumedAt.getTime() >= Date.parse(current.expiresAt)) throw new CloudDomainError("MATERIAL_AUTHORIZATION_EXPIRED", "authorization has expired", 409);
    const next = { ...current, status: "CONSUMED" as const, consumedAt: timestamp(consumedAt, "consumedAt"), consumedBy: assertId(input.consumedBy, "consumedBy"), consumptionRef: assertId(input.consumptionRef, "consumptionRef") };
    await appendEvent(tx, { organizationId: current.organizationId, actorUserId: input.actorUserId, action: MATERIAL_AUTHORIZATION_ACTIONS.consumed, approvalRef: current.approvalRef, metadata: grantMetadata(next) });
    return next;
  };
  // The append-only ledger has no uniqueness constraint by design; serialize
  // the read/terminal-append pair so two consumers cannot both observe ACTIVE.
  return runSerializable(prisma, run);
}

export async function revokeMaterialAuthorization(prisma: MaterialAuthorizationPrisma, input: RevokeMaterialAuthorizationInput): Promise<MaterialAuthorizationGrant> {
  const run = async (tx: any): Promise<MaterialAuthorizationGrant> => {
    const current = await readMaterialAuthorization(tx, input.organizationId, input.approvalRef, input.revokedAt ?? new Date());
    if (current.status === "REVOKED") return current;
    if (current.status !== "ACTIVE") throw new CloudDomainError("MATERIAL_AUTHORIZATION_NOT_ACTIVE", "authorization is not active", 409);
    const revokedAt = input.revokedAt ?? new Date();
    const next = { ...current, status: "REVOKED" as const, revokedAt: timestamp(revokedAt, "revokedAt"), revokedBy: assertId(input.revokedBy, "revokedBy"), revocationReason: assertText(input.reason, "reason") };
    await appendEvent(tx, { organizationId: current.organizationId, actorUserId: input.actorUserId, action: MATERIAL_AUTHORIZATION_ACTIONS.revoked, approvalRef: current.approvalRef, metadata: grantMetadata(next) });
    return next;
  };
  return runSerializable(prisma, run);
}
