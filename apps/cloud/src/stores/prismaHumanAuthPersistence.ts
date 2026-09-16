import type { PrismaClient } from "@prisma/client";
import type { HumanAuthChallengeRecord, HumanAuthPersistence, HumanIdentityBindingRecord } from "../emailOtpHumanAuthService.js";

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
    identityBindingId: row.identityBindingId,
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

  async createChallenge(input: Parameters<HumanAuthPersistence["createChallenge"]>[0]): Promise<HumanAuthChallengeRecord> {
    const row = await (this.prisma as Db).humanAuthChallenge.create({ data: input });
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

  async recordChallengeAttempt(id: string, attemptCount: number, consumedAt: Date | null): Promise<void> {
    await (this.prisma as Db).humanAuthChallenge.update({ where: { id }, data: { attemptCount, consumedAt } });
  }

  async issueAuthorizationCode(input: { challengeId: string; authorizationCodeHash: string; authorizationCodeExpiresAt: Date }): Promise<void> {
    await (this.prisma as Db).humanAuthChallenge.update({ where: { id: input.challengeId }, data: { authorizationCodeHash: input.authorizationCodeHash, authorizationCodeExpiresAt: input.authorizationCodeExpiresAt } });
  }

  async consumeAuthorizationCode(id: string, now: Date): Promise<boolean> {
    const result = await (this.prisma as Db).humanAuthChallenge.updateMany({ where: { id, authorizationCodeConsumedAt: null, authorizationCodeExpiresAt: { gt: now } }, data: { authorizationCodeConsumedAt: now } });
    return result.count === 1;
  }

  async recordAudit(input: { organizationId: string; action: string; resourceId: string; metadata: Record<string, unknown> }): Promise<void> {
    await (this.prisma as Db).auditEvent.create({ data: { organizationId: input.organizationId, action: input.action, resourceType: "HumanAuthChallenge", resourceId: input.resourceId, metadata: input.metadata as any } });
  }
}
