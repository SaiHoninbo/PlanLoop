import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import type { HumanAuthChallengeRecord, HumanAuthPersistence, HumanIdentityBindingRecord, NativeActivationTargetRecord, NativeHumanPrincipalRecord, HumanAuthAuthorityKind, HumanAuthChallengePurpose } from "../emailOtpHumanAuthService.js";

type Db = PrismaClient & Record<string, any>;

function identity(row: any): HumanIdentityBindingRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    userId: row.userId,
    emailNormalized: row.emailNormalized,
    subjectHashIssuer: row.subjectHashIssuer,
    subjectHashSubject: row.subjectHashSubject,
    providerBindingId: row.providerBindingId,
    status: row.status,
    verifiedAt: row.verifiedAt ?? null,
  };
}

function challenge(row: any): HumanAuthChallengeRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    authorityKind: row.authorityKind ?? "EXTERNAL_PROVIDER",
    purpose: row.purpose ?? "LOGIN",
    identityBindingId: row.identityBindingId ?? null,
    nativeUserId: row.nativeUserId ?? null,
    nativeMembershipId: row.nativeMembershipId ?? null,
    emailNormalized: row.emailNormalized,
    transactionHash: row.transactionHash,
    otpHash: row.otpHash,
    codeChallenge: row.codeChallenge,
    redirectUri: row.redirectUri,
    clientId: row.clientId,
    stateHash: row.stateHash,
    expiresAt: row.expiresAt,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    consumedAt: row.consumedAt ?? null,
    authorizationCodeHash: row.authorizationCodeHash ?? null,
    authorizationCodeExpiresAt: row.authorizationCodeExpiresAt ?? null,
    authorizationCodeConsumedAt: row.authorizationCodeConsumedAt ?? null,
    createdAt: row.createdAt,
  };
}

export class PrismaHumanAuthPersistence implements HumanAuthPersistence {
  constructor(private readonly prisma: PrismaClient) {}

  async findIdentityBindingsByEmail(emailNormalized: string): Promise<readonly HumanIdentityBindingRecord[]> {
    const rows = await (this.prisma as Db).humanIdentityBinding.findMany({ where: { emailNormalized }, orderBy: { createdAt: "asc" } });
    return rows.map(identity);
  }

