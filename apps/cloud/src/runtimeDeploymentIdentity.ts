import {
  createRuntimeDeploymentIdentityV1,
  parseRuntimeDeploymentIdentityV1,
  type DeploymentIdentityV1,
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

export const CLOUD_RUNTIME_DEPLOYMENT_ENVIRONMENT_NAMES = Object.freeze(["production", "staging"] as const);
export type CloudRuntimeDeploymentEnvironmentName = typeof CLOUD_RUNTIME_DEPLOYMENT_ENVIRONMENT_NAMES[number];

export const PLANLOOP_CLOUD_RUNTIME_ID = "planloop-cloud" as const;
export const PLANLOOP_CLOUD_STAGING_SERVICE_NAME = "PlanLoop" as const;
export const PLANLOOP_CLOUD_STAGING_BRANCH = "codex/planloop-capability-staging-20261022" as const;

export function isCloudRuntimeDeploymentEnvironmentName(value: unknown): value is CloudRuntimeDeploymentEnvironmentName {
  return typeof value === "string"
    && CLOUD_RUNTIME_DEPLOYMENT_ENVIRONMENT_NAMES.includes(value as CloudRuntimeDeploymentEnvironmentName);
}

/** Bind Cloud runtime identities to the canonical production service or the scoped Staging service. */
export function isPlanLoopCloudRuntimeDeploymentIdentity(identity: DeploymentIdentityV1): boolean {
  if (identity.providerId !== "RAILWAY" || identity.projectName !== "PlanLoop-Cloud") return false;
  if (identity.environmentName === "production") {
    return identity.serviceName === PLANLOOP_CLOUD_RUNTIME_ID && identity.branch === "main";
  }
  return identity.environmentName === "staging"
    && identity.serviceName === PLANLOOP_CLOUD_STAGING_SERVICE_NAME
    && identity.branch === PLANLOOP_CLOUD_STAGING_BRANCH;
}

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
