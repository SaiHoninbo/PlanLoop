import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import {
  CANONICAL_NATIVE_ACCOUNT_EMAIL,
  CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG,
  NATIVE_ACCOUNT_ACTIVATION_ACTION,
  NATIVE_ACCOUNT_ACTIVATION_RESOURCE_TYPE,
  type NativeAccountActivationPersistence,
  type NativeActivationReadback,
  type NativeActivationTargetRecord,
  validateNativeActivationTarget,
} from "../nativeAccountActivationService.js";

type PrismaDb = any;

function knownCode(error: unknown): string | null {
  return typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : null;
}

function persistenceUnavailable(): CloudDomainError {
  return new CloudDomainError("HUMAN_AUTH_PERSISTENCE_UNAVAILABLE", "native activation persistence is unavailable", 503);
}

export class PrismaNativeAccountActivationStore implements NativeAccountActivationPersistence {
  private readonly prisma: PrismaDb;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma as PrismaDb;
  }

  private async serializable<T>(operation: (tx: PrismaDb) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prisma.$transaction((tx: PrismaDb) => operation(tx), { isolationLevel: "Serializable" });
      } catch (error) {
        lastError = error;
        // A concurrent winner can surface either Prisma's serializable
        // conflict or the User.emailNormalized uniqueness race. Re-read the
        // fixed target and audit on the next attempt so the winner becomes an
        // idempotent replay; unrelated conflicts still fail closed after the
        // bounded retry budget.
        if (!["P2034", "P2002"].includes(knownCode(error) ?? "") || attempt === 2) throw error;
      }
    }
    throw lastError;
  }

  private async targetRows(db: PrismaDb, input: {
    organizationId: string;
    organizationSlug: typeof CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG;
    canonicalEmail: typeof CANONICAL_NATIVE_ACCOUNT_EMAIL;
  }): Promise<NativeActivationTargetRecord[]> {
    const organizations = await db.organization.findMany({
      where: { id: input.organizationId, slug: input.organizationSlug, active: true },
      select: { id: true, slug: true, active: true },
    });
    if (organizations.length !== 1) return [];
    const organization = organizations[0];
    const workspaces = await db.workspace.findMany({
      where: { organizationId: organization.id, active: true },
      select: { id: true, organizationId: true, active: true },
      orderBy: { id: "asc" },
    });
    if (workspaces.length !== 1) return [];
    const workspace = workspaces[0];
    const memberships = await db.membership.findMany({
      where: { workspaceId: workspace.id, status: "ACTIVE", user: { active: true } },
      select: { id: true, userId: true, workspaceId: true, status: true, user: { select: { id: true, active: true, emailNormalized: true } } },
      orderBy: { id: "asc" },
    });
    const repositories = await db.logicalRepository.findMany({
      where: { organizationId: organization.id, workspaceId: workspace.id, status: "ACTIVE" },
      select: { id: true, organizationId: true, workspaceId: true, status: true },
      orderBy: { id: "asc" },
    });
    const canonicalEmailUserCount = await db.user.count({ where: { emailNormalized: input.canonicalEmail } });
    const providerBindingCount = await db.organizationIdentityProvider.count({ where: { organizationId: organization.id } });
    const rows: NativeActivationTargetRecord[] = [];
    for (const membership of memberships) {
      const [providerIdentityBindingCount, passwordCredentialCount, humanAuthChallengeCount] = await Promise.all([
        db.humanIdentityBinding.count({ where: { OR: [{ userId: membership.userId }, { emailNormalized: input.canonicalEmail }] } }),
        db.passwordCredential.count({ where: { userId: membership.userId } }),
        db.humanAuthChallenge.count({ where: { OR: [{ nativeUserId: membership.userId }, { nativeMembershipId: membership.id }] } }),
      ]);
      for (const repository of repositories) {
        rows.push({
          organizationId: organization.id,
          organizationSlug: organization.slug,
          organizationActive: organization.active,
          workspaceId: workspace.id,
          workspaceOrganizationId: workspace.organizationId,
          workspaceActive: workspace.active,
          userId: membership.user.id,
          userActive: membership.user.active,
          emailNormalized: membership.user.emailNormalized,
          membershipId: membership.id,
          membershipUserId: membership.userId,
          membershipWorkspaceId: membership.workspaceId,
          membershipStatus: membership.status,
          logicalRepositoryId: repository.id,
          logicalRepositoryOrganizationId: repository.organizationId,
          logicalRepositoryWorkspaceId: repository.workspaceId,
          logicalRepositoryStatus: repository.status,
          canonicalEmailUserCount,
          providerIdentityBindingCount,
          providerBindingCount,
          passwordCredentialCount,
          humanAuthChallengeCount,
        });
      }
    }
    return rows;
  }

  async findApprovedNativeActivationTargets(input: {
    organizationId: string;
    organizationSlug: typeof CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG;
    canonicalEmail: typeof CANONICAL_NATIVE_ACCOUNT_EMAIL;
  }): Promise<readonly NativeActivationTargetRecord[]> {
    try {
      return await this.targetRows(this.prisma, input);
    } catch (error) {
      if (["P2021", "P2022"].includes(knownCode(error) ?? "")) throw persistenceUnavailable();
      throw error;
    }
  }

  private async readback(tx: PrismaDb, target: NativeActivationTargetRecord, auditEventId: string, beforeProviderBindingCount: number, idempotentReplay: boolean): Promise<NativeActivationReadback> {
    const [organization, workspace, user, membership, repository, canonicalEmailUserCount, providerBindingCountAfter, providerIdentityBindingCount, passwordCredentialCount, humanAuthChallengeCount] = await Promise.all([
      tx.organization.findUnique({ where: { id: target.organizationId }, select: { id: true, slug: true, active: true } }),
      tx.workspace.findUnique({ where: { id: target.workspaceId }, select: { id: true, organizationId: true, active: true } }),
      tx.user.findUnique({ where: { id: target.userId }, select: { id: true, emailNormalized: true, active: true } }),
      tx.membership.findUnique({ where: { id: target.membershipId }, select: { id: true, userId: true, workspaceId: true, status: true } }),
      tx.logicalRepository.findUnique({ where: { id: target.logicalRepositoryId }, select: { id: true, organizationId: true, workspaceId: true, status: true } }),
      tx.user.count({ where: { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL } }),
      tx.organizationIdentityProvider.count({ where: { organizationId: target.organizationId } }),
      tx.humanIdentityBinding.count({ where: { OR: [{ userId: target.userId }, { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL }] } }),
      tx.passwordCredential.count({ where: { userId: target.userId } }),
      tx.humanAuthChallenge.count({ where: { OR: [{ nativeUserId: target.userId }, { nativeMembershipId: target.membershipId }] } }),
    ]);
    if (
      !organization || organization.id !== target.organizationId || organization.slug !== CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG || !organization.active
      || !workspace || workspace.organizationId !== target.organizationId || !workspace.active
      || !user || user.id !== target.userId || !user.active || user.emailNormalized !== CANONICAL_NATIVE_ACCOUNT_EMAIL || canonicalEmailUserCount !== 1
      || !membership || membership.userId !== target.userId || membership.workspaceId !== target.workspaceId || membership.status !== "ACTIVE"
      || !repository || repository.organizationId !== target.organizationId || repository.workspaceId !== target.workspaceId || repository.status !== "ACTIVE"
    ) {
      throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_READBACK_INVALID", "native activation readback does not prove the existing authority chain", 409);
    }
    return {
      status: idempotentReplay ? "ALREADY_ACTIVATED" : "ACTIVATED",
      idempotentReplay,
      organizationId: organization.id,
      workspaceId: workspace.id,
      userId: user.id,
      membershipId: membership.id,
      logicalRepositoryId: repository.id,
      emailNormalized: user.emailNormalized,
      userActive: user.active,
      membershipActive: membership.status === "ACTIVE",
      auditEventId,
      providerBindingCountBefore: beforeProviderBindingCount,
      providerBindingCountAfter,
      providerIdentityBindingCount,
      passwordCredentialCount,
      humanAuthChallengeCount,
    };
  }

  async activateNativePrincipal(input: Parameters<NativeAccountActivationPersistence["activateNativePrincipal"]>[0]): Promise<NativeActivationReadback> {
    try {
      return await this.serializable(async (tx) => {
        const rows = await this.targetRows(tx, {
          organizationId: input.config.organizationId,
          organizationSlug: CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG,
          canonicalEmail: CANONICAL_NATIVE_ACCOUNT_EMAIL,
        });
        if (rows.length !== 1) {
          throw new CloudDomainError(rows.length === 0 ? "HUMAN_AUTH_ACTIVATION_TARGET_NOT_FOUND" : "HUMAN_AUTH_ACTIVATION_TARGET_AMBIGUOUS", "canonical native activation target changed before mutation", 409);
        }
        const current = rows[0];
        if (!current || current.userId !== input.target.userId || current.membershipId !== input.target.membershipId || current.workspaceId !== input.target.workspaceId || current.logicalRepositoryId !== input.target.logicalRepositoryId) {
          throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_CONCURRENT_CONFLICT", "canonical native activation target changed before mutation", 409);
        }
        validateNativeActivationTarget(current, input.config);
        const beforeProviderBindingCount = current.providerBindingCount;
        const existingAudit = await tx.auditEvent.findFirst({
          where: { organizationId: input.config.organizationId, action: NATIVE_ACCOUNT_ACTIVATION_ACTION, resourceType: NATIVE_ACCOUNT_ACTIVATION_RESOURCE_TYPE, resourceId: input.config.operationId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
        if (existingAudit) {
          const metadata = existingAudit.metadata as Record<string, unknown>;
          if (metadata.operationId !== input.config.operationId || metadata.targetUserId !== input.target.userId || metadata.targetMembershipId !== input.target.membershipId || metadata.targetWorkspaceId !== input.target.workspaceId || metadata.targetLogicalRepositoryId !== input.target.logicalRepositoryId || metadata.targetEmail !== CANONICAL_NATIVE_ACCOUNT_EMAIL) {
            throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_REPLAY_INVALID", "fixed native activation replay evidence is inconsistent", 409);
          }
          return this.readback(tx, input.target, existingAudit.id, beforeProviderBindingCount, true);
        }
        const update = await tx.user.updateMany({ where: { id: input.target.userId, active: true, emailNormalized: null }, data: { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL } });
        if (update.count !== 1) {
          throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_CONFLICT", "native activation did not update exactly one existing User", 409);
        }
        const audit = await tx.auditEvent.create({
          data: {
            id: randomUUID(),
            organizationId: input.config.organizationId,
            actorUserId: null,
            action: NATIVE_ACCOUNT_ACTIVATION_ACTION,
            resourceType: NATIVE_ACCOUNT_ACTIVATION_RESOURCE_TYPE,
            resourceId: input.config.operationId,
            metadata: {
              operationId: input.config.operationId,
              organizationId: input.config.organizationId,
              organizationSlug: CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG,
              targetEmail: CANONICAL_NATIVE_ACCOUNT_EMAIL,
              targetUserId: input.target.userId,
              targetMembershipId: input.target.membershipId,
              targetWorkspaceId: input.target.workspaceId,
              targetLogicalRepositoryId: input.target.logicalRepositoryId,
              authorityKind: "PLANLOOP_NATIVE",
              operatorSubject: input.operator.subject,
              operatorIssuer: input.operator.normalizedIssuer,
              operatorAuthoritySource: input.operator.authoritySource,
              operatorProviderBindingId: null,
              result: "NATIVE_PRINCIPAL_BOUND",
            },
          },
          select: { id: true },
        });
        return this.readback(tx, input.target, audit.id, beforeProviderBindingCount, false);
      });
    } catch (error) {
      if (["P2021", "P2022"].includes(knownCode(error) ?? "")) throw persistenceUnavailable();
      if (knownCode(error) === "P2002") throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_CONCURRENT_CONFLICT", "native activation lost a uniqueness race", 409);
      throw error;
    }
  }
}
