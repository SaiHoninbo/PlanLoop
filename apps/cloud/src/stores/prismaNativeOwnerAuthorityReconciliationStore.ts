import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import {
  CANONICAL_NATIVE_ACCOUNT_EMAIL,
  CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG,
  CANONICAL_NATIVE_REPOSITORY_ALIAS,
} from "../nativeIdentityConstants.js";
import {
  NATIVE_OWNER_AUTHORITY_RECONCILIATION_ACTION,
  NATIVE_OWNER_AUTHORITY_RECONCILIATION_RESOURCE_TYPE,
  type NativeOwnerAuthorityReconciliationConfig,
  type NativeOwnerAuthorityReconciliationInspection,
  type NativeOwnerAuthorityReconciliationPersistence,
  type NativeOwnerAuthorityReconciliationReadback,
  type NativeOwnerAuthorityReconciliationTarget,
} from "../nativeOwnerAuthorityReconciliationService.js";

type PrismaDb = Record<string, any>;
type TargetRows = {
  organizationCount: number;
  organization: { id: string; slug: string; active: boolean } | null;
  workspaces: Array<{ id: string; organizationId: string; active: boolean }>;
  activeOwners: Array<{
    id: string;
    userId: string;
    workspaceId: string;
    role: string;
    status: string;
    user: { id: string; active: boolean; emailNormalized: string | null };
  }>;
  repositories: Array<{ id: string; organizationId: string; workspaceId: string; status: string; displayName: string }>;
  canonicalEmailUserCount: number;
  humanIdentityBindingCount: number;
  passwordCredentialCount: number;
  humanAuthChallengeCount: number;
  repositoryAliasCount: number;
  canonicalAliases: Array<{ id: string; organizationId: string; workspaceId: string; repositoryId: string; kind: string; alias: string; normalizedAlias: string }>;
  membershipRepositoryAssignmentCount: number;
  ownerAssignments: Array<{ id: string; organizationId: string; workspaceId: string; membershipId: string; repositoryId: string }>;
};

function knownCode(error: unknown): string | null {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : null;
}

function unavailable(): CloudDomainError {
  return new CloudDomainError("NATIVE_OWNER_RECONCILIATION_PERSISTENCE_UNAVAILABLE", "native owner reconciliation persistence is unavailable", 503);
}

function invalidState(): CloudDomainError {
  return new CloudDomainError("NATIVE_OWNER_RECONCILIATION_STATE_CONFLICT", "existing owner authority state does not match the fixed reconciliation preflight", 409);
}

function auditInvalid(): CloudDomainError {
  return new CloudDomainError("NATIVE_OWNER_RECONCILIATION_AUDIT_INVALID", "native owner reconciliation audit evidence is missing or inconsistent", 409);
}

