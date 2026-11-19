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

describe("runtime build identity artifact", () => {
  it("projects the Zeabur build commit and branch into a proven artifact", () => {
    expect(runtimeBuildIdentityFromBuildEnvironment({
      ZEABUR_GIT_COMMIT_SHA: commitSha,
      ZEABUR_GIT_BRANCH: "main",
    })).toEqual({
      schema: "planloop.runtime-build-identity",
      version: 1,
      status: "PROVEN",
      commitSha,
      branch: "main",
    });
  });

  it("projects the Railway build commit and branch into a proven artifact", () => {
    expect(runtimeBuildIdentityFromBuildEnvironment({
      RAILWAY_GIT_COMMIT_SHA: commitSha,
      RAILWAY_GIT_BRANCH: "main",
    })).toEqual({
      schema: "planloop.runtime-build-identity",
      version: 1,
      status: "PROVEN",
      commitSha,
      branch: "main",
    });
  });

  it("accepts matching build identity on both platforms", () => {
    expect(runtimeBuildIdentityFromBuildEnvironment({
      ZEABUR_GIT_COMMIT_SHA: commitSha,
      ZEABUR_GIT_BRANCH: "main",
      RAILWAY_GIT_COMMIT_SHA: commitSha,
      RAILWAY_GIT_BRANCH: "main",
    })).toMatchObject({ status: "PROVEN", commitSha, branch: "main" });
  });

  it.each([
    ["a mixed pair", { ZEABUR_GIT_COMMIT_SHA: commitSha, RAILWAY_GIT_BRANCH: "main" }],
    ["a malformed Railway branch", { RAILWAY_GIT_COMMIT_SHA: commitSha, RAILWAY_GIT_BRANCH: "../main" }],
    ["an incomplete Railway pair alongside a valid Zeabur pair", {
      ZEABUR_GIT_COMMIT_SHA: commitSha, ZEABUR_GIT_BRANCH: "main",
      RAILWAY_GIT_COMMIT_SHA: commitSha,
    }],
    ["conflicting commits", {
      ZEABUR_GIT_COMMIT_SHA: commitSha, ZEABUR_GIT_BRANCH: "main",
      RAILWAY_GIT_COMMIT_SHA: "f".repeat(40), RAILWAY_GIT_BRANCH: "main",
    }],
    ["conflicting branches", {
      ZEABUR_GIT_COMMIT_SHA: commitSha, ZEABUR_GIT_BRANCH: "main",
      RAILWAY_GIT_COMMIT_SHA: commitSha, RAILWAY_GIT_BRANCH: "staging",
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
      ZEABUR_GIT_COMMIT_SHA: commitSha,
      ZEABUR_GIT_BRANCH: "../main",
    })).toMatchObject({ status: "UNPROVEN", commitSha: null, branch: null });
  });

  it("accepts only the exact bounded artifact shape", () => {
    expect(parseRuntimeBuildIdentityArtifact({
      schema: "planloop.runtime-build-identity",
      version: 1,
      status: "PROVEN",
      commitSha,
      branch: "main",
    })).toMatchObject({ status: "PROVEN", commitSha, branch: "main" });
    expect(parseRuntimeBuildIdentityArtifact({
      schema: "planloop.runtime-build-identity",
      version: 1,
      status: "PROVEN",
      commitSha,
      branch: "main",
      extra: "must reject unknown fields",
    })).toMatchObject({ status: "UNPROVEN", commitSha: null, branch: null });
  });

  it("reads the image artifact and returns UNPROVEN when it is unavailable", async () => {
    const directory = await mkdtemp(join(tmpdir(), "planloop-runtime-identity-"));
    const artifactPath = join(directory, "runtime-build-identity.json");
    try {
      await writeFile(artifactPath, JSON.stringify({
        schema: "planloop.runtime-build-identity",
        version: 1,
        status: "PROVEN",
        commitSha,
        branch: "main",
      }));
      expect(await readRuntimeBuildIdentityArtifact(pathToFileURL(artifactPath))).toMatchObject({
        status: "PROVEN",
        commitSha,
        branch: "main",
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
