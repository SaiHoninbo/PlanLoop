import { describe, expect, it } from "vitest";
import { RailwayApiDeploymentIdentityResolver } from "../src/railwayDeploymentIdentityResolver.js";

const binding = {
  target: "NATIVE_MCP" as const,
  providerId: "RAILWAY" as const,
  projectId: "11111111-1111-4111-8111-111111111111",
  projectName: "PlanLoop Production",
  environmentId: "22222222-2222-4222-8222-222222222222",
  environmentName: "production",
  serviceId: "44444444-4444-4444-8444-444444444444",
  serviceName: "native-mcp",
  repository: "SaiHoninbo/PlanLoop",
  branch: "main",
};
const commitSha = "a".repeat(40);
const sourceTree = "b".repeat(40);
const deploymentId = "55555555-5555-4555-8555-555555555555";
const token = "railway-project-token-read-only";

function response(nodes: Record<string, unknown>[], latest = nodes[0]): Response {
  return new Response(JSON.stringify({ data: {
    serviceInstance: { serviceName: binding.serviceName, latestDeployment: latest ? { id: latest.id, status: latest.status, createdAt: latest.createdAt } : null },
    deployments: { edges: nodes.map(node => ({ node })) },
  } }), { status: 200, headers: { "content-type": "application/json" } });
}

describe("Railway service-bound deployment identity resolution", () => {
  it("requires the latest successful deployment to match the exact Native MCP service and source", async () => {
    const fetchImpl = async (_url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("Project-Access-Token")).toBe(token);
      expect(new Headers(init?.headers).get("authorization")).toBeNull();
      expect(JSON.parse(String(init?.body))).toMatchObject({
        query: expect.stringContaining("serviceInstance(serviceId"),
        variables: { serviceId: binding.serviceId, environmentId: binding.environmentId, input: { projectId: binding.projectId, environmentId: binding.environmentId, serviceId: binding.serviceId } },
      });
      return response([{
        id: deploymentId,
        status: "SUCCESS",
        createdAt: "2026-12-16T00:00:00.000Z",
        serviceId: binding.serviceId,
        environmentId: binding.environmentId,
        meta: { commitHash: commitSha, branch: "main", image: `sha256:${"c".repeat(64)}` },
      }]);
    };
    const result = await new RailwayApiDeploymentIdentityResolver(fetchImpl).resolve({ binding, commitSha, branch: "main", sourceTree, railwayApiToken: token });
    expect(result).not.toBeNull();
    if (!result) throw new Error("expected a live deployment identity");
    expect(result.identity).toMatchObject({ target: "NATIVE_MCP", serviceId: binding.serviceId, deploymentId, commitSha, sourceTree });
    expect(result.imageDigest).toBe(`sha256:${"c".repeat(64)}`);
  });

  it("rejects a successful deployment for the other service or source revision", async () => {
    const fetchImpl = async () => response([{
      id: deploymentId,
      status: "SUCCESS",
      createdAt: "2026-12-16T00:00:00.000Z",
      serviceId: "33333333-3333-4333-8333-333333333333",
      environmentId: binding.environmentId,
      meta: { commitHash: commitSha, branch: "main" },
    }]);
    await expect(new RailwayApiDeploymentIdentityResolver(fetchImpl).resolve({ binding, commitSha, branch: "main", sourceTree, railwayApiToken: token }))
      .rejects.toMatchObject({ reason: "MISMATCH" });
  });

  it("does not treat older matching deployments as current when the service's latest deployment differs", async () => {
    const older = {
      id: deploymentId,
      status: "SUCCESS",
      createdAt: "2026-12-15T00:00:00.000Z",
      serviceId: binding.serviceId,
      environmentId: binding.environmentId,
      meta: { commitHash: commitSha, branch: "main" },
    };
    const newer = {
      id: "66666666-6666-4666-8666-666666666666",
      status: "SUCCESS",
      createdAt: "2026-12-16T00:00:00.000Z",
      serviceId: binding.serviceId,
      environmentId: binding.environmentId,
      meta: { commitHash: "f".repeat(40), branch: "main" },
    };
    const result = await new RailwayApiDeploymentIdentityResolver(async () => response([older, newer], newer))
      .resolve({ binding, commitSha, branch: "main", sourceTree, railwayApiToken: token });
    expect(result).toBeNull();
  });

  it("fails closed on missing metadata or invalid token values", async () => {
    const resolver = new RailwayApiDeploymentIdentityResolver(async () => response([{ id: deploymentId, status: "SUCCESS", serviceId: binding.serviceId, environmentId: binding.environmentId, createdAt: "2026-12-16T00:00:00.000Z", meta: {} }]));
    await expect(resolver.resolve({ binding, commitSha, branch: "main", sourceTree, railwayApiToken: "bad token" })).rejects.toMatchObject({ reason: "INVALID" });
    await expect(resolver.resolve({ binding, commitSha, branch: "main", sourceTree, railwayApiToken: token })).rejects.toMatchObject({ reason: "MISMATCH" });
  });
});
