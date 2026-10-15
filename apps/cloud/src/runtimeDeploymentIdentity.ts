import {
  createRuntimeDeploymentIdentityV1,
  parseRuntimeDeploymentIdentityV1,
  type RuntimeDeploymentIdentityV1,
} from "@planloop/shared-contracts";
import { parseRuntimeBuildIdentityArtifact } from "./runtimeBuildIdentity.js";

export type RailwayRuntimeEnvironment = {
  RAILWAY_PROJECT_ID?: string;
  RAILWAY_PROJECT_NAME?: string;
  RAILWAY_ENVIRONMENT_ID?: string;
  RAILWAY_ENVIRONMENT_NAME?: string;
  RAILWAY_SERVICE_ID?: string;
  RAILWAY_SERVICE_NAME?: string;
  RAILWAY_DEPLOYMENT_ID?: string;
};

function unproven(): RuntimeDeploymentIdentityV1 {
  return createRuntimeDeploymentIdentityV1(null);
}

/** Railway-specific environment adapter into the provider-neutral identity contract. */
export function runtimeDeploymentIdentityFromEnvironment(
  buildIdentityValue: unknown,
  env: RailwayRuntimeEnvironment,
): RuntimeDeploymentIdentityV1 {
  try {
    const buildIdentity = parseRuntimeBuildIdentityArtifact(buildIdentityValue);
    if (buildIdentity.status !== "PROVEN" || !buildIdentity.commitSha || !buildIdentity.branch) return unproven();
    return parseRuntimeDeploymentIdentityV1(createRuntimeDeploymentIdentityV1({
      providerId: "RAILWAY",
      projectId: env.RAILWAY_PROJECT_ID,
      projectName: env.RAILWAY_PROJECT_NAME,
      environmentId: env.RAILWAY_ENVIRONMENT_ID,
      environmentName: env.RAILWAY_ENVIRONMENT_NAME,
      serviceId: env.RAILWAY_SERVICE_ID,
      serviceName: env.RAILWAY_SERVICE_NAME,
      deploymentId: env.RAILWAY_DEPLOYMENT_ID,
      commitSha: buildIdentity.commitSha,
      branch: buildIdentity.branch,
    }));
  } catch {
    return unproven();
  }
}
