import { createHash } from "node:crypto";
import path from "node:path";
import { projectFormalRuntimeSelection, deriveVerifiedCapabilityLeadTime, parseVerifiedCapabilityLeadTime, type FormalRuntimeObservation, type FormalRuntimeSelectionProjection, type VcltDerivationInput, type VerifiedCapabilityLeadTime } from "@planloop/shared-contracts";

export const PM_READBACK_ALGORITHM = "PLANLOOP_PM_READBACK_PACK_V1" as const;
export const PM_READBACK_SCHEMA_VERSION = 1 as const;
export const PM_READBACK_MAX_CHANGED_PATHS = 200;
export const PM_READBACK_MAX_SOURCE_EVIDENCE = 32;
export const PM_READBACK_MAX_EVIDENCE_BYTES = 16 * 1024;
export const PM_READBACK_DEFAULT_MAX_AGE_MS = 15 * 60 * 1000;
export const PM_READBACK_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const PM_READBACK_FUTURE_SKEW_MS = 5 * 60 * 1000;

export type PmReadbackMode = "FULL_REPO_READBACK" | "DEGRADED_EVIDENCE_READBACK" | "BLIND";
export type PmReadbackFreshness = "FRESH" | "STALE" | "NOT_OBSERVABLE";

export interface PmReadbackRepositoryInput {
  readonly rootLabel?: unknown;
  readonly remote?: unknown;
  readonly branch?: unknown;
  readonly head?: unknown;
  readonly originAlignment?: unknown;
  readonly dirtyDigest?: unknown;
  readonly changedPaths?: readonly unknown[];
  readonly completeness?: unknown;
  readonly headStability?: unknown;
  readonly statusComplete?: unknown;
}

export interface PmReadbackMcpInput {
  readonly runtimeIdentity?: unknown;
  readonly startIdentity?: unknown;
  readonly descriptorFingerprint?: unknown;
  readonly humanMetadataFingerprint?: unknown;
  readonly rootSetDigest?: unknown;
  readonly classifiedTargetSetDigest?: unknown;
  readonly activeAliases?: readonly unknown[];
  readonly diagnosisCodes?: readonly unknown[];
  /** Optional structured lane facts; raw issuer values are never emitted. */
  readonly formalRuntime?: FormalRuntimeObservation;
  readonly legacyDiagnosticRuntime?: FormalRuntimeObservation;
}

export interface PmReadbackSourceEvidenceInput {
  readonly path?: unknown;
  readonly content?: unknown;
  readonly byteLength?: unknown;
  readonly contentDigest?: unknown;
}

export interface PmReadbackPackInput {
  readonly observedAt?: unknown;
  readonly generatedAt?: unknown;
  readonly maxAgeMs?: unknown;
  readonly directRepositoryRead?: unknown;
  readonly repository?: PmReadbackRepositoryInput;
  readonly mcp?: PmReadbackMcpInput;
  readonly verification?: unknown;
  readonly sourceEvidence?: readonly PmReadbackSourceEvidenceInput[];
  readonly provenance?: unknown;
  /** Optional VCLT source facts. The resulting metric remains evidence-only. */
  readonly vclt?: VcltDerivationInput;
}

