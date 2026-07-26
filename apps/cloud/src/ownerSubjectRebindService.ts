import { createHash, timingSafeEqual } from "node:crypto";
import { CloudDomainError } from "./errors.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

export interface OwnerSubjectRebindConfig {
  operationId: string;
  operatorKeySha256: string;
  targetOrganizationSlug: string;
  targetWorkspaceSlug: string;
  reservationTtlSeconds: number;
}

export interface OwnerSubjectRebindPersistence {
  prepareOwnerSubjectRebind(input: {
    operationId: string;
    targetOrganizationSlug: string;
    targetWorkspaceSlug: string;
    reservationTtlSeconds: number;
    identity: ValidatedCloudIdentity;
  }): Promise<{ prepared: 1 }>;
  commitOwnerSubjectRebind(input: {
    operationId: string;
    targetOrganizationSlug: string;
    targetWorkspaceSlug: string;
    identity: ValidatedCloudIdentity;
  }): Promise<{ updated: 1 }>;
}

export interface OwnerSubjectRebindRuntime {
  config: OwnerSubjectRebindConfig;
  persistence: OwnerSubjectRebindPersistence;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hasMatchingDigest(value: string, expectedHexDigest: string): boolean {
  const actual = Buffer.from(sha256Hex(value), "hex");
  const expected = Buffer.from(expectedHexDigest, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function authorizeOperator(runtime: OwnerSubjectRebindRuntime, input: { operationId: string; operatorKey: string }): void {
  if (input.operationId !== runtime.config.operationId) {
    throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "operator operation is not authorized", 403);
  }
  if (!input.operatorKey || !hasMatchingDigest(input.operatorKey, runtime.config.operatorKeySha256)) {
    throw new CloudDomainError("OPERATOR_KEY_INVALID", "operator key is not authorized", 403);
  }
}

export async function executeOwnerSubjectRebindPrepare(
  runtime: OwnerSubjectRebindRuntime,
  input: { operationId: string; operatorKey: string; identity: ValidatedCloudIdentity },
): Promise<{ prepared: 1 }> {
  authorizeOperator(runtime, input);
  return runtime.persistence.prepareOwnerSubjectRebind({
    operationId: runtime.config.operationId,
    targetOrganizationSlug: runtime.config.targetOrganizationSlug,
    targetWorkspaceSlug: runtime.config.targetWorkspaceSlug,
    reservationTtlSeconds: runtime.config.reservationTtlSeconds,
    identity: input.identity,
  });
}

export async function executeOwnerSubjectRebindCommit(
  runtime: OwnerSubjectRebindRuntime,
  input: { operationId: string; operatorKey: string; identity: ValidatedCloudIdentity },
): Promise<{ updated: 1 }> {
  authorizeOperator(runtime, input);
  return runtime.persistence.commitOwnerSubjectRebind({
    operationId: runtime.config.operationId,
    targetOrganizationSlug: runtime.config.targetOrganizationSlug,
    targetWorkspaceSlug: runtime.config.targetWorkspaceSlug,
    identity: input.identity,
  });
}
