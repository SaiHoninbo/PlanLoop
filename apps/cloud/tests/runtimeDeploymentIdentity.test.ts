import { describe, expect, it } from "vitest";
import { readCloudRuntimeDeploymentIdentity } from "../src/runtimeDeploymentIdentity.js";

const cloudBinding = {
  target: "CLOUD",
  providerId: "RAILWAY",
  projectId: "11111111-1111-4111-8111-111111111111",
  projectName: "PlanLoop Production",
  environmentId: "22222222-2222-4222-8222-222222222222",
  environmentName: "production",
  serviceId: "33333333-3333-4333-8333-333333333333",
  serviceName: "cloud-api",
  repository: "SaiHoninbo/PlanLoop",
  branch: "main",
};
const nativeBinding = {
  ...cloudBinding,
  target: "NATIVE_MCP",
  serviceId: "44444444-4444-4444-8444-444444444444",
  serviceName: "native-mcp",
};

const cloudBuildIdentity = {
  schema: "planloop.runtime-build-identity",
  version: 2,
  status: "PROVEN",
  commitSha: "a".repeat(40),
  branch: "main",
  sourceRepository: "saihoninbo/planloop",
  deployment: {
    projectId: cloudBinding.projectId,
    environmentId: cloudBinding.environmentId,
    environmentName: cloudBinding.environmentName,
    serviceId: cloudBinding.serviceId,
  },
  rebindCompatibilityContract: "planloop.repository-rebind/v1",
};

describe("Cloud runtime deployment identity", () => {
  it("fails closed when the separate service bindings are absent or malformed", () => {
    expect(readCloudRuntimeDeploymentIdentity({} as NodeJS.ProcessEnv)).toMatchObject({ target: "CLOUD", status: "UNPROVEN", identity: null });
    expect(readCloudRuntimeDeploymentIdentity({ PLANLOOP_DEPLOYMENT_TARGET_BINDINGS_JSON: "{}" } as NodeJS.ProcessEnv))
      .toMatchObject({ target: "CLOUD", status: "UNPROVEN", identity: null });
  });

  it("proves only the Cloud binding that matches Railway runtime metadata", () => {
    const env = {
      PLANLOOP_DEPLOYMENT_TARGET_BINDINGS_JSON: JSON.stringify({ CLOUD: cloudBinding, NATIVE_MCP: nativeBinding }),
      RAILWAY_PROJECT_ID: cloudBinding.projectId,
      RAILWAY_PROJECT_NAME: cloudBinding.projectName,
      RAILWAY_ENVIRONMENT_ID: cloudBinding.environmentId,
      RAILWAY_ENVIRONMENT_NAME: cloudBinding.environmentName,
      RAILWAY_SERVICE_ID: cloudBinding.serviceId,
      RAILWAY_SERVICE_NAME: cloudBinding.serviceName,
      RAILWAY_DEPLOYMENT_ID: "55555555-5555-4555-8555-555555555555",
      RAILWAY_GIT_COMMIT_SHA: "a".repeat(40),
      RAILWAY_GIT_BRANCH: "main",
      RAILWAY_GIT_REPO_OWNER: "SaiHoninbo",
      RAILWAY_GIT_REPO_NAME: "PlanLoop",
      RAILWAY_GIT_TREE_SHA: "b".repeat(40),
    } as NodeJS.ProcessEnv;
    expect(readCloudRuntimeDeploymentIdentity(env, cloudBuildIdentity)).toMatchObject({
      target: "CLOUD",
      status: "PROVEN",
      identity: { ...cloudBinding, repository: cloudBinding.repository.toLowerCase() },
    });
  });

  it("does not accept the Native MCP service identity for Cloud", () => {
    const env = {
      PLANLOOP_DEPLOYMENT_TARGET_BINDINGS_JSON: JSON.stringify({ CLOUD: cloudBinding, NATIVE_MCP: nativeBinding }),
      RAILWAY_PROJECT_ID: nativeBinding.projectId,
      RAILWAY_PROJECT_NAME: nativeBinding.projectName,
      RAILWAY_ENVIRONMENT_ID: nativeBinding.environmentId,
      RAILWAY_ENVIRONMENT_NAME: nativeBinding.environmentName,
      RAILWAY_SERVICE_ID: nativeBinding.serviceId,
      RAILWAY_SERVICE_NAME: nativeBinding.serviceName,
      RAILWAY_DEPLOYMENT_ID: "55555555-5555-4555-8555-555555555555",
      RAILWAY_GIT_COMMIT_SHA: "a".repeat(40),
      RAILWAY_GIT_BRANCH: "main",
      RAILWAY_GIT_REPO_OWNER: "SaiHoninbo",
      RAILWAY_GIT_REPO_NAME: "PlanLoop",
      RAILWAY_GIT_TREE_SHA: "b".repeat(40),
    } as NodeJS.ProcessEnv;
    expect(readCloudRuntimeDeploymentIdentity(env, cloudBuildIdentity)).toMatchObject({ target: "CLOUD", status: "UNPROVEN", identity: null });
  });
});
