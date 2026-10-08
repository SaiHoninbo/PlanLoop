import assert from "node:assert/strict";
import test from "node:test";
import type { ImpactScopedVerificationContextV1, ImpactScopedVerificationProjectionV1 } from "@planloop/shared-contracts";
import {
  ContinuationCoordinator, createAuthoritySatisfactionRecord,
  type ContinuationCoordinatorInput, type ContinuationCoordinatorResult, type ContinuationCheckpoint,
  type ContinuationImpactScopedVerificationInputV1, type FileContinuationCheckpointStore,
} from "../src/continuationEngine.js";
import { impactScopedVerificationFixtureV1 } from "./impactScopedVerificationFixtureV1.js";

const at = "2026-10-04T00:00:00.000Z";
test.beforeEach(() => test.mock.timers.enable({ apis: ["Date"], now: new Date(at) }));
test.afterEach(() => test.mock.timers.reset());

function normalInput(): ContinuationCoordinatorInput {
  const authority = createAuthoritySatisfactionRecord({
    recordId: "authority-acc3-1", goalId: "goal-1", repositoryId: "repo-1", workspaceId: "workspace-1",
    approvedScope: ["src"], allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD", "INDEPENDENT_VERIFIER", "LOCAL_SOURCE_WRITE", "AUTO_REPAIR"],
    authorityRevision: 3, approvedBy: "human-1", approvalEvidenceRef: "approval-1", approvedAt: at, validUntil: "2026-10-05T00:00:00.000Z", executionContextId: "context-1",
  });
  return {
    authority, request: { goalId: "goal-1", repositoryId: "repo-1", workspaceId: "workspace-1", scope: ["src"], capabilities: authority.allowedCapabilities, authorityRevision: 3 },
    lanes: ["a", "b"].map(obligationId => ({ laneId: `verifier:${obligationId}`, mode: "VERIFIER", status: "READY", scope: ["src"], dependencies: [] })),
    operation: "TEST", executionResilience: {
      contractVersion: 1, goalId: "goal-1", repositoryId: "repo-1", executionRunId: "run-1", executorId: "executor-1", authorityRevision: 3,
      status: "RUNNING", reason: "NONE", retryAfterMs: null, resetAt: null, lastMeaningfulProgressAt: at, lastEventAt: at, heartbeatTimeoutMs: 30_000,
      recoveryAttempts: 0, maxRecoveryAttempts: 2, updatedAt: at,
    },
  };
}
const shadow = (reader: (context: ImpactScopedVerificationContextV1) => unknown | Promise<unknown> = impactScopedVerificationFixtureV1): ContinuationImpactScopedVerificationInputV1 => ({ mode: "SHADOW", readCurrentImpactProjection: reader });
const run = async (lane: { laneId: string }) => ({ laneId: lane.laneId, status: "PASS" as const });
const checkpointStore = () => ({ write: async (_checkpoint: ContinuationCheckpoint) => undefined }) as unknown as FileContinuationCheckpointStore;
function governed(result: ContinuationCoordinatorResult & { turns?: number }) {
  return { before: result.before, after: result.after, lanes: result.lanes, results: result.results, checkpoint: result.checkpoint, ...(result.turns === undefined ? {} : { turns: result.turns }) };
}

test("ACC-3 proposed omission is observation only; Normal actually runs every verifier unchanged", async () => {
  const baseline = await new ContinuationCoordinator(checkpointStore()).runUntilStop(normalInput(), run);
  const runs: string[] = [];
  const result = await new ContinuationCoordinator(checkpointStore()).runUntilStop({ ...normalInput(), accelerationDeltaVerificationV1: shadow(context => {
    assert.deepEqual(runs, ["verifier:a", "verifier:b"]);
    assert.equal(Object.isFrozen(context.normalVerifierLaneIds), true);
    return impactScopedVerificationFixtureV1(context);
  }) }, async lane => { runs.push(lane.laneId); return run(lane); });
  assert.deepEqual(governed(result), governed(baseline));
  assert.deepEqual(result.accelerationDeltaVerificationV1?.proposedVerifierLaneIds, ["verifier:b"]);
  assert.deepEqual(result.accelerationDeltaVerificationV1?.proposedOmissions.map(row => row.verifierLaneId), ["verifier:a"]);
  assert.equal(result.accelerationDeltaVerificationV1?.verificationReductionActive, false);
  assert.equal(result.accelerationDeltaVerificationV1?.executionControl, "NONE");
  assert.equal(Object.hasOwn(result.checkpoint!, "accelerationDeltaVerificationV1"), false);
});

