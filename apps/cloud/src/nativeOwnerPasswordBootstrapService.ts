import { createHash, timingSafeEqual } from "node:crypto";
import { CloudDomainError } from "./errors.js";

export const NATIVE_OWNER_PASSWORD_BOOTSTRAP_ACTION = "NATIVE_OWNER_PASSWORD_BOOTSTRAP" as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA256 = /^[0-9a-f]{64}$/iu;

export interface NativeOwnerPasswordBootstrapConfig {
  operationId: string;
  organizationId: string;
  operatorKeySha256: string;
}

export interface NativeOwnerPasswordBootstrapTarget {
  organizationId: string;
  workspaceId: string;
  userId: string;
  membershipId: string;
  repositoryId: string;
}

/** Mutable only so every owner can release its reachable plaintext reference. */
export interface NativeOwnerPasswordSecret { value: string }

export interface NativeOwnerPasswordBootstrapReadback extends NativeOwnerPasswordBootstrapTarget {
  status: "PASSWORD_CREDENTIAL_CREATED";
  credentialExists: true;
  active: true;
  failedAttempts: 0;
  lockedUntil: null;
  passwordChangedAt: string;
  auditEventId: string;
}

export interface NativeOwnerPasswordBootstrapPersistence {
  inspect(config: NativeOwnerPasswordBootstrapConfig): Promise<NativeOwnerPasswordBootstrapTarget>;
  create(input: {
    config: NativeOwnerPasswordBootstrapConfig;
    expectedTarget: NativeOwnerPasswordBootstrapTarget;
    secret: NativeOwnerPasswordSecret;
  }): Promise<NativeOwnerPasswordBootstrapReadback>;
}

export function loadNativeOwnerPasswordBootstrapConfig(env: NodeJS.ProcessEnv = process.env): NativeOwnerPasswordBootstrapConfig | null {
  const prefix = "PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP";
  if (env[`${prefix}_ENABLED`] !== "true") return null;
  const required = (suffix: string, pattern: RegExp): string => {
    const value = env[`${prefix}_${suffix}`]?.trim();
    if (!value || !pattern.test(value)) throw new Error(`${prefix}_${suffix} is missing or invalid`);
    return value;
  };
  return {
    operationId: required("OPERATION_ID", UUID),
    organizationId: required("ORGANIZATION_ID", UUID),
    operatorKeySha256: required("OPERATOR_KEY_SHA256", SHA256).toLowerCase(),
  };
}

/** Operator authority is purpose-bound and never enters persistence or secret input. */
export async function bootstrapNativeOwnerPassword(
  runtime: { config: NativeOwnerPasswordBootstrapConfig; persistence: NativeOwnerPasswordBootstrapPersistence },
  rawOperatorKey: string,
  readFinalPassword: (target: NativeOwnerPasswordBootstrapTarget) => Promise<NativeOwnerPasswordSecret>,
): Promise<NativeOwnerPasswordBootstrapReadback> {
  const config = { ...runtime.config };
  if (!UUID.test(config.operationId) || !UUID.test(config.organizationId) || !SHA256.test(config.operatorKeySha256)
    || typeof rawOperatorKey !== "string" || Buffer.byteLength(rawOperatorKey, "utf8") < 32 || Buffer.byteLength(rawOperatorKey, "utf8") > 4096
    || !timingSafeEqual(Buffer.from(config.operatorKeySha256, "hex"), createHash("sha256").update(rawOperatorKey, "utf8").digest())) {
    throw new CloudDomainError("NATIVE_OWNER_PASSWORD_BOOTSTRAP_OPERATOR_REJECTED", "password bootstrap operator authority was rejected", 403);
  }
  rawOperatorKey = "";
  // This snapshot is pinned across the human input and checked again inside the writer transaction.
  const expectedTarget = await runtime.persistence.inspect(config);
  const secret = await readFinalPassword({ ...expectedTarget });
  try {
    return await runtime.persistence.create({ config, expectedTarget, secret });
  } finally {
    secret.value = "";
  }
}
