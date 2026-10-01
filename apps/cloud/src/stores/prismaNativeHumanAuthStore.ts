import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import {
  PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
  PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI,
  type NativeHumanAuthIdentityStore,
  type NativeHumanAuthStore,
  type NativeHumanAuthTransactionRecord,
  type NativeHumanPrincipal,
} from "../nativeHumanAuthService.js";

/**
 * The checked-in generated client reflects the pre-0024 candidate schema in
 * this branch. The runtime client is generated from schema.prisma at deploy
 * time, so this adapter keeps the live-schema boundary explicit rather than
 * pretending the stale generated types describe production.
 */
type PrismaDb = any;

function asMillis(value: Date | number): number {
  return typeof value === "number" ? value : value.getTime();
}

function toRecord(row: any): NativeHumanAuthTransactionRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    authorityKind: "PLANLOOP_NATIVE",
    purpose: row.purpose === "RECOVERY" ? "RECOVERY" : "LOGIN",
    identityBindingId: null,
    nativeUserId: row.nativeUserId,
    nativeMembershipId: row.nativeMembershipId,
    emailNormalized: row.emailNormalized,
    transactionHash: row.transactionHash,
    otpHash: row.otpHash,
    codeChallenge: row.codeChallenge,
    redirectUri: row.redirectUri,
    clientId: row.clientId,
    stateHash: row.stateHash,
    expiresAt: asMillis(row.expiresAt),
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    consumedAt: row.consumedAt ? asMillis(row.consumedAt) : null,
    authorizationCodeHash: row.authorizationCodeHash ?? null,
    authorizationCodeExpiresAt: row.authorizationCodeExpiresAt ? asMillis(row.authorizationCodeExpiresAt) : null,
    authorizationCodeConsumedAt: row.authorizationCodeConsumedAt ? asMillis(row.authorizationCodeConsumedAt) : null,
    createdAt: asMillis(row.createdAt),
  };
}

function compoundTransactionHash(sourceDigest: string, transactionDigest: string): string {
  return `${sourceDigest}.${transactionDigest}`;
}

function transactionSuffix(transactionDigest: string): string {
  return `.${transactionDigest}`;
}

function knownCode(error: unknown): string | null {
  return typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : null;
}

function persistenceUnavailableError(): CloudDomainError {
  return new CloudDomainError("HUMAN_AUTH_PERSISTENCE_UNAVAILABLE", "native human auth persistence is unavailable", 503);
}

/**
 * Prisma adapter over the existing HumanAuthChallenge table. It intentionally
 * writes only the native XOR shape installed by migrations 0024–0026.
 */
