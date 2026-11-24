import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  parseRuntimeBuildIdentityArtifact,
  readRuntimeBuildIdentityArtifact,
  runtimeBuildIdentityFromBuildEnvironment,
} from "../src/runtimeBuildIdentity.js";

const commitSha = "e90ca3d320ba25e851a30f370f54d99f7cb803b3";
const sourceRepository = "saihoninbo/planloop";
const rebindCompatibilityContract = "planloop.repository-rebind/v1";

function railwayBuildEnvironment(overrides: Record<string, string> = {}) {
  return {
    RAILWAY_GIT_COMMIT_SHA: commitSha,
    RAILWAY_GIT_BRANCH: "main",
    RAILWAY_GIT_REPO_OWNER: "SaiHoninbo",
    RAILWAY_GIT_REPO_NAME: "PlanLoop",
    ...overrides,
  };
}

function provenRailwayArtifact(overrides: Record<string, unknown> = {}) {
  return {
    schema: "planloop.runtime-build-identity",
    version: 2,
    status: "PROVEN",
    commitSha,
    branch: "main",
    sourceRepository,
    rebindCompatibilityContract,
    ...overrides,
  };
}

describe("runtime build identity artifact", () => {
  it("projects the Zeabur build commit and branch into a proven artifact", () => {
    expect(runtimeBuildIdentityFromBuildEnvironment({
      ZEABUR_GIT_COMMIT_SHA: commitSha,
      ZEABUR_GIT_BRANCH: "main",
    })).toEqual({
      schema: "planloop.runtime-build-identity",
      version: 2,
      status: "PROVEN",
      commitSha,
      branch: "main",
      sourceRepository: null,
      rebindCompatibilityContract,
    });
  });

  it("projects Railway source repository, commit, branch, and rebind compatibility", () => {
    expect(runtimeBuildIdentityFromBuildEnvironment(railwayBuildEnvironment())).toEqual({
      schema: "planloop.runtime-build-identity",
      version: 2,
      status: "PROVEN",
      commitSha,
      branch: "main",
      sourceRepository,
      rebindCompatibilityContract,
    });
  });

  it("accepts a later main commit without changing the Rebind compatibility contract", () => {
    const laterCommit = "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b";
    expect(runtimeBuildIdentityFromBuildEnvironment(railwayBuildEnvironment({ RAILWAY_GIT_COMMIT_SHA: laterCommit })))
      .toMatchObject({
        status: "PROVEN",
        commitSha: laterCommit,
        branch: "main",
        sourceRepository,
        rebindCompatibilityContract,
      });
  });

  it("accepts matching build identity on both platforms", () => {
    expect(runtimeBuildIdentityFromBuildEnvironment({
      ZEABUR_GIT_COMMIT_SHA: commitSha,
      ZEABUR_GIT_BRANCH: "main",
      ...railwayBuildEnvironment(),
    })).toMatchObject({ status: "PROVEN", commitSha, branch: "main", sourceRepository });
  });

  it.each([
    ["a mixed pair", { ZEABUR_GIT_COMMIT_SHA: commitSha, RAILWAY_GIT_BRANCH: "main" }],
    ["a malformed Railway branch", railwayBuildEnvironment({ RAILWAY_GIT_BRANCH: "../main" })],
    ["a Railway source without repository identity", {
      RAILWAY_GIT_COMMIT_SHA: commitSha,
      RAILWAY_GIT_BRANCH: "main",
    }],
    ["a malformed Railway repository identity", railwayBuildEnvironment({ RAILWAY_GIT_REPO_OWNER: "../attacker" })],
    ["an incomplete Railway pair alongside a valid Zeabur pair", {
      ZEABUR_GIT_COMMIT_SHA: commitSha, ZEABUR_GIT_BRANCH: "main",
      RAILWAY_GIT_COMMIT_SHA: commitSha,
      RAILWAY_GIT_REPO_OWNER: "SaiHoninbo",
      RAILWAY_GIT_REPO_NAME: "PlanLoop",
    }],
    ["conflicting commits", {
      ZEABUR_GIT_COMMIT_SHA: commitSha, ZEABUR_GIT_BRANCH: "main",
      ...railwayBuildEnvironment({ RAILWAY_GIT_COMMIT_SHA: "f".repeat(40) }),
    }],
    ["conflicting branches", {
      ZEABUR_GIT_COMMIT_SHA: commitSha, ZEABUR_GIT_BRANCH: "main",
      ...railwayBuildEnvironment({ RAILWAY_GIT_BRANCH: "staging" }),
    }],
  ] as const)("fails closed for %s", (_scenario, env) => {
    expect(runtimeBuildIdentityFromBuildEnvironment(env))
      .toMatchObject({ status: "UNPROVEN", commitSha: null, branch: null });
  });

  it("fails closed when build identity is absent or malformed", () => {
    expect(runtimeBuildIdentityFromBuildEnvironment({})).toMatchObject({
      status: "UNPROVEN",
      commitSha: null,
      branch: null,
    });
    expect(runtimeBuildIdentityFromBuildEnvironment({
      ZEABUR_GIT_COMMIT_SHA: "main",
      ZEABUR_GIT_BRANCH: "main",
    })).toMatchObject({ status: "UNPROVEN", commitSha: null, branch: null });
    expect(runtimeBuildIdentityFromBuildEnvironment({
      ZEABUR_GIT_COMMIT_SHA: "0".repeat(40),
      ZEABUR_GIT_BRANCH: "main",
    })).toMatchObject({ status: "UNPROVEN", commitSha: null, branch: null });
    expect(runtimeBuildIdentityFromBuildEnvironment({
      ZEABUR_GIT_COMMIT_SHA: commitSha,
      ZEABUR_GIT_BRANCH: "../main",
    })).toMatchObject({ status: "UNPROVEN", commitSha: null, branch: null });
  });

  it("accepts only the exact bounded artifact shape", () => {
    expect(parseRuntimeBuildIdentityArtifact(provenRailwayArtifact()))
      .toMatchObject({ status: "PROVEN", commitSha, branch: "main", sourceRepository, rebindCompatibilityContract });
    expect(parseRuntimeBuildIdentityArtifact({
      ...provenRailwayArtifact(),
      extra: "must reject unknown fields",
    })).toMatchObject({ status: "UNPROVEN", commitSha: null, branch: null });
    expect(parseRuntimeBuildIdentityArtifact({
      ...provenRailwayArtifact(),
      version: 1,
    })).toMatchObject({ status: "UNPROVEN", commitSha: null, branch: null });
    expect(parseRuntimeBuildIdentityArtifact({
      ...provenRailwayArtifact(),
      rebindCompatibilityContract: "planloop.repository-rebind/v2",
    })).toMatchObject({ status: "UNPROVEN", commitSha: null, branch: null });
  });

  it("reads the image artifact and returns UNPROVEN when it is unavailable", async () => {
    const directory = await mkdtemp(join(tmpdir(), "planloop-runtime-identity-"));
    const artifactPath = join(directory, "runtime-build-identity.json");
    try {
      await writeFile(artifactPath, JSON.stringify(provenRailwayArtifact()));
      expect(await readRuntimeBuildIdentityArtifact(pathToFileURL(artifactPath))).toMatchObject({
        status: "PROVEN",
        commitSha,
        branch: "main",
        sourceRepository,
        rebindCompatibilityContract,
      });
      expect(await readRuntimeBuildIdentityArtifact(pathToFileURL(join(directory, "missing.json")))).toMatchObject({
        status: "UNPROVEN",
        commitSha: null,
        branch: null,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
