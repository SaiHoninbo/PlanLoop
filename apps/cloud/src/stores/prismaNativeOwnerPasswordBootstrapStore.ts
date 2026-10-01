import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import { CANONICAL_NATIVE_ACCOUNT_EMAIL, CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG, CANONICAL_NATIVE_REPOSITORY_ALIAS } from "../nativeIdentityConstants.js";
import { provisionNativeHumanPassword } from "../nativeHumanAuthService.js";
import {
  NATIVE_OWNER_PASSWORD_BOOTSTRAP_ACTION,
  type NativeOwnerPasswordBootstrapConfig,
  type NativeOwnerPasswordBootstrapPersistence,
  type NativeOwnerPasswordBootstrapReadback,
  type NativeOwnerPasswordBootstrapTarget,
} from "../nativeOwnerPasswordBootstrapService.js";
import { PrismaPasswordCredentialStore } from "./prismaPasswordCredentialStore.js";

type Db = Record<string, any>;
function conflict(): CloudDomainError {
  return new CloudDomainError("NATIVE_OWNER_PASSWORD_BOOTSTRAP_STATE_CONFLICT", "the canonical owner graph does not match the bounded password bootstrap scope", 409);
}
function knownCode(error: unknown): string | null {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : null;
}
function sameTarget(left: NativeOwnerPasswordBootstrapTarget, right: NativeOwnerPasswordBootstrapTarget): boolean {
  return left.organizationId === right.organizationId && left.workspaceId === right.workspaceId && left.userId === right.userId
    && left.membershipId === right.membershipId && left.repositoryId === right.repositoryId;
}

/** One-time writer over the existing authority graph and existing PasswordCredential table. */
export class PrismaNativeOwnerPasswordBootstrapStore implements NativeOwnerPasswordBootstrapPersistence {
  private readonly db: Db;
  constructor(prisma: PrismaClient) { this.db = prisma as unknown as Db; }

  private async target(db: Db, config: NativeOwnerPasswordBootstrapConfig): Promise<NativeOwnerPasswordBootstrapTarget> {
    const [organizationCount, organization, workspaces, emailUsers] = await Promise.all([
      db.organization.count(),
      db.organization.findUnique({ where: { id: config.organizationId }, select: { id: true, active: true, slug: true } }),
      db.workspace.findMany({ where: { organizationId: config.organizationId }, take: 2, select: { id: true, organizationId: true, active: true } }),
      db.user.findMany({ where: { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL }, take: 2, select: { id: true, active: true, emailNormalized: true } }),
    ]);
    const workspace = workspaces.length === 1 ? workspaces[0] : null;
    const emailUser = emailUsers.length === 1 ? emailUsers[0] : null;
    if (organizationCount !== 1 || !organization || organization.id !== config.organizationId || !organization.active
      || organization.slug !== CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG || !workspace || !workspace.active
      || workspace.organizationId !== config.organizationId || !emailUser || !emailUser.active || emailUser.emailNormalized !== CANONICAL_NATIVE_ACCOUNT_EMAIL) throw conflict();

    const [owners, repositories, aliases] = await Promise.all([
      db.membership.findMany({
        where: { workspaceId: workspace.id, role: "workspace_owner", status: "ACTIVE" }, take: 2,
        select: { id: true, userId: true, workspaceId: true, role: true, status: true, user: { select: { id: true, active: true, emailNormalized: true } } },
      }),
      db.logicalRepository.findMany({ where: { organizationId: config.organizationId, workspaceId: workspace.id }, take: 2, select: { id: true, organizationId: true, workspaceId: true, status: true } }),
      db.repositoryAlias.findMany({ where: { organizationId: config.organizationId, workspaceId: workspace.id, kind: "CANONICAL" }, take: 2, select: { organizationId: true, workspaceId: true, repositoryId: true, alias: true, normalizedAlias: true } }),
    ]);
    const owner = owners.length === 1 ? owners[0] : null;
    const repository = repositories.length === 1 ? repositories[0] : null;
    const alias = aliases.length === 1 ? aliases[0] : null;
    if (!owner || owner.userId !== emailUser.id || owner.user?.id !== emailUser.id || !owner.user.active
      || owner.user.emailNormalized !== CANONICAL_NATIVE_ACCOUNT_EMAIL || owner.workspaceId !== workspace.id || owner.status !== "ACTIVE" || owner.role !== "workspace_owner"
      || !repository || repository.organizationId !== config.organizationId || repository.workspaceId !== workspace.id || repository.status !== "ACTIVE"
      || !alias || alias.organizationId !== config.organizationId || alias.workspaceId !== workspace.id || alias.repositoryId !== repository.id
      || alias.alias !== CANONICAL_NATIVE_REPOSITORY_ALIAS || alias.normalizedAlias !== CANONICAL_NATIVE_REPOSITORY_ALIAS) throw conflict();

    const [assignments, bindings, challenges] = await Promise.all([
      db.membershipRepositoryAssignment.findMany({ where: { organizationId: config.organizationId, workspaceId: workspace.id, membershipId: owner.id }, take: 2, select: { organizationId: true, workspaceId: true, membershipId: true, repositoryId: true } }),
      db.humanIdentityBinding.count({ where: { OR: [{ userId: owner.userId }, { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL }] } }),
      db.humanAuthChallenge.count({ where: { OR: [{ nativeUserId: owner.userId }, { nativeMembershipId: owner.id }, { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL }] } }),
    ]);
    const assignment = assignments.length === 1 ? assignments[0] : null;
    if (!assignment || assignment.organizationId !== config.organizationId || assignment.workspaceId !== workspace.id || assignment.membershipId !== owner.id
      || assignment.repositoryId !== repository.id || bindings !== 0 || challenges !== 0) throw conflict();
    return { organizationId: config.organizationId, workspaceId: workspace.id, userId: owner.userId, membershipId: owner.id, repositoryId: repository.id };
  }