export interface PmReadbackPack {
  readonly algorithm: typeof PM_READBACK_ALGORITHM;
  readonly schema_version: typeof PM_READBACK_SCHEMA_VERSION;
  readonly artifact_kind: "PM_READBACK_PACK";
  readonly classification: PmReadbackMode;
  readonly authority: "EVIDENCE_ONLY";
  readonly generated_at: string;
  readonly content_digest: string;
  readonly freshness: {
    readonly observed_at: string;
    readonly max_age_ms: number;
    readonly state: PmReadbackFreshness;
    readonly reason?: "MISSING_OBSERVED_AT" | "INVALID_OBSERVED_AT" | "FUTURE_OBSERVED_AT" | "AGE_EXCEEDED";
  };
  readonly provenance: {
    readonly source: "LOCAL_READONLY_GIT" | "LOCAL_ARTIFACT_EVIDENCE" | "NONE";
    readonly root_label?: string;
    readonly root_path_digest?: string;
    readonly repository_identity_digest?: string;
  };
  readonly repository: {
    readonly root_label?: string;
    readonly remote?: string;
    readonly branch?: string;
    readonly head?: string;
    readonly origin_alignment?: "EQUAL" | "DIFFERENT" | "UNKNOWN";
    readonly dirty_digest?: string;
    readonly changed_paths: readonly string[];
    readonly completeness: "COMPLETE" | "PARTIAL" | "UNKNOWN";
    readonly head_stability: "STABLE" | "CHANGED" | "UNKNOWN";
    readonly status_complete: boolean;
  };
  readonly mcp: {
    readonly runtime_identity?: string;
    readonly start_identity?: string;
    readonly descriptor_fingerprint?: string;
    readonly human_metadata_fingerprint?: string;
    readonly root_set_digest?: string;
    readonly classified_target_set_digest?: string;
    readonly active_aliases: readonly string[];
    readonly diagnosis_codes: readonly string[];
    readonly runtime_selection: FormalRuntimeSelectionProjection;
  };
  readonly verification: Record<string, unknown>;
  readonly source_readback: readonly {
    readonly path: string;
    readonly byte_length: number;
    readonly content_digest: string;
    readonly preview?: string;
  }[];
  readonly truncated: boolean;
  readonly limitations: readonly string[];
  readonly vclt?: VerifiedCapabilityLeadTime;
}

function compareUtf8(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return a.length - b.length;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("PM_READBACK_NONFINITE_NUMBER");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort(compareUtf8).map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  throw new Error("PM_READBACK_UNSUPPORTED_VALUE");
}

function digest(value: unknown): string {
  return createHash("sha256").update(`${PM_READBACK_ALGORITHM}\n${canonicalJson(value)}`, "utf8").digest("hex");
}

function safeString(value: unknown, max = 256): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) return undefined;
  return value;
}

/** Metadata strings must not become an alternate path or credential channel. */
function safeMetadataString(value: unknown, max = 256): string | undefined {
  const text = safeString(value, max);
  if (!text) return undefined;
  if (
    path.posix.isAbsolute(text) ||
    path.win32.isAbsolute(text) ||
    /^file:/iu.test(text) ||
    /(?:^|[\s"'`(=:])\/(?:[^/\s]+\/)*[^/\s]+/u.test(text)
  ) return undefined;
  const redacted = redactEvidence(text);
  // Omit values that required redaction instead of emitting a transformed
  // absolute path or a partially redacted credential-bearing identity.
  return redacted === text ? text : undefined;
}

function safeDigest(value: unknown): string | undefined {
  const text = safeString(value, 128);
  return text && /^[a-f0-9]{64}$/iu.test(text) ? text.toLowerCase() : undefined;
}

function safeHead(value: unknown): string | undefined {
  const text = safeString(value, 128);
  return text && /^[a-f0-9]{7,128}$/iu.test(text) ? text.toLowerCase() : undefined;
}

function safeRelativePath(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 || /[\u0000-\u001f\u007f\\]/u.test(value) || path.posix.isAbsolute(value)) return undefined;
  const normalized = path.posix.normalize(value);
  if (normalized === "." || normalized.startsWith("../") || normalized.includes("/../") || normalized.startsWith("/")) return undefined;
  const lower = normalized.toLowerCase();
  if (lower.split("/").some(segment => segment === ".env" || segment.startsWith(".env.") || segment === ".aws" || segment === ".ssh" || segment === "node_modules" || segment === "dist") || /(?:^|\/)(?:[^/]+\.(?:pem|key|p12|pfx|jks|keystore))$/u.test(lower)) return undefined;
  return normalized;
}

function sanitizeRemote(value: unknown): string | undefined {
  const text = safeString(value, 512);
  if (!text || text.includes("@")) return undefined;
  try {
    const url = new URL(text);
    // A local file URL is an absolute filesystem disclosure, not a safe
    // repository identity.  Keep only remote-style schemes whose sanitized
    // form cannot expose the host's local path.
    if (!["http:", "https:", "ssh:", "git:"].includes(url.protocol)) return undefined;
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/u, "");
  } catch {
    return /^[A-Za-z0-9._-]+:[^\s]+$/u.test(text) ? text : undefined;
  }
}

function safeEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && allowed.includes(value as T) ? value as T : undefined;
}

function redactEvidence(value: string): string | undefined {
  if (/(?:-----BEGIN|\bBearer\s+|(?:token|password|secret|api[_-]?key)\s*[:=]|cloudflared[\\/]credentials|tunnel-token)/iu.test(value)) return undefined;
  return value
    .replace(/(?:Bearer\s+)[A-Za-z0-9._~+/=-]+/giu, "Bearer [REDACTED]")
    .replace(/(?:\/Users\/|\/private\/|\/etc\/|\/var\/)[^\s'"`]+/gu, "[PATH_REDACTED]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "�");
}

function sanitizeVerification(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort(compareUtf8).slice(0, 32)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/u.test(key)) continue;
    const raw = (value as Record<string, unknown>)[key];
    if (typeof raw === "boolean") result[key] = raw;
    else if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) result[key] = raw;
    else if (typeof raw === "string") {
      const text = redactEvidence(raw);
      if (text !== undefined && text.length <= 512) result[key] = text;
    }
  }
  return result;
}

function freshness(observedAt: unknown, maxAgeMs: unknown, now: Date): PmReadbackPack["freshness"] {
  const maxAge = typeof maxAgeMs === "number" && Number.isSafeInteger(maxAgeMs)
    ? Math.min(PM_READBACK_MAX_AGE_MS, Math.max(60_000, maxAgeMs))
    : PM_READBACK_DEFAULT_MAX_AGE_MS;
  const observed = safeString(observedAt, 64);
  if (!observed) return { observed_at: "", max_age_ms: maxAge, state: "NOT_OBSERVABLE", reason: "MISSING_OBSERVED_AT" };
  const timestamp = Date.parse(observed);
  if (!Number.isFinite(timestamp)) return { observed_at: "", max_age_ms: maxAge, state: "NOT_OBSERVABLE", reason: "INVALID_OBSERVED_AT" };
  const age = now.getTime() - timestamp;
  if (age < -PM_READBACK_FUTURE_SKEW_MS) return { observed_at: new Date(timestamp).toISOString(), max_age_ms: maxAge, state: "NOT_OBSERVABLE", reason: "FUTURE_OBSERVED_AT" };
  if (age > maxAge) return { observed_at: new Date(timestamp).toISOString(), max_age_ms: maxAge, state: "STALE", reason: "AGE_EXCEEDED" };
  return { observed_at: new Date(timestamp).toISOString(), max_age_ms: maxAge, state: "FRESH" };
}

function repositoryProjection(input: PmReadbackRepositoryInput | undefined): PmReadbackPack["repository"] {
  const source = input ?? {};
  const changed = Array.isArray(source.changedPaths)
    ? source.changedPaths.map(safeRelativePath).filter((value): value is string => value !== undefined)
    : [];
  const changedPaths = [...new Set(changed)].sort(compareUtf8).slice(0, PM_READBACK_MAX_CHANGED_PATHS);
  return {
    ...(safeMetadataString(source.rootLabel, 128) ? { root_label: safeMetadataString(source.rootLabel, 128) } : {}),
    ...(sanitizeRemote(source.remote) ? { remote: sanitizeRemote(source.remote) } : {}),
    ...(safeMetadataString(source.branch, 128) ? { branch: safeMetadataString(source.branch, 128) } : {}),
    ...(safeHead(source.head) ? { head: safeHead(source.head) } : {}),
    ...(safeEnum(source.originAlignment, ["EQUAL", "DIFFERENT", "UNKNOWN"] as const) ? { origin_alignment: safeEnum(source.originAlignment, ["EQUAL", "DIFFERENT", "UNKNOWN"] as const) } : {}),
    ...(safeDigest(source.dirtyDigest) ? { dirty_digest: safeDigest(source.dirtyDigest) } : {}),
    changed_paths: changedPaths,
    completeness: safeEnum(source.completeness, ["COMPLETE", "PARTIAL", "UNKNOWN"] as const) ?? "UNKNOWN",
    head_stability: safeEnum(source.headStability, ["STABLE", "CHANGED", "UNKNOWN"] as const) ?? "UNKNOWN",
    status_complete: source.statusComplete === true,
  };
}

