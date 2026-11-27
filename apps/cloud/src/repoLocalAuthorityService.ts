import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import { bumpGoalSemanticRevision } from "./goalBindingService.js";
import { recordDeviceRepositoryLocationRevision } from "./deviceRepositoryLocationRevisionPersistence.js";
import { issueDeviceRepoDiscoveryExchange } from "./workspaceRepoDiscoveryService.js";
import { normalizeRepositoryRemoteIdentity, type RepoLocalAuthorityBinding, type DeclaredRepositoryLocation } from "@planloop/shared-contracts";

const ALIAS = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const HASH = /^[a-f0-9]{64}$/i;
const BRANCH = /^[A-Za-z0-9._/-]{1,255}$/;

function normalizeAlias(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!ALIAS.test(normalized)) throw new CloudDomainError("INVALID_REPOSITORY_ALIAS", "repository alias is invalid", 400);
  return normalized;
}

function normalizeRemote(value: string): string {
  try { return normalizeRepositoryRemoteIdentity(value); }
  catch { throw new CloudDomainError("INVALID_REPOSITORY_REMOTE", "a credential-free normalized remote identity is required", 400); }
}

function normalizeBranch(value: string): string {
  const branch = value.trim();
  if (!BRANCH.test(branch) || branch.startsWith("/") || branch.endsWith("/")) throw new CloudDomainError("INVALID_REPOSITORY_BRANCH", "a default branch is required", 400);
  return branch;
}

function assertHash(value: string): string {
  if (!HASH.test(value)) throw new CloudDomainError("INVALID_REPOSITORY_LOCATION", "a SHA-256 path hash is required", 400);
  return value.toLowerCase();
}

function assertLease(device: any, now: number): void {
  if (!device || device.status !== "ACTIVE" || !device.desktopLeaseExpiresAt || device.desktopLeaseExpiresAt.getTime() <= now) throw new CloudDomainError("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required", 409);
}

