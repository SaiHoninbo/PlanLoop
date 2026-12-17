import {
  createDeploymentTargetBindingsV1,
  createRuntimeDeploymentIdentityV1,
  runtimeDeploymentIdentityFromRailwayEnvironment,
  type DeploymentIdentityV1,
  type DeploymentTargetBindingsV1,
  type RuntimeDeploymentIdentityV1,
  type RailwayRuntimeDeploymentEnvironmentV1,
} from "@planloop/shared-contracts";
import { parseRuntimeBuildIdentityArtifact, type RuntimeBuildIdentity } from "./runtimeBuildIdentity.js";

export const PLANLOOP_CLOUD_RUNTIME_ID = "planloop-cloud" as const;
export type CloudRuntimeDeploymentEnvironmentName = "production";

export function deploymentTargetBindingsFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): DeploymentTargetBindingsV1 | null {
  try {
    const raw = env.PLANLOOP_DEPLOYMENT_TARGET_BINDINGS_JSON?.trim();
    if (!raw) return null;
    return createDeploymentTargetBindingsV1(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Builds Cloud's runtime identity from the immutable build artifact and the
 * active Railway instance metadata. Source commit, branch and repository come
 * from the build artifact; Railway supplies the live service and deployment
 * IDs. The source tree is completed independently by the verified GitHub
 * commit resolver and target-bound custody record.
 */
export function readCloudRuntimeDeploymentIdentity(
  env: NodeJS.ProcessEnv = process.env,
  buildIdentityValue: unknown = null,
): RuntimeDeploymentIdentityV1 {
  try {
    const bindings = deploymentTargetBindingsFromEnvironment(env);
    if (!bindings) return createRuntimeDeploymentIdentityV1("CLOUD", null);
    const buildIdentity: RuntimeBuildIdentity = parseRuntimeBuildIdentityArtifact(buildIdentityValue);
    if (buildIdentity.status !== "PROVEN" || !buildIdentity.sourceRepository || !buildIdentity.deployment) {
      return createRuntimeDeploymentIdentityV1("CLOUD", null);
    }
    const [owner, name] = buildIdentity.sourceRepository.split("/");
    const runtimeRepo = env.RAILWAY_GIT_REPO_OWNER && env.RAILWAY_GIT_REPO_NAME
      ? `${env.RAILWAY_GIT_REPO_OWNER}/${env.RAILWAY_GIT_REPO_NAME}`.toLowerCase()
      : null;
    if (!owner || !name
      || (env.RAILWAY_PROJECT_ID && env.RAILWAY_PROJECT_ID.toLowerCase() !== buildIdentity.deployment.projectId)
      || (env.RAILWAY_ENVIRONMENT_ID && env.RAILWAY_ENVIRONMENT_ID.toLowerCase() !== buildIdentity.deployment.environmentId)
      || (env.RAILWAY_SERVICE_ID && env.RAILWAY_SERVICE_ID.toLowerCase() !== buildIdentity.deployment.serviceId)
      || (env.RAILWAY_GIT_COMMIT_SHA && env.RAILWAY_GIT_COMMIT_SHA.toLowerCase() !== buildIdentity.commitSha)
      || (env.RAILWAY_GIT_BRANCH && env.RAILWAY_GIT_BRANCH !== buildIdentity.branch)
      || (runtimeRepo && runtimeRepo !== buildIdentity.sourceRepository)) return createRuntimeDeploymentIdentityV1("CLOUD", null);
    const railwayEnvironment: RailwayRuntimeDeploymentEnvironmentV1 = {
      RAILWAY_PROJECT_ID: env.RAILWAY_PROJECT_ID,
      RAILWAY_PROJECT_NAME: env.RAILWAY_PROJECT_NAME,
      RAILWAY_ENVIRONMENT_ID: env.RAILWAY_ENVIRONMENT_ID,
      RAILWAY_ENVIRONMENT_NAME: env.RAILWAY_ENVIRONMENT_NAME,
      RAILWAY_SERVICE_ID: env.RAILWAY_SERVICE_ID,
      RAILWAY_SERVICE_NAME: env.RAILWAY_SERVICE_NAME,
      RAILWAY_DEPLOYMENT_ID: env.RAILWAY_DEPLOYMENT_ID,
      RAILWAY_GIT_COMMIT_SHA: env.RAILWAY_GIT_COMMIT_SHA ?? buildIdentity.commitSha ?? undefined,
      RAILWAY_GIT_BRANCH: env.RAILWAY_GIT_BRANCH ?? buildIdentity.branch ?? undefined,
      RAILWAY_GIT_REPO_OWNER: env.RAILWAY_GIT_REPO_OWNER ?? owner,
      RAILWAY_GIT_REPO_NAME: env.RAILWAY_GIT_REPO_NAME ?? name,
      RAILWAY_GIT_TREE_SHA: env.RAILWAY_GIT_TREE_SHA,
    };
    return runtimeDeploymentIdentityFromRailwayEnvironment("CLOUD", bindings.CLOUD, railwayEnvironment);
  } catch {
    return createRuntimeDeploymentIdentityV1("CLOUD", null);
  }
}

export function isCloudRuntimeDeploymentEnvironmentName(value: string): value is CloudRuntimeDeploymentEnvironmentName {
  return value === "production";
}

export function isPlanLoopCloudRuntimeDeploymentIdentity(value: DeploymentIdentityV1): boolean {
  return value.target === "CLOUD"
    && value.providerId === "RAILWAY"
    && value.repository === "saihoninbo/planloop"
    && value.branch === "main";
}
