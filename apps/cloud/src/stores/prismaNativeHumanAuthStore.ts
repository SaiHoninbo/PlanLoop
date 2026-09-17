import { timingSafeEqual } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import {
  PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
  PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI,
  type NativeHumanAuthIdentityStore,
  type NativeHumanAuthStore,
  type NativeHumanAuthTransactionRecord,
  type NativeHumanAuthTransactionStatus,
} from "../nativeHumanAuthService.js";

type PrismaDb = PrismaClient & Record<string, any>;
type PrismaTx = Record<string, any>;

const SERIALIZATION_RETRIES = 3;

function equalDigest(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function dateToMs(value: Date | null): number | null {
  return value === null ? null : value.getTime();
}

function toRecord(row: any): NativeHumanAuthTransactionRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    stateHash: row.stateHash,
    clientId: row.clientId as typeof PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
    redirectUri: row.redirectUri as typeof PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI,
    audience: row.audience,
    codeChallenge: row.codeChallenge,
    codeChallengeMethod: row.codeChallengeMethod as "S256",
    subjectHash: row.subjectHash,
    rateSourceKeyHash: row.rateSourceKeyHash,
    challengeHash: row.challengeHash,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    createdAt: row.createdAt.getTime(),
    expiresAt: row.expiresAt.getTime(),
    challengeExpiresAt: dateToMs(row.challengeExpiresAt),
    authorizationCodeHash: row.authorizationCodeHash,
    authorizationCodeExpiresAt: dateToMs(row.authorizationCodeExpiresAt),
    consumedAt: dateToMs(row.consumedAt),
    lockedAt: dateToMs(row.lockedAt),
    authorizationCodeConsumedAt: dateToMs(row.authorizationCodeConsumedAt),
    status: row.status as NativeHumanAuthTransactionStatus,
  };
}

function knownCode(error: unknown): string | undefined {
  return error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;
}

function transactionExistsError(): CloudDomainError {
  return new CloudDomainError("HUMAN_AUTH_TRANSACTION_EXISTS", "human auth transaction already exists", 409);
}

function persistenceUnavailableError(): CloudDomainError {
  return new CloudDomainError("HUMAN_AUTH_PERSISTENCE_UNAVAILABLE", "native human auth durable schema is unavailable", 503);
}

/**
 * Prisma-backed native Human Auth persistence. Every state transition is
 * serialized so a process restart or a second Cloud instance cannot bypass
 * one-time challenge/code semantics. Rate-limit admission and challenge
 * attachment deliberately share the same SERIALIZABLE transaction.
 */
