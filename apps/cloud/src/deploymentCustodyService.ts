import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  createDeploymentCustodyRecord,
  parseDeploymentCustodyRecord,
  deploymentIdentityV1Digest,
  type DeploymentCustodyInput,
  type DeploymentCustodyRecord,
  type DeploymentTargetV1,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

export const DEPLOYMENT_CUSTODY_ACTION = "DEPLOYMENT_CUSTODY_RECORDED" as const;
export const DEPLOYMENT_CUSTODY_RESOURCE_TYPE = "DEPLOYMENT_CUSTODY" as const;

type DeploymentCustodyDb = PrismaClient & Record<string, any>;

export interface RecordDeploymentCustodyInput extends DeploymentCustodyInput {
  organizationId: string;
  idempotencyKey: string;
  recordedByUserId?: string | null;
  recordedAt?: string;
}

export interface DeploymentCustodyReadQuery {
  organizationId: string;
  deploymentId?: string;
  sourceCommit?: string;
}

export interface DeploymentCustodyTargetReadQuery {
  organizationId: string;
  target: DeploymentTargetV1;
  serviceId: string;
}

export interface DeploymentCustodyStore {
  record(input: RecordDeploymentCustodyInput): Promise<DeploymentCustodyRecord>;
  read(input: DeploymentCustodyReadQuery): Promise<DeploymentCustodyRecord | null>;
  readLatestTarget?(input: DeploymentCustodyTargetReadQuery): Promise<DeploymentCustodyRecord | null>;
}

function domain(code: string, message: string, status = 409): CloudDomainError {
  return new CloudDomainError(code, message, status);
}

function bounded(value: unknown, field: string, max = 256): string {
  if (typeof value !== "string") throw domain("DEPLOYMENT_CUSTODY_INVALID", `${field} must be text`, 400);
  const normalized = value.trim();
  if (!normalized || normalized.length > max || /[\u0000-\u001f\u007f]/u.test(normalized)) throw domain("DEPLOYMENT_CUSTODY_INVALID", `${field} is invalid`, 400);
  return normalized;
}

function metadataOf(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== "object" || Array.isArray(row)) return {};
  const metadata = (row as Record<string, unknown>).metadata;
  return metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {};
}

function parseLedgerRow(row: unknown): { record: DeploymentCustodyRecord; idempotencyKey: string } {
  const metadata = metadataOf(row);
  if (metadata.schemaVersion !== 1 || typeof metadata.idempotencyKey !== "string" || !metadata.record) {
    throw domain("DEPLOYMENT_CUSTODY_CORRUPT", "deployment custody ledger metadata is invalid", 503);
  }
  let record: DeploymentCustodyRecord;
  try {
    record = parseDeploymentCustodyRecord(metadata.record);
  } catch {
    throw domain("DEPLOYMENT_CUSTODY_CORRUPT", "deployment custody ledger projection is invalid", 503);
  }
  const rowOrganizationId = row && typeof row === "object" && typeof (row as Record<string, unknown>).organizationId === "string"
    ? (row as Record<string, unknown>).organizationId
    : null;
  if (rowOrganizationId !== record.organizationId) throw domain("DEPLOYMENT_CUSTODY_CORRUPT", "deployment custody organization scope is invalid", 503);
  return { record: projectCanonicalRecord(record), idempotencyKey: metadata.idempotencyKey };
}

function sameOptional(left: string | null, right: string | null): boolean {
  return left === null || right === null || left === right;
}

/**
 * A source commit/tree observed without an immutable deployment edge is not
 * canonical custody. The existing shared record remains the source of truth;
 * this projection only prevents an unbound platform observation from being
 * surfaced as source provenance.
 */
function hasAuthoritativeSourceBinding(record: DeploymentCustodyRecord): boolean {
  return Boolean(
    record.sourceCommit
      && record.sourceTree
      && record.deploymentId
      && record.environment
      // PRE-DEPLOY custody may be intentionally partial. The immutable
      // source/tree plus exact deployment scope is already a valid source
      // binding; build/image/runtime edges are appended monotonically later.
      && record.service,
  );
}