async function lockScope(tx: any, input: { organizationId: string; workspaceId: string; membershipId: string; deviceId: string }): Promise<{ organization: any; workspace: any; membership: any; device: any }> {
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${input.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${input.workspaceId}::uuid AND "organizationId" = ${input.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${input.membershipId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${input.deviceId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid AND "membershipId" = ${input.membershipId}::uuid FOR UPDATE`;
  const organization = await tx.organization.findUnique({ where: { id: input.organizationId } });
  const workspace = await tx.workspace.findUnique({ where: { id: input.workspaceId }, include: { organization: true } });
  const membership = await tx.membership.findUnique({ where: { id_workspaceId: { id: input.membershipId, workspaceId: input.workspaceId } } });
  const device = await tx.device.findUnique({ where: { id: input.deviceId } });
  if (!organization?.active || !workspace?.active || workspace.organizationId !== input.organizationId || !workspace.organization.active) throw new CloudDomainError("WORKSPACE_AUTHORITY_INVALID", "organization/workspace authority is not active", 403);
  if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== input.workspaceId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
  if (!device || device.organizationId !== input.organizationId || device.workspaceId !== input.workspaceId || device.membershipId !== input.membershipId) throw new CloudDomainError("MEMBERSHIP_DEVICE_BINDING_INVALID", "device is not bound to the membership", 403);
  assertLease(device, Date.now());
  return { organization, workspace, membership, device };
}

export interface DeclareRepositoryInput {
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  actorUserId: string;
  logicalKey: string;
  displayName: string;
  canonicalAlias: string;
  synonyms?: string[];
  normalizedRemoteIdentity: string;
  defaultBranch: string;
  canonicalRepoPathHash: string;
  repositoryId?: string;
  expectedRegistryRevision?: number;
  expectedLocationRevision?: number;
  initialLocationOnly?: true;
  expectedCanonicalRepoPathHash?: string;
  observedAt?: Date;
}

export async function declareRepositoryForDevice(prisma: PrismaClient, input: DeclareRepositoryInput): Promise<DeclaredRepositoryLocation> {
  const canonicalAlias = normalizeAlias(input.canonicalAlias);
  let synonyms = (input.synonyms ?? []).map(normalizeAlias);
  const aliases = [canonicalAlias, ...synonyms];
  if (new Set(aliases).size !== aliases.length) throw new CloudDomainError("REPOSITORY_ALIAS_CONFLICT", "repository aliases must be unique", 409);
  const remote = normalizeRemote(input.normalizedRemoteIdentity);
  const defaultBranch = normalizeBranch(input.defaultBranch);
  const pathHash = assertHash(input.canonicalRepoPathHash);
  const previousPathHash = input.expectedCanonicalRepoPathHash;
  if ((previousPathHash !== undefined && (!input.initialLocationOnly || input.expectedLocationRevision === undefined)) ||
      (input.initialLocationOnly && (!input.repositoryId || input.expectedRegistryRevision === undefined ||
      (input.expectedLocationRevision !== undefined && previousPathHash === undefined) || synonyms.length !== 0))) {
    throw new CloudDomainError("INITIAL_REPOSITORY_LOCATION_SCOPE_INVALID", "an existing repository and its registry revision are required for an initial location", 400);
  }
  return prisma.$transaction(async tx => {
    const { workspace, device } = await lockScope(tx, input);
    if (input.expectedRegistryRevision !== undefined && input.expectedRegistryRevision !== workspace.registryRevision) throw new CloudDomainError("REGISTRY_REVISION_MISMATCH", "registry revision changed", 409);
    let repository = input.repositoryId ? await tx.logicalRepository.findUnique({ where: { id: input.repositoryId } }) : await tx.logicalRepository.findUnique({ where: { workspaceId_logicalKey: { workspaceId: input.workspaceId, logicalKey: input.logicalKey } } });
    if (repository && (repository.workspaceId !== input.workspaceId || repository.organizationId !== input.organizationId || repository.status !== "ACTIVE")) throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "repository is outside the requested workspace", 403);
    if (input.initialLocationOnly) {
      if (!repository?.normalizedRemoteIdentity || normalizeRemote(repository.normalizedRemoteIdentity) !== remote ||
          (repository.defaultBranch !== null && repository.defaultBranch !== defaultBranch) ||
          (previousPathHash !== undefined && (repository.defaultBranch !== defaultBranch || repository.normalizedRemoteIdentity !== remote))) {
        throw new CloudDomainError("REPOSITORY_IDENTITY_MISMATCH", "the local checkout must match the assigned repository", 409);
      }
      const assignment = await tx.membershipRepositoryAssignment.findUnique({
        where: { membershipId_repositoryId: { membershipId: input.membershipId, repositoryId: repository.id } },
      });
      if (!assignment || assignment.organizationId !== input.organizationId || assignment.workspaceId !== input.workspaceId) {
        throw new CloudDomainError("REPOSITORY_ASSIGNMENT_REQUIRED", "an active assignment is required for an initial repository location", 403);
      }
      const storedAliases = await tx.repositoryAlias.findMany({
        where: { workspaceId: input.workspaceId, repositoryId: repository.id },
        orderBy: [{ kind: "asc" }, { normalizedAlias: "asc" }],
      });
      const canonical = storedAliases.filter(alias => alias.kind === "CANONICAL");
      if (canonical.length !== 1 || canonical[0].normalizedAlias !== canonicalAlias || canonical[0].alias !== canonicalAlias) {
        throw new CloudDomainError("REPOSITORY_IDENTITY_MISMATCH", "the canonical repository alias changed", 409);
      }
      synonyms = storedAliases.filter(alias => alias.kind === "SYNONYM").map(alias => alias.alias);
      if (repository.normalizedRemoteIdentity !== remote || repository.defaultBranch === null) {
        repository = await tx.logicalRepository.update({ where: { id: repository.id }, data: { normalizedRemoteIdentity: remote, defaultBranch } });
      }
    } else if (!repository) {
      repository = await tx.logicalRepository.create({ data: { id: randomUUID(), organizationId: input.organizationId, workspaceId: input.workspaceId, logicalKey: input.logicalKey, displayName: input.displayName, normalizedRemoteIdentity: remote, defaultBranch, status: "ACTIVE" } });
    } else if (
      (repository.normalizedRemoteIdentity && normalizeRemote(repository.normalizedRemoteIdentity) !== remote) ||
      (repository.defaultBranch && repository.defaultBranch !== defaultBranch)
    ) {
      throw new CloudDomainError("REPOSITORY_IDENTITY_MISMATCH", "repository identity does not match the declaration", 409);
    } else if (repository.normalizedRemoteIdentity !== remote || !repository.defaultBranch) {
      repository = await tx.logicalRepository.update({ where: { id: repository.id }, data: { normalizedRemoteIdentity: remote, defaultBranch } });
    }
    if (!input.initialLocationOnly) {
      const existingAliases = await tx.repositoryAlias.findMany({ where: { workspaceId: input.workspaceId, normalizedAlias: { in: aliases } } });
      if (existingAliases.some((row: any) => row.repositoryId !== repository!.id)) throw new CloudDomainError("REPOSITORY_ALIAS_CONFLICT", "repository alias is already in use", 409);
      await tx.repositoryAlias.deleteMany({ where: { workspaceId: input.workspaceId, repositoryId: repository.id, normalizedAlias: { notIn: aliases } } });
      await tx.repositoryAlias.upsert({ where: { workspaceId_normalizedAlias: { workspaceId: input.workspaceId, normalizedAlias: canonicalAlias } }, update: { alias: canonicalAlias, repositoryId: repository.id, organizationId: input.organizationId, kind: "CANONICAL" }, create: { id: randomUUID(), organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryId: repository.id, kind: "CANONICAL", alias: canonicalAlias, normalizedAlias: canonicalAlias } });
      for (const alias of synonyms) await tx.repositoryAlias.upsert({ where: { workspaceId_normalizedAlias: { workspaceId: input.workspaceId, normalizedAlias: alias } }, update: { alias, repositoryId: repository.id, organizationId: input.organizationId, kind: "SYNONYM" }, create: { id: randomUUID(), organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryId: repository.id, kind: "SYNONYM", alias, normalizedAlias: alias } });
    }
    const existingLocation = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: input.deviceId, repositoryId: repository.id } } });
    if (existingLocation && (existingLocation.organizationId !== input.organizationId || existingLocation.workspaceId !== input.workspaceId || existingLocation.membershipId !== input.membershipId)) {
      throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "existing repository location is outside the requested membership scope", 403);
    }
    if (existingLocation && input.expectedLocationRevision !== existingLocation.locationRevision) throw new CloudDomainError("STALE_LOCATION_REVISION", "repository declaration is stale", 409);
    if (previousPathHash !== undefined && (!existingLocation
        || existingLocation.canonicalRepoPathHash !== previousPathHash || pathHash === previousPathHash)) {
      throw new CloudDomainError("STALE_REPOSITORY_LOCATION_HASH", "the declared repository location hash changed", 409);
    }
    const sessions = await tx.controlSession.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, membershipId: input.membershipId, deviceId: input.deviceId, repositoryId: repository.id, status: "ACTIVE" }, select: {
      id: true,
      organizationId: true,
      workspaceId: true,
      membershipId: true,
      deviceId: true,
      repositoryId: true,
      activeGoalRef: true,
      authorityRevision: true,
      currentGoalRepoBindingId: true,
      currentGoalRepoBindingOrganizationId: true,
      currentGoalRepoBindingWorkspaceId: true,
    } });
    if (previousPathHash !== undefined && sessions.length !== 0) {
      throw new CloudDomainError("REPOSITORY_LOCATION_IN_USE", "the path digest can only be repaired before a control session is active", 409);
    }
    const location = await tx.deviceRepositoryLocation.upsert({ where: { deviceId_repositoryId: { deviceId: input.deviceId, repositoryId: repository.id } }, update: { organizationId: input.organizationId, workspaceId: input.workspaceId, membershipId: input.membershipId, canonicalRepoPathHash: pathHash, observedAt: input.observedAt ?? new Date(), locationRevision: { increment: 1 } }, create: { id: randomUUID(), organizationId: input.organizationId, workspaceId: input.workspaceId, membershipId: input.membershipId, deviceId: input.deviceId, repositoryId: repository.id, canonicalRepoPathHash: pathHash, observedAt: input.observedAt ?? new Date() } });
    await recordDeviceRepositoryLocationRevision(tx, location);
    for (const session of sessions) {
      await tx.readonlyCapability.updateMany({ where: { sessionId: session.id, revokedAt: null }, data: { revokedAt: new Date() } });
      const nextAuthorityRevision = session.authorityRevision + 1;
      if (session.currentGoalRepoBindingId) {
        const binding = await tx.goalRepoBinding.findUnique({ where: { id: session.currentGoalRepoBindingId } });
        if (!binding
            || binding.organizationId !== session.organizationId
            || binding.workspaceId !== session.workspaceId
            || binding.sessionId !== session.id
            || binding.repositoryId !== repository.id
            || binding.legacyActiveGoalRef !== session.activeGoalRef
            || binding.authorityRevision !== session.authorityRevision
            || session.currentGoalRepoBindingOrganizationId !== session.organizationId
            || session.currentGoalRepoBindingWorkspaceId !== session.workspaceId
            || binding.canonicalRemoteIdentity !== remote
            || binding.branch !== defaultBranch) {
          throw new CloudDomainError("ATTESTATION_STALE", "the formal Goal repository binding is stale for this repository location", 409);
        }
        const goal = await tx.goal.findUnique({ where: { id: binding.goalId } });
        const version = await tx.goalVersion.findUnique({ where: { id: binding.goalVersionId } });
        if (!goal || goal.status !== "ACTIVE" || goal.organizationId !== session.organizationId
            || goal.workspaceId !== session.workspaceId || goal.codexGoalId !== binding.legacyActiveGoalRef
            || !version || version.goalId !== goal.id || version.organizationId !== session.organizationId
            || version.workspaceId !== session.workspaceId || version.version !== binding.goalVersion
            || version.status !== "ACTIVE") {
          throw new CloudDomainError("ATTESTATION_STALE", "the formal Goal or GoalVersion is no longer active", 409);
        }
        await bumpGoalSemanticRevision(tx, goal, "Repository location binding revision");
        const successorBinding = await tx.goalRepoBinding.create({ data: {
          id: randomUUID(),
          organizationId: binding.organizationId,
          workspaceId: binding.workspaceId,
          sessionId: binding.sessionId,
          goalId: binding.goalId,
          goalVersionId: binding.goalVersionId,
          goalVersion: binding.goalVersion,
          legacyActiveGoalRef: binding.legacyActiveGoalRef,
          repositoryId: binding.repositoryId,
          canonicalRemoteIdentity: binding.canonicalRemoteIdentity,
          branch: binding.branch,
          inheritedHead: binding.inheritedHead,
          inheritedStatusDigest: binding.inheritedStatusDigest,
          authorityRevision: nextAuthorityRevision,
          boundAt: new Date(),
          boundByUserId: input.actorUserId,
        } });
        const updatedSession = await tx.controlSession.update({ where: { id: session.id }, data: {
          currentGoalRepoBindingId: successorBinding.id,
          currentGoalRepoBindingOrganizationId: successorBinding.organizationId,
          currentGoalRepoBindingWorkspaceId: successorBinding.workspaceId,
          authorityRevision: nextAuthorityRevision,
        } });
        await tx.auditEvent.create({ data: {
          organizationId: session.organizationId,
          actorUserId: input.actorUserId,
          action: "GOAL_REPO_BINDING_LOCATION_REVISION_ADVANCED",
          resourceType: "GOAL_REPO_BINDING",
          resourceId: successorBinding.id,
          metadata: {
            previousBindingId: binding.id,
            sessionId: session.id,
            authorityRevisionBefore: session.authorityRevision,
            authorityRevisionAfter: updatedSession.authorityRevision,
            deviceRepositoryLocationId: location.id,
            deviceRepositoryLocationRevision: location.locationRevision,
          },
        } });
      } else {
        await tx.controlSession.update({ where: { id: session.id }, data: { authorityRevision: nextAuthorityRevision } });
      }
    }
    const updatedWorkspace = await tx.workspace.update({ where: { id: input.workspaceId }, data: { registryRevision: { increment: 1 } } });
    await tx.auditEvent.create({ data: { organizationId: input.organizationId, actorUserId: input.actorUserId, action: "DEVICE_REPOSITORY_DECLARED", resourceType: "DEVICE_REPOSITORY_LOCATION", resourceId: location.id, metadata: { repositoryId: repository.id, deviceId: input.deviceId, locationRevision: location.locationRevision, registryRevision: updatedWorkspace.registryRevision, capabilitiesRevoked: sessions.length > 0 } } });
    return { workspaceId: input.workspaceId, membershipId: input.membershipId, deviceId: input.deviceId, logicalRepositoryId: repository.id, canonicalAlias, synonyms, displayName: repository.displayName, normalizedRemoteIdentity: repository.normalizedRemoteIdentity ?? remote, defaultBranch: repository.defaultBranch ?? defaultBranch, deviceRepositoryLocationId: location.id, deviceRepositoryObservedAt: location.observedAt.toISOString(), canonicalRepoPathHash: location.canonicalRepoPathHash, locationRevision: location.locationRevision, registryRevision: updatedWorkspace.registryRevision };
  });
}

/**
 * Projects one persisted DeviceRepositoryLocation row into the strict
 * discovery contract. Keeping this as a pure projection makes it impossible
 * for the discovery route to accidentally omit the stable location identity
 * or its observation timestamp.
 */
export function projectDeclaredRepositoryLocation(row: any, registryRevision: number): DeclaredRepositoryLocation {
  const canonical = row.repository.repositoryAliases.find((a: any) => a.kind === "CANONICAL");
  if (!canonical || !row.repository.normalizedRemoteIdentity || !row.repository.defaultBranch) {
    throw new CloudDomainError("REGISTRY_PROJECTION_INVALID_OR_EQUIVALENT", "declared repository identity is incomplete", 409);
  }
  return {
    workspaceId: row.workspaceId,
    membershipId: row.membershipId,
    deviceId: row.deviceId,
    logicalRepositoryId: row.repositoryId,
    canonicalAlias: canonical.alias,
    synonyms: row.repository.repositoryAliases.filter((a: any) => a.kind === "SYNONYM").map((a: any) => a.alias),
    displayName: row.repository.displayName,
    normalizedRemoteIdentity: row.repository.normalizedRemoteIdentity,
    defaultBranch: row.repository.defaultBranch,
    deviceRepositoryLocationId: row.id,
    deviceRepositoryObservedAt: new Date(row.observedAt).toISOString(),
    canonicalRepoPathHash: row.canonicalRepoPathHash,
    locationRevision: row.locationRevision,
    registryRevision,
  };
}

export async function listDeclaredRepositories(prisma: PrismaClient, input: { workspaceId: string; membershipId: string; deviceId: string; now?: number }): Promise<{ registryRevision: number; repositories: readonly DeclaredRepositoryLocation[] }> {
  const now = input.now ?? Date.now();
  return prisma.$transaction(async tx => {
    const db = tx as any;
    const device = await db.device.findUnique({ where: { id: input.deviceId }, include: { workspace: { include: { organization: true } } } });
    if (!device || device.workspaceId !== input.workspaceId || device.membershipId !== input.membershipId || device.status !== "ACTIVE") throw new CloudDomainError("MEMBERSHIP_DEVICE_BINDING_INVALID", "device is not bound to the membership", 403);
    assertLease(device, now);
    const membership = await db.membership.findUnique({ where: { id_workspaceId: { id: input.membershipId, workspaceId: input.workspaceId } } });
    if (!membership || membership.status !== "ACTIVE" || !device.workspace.active || !device.workspace.organization.active) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
    const rows = await db.deviceRepositoryLocation.findMany({ where: { workspaceId: input.workspaceId, membershipId: input.membershipId, deviceId: input.deviceId, repository: { status: "ACTIVE" } }, include: { repository: { include: { repositoryAliases: { orderBy: [{ kind: "asc" }, { normalizedAlias: "asc" }] } } } }, orderBy: [{ repositoryId: "asc" }] });
    return { registryRevision: device.workspace.registryRevision, repositories: rows.map((row: any) => projectDeclaredRepositoryLocation(row, device.workspace.registryRevision)) };
  });
}

export async function resolveDeclaredRepositoryAlias(
  prisma: PrismaClient,
  input: { workspaceId: string; membershipId: string; deviceId: string; alias: string; now?: number },
): Promise<{ repositoryId: string; locationRevision: number; registryRevision: number; canonicalAlias: string }> {
  const alias = normalizeAlias(input.alias);
  const listed = await listDeclaredRepositories(prisma, input);
  const matches = listed.repositories.filter(repository =>
    repository.canonicalAlias.toLowerCase() === alias ||
    repository.synonyms.some(synonym => synonym.toLowerCase() === alias),
  );
  if (matches.length === 0) throw new CloudDomainError("REPOSITORY_ALIAS_NOT_FOUND", "repository alias is not declared on this device", 404);
  if (matches.length !== 1) throw new CloudDomainError("REPOSITORY_ALIAS_AMBIGUOUS", "repository alias resolves to multiple declared repositories", 409);
  const match = matches[0];
  return {
    repositoryId: match.logicalRepositoryId,
    locationRevision: match.locationRevision,
    registryRevision: match.registryRevision,
    canonicalAlias: match.canonicalAlias,
  };
}

export async function bindDeclaredRepository(prisma: PrismaClient, input: { organizationId: string; workspaceId: string; membershipId: string; deviceId: string; sessionId: string; repositoryId: string; expectedLocationRevision: number; expectedRegistryRevision: number; expectedAuthorityRevision: number; actorUserId: string; now?: number }): Promise<RepoLocalAuthorityBinding> {
  const now = input.now ?? Date.now();
  return prisma.$transaction(async tx => {
    const { workspace, device } = await lockScope(tx, input);
    if (workspace.registryRevision !== input.expectedRegistryRevision) throw new CloudDomainError("REGISTRY_REVISION_MISMATCH", "registry revision changed", 409);
    await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
    const session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
    const location = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: input.deviceId, repositoryId: input.repositoryId } }, include: { repository: { include: { repositoryAliases: true } } } });
    if (!session || session.status !== "ACTIVE" || session.organizationId !== input.organizationId || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId || session.membershipId !== input.membershipId) throw new CloudDomainError("CONTROL_SESSION_BINDING_INVALID", "session is outside the device authority", 403);
    if (session.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
    if (session.authorityRevision !== input.expectedAuthorityRevision) throw new CloudDomainError("AUTHORITY_REVISION_MISMATCH", "control session authority changed", 409);
    if (!location || location.membershipId !== input.membershipId || location.locationRevision !== input.expectedLocationRevision || location.repository.status !== "ACTIVE") throw new CloudDomainError("STALE_LOCATION_REVISION", "repository declaration is stale or unavailable", 409);
    const canonical = location.repository.repositoryAliases.find((a: any) => a.kind === "CANONICAL");
    if (!canonical || !location.repository.normalizedRemoteIdentity || !location.repository.defaultBranch) throw new CloudDomainError("REGISTRY_PROJECTION_INVALID_OR_EQUIVALENT", "repository identity is incomplete", 409);
    await tx.readonlyCapability.updateMany({ where: { sessionId: session.id, revokedAt: null }, data: { revokedAt: new Date(now) } });
    const updated = await tx.controlSession.update({ where: { id: session.id }, data: { repositoryId: location.repositoryId, authorityRevision: { increment: 1 } } });
    await tx.auditEvent.create({ data: { organizationId: input.organizationId, actorUserId: input.actorUserId, action: "DEVICE_REPOSITORY_BOUND", resourceType: "CONTROL_SESSION", resourceId: session.id, metadata: { repositoryId: location.repositoryId, locationRevision: location.locationRevision, registryRevision: workspace.registryRevision, authorityRevision: updated.authorityRevision } } });
    const issuedAt = new Date(now).toISOString();
    const expiresAt = new Date(now + 300_000).toISOString();
    return { authorityVersion: 1, authorityKind: "DEVICE_DECLARED_REPOSITORY", bindingId: randomUUID(), workspaceId: input.workspaceId, membershipId: input.membershipId, deviceId: input.deviceId, repositoryId: location.repositoryId, canonicalAlias: canonical.alias, locationRevision: location.locationRevision, registryRevision: workspace.registryRevision, authorityRevision: updated.authorityRevision, issuedAt, expiresAt };
  });
}
