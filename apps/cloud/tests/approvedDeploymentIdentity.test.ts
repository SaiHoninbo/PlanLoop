import { describe, expect, it } from "vitest";
import { createDeploymentCustodyRecord, createDeploymentIdentityV1, createDeploymentTargetBindingsV1 } from "@planloop/shared-contracts";
import { PrismaApprovedDeploymentIdentityStore } from "../src/approvedDeploymentIdentityService.js";

const organizationId = "77777777-7777-4777-8777-777777777777";
const workspaceId = "88888888-8888-4888-8888-888888888888";
const approvedByUserId = "99999999-9999-4999-8999-999999999999";
const projectId = "11111111-1111-4111-8111-111111111111";
const environmentId = "22222222-2222-4222-8222-222222222222";
const bindings = createDeploymentTargetBindingsV1({
  CLOUD: {
    target: "CLOUD", providerId: "RAILWAY", projectId, projectName: "PlanLoop Production",
    environmentId, environmentName: "production", serviceId: "33333333-3333-4333-8333-333333333333",
    serviceName: "cloud-api", repository: "SaiHoninbo/PlanLoop", branch: "main",
  },
  NATIVE_MCP: {
    target: "NATIVE_MCP", providerId: "RAILWAY", projectId, projectName: "PlanLoop Production",
    environmentId, environmentName: "production", serviceId: "44444444-4444-4444-8444-444444444444",
    serviceName: "native-mcp", repository: "SaiHoninbo/PlanLoop", branch: "main",
  },
});

function identity(target: "CLOUD" | "NATIVE_MCP") {
  const binding = bindings[target];
  return createDeploymentIdentityV1({
    ...binding,
    deploymentId: target === "CLOUD" ? "55555555-5555-4555-8555-555555555555" : "66666666-6666-4666-8666-666666666666",
    commitSha: "a".repeat(40),
    sourceTree: "b".repeat(40),
  }, binding);
}

function custody(target: "CLOUD" | "NATIVE_MCP") {
  const deploymentIdentity = identity(target);
  return createDeploymentCustodyRecord(organizationId, {
    deploymentId: deploymentIdentity.deploymentId,
    environment: deploymentIdentity.environmentName,
    service: deploymentIdentity.serviceName,
    sourceCommit: deploymentIdentity.commitSha,
    sourceTree: deploymentIdentity.sourceTree,
    sourceDiffDigest: null,
    buildContextDigest: null,
    imageDigest: null,
    runtimeManifestDigest: null,
    targetIdentity: deploymentIdentity,
    trustEvidence: {
      issuer: "https://token.actions.githubusercontent.com",
      repository: "saihoninbo/planloop",
      repositoryId: "1302331945",
      repositoryOwnerId: "240328136",
      ref: "refs/heads/main",
      workflowRef: "saihoninbo/planloop/.github/workflows/record-deployment-custody.yml@refs/heads/main",
      environment: "planloop-deployment-custody-production",
      audience: `planloop.deployment-custody.${target.toLowerCase()}:run:101:attempt:1:deployment:3001:status:4001`,
      runId: "101",
      runAttempt: "1",
      statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
      targetServiceId: deploymentIdentity.serviceId,
      targetEnvironmentId: deploymentIdentity.environmentId,
      githubDeploymentId: "3001",
      githubDeploymentStatusId: "4001",
    },
  }, "2026-12-16T00:00:00.000Z");
}

function fakePrisma(custodyRecords: ReturnType<typeof custody>[]) {
  const approvals: Array<Record<string, any>> = [];
  const events: Array<Record<string, any>> = [];
  const client: Record<string, any> = {
    $executeRaw: async () => 0,
    $queryRaw: async (_strings: TemplateStringsArray, organizationIdArg: string, _action: string, _resourceType: string, target: string, serviceId: string) => {
      const record = custodyRecords.find(item => item.organizationId === organizationIdArg
        && item.targetIdentity?.target === target && item.targetIdentity.serviceId === serviceId);
      return record ? [{ metadata: { schemaVersion: 1, record } }] : [];
    },
    auditEvent: {
      create: async ({ data }: { data: Record<string, any> }) => {
        events.push(data);
        return data;
      },
    },
    approvedDeploymentIdentity: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const row = approvals.find(item => Object.entries(where).every(([key, value]) => item[key] === value));
        return row ? { ...row, auditEvent: events.find(item => item.id === row.auditEventId) } : null;
      },
      findMany: async ({ where }: { where: Record<string, unknown> }) => approvals
        .filter(item => Object.entries(where).every(([key, value]) => item[key] === value))
        .map(row => ({ ...row, auditEvent: events.find(item => item.id === row.auditEventId) }))
        .sort((left, right) => new Date((right as Record<string, any>).approvedAt).getTime()
          - new Date((left as Record<string, any>).approvedAt).getTime()),
      create: async ({ data }: { data: Record<string, any> }) => {
        approvals.push(data);
        return { ...data, auditEvent: events.find(item => item.id === data.auditEventId) };
      },
    },
  };
  client.$transaction = async (work: (tx: Record<string, any>) => Promise<unknown>) => work(client);
  return client;
}

describe("approved deployment identity store", () => {
  it("stores and reads Cloud and Native MCP approvals under separate target keys", async () => {
    const cloudCustody = custody("CLOUD");
    const nativeCustody = custody("NATIVE_MCP");
    const store = new PrismaApprovedDeploymentIdentityStore(fakePrisma([cloudCustody, nativeCustody]) as never);
    const cloud = await store.approve({ organizationId, workspaceId, approvedByUserId, identity: identity("CLOUD"), sourceCustodyRecordDigest: cloudCustody.recordDigest });
    const native = await store.approve({ organizationId, workspaceId, approvedByUserId, identity: identity("NATIVE_MCP"), sourceCustodyRecordDigest: nativeCustody.recordDigest });
    expect(cloud.target).toBe("CLOUD");
    expect(native.target).toBe("NATIVE_MCP");
    await expect(store.read(organizationId, workspaceId, "CLOUD")).resolves.toEqual(cloud);
    await expect(store.read(organizationId, workspaceId, "NATIVE_MCP")).resolves.toEqual(native);
  });

  it("is idempotent for the same target identity and custody evidence", async () => {
    const cloudCustody = custody("CLOUD");
    const store = new PrismaApprovedDeploymentIdentityStore(fakePrisma([cloudCustody]) as never);
    const input = { organizationId, workspaceId, approvedByUserId, identity: identity("CLOUD"), sourceCustodyRecordDigest: cloudCustody.recordDigest };
    const first = await store.approve({ ...input, approvedAt: "2026-12-16T00:00:00.000Z" });
    const retry = await store.approve({ ...input, approvedAt: "2026-12-16T00:01:00.000Z" });
    expect(retry).toEqual(first);
  });
});
