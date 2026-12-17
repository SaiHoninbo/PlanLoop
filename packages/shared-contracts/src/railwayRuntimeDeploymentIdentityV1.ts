import {
  createDeploymentIdentityV1,
  createDeploymentIdentityExpectationV1,
  createRuntimeDeploymentIdentityV1,
  type DeploymentIdentityExpectationV1,
  type DeploymentTargetV1,
  type RuntimeDeploymentIdentityV1,
} from "./deploymentIdentityV1.js";

/** Railway's per-deployment environment values used to construct runtime identity. */
export interface RailwayRuntimeDeploymentEnvironmentV1 {
  RAILWAY_PROJECT_ID?: string;
  RAILWAY_PROJECT_NAME?: string;
  RAILWAY_ENVIRONMENT_ID?: string;
  RAILWAY_ENVIRONMENT_NAME?: string;
  RAILWAY_SERVICE_ID?: string;
  RAILWAY_SERVICE_NAME?: string;
  RAILWAY_DEPLOYMENT_ID?: string;
  RAILWAY_GIT_COMMIT_SHA?: string;
  RAILWAY_GIT_BRANCH?: string;
  RAILWAY_GIT_REPO_OWNER?: string;
  RAILWAY_GIT_REPO_NAME?: string;
  /** Optional provider or build-pipeline supplied tree identity. */
  RAILWAY_GIT_TREE_SHA?: string;
}

/**
 * Builds a target-scoped identity from Railway's runtime environment.
 * Every immutable target field is compared with explicit configuration.
 * Missing, malformed, or mismatched metadata fails closed as UNPROVEN.
 */
export function runtimeDeploymentIdentityFromRailwayEnvironment(
  target: DeploymentTargetV1,
  expectedBindingValue: DeploymentIdentityExpectationV1,
  env: RailwayRuntimeDeploymentEnvironmentV1,
): RuntimeDeploymentIdentityV1 {
  try {
    const expectation = createDeploymentIdentityExpectationV1(expectedBindingValue);
    if (expectation.target !== target) return createRuntimeDeploymentIdentityV1(target, null);

    const repository = env.RAILWAY_GIT_REPO_OWNER && env.RAILWAY_GIT_REPO_NAME
      ? `${env.RAILWAY_GIT_REPO_OWNER}/${env.RAILWAY_GIT_REPO_NAME}`
      : null;
    const identity = createDeploymentIdentityV1({
      target,
      providerId: "RAILWAY",
      projectId: env.RAILWAY_PROJECT_ID,
      projectName: env.RAILWAY_PROJECT_NAME,
      environmentId: env.RAILWAY_ENVIRONMENT_ID,
      environmentName: env.RAILWAY_ENVIRONMENT_NAME,
      serviceId: env.RAILWAY_SERVICE_ID,
      serviceName: env.RAILWAY_SERVICE_NAME,
      repository,
      branch: env.RAILWAY_GIT_BRANCH,
      deploymentId: env.RAILWAY_DEPLOYMENT_ID,
      commitSha: env.RAILWAY_GIT_COMMIT_SHA,
      sourceTree: env.RAILWAY_GIT_TREE_SHA ?? null,
    }, expectation);
    return createRuntimeDeploymentIdentityV1(target, identity, expectation);
  } catch {
    return createRuntimeDeploymentIdentityV1(target, null);
  }
}