function mcpProjection(input: PmReadbackMcpInput | undefined): PmReadbackPack["mcp"] {
  const source = input ?? {};
  const runtimeIdentity = typeof source.runtimeIdentity === "string" ? source.runtimeIdentity : "";
  const identityPort = /:(\d{1,5})(?:\/|$)/u.exec(runtimeIdentity)?.[1];
  const observedPort = identityPort ? Number(identityPort) : null;
  const formalObservation = source.formalRuntime ?? (observedPort === 8888
    ? { port: 8888, present: true, health: "PASS" as const }
    : { port: 8888, present: false, health: "NOT_PROVEN" as const });
  const legacyObservation = source.legacyDiagnosticRuntime ?? (observedPort === 8787
    ? { port: 8787, present: true, health: "PASS" as const }
    : { port: 8787, present: false, health: "NOT_PROVEN" as const });
  const runtimeSelection = projectFormalRuntimeSelection(formalObservation, legacyObservation);
  const aliases = Array.isArray(source.activeAliases) ? source.activeAliases.map(value => safeMetadataString(value, 64)).filter((value): value is string => value !== undefined && /^[a-z0-9][a-z0-9._-]{0,63}$/iu.test(value)) : [];
  const codes = Array.isArray(source.diagnosisCodes) ? source.diagnosisCodes.map(value => safeString(value, 96)).filter((value): value is string => value !== undefined && /^[A-Z0-9_:-]+$/u.test(value)) : [];
  return {
    ...(safeMetadataString(source.runtimeIdentity, 256) ? { runtime_identity: safeMetadataString(source.runtimeIdentity, 256) } : {}),
    ...(safeMetadataString(source.startIdentity, 256) ? { start_identity: safeMetadataString(source.startIdentity, 256) } : {}),
    ...(safeDigest(source.descriptorFingerprint) ? { descriptor_fingerprint: safeDigest(source.descriptorFingerprint) } : {}),
    ...(safeDigest(source.humanMetadataFingerprint) ? { human_metadata_fingerprint: safeDigest(source.humanMetadataFingerprint) } : {}),
    ...(safeDigest(source.rootSetDigest) ? { root_set_digest: safeDigest(source.rootSetDigest) } : {}),
    ...(safeDigest(source.classifiedTargetSetDigest) ? { classified_target_set_digest: safeDigest(source.classifiedTargetSetDigest) } : {}),
    active_aliases: [...new Set(aliases)].sort(compareUtf8).slice(0, 128),
    diagnosis_codes: [...new Set(codes)].sort(compareUtf8).slice(0, 64),
    runtime_selection: runtimeSelection,
  };
}

function provenanceProjection(value: unknown, repository: PmReadbackPack["repository"]): PmReadbackPack["provenance"] {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const sourceKind = safeEnum(source.source, ["LOCAL_READONLY_GIT", "LOCAL_ARTIFACT_EVIDENCE", "NONE"] as const) ?? "NONE";
  return {
    source: sourceKind,
    ...(repository.root_label ? { root_label: repository.root_label } : {}),
    ...(safeDigest(source.rootPathDigest) ? { root_path_digest: safeDigest(source.rootPathDigest) } : {}),
    ...(safeDigest(source.repositoryIdentityDigest) ? { repository_identity_digest: safeDigest(source.repositoryIdentityDigest) } : {}),
  };
}

