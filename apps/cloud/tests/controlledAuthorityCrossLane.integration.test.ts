import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  closeCrossLaneCloudFixture,
  createCrossLaneCloudFixture,
  fixtureEnvironment,
  httpsJson,
  runChild,
  signAuthoritySnapshotRequest,
} from "./helpers/controlledAuthorityCrossLaneFixture.js";
import { revokeReadonlyCapability } from "../src/controlPlaneService.js";

const enabled = process.env.PLANLOOP_RUN_CROSS_LANE_E2E === "1";
const STARTUP_DEADLINE_MS = 30_000;
const EXECUTION_DEADLINE_MS = 120_000;

function assertChildPassed(result: Awaited<ReturnType<typeof runChild>>): void {
  expect(result.code, `${result.label} stdout:\n${result.stdout}\n${result.label} stderr:\n${result.stderr}`).toBe(0);
  expect(result.signal, `${result.label} terminated by signal`).toBeNull();
  expect(result.startupTimedOut, `${result.label} readiness timeout`).toBe(false);
  expect(result.executionTimedOut, `${result.label} execution timeout`).toBe(false);
  expect(result.termination.processGroupAliveAfter, `${result.label} process group remained alive`).not.toBe(true);
}

function childEvidence(result: Awaited<ReturnType<typeof runChild>>) {
  return {
    label: result.label,
    pid: result.pid,
    code: result.code,
    signal: result.signal,
    startedAt: result.startedAt,
    readyAt: result.readyAt,
    endedAt: result.endedAt,
    startupTimedOut: result.startupTimedOut,
    executionTimedOut: result.executionTimedOut,
    termination: result.termination,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function assertAuthorityFields(body: Record<string, unknown>, expected: {
  sessionId: string;
  workspaceId: string;
  deviceId: string;
  repositoryId: string;
  activeGoalRef: string;
  authorityRevision: number;
  canonicalAlias: string;
  canonicalRepoPathHash: string;
  locationRevision: number;
  registryRevision: number;
}, capability = false): void {
  expect(body).toMatchObject({
    snapshotVersion: 1,
    sessionId: expected.sessionId,
    workspaceId: expected.workspaceId,
    deviceId: expected.deviceId,
    repositoryId: expected.repositoryId,
    activeGoalRef: expected.activeGoalRef,
    authorityRevision: expected.authorityRevision,
  });
  // SessionAuthoritySnapshotV1 intentionally carries session/repository IDs;
  // repository path and alias provenance come from capability introspection.
  if (capability) {
    expect(body).toMatchObject({
      canonicalAlias: expected.canonicalAlias,
      canonicalRepoPathHash: expected.canonicalRepoPathHash,
      locationRevision: expected.locationRevision,
      registryRevision: expected.registryRevision,
    });
    expect(body.scope).toEqual(["readonly_filesystem"]);
  }
  expect(Date.parse(String(body.expiresAt))).toBeGreaterThan(Date.now());
}

describe.skipIf(!enabled)("G1 controlled authority cross-lane E2E", () => {
  it("converges Desktop and MCP on one Cloud-authoritative fixture", async () => {
    const fixture = await createCrossLaneCloudFixture();
    const env = fixtureEnvironment(fixture);
    const repoRoot = path.resolve(process.cwd(), "../..");
    const expected = {
      sessionId: fixture.session.id,
      workspaceId: fixture.device.workspaceId,
      deviceId: fixture.device.id,
      repositoryId: env.PLANLOOP_CROSS_LANE_REPOSITORY_ID,
      activeGoalRef: env.PLANLOOP_CROSS_LANE_ACTIVE_GOAL_REF,
      authorityRevision: fixture.authorityRevision,
      canonicalAlias: "bound",
      canonicalRepoPathHash: fixture.canonicalRepoPathHash,
      locationRevision: 1,
      registryRevision: 1,
    };

    try {
      const directSnapshotRequest = signAuthoritySnapshotRequest(fixture, {
        requestId: "cross-lane-direct-snapshot",
        nonce: "cross-lane-direct-nonce",
      });
      const directSnapshot = await httpsJson(
        `${fixture.cloudURL}/v1/control-sessions/${fixture.session.id}/authority-snapshot`,
        "POST",
        directSnapshotRequest,
      );
      expect(directSnapshot.statusCode, JSON.stringify(directSnapshot.body)).toBe(200);
      assertAuthorityFields(directSnapshot.body, expected);

      const directIntrospection = await httpsJson(
        `${fixture.cloudURL}/v1/control-capabilities/introspect`,
        "POST",
        {},
        { authorization: `Bearer ${fixture.capabilityToken}` },
      );
      expect(directIntrospection.statusCode).toBe(200);
      assertAuthorityFields(directIntrospection.body, expected, true);

      const swiftExecutable = process.env.PLANLOOP_SWIFT_EXECUTABLE ?? "/usr/bin/swift";
      const swiftArgs = ["test", "--package-path", path.join(repoRoot, "apps/desktop-macos"), "--filter", "ControlledAuthorityCrossLaneE2ETests"];
      const mcpCommand = path.join(repoRoot, "components/planloop-mcp/node_modules/.bin/tsx");
      const mcpArgs = ["--test", "tests/controlledAuthorityCrossLane.e2e.test.ts"];
      const desktopCwd = repoRoot;
      const mcpCwd = path.join(repoRoot, "components/planloop-mcp");
      const childEnv = { ...env, CLANG_MODULE_CACHE_PATH: process.env.CLANG_MODULE_CACHE_PATH ?? "/private/tmp/planloop-desktop-clang-module-cache" };
      const runDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-cross-lane-run-"));
      const launchDesktop = (label: string) => runChild(
        swiftExecutable,
        swiftArgs,
        desktopCwd,
        childEnv,
        {
          label,
          readyFile: path.join(runDirectory, `${label}.ready`),
          startupTimeoutMs: STARTUP_DEADLINE_MS,
          executionTimeoutMs: EXECUTION_DEADLINE_MS,
        },
      );
      const launchMcp = (label: string) => runChild(
        mcpCommand,
        mcpArgs,
        mcpCwd,
        env,
        {
          label,
          readyFile: path.join(runDirectory, `${label}.ready`),
          startupTimeoutMs: STARTUP_DEADLINE_MS,
          executionTimeoutMs: EXECUTION_DEADLINE_MS,
        },
      );

      try {
        const desktopPreflight = await launchDesktop("desktop-live-preflight");
        console.log(JSON.stringify({ stage: "individual-live-lane-preflight", child: childEvidence(desktopPreflight) }));
        assertChildPassed(desktopPreflight);

        const mcpPreflight = await launchMcp("mcp-live-preflight");
        console.log(JSON.stringify({ stage: "individual-live-lane-preflight", child: childEvidence(mcpPreflight) }));
        assertChildPassed(mcpPreflight);

        const [desktopResult, mcpResult] = await Promise.all([
          launchDesktop("desktop-cross-lane-final"),
          launchMcp("mcp-cross-lane-final"),
        ]);
        console.log(JSON.stringify({
          stage: "same-fixture-cross-lane-convergence",
          desktop: childEvidence(desktopResult),
          mcp: childEvidence(mcpResult),
        }));
        assertChildPassed(desktopResult);
        assertChildPassed(mcpResult);
      } finally {
        await fs.rm(runDirectory, { recursive: true, force: true });
      }

      const staleRequest = signAuthoritySnapshotRequest(fixture, {
        requestId: "cross-lane-stale-revision",
        nonce: "cross-lane-stale-nonce",
        expectedAuthorityRevision: Math.max(1, fixture.authorityRevision - 1),
      });
      const stale = await httpsJson(
        `${fixture.cloudURL}/v1/control-sessions/${fixture.session.id}/authority-snapshot`,
        "POST",
        staleRequest,
      );
      expect(stale.statusCode).toBe(409);
      expect(stale.body).toEqual({ error: "STALE_AUTHORITY_REVISION" });

      await revokeReadonlyCapability(fixture.capabilityId, fixture.controlPlane, Date.now());
      const revoked = await httpsJson(
        `${fixture.cloudURL}/v1/control-capabilities/introspect`,
        "POST",
        {},
        { authorization: `Bearer ${fixture.capabilityToken}` },
      );
      expect(revoked.statusCode).toBe(401);
      expect(revoked.body).toEqual({ error: "CAPABILITY_REVOKED" });

      console.log(JSON.stringify({
        fixture: expected,
        desktop: { result: "PASS", tests: "live broker socket" },
        mcp: { result: "PASS", tests: "initialize/tools/list/tools/call" },
        negative: ["STALE_AUTHORITY_REVISION", "CAPABILITY_REVOKED"],
        expiresAt: directSnapshot.body.expiresAt,
      }));
    } finally {
      await closeCrossLaneCloudFixture(fixture);
    }
  }, 180_000);
});
