import { describe, expect, it } from "vitest";
import {
  createApprovedDeploymentIdentityV1,
  createDeploymentIdentityV1,
  createDeploymentTargetBindingsV1,
  createRuntimeDeploymentIdentityV1,
  deploymentIdentityV1Digest,
  parseApprovedDeploymentIdentityV1,
  parseDeploymentIdentityV1,
  parseRuntimeDeploymentIdentityV1,
  type DeploymentTargetBindingV1,
  type DeploymentTargetV1,
} from "../src/deploymentIdentityV1.js";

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

function identity(targetBinding: DeploymentTargetBindingV1, overrides: Record<string, unknown> = {}) {
  return {
    ...targetBinding,
    deploymentId,
    commitSha,
    sourceTree,
    ...overrides,
  };
}

describe("deployment identity v1", () => {
  it("represents Cloud and Native MCP as distinct target-bound identities", () => {
    const cloud = createDeploymentIdentityV1(identity(cloudBinding), cloudBinding);
    const nativeMcp = createDeploymentIdentityV1(identity(nativeBinding), nativeBinding);

    expect(cloud.target).toBe("CLOUD");
    expect(nativeMcp.target).toBe("NATIVE_MCP");
    expect(cloud.serviceId).not.toBe(nativeMcp.serviceId);
    expect(deploymentIdentityV1Digest(cloud)).not.toBe(deploymentIdentityV1Digest(nativeMcp));
  });

  it("requires both explicit target bindings and distinct Railway services", () => {
    expect(createDeploymentTargetBindingsV1({ CLOUD: cloudBinding, NATIVE_MCP: nativeBinding })).toEqual({
      CLOUD: { ...cloudBinding, repository: cloudBinding.repository.toLowerCase() },
      NATIVE_MCP: { ...nativeBinding, repository: nativeBinding.repository.toLowerCase() },
    });
    expect(() => createDeploymentTargetBindingsV1({ CLOUD: cloudBinding })).toThrow("bindings.keys");
    expect(() => createDeploymentTargetBindingsV1({
      CLOUD: cloudBinding,
      NATIVE_MCP: { ...nativeBinding, serviceId: cloudServiceId },
    })).toThrow("TARGETS_MUST_BE_DISTINCT");
    expect(() => createDeploymentTargetBindingsV1({
      CLOUD: { ...cloudBinding, target: "NATIVE_MCP" },
      NATIVE_MCP: nativeBinding,
    })).toThrow("MUST_BE_CLOUD");
  });

  it("round trips the runtime identity and matches its explicit target binding", () => {
    const runtime = createRuntimeDeploymentIdentityV1("CLOUD", identity(cloudBinding), cloudBinding);
    expect(runtime).toMatchObject({
      target: "CLOUD",
      status: "PROVEN",
      identity: {
        ...cloudBinding,
        repository: cloudBinding.repository.toLowerCase(),
        deploymentId,
        commitSha,
        sourceTree,
      },
    });
    expect(parseRuntimeDeploymentIdentityV1(runtime, cloudBinding)).toEqual(runtime);
    expect(() => parseRuntimeDeploymentIdentityV1(runtime, nativeBinding)).toThrow("TARGET_MISMATCH");
  });

  it("fails closed for an identity assigned to the other product target", () => {
    expect(() => createRuntimeDeploymentIdentityV1("CLOUD", identity(nativeBinding), cloudBinding))
      .toThrow("TARGET_MISMATCH");
  });

  it("compares deployment ID, commit, and tree when an event expectation is supplied", () => {
    const expected = { ...cloudBinding, deploymentId, commitSha, sourceTree };
    const valid = createRuntimeDeploymentIdentityV1("CLOUD", identity(cloudBinding), expected);
    expect(parseRuntimeDeploymentIdentityV1(valid, expected)).toEqual(valid);

    expect(() => createRuntimeDeploymentIdentityV1("CLOUD", identity(cloudBinding, {
      deploymentId: "66666666-6666-4666-8666-666666666666",
    }), expected)).toThrow("identity.deploymentId");
    expect(() => createRuntimeDeploymentIdentityV1("CLOUD", identity(cloudBinding, {
      commitSha: "c".repeat(40),
    }), expected)).toThrow("identity.commitSha");
    expect(() => createRuntimeDeploymentIdentityV1("CLOUD", identity(cloudBinding, {
      sourceTree: "d".repeat(40),
    }), expected)).toThrow("identity.sourceTree");
  });

  it("rejects changes to immutable target IDs and source binding", () => {
    for (const overrides of [
      { projectId: "66666666-6666-4666-8666-666666666666" },
      { environmentId: "66666666-6666-4666-8666-666666666666" },
      { serviceId: "66666666-6666-4666-8666-666666666666" },
      { repository: "other/repository" },
      { branch: "release" },
    ]) {
      expect(() => createDeploymentIdentityV1(identity(cloudBinding, overrides), cloudBinding)).toThrow("TARGET_MISMATCH");
    }
  });

  it("rejects malformed identity fields, unknown fields, and tampered digests", () => {
    expect(() => createDeploymentIdentityV1(identity(cloudBinding, { projectId: "not-a-uuid" }))).toThrow("MUST_BE_UUID");
    expect(() => createDeploymentIdentityV1(identity(cloudBinding, { deploymentId: "not-a-uuid" }))).toThrow("MUST_BE_UUID");
    expect(() => createDeploymentIdentityV1(identity(cloudBinding, { commitSha: "0".repeat(40) }))).toThrow("MUST_BE_NONZERO_OBJECT_SHA");
    expect(() => createDeploymentIdentityV1(identity(cloudBinding, { sourceTree: "invalid-tree" }))).toThrow("MUST_BE_NONZERO_OBJECT_SHA");
    expect(() => createDeploymentIdentityV1(identity(cloudBinding, { extra: true }))).toThrow("KEYS_MISMATCH");

    const runtime = createRuntimeDeploymentIdentityV1("CLOUD", identity(cloudBinding), cloudBinding);
    expect(() => parseRuntimeDeploymentIdentityV1({ ...runtime, identityDigest: "f".repeat(64) }, cloudBinding))
      .toThrow("MISMATCH");
  });

  it("binds a human approval to the exact target-specific custody identity", () => {
    const approval = createApprovedDeploymentIdentityV1({
      approvalId: "66666666-6666-4666-8666-666666666666",
      organizationId: "77777777-7777-4777-8777-777777777777",
      workspaceId: "88888888-8888-4888-8888-888888888888",
      approvedByUserId: "99999999-9999-4999-8999-999999999999",
      approvedAt: "2026-12-16T00:00:00.000Z",
      target: "NATIVE_MCP",
      identity: identity(nativeBinding),
      sourceCustodyRecordDigest: "c".repeat(64),
    });
    expect(parseApprovedDeploymentIdentityV1(approval)).toEqual(approval);
    expect(approval.target).toBe("NATIVE_MCP");
    expect(() => createApprovedDeploymentIdentityV1({
      approvalId: "66666666-6666-4666-8666-666666666666",
      organizationId: "77777777-7777-4777-8777-777777777777",
      workspaceId: "88888888-8888-4888-8888-888888888888",
      approvedByUserId: "99999999-9999-4999-8999-999999999999",
      approvedAt: "2026-12-16T00:00:00.000Z",
      target: "CLOUD",
      identity: identity(nativeBinding),
      sourceCustodyRecordDigest: "c".repeat(64),
    })).toThrow("IDENTITY_TARGET_MISMATCH");
    expect(() => parseApprovedDeploymentIdentityV1({ ...approval, recordDigest: "d".repeat(64) })).toThrow("MISMATCH");
    expect(() => createApprovedDeploymentIdentityV1({
      approvalId: "66666666-6666-4666-8666-666666666666",
      organizationId: "77777777-7777-4777-8777-777777777777",
      workspaceId: "88888888-8888-4888-8888-888888888888",
      approvedByUserId: "99999999-9999-4999-8999-999999999999",
      approvedAt: "2026-12-16T00:00:00.000Z",
      target: "NATIVE_MCP",
      identity: identity(nativeBinding, { sourceTree: null }),
      sourceCustodyRecordDigest: "c".repeat(64),
    })).toThrow("sourceTree:REQUIRED");
  });

  it("preserves the target when runtime identity is unproven", () => {
    expect(createRuntimeDeploymentIdentityV1("NATIVE_MCP", null, nativeBinding)).toEqual({
      schema: "planloop.runtime-deployment-identity",
      version: 1,
      target: "NATIVE_MCP",
      status: "UNPROVEN",
      identity: null,
      identityDigest: null,
    });
  });

  it("normalizes canonical IDs and source hashes", () => {
    const upper = identity({ ...cloudBinding, projectId: projectId.toUpperCase() }, {
      deploymentId: deploymentId.toUpperCase(),
      commitSha: commitSha.toUpperCase(),
      sourceTree: sourceTree.toUpperCase(),
    });
    const parsed = parseDeploymentIdentityV1(upper);
    expect(parsed.projectId).toBe(projectId);
    expect(parsed.deploymentId).toBe(deploymentId);
    expect(parsed.commitSha).toBe(commitSha);
    expect(parsed.sourceTree).toBe(sourceTree);
  });
});