function projectCanonicalRecord(record: DeploymentCustodyRecord): DeploymentCustodyRecord {
  if (hasAuthoritativeSourceBinding(record)) return record;
  return createDeploymentCustodyRecord(record.organizationId, {
    deploymentId: record.deploymentId,
    environment: record.environment,
    service: record.service,
    sourceCommit: null,
    sourceTree: null,
    sourceDiffDigest: null,
    buildContextDigest: record.buildContextDigest,
    imageDigest: record.imageDigest,
    runtimeManifestDigest: record.runtimeManifestDigest,
  }, record.recordedAt);
}

function mergeRecord(previous: DeploymentCustodyRecord | null, incoming: DeploymentCustodyRecord): DeploymentCustodyRecord {
  if (!previous) return incoming;
  if (previous.organizationId !== incoming.organizationId || previous.deploymentId !== incoming.deploymentId || previous.environment !== incoming.environment || previous.service !== incoming.service) {
    throw domain("DEPLOYMENT_CUSTODY_IDENTITY_CONFLICT", "deployment custody immutable identity conflicts", 409);
  }
  if (!sameOptional(previous.sourceCommit, incoming.sourceCommit) || !sameOptional(previous.sourceTree, incoming.sourceTree) || !sameOptional(previous.sourceDiffDigest, incoming.sourceDiffDigest) || !sameOptional(previous.buildContextDigest, incoming.buildContextDigest) || !sameOptional(previous.imageDigest, incoming.imageDigest) || !sameOptional(previous.runtimeManifestDigest, incoming.runtimeManifestDigest)) {
    throw domain("DEPLOYMENT_CUSTODY_IDENTITY_CONFLICT", "deployment custody evidence conflicts", 409);
  }
  if (previous.targetIdentity && incoming.targetIdentity
    && deploymentIdentityV1Digest(previous.targetIdentity) !== deploymentIdentityV1Digest(incoming.targetIdentity)) {
    throw domain("DEPLOYMENT_CUSTODY_IDENTITY_CONFLICT", "deployment target identity conflicts", 409);
  }
  const targetIdentity = previous.targetIdentity ?? incoming.targetIdentity;
  const targetTrustEvidence = previous.trustEvidence ?? incoming.trustEvidence;
  return createDeploymentCustodyRecord(
    incoming.organizationId,
    {
      deploymentId: previous.deploymentId,
      environment: previous.environment,
      service: previous.service,
      sourceCommit: previous.sourceCommit ?? incoming.sourceCommit,
      sourceTree: previous.sourceTree ?? incoming.sourceTree,
      sourceDiffDigest: previous.sourceDiffDigest ?? incoming.sourceDiffDigest,
      buildContextDigest: previous.buildContextDigest ?? incoming.buildContextDigest,
      imageDigest: previous.imageDigest ?? incoming.imageDigest,
      runtimeManifestDigest: previous.runtimeManifestDigest ?? incoming.runtimeManifestDigest,
      ...(targetIdentity && targetTrustEvidence ? { targetIdentity, trustEvidence: targetTrustEvidence } : {}),
    },
    incoming.recordedAt,
  );
}

async function serializable<T>(prisma: DeploymentCustodyDb, operation: (tx: Record<string, any>) => Promise<T>): Promise<T> {
  if (typeof prisma.$transaction !== "function") throw domain("RUNTIME_NOT_READY", "deployment custody persistence is unavailable", 503);
  return prisma.$transaction(operation, { isolationLevel: "Serializable" });
}

async function lockDeployment(tx: Record<string, any>, organizationId: string, deploymentId: string): Promise<void> {
  if (typeof tx.$executeRaw === "function") {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${DEPLOYMENT_CUSTODY_RESOURCE_TYPE}:${organizationId}:${deploymentId}`}, 0))`;
  }
}

async function lockDeploymentTargetScope(tx: Record<string, any>, organizationId: string, target: DeploymentTargetV1, serviceId: string): Promise<void> {
  if (typeof tx.$executeRaw === "function") {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${DEPLOYMENT_CUSTODY_RESOURCE_TYPE}:target:${organizationId}:${target}:${serviceId}`}, 0))`;
  }
}