function sourceProjection(input: readonly PmReadbackSourceEvidenceInput[] | undefined): { items: PmReadbackPack["source_readback"]; truncated: boolean } {
  if (!Array.isArray(input)) return { items: [], truncated: false };
  let truncated = input.length > PM_READBACK_MAX_SOURCE_EVIDENCE;
  const items: Array<PmReadbackPack["source_readback"][number]> = [];
  for (const entry of input.slice(0, PM_READBACK_MAX_SOURCE_EVIDENCE)) {
    const relative = safeRelativePath(entry.path);
    if (!relative) { truncated = true; continue; }
    const rawContent = typeof entry.content === "string" ? entry.content : undefined;
    const rawBytes = rawContent === undefined ? (typeof entry.byteLength === "number" && Number.isSafeInteger(entry.byteLength) && entry.byteLength >= 0 ? entry.byteLength : 0) : Buffer.byteLength(rawContent, "utf8");
    const byteLength = Math.min(PM_READBACK_MAX_EVIDENCE_BYTES, rawBytes);
    const contentDigest = safeDigest(entry.contentDigest) ?? (rawContent === undefined ? digest({ path: relative, byte_length: rawBytes }) : digest(rawContent));
    const redacted = rawContent === undefined ? undefined : redactEvidence(rawContent.slice(0, PM_READBACK_MAX_EVIDENCE_BYTES));
    const item = { path: relative, byte_length: byteLength, content_digest: contentDigest, ...(redacted !== undefined ? { preview: redacted } : {}) };
    items.push(item);
    if (rawBytes > PM_READBACK_MAX_EVIDENCE_BYTES || (rawContent !== undefined && redacted === undefined)) truncated = true;
  }
  items.sort((left, right) => compareUtf8(left.path, right.path));
  return { items, truncated };
}

function isCompleteRepository(repository: PmReadbackPack["repository"]): boolean {
  return repository.completeness === "COMPLETE" && repository.head_stability === "STABLE" && repository.status_complete && Boolean(repository.branch && repository.head);
}

export function classifyPmReadbackMode(input: {
  readonly directRepositoryRead?: boolean;
  readonly repository?: Pick<PmReadbackPack["repository"], "completeness" | "head_stability" | "status_complete" | "branch" | "head">;
  readonly pack?: unknown;
  readonly now?: Date;
}): PmReadbackMode {
  const repository = input.repository;
  const directComplete = Boolean(input.directRepositoryRead) && repository !== undefined && isCompleteRepository({ ...repository, changed_paths: [], completeness: repository.completeness ?? "UNKNOWN", head_stability: repository.head_stability ?? "UNKNOWN", status_complete: repository.status_complete ?? false });
  if (directComplete) return "FULL_REPO_READBACK";
  if (input.pack !== undefined && validatePmReadbackPack(input.pack, input.now).ok) return "DEGRADED_EVIDENCE_READBACK";
  return "BLIND";
}

