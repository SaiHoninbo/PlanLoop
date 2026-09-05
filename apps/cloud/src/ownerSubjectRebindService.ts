import { createHash, timingSafeEqual } from "node:crypto";
import { CloudDomainError } from "./errors.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

export interface OwnerSubjectRebindConfig {
  operationId: string;
  operatorKeySha256: string;
  targetUserId: string;
  targetWorkspaceId: string;
  expectedHashDigest: string;
}

export interface OwnerSubjectReadbackConfig {
  operationId: string;
  operatorKeySha256: string;
  targetUserId: string;
  targetWorkspaceId: string;
}

export interface OwnerSubjectReadbackResult {
  targetUserId: string;
  currentSubjectHashDigest: string;
  currentIdentityMatchesStoredSubjectHash: boolean;
  currentIdentityHashAssignedToDifferentUser: boolean;
}

export interface OwnerSubjectRebindPersistence {
  rebindOwnerSubjectHash(input: {
    operationId: string;
    targetUserId: string;
    targetWorkspaceId: string;
    expectedHashDigest: string;
    identity: ValidatedCloudIdentity;
  }): Promise<{ updated: 1 }>;
}

export interface OwnerSubjectReadbackPersistence {
  readOwnerSubjectRebindTarget(input: {
    targetUserId: string;
    targetWorkspaceId: string;
    identity: ValidatedCloudIdentity;
  }): Promise<OwnerSubjectReadbackResult>;
}

export interface OwnerSubjectRebindRuntime {
  config: OwnerSubjectRebindConfig;
  persistence: OwnerSubjectRebindPersistence;
}

export interface OwnerSubjectReadbackRuntime {
  config: OwnerSubjectReadbackConfig;
  persistence: OwnerSubjectReadbackPersistence;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hasMatchingDigest(value: string, expectedHexDigest: string): boolean {
  const actual = Buffer.from(sha256Hex(value), "hex");
  const expected = Buffer.from(expectedHexDigest, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function executeOwnerSubjectRebind(
  runtime: OwnerSubjectRebindRuntime,
  input: { operationId: string; operatorKey: string; identity: ValidatedCloudIdentity },
): Promise<{ updated: 1 }> {
  if (input.operationId !== runtime.config.operationId) {
    throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "operator operation is not authorized", 403);
  }
  if (!input.operatorKey || !hasMatchingDigest(input.operatorKey, runtime.config.operatorKeySha256)) {
    throw new CloudDomainError("OPERATOR_KEY_INVALID", "operator key is not authorized", 403);
  }
  return runtime.persistence.rebindOwnerSubjectHash({
    operationId: runtime.config.operationId,
    targetUserId: runtime.config.targetUserId,
    targetWorkspaceId: runtime.config.targetWorkspaceId,
    expectedHashDigest: runtime.config.expectedHashDigest,
    identity: input.identity,
  });
}

export async function executeOwnerSubjectReadback(
  runtime: OwnerSubjectReadbackRuntime,
  input: { operationId: string; operatorKey: string; identity: ValidatedCloudIdentity },
): Promise<OwnerSubjectReadbackResult> {
  if (input.operationId !== runtime.config.operationId) {
    throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "operator operation is not authorized", 403);
  }
  if (!input.operatorKey || !hasMatchingDigest(input.operatorKey, runtime.config.operatorKeySha256)) {
    throw new CloudDomainError("OPERATOR_KEY_INVALID", "operator key is not authorized", 403);
  }
  return runtime.persistence.readOwnerSubjectRebindTarget({
    targetUserId: runtime.config.targetUserId,
    targetWorkspaceId: runtime.config.targetWorkspaceId,
    identity: input.identity,
  });
}
