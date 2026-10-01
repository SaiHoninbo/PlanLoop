import { createHash, timingSafeEqual } from "node:crypto";
import { CloudDomainError } from "./errors.js";
import {
  CANONICAL_NATIVE_ACCOUNT_EMAIL,
  CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG,
  CANONICAL_NATIVE_REPOSITORY_ALIAS,
} from "./nativeIdentityConstants.js";

export const NATIVE_OWNER_AUTHORITY_RECONCILIATION_ACTION = "NATIVE_OWNER_AUTHORITY_RECONCILED" as const;
export const NATIVE_OWNER_AUTHORITY_RECONCILIATION_RESOURCE_TYPE = "NATIVE_OWNER_AUTHORITY_RECONCILIATION" as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA256_HEX = /^[0-9a-f]{64}$/iu;

export interface NativeOwnerAuthorityReconciliationConfig {
  operationId: string;
  organizationId: string;
  operatorKeySha256: string;
}

export interface NativeOwnerAuthorityReconciliationTarget {
  organizationId: string;
  workspaceId: string;
  userId: string;
  membershipId: string;
  repositoryId: string;
}

export interface NativeOwnerAuthorityReconciliationReadback extends NativeOwnerAuthorityReconciliationTarget {
  status: "RECONCILED" | "ALREADY_RECONCILED";
  idempotentReplay: boolean;
  canonicalEmailBound: true;
  canonicalAlias: typeof CANONICAL_NATIVE_REPOSITORY_ALIAS;
  repositoryAssignedToExistingOwner: true;
  auditEventId: string;
  createdUser: false;
  createdMembership: false;
  createdRepository: false;
  createdCanonicalAlias: boolean;
  createdMembershipRepositoryAssignment: boolean;
  createdPasswordCredential: false;
  createdDevice: false;
  createdSession: false;
}

export interface NativeOwnerAuthorityReconciliationInspection {
  status: "READY" | "ALREADY_RECONCILED";
  target: NativeOwnerAuthorityReconciliationTarget;
  readback?: NativeOwnerAuthorityReconciliationReadback;
}

export interface NativeOwnerAuthorityReconciliationPersistence {
  inspect(config: NativeOwnerAuthorityReconciliationConfig): Promise<NativeOwnerAuthorityReconciliationInspection>;
  reconcile(input: {
    config: NativeOwnerAuthorityReconciliationConfig;
    expectedTarget: NativeOwnerAuthorityReconciliationTarget;
  }): Promise<NativeOwnerAuthorityReconciliationReadback>;
}

export interface NativeOwnerAuthorityReconciliationRuntime {
  config: NativeOwnerAuthorityReconciliationConfig;
  persistence: NativeOwnerAuthorityReconciliationPersistence;
}

export function loadNativeOwnerAuthorityReconciliationConfig(
  env: NodeJS.ProcessEnv = process.env,
): NativeOwnerAuthorityReconciliationConfig | null {
  if (env.PLANLOOP_NATIVE_OWNER_RECONCILIATION_ENABLED !== "true") return null;
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is required when PLANLOOP_NATIVE_OWNER_RECONCILIATION_ENABLED=true`);
    return value;
  };
  const operationId = required("PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATION_ID");
  const organizationId = required("PLANLOOP_NATIVE_OWNER_RECONCILIATION_ORGANIZATION_ID");
  const operatorKeySha256 = required("PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY_SHA256").toLowerCase();
  if (!UUID.test(operationId)) throw new Error("PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATION_ID must be a UUID");
  if (!UUID.test(organizationId)) throw new Error("PLANLOOP_NATIVE_OWNER_RECONCILIATION_ORGANIZATION_ID must be a UUID");
  if (!SHA256_HEX.test(operatorKeySha256)) throw new Error("PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY_SHA256 must be a SHA-256 hex digest");
  return { operationId, organizationId, operatorKeySha256 };
}

function assertOperatorKey(config: NativeOwnerAuthorityReconciliationConfig, rawOperatorKey: string): void {
  if (typeof rawOperatorKey !== "string" || rawOperatorKey.length < 32 || Buffer.byteLength(rawOperatorKey, "utf8") > 4096 || !SHA256_HEX.test(config.operatorKeySha256)) {
    throw new CloudDomainError("NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY_INVALID", "native owner reconciliation operator key was rejected", 403);
  }
  const expected = Buffer.from(config.operatorKeySha256, "hex");
  const actual = createHash("sha256").update(rawOperatorKey, "utf8").digest();
  if (!timingSafeEqual(expected, actual)) {
    throw new CloudDomainError("NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY_INVALID", "native owner reconciliation operator key was rejected", 403);
  }
}

/**
 * Reconciles the one fixed existing owner graph. This is an operator command,
 * not a public endpoint: the purpose-bound key is checked here and never
 * passed into persistence, audit metadata, or the returned readback.
 */
export async function reconcileNativeOwnerAuthority(
  runtime: NativeOwnerAuthorityReconciliationRuntime,
  rawOperatorKey: string,
): Promise<NativeOwnerAuthorityReconciliationReadback> {
  assertOperatorKey(runtime.config, rawOperatorKey);
  const inspection = await runtime.persistence.inspect(runtime.config);
  if (inspection.status === "ALREADY_RECONCILED") {
    if (!inspection.readback) throw new CloudDomainError("NATIVE_OWNER_RECONCILIATION_AUDIT_INVALID", "native owner reconciliation replay readback is unavailable", 500);
    return inspection.readback;
  }
  return runtime.persistence.reconcile({ config: runtime.config, expectedTarget: inspection.target });
}
