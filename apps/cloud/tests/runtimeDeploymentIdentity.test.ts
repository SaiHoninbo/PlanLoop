import { describe, expect, it } from "vitest";
import { runtimeBuildIdentityFromBuildEnvironment } from "../src/runtimeBuildIdentity.js";
import {
  isCloudRuntimeDeploymentEnvironmentName,
  isPlanLoopCloudRuntimeDeploymentIdentity,
  runtimeDeploymentIdentityFromEnvironment,
} from "../src/runtimeDeploymentIdentity.js";

const commitSha = "e90ca3d320ba25e851a30f370f54d99f7cb803b3";
const railway = {
  RAILWAY_PROJECT_ID: "project-1",
  RAILWAY_PROJECT_NAME: "PlanLoop-Cloud",
  RAILWAY_ENVIRONMENT_ID: "environment-1",
  RAILWAY_ENVIRONMENT_NAME: "production",
  RAILWAY_SERVICE_ID: "service-1",
  RAILWAY_SERVICE_NAME: "planloop-cloud",
  RAILWAY_DEPLOYMENT_ID: "deployment-1",
};

describe("Railway deployment identity adapter", () => {
  it("maps Railway runtime coordinates and provider-neutral build metadata", () => {
    const buildIdentity = runtimeBuildIdentityFromBuildEnvironment({ PLANLOOP_BUILD_COMMIT_SHA: commitSha, PLANLOOP_BUILD_BRANCH: "main" });
    expect(runtimeDeploymentIdentityFromEnvironment(buildIdentity, railway)).toMatchObject({
      schema: "planloop.runtime-deployment-identity",
      version: 1,
      status: "PROVEN",
      identity: {
        providerId: "RAILWAY",
        projectId: "project-1",
        projectName: "PlanLoop-Cloud",
        environmentId: "environment-1",
        environmentName: "production",
        serviceId: "service-1",
        serviceName: "planloop-cloud",
        deploymentId: "deployment-1",
        commitSha,
        branch: "main",
      },
    });
  });

  it("returns UNPROVEN when Railway coordinates or build metadata are missing or malformed", () => {
    const goodBuild = runtimeBuildIdentityFromBuildEnvironment({ PLANLOOP_BUILD_COMMIT_SHA: commitSha, PLANLOOP_BUILD_BRANCH: "main" });
    const missingCoordinate = { ...railway, RAILWAY_DEPLOYMENT_ID: undefined };
    expect(runtimeDeploymentIdentityFromEnvironment(goodBuild, missingCoordinate)).toMatchObject({ status: "UNPROVEN", identity: null });
    expect(runtimeDeploymentIdentityFromEnvironment({ ...goodBuild, status: "UNPROVEN", commitSha: null, branch: null }, railway)).toMatchObject({ status: "UNPROVEN", identity: null });
    const invalidBuild = runtimeBuildIdentityFromBuildEnvironment({ PLANLOOP_BUILD_COMMIT_SHA: "bad", PLANLOOP_BUILD_BRANCH: "main" });
    expect(runtimeDeploymentIdentityFromEnvironment(invalidBuild, railway)).toMatchObject({ status: "UNPROVEN", identity: null });
    expect(runtimeDeploymentIdentityFromEnvironment(goodBuild, { ...railway, RAILWAY_SERVICE_NAME: "" })).toMatchObject({ status: "UNPROVEN", identity: null });
  });

  it("recognizes only the supported Cloud production and Staging evidence environments", () => {
    const buildIdentity = runtimeBuildIdentityFromBuildEnvironment({ PLANLOOP_BUILD_COMMIT_SHA: commitSha, PLANLOOP_BUILD_BRANCH: "codex/planloop-capability-staging-20261022" });
    const stagingIdentity = runtimeDeploymentIdentityFromEnvironment(buildIdentity, {
      ...railway,
      RAILWAY_ENVIRONMENT_ID: "staging-environment-1",
      RAILWAY_ENVIRONMENT_NAME: "staging",
      RAILWAY_SERVICE_NAME: "PlanLoop",
      RAILWAY_DEPLOYMENT_ID: "staging-deployment-1",
    });

    expect(stagingIdentity).toMatchObject({ status: "PROVEN", identity: { environmentName: "staging", serviceName: "PlanLoop", branch: "codex/planloop-capability-staging-20261022" } });
    expect(isPlanLoopCloudRuntimeDeploymentIdentity(stagingIdentity.identity!)).toBe(true);
    expect(isPlanLoopCloudRuntimeDeploymentIdentity({ ...stagingIdentity.identity!, branch: "main" })).toBe(false);
    expect(isCloudRuntimeDeploymentEnvironmentName("production")).toBe(true);
    expect(isCloudRuntimeDeploymentEnvironmentName("staging")).toBe(true);
    expect(isCloudRuntimeDeploymentEnvironmentName("preview")).toBe(false);
  });
});
