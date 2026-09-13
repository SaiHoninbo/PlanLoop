import { createHash } from "node:crypto";
import { canonicalJson, parseGoalContractPayload, type GoalContractPayload } from "./goalBinding.js";

/**
 * Non-authoritative handoff data from a PM surface to the Desktop app.  This
 * contract intentionally contains no credential, capability, path, or
 * authority revision.  Desktop must reacquire all trusted evidence before it
 * can call Cloud Genesis.
 */
export const GENESIS_ADMISSION_INTENT_VERSION = 1 as const;
export const GENESIS_ADMISSION_INTENT_KIND = "planloop.genesis-admission-intent" as const;
export const GENESIS_ADMISSION_HANDOFF_PATH = "/genesis/handoff" as const;
export const GENESIS_ADMISSION_HANDOFF_ORIGIN = "https://mcp.foodiebro.tech" as const;

/** Measured URL-carrier budget: 16 KiB canonical JSON becomes <= 22 KiB base64url. */
export const GENESIS_ADMISSION_INTENT_MAX_BYTES = 16 * 1024;
export const GENESIS_ADMISSION_INTENT_MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
/**
 * The inherited status claim is the SHA-256 of the exact raw bytes emitted by
 * `git status --porcelain=v1 -z --untracked-files=all`, executed with the
 * repository as cwd.  Keeping the command and byte-level input frozen makes
 * the claim portable between Node and Swift without inventing a second
 * status model.
 */
export const GENESIS_INHERITED_STATUS_DIGEST_ALGORITHM =
  "SHA-256(git-status-porcelain-v1-z-untracked-all-raw-stdout)" as const;

export interface GenesisAdmissionRepositoryClaim {
  repositoryAlias: string;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
}

export interface GenesisAdmissionIntent {
  version: typeof GENESIS_ADMISSION_INTENT_VERSION;
  kind: typeof GENESIS_ADMISSION_INTENT_KIND;
  messageId: string;
  correlationId: string;
  idempotencyKey: string;
  issuedAt: string;
  expiresAt: string;
  goalRef: string;
  goalContractPayload: GoalContractPayload;
  contractSchemaVersion: number;
  repositoryClaim: GenesisAdmissionRepositoryClaim;
}

const topLevelKeys = [
  "version", "kind", "messageId", "correlationId", "idempotencyKey", "issuedAt", "expiresAt",
  "goalRef", "goalContractPayload", "contractSchemaVersion", "repositoryClaim",
] as const;
const repositoryClaimKeys = ["repositoryAlias", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest"] as const;
const uuidLike = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const sha256 = /^[a-f0-9]{64}$/iu;
const alias = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}

function text(value: unknown, name: string, max = 512): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function timestamp(value: unknown, name: string): string {
  const result = text(value, name, 64);
  if (!/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(result) || !Number.isFinite(Date.parse(result))) throw new Error(`${name} must be an offset timestamp`);
  return new Date(result).toISOString();
}

function validateContractShape(value: unknown, contractSchemaVersion: number): GoalContractPayload {
  return parseGoalContractPayload(value, contractSchemaVersion);
}