test("ACC-3 waits for all Normal repair turns and checkpoint writes, including the turn-limit checkpoint", async () => {
  for (const maxTurns of [1, 32]) {
    const execute = async (observe: boolean) => {
      test.mock.timers.setTime(new Date(at).getTime());
      const checkpoints: ContinuationCheckpoint[] = [];
      const store = { write: async (checkpoint: ContinuationCheckpoint) => { checkpoints.push(structuredClone(checkpoint)); } } as unknown as FileContinuationCheckpointStore;
      const input = normalInput();
      input.lanes = [
        { laneId: "writer", mode: "WRITER", status: "READY", scope: ["src"], dependencies: [], repairable: true },
        { laneId: "repair", mode: "REPAIR", status: "READY", scope: ["src"], dependencies: [] },
        { laneId: "repair-dependent", mode: "REPAIR", status: "READY", scope: ["src"], dependencies: ["repair"] },
      ];
      let reads = 0;
      const observedCheckpointCounts: number[] = [];
      if (observe) Object.defineProperty(input, "accelerationDeltaVerificationV1", { get: () => {
        observedCheckpointCounts.push(checkpoints.length); reads += 1;
        return shadow(context => {
          observedCheckpointCounts.push(checkpoints.length);
          // An optional provider read between Normal turns would expire authority.
          test.mock.timers.setTime(new Date("2026-10-06T00:00:00.000Z").getTime());
          return impactScopedVerificationFixtureV1(context);
        });
      } });
      const runs: string[] = [];
      const result = await new ContinuationCoordinator(store).runUntilStop(input, async lane => { runs.push(lane.laneId); return { laneId: lane.laneId, status: "FAIL" }; }, new Date(at), maxTurns);
      return { result, checkpoints, runs, reads, observedCheckpointCounts };
    };
    const baseline = await execute(false);
    const observed = await execute(true);
    assert.equal(observed.reads, 1);
    assert.ok(baseline.checkpoints.length >= 2);
    assert.deepEqual(observed.observedCheckpointCounts, [baseline.checkpoints.length, baseline.checkpoints.length]);
    assert.deepEqual(observed.runs, baseline.runs);
    assert.deepEqual(governed(observed.result), governed(baseline.result));
    assert.deepEqual(observed.checkpoints, baseline.checkpoints);
  }
});

for (const failure of ["top-getter", "mode-getter", "reader-getter", "throw", "reject", "projection-getter", "wrong-context", "missing-mapping", "no-inventory"] as const) {
  test(`ACC-3 ${failure} expands without altering Normal execution or its checkpoints`, async () => {
    const baseline = await new ContinuationCoordinator().advance(normalInput(), run);
    const input = normalInput();
    const config = shadow(context => {
      if (failure === "throw") throw new Error("optional provider");
      if (failure === "reject") return Promise.reject(new Error("optional provider"));
      const fixture = impactScopedVerificationFixtureV1(context);
      if (failure === "projection-getter") return Object.defineProperty(fixture, "evidence", { get: () => { throw new Error("untrusted getter"); } });
      if (failure === "wrong-context") return { ...fixture, context: { ...context, authorityRevision: 4 } };
      if (failure === "missing-mapping") return { ...fixture, testMappings: [] };
      if (failure === "no-inventory") return { ...fixture, current: { ...fixture.current, changedPaths: undefined } };
      return fixture;
    });
    if (failure === "top-getter") Object.defineProperty(input, "accelerationDeltaVerificationV1", { get: () => { throw new Error("optional getter"); } });
    else {
      if (failure === "mode-getter") Object.defineProperty(config, "mode", { get: () => { throw new Error("optional mode"); } });
      if (failure === "reader-getter") Object.defineProperty(config, "readCurrentImpactProjection", { get: () => { throw new Error("optional reader"); } });
      input.accelerationDeltaVerificationV1 = config;
    }
    const result = await new ContinuationCoordinator().advance(input, run);
    assert.deepEqual(governed(result), governed(baseline));
    assert.equal(result.accelerationDeltaVerificationV1?.disposition, "EXPAND_SCOPE");
    assert.deepEqual(result.accelerationDeltaVerificationV1?.proposedOmissions, []);
  });
}

