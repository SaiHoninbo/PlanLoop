import { describe, expect, it, vi } from "vitest";
import {
  GITHUB_COMMIT_TREE_READ_TOKEN_ENV,
  GitHubApiCommitTreeResolver,
  GitHubCommitTreeResolutionError,
  githubCommitTreeResolverFromEnvironment,
} from "../src/githubCommitTreeResolver.js";
import { TRUSTED_GITHUB_REPOSITORY } from "../src/githubActionsDeploymentCustodyProducer.js";

const commitSha = "50179671c99f89788afef1b31cd8cfb84d7ff147";
const treeSha = "7b631a6ecdf4806aea78f4ef1628ac5df60fd7b4";

describe("GitHubApiCommitTreeResolver", () => {
  it("reads a fixed-repository commit tree using the separate read credential", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      sha: commitSha,
      tree: { sha: treeSha },
    }), { status: 200 }));
    const resolver = new GitHubApiCommitTreeResolver("approved-read-token", fetchImpl);

    await expect(resolver.resolve(commitSha)).resolves.toEqual({ commitSha, treeSha });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      `https://api.github.com/repos/${TRUSTED_GITHUB_REPOSITORY}/git/commits/${commitSha}`,
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer approved-read-token" }),
      }),
    );
  });

  it("does not make a request for an abbreviated or malformed commit", async () => {
    const fetchImpl = vi.fn();
    const resolver = new GitHubApiCommitTreeResolver("approved-read-token", fetchImpl);

    await expect(resolver.resolve(commitSha.slice(0, 12))).rejects.toMatchObject({
      diagnosticCode: "GITHUB_IDENTITY_MISMATCH",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a response whose commit or tree identity does not match", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      sha: "02f7b7805108d46de0fe83aa33d3604b7f2ebc94",
      tree: { sha: treeSha },
    }), { status: 200 }));
    const resolver = new GitHubApiCommitTreeResolver("approved-read-token", fetchImpl);

    await expect(resolver.resolve(commitSha)).rejects.toMatchObject({
      diagnosticCode: "GITHUB_IDENTITY_MISMATCH",
    });
  });

  it.each([
    [401, "GITHUB_AUTH_FAILED"],
    [403, "GITHUB_AUTH_FAILED"],
    [404, "GITHUB_NOT_FOUND"],
    [429, "GITHUB_HTTP_FAILED"],
    [503, "GITHUB_HTTP_FAILED"],
  ] as const)("classifies GitHub HTTP %i without exposing its response body", async (status, diagnosticCode) => {
    const responseBody = "sensitive upstream response detail";
    const fetchImpl = vi.fn(async () => new Response(responseBody, { status }));
    const resolver = new GitHubApiCommitTreeResolver("approved-read-token", fetchImpl);

    const error = await resolver.resolve(commitSha).catch(value => value);
    expect(error).toBeInstanceOf(GitHubCommitTreeResolutionError);
    expect(error).toMatchObject({ diagnosticCode, upstreamStatus: status });
    expect((error as Error).message).not.toContain(responseBody);
  });

  it("classifies connection failures without retaining upstream error text", async () => {
    const fetchImpl = vi.fn(async () => { throw new Error("Bearer do-not-retain-this-value"); });
    const resolver = new GitHubApiCommitTreeResolver("approved-read-token", fetchImpl);

    const error = await resolver.resolve(commitSha).catch(value => value);
    expect(error).toBeInstanceOf(GitHubCommitTreeResolutionError);
    expect(error).toMatchObject({ diagnosticCode: "GITHUB_NETWORK_FAILED", upstreamStatus: undefined });
    expect((error as Error).message).not.toContain("do-not-retain-this-value");
  });

  it.each(["not-json", "null", "{}"])("classifies malformed GitHub response bodies", async responseBody => {
    const fetchImpl = vi.fn(async () => new Response(responseBody, { status: 200 }));
    const resolver = new GitHubApiCommitTreeResolver("approved-read-token", fetchImpl);

    await expect(resolver.resolve(commitSha)).rejects.toMatchObject({
      diagnosticCode: "GITHUB_RESPONSE_INVALID",
    });
  });

  it("rejects oversized API responses while streaming", async () => {
    const fetchImpl = vi.fn(async () => new Response("x".repeat(65 * 1024), { status: 200 }));
    const resolver = new GitHubApiCommitTreeResolver("approved-read-token", fetchImpl);

    await expect(resolver.resolve(commitSha)).rejects.toMatchObject({
      diagnosticCode: "GITHUB_RESPONSE_INVALID",
    });
  });

  it("only enables production wiring when a separate read token is present", () => {
    expect(githubCommitTreeResolverFromEnvironment({})).toBeUndefined();
    expect(githubCommitTreeResolverFromEnvironment({ [GITHUB_COMMIT_TREE_READ_TOKEN_ENV]: "  " })).toBeUndefined();
    expect(githubCommitTreeResolverFromEnvironment({ [GITHUB_COMMIT_TREE_READ_TOKEN_ENV]: "read-token" }))
      .toBeInstanceOf(GitHubApiCommitTreeResolver);
  });
});