  async findNativePrincipalsByEmail(emailNormalized: string, organizationId: string): Promise<readonly NativeHumanPrincipalRecord[]> {
    const rows = await (this.prisma as any).user.findMany({
      where: {
        emailNormalized,
        active: true,
        memberships: {
          some: {
            status: "ACTIVE",
            workspace: { active: true, organizationId, organization: { active: true } },
          },
        },
      },
      select: {
        id: true,
        emailNormalized: true,
        active: true,
        memberships: {
          where: { status: "ACTIVE", workspace: { active: true, organizationId, organization: { active: true } } },
          select: { id: true, userId: true, status: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } } },
          orderBy: { id: "asc" },
        },
      },
      orderBy: { id: "asc" },
    });
    return rows.flatMap((row: any) => row.memberships.map((membership: any) => ({
      userId: row.id,
      membershipId: membership.id,
      organizationId,
      emailNormalized: row.emailNormalized,
      subject: `planloop-native-user:${row.id}`,
      userActive: row.active === true,
      membershipActive: membership.status === "ACTIVE" && membership.workspace.active === true && membership.workspace.organization.active === true,
    })));
  }

  async findNativeActivationCandidates(emailNormalized: string, organizationId: string): Promise<readonly NativeActivationTargetRecord[]> {
    const rows = await (this.prisma as any).user.findMany({
      where: {
        active: true,
        emailNormalized,
        memberships: {
          some: {
            status: "ACTIVE",
            workspace: { active: true, organizationId, organization: { active: true } },
          },
        },
      },
      select: {
        id: true,
        emailNormalized: true,
        active: true,
        memberships: {
          where: { status: "ACTIVE", workspace: { active: true, organizationId, organization: { active: true } } },
          select: { id: true, status: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } } },
          orderBy: { id: "asc" },
        },
      },
      orderBy: { id: "asc" },
    });
    return rows.flatMap((row: any) => row.memberships.map((membership: any) => ({
      userId: row.id,
      membershipId: membership.id,
      organizationId,
      emailNormalized: row.emailNormalized ?? null,
      userActive: row.active === true,
      membershipActive: membership.status === "ACTIVE" && membership.workspace.active === true && membership.workspace.organization.active === true,
    })));
  }

  async findNativePrincipal(input: { userId: string; membershipId: string; organizationId: string }): Promise<NativeHumanPrincipalRecord | null> {
    const row = await (this.prisma as any).user.findUnique({
      where: { id: input.userId },
      select: {
        id: true,
        emailNormalized: true,
        active: true,
        memberships: {
          where: { id: input.membershipId, status: "ACTIVE", workspace: { active: true, organizationId: input.organizationId, organization: { active: true } } },
          select: { id: true, status: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } } },
        },
      },
    });
    const membership = row?.memberships?.[0];
    if (!row || !membership || typeof row.emailNormalized !== "string") return null;
    return {
      userId: row.id,
      membershipId: membership.id,
      organizationId: input.organizationId,
      emailNormalized: row.emailNormalized,
      subject: `planloop-native-user:${row.id}`,
      userActive: row.active === true,
      membershipActive: membership.status === "ACTIVE" && membership.workspace.active === true && membership.workspace.organization.active === true,
    };
  }

  async bindNativeIdentity(input: { organizationId: string; userId: string; membershipId: string; emailNormalized: string }): Promise<NativeHumanPrincipalRecord> {
    const db = this.prisma as any;
    return db.$transaction(async (tx: any) => {
      const organization = await tx.organization.findUnique({ where: { id: input.organizationId }, select: { id: true, active: true } });
      const user = await tx.user.findUnique({ where: { id: input.userId }, select: { id: true, emailNormalized: true, active: true, passwordCredential: { select: { id: true, active: true } } } });
      const membership = await tx.membership.findUnique({ where: { id: input.membershipId }, select: { id: true, userId: true, status: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } } } });
      if (!organization?.active || !user?.active || !membership || membership.userId !== user.id || membership.status !== "ACTIVE" || !membership.workspace.active || membership.workspace.organizationId !== organization.id || !membership.workspace.organization.active) {
        throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_INVALID", "the explicit native activation target is not active", 409);
      }
      if (user.emailNormalized && user.emailNormalized !== input.emailNormalized) {
        throw new CloudDomainError("HUMAN_AUTH_IDENTITY_CONFLICT", "the target user already has a different email identity", 409);
      }
      const externalBindings = await tx.humanIdentityBinding.findMany({ where: { userId: user.id, status: "ACTIVE" }, select: { id: true } });
      if (externalBindings.length > 0) {
        throw new CloudDomainError("HUMAN_AUTH_IDENTITY_CONFLICT", "the target user already has an active external identity binding", 409);
      }
      const emailExternalBinding = await tx.humanIdentityBinding.findFirst({ where: { emailNormalized: input.emailNormalized, status: "ACTIVE" }, select: { id: true, userId: true } });
      if (emailExternalBinding) {
        throw new CloudDomainError("HUMAN_AUTH_IDENTITY_CONFLICT", "email is already bound to an external identity", 409);
      }
      const conflicting = await tx.user.findFirst({ where: { emailNormalized: input.emailNormalized, NOT: { id: user.id } }, select: { id: true } });
      if (conflicting) throw new CloudDomainError("HUMAN_AUTH_IDENTITY_CONFLICT", "email is already bound to another user", 409);
      if (user.passwordCredential?.active) throw new CloudDomainError("HUMAN_AUTH_CREDENTIAL_CONFLICT", "the target user already has an active password credential", 409);
      await tx.user.update({ where: { id: user.id }, data: { emailNormalized: input.emailNormalized } });
      return {
        userId: user.id,
        membershipId: membership.id,
        organizationId: organization.id,
        emailNormalized: input.emailNormalized,
        subject: `planloop-native-user:${user.id}`,
        userActive: true,
        membershipActive: true,
      };
    });
  }

  async createChallenge(input: Parameters<HumanAuthPersistence["createChallenge"]>[0]): Promise<HumanAuthChallengeRecord> {
    const authorityKind: HumanAuthAuthorityKind = input.authorityKind ?? "EXTERNAL_PROVIDER";
    const purpose: HumanAuthChallengePurpose = input.purpose ?? "LOGIN";
    const identityBindingId = input.identityBindingId ?? null;
    const nativeUserId = input.nativeUserId ?? null;
    const nativeMembershipId = input.nativeMembershipId ?? null;
    const nativeShape = authorityKind === "PLANLOOP_NATIVE" && identityBindingId === null && nativeUserId !== null && nativeMembershipId !== null;
    const externalShape = authorityKind === "EXTERNAL_PROVIDER" && identityBindingId !== null && nativeUserId === null && nativeMembershipId === null;
    if (!nativeShape && !externalShape) throw new Error("invalid human auth challenge principal");
    const row = await (this.prisma as Db).humanAuthChallenge.create({ data: { ...input, authorityKind, purpose, identityBindingId, nativeUserId, nativeMembershipId } });
    return challenge(row);
  }

  async findChallenge(id: string): Promise<HumanAuthChallengeRecord | null> {
    const row = await (this.prisma as Db).humanAuthChallenge.findUnique({ where: { id } });
    return row ? challenge(row) : null;
  }

  async findChallengeByAuthorizationCode(authorizationCodeHash: string): Promise<HumanAuthChallengeRecord | null> {
    const row = await (this.prisma as Db).humanAuthChallenge.findUnique({ where: { authorizationCodeHash } });
    return row ? challenge(row) : null;
  }

  async findLatestChallengeForEmail(emailNormalized: string): Promise<HumanAuthChallengeRecord | null> {
    const row = await (this.prisma as Db).humanAuthChallenge.findFirst({ where: { emailNormalized }, orderBy: { createdAt: "desc" } });
    return row ? challenge(row) : null;
  }

  async consumeOtp(id: string, expectedOtpHash: string, now: Date): Promise<boolean> {
    const row = await (this.prisma as Db).humanAuthChallenge.findUnique({ where: { id }, select: { attemptCount: true, maxAttempts: true, expiresAt: true, consumedAt: true } });
    if (!row || row.consumedAt || row.expiresAt <= now || row.attemptCount >= row.maxAttempts) return false;
    const result = await (this.prisma as Db).humanAuthChallenge.updateMany({
      where: { id, otpHash: expectedOtpHash, consumedAt: null, expiresAt: { gt: now }, attemptCount: row.attemptCount },
      data: { consumedAt: now },
    });
    return result.count === 1;
  }

  async recordFailedChallengeAttempt(id: string, now: Date): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const row = await (this.prisma as Db).humanAuthChallenge.findUnique({ where: { id }, select: { attemptCount: true, maxAttempts: true, consumedAt: true, expiresAt: true } });
      if (!row || row.consumedAt || row.expiresAt <= now || row.attemptCount >= row.maxAttempts) return;
      const nextAttemptCount = row.attemptCount + 1;
      const result = await (this.prisma as Db).humanAuthChallenge.updateMany({
        where: { id, consumedAt: null, attemptCount: row.attemptCount },
        data: { attemptCount: nextAttemptCount, ...(nextAttemptCount >= row.maxAttempts ? { consumedAt: now } : {}) },
      });
      if (result.count === 1) return;
    }
  }

  async issueAuthorizationCode(input: { challengeId: string; authorizationCodeHash: string; authorizationCodeExpiresAt: Date }): Promise<void> {
    await (this.prisma as Db).humanAuthChallenge.update({ where: { id: input.challengeId }, data: { authorizationCodeHash: input.authorizationCodeHash, authorizationCodeExpiresAt: input.authorizationCodeExpiresAt } });
  }

  async consumeAuthorizationCode(id: string, now: Date): Promise<boolean> {
    const result = await (this.prisma as Db).humanAuthChallenge.updateMany({ where: { id, authorizationCodeConsumedAt: null, authorizationCodeExpiresAt: { gt: now } }, data: { authorizationCodeConsumedAt: now } });
    return result.count === 1;
  }

  async isProviderBindingActive(id: string, organizationId: string): Promise<boolean> {
    const row = await (this.prisma as Db).organizationIdentityProvider.findFirst({ where: { id, organizationId, enabled: true }, select: { id: true } });
    return Boolean(row);
  }

  async findNativeActivationAudit(input: { organizationId: string; operationId: string }): Promise<{ resourceId: string | null; metadata: Record<string, unknown> } | null> {
    const row = await (this.prisma as Db).auditEvent.findFirst({
      where: {
        organizationId: input.organizationId,
        action: "HUMAN_AUTH_NATIVE_IDENTITY_BOUND",
        metadata: { path: ["operationId"], equals: input.operationId },
      },
      orderBy: { createdAt: "desc" },
      select: { resourceId: true, metadata: true },
    });
    if (!row || !row.metadata || typeof row.metadata !== "object" || Array.isArray(row.metadata)) return null;
    return { resourceId: row.resourceId ?? null, metadata: row.metadata as Record<string, unknown> };
  }

  async recordAudit(input: { organizationId: string; action: string; resourceId: string; metadata: Record<string, unknown> }): Promise<void> {
    await (this.prisma as Db).auditEvent.create({ data: { organizationId: input.organizationId, action: input.action, resourceType: "HumanAuthChallenge", resourceId: input.resourceId, metadata: input.metadata as any } });
  }
}
