import { describe, expect, it } from "vitest";
import { GitHubApiDeploymentStatusResolver } from "../src/githubDeploymentStatusResolver.js";

const deploymentId = "3001";
const deploymentStatusId = "4001";
const environmentId = "10000000-0000-4000-8000-000000000002";
const serviceId = "10000000-0000-4000-8000-000000000003";
const sourceCommit = "a".repeat(40);
const deploymentUrl = `https://api.github.com/repos/SaiHoninbo/PlanLoop/deployments/${deploymentId}`;

function createResolver(payload: Record<string, unknown>) {
  return new GitHubApiDeploymentStatusResolver("read-token", "123456789", async input => {
    const url = String(input);
    if (url.endsWith("/statuses?sort=created&direction=desc&per_page=1")) {
      return new Response(JSON.stringify([{
        id: Number(deploymentStatusId),
        state: "success",
        environment: "production",
        creator: { id: 123456789 },
        deployment_url: deploymentUrl,
      }]), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({
      id: Number(deploymentId),
      sha: sourceCommit,
      ref: "main",
      environment: "production",
      payload,
      creator: { id: 123456789 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  });
}

const input = {
  deploymentId,
  deploymentStatusId,
  sourceCommit,
  ref: "refs/heads/main",
  environment: "production" as const,
  environmentId,
  serviceId,
};

describe("GitHub deployment status target binding", () => {
  it("accepts a successful repository status only for the configured Railway service and environment", async () => {
    await expect(createResolver({ environmentId, serviceId }).verify(input)).resolves.toBeUndefined();
  });

  it("does not let a successful status from another Railway environment trigger this target", async () => {
    const resolver = createResolver({ environmentId: "10000000-0000-4000-8000-000000000099" });
    await expect(resolver.verify(input)).rejects.toMatchObject({ kind: "TARGET_MISMATCH" });
  });

  it("does not let another Railway service in the same environment trigger this target", async () => {
    const resolver = createResolver({ environmentId, serviceId: "10000000-0000-4000-8000-000000000099" });
    await expect(resolver.verify(input)).rejects.toMatchObject({ kind: "TARGET_MISMATCH" });
  });

  it("fails closed when Railway deployment metadata omits the environment", async () => {
    await expect(createResolver({ serviceId }).verify(input)).rejects.toMatchObject({ kind: "TARGET_MISMATCH" });
  });

  it("fails closed when Railway deployment metadata omits the service identity", async () => {
    await expect(createResolver({ environmentId }).verify(input)).rejects.toMatchObject({ kind: "TARGET_MISMATCH" });
  });
});
