import { readFile } from "node:fs/promises";

export const RUNTIME_BUILD_IDENTITY_SCHEMA = "planloop.runtime-build-identity" as const;
const MAX_BUILD_ARTIFACT_BYTES = 2_048;
const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const SAFE_BRANCH_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,253}[A-Za-z0-9])?$/u;

export interface RuntimeBuildIdentity {
  schema: typeof RUNTIME_BUILD_IDENTITY_SCHEMA;
  version: 1;
  status: "PROVEN" | "UNPROVEN";
  commitSha: string | null;
  branch: string | null;
}

function unprovenRuntimeBuildIdentity(): RuntimeBuildIdentity {
  return {
    schema: RUNTIME_BUILD_IDENTITY_SCHEMA,
    version: 1,
    status: "UNPROVEN",
    commitSha: null,
    branch: null,
  };
}

function canonicalCommitSha(value: unknown): string | null {
  return typeof value === "string" && GIT_COMMIT_SHA_PATTERN.test(value) ? value : null;
}

function canonicalBranch(value: unknown): string | null {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 255 || !SAFE_BRANCH_PATTERN.test(value)) return null;
  if (value.includes("..") || value.includes("//") || value.includes("@{") || value.includes("/.") || value.endsWith(".lock")) return null;
  return value;
}

export function runtimeBuildIdentityFromBuildEnvironment(env: {
  ZEABUR_GIT_COMMIT_SHA?: string;
  ZEABUR_GIT_BRANCH?: string;
  RAILWAY_GIT_COMMIT_SHA?: string;
  RAILWAY_GIT_BRANCH?: string;
}): RuntimeBuildIdentity {
  const platformMetadata = [
    [env.ZEABUR_GIT_COMMIT_SHA, env.ZEABUR_GIT_BRANCH],
    [env.RAILWAY_GIT_COMMIT_SHA, env.RAILWAY_GIT_BRANCH],
  ];
  let identity: { commitSha: string; branch: string } | undefined;
  for (const [rawCommitSha, rawBranch] of platformMetadata) {
    if (!rawCommitSha && !rawBranch) continue;
    const commitSha = canonicalCommitSha(rawCommitSha);
    const branch = canonicalBranch(rawBranch);
    // A platform must provide the complete pair. Multiple pairs must agree.
    if (!commitSha || !branch) return unprovenRuntimeBuildIdentity();
    if (identity && (identity.commitSha !== commitSha || identity.branch !== branch)) {
      return unprovenRuntimeBuildIdentity();
    }
    identity = { commitSha, branch };
  }
  if (!identity) return unprovenRuntimeBuildIdentity();
  return {
    schema: RUNTIME_BUILD_IDENTITY_SCHEMA,
    version: 1,
    status: "PROVEN",
    ...identity,
  };
}

export function parseRuntimeBuildIdentityArtifact(value: unknown): RuntimeBuildIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return unprovenRuntimeBuildIdentity();
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const expectedKeys = ["branch", "commitSha", "schema", "status", "version"];
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) return unprovenRuntimeBuildIdentity();
  if (record.schema !== RUNTIME_BUILD_IDENTITY_SCHEMA || record.version !== 1) return unprovenRuntimeBuildIdentity();
  if (record.status === "UNPROVEN" && record.commitSha === null && record.branch === null) return unprovenRuntimeBuildIdentity();
  if (record.status !== "PROVEN") return unprovenRuntimeBuildIdentity();

  const commitSha = canonicalCommitSha(record.commitSha);
  const branch = canonicalBranch(record.branch);
  if (!commitSha || !branch) return unprovenRuntimeBuildIdentity();
  return {
    schema: RUNTIME_BUILD_IDENTITY_SCHEMA,
    version: 1,
    status: "PROVEN",
    commitSha,
    branch,
  };
}

export async function readRuntimeBuildIdentityArtifact(fileUrl: URL): Promise<RuntimeBuildIdentity> {
  try {
    const contents = await readFile(fileUrl, "utf8");
    if (Buffer.byteLength(contents, "utf8") > MAX_BUILD_ARTIFACT_BYTES) return unprovenRuntimeBuildIdentity();
    return parseRuntimeBuildIdentityArtifact(JSON.parse(contents) as unknown);
  } catch {
    return unprovenRuntimeBuildIdentity();
  }
}
