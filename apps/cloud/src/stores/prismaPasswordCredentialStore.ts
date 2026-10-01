import { PrismaClient, Prisma } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import type { PasswordCredentialLifecycleStore, PasswordCredentialRecord, PasswordCredentialStore } from "../passwordAuthService.js";

type PrismaDb = PrismaClient & Record<string, any>;

function knownCode(error: unknown): string | undefined {
  return error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;
}

function unavailable(): CloudDomainError {
  return new CloudDomainError("PASSWORD_AUTH_PERSISTENCE_UNAVAILABLE", "password credential persistence is unavailable", 503);
}

function toRecord(row: any): PasswordCredentialRecord {
  return {
    userId: row.userId,
    passwordHash: row.passwordHash,
    failedAttempts: row.failedAttempts,
    lockedUntil: row.lockedUntil instanceof Date ? row.lockedUntil.getTime() : null,
    mustChangePassword: row.mustChangePassword,
    active: row.active,
    passwordChangedAt: row.passwordChangedAt instanceof Date ? row.passwordChangedAt.getTime() : null,
  };
}

/** Production adapter; lockout updates are serialized by the database. */
export class PrismaPasswordCredentialStore implements PasswordCredentialLifecycleStore {
  private readonly prisma: PrismaDb;
  private readonly createOnly: boolean;

  constructor(prisma: PrismaClient | Prisma.TransactionClient, options: { createOnly?: boolean } = {}) {
    this.prisma = prisma as PrismaDb;
    this.createOnly = options.createOnly === true;
  }

  async findByUserId(userId: string): Promise<PasswordCredentialRecord | null> {
    try {
      const row = await this.prisma.passwordCredential.findUnique({ where: { userId } });
      return row ? toRecord(row) : null;
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw unavailable();
      throw error;
    }
  }

  async recordFailure(input: Parameters<PasswordCredentialStore["recordFailure"]>[0]): Promise<PasswordCredentialRecord> {
    try {
      return await this.prisma.$transaction(async (tx: any) => {
        const row = await tx.passwordCredential.findUnique({ where: { userId: input.userId } });
        if (!row) throw new CloudDomainError("PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
        const baselineAttempts = row.lockedUntil && row.lockedUntil.getTime() <= input.now ? 0 : row.failedAttempts;
        const failedAttempts = baselineAttempts + 1;
        const locked = failedAttempts >= input.maxAttempts;
        const updated = await tx.passwordCredential.update({
          where: { userId: input.userId },
          data: { failedAttempts, ...(locked ? { lockedUntil: new Date(input.now + input.lockSeconds * 1_000) } : {}) },
        });
        return toRecord(updated);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw unavailable();
      throw error;
    }
  }

  async recordSuccessfulLogin(input: Parameters<PasswordCredentialStore["recordSuccessfulLogin"]>[0]): Promise<PasswordCredentialRecord> {
    try {
      return toRecord(await this.prisma.passwordCredential.update({
        where: { userId: input.userId },
        data: { failedAttempts: 0, lockedUntil: null },
      }));
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw unavailable();
      throw error;
    }
  }

  async createOrReplace(input: Parameters<PasswordCredentialLifecycleStore["createOrReplace"]>[0]): Promise<PasswordCredentialRecord> {
    try {
      // A first-password command must never turn a concurrent insert into a replacement.
      if (this.createOnly) {
        return toRecord(await this.prisma.passwordCredential.create({
          data: { userId: input.userId, passwordHash: input.passwordHash, mustChangePassword: false, active: true, failedAttempts: 0, lockedUntil: null, passwordChangedAt: new Date(input.now) },
        }));
      }
      const row = await this.prisma.passwordCredential.upsert({
        where: { userId: input.userId },
        create: {
          userId: input.userId,
          passwordHash: input.passwordHash,
          mustChangePassword: input.mustChangePassword,
          passwordChangedAt: new Date(input.now),
        },
        update: {
          passwordHash: input.passwordHash,
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: input.mustChangePassword,
          active: true,
          passwordChangedAt: new Date(input.now),
        },
      });
      return toRecord(row);
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw unavailable();
      if (this.createOnly && knownCode(error) === "P2002") throw new CloudDomainError("PASSWORD_CREDENTIAL_ALREADY_EXISTS", "an existing password credential cannot be replaced by initial provisioning", 409);
      throw error;
    }
  }

  async changePassword(input: Parameters<PasswordCredentialLifecycleStore["changePassword"]>[0]): Promise<PasswordCredentialRecord> {
    try {
      const row = await this.prisma.passwordCredential.update({
        where: { userId: input.userId },
        data: { passwordHash: input.passwordHash, failedAttempts: 0, lockedUntil: null, mustChangePassword: false, active: true, passwordChangedAt: new Date(input.now) },
      });
      return toRecord(row);
    } catch (error) {
      if (knownCode(error) === "P2021" || knownCode(error) === "P2022") throw unavailable();
      if (knownCode(error) === "P2025") throw new CloudDomainError("PASSWORD_AUTH_INVALID", "password credential was not found", 404);
      throw error;
    }
  }
}