export class PrismaNativeHumanAuthStore implements NativeHumanAuthStore {
  private readonly prisma: PrismaDb;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma as PrismaDb;
  }

  private async serializable<T>(operation: (tx: PrismaDb) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await (this.prisma as any).$transaction((tx: PrismaDb) => operation(tx), { isolationLevel: "Serializable" });
      } catch (error) {
        lastError = error;
        if (knownCode(error) !== "P2034" || attempt === 2) throw error;
      }
    }
    throw lastError;
  }

  async createChallengeWithRateLimit(input: Parameters<NativeHumanAuthStore["createChallengeWithRateLimit"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    try {
      return await this.serializable(async (tx) => {
        const existing = await tx.humanAuthChallenge.findFirst({
          where: {
            organizationId: input.organizationId,
            authorityKind: "PLANLOOP_NATIVE",
            transactionHash: { endsWith: transactionSuffix(input.transactionDigest) },
          },
        });
        if (existing) throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge is already pending delivery", 409);
        const window = {
          organizationId: input.organizationId,
          authorityKind: "PLANLOOP_NATIVE",
          createdAt: { gte: new Date(input.now - input.windowMs), lte: new Date(input.now) },
        };
        const [subjectCount, sourceCount] = await Promise.all([
          tx.humanAuthChallenge.count({ where: { ...window, emailNormalized: input.emailNormalized } }),
          tx.humanAuthChallenge.count({ where: { ...window, transactionHash: { startsWith: `${input.sourceDigest}.` } } }),
        ]);
        if (subjectCount >= input.subjectLimit || sourceCount >= input.sourceLimit) {
          throw new CloudDomainError("HUMAN_AUTH_RATE_LIMITED", "human verification rate limit exceeded", 429);
        }
        const row = await tx.humanAuthChallenge.create({
          data: {
            id: input.id,
            organizationId: input.organizationId,
            authorityKind: "PLANLOOP_NATIVE",
            purpose: input.purpose ?? "LOGIN",
            identityBindingId: null,
            nativeUserId: input.nativeUserId,
            nativeMembershipId: input.nativeMembershipId,
            emailNormalized: input.emailNormalized,
            transactionHash: compoundTransactionHash(input.sourceDigest, input.transactionDigest),
            otpHash: input.otpHash,
            codeChallenge: input.codeChallenge,
            redirectUri: input.redirectUri ?? PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI,
            clientId: input.clientId ?? PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
            stateHash: input.stateHash,
            expiresAt: new Date(input.expiresAt),
            maxAttempts: input.maxAttempts,
            createdAt: new Date(input.createdAt),
          },
        });
        return toRecord(row);
      });
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }

  async findChallengeByTransaction(input: Parameters<NativeHumanAuthStore["findChallengeByTransaction"]>[0]): Promise<NativeHumanAuthTransactionRecord | null> {
    try {
      const row = await this.prisma.humanAuthChallenge.findFirst({
        where: {
          organizationId: input.organizationId,
          authorityKind: "PLANLOOP_NATIVE",
          purpose: input.purpose ?? "LOGIN",
          identityBindingId: null,
          nativeUserId: input.nativeUserId,
          nativeMembershipId: input.nativeMembershipId,
          emailNormalized: input.emailNormalized,
          transactionHash: { endsWith: transactionSuffix(input.transactionDigest) },
        },
      });
      return row ? toRecord(row) : null;
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }

  async consumeChallenge(input: Parameters<NativeHumanAuthStore["consumeChallenge"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    type Outcome = { record: NativeHumanAuthTransactionRecord } | { error: CloudDomainError };
    try {
      const outcome = await this.serializable<Outcome>(async (tx) => {
        const row = await tx.humanAuthChallenge.findUnique({ where: { id: input.id } });
        const now = new Date(input.now);
        if (
          !row
          || row.organizationId !== input.organizationId
          || row.authorityKind !== "PLANLOOP_NATIVE"
          || row.purpose !== (input.purpose ?? "LOGIN")
          || row.identityBindingId !== null
          || !row.nativeUserId
          || !row.nativeMembershipId
          || typeof row.transactionHash !== "string"
          || !row.transactionHash.endsWith(transactionSuffix(input.transactionDigest))
        ) return { error: new CloudDomainError("HUMAN_AUTH_VERIFICATION_INVALID", "human verification could not be completed", 401) };
        if (row.consumedAt) {
          return { error: new CloudDomainError(row.attemptCount >= row.maxAttempts ? "HUMAN_AUTH_CHALLENGE_LOCKED" : "HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge was already consumed", row.attemptCount >= row.maxAttempts ? 429 : 409) };
        }
        if (row.expiresAt.getTime() <= input.now) {
          await tx.humanAuthChallenge.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: now } });
          return { error: new CloudDomainError("HUMAN_AUTH_CHALLENGE_EXPIRED", "human auth challenge has expired", 401) };
        }
        if (row.otpHash !== input.otpHash) {
          const nextAttemptCount = row.attemptCount + 1;
          const update = await tx.humanAuthChallenge.updateMany({
            where: { id: row.id, consumedAt: null, attemptCount: row.attemptCount },
            data: { attemptCount: nextAttemptCount, ...(nextAttemptCount >= row.maxAttempts ? { consumedAt: now } : {}) },
          });
          if (update.count !== 1) return { error: new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge was already consumed", 409) };
          return {
            error: new CloudDomainError(
              nextAttemptCount >= row.maxAttempts ? "HUMAN_AUTH_CHALLENGE_LOCKED" : "HUMAN_AUTH_CODE_INVALID",
              nextAttemptCount >= row.maxAttempts ? "human auth challenge is locked" : "verification code is invalid",
              nextAttemptCount >= row.maxAttempts ? 429 : 401,
            ),
          };
        }
        const data = {
          consumedAt: now,
          ...(input.authorizationCodeHash !== undefined && input.authorizationCodeExpiresAt !== undefined
            ? { authorizationCodeHash: input.authorizationCodeHash, authorizationCodeExpiresAt: new Date(input.authorizationCodeExpiresAt) }
            : {}),
        };
        const update = await tx.humanAuthChallenge.updateMany({
          where: { id: row.id, otpHash: input.otpHash, consumedAt: null, attemptCount: row.attemptCount },
          data,
        });
        if (update.count !== 1) return { error: new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge was already consumed", 409) };
        return {
          record: toRecord({
            ...row,
            ...data,
            authorizationCodeHash: input.authorizationCodeHash ?? row.authorizationCodeHash,
            authorizationCodeExpiresAt: input.authorizationCodeExpiresAt === undefined ? row.authorizationCodeExpiresAt : new Date(input.authorizationCodeExpiresAt),
          }),
        };
      });
      if ("error" in outcome) throw outcome.error;
      return outcome.record;
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }

  async authorizeWithPassword(input: Parameters<NativeHumanAuthStore["authorizeWithPassword"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    try {
      return await this.serializable(async (tx) => {
        const existing = await tx.humanAuthChallenge.findFirst({
          where: {
            organizationId: input.organizationId,
            authorityKind: "PLANLOOP_NATIVE",
            transactionHash: { endsWith: transactionSuffix(input.transactionDigest) },
          },
        });
        if (existing) throw new CloudDomainError("HUMAN_AUTH_PASSWORD_REPLAY", "password authorization was already consumed", 409);
        const row = await tx.humanAuthChallenge.create({
          data: {
            id: input.id,
            organizationId: input.organizationId,
            authorityKind: "PLANLOOP_NATIVE",
            purpose: "LOGIN",
            identityBindingId: null,
            nativeUserId: input.nativeUserId,
            nativeMembershipId: input.nativeMembershipId,
            emailNormalized: input.emailNormalized,
            transactionHash: compoundTransactionHash(input.sourceDigest, input.transactionDigest),
            otpHash: input.otpHash,
            codeChallenge: input.codeChallenge,
            redirectUri: input.redirectUri ?? PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI,
            clientId: input.clientId ?? PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
            stateHash: input.stateHash,
            expiresAt: new Date(input.authorizationCodeExpiresAt),
            maxAttempts: 1,
            consumedAt: new Date(input.now),
            authorizationCodeHash: input.authorizationCodeHash,
            authorizationCodeExpiresAt: new Date(input.authorizationCodeExpiresAt),
            createdAt: new Date(input.now),
          },
        });
        return toRecord(row);
      });
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }

  async consumeAuthorizationCode(input: Parameters<NativeHumanAuthStore["consumeAuthorizationCode"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    type Outcome = { record: NativeHumanAuthTransactionRecord } | { error: CloudDomainError };
    try {
      const outcome = await this.serializable<Outcome>(async (tx) => {
        const row = await tx.humanAuthChallenge.findUnique({ where: { authorizationCodeHash: input.authorizationCodeHash } });
        const now = new Date(input.now);
        if (!row || row.authorityKind !== "PLANLOOP_NATIVE" || row.identityBindingId !== null || !row.nativeUserId || !row.nativeMembershipId) {
          return { error: new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code is invalid", 401) };
        }
        if (row.authorizationCodeConsumedAt) return { error: new CloudDomainError("HUMAN_AUTH_CODE_REPLAY", "authorization code was already consumed", 409) };
        if (!row.authorizationCodeExpiresAt || row.authorizationCodeExpiresAt.getTime() <= input.now) {
          return { error: new CloudDomainError("HUMAN_AUTH_CODE_EXPIRED", "authorization code has expired", 401) };
        }
        const update = await tx.humanAuthChallenge.updateMany({
          where: { id: row.id, authorizationCodeConsumedAt: null, authorizationCodeExpiresAt: { gt: now } },
          data: { authorizationCodeConsumedAt: now },
        });
        if (update.count !== 1) return { error: new CloudDomainError("HUMAN_AUTH_CODE_REPLAY", "authorization code was already consumed", 409) };
        return { record: toRecord({ ...row, authorizationCodeConsumedAt: now }) };
      });
      if ("error" in outcome) throw outcome.error;
      return outcome.record;
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }
}

/**
 * Native principal adapter over current User.emailNormalized and active
 * Membership. It never reads or rewrites User.subjectHash.
 */
export class PrismaNativeHumanAuthIdentityStore implements NativeHumanAuthIdentityStore {
  private readonly prisma: PrismaDb;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma as PrismaDb;
  }

  async findNativePrincipalsByEmail(input: { organizationId: string; emailNormalized: string }): Promise<readonly NativeHumanPrincipal[]> {
    try {
      const rows = await this.prisma.user.findMany({
        where: {
          emailNormalized: input.emailNormalized,
          active: true,
          memberships: {
            some: {
              status: "ACTIVE",
              workspace: { active: true, organizationId: input.organizationId, organization: { active: true } },
            },
          },
        },
        select: {
          id: true,
          emailNormalized: true,
          active: true,
          memberships: {
            where: { status: "ACTIVE", workspace: { active: true, organizationId: input.organizationId, organization: { active: true } } },
            select: { id: true, workspace: { select: { organizationId: true } } },
            orderBy: { id: "asc" },
          },
        },
        orderBy: { id: "asc" },
      });
      return rows.flatMap((user: any) => user.memberships.map((membership: any) => ({
        userId: user.id,
        membershipId: membership.id,
        organizationId: input.organizationId,
        emailNormalized: user.emailNormalized,
      } satisfies NativeHumanPrincipal)));
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }

  async findNativePrincipal(input: { organizationId: string; userId: string; membershipId: string }): Promise<NativeHumanPrincipal | null> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: input.userId },
        select: {
          id: true,
          emailNormalized: true,
          active: true,
          memberships: {
            where: {
              id: input.membershipId,
              status: "ACTIVE",
              workspace: { active: true, organizationId: input.organizationId, organization: { active: true } },
            },
            select: { id: true },
          },
        },
      });
      const membership = user?.memberships?.[0];
      if (!user || user.active !== true || typeof user.emailNormalized !== "string" || !membership) return null;
      return {
        userId: user.id,
        membershipId: membership.id,
        organizationId: input.organizationId,
        emailNormalized: user.emailNormalized,
      };
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }
}