export function parseGenesisAdmissionIntent(
  input: unknown,
  options: { now?: Date | number; allowExpired?: boolean } = {},
): GenesisAdmissionIntent {
  const root = record(input, "GenesisAdmissionIntent");
  exact(root, topLevelKeys, "GenesisAdmissionIntent");
  if (root.version !== GENESIS_ADMISSION_INTENT_VERSION || root.kind !== GENESIS_ADMISSION_INTENT_KIND) throw new Error("unsupported GenesisAdmissionIntent version or kind");

  const issuedAt = timestamp(root.issuedAt, "issuedAt");
  const expiresAt = timestamp(root.expiresAt, "expiresAt");
  const issuedMillis = Date.parse(issuedAt);
  const expiresMillis = Date.parse(expiresAt);
  if (expiresMillis <= issuedMillis || expiresMillis - issuedMillis > GENESIS_ADMISSION_INTENT_MAX_LIFETIME_MS) throw new Error("GenesisAdmissionIntent lifetime is invalid");
  const now = options.now === undefined ? Date.now() : options.now instanceof Date ? options.now.getTime() : options.now;
  if (!options.allowExpired && expiresMillis <= now) throw new Error("GenesisAdmissionIntent is expired");

  const messageId = text(root.messageId, "messageId", 128);
  const correlationId = text(root.correlationId, "correlationId", 128);
  const idempotencyKey = text(root.idempotencyKey, "idempotencyKey", 128);
  if (!uuidLike.test(messageId) || !uuidLike.test(correlationId) || !uuidLike.test(idempotencyKey)) throw new Error("GenesisAdmissionIntent identifiers are invalid");
  const goalRef = text(root.goalRef, "goalRef", 256);
  if (!Number.isInteger(root.contractSchemaVersion) || (root.contractSchemaVersion as number) < 1) throw new Error("contractSchemaVersion must be positive");

  const claim = record(root.repositoryClaim, "repositoryClaim");
  exact(claim, repositoryClaimKeys, "repositoryClaim");
  const repositoryClaim: GenesisAdmissionRepositoryClaim = {
    repositoryAlias: text(claim.repositoryAlias, "repositoryClaim.repositoryAlias", 64),
    canonicalRemoteIdentity: text(claim.canonicalRemoteIdentity, "repositoryClaim.canonicalRemoteIdentity", 2048),
    branch: text(claim.branch, "repositoryClaim.branch", 255),
    inheritedHead: text(claim.inheritedHead, "repositoryClaim.inheritedHead", 256),
    inheritedStatusDigest: text(claim.inheritedStatusDigest, "repositoryClaim.inheritedStatusDigest", 64).toLowerCase(),
  };
  if (!alias.test(repositoryClaim.repositoryAlias) || !sha256.test(repositoryClaim.inheritedStatusDigest)) throw new Error("repository claim is invalid");
  const goalContractPayload = validateContractShape(root.goalContractPayload, root.contractSchemaVersion as number);

  const result: GenesisAdmissionIntent = {
    version: GENESIS_ADMISSION_INTENT_VERSION,
    kind: GENESIS_ADMISSION_INTENT_KIND,
    messageId,
    correlationId,
    idempotencyKey,
    issuedAt,
    expiresAt,
    goalRef,
    goalContractPayload,
    contractSchemaVersion: root.contractSchemaVersion as number,
    repositoryClaim,
  };
  if (new TextEncoder().encode(canonicalGenesisAdmissionIntent(result)).byteLength > GENESIS_ADMISSION_INTENT_MAX_BYTES) throw new Error("GenesisAdmissionIntent exceeds the measured carrier budget");
  return result;
}

export function canonicalGenesisAdmissionIntent(value: GenesisAdmissionIntent): string {
  return canonicalJson(value);
}

export function genesisAdmissionIntentDigest(value: GenesisAdmissionIntent): string {
  return createHash("sha256").update(canonicalGenesisAdmissionIntent(value), "utf8").digest("hex");
}

export function encodeGenesisAdmissionIntent(value: GenesisAdmissionIntent): string {
  const bytes = new TextEncoder().encode(canonicalGenesisAdmissionIntent(value));
  if (bytes.byteLength > GENESIS_ADMISSION_INTENT_MAX_BYTES) throw new Error("GenesisAdmissionIntent exceeds the measured carrier budget");
  return Buffer.from(bytes).toString("base64url");
}

export function decodeGenesisAdmissionIntent(value: string, options: { now?: Date | number; allowExpired?: boolean } = {}): GenesisAdmissionIntent {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error("GenesisAdmissionIntent carrier encoding is invalid");
  let decoded: unknown;
  try { decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8")); } catch { throw new Error("GenesisAdmissionIntent carrier payload is malformed"); }
  return parseGenesisAdmissionIntent(decoded, options);
}
