import { readFile } from "node:fs/promises";

export const RUNTIME_BUILD_IDENTITY_SCHEMA = "planloop.runtime-build-identity" as const;
export const RUNTIME_BUILD_IDENTITY_VERSION = 2 as const;
// Advance only for an incompatible Rebind protocol change, not for ordinary Cloud source commits.
export const REPOSITORY_REBIND_COMPATIBILITY_CONTRACT = "planloop.repository-rebind/v1" as const;
const MAX_BUILD_ARTIFACT_BYTES = 2_048;
const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const SAFE_BRANCH_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,253}[A-Za-z0-9])?$/u;
const SAFE_REPOSITORY_PART_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_ENVIRONMENT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export interface RailwayDeploymentIdentity {
  projectId: string;
  environmentId: string;
  environmentName: string;
  serviceId: string;
}

export interface RuntimeBuildIdentity {
  schema: typeof RUNTIME_BUILD_IDENTITY_SCHEMA;
  version: typeof RUNTIME_BUILD_IDENTITY_VERSION;
  status: "PROVEN" | "UNPROVEN";
  commitSha: string | null;
  branch: string | null;
  sourceRepository: string | null;
  deployment: RailwayDeploymentIdentity | null;
  rebindCompatibilityContract: typeof REPOSITORY_REBIND_COMPATIBILITY_CONTRACT;
}

function unprovenRuntimeBuildIdentity(): RuntimeBuildIdentity {
  return {
    schema: RUNTIME_BUILD_IDENTITY_SCHEMA,
    version: RUNTIME_BUILD_IDENTITY_VERSION,
    status: "UNPROVEN",
    commitSha: null,
    branch: null,
    sourceRepository: null,
    deployment: null,
    rebindCompatibilityContract: REPOSITORY_REBIND_COMPATIBILITY_CONTRACT,
  };
}

function canonicalCommitSha(value: unknown): string | null {
  return typeof value === "string" && GIT_COMMIT_SHA_PATTERN.test(value) && !/^0{40}$/u.test(value) ? value : null;
}

function canonicalBranch(value: unknown): string | null {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 255 || !SAFE_BRANCH_PATTERN.test(value)) return null;
  if (value.includes("..") || value.includes("//") || value.includes("@{") || value.includes("/.") || value.endsWith(".lock")) return null;
  return value;
}

function canonicalRepository(owner: unknown, name: unknown): string | null {
  if (typeof owner !== "string" || typeof name !== "string") return null;
  if (!SAFE_REPOSITORY_PART_PATTERN.test(owner) || !SAFE_REPOSITORY_PART_PATTERN.test(name)) return null;
  if (owner.endsWith(".") || owner.endsWith("-") || name.endsWith(".") || name.endsWith("-")) return null;
  return `${owner}/${name}`.toLowerCase();
}

function canonicalDeploymentIdentity(value: unknown): RailwayDeploymentIdentity | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const expectedKeys = ["environmentId", "environmentName", "projectId", "serviceId"];
  const keys = Object.keys(record).sort();
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) return null;
  const { projectId, environmentId, environmentName, serviceId } = record;
  if (typeof projectId !== "string" || !UUID_PATTERN.test(projectId)
      || typeof environmentId !== "string" || !UUID_PATTERN.test(environmentId)
      || typeof serviceId !== "string" || !UUID_PATTERN.test(serviceId)
      || typeof environmentName !== "string" || !SAFE_ENVIRONMENT_NAME_PATTERN.test(environmentName)) {
    return null;
  }
  return {
    projectId: projectId.toLowerCase(),
    environmentId: environmentId.toLowerCase(),
    environmentName,
    serviceId: serviceId.toLowerCase(),
  };
}

