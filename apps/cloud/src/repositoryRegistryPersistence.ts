import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import { recordDeviceRepositoryLocationRevision } from "./deviceRepositoryLocationRevisionPersistence.js";
import { normalizeRepositoryRemoteIdentity } from "@planloop/shared-contracts";

type Db = PrismaClient & Record<string, any>;
const REGISTRY_AUTHORITY_ROLES = ["workspace_owner", "workspace_admin"] as const;
const isRegistryAuthorityRole = (role: string): boolean => (REGISTRY_AUTHORITY_ROLES as readonly string[]).includes(role);
const normalizeAlias = (value: string): string => {
  if (typeof value !== "string") throw new CloudDomainError("INVALID_REPOSITORY_ALIAS", "repository alias is invalid", 400);
  const normalized = value.normalize("NFKC").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(normalized)) throw new CloudDomainError("INVALID_REPOSITORY_ALIAS", "repository alias is invalid", 400);
  return normalized;
};

const normalizeRemoteIdentity = (value: string): string => {
  try { return normalizeRepositoryRemoteIdentity(value); }
  catch { throw new CloudDomainError("INVALID_REPOSITORY_REMOTE", "repository remote identity is invalid", 400); }
};

const validateBranch = (value: string): string => {
  if (typeof value !== "string") throw new CloudDomainError("INVALID_REPOSITORY_BRANCH", "repository default branch is invalid", 400);
  const branch = value.trim();
  if (!/^[A-Za-z0-9._/-]{1,255}$/.test(branch) || branch.startsWith("/") || branch.endsWith("/")) throw new CloudDomainError("INVALID_REPOSITORY_BRANCH", "repository default branch is invalid", 400);
  return branch;
};

