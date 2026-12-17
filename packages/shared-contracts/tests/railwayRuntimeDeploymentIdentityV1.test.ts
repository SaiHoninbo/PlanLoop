import { describe, expect, it } from "vitest";
import {
  runtimeDeploymentIdentityFromRailwayEnvironment,
  type RailwayRuntimeDeploymentEnvironmentV1,
} from "../src/railwayRuntimeDeploymentIdentityV1.js";
import type { DeploymentTargetBindingV1, DeploymentTargetV1 } from "../src/deploymentIdentityV1.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const environmentId = "22222222-2222-4222-8222-222222222222";
const cloudServiceId = "33333333-3333-4333-8333-333333333333";
const nativeServiceId = "44444444-4444-4444-8444-444444444444";
const deploymentId = "55555555-5555-4555-8555-555555555555";
const commitSha = "a".repeat(40);
const sourceTree = "b".repeat(40);

function binding(target: DeploymentTargetV1, serviceId: string, serviceName: string): DeploymentTargetBindingV1 {
  return {
    target,
    providerId: "RAILWAY",
    projectId,
    projectName: "PlanLoop Production",
    environmentId,
    environmentName: "production",
    serviceId,
    serviceName,
    repository: "SaiHoninbo/PlanLoop",
    branch: "main",
  };
}

const cloudBinding = binding("CLOUD", cloudServiceId, "cloud-api");
const nativeBinding = binding("NATIVE_MCP", nativeServiceId, "native-mcp");

function environment(service: DeploymentTargetBindingV1, overrides: Partial<RailwayRuntimeDeploymentEnvironmentV1> = {}) {
  return {
    RAILWAY_PROJECT_ID: service.projectId,
    RAILWAY_PROJECT_NAME: service.projectName,
    RAILWAY_ENVIRONMENT_ID: service.environmentId,
    RAILWAY_ENVIRONMENT_NAME: service.environmentName,
    RAILWAY_SERVICE_ID: service.serviceId,
    RAILWAY_SERVICE_NAME: service.serviceName,
    RAILWAY_DEPLOYMENT_ID: deploymentId,
    RAILWAY_GIT_COMMIT_SHA: commitSha,
    RAILWAY_GIT_BRANCH: service.branch,
    RAILWAY_GIT_REPO_OWNER: "SaiHoninbo",
    RAILWAY_GIT_REPO_NAME: "PlanLoop",
    ...overrides,
  };
}

describe("Railway runtime deployment identity source", () => {
  it.each([
    ["CLOUD", cloudBinding],
    ["NATIVE_MCP", nativeBinding],
  ] as const)("builds a proven %s identity from explicit target configuration", (target, targetBinding) => {
    const result = runtimeDeploymentIdentityFromRailwayEnvironment(target, targetBinding, environment(targetBinding));
    expect(result).toMatchObject({
      target,
      status: "PROVEN",
      identity: {
        target,
        providerId: "RAILWAY",
        projectId,
        environmentId,
        serviceId: targetBinding.serviceId,
        deploymentId,
        commitSha,
        sourceTree: null,
      },
    });
  });

  it("includes the source tree when Railway build metadata exposes it", () => {
    const result = runtimeDeploymentIdentityFromRailwayEnvironment("CLOUD", cloudBinding, environment(cloudBinding, {
      RAILWAY_GIT_TREE_SHA: sourceTree,
    }));
    expect(result).toMatchObject({ status: "PROVEN", identity: { sourceTree } });
  });

  it("returns UNPROVEN when the selected target and explicit binding disagree", () => {
    expect(runtimeDeploymentIdentityFromRailwayEnvironment("CLOUD", nativeBinding, environment(nativeBinding)))
      .toMatchObject({ target: "CLOUD", status: "UNPROVEN", identity: null });
  });

  it("returns UNPROVEN when any immutable Railway target field differs", () => {
    for (const overrides of [
      { RAILWAY_PROJECT_ID: "66666666-6666-4666-8666-666666666666" },
      { RAILWAY_ENVIRONMENT_ID: "66666666-6666-4666-8666-666666666666" },
      { RAILWAY_SERVICE_ID: "66666666-6666-4666-8666-666666666666" },
      { RAILWAY_SERVICE_NAME: "unexpected-service" },
      { RAILWAY_GIT_BRANCH: "release" },
      { RAILWAY_GIT_REPO_OWNER: "attacker" },
    ]) {
      expect(runtimeDeploymentIdentityFromRailwayEnvironment("CLOUD", cloudBinding, environment(cloudBinding, overrides)))
        .toMatchObject({ status: "UNPROVEN", identity: null });
    }
  });

  it("returns UNPROVEN when deployment or source identity is absent or malformed", () => {
    for (const overrides of [
      { RAILWAY_DEPLOYMENT_ID: undefined },
      { RAILWAY_GIT_COMMIT_SHA: undefined },
      { RAILWAY_GIT_BRANCH: undefined },
      { RAILWAY_GIT_REPO_NAME: undefined },
      { RAILWAY_GIT_TREE_SHA: "invalid-tree" },
    ]) {
      expect(runtimeDeploymentIdentityFromRailwayEnvironment("NATIVE_MCP", nativeBinding, environment(nativeBinding, overrides)))
        .toMatchObject({ target: "NATIVE_MCP", status: "UNPROVEN", identity: null });
    }
  });

  it("can enforce the exact deployment ID, commit, and tree from a trusted event", () => {
    const expected = { ...cloudBinding, deploymentId, commitSha, sourceTree };
    const matchingEnvironment = environment(cloudBinding, { RAILWAY_GIT_TREE_SHA: sourceTree });
    expect(runtimeDeploymentIdentityFromRailwayEnvironment("CLOUD", expected, matchingEnvironment))
      .toMatchObject({ status: "PROVEN", identity: { deploymentId, commitSha, sourceTree } });

    expect(runtimeDeploymentIdentityFromRailwayEnvironment("CLOUD", { ...expected, commitSha: "c".repeat(40) }, matchingEnvironment))
      .toMatchObject({ status: "UNPROVEN", identity: null });
    expect(runtimeDeploymentIdentityFromRailwayEnvironment("CLOUD", { ...expected, deploymentId: "66666666-6666-4666-8666-666666666666" }, matchingEnvironment))
      .toMatchObject({ status: "UNPROVEN", identity: null });
  });
});