export function runtimeBuildIdentityFromBuildEnvironment(env: {
  ZEABUR_GIT_COMMIT_SHA?: string;
  ZEABUR_GIT_BRANCH?: string;
  RAILWAY_GIT_COMMIT_SHA?: string;
  RAILWAY_GIT_BRANCH?: string;
  RAILWAY_GIT_REPO_OWNER?: string;
  RAILWAY_GIT_REPO_NAME?: string;
  RAILWAY_PROJECT_ID?: string;
  RAILWAY_ENVIRONMENT_ID?: string;
  RAILWAY_ENVIRONMENT_NAME?: string;
  RAILWAY_SERVICE_ID?: string;
}): RuntimeBuildIdentity {
  const platformMetadata = [
    {
      commitSha: env.ZEABUR_GIT_COMMIT_SHA,
      branch: env.ZEABUR_GIT_BRANCH,
      repository: null,
      repositoryMetadataPresent: false,
      deployment: null,
      deploymentMetadataPresent: false,
      requiredRepository: false,
    },
    {
      commitSha: env.RAILWAY_GIT_COMMIT_SHA,
      branch: env.RAILWAY_GIT_BRANCH,
      repository: canonicalRepository(env.RAILWAY_GIT_REPO_OWNER, env.RAILWAY_GIT_REPO_NAME),
      repositoryMetadataPresent: Boolean(env.RAILWAY_GIT_REPO_OWNER || env.RAILWAY_GIT_REPO_NAME),
      deployment: canonicalDeploymentIdentity({
        projectId: env.RAILWAY_PROJECT_ID,
        environmentId: env.RAILWAY_ENVIRONMENT_ID,
        environmentName: env.RAILWAY_ENVIRONMENT_NAME,
        serviceId: env.RAILWAY_SERVICE_ID,
      }),
      deploymentMetadataPresent: Boolean(
        env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_SERVICE_ID,
      ),
      requiredRepository: true,
    },
  ];
  let identity: {
    commitSha: string;
    branch: string;
    sourceRepository: string | null;
    deployment: RailwayDeploymentIdentity | null;
  } | undefined;
  for (const metadata of platformMetadata) {
    const metadataPresent = Boolean(
      metadata.commitSha || metadata.branch || metadata.repositoryMetadataPresent || metadata.deploymentMetadataPresent,
    );
    if (!metadataPresent) continue;
    const commitSha = canonicalCommitSha(metadata.commitSha);
    const branch = canonicalBranch(metadata.branch);
    // A platform must provide the complete pair. Multiple pairs must agree.
    if (!commitSha || !branch) return unprovenRuntimeBuildIdentity();
    if (metadata.repositoryMetadataPresent && !metadata.repository) return unprovenRuntimeBuildIdentity();
    if (metadata.deploymentMetadataPresent && !metadata.deployment) return unprovenRuntimeBuildIdentity();
    if (metadata.requiredRepository && !metadata.repository) return unprovenRuntimeBuildIdentity();
    if (metadata.requiredRepository && !metadata.deployment) return unprovenRuntimeBuildIdentity();
    if (identity && (identity.commitSha !== commitSha || identity.branch !== branch)) {
      return unprovenRuntimeBuildIdentity();
    }
    if (identity && identity.sourceRepository && metadata.repository && identity.sourceRepository !== metadata.repository) {
      return unprovenRuntimeBuildIdentity();
    }
    if (identity && identity.deployment && metadata.deployment
        && JSON.stringify(identity.deployment) !== JSON.stringify(metadata.deployment)) {
      return unprovenRuntimeBuildIdentity();
    }
    identity = {
      commitSha,
      branch,
      sourceRepository: metadata.repository ?? identity?.sourceRepository ?? null,
      deployment: metadata.deployment ?? identity?.deployment ?? null,
    };
  }
  if (!identity) return unprovenRuntimeBuildIdentity();
  return {
    schema: RUNTIME_BUILD_IDENTITY_SCHEMA,
    version: RUNTIME_BUILD_IDENTITY_VERSION,
    status: "PROVEN",
    ...identity,
    rebindCompatibilityContract: REPOSITORY_REBIND_COMPATIBILITY_CONTRACT,
  };
}

export function parseRuntimeBuildIdentityArtifact(value: unknown): RuntimeBuildIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return unprovenRuntimeBuildIdentity();
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const expectedKeys = ["branch", "commitSha", "deployment", "rebindCompatibilityContract", "schema", "sourceRepository", "status", "version"];
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) return unprovenRuntimeBuildIdentity();
  if (record.schema !== RUNTIME_BUILD_IDENTITY_SCHEMA || record.version !== RUNTIME_BUILD_IDENTITY_VERSION) return unprovenRuntimeBuildIdentity();
  if (record.rebindCompatibilityContract !== REPOSITORY_REBIND_COMPATIBILITY_CONTRACT) return unprovenRuntimeBuildIdentity();
  if (record.status === "UNPROVEN" && record.commitSha === null && record.branch === null
      && record.sourceRepository === null && record.deployment === null) {
    return unprovenRuntimeBuildIdentity();
  }
  if (record.status !== "PROVEN") return unprovenRuntimeBuildIdentity();

  const commitSha = canonicalCommitSha(record.commitSha);
  const branch = canonicalBranch(record.branch);
  if (!commitSha || !branch) return unprovenRuntimeBuildIdentity();
  const sourceRepository = record.sourceRepository === null
    ? null
    : (() => {
      if (typeof record.sourceRepository !== "string" || record.sourceRepository !== record.sourceRepository.toLowerCase()) return null;
      const parts = record.sourceRepository.split("/");
      return parts.length === 2 ? canonicalRepository(parts[0], parts[1]) : null;
    })();
  if (record.sourceRepository !== null && sourceRepository === null) return unprovenRuntimeBuildIdentity();
  const deployment = record.deployment === null ? null : canonicalDeploymentIdentity(record.deployment);
  if (record.deployment !== null && deployment === null) return unprovenRuntimeBuildIdentity();
  return {
    schema: RUNTIME_BUILD_IDENTITY_SCHEMA,
    version: RUNTIME_BUILD_IDENTITY_VERSION,
    status: "PROVEN",
    commitSha,
    branch,
    sourceRepository,
    deployment,
    rebindCompatibilityContract: REPOSITORY_REBIND_COMPATIBILITY_CONTRACT,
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
