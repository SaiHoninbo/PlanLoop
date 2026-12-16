import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  createApprovedDeploymentIdentityV1,
  parseDeploymentCustodyRecord,
  parseApprovedDeploymentIdentityV1,
  type ApprovedDeploymentIdentityV1,
  type DeploymentIdentityV1,
  type DeploymentTargetV1,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { DEPLOYMENT_CUSTODY_ACTION, DEPLOYMENT_CUSTODY_RESOURCE_TYPE } from "./deploymentCustodyService.js";

export const APPROVED_DEPLOYMENT_IDENTITY_ACTION = "APPROVED_DEPLOYMENT_IDENTITY_RECORDED" as const;
export const APPROVED_DEPLOYMENT_IDENTITY_RESOURCE_TYPE = "APPROVED_DEPLOYMENT_IDENTITY" as const;

function deploymentIdentityScopeResourceId(workspaceId: string, target: DeploymentTargetV1): string {
  return `planloop-deployment:${target}:${workspaceId}`;
}

type ApprovalDb = PrismaClient & Record<string, any>;

export interface RecordApprovedDeploymentIdentityInput {
  organizationId: string;
  workspaceId: string;
  approvedByUserId: string;
  identity: DeploymentIdentityV1;
  sourceCustodyRecordDigest: string;
  approvedAt?: string;
}

export interface ApprovedDeploymentIdentityStore {
  approve(input: RecordApprovedDeploymentIdentityInput): Promise<ApprovedDeploymentIdentityV1>;
  read(organizationId: string, workspaceId: string, target: DeploymentTargetV1): Promise<ApprovedDeploymentIdentityV1 | null>;
}

function domain(code: string, message: string, status = 409): CloudDomainError {
  return new CloudDomainError(code, message, status);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function dateText(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw domain("APPROVED_DEPLOYMENT_IDENTITY_CORRUPT", "approved deployment identity timestamp is invalid", 503);
  }
  return value.toISOString();
}

function identityFromRow(row: Record<string, unknown>): DeploymentIdentityV1 {
  return {
    target: row.target as DeploymentTargetV1,
    providerId: row.providerId as "RAILWAY",
    projectId: row.projectId as string,
    projectName: row.projectName as string,
    environmentId: row.environmentId as string,
    environmentName: row.environmentName as string,
    serviceId: row.serviceId as string,
    serviceName: row.serviceName as string,
    repository: row.repository as string,
    branch: row.branch as string,
    deploymentId: row.deploymentId as string,
    commitSha: row.commitSha as string,
    sourceTree: row.sourceTree as string,
  };
}

function parseApprovalRow(value: unknown): ApprovedDeploymentIdentityV1 {
  const row = object(value);
  const event = object(row.auditEvent);
  const metadata = object(event.metadata);
  if (row.schemaVersion !== 1 || metadata.schemaVersion !== 1 || !metadata.record) {
    throw domain("APPROVED_DEPLOYMENT_IDENTITY_CORRUPT", "approved deployment identity ledger entry is invalid", 503);
  }
  let stored: ApprovedDeploymentIdentityV1;
  let projected: ApprovedDeploymentIdentityV1;
  try {
    stored = parseApprovedDeploymentIdentityV1(metadata.record);
    projected = createApprovedDeploymentIdentityV1({
      approvalId: row.id as string,
      organizationId: row.organizationId as string,
      workspaceId: row.workspaceId as string,
      approvedByUserId: row.approvedByUserId as string,
      approvedAt: dateText(row.approvedAt),
      target: row.target as DeploymentTargetV1,
      identity: identityFromRow(row),
      sourceCustodyRecordDigest: row.sourceCustodyRecordDigest as string,
    });
  } catch {
    throw domain("APPROVED_DEPLOYMENT_IDENTITY_CORRUPT", "approved deployment identity projection is invalid", 503);
  }
  if (
    row.id !== event.id
    || row.auditEventId !== event.id
    || event.organizationId !== projected.organizationId
    || event.actorUserId !== projected.approvedByUserId
    || event.action !== APPROVED_DEPLOYMENT_IDENTITY_ACTION
    || event.resourceType !== APPROVED_DEPLOYMENT_IDENTITY_RESOURCE_TYPE
    || event.resourceId !== deploymentIdentityScopeResourceId(projected.workspaceId, projected.target)
    || row.target !== projected.target
    || row.identityDigest !== projected.identityDigest
    || row.recordDigest !== projected.recordDigest
    || stored.recordDigest !== projected.recordDigest
  ) {
    throw domain("APPROVED_DEPLOYMENT_IDENTITY_CORRUPT", "approved deployment identity audit binding is invalid", 503);
  }
  return projected;
}

async function serializable<T>(prisma: ApprovalDb, operation: (tx: Record<string, any>) => Promise<T>): Promise<T> {
  if (typeof prisma.$transaction !== "function") throw domain("RUNTIME_NOT_READY", "approved deployment identity persistence is unavailable", 503);
  return prisma.$transaction(operation, { isolationLevel: "Serializable" });
}

async function lockDeploymentIdentityScope(tx: Record<string, any>, organizationId: string, workspaceId: string, target: DeploymentTargetV1): Promise<void> {
  if (typeof tx.$executeRaw === "function") {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${APPROVED_DEPLOYMENT_IDENTITY_RESOURCE_TYPE}:${organizationId}:${deploymentIdentityScopeResourceId(workspaceId, target)}`}, 0))`;
  }
}