export function buildPmReadbackPack(input: PmReadbackPackInput, now = new Date()): PmReadbackPack {
  if (!input || typeof input !== "object") throw new Error("PM_READBACK_INPUT_INVALID");
  const repository = repositoryProjection(input.repository);
  const mcp = mcpProjection(input.mcp);
  const freshnessValue = freshness(input.observedAt, input.maxAgeMs, now);
  const directComplete = input.directRepositoryRead === true && isCompleteRepository(repository) && freshnessValue.state === "FRESH";
  const hasEvidence = input.repository !== undefined || input.mcp !== undefined || input.verification !== undefined || input.vclt !== undefined || (Array.isArray(input.sourceEvidence) && input.sourceEvidence.length > 0);
  const mode: PmReadbackMode = directComplete ? "FULL_REPO_READBACK" : hasEvidence ? "DEGRADED_EVIDENCE_READBACK" : "BLIND";
  const source = sourceProjection(input.sourceEvidence);
  const vclt = input.vclt === undefined ? undefined : deriveVerifiedCapabilityLeadTime(input.vclt);
  const limitations = [
    ...(mode === "DEGRADED_EVIDENCE_READBACK" ? ["DIRECT_REPOSITORY_TRANSPORT_NOT_PROVEN"] : []),
    ...(mcp.runtime_selection.legacyDiagnostic.classification === "LEGACY_DIAGNOSTIC" ? ["MCP_LEGACY_DIAGNOSTIC_NOT_FORMAL"] : []),
    ...(mcp.runtime_selection.formal.classification !== "FORMAL_DESKTOP_PLUGIN" ? ["MCP_FORMAL_RUNTIME_NOT_PROVEN"] : []),
    ...(freshnessValue.state !== "FRESH" ? ["EVIDENCE_FRESHNESS_NOT_CURRENT"] : []),
    ...(source.truncated ? ["SOURCE_EVIDENCE_BOUNDED_OR_REDACTED"] : []),
    ...(vclt && vclt.totalMs === null ? ["VCLT_TOTAL_UNAVAILABLE"] : []),
    ...(vclt && vclt.unavailableStages.length > 0 ? ["VCLT_STAGE_UNAVAILABLE"] : []),
  ];
  const generatedAt = safeString(input.generatedAt, 64) && Number.isFinite(Date.parse(String(input.generatedAt))) ? new Date(String(input.generatedAt)).toISOString() : now.toISOString();
  const core = {
    algorithm: PM_READBACK_ALGORITHM,
    schema_version: PM_READBACK_SCHEMA_VERSION,
    artifact_kind: "PM_READBACK_PACK" as const,
    classification: mode,
    authority: "EVIDENCE_ONLY" as const,
    freshness: freshnessValue,
    provenance: provenanceProjection(input.provenance, repository),
    repository,
    mcp,
    verification: sanitizeVerification(input.verification),
    source_readback: source.items,
    truncated: source.truncated,
    limitations: [...new Set(limitations)],
    ...(vclt ? { vclt } : {}),
  };
  return {
    ...core,
    generated_at: generatedAt,
    content_digest: digest(core),
  };
}

export function validatePmReadbackPack(value: unknown, now = new Date()): { ok: boolean; reason?: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "PACK_INVALID" };
  const pack = value as Record<string, unknown>;
  if (pack.algorithm !== PM_READBACK_ALGORITHM || pack.schema_version !== PM_READBACK_SCHEMA_VERSION || pack.artifact_kind !== "PM_READBACK_PACK" || pack.authority !== "EVIDENCE_ONLY") return { ok: false, reason: "PACK_HEADER_INVALID" };
  if (!safeEnum(pack.classification, ["FULL_REPO_READBACK", "DEGRADED_EVIDENCE_READBACK", "BLIND"] as const)) return { ok: false, reason: "PACK_CLASSIFICATION_INVALID" };
  if (typeof pack.content_digest !== "string" || !/^[a-f0-9]{64}$/iu.test(pack.content_digest)) return { ok: false, reason: "PACK_DIGEST_INVALID" };
  if (!pack.repository || typeof pack.repository !== "object" || !pack.mcp || typeof pack.mcp !== "object" || !pack.freshness || typeof pack.freshness !== "object") return { ok: false, reason: "PACK_PROJECTION_INVALID" };
  if (pack.vclt !== undefined) {
    try { parseVerifiedCapabilityLeadTime(pack.vclt); } catch { return { ok: false, reason: "PACK_VCLT_INVALID" }; }
  }
  const { content_digest: _ignored, generated_at: _generated, ...core } = pack;
  try {
    if (digest(core) !== String(pack.content_digest).toLowerCase()) return { ok: false, reason: "PACK_DIGEST_MISMATCH" };
  } catch {
    return { ok: false, reason: "PACK_CANONICALIZATION_FAILED" };
  }
  const observed = (pack.freshness as Record<string, unknown>).observed_at;
  const freshnessValue = freshness(observed, (pack.freshness as Record<string, unknown>).max_age_ms, now);
  if (pack.classification === "FULL_REPO_READBACK" && (freshnessValue.state !== "FRESH" || !isCompleteRepository(pack.repository as PmReadbackPack["repository"]))) {
    return { ok: false, reason: "PACK_FULL_REPOSITORY_INVALID" };
  }
  return { ok: true };
}

export function isValidPmReadbackPack(value: unknown, now = new Date()): value is PmReadbackPack {
  return validatePmReadbackPack(value, now).ok;
}