  private async assertUnprovisioned(db: Db, config: NativeOwnerPasswordBootstrapConfig, target: NativeOwnerPasswordBootstrapTarget): Promise<void> {
    const [credentials, audits] = await Promise.all([
      db.passwordCredential.count({ where: { userId: target.userId } }),
      db.auditEvent.count({ where: { organizationId: config.organizationId, action: NATIVE_OWNER_PASSWORD_BOOTSTRAP_ACTION } }),
    ]);
    if (credentials !== 0 || audits !== 0) {
      throw new CloudDomainError("NATIVE_OWNER_PASSWORD_BOOTSTRAP_ALREADY_PROVISIONED", "first-password bootstrap cannot overwrite a credential or replay a completed operation", 409);
    }
  }

  async inspect(config: NativeOwnerPasswordBootstrapConfig): Promise<NativeOwnerPasswordBootstrapTarget> {
    try {
      const target = await this.target(this.db, config);
      await this.assertUnprovisioned(this.db, config, target);
      return target;
    } catch (error) { throw this.domainError(error); }
  }

  async create(input: Parameters<NativeOwnerPasswordBootstrapPersistence["create"]>[0]): Promise<NativeOwnerPasswordBootstrapReadback> {
    try {
      return await this.db.$transaction(async (tx: Db) => {
        const target = await this.target(tx, input.config);
        if (!sameTarget(target, input.expectedTarget)) throw conflict();
        await this.assertUnprovisioned(tx, input.config, target);
        const request = { userId: target.userId, password: input.secret.value, mustChangePassword: false };
        try {
          await provisionNativeHumanPassword({
            config: { enabled: true },
            passwordCredentialLifecycle: { config: { enabled: true }, store: new PrismaPasswordCredentialStore(tx as any, { createOnly: true }) },
          }, request);
        } finally {
          request.password = "";
          input.secret.value = "";
        }

        const audit = await tx.auditEvent.create({
          data: {
            id: randomUUID(), organizationId: target.organizationId, actorUserId: null,
            action: NATIVE_OWNER_PASSWORD_BOOTSTRAP_ACTION, resourceType: NATIVE_OWNER_PASSWORD_BOOTSTRAP_ACTION, resourceId: input.config.operationId,
            metadata: { operationId: input.config.operationId, organizationId: target.organizationId, workspaceId: target.workspaceId, userId: target.userId, membershipId: target.membershipId, actorKind: "TRUSTED_SERVER_COMMAND", result: "PASSWORD_CREDENTIAL_CREATED" },
          },
          select: { id: true },
        });
        // Read only non-secret columns. Hash and salt are never part of this readback.
        const credential = await tx.passwordCredential.findUnique({
          where: { userId: target.userId },
          select: { userId: true, active: true, failedAttempts: true, lockedUntil: true, passwordChangedAt: true, mustChangePassword: true },
        });
        const after = await this.target(tx, input.config);
        const count = await tx.passwordCredential.count({ where: { userId: target.userId } });
        if (!sameTarget(after, target) || count !== 1 || !credential || credential.userId !== target.userId || credential.active !== true
          || credential.failedAttempts !== 0 || credential.lockedUntil !== null || credential.mustChangePassword !== false
          || !(credential.passwordChangedAt instanceof Date) || !Number.isFinite(credential.passwordChangedAt.getTime()) || typeof audit?.id !== "string") throw conflict();
        return { ...target, status: "PASSWORD_CREDENTIAL_CREATED", credentialExists: true, active: true, failedAttempts: 0, lockedUntil: null, passwordChangedAt: credential.passwordChangedAt.toISOString(), auditEventId: audit.id };
      }, { isolationLevel: "Serializable", maxWait: 5_000, timeout: 15_000 });
    } catch (error) { throw this.domainError(error); }
    finally { input.secret.value = ""; }
  }

  private domainError(error: unknown): unknown {
    if (["P2021", "P2022"].includes(knownCode(error) ?? "")) return new CloudDomainError("NATIVE_OWNER_PASSWORD_BOOTSTRAP_PERSISTENCE_UNAVAILABLE", "password bootstrap persistence is unavailable", 503);
    if (["P2002", "P2034"].includes(knownCode(error) ?? "")) return new CloudDomainError("NATIVE_OWNER_PASSWORD_BOOTSTRAP_CONCURRENT_CONFLICT", "password bootstrap encountered a concurrent state change", 409);
    return error;
  }
}