async function assertLatestCustodyInTransaction(
  tx: Record<string, any>,
  input: { organizationId: string; target: DeploymentTargetV1; serviceId: string; recordDigest: string },
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ metadata: unknown }>>`
    SELECT "metadata"
    FROM "AuditEvent"
    WHERE "organizationId" = ${input.organizationId}
      AND "action" = ${DEPLOYMENT_CUSTODY_ACTION}
      AND "resourceType" = ${DEPLOYMENT_CUSTODY_RESOURCE_TYPE}
      AND "metadata"->'record'->'targetIdentity'->>'target' = ${input.target}
      AND "metadata"->'record'->'targetIdentity'->>'serviceId' = ${input.serviceId}
    ORDER BY "createdAt" DESC, "id" DESC
    LIMIT 1
    FOR SHARE
  `;
  const metadata = object(rows[0]?.metadata);
  const rawRecord = metadata.record;
  if (metadata.schemaVersion !== 1 || !rawRecord || typeof rawRecord !== "object") {
    throw domain("DEPLOYMENT_CUSTODY_NOT_CURRENT", "the target has no latest verified custody record", 409);
  }
  let latest: ReturnType<typeof parseDeploymentCustodyRecord>;
  try { latest = parseDeploymentCustodyRecord(rawRecord); }
  catch { throw domain("DEPLOYMENT_CUSTODY_CORRUPT", "the target custody record is invalid", 503); }
  if (!latest.targetIdentity || !latest.trustEvidence || latest.recordDigest !== input.recordDigest) {
    throw domain("DEPLOYMENT_CUSTODY_NOT_CURRENT", "the approved identity must bind the latest verified target custody record", 409);
  }
}

/** Append-only approvals, independently scoped to each production Railway service. */
export class PrismaApprovedDeploymentIdentityStore implements ApprovedDeploymentIdentityStore {
  constructor(private readonly prisma: ApprovalDb) {}

  async approve(input: RecordApprovedDeploymentIdentityInput): Promise<ApprovedDeploymentIdentityV1> {
    const incoming = createApprovedDeploymentIdentityV1({
      approvalId: randomUUID(),
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      approvedByUserId: input.approvedByUserId,
      approvedAt: input.approvedAt ?? new Date().toISOString(),
      target: input.identity.target,
      identity: input.identity,
      sourceCustodyRecordDigest: input.sourceCustodyRecordDigest,
    });
    return serializable(this.prisma, async (tx) => {
      await lockDeploymentIdentityScope(tx, incoming.organizationId, incoming.workspaceId, incoming.target);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${DEPLOYMENT_CUSTODY_RESOURCE_TYPE}:target:${incoming.organizationId}:${incoming.target}:${incoming.identity.serviceId}`}, 0))`;
      await assertLatestCustodyInTransaction(tx, {
        organizationId: incoming.organizationId,
        target: incoming.target,
        serviceId: incoming.identity.serviceId,
        recordDigest: incoming.sourceCustodyRecordDigest,
      });
      const existing = await tx.approvedDeploymentIdentity.findFirst({
        where: {
          organizationId: incoming.organizationId,
          workspaceId: incoming.workspaceId,
          target: incoming.target,
          identityDigest: incoming.identityDigest,
          sourceCustodyRecordDigest: incoming.sourceCustodyRecordDigest,
        },
        include: { auditEvent: true },
      });
      if (existing) return parseApprovalRow(existing);

      await tx.auditEvent.create({
        data: {
          id: incoming.approvalId,
          organizationId: incoming.organizationId,
          actorUserId: incoming.approvedByUserId,
          action: APPROVED_DEPLOYMENT_IDENTITY_ACTION,
          resourceType: APPROVED_DEPLOYMENT_IDENTITY_RESOURCE_TYPE,
          resourceId: deploymentIdentityScopeResourceId(incoming.workspaceId, incoming.target),
          metadata: { schemaVersion: 1, record: incoming },
          createdAt: new Date(incoming.approvedAt),
        },
      });
      const row = await tx.approvedDeploymentIdentity.create({
        data: {
          id: incoming.approvalId,
          schemaVersion: 1,
          organizationId: incoming.organizationId,
          workspaceId: incoming.workspaceId,
          approvedByUserId: incoming.approvedByUserId,
          target: incoming.target,
          providerId: incoming.identity.providerId,
          projectId: incoming.identity.projectId,
          projectName: incoming.identity.projectName,
          environmentId: incoming.identity.environmentId,
          environmentName: incoming.identity.environmentName,
          serviceId: incoming.identity.serviceId,
          serviceName: incoming.identity.serviceName,
          repository: incoming.identity.repository,
          branch: incoming.identity.branch,
          deploymentId: incoming.identity.deploymentId,
          commitSha: incoming.identity.commitSha,
          sourceTree: incoming.identity.sourceTree!,
          identityDigest: incoming.identityDigest,
          sourceCustodyRecordDigest: incoming.sourceCustodyRecordDigest,
          recordDigest: incoming.recordDigest,
          auditEventId: incoming.approvalId,
          approvedAt: new Date(incoming.approvedAt),
        },
        include: { auditEvent: true },
      });
      return parseApprovalRow(row);
    });
  }

  async read(organizationId: string, workspaceId: string, target: DeploymentTargetV1): Promise<ApprovedDeploymentIdentityV1 | null> {
    const rows = await this.prisma.approvedDeploymentIdentity.findMany({
      where: { organizationId, workspaceId, target },
      include: { auditEvent: true },
      orderBy: [{ approvedAt: "desc" }, { id: "desc" }],
      take: 1,
    });
    return rows.length ? parseApprovalRow(rows[0]) : null;
  }
}
