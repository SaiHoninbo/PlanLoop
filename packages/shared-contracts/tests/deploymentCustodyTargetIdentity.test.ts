import { describe, expect, it } from "vitest";
import {
  createDeploymentIdentityV1,
  createDeploymentTargetBindingsV1,
  createDeploymentCustodyRecord,
  parseDeploymentCustodyRecord,
  type DeploymentTargetBindingV1,
} from "../src/index.js";

const bindings = createDeploymentTargetBindingsV1({
  CLOUD: {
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
  },
  NATIVE_MCP: {
    target: "NATIVE_MCP",
    providerId: "RAILWAY",
    projectId: "11111111-1111-4111-8111-111111111111",
    projectName: "PlanLoop Production",
    environmentId: "22222222-2222-4222-8222-222222222222",
    environmentName: "production",
    serviceId: "44444444-4444-4444-8444-444444444444",
    serviceName: "native-mcp",
    repository: "SaiHoninbo/PlanLoop",
    branch: "main",
  },
});
const cloudEventAudience = "planloop.deployment-custody.cloud:run:101:attempt:1:deployment:3001:status:4001";

function identity(binding: DeploymentTargetBindingV1) {
  return createDeploymentIdentityV1({
    ...binding,
    deploymentId: binding.target === "CLOUD" ? "55555555-5555-4555-8555-555555555555" : "66666666-6666-4666-8666-666666666666",
    commitSha: "a".repeat(40),
    sourceTree: "b".repeat(40),
  }, binding);
}

describe("deployment custody target identity extension", () => {
  it("preserves legacy V1 records while target-bound records use V2", () => {
    const legacy = createDeploymentCustodyRecord("77777777-7777-4777-8777-777777777777", {
      deploymentId: "55555555-5555-4555-8555-555555555555",
      environment: "production",
      service: "cloud-api",
      sourceCommit: "a".repeat(40),
      sourceTree: "b".repeat(40),
      sourceDiffDigest: "c".repeat(64),
      buildContextDigest: "d".repeat(64),
      imageDigest: `sha256:${"e".repeat(64)}`,
      runtimeManifestDigest: "f".repeat(64),
    });
    expect(legacy.contractVersion).toBe("DEPLOYMENT_CUSTODY_V1");
    expect(parseDeploymentCustodyRecord(legacy)).toEqual(legacy);

    const cloud = identity(bindings.CLOUD);
    const targetBound = createDeploymentCustodyRecord("77777777-7777-4777-8777-777777777777", {
      deploymentId: cloud.deploymentId,
      environment: cloud.environmentName,
      service: cloud.serviceName,
      sourceCommit: cloud.commitSha,
      sourceTree: cloud.sourceTree,
      sourceDiffDigest: "c".repeat(64),
      buildContextDigest: "d".repeat(64),
      imageDigest: `sha256:${"e".repeat(64)}`,
      runtimeManifestDigest: "f".repeat(64),
      targetIdentity: cloud,
      trustEvidence: {
        issuer: "https://token.actions.githubusercontent.com",
        repository: "saihoninbo/planloop",
        repositoryId: "1302331945",
        repositoryOwnerId: "240328136",
        ref: "refs/heads/main",
        workflowRef: "saihoninbo/planloop/.github/workflows/record-deployment-custody.yml@refs/heads/main",
        environment: "planloop-deployment-custody-production",
        audience: cloudEventAudience,
        runId: "101",
        runAttempt: "1",
        statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
        targetServiceId: cloud.serviceId,
        targetEnvironmentId: cloud.environmentId,
        githubDeploymentId: "3001",
        githubDeploymentStatusId: "4001",
      },
    });
    expect(targetBound.contractVersion).toBe("DEPLOYMENT_CUSTODY_V2");
    expect(parseDeploymentCustodyRecord(targetBound)).toEqual(targetBound);
  });

  it("rejects target identities whose service, commit, or source tree differs from custody", () => {
    const cloud = identity(bindings.CLOUD);
    const base = {
      deploymentId: cloud.deploymentId,
      environment: cloud.environmentName,
      service: cloud.serviceName,
      sourceCommit: cloud.commitSha,
      sourceTree: cloud.sourceTree,
      sourceDiffDigest: "c".repeat(64),
      buildContextDigest: "d".repeat(64),
      imageDigest: `sha256:${"e".repeat(64)}`,
      runtimeManifestDigest: "f".repeat(64),
    };
    expect(() => createDeploymentCustodyRecord("77777777-7777-4777-8777-777777777777", {
      ...base,
      service: bindings.NATIVE_MCP.serviceName,
      targetIdentity: cloud,
      trustEvidence: {
        issuer: "https://token.actions.githubusercontent.com",
        repository: "saihoninbo/planloop",
        repositoryId: "1302331945",
        repositoryOwnerId: "240328136",
        ref: "refs/heads/main",
        workflowRef: "saihoninbo/planloop/.github/workflows/record-deployment-custody.yml@refs/heads/main",
        environment: "planloop-deployment-custody-production",
        audience: cloudEventAudience,
        runId: "101",
        runAttempt: "1",
        statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
        targetServiceId: cloud.serviceId,
        targetEnvironmentId: cloud.environmentId,
        githubDeploymentId: "3001",
        githubDeploymentStatusId: "4001",
      },
    })).toThrow("MUST_MATCH_CUSTODY_IDENTITY");

    expect(() => createDeploymentCustodyRecord("77777777-7777-4777-8777-777777777777", {
      ...base,
      targetIdentity: cloud,
      trustEvidence: {
        issuer: "https://token.actions.githubusercontent.com",
        repository: "saihoninbo/planloop",
        repositoryId: "1302331945",
        repositoryOwnerId: "240328136",
        ref: "refs/heads/main",
        workflowRef: "saihoninbo/planloop/.github/workflows/record-deployment-custody.yml@refs/heads/main",
        environment: "planloop-deployment-custody-production",
        audience: cloudEventAudience.replace("status:4001", "status:4002"),
        runId: "101",
        runAttempt: "1",
        statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
        targetServiceId: cloud.serviceId,
        targetEnvironmentId: cloud.environmentId,
        githubDeploymentId: "3001",
        githubDeploymentStatusId: "4001",
      },
    })).toThrow("DEPLOYMENT_CUSTODY_INVALID:trustEvidence:CLAIM_BINDING_MISMATCH");
  });
});
