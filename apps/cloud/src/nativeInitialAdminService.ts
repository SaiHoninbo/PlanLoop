import { createHmac, randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { normalizeRepositoryRemoteIdentity } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { deriveSubjectHash } from "./subjectIdentity.js";
import { normalizeCanonicalHumanEmail } from "./nativeHumanAuthService.js";
import { CANONICAL_NATIVE_REPOSITORY_ALIAS } from "./nativeIdentityConstants.js";
import {
  PLATFORM_BOOTSTRAP_KEY,
  validatePlatformBootstrapOperatorKey,
  type PlatformBootstrapRuntime,
} from "./platformBootstrapService.js";

type PrismaDb = any;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/u;
const ALIAS = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const BRANCH = /^[A-Za-z0-9._/-]{1,255}$/u;
const INITIAL_ADMIN_ACTION = "PLANLOOP_NATIVE_INITIAL_ADMIN_PROVISIONED";

export interface NativeInitialAdminRequest {
  operationId: string;
  email: string;
  repository: {
    logicalKey: string;
    displayName: string;
    normalizedRemoteIdentity: string;
    defaultBranch: string;
  };
}

export interface NativeInitialAdminReadback {
  created: boolean;
  status: "PROVISIONED_NEEDS_EMAIL_VERIFICATION";
  operationId: string;
  organizationId: string;
  workspaceId: string;
  userId: string;
  membershipId: string;
  repositoryId: string;
  email: string;
  role: "workspace_owner";
  passwordCredentialCreated: false;
}

function digest(secret: string, value: unknown): string {
  return createHmac("sha256", secret).update(JSON.stringify(value), "utf8").digest("hex");
}

function normalizeRepository(input: NativeInitialAdminRequest["repository"]): NativeInitialAdminRequest["repository"] {
  const logicalKey = input.logicalKey.trim().toLowerCase();
  const displayName = input.displayName.trim();
  const defaultBranch = input.defaultBranch.trim();
  let normalizedRemoteIdentity: string;
  try {
    normalizedRemoteIdentity = normalizeRepositoryRemoteIdentity(input.normalizedRemoteIdentity);
  } catch {
    throw new CloudDomainError("INVALID_REPOSITORY_REMOTE", "a credential-free repository remote identity is required", 400);
  }
  if (!SLUG.test(logicalKey) || displayName.length < 1 || displayName.length > 256 || /[\u0000-\u001f\u007f]/u.test(displayName)) {
    throw new CloudDomainError("INVALID_REPOSITORY_IDENTITY", "repository identity is invalid", 400);
  }
  if (logicalKey !== "planloop") {
    throw new CloudDomainError("INVALID_REPOSITORY_IDENTITY", "the initial workspace must bind the canonical PlanLoop repository", 400);
  }
  if (!BRANCH.test(defaultBranch) || defaultBranch.startsWith("/") || defaultBranch.endsWith("/")) {
    throw new CloudDomainError("INVALID_REPOSITORY_BRANCH", "repository default branch is invalid", 400);
  }
  return { logicalKey, displayName, normalizedRemoteIdentity, defaultBranch };
}

function validateReadback(readback: NativeInitialAdminReadback, expected: Omit<NativeInitialAdminReadback, "created">): NativeInitialAdminReadback {
  if (
    readback.status !== expected.status || readback.operationId !== expected.operationId
    || readback.organizationId !== expected.organizationId || readback.workspaceId !== expected.workspaceId
    || readback.email !== expected.email || readback.role !== "workspace_owner"
    || readback.passwordCredentialCreated !== false || !UUID.test(readback.userId)
    || !UUID.test(readback.membershipId) || !UUID.test(readback.repositoryId)
  ) throw new CloudDomainError("INITIAL_ADMIN_READBACK_INVALID", "initial administrator readback is inconsistent", 409);
  return readback;
}

function auditString(metadata: Record<string, unknown>, name: string): string {
  const value = metadata[name];
  if (typeof value !== "string" || !UUID.test(value)) throw new CloudDomainError("INITIAL_ADMIN_AUDIT_INTEGRITY_FAILURE", "initial administrator audit is missing or inconsistent", 500);
  return value;
}

/**
 * Creates the one bounded, operator-approved native-first owner in the fixed
 * first-user scope. It deliberately shares the existing platform bootstrap
 * guard and Prisma authority tables; password setup remains email-verified
 * self-service and no credential is accepted or returned here.
 */
export async function provisionNativeInitialAdmin(
  runtime: PlatformBootstrapRuntime,
  input: NativeInitialAdminRequest,
  operatorKey: string,
  nativeAuth: { organizationId: string; issuer: string },
): Promise<NativeInitialAdminReadback> {
  validatePlatformBootstrapOperatorKey(runtime, input.operationId, operatorKey);
  const target = runtime.config.firstUser;
  if (!target?.enabled || !UUID.test(target.organizationId) || nativeAuth.organizationId !== target.organizationId) {
    throw new CloudDomainError("INITIAL_ADMIN_SCOPE_UNAVAILABLE", "fixed native initial administrator scope is not configured", 503);
  }
  if (!SLUG.test(target.organizationSlug) || !SLUG.test(target.workspaceSlug) || !target.organizationDisplayName.trim() || !target.workspaceDisplayName.trim()) {
    throw new CloudDomainError("INITIAL_ADMIN_SCOPE_INVALID", "fixed initial administrator scope is invalid", 500);
  }
  if (input.operationId !== runtime.config.operationId || !UUID.test(input.operationId)) {
    throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "initial administrator operation id is not authorized", 403);
  }
  const email = normalizeCanonicalHumanEmail(input.email);
  const repository = normalizeRepository(input.repository);
  const requestDigest = digest(runtime.subjectHashSecret, {
    operationId: input.operationId,
    organizationId: target.organizationId,
    organizationSlug: target.organizationSlug,
    workspaceSlug: target.workspaceSlug,
    email,
    repository,
  });

  try {
    return await runtime.prisma.$transaction(async (tx: PrismaDb) => {
      const byOperation = await tx.platformBootstrapGuard.findUnique({ where: { operationId: input.operationId } });
      if (byOperation) {
        if (byOperation.platformKey !== PLATFORM_BOOTSTRAP_KEY || byOperation.requestDigest !== requestDigest || byOperation.status !== "CONSUMED" || !byOperation.consumedAt) {
          throw new CloudDomainError("INITIAL_ADMIN_IDEMPOTENCY_CONFLICT", "initial administrator operation was already consumed with different input", 409);
        }
        const audit = await tx.auditEvent.findFirst({
          where: { organizationId: target.organizationId, action: INITIAL_ADMIN_ACTION, resourceId: { not: null }, metadata: { path: ["operationId"], equals: input.operationId } },
          orderBy: { createdAt: "desc" },
        });
        const metadata = audit?.metadata as Record<string, unknown> | undefined;
        const workspaceId = metadata ? auditString(metadata, "workspaceId") : "";
        const userId = metadata ? auditString(metadata, "userId") : "";
        const membershipId = metadata ? auditString(metadata, "membershipId") : "";
        const repositoryId = metadata ? auditString(metadata, "repositoryId") : "";
        const expectedResultDigest = digest(runtime.subjectHashSecret, {
          operationId: input.operationId,
          requestDigest,
          organizationId: target.organizationId,
          workspaceId,
          userId,
          membershipId,
          repositoryId,
          status: "PROVISIONED_NEEDS_EMAIL_VERIFICATION",
        });
        const resultDigest = metadata?.resultDigest;
        if (
          !audit || metadata?.requestDigest !== requestDigest || typeof resultDigest !== "string"
          || resultDigest !== byOperation.resultDigest || resultDigest !== expectedResultDigest
          || metadata?.role !== "workspace_owner" || metadata?.emailDigest !== digest(runtime.subjectHashSecret, email)
        ) {
          throw new CloudDomainError("INITIAL_ADMIN_AUDIT_INTEGRITY_FAILURE", "initial administrator audit is missing or inconsistent", 500);
        }
        if (audit.resourceId !== userId) throw new CloudDomainError("INITIAL_ADMIN_AUDIT_INTEGRITY_FAILURE", "initial administrator audit is missing or inconsistent", 500);
        const replay: NativeInitialAdminReadback = {
          created: false,
          status: "PROVISIONED_NEEDS_EMAIL_VERIFICATION" as const,
          operationId: input.operationId,
          organizationId: target.organizationId,
          workspaceId,
          userId,
          membershipId,
          repositoryId,
          email,
          role: "workspace_owner" as const,
          passwordCredentialCreated: false as const,
        };
        const { created: _created, ...expected } = replay;
        return validateReadback(replay, expected);
      }

      const byPlatform = await tx.platformBootstrapGuard.findUnique({ where: { platformKey: PLATFORM_BOOTSTRAP_KEY } });
      if (byPlatform) throw new CloudDomainError("PLATFORM_ALREADY_INITIALIZED", "platform authority bootstrap has already been consumed", 409);
      const counts = await Promise.all([
        tx.organization.count(), tx.workspace.count(), tx.organizationIdentityProvider.count(), tx.user.count(),
        tx.membership.count(), tx.logicalRepository.count(), tx.repositoryAlias.count(),
        tx.membershipRepositoryAssignment.count(), tx.passwordCredential.count(),
      ]);
      if (counts.some((count: number) => count !== 0)) {
        throw new CloudDomainError("PLATFORM_PARTIAL_STATE", "platform contains authority or identity rows and cannot be initialized", 409);
      }

      const ids = {
        guardId: randomUUID(),
        workspaceId: randomUUID(),
        userId: randomUUID(),
        membershipId: randomUUID(),
        repositoryId: randomUUID(),
        repositoryAliasId: randomUUID(),
        assignmentId: randomUUID(),
      };
      const now = new Date();
      const resultDigest = digest(runtime.subjectHashSecret, {
        operationId: input.operationId,
        requestDigest,
        organizationId: target.organizationId,
        workspaceId: ids.workspaceId,
        userId: ids.userId,
        membershipId: ids.membershipId,
        repositoryId: ids.repositoryId,
        status: "PROVISIONED_NEEDS_EMAIL_VERIFICATION",
      });
      const auditMetadata = {
        schemaVersion: 1,
        operationId: input.operationId,
        requestDigest,
        resultDigest,
        workspaceId: ids.workspaceId,
        userId: ids.userId,
        membershipId: ids.membershipId,
        repositoryId: ids.repositoryId,
        role: "workspace_owner",
        emailDigest: digest(runtime.subjectHashSecret, email),
      };

      await tx.platformBootstrapGuard.create({ data: {
        id: ids.guardId, platformKey: PLATFORM_BOOTSTRAP_KEY, operationId: input.operationId,
        requestDigest, resultDigest, status: "CONSUMED", createdAt: now, consumedAt: now,
      } });
      await tx.organization.create({ data: { id: target.organizationId, slug: target.organizationSlug, displayName: target.organizationDisplayName.trim() } });
      await tx.workspace.create({ data: { id: ids.workspaceId, organizationId: target.organizationId, slug: target.workspaceSlug, displayName: target.workspaceDisplayName.trim() } });
      await tx.user.create({ data: {
        id: ids.userId,
        subjectHash: deriveSubjectHash(nativeAuth.issuer, `planloop-native-user:${ids.userId}`, runtime.subjectHashSecret),
        emailNormalized: email,
      } });
      await tx.membership.create({ data: { id: ids.membershipId, userId: ids.userId, workspaceId: ids.workspaceId, role: "workspace_owner", status: "ACTIVE" } });
      await tx.logicalRepository.create({ data: {
        id: ids.repositoryId, organizationId: target.organizationId, workspaceId: ids.workspaceId,
        logicalKey: repository.logicalKey, displayName: repository.displayName,
        normalizedRemoteIdentity: repository.normalizedRemoteIdentity, defaultBranch: repository.defaultBranch, status: "ACTIVE",
      } });
      await tx.repositoryAlias.create({ data: {
        id: ids.repositoryAliasId, organizationId: target.organizationId, workspaceId: ids.workspaceId,
        repositoryId: ids.repositoryId, kind: "CANONICAL", alias: CANONICAL_NATIVE_REPOSITORY_ALIAS, normalizedAlias: CANONICAL_NATIVE_REPOSITORY_ALIAS,
      } });
      await tx.membershipRepositoryAssignment.create({ data: {
        id: ids.assignmentId, organizationId: target.organizationId, workspaceId: ids.workspaceId,
        membershipId: ids.membershipId, repositoryId: ids.repositoryId,
      } });
      await tx.auditEvent.create({ data: {
        organizationId: target.organizationId, actorUserId: null, action: INITIAL_ADMIN_ACTION,
        resourceType: "NATIVE_INITIAL_ADMIN", resourceId: ids.userId, metadata: auditMetadata, createdAt: now,
      } });

      const response: NativeInitialAdminReadback = {
        created: true, status: "PROVISIONED_NEEDS_EMAIL_VERIFICATION", operationId: input.operationId,
        organizationId: target.organizationId, workspaceId: ids.workspaceId, userId: ids.userId,
        membershipId: ids.membershipId, repositoryId: ids.repositoryId, email, role: "workspace_owner",
        passwordCredentialCreated: false,
      };
      return validateReadback(response, response);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) {
      throw new CloudDomainError("INITIAL_ADMIN_CONCURRENT_CONFLICT", "another authority initialization won the transaction race", 409);
    }
    throw error;
  }
}