function rowsForQuery(rows: readonly unknown[], query: DeploymentCustodyReadQuery): DeploymentCustodyRecord | null {
  const parsed = rows.map(parseLedgerRow);
  const matching = parsed.filter(({ record }) => {
    if (record.organizationId !== query.organizationId) return false;
    if (query.deploymentId && record.deploymentId !== query.deploymentId) return false;
    if (query.sourceCommit && record.sourceCommit !== query.sourceCommit) return false;
    return true;
  });
  if (matching.length === 0) return null;
  // A source commit can legitimately be deployed more than once.  Fold only
  // revisions for the same deployment, then return the newest matching
  // deployment rather than manufacturing a cross-deployment identity.
  const byDeployment = new Map<string, DeploymentCustodyRecord[]>();
  for (const item of matching) {
    const history = byDeployment.get(item.record.deploymentId) ?? [];
    history.push(item.record);
    byDeployment.set(item.record.deploymentId, history);
  }
  const projections = [...byDeployment.values()].map(history => history.reduce<DeploymentCustodyRecord | null>((acc, record) => mergeRecord(acc, record), null)!);
  return projections.sort((left, right) => Date.parse(left.recordedAt) - Date.parse(right.recordedAt)).at(-1) ?? null;
}

/** Durable deployment custody projection backed by the existing append-only AuditEvent ledger. */
export class PrismaDeploymentCustodyStore implements DeploymentCustodyStore {
  constructor(private readonly prisma: DeploymentCustodyDb) {}

  async record(input: RecordDeploymentCustodyInput): Promise<DeploymentCustodyRecord> {
    const idempotencyKey = bounded(input.idempotencyKey, "idempotencyKey", 256);
    const incoming = projectCanonicalRecord(createDeploymentCustodyRecord(input.organizationId, input, input.recordedAt));
    return serializable(this.prisma, async (tx) => {
      await lockDeployment(tx, incoming.organizationId, incoming.deploymentId);
      if (incoming.targetIdentity) await lockDeploymentTargetScope(tx, incoming.organizationId, incoming.targetIdentity.target, incoming.targetIdentity.serviceId);
      const rows = await tx.auditEvent.findMany({
        where: { organizationId: incoming.organizationId, action: DEPLOYMENT_CUSTODY_ACTION, resourceType: DEPLOYMENT_CUSTODY_RESOURCE_TYPE, resourceId: incoming.deploymentId },
        orderBy: { createdAt: "asc" },
      });
      const existing: Array<{ record: DeploymentCustodyRecord; idempotencyKey: string }> = rows.length > 0 ? (rows as unknown[]).map(parseLedgerRow) : [];
      const previous = existing.length > 0 ? existing.reduce<DeploymentCustodyRecord | null>((acc, item) => mergeRecord(acc, item.record), null) : null;
      const idempotent = existing.find(item => item.idempotencyKey === idempotencyKey);
      if (idempotent) {
        if (idempotent.record.recordDigest !== incoming.recordDigest) throw domain("DEPLOYMENT_CUSTODY_IDEMPOTENCY_CONFLICT", "deployment custody idempotency key was reused with different evidence", 409);
        return idempotent.record;
      }
      const merged = projectCanonicalRecord(mergeRecord(previous, incoming));
      if (previous && previous.recordDigest === merged.recordDigest) return previous;
      await tx.auditEvent.create({
        data: {
          id: randomUUID(),
          organizationId: incoming.organizationId,
          actorUserId: input.recordedByUserId ?? null,
          action: DEPLOYMENT_CUSTODY_ACTION,
          resourceType: DEPLOYMENT_CUSTODY_RESOURCE_TYPE,
          resourceId: incoming.deploymentId,
          metadata: { schemaVersion: 1, idempotencyKey, record: merged },
          createdAt: new Date(merged.recordedAt),
        },
      });
      return merged;
    });
  }

  async read(input: DeploymentCustodyReadQuery): Promise<DeploymentCustodyRecord | null> {
    const organizationId = bounded(input.organizationId, "organizationId", 64).toLowerCase();
    const deploymentId = input.deploymentId === undefined ? undefined : bounded(input.deploymentId, "deploymentId");
    const sourceCommit = input.sourceCommit === undefined ? undefined : bounded(input.sourceCommit, "sourceCommit", 64).toLowerCase();
    const rows = await this.prisma.auditEvent.findMany({
      where: {
        organizationId,
        action: DEPLOYMENT_CUSTODY_ACTION,
        resourceType: DEPLOYMENT_CUSTODY_RESOURCE_TYPE,
        ...(deploymentId ? { resourceId: deploymentId } : {}),
      },
      orderBy: { createdAt: "asc" },
    });
    return rowsForQuery(rows, { organizationId, deploymentId, sourceCommit });
  }