export class PrismaNativeHumanAuthStore implements NativeHumanAuthStore {
  private readonly prisma: PrismaDb;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma as PrismaDb;
  }

  private async serializable<T>(operation: (tx: PrismaTx) => Promise<T>): Promise<T> {
    if (typeof this.prisma.$transaction !== "function") {
      throw new CloudDomainError("HUMAN_AUTH_PERSISTENCE_UNAVAILABLE", "native human auth durable transaction is unavailable", 503);
    }
    let lastError: unknown;
    for (let attempt = 0; attempt < SERIALIZATION_RETRIES; attempt += 1) {
      try {
        return await this.prisma.$transaction(
          (tx: PrismaTx) => operation(tx),
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        lastError = error;
        if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
        // PostgreSQL serialization/deadlock failures are safe to retry because
        // the callback transaction was rolled back before Prisma rejects it.
        if (knownCode(error) !== "P2034" || attempt === SERIALIZATION_RETRIES - 1) throw error;
      }
    }
    throw lastError;
  }

  async createTransaction(input: Parameters<NativeHumanAuthStore["createTransaction"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    try {
      const row = await this.prisma.humanAuthChallenge.create({
        data: {
          id: input.id,
          organizationId: input.organizationId,
          stateHash: input.stateHash,
          clientId: PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
          redirectUri: PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI,
          audience: input.audience,
          codeChallenge: input.codeChallenge,
          codeChallengeMethod: "S256",
          subjectHash: null,
          rateSourceKeyHash: null,
          challengeHash: null,
          attemptCount: 0,
          maxAttempts: input.maxAttempts,
          createdAt: new Date(input.createdAt),
          expiresAt: new Date(input.expiresAt),
          challengeExpiresAt: null,
          authorizationCodeHash: null,
          authorizationCodeExpiresAt: null,
          consumedAt: null,
          lockedAt: null,
          authorizationCodeConsumedAt: null,
          status: "EMAIL_PENDING",
        },
      });
      return toRecord(row);
    } catch (error) {
      if (knownCode(error) === "P2002") throw transactionExistsError();
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }

  async readTransaction(id: string): Promise<NativeHumanAuthTransactionRecord | null> {
    try {
      const row = await this.prisma.humanAuthChallenge.findUnique({ where: { id } });
      return row ? toRecord(row) : null;
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }

  async attachChallengeWithRateLimit(input: Parameters<NativeHumanAuthStore["attachChallengeWithRateLimit"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    return this.serializable(async (tx) => {
      const row = await tx.humanAuthChallenge.findUnique({ where: { id: input.id } });
      if (!row || !equalDigest(row.stateHash, input.stateHash)) {
        throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401);
      }
      if (row.expiresAt.getTime() <= input.now) {
        throw new CloudDomainError("HUMAN_AUTH_TRANSACTION_EXPIRED", "human auth transaction has expired", 401);
      }
      if (row.status === "AUTHORIZED" || row.status === "CONSUMED") {
        throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge was already consumed", 409);
      }
      if (row.status === "LOCKED") {
        throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_LOCKED", "human auth challenge is locked", 429);
      }
      // The row is attached before the outbound call. A retry must not mint a
      // second OTP after an uncertain provider response.
      if (row.status === "CHALLENGE_PENDING" && row.challengeHash !== null) {
        throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge is already pending delivery", 409);
      }
      if (input.challengeExpiresAt <= input.now || input.challengeExpiresAt > row.expiresAt.getTime()) {
        throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "human auth challenge expiry is outside the transaction bound", 500);
      }
      const window = { gte: new Date(input.now - input.windowMs), lte: new Date(input.now) };
      const [subjectCount, sourceCount] = await Promise.all([
        tx.humanAuthChallenge.count({ where: { organizationId: row.organizationId, subjectHash: input.subjectHash, createdAt: window } }),
        tx.humanAuthChallenge.count({ where: { organizationId: row.organizationId, rateSourceKeyHash: input.rateSourceKeyHash, createdAt: window } }),
      ]);
      if (subjectCount >= input.subjectLimit || sourceCount >= input.sourceLimit) {
        throw new CloudDomainError("HUMAN_AUTH_RATE_LIMITED", "human verification rate limit exceeded", 429);
      }
      const updated = await tx.humanAuthChallenge.update({
        where: { id: input.id },
        data: {
          subjectHash: input.subjectHash,
          rateSourceKeyHash: input.rateSourceKeyHash,
          challengeHash: input.challengeHash,
          attemptCount: 0,
          challengeExpiresAt: new Date(input.challengeExpiresAt),
          authorizationCodeHash: null,
          authorizationCodeExpiresAt: null,
          status: "CHALLENGE_PENDING",
        },
      });
      return toRecord(updated);
    });
  }

  async consumeChallenge(input: Parameters<NativeHumanAuthStore["consumeChallenge"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    const outcome = await this.serializable(async (tx) => {
      const row = await tx.humanAuthChallenge.findUnique({ where: { id: input.id } });
      if (!row || !equalDigest(row.stateHash, input.stateHash)) return { error: new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401) } as const;
      if (row.status === "AUTHORIZED" || row.status === "CONSUMED") return { error: new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge was already consumed", 409) } as const;
      if (row.status === "LOCKED") return { error: new CloudDomainError("HUMAN_AUTH_CHALLENGE_LOCKED", "human auth challenge is locked", 429) } as const;
      if (row.status !== "CHALLENGE_PENDING" || !row.challengeHash) return { error: new CloudDomainError("HUMAN_AUTH_CHALLENGE_MISSING", "human auth challenge is not available", 401) } as const;
      if (row.expiresAt.getTime() <= input.now || (row.challengeExpiresAt && row.challengeExpiresAt.getTime() <= input.now)) {
        const updated = await tx.humanAuthChallenge.update({ where: { id: input.id }, data: { status: "EXPIRED" } });
        return { error: new CloudDomainError("HUMAN_AUTH_CHALLENGE_EXPIRED", "human auth challenge has expired", 401), record: toRecord(updated) } as const;
      }
      if (!equalDigest(row.challengeHash, input.challengeHash)) {
        const nextAttemptCount = row.attemptCount + 1;
        const locked = nextAttemptCount >= row.maxAttempts;
        const updated = await tx.humanAuthChallenge.update({
          where: { id: input.id },
          data: { attemptCount: nextAttemptCount, ...(locked ? { status: "LOCKED", lockedAt: new Date(input.now) } : {}) },
        });
        return {
          error: locked
            ? new CloudDomainError("HUMAN_AUTH_CHALLENGE_LOCKED", "human auth challenge is locked", 429)
            : new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "verification code is invalid", 401),
          record: toRecord(updated),
        } as const;
      }
      const data = input.authorizationCodeHash !== undefined && input.authorizationCodeExpiresAt !== undefined
        ? { authorizationCodeHash: input.authorizationCodeHash, authorizationCodeExpiresAt: new Date(input.authorizationCodeExpiresAt), status: "AUTHORIZED" }
        : { status: "CONSUMED", consumedAt: new Date(input.now) };
      return { record: toRecord(await tx.humanAuthChallenge.update({ where: { id: input.id }, data })) } as const;
    });
    if (outcome.error) throw outcome.error;
    return outcome.record!;
  }

  async authorizeWithPassword(input: Parameters<NativeHumanAuthStore["authorizeWithPassword"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    const outcome = await this.serializable(async (tx) => {
      const row = await tx.humanAuthChallenge.findUnique({ where: { id: input.id } });
      if (!row || !equalDigest(row.stateHash, input.stateHash)) return { error: new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401) } as const;
      if (row.expiresAt.getTime() <= input.now) {
        const updated = await tx.humanAuthChallenge.update({ where: { id: row.id }, data: { status: "EXPIRED" } });
        return { error: new CloudDomainError("HUMAN_AUTH_TRANSACTION_EXPIRED", "human auth transaction has expired", 401), record: toRecord(updated) } as const;
      }
      if (row.status === "AUTHORIZED" || row.status === "CONSUMED") return { error: new CloudDomainError("HUMAN_AUTH_PASSWORD_REPLAY", "password authorization was already consumed", 409) } as const;
      if (row.status === "LOCKED") return { error: new CloudDomainError("HUMAN_AUTH_CHALLENGE_LOCKED", "human auth transaction is locked", 429) } as const;
      const updated = await tx.humanAuthChallenge.update({
        where: { id: row.id },
        data: { subjectHash: input.subjectHash, authorizationCodeHash: input.authorizationCodeHash, authorizationCodeExpiresAt: new Date(input.authorizationCodeExpiresAt), status: "AUTHORIZED" },
      });
      return { record: toRecord(updated) } as const;
    });
    if (outcome.error) throw outcome.error;
    return outcome.record!;
  }

  async consumeAuthorizationCode(input: Parameters<NativeHumanAuthStore["consumeAuthorizationCode"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    const outcome = await this.serializable(async (tx) => {
      const row = await tx.humanAuthChallenge.findUnique({ where: { authorizationCodeHash: input.authorizationCodeHash } });
      if (!row) return { error: new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code is invalid", 401) } as const;
      if (row.status === "CONSUMED" || row.authorizationCodeConsumedAt) return { error: new CloudDomainError("HUMAN_AUTH_CODE_REPLAY", "authorization code was already consumed", 409) } as const;
      if (row.status !== "AUTHORIZED" || !row.authorizationCodeExpiresAt || row.authorizationCodeExpiresAt.getTime() <= input.now) {
        const updated = await tx.humanAuthChallenge.update({ where: { id: row.id }, data: { status: "EXPIRED" } });
        return { error: new CloudDomainError("HUMAN_AUTH_CODE_EXPIRED", "authorization code has expired", 401), record: toRecord(updated) } as const;
      }
      if (!equalDigest(row.stateHash, input.stateHash) || row.clientId !== input.clientId || row.redirectUri !== input.redirectUri || !equalDigest(row.codeChallenge, input.codeChallenge)) {
        return { error: new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code binding is invalid", 401) } as const;
      }
      const updated = await tx.humanAuthChallenge.update({ where: { id: row.id }, data: { status: "CONSUMED", authorizationCodeConsumedAt: new Date(input.now), consumedAt: new Date(input.now) } });
      return { record: toRecord(updated) } as const;
    });
    if (outcome.error) throw outcome.error;
    return outcome.record!;
  }
}

/** Production identity adapter over the existing canonical User.subjectHash. */
export class PrismaNativeHumanAuthIdentityStore implements NativeHumanAuthIdentityStore {
  private readonly prisma: PrismaDb;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma as PrismaDb;
  }

  async resolveUserBySubjectHash(input: { organizationId: string; subjectHash: string }): Promise<{ userId: string } | null> {
    // Organization membership remains the existing authority boundary; this
    // lookup only proves that the canonical User identity exists. Workspace
    // membership and role are resolved by the existing membership resolver.
    void input.organizationId;
    try {
      const user = await this.prisma.user.findUnique({ where: { subjectHash: input.subjectHash }, select: { id: true } });
      return user ? { userId: user.id } : null;
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw persistenceUnavailableError();
      throw error;
    }
  }
}