test("ACC-3 timeout and late provider result cannot change returned evidence or Normal results", async () => {
  const baseline = await new ContinuationCoordinator().runUntilStop(normalInput(), run);
  let resolveLate: (() => void) | undefined;
  const result = await new ContinuationCoordinator().runUntilStop({ ...normalInput(), accelerationDeltaVerificationV1: shadow(context => new Promise(resolve => {
    resolveLate = () => resolve(impactScopedVerificationFixtureV1(context));
  })) }, run);
  assert.deepEqual(governed(result), governed(baseline));
  assert.deepEqual(result.accelerationDeltaVerificationV1?.reasonCodes, ["PROJECTION_TIMEOUT"]);
  const snapshot = JSON.stringify(result.accelerationDeltaVerificationV1);
  resolveLate!(); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(JSON.stringify(result.accelerationDeltaVerificationV1), snapshot);
});

test("ACC-3 returned plans are detached from mutable provider data", async () => {
  let payload: ImpactScopedVerificationProjectionV1 | undefined;
  const result = await new ContinuationCoordinator().advance({ ...normalInput(), accelerationDeltaVerificationV1: shadow(context => { payload = impactScopedVerificationFixtureV1(context); return payload; }) }, run);
  const snapshot = JSON.stringify(result.accelerationDeltaVerificationV1);
  (payload!.evidence[0].dependencies.sourcePaths as string[]).push("late-edit");
  assert.equal(JSON.stringify(result.accelerationDeltaVerificationV1), snapshot);
});

test("ACC-3 missing or inconsistent run identity does not manufacture context or call a provider", async () => {
  for (const executionResilience of [undefined, { ...normalInput().executionResilience!, authorityRevision: 4 }]) {
    let reads = 0;
    const result = await new ContinuationCoordinator().advance({ ...normalInput(), executionResilience, accelerationDeltaVerificationV1: shadow(() => { reads += 1; return null; }) }, run);
    assert.equal(reads, 0); assert.equal(result.results.length, 2);
    assert.deepEqual(result.accelerationDeltaVerificationV1?.reasonCodes, ["CONTEXT_MISMATCH"]);
  }
});

test("ACC-3 absent/disabled/active/enforce never alters Normal or reads projection data", async () => {
  const baseline = await new ContinuationCoordinator().advance(normalInput(), run);
  for (const mode of [undefined, "DISABLED", "ACTIVE", "ENFORCE"] as const) {
    let reads = 0;
    const config = mode === undefined ? undefined : { mode, readCurrentImpactProjection: () => { reads += 1; return null; } } as unknown as ContinuationImpactScopedVerificationInputV1;
    const result = await new ContinuationCoordinator().advance({ ...normalInput(), accelerationDeltaVerificationV1: config }, run);
    assert.deepEqual(governed(result), governed(baseline)); assert.equal(reads, 0);
    if (mode !== undefined) assert.equal(result.accelerationDeltaVerificationV1?.mode, "DISABLED");
    else assert.equal(Object.hasOwn(result, "accelerationDeltaVerificationV1"), false);
  }
});

test("ACC-3 Shadow plans and providers are not checkpointed or restored by resume", async () => {
  let reads = 0;
  const input = normalInput();
  const result = await new ContinuationCoordinator(checkpointStore()).advance({ ...input, accelerationDeltaVerificationV1: shadow(context => { reads += 1; return impactScopedVerificationFixtureV1(context); }) }, run);
  const checkpoint = JSON.parse(JSON.stringify(result.checkpoint)) as ContinuationCheckpoint;
  assert.equal(JSON.stringify(checkpoint).includes("acceleration"), false);
  const resumed = await new ContinuationCoordinator().resumeFromCheckpoint(checkpoint, input.authority, input.request, run, new Date(at));
  assert.equal(reads, 1); assert.equal(Object.hasOwn(resumed, "accelerationDeltaVerificationV1"), false);
});