  async readLatestTarget(input: DeploymentCustodyTargetReadQuery): Promise<DeploymentCustodyRecord | null> {
    const organizationId = bounded(input.organizationId, "organizationId", 64).toLowerCase();
    const serviceId = bounded(input.serviceId, "serviceId", 256);
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT "id", "organizationId", "metadata", "createdAt"
      FROM "AuditEvent"
      WHERE "organizationId" = ${organizationId}
        AND "action" = ${DEPLOYMENT_CUSTODY_ACTION}
        AND "resourceType" = ${DEPLOYMENT_CUSTODY_RESOURCE_TYPE}
        AND "metadata"->'record'->'targetIdentity'->>'target' = ${input.target}
        AND "metadata"->'record'->'targetIdentity'->>'serviceId' = ${serviceId}
      ORDER BY "createdAt" DESC, "id" DESC
      LIMIT 1
    `;
    if (!rows.length) return null;
    const record = parseLedgerRow(rows[0]).record;
    return record.targetIdentity?.target === input.target && record.targetIdentity.serviceId === serviceId ? record : null;
  }
}

/** Disposable store for isolated service/API tests; production uses Prisma. */
export class InMemoryDeploymentCustodyStore implements DeploymentCustodyStore {
  private readonly records: Array<{ record: DeploymentCustodyRecord; idempotencyKey: string }> = [];

  async record(input: RecordDeploymentCustodyInput): Promise<DeploymentCustodyRecord> {
    const idempotencyKey = bounded(input.idempotencyKey, "idempotencyKey", 256);
    const incoming = projectCanonicalRecord(createDeploymentCustodyRecord(input.organizationId, input, input.recordedAt));
    const history = this.records.filter(item => item.record.organizationId === incoming.organizationId && item.record.deploymentId === incoming.deploymentId);
    const previous = history.reduce<DeploymentCustodyRecord | null>((acc, item) => mergeRecord(acc, item.record), null);
    const idempotent = history.find(item => item.idempotencyKey === idempotencyKey);
    if (idempotent) {
      if (idempotent.record.recordDigest !== incoming.recordDigest) throw domain("DEPLOYMENT_CUSTODY_IDEMPOTENCY_CONFLICT", "deployment custody idempotency key was reused with different evidence", 409);
      return idempotent.record;
    }
    const merged = projectCanonicalRecord(mergeRecord(previous, incoming));
    if (previous && previous.recordDigest === merged.recordDigest) return previous;
    this.records.push({ record: merged, idempotencyKey });
    return merged;
  }

  async read(input: DeploymentCustodyReadQuery): Promise<DeploymentCustodyRecord | null> {
    const rows = this.records.filter(item => item.record.organizationId === input.organizationId && (!input.deploymentId || item.record.deploymentId === input.deploymentId) && (!input.sourceCommit || item.record.sourceCommit === input.sourceCommit));
    const byDeployment = new Map<string, DeploymentCustodyRecord[]>();
    for (const item of rows) {
      const history = byDeployment.get(item.record.deploymentId) ?? [];
      history.push(item.record);
      byDeployment.set(item.record.deploymentId, history);
    }
    const projections = [...byDeployment.values()].map(history => history.reduce<DeploymentCustodyRecord | null>((acc, record) => mergeRecord(acc, record), null)!);
    return projections.sort((left, right) => Date.parse(left.recordedAt) - Date.parse(right.recordedAt)).at(-1) ?? null;
  }

  async readLatestTarget(input: DeploymentCustodyTargetReadQuery): Promise<DeploymentCustodyRecord | null> {
    const organizationId = bounded(input.organizationId, "organizationId", 64).toLowerCase();
    const serviceId = bounded(input.serviceId, "serviceId", 256);
    return this.records
      .map(item => item.record)
      .filter(record => record.organizationId === organizationId
        && record.targetIdentity?.target === input.target
        && record.targetIdentity.serviceId === serviceId)
      .sort((left, right) => Date.parse(right.recordedAt) - Date.parse(left.recordedAt))[0] ?? null;
  }
}

export async function recordDeploymentCustody(store: DeploymentCustodyStore, input: RecordDeploymentCustodyInput): Promise<DeploymentCustodyRecord> {
  return store.record(input);
}

export async function readDeploymentCustody(store: DeploymentCustodyStore, input: DeploymentCustodyReadQuery): Promise<DeploymentCustodyRecord | null> {
  return store.read(input);
}
