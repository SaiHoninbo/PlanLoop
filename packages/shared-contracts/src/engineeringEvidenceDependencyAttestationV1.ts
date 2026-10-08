import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import type { EngineeringEvidenceDependencies } from "./engineeringContextReconciliation.js";

export const ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY = "engineeringEvidenceDependencyAttestationV1" as const;
export const ENGINEERING_EVIDENCE_DEPENDENCY_SOURCES_V1 = [
  "CLOUD_GOAL_AUTHORITY", "CLOUD_REPOSITORY_BINDING", "CLOUD_CONTROL_PLANE",
  "VERIFIED_SESSION_BINDING", "DESKTOP_ATTESTED_OBSERVATION", "EVIDENCE_PRODUCER", "MANAGED_RUNTIME_OWNER",
] as const;

export interface EngineeringEvidenceDependencyAttestationV1 {
  readonly contractVersion: 1;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly goalId: string;
  readonly evidenceId: string;
  readonly payloadDigest: string;
  readonly producerId: string;
  readonly observedAt: string;
  readonly sourceRevision: string;
  readonly sourceDigest: string;
  readonly dependencies: EngineeringEvidenceDependencies & { readonly goalVersionId: string; readonly repositoryBindingId: string };
  readonly dependencySources: Readonly<Record<string, { readonly kind: typeof ENGINEERING_EVIDENCE_DEPENDENCY_SOURCES_V1[number]; readonly sourceRef: string }>>;
  readonly contentDigest: string;
}

const DEPENDENCIES = ["goalVersionId", "repositoryBindingId", "head", "branch", "worktree", "deviceId", "environmentId", "toolchain", "runtime", "authorityRevision", "sourcePaths", "observedAt", "expiresAt", "maxAgeMs"] as const;
const FIELDS = ["contractVersion", "organizationId", "workspaceId", "goalId", "evidenceId", "payloadDigest", "producerId", "observedAt", "sourceRevision", "sourceDigest", "dependencies", "dependencySources", "contentDigest"] as const;
const SHA256 = /^[a-f0-9]{64}$/;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("dependency attestation must contain objects");
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error("dependency attestation contains unknown fields");
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim() || Buffer.byteLength(value, "utf8") > 1024 || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error("dependency attestation text is invalid");
  return value;
}

function timestamp(value: unknown): string {
  const result = text(value);
  if (!Number.isFinite(Date.parse(result)) || new Date(result).toISOString() !== result) throw new Error("dependency attestation timestamp is invalid");
  return result;
}

function digest(value: unknown): string {
  if (typeof value !== "string" || !SHA256.test(value)) throw new Error("dependency attestation digest is invalid");
  return value;
}

/** Structural parsing is not attestation authority. Cloud must validate the
 * supported producer, persisted payload, exact binding and current source. */
export function parseEngineeringEvidenceDependencyAttestationV1(value: unknown): EngineeringEvidenceDependencyAttestationV1 {
  const root = object(value);
  exact(root, FIELDS);
  if (root.contractVersion !== 1) throw new Error("dependency attestation version is invalid");
  const rawDependencies = object(root.dependencies);
  exact(rawDependencies, DEPENDENCIES);
  const dependencies: Record<string, unknown> & { goalVersionId: string; repositoryBindingId: string } = {
    goalVersionId: text(rawDependencies.goalVersionId),
    repositoryBindingId: text(rawDependencies.repositoryBindingId),
  };
  for (const [key, raw] of Object.entries(rawDependencies)) {
    if (key === "sourcePaths") {
      if (!Array.isArray(raw) || raw.length > 2048) throw new Error("dependency source paths are invalid");
      const paths = raw.map(path => {
        const result = text(path);
        if (Buffer.byteLength(result, "utf8") > 512 || result.normalize("NFC") !== result || result.startsWith("/") || result.includes("\\") || result.split("/").some(part => !part || part === "." || part === "..")) throw new Error("dependency source path is unsafe");
        return result;
      });
      if (new Set(paths).size !== paths.length) throw new Error("dependency source paths contain duplicates");
      dependencies[key] = Object.freeze(paths);
    } else if (key === "authorityRevision" || key === "maxAgeMs") {
      if (!Number.isSafeInteger(raw) || (raw as number) < (key === "maxAgeMs" ? 1 : 0) || (key === "maxAgeMs" && (raw as number) > 31_536_000_000)) throw new Error("dependency revision or freshness is invalid");
      dependencies[key] = raw;
    } else if (key === "observedAt" || key === "expiresAt") {
      dependencies[key] = timestamp(raw);
    } else {
      dependencies[key] = text(raw);
      if (key === "head" && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(raw as string)) throw new Error("dependency HEAD is invalid");
    }
  }
  const rawSources = object(root.dependencySources);
  exact(rawSources, Object.keys(dependencies));
  const dependencySources: Record<string, EngineeringEvidenceDependencyAttestationV1["dependencySources"][string]> = {};
  for (const key of Object.keys(dependencies)) {
    const source = object(rawSources[key]);
    exact(source, ["kind", "sourceRef"]);
    if (!(ENGINEERING_EVIDENCE_DEPENDENCY_SOURCES_V1 as readonly unknown[]).includes(source.kind)) throw new Error("dependency source kind is invalid");
    dependencySources[key] = Object.freeze({ kind: source.kind as EngineeringEvidenceDependencyAttestationV1["dependencySources"][string]["kind"], sourceRef: text(source.sourceRef) });
  }
  const core = {
    contractVersion: 1 as const,
    organizationId: text(root.organizationId), workspaceId: text(root.workspaceId), goalId: text(root.goalId), evidenceId: text(root.evidenceId),
    payloadDigest: digest(root.payloadDigest), producerId: text(root.producerId), observedAt: timestamp(root.observedAt),
    sourceRevision: text(root.sourceRevision), sourceDigest: digest(root.sourceDigest),
    dependencies: Object.freeze(dependencies) as EngineeringEvidenceDependencyAttestationV1["dependencies"],
    dependencySources: Object.freeze(dependencySources),
  };
  const contentDigest = createHash("sha256").update(canonicalJson(core)).digest("hex");
  if (digest(root.contentDigest) !== contentDigest) throw new Error("dependency attestation content digest mismatch");
  return Object.freeze({ ...core, contentDigest });
}

/** Only a producer with verified source context may persist this envelope. */
export function createEngineeringEvidenceDependencyAttestationV1(input: Omit<EngineeringEvidenceDependencyAttestationV1, "contractVersion" | "contentDigest">): EngineeringEvidenceDependencyAttestationV1 {
  const core = { ...input, contractVersion: 1 as const };
  return parseEngineeringEvidenceDependencyAttestationV1({ ...core, contentDigest: createHash("sha256").update(canonicalJson(core)).digest("hex") });
}
