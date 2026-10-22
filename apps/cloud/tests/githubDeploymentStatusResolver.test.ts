import { describe, expect, it, vi } from "vitest";
import {
  GitHubApiDeploymentStatusResolver,
  GitHubDeploymentStatusResolutionError,
  githubDeploymentStatusResolverFromEnvironment,
  GITHUB_DEPLOYMENT_STATUS_CREATOR_ID_ENV,
  GITHUB_DEPLOYMENT_STATUS_READ_TOKEN_ENV,
} from "../src/githubDeploymentStatusResolver.js";

const repository = "SaiHoninbo/PlanLoop";
const deploymentId = "987654321";
const deploymentStatusId = "987654322";
const sourceCommit = "0123456789abcdef0123456789abcdef01234567";
const ref = "refs/heads/main";
const environment = "staging" as const;
const trustedCreatorId = "98765";
const deploymentUrl = `https://api.github.com/repos/${repository}/deployments/${deploymentId}`;
const statusUrl = `${deploymentUrl}/statuses?sort=created&direction=desc&per_page=1`;

function response(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
}

function resolverFixture(options: {
  deployment?: Record<string, unknown>;
  status?: Record<string, unknown>;
  failStatusRead?: boolean;
} = {}) {
  const deployment = {
    id: Number(deploymentId),
    sha: sourceCommit,
    ref: "main",
    environment,
    creator: { id: Number(trustedCreatorId) },
    ...options.deployment,
  };
  const status = {
    id: Number(deploymentStatusId),
    state: "success",
    environment,
    creator: { id: Number(trustedCreatorId) },
    deployment_url: deploymentUrl,
    ...options.status,
  };
  const fetchImpl = vi.fn(async (url: string) => {
    if (url === deploymentUrl) return response(deployment);
    if (url === statusUrl) {
      if (options.failStatusRead) return new Response("unavailable", { status: 503 });
      return response([status]);
    }
    return new Response("not found", { status: 404 });
  });
  return {
    resolver: new GitHubApiDeploymentStatusResolver("deployments-read-token", trustedCreatorId, fetchImpl),
    fetchImpl,
  };
}

describe("GitHubApiDeploymentStatusResolver", () => {
  it("reads the fixed repository deployment and independently confirms its successful status creator", async () => {
    const fixture = resolverFixture();

    await expect(fixture.resolver.verify({ deploymentId, deploymentStatusId, sourceCommit, ref, environment })).resolves.toBeUndefined();

    expect(fixture.fetchImpl).toHaveBeenCalledTimes(2);
    expect(fixture.fetchImpl).toHaveBeenCalledWith(
      deploymentUrl,
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer deployments-read-token" }),
      }),
    );
    expect(fixture.fetchImpl).toHaveBeenCalledWith(statusUrl, expect.any(Object));
  });

  it.each([
    ["deployment commit", { deployment: { sha: "abcdefabcdefabcdefabcdefabcdefabcdefabcd" } }],
    ["deployment branch", { deployment: { ref: "release" } }],
    ["deployment environment", { deployment: { environment: "production" } }],
    ["deployment creator", { deployment: { creator: { id: 111 } } }],
    ["status state", { status: { state: "failure" } }],
    ["status environment", { status: { environment: "production" } }],
    ["status creator", { status: { creator: { id: 123456 } } }],
    ["status deployment binding", { status: { deployment_url: "https://api.github.com/repos/SaiHoninbo/PlanLoop/deployments/1" } }],
  ])("rejects a mismatched %s", async (_label, options) => {
    const fixture = resolverFixture(options);

    await expect(fixture.resolver.verify({ deploymentId, deploymentStatusId, sourceCommit, ref, environment }))
      .rejects.toMatchObject({ kind: "MISMATCH" });
  });

  it("rejects IDs that are not canonical positive GitHub IDs before issuing a request", async () => {
    const fixture = resolverFixture();

    await expect(fixture.resolver.verify({
      deploymentId: "01",
      deploymentStatusId,
      sourceCommit,
      ref,
      environment,
    })).rejects.toBeInstanceOf(GitHubDeploymentStatusResolutionError);
    expect(fixture.fetchImpl).not.toHaveBeenCalled();
  });

  it("reports an unavailable readback without accepting caller claims", async () => {
    const fixture = resolverFixture({ failStatusRead: true });

    await expect(fixture.resolver.verify({ deploymentId, deploymentStatusId, sourceCommit, ref, environment }))
      .rejects.toMatchObject({ kind: "UNAVAILABLE" });
  });

  it("only constructs from a separately configured deployment-read token and trusted creator ID", () => {
    expect(githubDeploymentStatusResolverFromEnvironment({})).toBeUndefined();
    expect(githubDeploymentStatusResolverFromEnvironment({
      [GITHUB_DEPLOYMENT_STATUS_READ_TOKEN_ENV]: "deployments-read-token",
    })).toBeUndefined();
    expect(githubDeploymentStatusResolverFromEnvironment({
      [GITHUB_DEPLOYMENT_STATUS_READ_TOKEN_ENV]: "deployments-read-token",
      [GITHUB_DEPLOYMENT_STATUS_CREATOR_ID_ENV]: "not-an-id",
    })).toBeUndefined();
    expect(githubDeploymentStatusResolverFromEnvironment({
      [GITHUB_DEPLOYMENT_STATUS_READ_TOKEN_ENV]: "deployments-read-token",
      [GITHUB_DEPLOYMENT_STATUS_CREATOR_ID_ENV]: trustedCreatorId,
    })).toBeInstanceOf(GitHubApiDeploymentStatusResolver);
  });
});