export async function upsertRepositoryRegistry(
  prisma: PrismaClient,
  input: { organizationId: string; workspaceId: string; membershipId: string; deviceId: string; repositoryId: string; canonicalAlias: string; synonyms?: string[]; canonicalRepoPathHash: string; canonicalRemoteIdentity: string; defaultBranch: string; observedAt?: Date; expectedRegistryRevision: number; expectedLocationRevision?: number; actorUserId: string },
) {
  if (typeof input.canonicalAlias !== "string" || (input.synonyms !== undefined && !Array.isArray(input.synonyms)) || (input.synonyms ?? []).some((alias) => typeof alias !== "string")) throw new CloudDomainError("INVALID_REPOSITORY_ALIAS", "repository alias is invalid", 400);
  if (!/^[a-f0-9]{64}$/i.test(input.canonicalRepoPathHash)) throw new CloudDomainError("INVALID_REPOSITORY_LOCATION", "only a SHA-256 path hash may be persisted", 400);
  if (!Number.isInteger(input.expectedRegistryRevision) || input.expectedRegistryRevision < 1) throw new CloudDomainError("INVALID_REGISTRY_REVISION", "expected registry revision is invalid", 400);
  const canonicalAlias = input.canonicalAlias.trim();
  const synonyms = (input.synonyms ?? []).map((alias) => alias.trim());
  if (input.expectedLocationRevision !== undefined && (!Number.isInteger(input.expectedLocationRevision) || input.expectedLocationRevision < 1)) throw new CloudDomainError("INVALID_LOCATION_REVISION", "expected location revision is invalid", 400);
  const remoteIdentity = normalizeRemoteIdentity(input.canonicalRemoteIdentity);
  const defaultBranch = validateBranch(input.defaultBranch);
  return (prisma as Db).$transaction(async (tx: any) => {
    await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${input.organizationId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${input.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${input.actorUserId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid ORDER BY "id" ASC FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${input.membershipId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${input.deviceId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "LogicalRepository" WHERE "id" = ${input.repositoryId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    const organization = await tx.organization.findUnique({ where: { id: input.organizationId } });
    const workspace = await tx.workspace.findUnique({ where: { id: input.workspaceId } });
    if (!organization?.active || organization.id !== input.organizationId) throw new CloudDomainError("REGISTRY_AUTHORITY_INVALID", "organization authority is not active", 403);
    if (!workspace?.active || workspace.organizationId !== input.organizationId) throw new CloudDomainError("REGISTRY_AUTHORITY_INVALID", "workspace authority is not active", 403);
    if (workspace.registryRevision !== input.expectedRegistryRevision) throw new CloudDomainError("REGISTRY_REVISION_MISMATCH", "registry revision changed", 409);
    const membership = await tx.membership.findFirst({ where: { userId: input.actorUserId, workspaceId: input.workspaceId } });
    if (!membership || membership.status !== "ACTIVE" || !isRegistryAuthorityRole(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "validated workspace authority is required", 403);
    const targetMembership = await tx.membership.findUnique({ where: { id_workspaceId: { id: input.membershipId, workspaceId: input.workspaceId } } });
    if (!targetMembership || targetMembership.status !== "ACTIVE" || targetMembership.workspaceId !== input.workspaceId) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "target repository membership is not active", 403);
    const device = await tx.device.findUnique({ where: { id: input.deviceId } });
    const repository = await tx.logicalRepository.findUnique({ where: { id: input.repositoryId } });
    if (!device || device.organizationId !== input.organizationId || device.workspaceId !== input.workspaceId || device.membershipId !== input.membershipId || device.status !== "ACTIVE") throw new CloudDomainError("REPOSITORY_ASSIGNMENT_REQUIRED", "device and repository must belong to workspace", 403);
    if (!repository || repository.organizationId !== input.organizationId || repository.workspaceId !== input.workspaceId || repository.status !== "ACTIVE") throw new CloudDomainError("REPOSITORY_ASSIGNMENT_REQUIRED", "device and repository must belong to workspace", 403);
    if (repository.normalizedRemoteIdentity && normalizeRemoteIdentity(repository.normalizedRemoteIdentity) !== remoteIdentity) throw new CloudDomainError("REPOSITORY_IDENTITY_MISMATCH", "repository remote identity does not match registry input", 409);
    if (repository.defaultBranch && repository.defaultBranch !== defaultBranch) throw new CloudDomainError("REPOSITORY_IDENTITY_MISMATCH", "repository default branch does not match registry input", 409);
    const aliases = [canonicalAlias, ...synonyms].map(normalizeAlias);
    if (new Set(aliases).size !== aliases.length) throw new CloudDomainError("REPOSITORY_ALIAS_CONFLICT", "aliases must be unique", 409);
    const existingAliases = await tx.repositoryAlias.findMany({ where: { workspaceId: input.workspaceId, normalizedAlias: { in: aliases } } });
    if (existingAliases.some((row: any) => row.repositoryId !== input.repositoryId)) throw new CloudDomainError("REPOSITORY_ALIAS_CONFLICT", "alias is already owned by another repository", 409);
    await tx.repositoryAlias.deleteMany({ where: { workspaceId: input.workspaceId, repositoryId: input.repositoryId, normalizedAlias: { notIn: aliases } } });
    await tx.repositoryAlias.updateMany({ where: { workspaceId: input.workspaceId, repositoryId: input.repositoryId, kind: "CANONICAL", normalizedAlias: { in: aliases.slice(1) } }, data: { kind: "SYNONYM" } });
    await tx.repositoryAlias.upsert({ where: { workspaceId_normalizedAlias: { workspaceId: input.workspaceId, normalizedAlias: aliases[0] } }, update: { alias: canonicalAlias, repositoryId: input.repositoryId, organizationId: input.organizationId, kind: "CANONICAL" }, create: { id: randomUUID(), organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryId: input.repositoryId, kind: "CANONICAL", alias: canonicalAlias, normalizedAlias: aliases[0] } });
    for (const [index, alias] of synonyms.map(normalizeAlias).entries()) await tx.repositoryAlias.upsert({ where: { workspaceId_normalizedAlias: { workspaceId: input.workspaceId, normalizedAlias: alias } }, update: { alias: synonyms[index], repositoryId: input.repositoryId, organizationId: input.organizationId, kind: "SYNONYM" }, create: { id: randomUUID(), organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryId: input.repositoryId, kind: "SYNONYM", alias: synonyms[index], normalizedAlias: alias } });
    await tx.logicalRepository.update({ where: { id: repository.id }, data: { normalizedRemoteIdentity: remoteIdentity, defaultBranch } });
    await tx.$queryRaw`SELECT "id" FROM "DeviceRepositoryLocation" WHERE "deviceId" = ${input.deviceId}::uuid AND "repositoryId" = ${input.repositoryId}::uuid FOR UPDATE`;
    const existingLocation = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: input.deviceId, repositoryId: input.repositoryId } } });
    if (existingLocation && (input.expectedLocationRevision === undefined || input.expectedLocationRevision !== existingLocation.locationRevision)) throw new CloudDomainError("STALE_LOCATION_REVISION", "location observation is stale", 409);
    const location = await tx.deviceRepositoryLocation.upsert({ where: { deviceId_repositoryId: { deviceId: input.deviceId, repositoryId: input.repositoryId } }, update: { organizationId: input.organizationId, workspaceId: input.workspaceId, membershipId: input.membershipId, canonicalRepoPathHash: input.canonicalRepoPathHash.toLowerCase(), observedAt: input.observedAt ?? new Date(), locationRevision: { increment: 1 } }, create: { id: randomUUID(), organizationId: input.organizationId, workspaceId: input.workspaceId, membershipId: input.membershipId, deviceId: input.deviceId, repositoryId: input.repositoryId, canonicalRepoPathHash: input.canonicalRepoPathHash.toLowerCase(), observedAt: input.observedAt ?? new Date() } });
    await recordDeviceRepositoryLocationRevision(tx, location);
    const updatedWorkspace = await tx.workspace.update({ where: { id: input.workspaceId }, data: { registryRevision: { increment: 1 } } });
    await tx.auditEvent.create({ data: { organizationId: input.organizationId, actorUserId: input.actorUserId, action: "REPOSITORY_REGISTRY_UPDATED", resourceType: "LOGICAL_REPOSITORY", resourceId: input.repositoryId, metadata: { registryRevisionBefore: workspace.registryRevision, registryRevisionAfter: updatedWorkspace.registryRevision, locationRevisionBefore: existingLocation?.locationRevision ?? null, locationRevisionAfter: location.locationRevision, canonicalAlias, synonyms, canonicalRemoteIdentity: remoteIdentity, defaultBranch } } });
    return { registryRevision: updatedWorkspace.registryRevision, repositoryId: input.repositoryId, canonicalAlias, synonyms, locationRevision: location.locationRevision };
  });
}

export async function readAssignedRepositoryRegistry(prisma: PrismaClient, input: { workspaceId: string; membershipId: string; deviceId: string }) {
  const db = prisma as Db;
  const membership = await db.membership.findFirst({ where: { id: input.membershipId, workspaceId: input.workspaceId, status: "ACTIVE" } });
  const device = await db.device.findFirst({ where: { id: input.deviceId, workspaceId: input.workspaceId, membershipId: input.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: { gt: new Date() } } });
  if (!membership || !device) throw new CloudDomainError("MEMBERSHIP_DEVICE_BINDING_INVALID", "registry read requires an active membership-bound device", 403);
  const workspace = await db.workspace.findUnique({ where: { id: input.workspaceId }, include: { organization: true } });
  if (!workspace?.active || !workspace.organization.active || workspace.organizationId !== device.organizationId) throw new CloudDomainError("REGISTRY_PROJECTION_INVALID_OR_EQUIVALENT", "registry workspace authority is invalid", 409);
  const rows = await db.deviceRepositoryLocation.findMany({ where: { workspaceId: input.workspaceId, membershipId: input.membershipId, deviceId: input.deviceId, repository: { status: "ACTIVE" } }, include: { repository: { include: { repositoryAliases: { orderBy: [{ kind: "asc" }, { normalizedAlias: "asc" }] } } } }, orderBy: [{ repositoryId: "asc" }] });
  for (const row of rows) {
    try {
      if (!/^[a-f0-9]{64}$/i.test(row.canonicalRepoPathHash) || !Number.isInteger(row.locationRevision) || row.locationRevision < 1) throw new Error("invalid location");
      if (!row.repository.normalizedRemoteIdentity || normalizeRemoteIdentity(row.repository.normalizedRemoteIdentity) !== row.repository.normalizedRemoteIdentity) throw new Error("invalid remote");
      if (!row.repository.defaultBranch || validateBranch(row.repository.defaultBranch) !== row.repository.defaultBranch) throw new Error("invalid branch");
      const aliases = row.repository.repositoryAliases;
      const canonical = aliases.filter((alias: any) => alias.kind === "CANONICAL");
      if (canonical.length !== 1) throw new Error("canonical alias count");
      const normalizedAliases = aliases.map((alias: any) => { if (normalizeAlias(alias.alias) !== alias.normalizedAlias) throw new Error("invalid alias"); return alias.normalizedAlias; });
      if (new Set(normalizedAliases).size !== normalizedAliases.length) throw new Error("ambiguous aliases");
    } catch {
      throw new CloudDomainError("REGISTRY_PROJECTION_INVALID_OR_EQUIVALENT", "assigned repository registry projection is invalid", 409);
    }
  }
  return rows;
}
