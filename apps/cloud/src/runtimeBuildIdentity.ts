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
  PLANLOOP_BUILD_COMMIT_SHA?: string;
  PLANLOOP_BUILD_BRANCH?: string;
  RAILWAY_GIT_COMMIT_SHA?: string;
  RAILWAY_GIT_BRANCH?: string;
  ZEABUR_GIT_COMMIT_SHA?: string;
  ZEABUR_GIT_BRANCH?: string;
}): RuntimeBuildIdentity {
  // Provider values are available to the image build, while PLANLOOP_* remains
  // the normalized input used by existing callers. If more than one source is
  // present, require them to agree instead of silently preferring one.
  const commitValues = [env.PLANLOOP_BUILD_COMMIT_SHA, env.RAILWAY_GIT_COMMIT_SHA, env.ZEABUR_GIT_COMMIT_SHA]
    .filter((value): value is string => value !== undefined);
  const branchValues = [env.PLANLOOP_BUILD_BRANCH, env.RAILWAY_GIT_BRANCH, env.ZEABUR_GIT_BRANCH]
    .filter((value): value is string => value !== undefined);
  const commits = commitValues.map(canonicalCommitSha);
  const branches = branchValues.map(canonicalBranch);
  if (commits.some(value => value === null) || branches.some(value => value === null)) return unprovenRuntimeBuildIdentity();
  const uniqueCommits = new Set(commits);
  const uniqueBranches = new Set(branches);
  const commitSha = uniqueCommits.size === 1 ? commits[0] : null;
  const branch = uniqueBranches.size === 1 ? branches[0] : null;
  if (!commitSha || !branch) return unprovenRuntimeBuildIdentity();
  return {
    schema: RUNTIME_BUILD_IDENTITY_SCHEMA,
    version: 1,
    status: "PROVEN",
    commitSha,
    branch,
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