export class PrismaNativeOwnerAuthorityReconciliationStore implements NativeOwnerAuthorityReconciliationPersistence {
  private readonly prisma: PrismaDb;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma as unknown as PrismaDb;
  }

  private async readRows(db: PrismaDb, config: NativeOwnerAuthorityReconciliationConfig): Promise<TargetRows> {
    const organizationCount = await db.organization.count();
    const organization = await db.organization.findUnique({
      where: { id: config.organizationId },
      select: { id: true, slug: true, active: true },
    });
    const workspaces = organization
      ? await db.workspace.findMany({
        where: { organizationId: config.organizationId },
        orderBy: { id: "asc" },
        select: { id: true, organizationId: true, active: true },
      })
      : [];
    const workspace = workspaces.length === 1 ? workspaces[0] : null;
    const activeOwners = workspace
      ? await db.membership.findMany({
        where: { workspaceId: workspace.id, role: "workspace_owner", status: "ACTIVE", user: { active: true } },
        orderBy: { id: "asc" },
        select: {
          id: true,
          userId: true,
          workspaceId: true,
          role: true,
          status: true,
          user: { select: { id: true, active: true, emailNormalized: true } },
        },
      })
      : [];
    const repositories = workspace
      ? await db.logicalRepository.findMany({
        where: { organizationId: config.organizationId, workspaceId: workspace.id },
        orderBy: { id: "asc" },
        select: { id: true, organizationId: true, workspaceId: true, status: true, displayName: true },
      })
      : [];
    const owner = activeOwners.length === 1 ? activeOwners[0] : null;
    const [canonicalEmailUserCount, repositoryAliasCount, membershipRepositoryAssignmentCount] = await Promise.all([
      db.user.count({ where: { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL } }),
      db.repositoryAlias.count(),
      db.membershipRepositoryAssignment.count(),
    ]);
    let humanIdentityBindingCount = 0;
    let passwordCredentialCount = 0;
    let humanAuthChallengeCount = 0;
    let canonicalAliases: TargetRows["canonicalAliases"] = [];
    let ownerAssignments: TargetRows["ownerAssignments"] = [];
    if (owner && workspace) {
      [humanIdentityBindingCount, passwordCredentialCount, humanAuthChallengeCount, canonicalAliases, ownerAssignments] = await Promise.all([
        db.humanIdentityBinding.count({ where: { OR: [{ userId: owner.userId }, { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL }] } }),
        db.passwordCredential.count({ where: { userId: owner.userId } }),
        db.humanAuthChallenge.count({ where: { OR: [{ nativeUserId: owner.userId }, { nativeMembershipId: owner.id }, { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL }] } }),
        db.repositoryAlias.findMany({
          where: { workspaceId: workspace.id, kind: "CANONICAL" },
          orderBy: { id: "asc" },
          select: { id: true, organizationId: true, workspaceId: true, repositoryId: true, kind: true, alias: true, normalizedAlias: true },
        }),
        db.membershipRepositoryAssignment.findMany({
          where: { organizationId: config.organizationId, workspaceId: workspace.id, membershipId: owner.id },
          orderBy: { id: "asc" },
          select: { id: true, organizationId: true, workspaceId: true, membershipId: true, repositoryId: true },
        }),
      ]);
    }

    return {
      organizationCount,
      organization,
      workspaces,
      activeOwners,
      repositories,
      canonicalEmailUserCount,
      humanIdentityBindingCount,
      passwordCredentialCount,
      humanAuthChallengeCount,
      repositoryAliasCount,
      canonicalAliases,
      membershipRepositoryAssignmentCount,
      ownerAssignments,
    };
  }

  private assertInitialState(rows: TargetRows, config: NativeOwnerAuthorityReconciliationConfig): NativeOwnerAuthorityReconciliationTarget {
    const workspace = rows.workspaces.length === 1 ? rows.workspaces[0] : null;
    const owner = rows.activeOwners.length === 1 ? rows.activeOwners[0] : null;
    const repository = rows.repositories.length === 1 ? rows.repositories[0] : null;
    if (
      rows.organizationCount !== 1
      || !rows.organization
      || rows.organization.id !== config.organizationId
      || rows.organization.slug !== CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG
      || rows.organization.active !== true
      || !workspace
      || workspace.organizationId !== config.organizationId
      || workspace.active !== true
      || !owner
      || owner.role !== "workspace_owner"
      || owner.status !== "ACTIVE"
      || owner.workspaceId !== workspace.id
      || owner.userId !== owner.user.id
      || owner.user.active !== true
      || owner.user.emailNormalized !== null
      || !repository
      || repository.organizationId !== config.organizationId
      || repository.workspaceId !== workspace.id
      || repository.status !== "ACTIVE"
      || rows.canonicalEmailUserCount !== 0
      || rows.humanIdentityBindingCount !== 0
      || rows.passwordCredentialCount !== 0
      || rows.humanAuthChallengeCount !== 0
      || rows.repositoryAliasCount !== 0
      || rows.canonicalAliases.length !== 0
      || rows.membershipRepositoryAssignmentCount !== 0
      || rows.ownerAssignments.length !== 0
    ) {
      throw invalidState();
    }
    return {
      organizationId: config.organizationId,
      workspaceId: workspace.id,
      userId: owner.userId,
      membershipId: owner.id,
      repositoryId: repository.id,
    };
  }

  private assertCompletedState(rows: TargetRows, target: NativeOwnerAuthorityReconciliationTarget): void {
    const workspace = rows.workspaces.length === 1 ? rows.workspaces[0] : null;
    const owner = rows.activeOwners.length === 1 ? rows.activeOwners[0] : null;
    const repository = rows.repositories.length === 1 ? rows.repositories[0] : null;
    const alias = rows.canonicalAliases.length === 1 ? rows.canonicalAliases[0] : null;
    const assignment = rows.ownerAssignments.length === 1 ? rows.ownerAssignments[0] : null;
    if (
      rows.organizationCount !== 1
      || !rows.organization || rows.organization.id !== target.organizationId || rows.organization.slug !== CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG || !rows.organization.active
      || !workspace || workspace.id !== target.workspaceId || workspace.organizationId !== target.organizationId || !workspace.active
      || !owner || owner.id !== target.membershipId || owner.userId !== target.userId || owner.workspaceId !== target.workspaceId || owner.role !== "workspace_owner" || owner.status !== "ACTIVE" || !owner.user.active || owner.user.emailNormalized !== CANONICAL_NATIVE_ACCOUNT_EMAIL
      || !repository || repository.id !== target.repositoryId || repository.organizationId !== target.organizationId || repository.workspaceId !== target.workspaceId || repository.status !== "ACTIVE"
      || rows.canonicalEmailUserCount !== 1
      || rows.humanIdentityBindingCount !== 0
      || rows.passwordCredentialCount !== 0
      || rows.humanAuthChallengeCount !== 0
      || rows.repositoryAliasCount !== 1
      || !alias || alias.organizationId !== target.organizationId || alias.workspaceId !== target.workspaceId || alias.repositoryId !== target.repositoryId || alias.kind !== "CANONICAL" || alias.alias !== CANONICAL_NATIVE_REPOSITORY_ALIAS || alias.normalizedAlias !== CANONICAL_NATIVE_REPOSITORY_ALIAS
      || rows.membershipRepositoryAssignmentCount !== 1
      || !assignment || assignment.organizationId !== target.organizationId || assignment.workspaceId !== target.workspaceId || assignment.membershipId !== target.membershipId || assignment.repositoryId !== target.repositoryId
    ) {
      throw auditInvalid();
    }
  }

  private targetFromRows(rows: TargetRows, config: NativeOwnerAuthorityReconciliationConfig): NativeOwnerAuthorityReconciliationTarget {
    const workspace = rows.workspaces[0];
    const owner = rows.activeOwners[0];
    const repository = rows.repositories[0];
    if (!workspace || !owner || !repository) throw invalidState();
    return { organizationId: config.organizationId, workspaceId: workspace.id, userId: owner.userId, membershipId: owner.id, repositoryId: repository.id };
  }

  private targetMatches(left: NativeOwnerAuthorityReconciliationTarget, right: NativeOwnerAuthorityReconciliationTarget): boolean {
    return left.organizationId === right.organizationId
      && left.workspaceId === right.workspaceId
      && left.userId === right.userId
      && left.membershipId === right.membershipId
      && left.repositoryId === right.repositoryId;
  }

  private async findAudit(db: PrismaDb, config: NativeOwnerAuthorityReconciliationConfig): Promise<any | null> {
    const rows = await db.auditEvent.findMany({
      where: {
        organizationId: config.organizationId,
        action: NATIVE_OWNER_AUTHORITY_RECONCILIATION_ACTION,
        resourceType: NATIVE_OWNER_AUTHORITY_RECONCILIATION_RESOURCE_TYPE,
        resourceId: config.operationId,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 2,
    });
    if (!Array.isArray(rows) || rows.length > 1) throw auditInvalid();
    return rows[0] ?? null;
  }

  private assertAudit(audit: any, config: NativeOwnerAuthorityReconciliationConfig, target: NativeOwnerAuthorityReconciliationTarget): string {
    const metadata = audit?.metadata as Record<string, unknown> | undefined;
    if (
      !audit || typeof audit.id !== "string" || audit.resourceId !== config.operationId
      || metadata?.schemaVersion !== 1
      || metadata.operationId !== config.operationId
      || metadata.organizationId !== target.organizationId
      || metadata.workspaceId !== target.workspaceId
      || metadata.userId !== target.userId
      || metadata.membershipId !== target.membershipId
      || metadata.repositoryId !== target.repositoryId
      || metadata.canonicalEmail !== CANONICAL_NATIVE_ACCOUNT_EMAIL
      || metadata.canonicalAlias !== CANONICAL_NATIVE_REPOSITORY_ALIAS
      || metadata.operatorKind !== "TRUSTED_SERVER_COMMAND"
      || metadata.result !== "EXISTING_OWNER_AUTHORITY_RECONCILED"
    ) {
      throw auditInvalid();
    }
    return audit.id;
  }

  private readback(target: NativeOwnerAuthorityReconciliationTarget, auditEventId: string, replay: boolean): NativeOwnerAuthorityReconciliationReadback {
    return {
      ...target,
      status: replay ? "ALREADY_RECONCILED" : "RECONCILED",
      idempotentReplay: replay,
      canonicalEmailBound: true,
      canonicalAlias: CANONICAL_NATIVE_REPOSITORY_ALIAS,
      repositoryAssignedToExistingOwner: true,
      auditEventId,
      createdUser: false,
      createdMembership: false,
      createdRepository: false,
      createdCanonicalAlias: !replay,
      createdMembershipRepositoryAssignment: !replay,
      createdPasswordCredential: false,
      createdDevice: false,
      createdSession: false,
    };
  }

  async inspect(config: NativeOwnerAuthorityReconciliationConfig): Promise<NativeOwnerAuthorityReconciliationInspection> {
    try {
      const rows = await this.readRows(this.prisma, config);
      const audit = await this.findAudit(this.prisma, config);
      if (audit) {
        const target = this.targetFromRows(rows, config);
        const auditEventId = this.assertAudit(audit, config, target);
        this.assertCompletedState(rows, target);
        return { status: "ALREADY_RECONCILED", target, readback: this.readback(target, auditEventId, true) };
      }
      const target = this.assertInitialState(rows, config);
      return { status: "READY", target };
    } catch (error) {
      if (["P2021", "P2022"].includes(knownCode(error) ?? "")) throw unavailable();
      throw error;
    }
  }

  async reconcile(input: {
    config: NativeOwnerAuthorityReconciliationConfig;
    expectedTarget: NativeOwnerAuthorityReconciliationTarget;
  }): Promise<NativeOwnerAuthorityReconciliationReadback> {
    try {
      return await this.prisma.$transaction(async (rawTx: any) => {
        const tx = rawTx as PrismaDb;
        const audit = await this.findAudit(tx, input.config);
        if (audit) {
          const rows = await this.readRows(tx, input.config);
          const target = this.targetFromRows(rows, input.config);
          if (!this.targetMatches(target, input.expectedTarget)) throw auditInvalid();
          const auditEventId = this.assertAudit(audit, input.config, target);
          this.assertCompletedState(rows, target);
          return this.readback(target, auditEventId, true);
        }

        const before = await this.readRows(tx, input.config);
        const target = this.assertInitialState(before, input.config);
        if (!this.targetMatches(target, input.expectedTarget)) {
          throw new CloudDomainError("NATIVE_OWNER_RECONCILIATION_TARGET_CHANGED", "existing owner authority target changed after preflight", 409);
        }

        const emailUpdate = await tx.user.updateMany({
          where: { id: target.userId, active: true, emailNormalized: null },
          data: { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL },
        });
        if (emailUpdate.count !== 1) throw invalidState();

        await tx.repositoryAlias.create({
          data: {
            id: randomUUID(),
            organizationId: target.organizationId,
            workspaceId: target.workspaceId,
            repositoryId: target.repositoryId,
            kind: "CANONICAL",
            alias: CANONICAL_NATIVE_REPOSITORY_ALIAS,
            normalizedAlias: CANONICAL_NATIVE_REPOSITORY_ALIAS,
          },
        });
        await tx.membershipRepositoryAssignment.create({
          data: {
            id: randomUUID(),
            organizationId: target.organizationId,
            workspaceId: target.workspaceId,
            membershipId: target.membershipId,
            repositoryId: target.repositoryId,
          },
        });
        const createdAudit = await tx.auditEvent.create({
          data: {
            id: randomUUID(),
            organizationId: target.organizationId,
            actorUserId: null,
            action: NATIVE_OWNER_AUTHORITY_RECONCILIATION_ACTION,
            resourceType: NATIVE_OWNER_AUTHORITY_RECONCILIATION_RESOURCE_TYPE,
            resourceId: input.config.operationId,
            metadata: {
              schemaVersion: 1,
              operationId: input.config.operationId,
              organizationId: target.organizationId,
              workspaceId: target.workspaceId,
              userId: target.userId,
              membershipId: target.membershipId,
              repositoryId: target.repositoryId,
              canonicalEmail: CANONICAL_NATIVE_ACCOUNT_EMAIL,
              canonicalAlias: CANONICAL_NATIVE_REPOSITORY_ALIAS,
              operatorKind: "TRUSTED_SERVER_COMMAND",
              result: "EXISTING_OWNER_AUTHORITY_RECONCILED",
              createdUser: false,
              createdMembership: false,
              createdRepository: false,
              createdPasswordCredential: false,
              createdDevice: false,
              createdSession: false,
            },
          },
          select: { id: true },
        });
        const after = await this.readRows(tx, input.config);
        this.assertCompletedState(after, target);
        return this.readback(target, createdAudit.id, false);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (["P2021", "P2022"].includes(knownCode(error) ?? "")) throw unavailable();
      if (["P2002", "P2034"].includes(knownCode(error) ?? "")) {
        throw new CloudDomainError("NATIVE_OWNER_RECONCILIATION_CONCURRENT_CONFLICT", "native owner authority reconciliation encountered a concurrent state change", 409);
      }
      throw error;
    }
  }
}
