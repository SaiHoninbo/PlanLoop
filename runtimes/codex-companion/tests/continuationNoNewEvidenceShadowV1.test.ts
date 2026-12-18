import assert from "node:assert/strict";
import test from "node:test";
import {
  INFORMATION_GAIN_KEYS_V1,
  type InformationGainAttemptV1,
  type InformationGainObservationV1,
} from "@planloop/shared-contracts";
import {
  ContinuationCoordinator,
  createAuthoritySatisfactionRecord,
  type ContinuationCoordinatorInput,
  type ContinuationCoordinatorResult,
  type ContinuationCheckpoint,
  type ContinuationNoNewEvidenceInputV1,
  type FileContinuationCheckpointStore,
} from "../src/continuationEngine.js";

const now = "2026-10-04T00:00:00.000Z";
const strategyA = `acc2-v1-${"a".repeat(64)}`;
const strategyB = `acc2-v1-${"b".repeat(64)}`;
test.beforeEach(() => test.mock.timers.enable({ apis: ["Date"], now: new Date(now) }));
test.afterEach(() => test.mock.timers.reset());

function normalInput(): ContinuationCoordinatorInput {
  const authority = createAuthoritySatisfactionRecord({
    recordId: "authority-acc2-1", goalId: "goal-1", repositoryId: "repo-1", workspaceId: "workspace-1",
    approvedScope: ["src"], allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD", "AUTO_REPAIR", "LOCAL_SOURCE_WRITE"],
    authorityRevision: 3, approvedBy: "human-1", approvalEvidenceRef: "approval-1",
    approvedAt: now, validUntil: "2026-10-05T00:00:00.000Z", executionContextId: "context-1",
  });
  return {
    authority,
    request: { goalId: "goal-1", repositoryId: "repo-1", workspaceId: "workspace-1", scope: authority.approvedScope, capabilities: authority.allowedCapabilities, authorityRevision: 3 },
    lanes: ["a-one", "b", "a-two", "a-three"].map((laneId, index, all) => ({
      laneId,
      semanticStrategyIdV1: laneId === "b" ? strategyB : strategyA,
      mode: "READONLY", status: "READY", scope: ["src"], dependencies: index === 0 ? [] : [all[index - 1]],
    })),
    operation: "TEST",
    executionResilience: {
      contractVersion: 1, goalId: "goal-1", repositoryId: "repo-1", executionRunId: "run-1", executorId: "executor-1",
      authorityRevision: 3, status: "RUNNING", reason: "NONE", retryAfterMs: null, resetAt: null,
      lastMeaningfulProgressAt: now, lastEventAt: now, heartbeatTimeoutMs: 30_000,
      recoveryAttempts: 0, maxRecoveryAttempts: 2, updatedAt: now,
    },
  };
}
function gains(attempt: InformationGainAttemptV1): InformationGainObservationV1 {
  return {
    contractVersion: 1, attempt: { ...attempt },
    gains: Object.fromEntries(INFORMATION_GAIN_KEYS_V1.map(key => [key, {
      value: false, sourceRefs: [`observation:${key}`], observedAt: new Date().toISOString(),
    }])) as unknown as InformationGainObservationV1["gains"],
  };
}
function shadow(reader: (attempt: InformationGainAttemptV1) => unknown | Promise<unknown> = gains): ContinuationNoNewEvidenceInputV1 {
  return { mode: "SHADOW", readProgressObservation: reader };
}
function governed(result: ContinuationCoordinatorResult & { turns?: number }) {
  return { before: result.before, after: result.after, lanes: result.lanes, results: result.results, checkpoint: result.checkpoint, ...(result.turns === undefined ? {} : { turns: result.turns }) };
}
const run = async (lane: { laneId: string }) => ({ laneId: lane.laneId, status: "PASS" as const });

test("ACC-2 source seam records strategy A without blocking any Normal READY execution", async () => {
  const baselineRuns: string[] = [];
  const baseline = await new ContinuationCoordinator().runUntilStop(normalInput(), async lane => { baselineRuns.push(lane.laneId); return run(lane); });
  const observedRuns: string[] = [];
  const contexts: InformationGainAttemptV1[] = [];
  const result = await new ContinuationCoordinator().runUntilStop({
    ...normalInput(), accelerationNoNewEvidenceV1: shadow(attempt => {
      assert.equal(observedRuns.length, 4);
      assert.equal(Object.isFrozen(attempt), true);
      contexts.push(attempt);
      const observation = gains(attempt);
      if (attempt.strategyId === strategyB) return { ...observation, gains: { ...observation.gains, NEW_ARTIFACT: { ...observation.gains.NEW_ARTIFACT, value: true } } };
      return observation;
    }),
  }, async lane => { observedRuns.push(lane.laneId); return run(lane); });
  assert.deepEqual(observedRuns, baselineRuns);
  assert.deepEqual(governed(result), governed(baseline));
  assert.deepEqual(contexts.map(row => [row.attemptOrdinal, row.completionOrdinal]), [[1, 2], [3, 4], [5, 6], [7, 8]]);
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.wouldBlockStrategyIds, [strategyA]);
  assert.equal(result.accelerationNoNewEvidenceV1?.observations[2]?.disposition, "WOULD_BLOCK_STRATEGY");
  assert.equal(result.accelerationNoNewEvidenceV1?.enforcement, "DISABLED");
  assert.equal(result.accelerationNoNewEvidenceV1?.executionControl, "NONE");
});

test("ACC-2 missing six-dimensional evidence never interprets identical PASS results as NONE", async () => {
  const result = await new ContinuationCoordinator().runUntilStop({
    ...normalInput(), accelerationNoNewEvidenceV1: shadow(attempt => ({ laneId: attempt.laneId, status: "PASS", reason: "unchanged" })),
  }, run);
  assert.ok(result.accelerationNoNewEvidenceV1?.observations.every(row => row.informationGain === "NOT_PROVEN"));
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.wouldBlockStrategyIds, []);
  assert.equal(result.lanes.every(lane => lane.status === "PASS"), true);
});

test("ACC-2 does not read progress without an exact ephemeral execution Run identity", async () => {
  for (const progressRunId of [undefined, "run-mismatch"] as const) {
    const input = normalInput();
    delete input.executionResilience;
    if (progressRunId !== undefined) input.progressExecutionRunIdV1 = progressRunId;
    let reads = 0;
    input.accelerationNoNewEvidenceV1 = shadow(attempt => {
      reads += 1;
      return gains(attempt);
    });
    const result = await new ContinuationCoordinator().runUntilStop(input, run);
    assert.equal(reads, 0);
    assert.deepEqual(result.accelerationNoNewEvidenceV1?.observations, []);
    assert.equal(result.accelerationNoNewEvidenceV1?.enforcement, "DISABLED");
    assert.equal(result.accelerationNoNewEvidenceV1?.executionControl, "NONE");
  }
});

test("ACC-2 uses the exact owner-validated progress Run as ephemeral attempt identity", async () => {
  const input = normalInput();
  delete input.executionResilience;
  input.progressExecutionRunIdV1 = input.authority!.executionContextId;
  const strategyId = `acc2-v1-${"b".repeat(64)}`;
  input.lanes = input.lanes.map(lane => ({ ...lane, semanticStrategyIdV1: strategyId }));
  const attempts: InformationGainAttemptV1[] = [];
  input.accelerationNoNewEvidenceV1 = shadow(attempt => {
    attempts.push(attempt);
    return gains(attempt);
  });
  const result = await new ContinuationCoordinator().runUntilStop(input, run);
  assert.equal(attempts.length, input.lanes.length);
  assert.ok(attempts.every(attempt => attempt.executionRunId === input.progressExecutionRunIdV1));
  assert.equal(result.accelerationNoNewEvidenceV1?.observations.length, input.lanes.length);
  assert.equal(result.accelerationNoNewEvidenceV1?.enforcement, "DISABLED");
  assert.equal(result.accelerationNoNewEvidenceV1?.executionControl, "NONE");
  assert.equal(JSON.stringify(result.checkpoint).includes("progressExecutionRunIdV1"), false);
});

test("ACC-2 uses the compiled Goal DAG strategy identity without an external lane mapping", async () => {
  const strategyId = `acc2-v1-${"a".repeat(64)}`;
  const input = normalInput();
  input.lanes = input.lanes.map(lane => ({ ...lane, semanticStrategyIdV1: strategyId }));
  input.accelerationNoNewEvidenceV1 = { mode: "SHADOW", readProgressObservation: gains };
  const observed: string[] = [];
  const result = await new ContinuationCoordinator().runUntilStop(input, async lane => {
    observed.push(lane.semanticStrategyIdV1 ?? "missing");
    return run(lane);
  });

  assert.deepEqual(observed, Array(4).fill(strategyId));
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.wouldBlockStrategyIds, [strategyId]);
  assert.ok(result.accelerationNoNewEvidenceV1?.observations.every(row => row.attempt.strategyId === strategyId));
  assert.equal(result.accelerationNoNewEvidenceV1?.executionControl, "NONE");
});

test("ACC-2 does not infer strategy identity when a lane has none", async () => {
  const input = normalInput();
  input.lanes = input.lanes.slice(0, 1).map(({ semanticStrategyIdV1: _identity, ...lane }) => lane);
  let reads = 0;
  input.accelerationNoNewEvidenceV1 = { mode: "SHADOW", readProgressObservation: () => { reads += 1; return null; } };
  const result = await new ContinuationCoordinator().runUntilStop(input, run);

  assert.equal(reads, 0);
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.wouldBlockStrategyIds, []);
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.observations, []);
  assert.ok(result.accelerationNoNewEvidenceV1?.reasonCodes.includes("STRATEGY_NOT_MAPPED"));
});

test("ACC-2 read errors, wrong context and unknown gain break the A streak", async () => {
  for (const failure of ["throw", "wrong-run", "unknown"] as const) {
    const result = await new ContinuationCoordinator().runUntilStop({
      ...normalInput(), accelerationNoNewEvidenceV1: shadow(attempt => {
        const observation = gains(attempt);
        if (attempt.laneId !== "a-two") return observation;
        if (failure === "throw") throw new Error("unavailable");
        if (failure === "wrong-run") return { ...observation, attempt: { ...attempt, executionRunId: "wrong-run" } };
        return { ...observation, gains: { ...observation.gains, NEW_STATE: { ...observation.gains.NEW_STATE, value: "NOT_PROVEN" } } };
      }),
    }, run);
    assert.deepEqual(result.accelerationNoNewEvidenceV1?.wouldBlockStrategyIds, []);
    assert.equal(result.accelerationNoNewEvidenceV1?.observations[2]?.informationGain, "NOT_PROVEN");
    assert.equal(result.accelerationNoNewEvidenceV1?.observations[3]?.consecutiveNoneCount, 1);
  }
});

test("ACC-2 waits for all governed turns and checkpoints before touching configuration or providers", async () => {
  const execute = async (observe: boolean) => {
    const checkpoints: ContinuationCheckpoint[] = [];
    const store = { write: async (checkpoint: ContinuationCheckpoint) => { checkpoints.push(structuredClone(checkpoint)); } } as unknown as FileContinuationCheckpointStore;
    const runs: string[] = [];
    const input = normalInput();
    input.lanes = [
      { laneId: "a-one", mode: "WRITER", status: "READY", scope: ["src"], dependencies: [], repairable: true },
      { laneId: "a-two", mode: "REPAIR", status: "READY", scope: ["src"], dependencies: [] },
      { laneId: "a-three", mode: "REPAIR", status: "READY", scope: ["src"], dependencies: ["a-two"] },
    ];
    let configReads = 0;
    if (observe) Object.defineProperty(input, "accelerationNoNewEvidenceV1", {
      get: () => {
        configReads += 1;
        assert.equal(checkpoints.length, 2);
        return shadow(attempt => {
          assert.equal(checkpoints.length, 2);
          // Would expire governance if this optional read happened between turns.
          test.mock.timers.setTime(new Date("2026-10-06T00:00:00.000Z").getTime());
          return gains(attempt);
        });
      },
    });
    const result = await new ContinuationCoordinator(store).runUntilStop(input, async lane => {
      runs.push(lane.laneId);
      return { laneId: lane.laneId, status: "FAIL" };
    });
    return { result, runs, checkpoints, configReads };
  };
  const baseline = await execute(false);
  const observed = await execute(true);
  assert.equal(observed.result.turns, 2);
  assert.equal(observed.configReads, 1);
  assert.deepEqual(observed.runs, baseline.runs);
  assert.deepEqual(governed(observed.result), governed(baseline.result));
  assert.deepEqual(observed.checkpoints, baseline.checkpoints);
  assert.ok(observed.checkpoints.every(checkpoint => !Object.hasOwn(checkpoint, "accelerationNoNewEvidenceV1")));
});

test("ACC-2 provider batch reads run in parallel; timeout and late resolution leave Normal and returned evidence untouched", async () => {
  const baseline = await new ContinuationCoordinator().runUntilStop(normalInput(), run);
  const pending: (() => void)[] = [];
  const result = await new ContinuationCoordinator().runUntilStop({
    ...normalInput(), accelerationNoNewEvidenceV1: shadow(attempt => new Promise(resolve => { pending.push(() => resolve(gains(attempt))); })),
  }, run);
  assert.equal(pending.length, 4);
  assert.deepEqual(governed(result), governed(baseline));
  assert.ok(result.accelerationNoNewEvidenceV1?.observations.every(row => row.reasonCodes.includes("PROGRESS_PROVIDER_TIMEOUT")));
  const snapshot = JSON.stringify(result.accelerationNoNewEvidenceV1);
  pending.forEach(resolve => resolve());
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(JSON.stringify(result.accelerationNoNewEvidenceV1), snapshot);
});

test("ACC-2 returned valid evidence is detached from mutable provider objects", async () => {
  const payloads: InformationGainObservationV1[] = [];
  const result = await new ContinuationCoordinator().runUntilStop({
    ...normalInput(), accelerationNoNewEvidenceV1: shadow(attempt => { const payload = gains(attempt); payloads.push(payload); return payload; }),
  }, run);
  const snapshot = JSON.stringify(result.accelerationNoNewEvidenceV1);
  const mutable = payloads[0].gains.NEW_EVIDENCE.sourceRefs as string[];
  mutable.push("late-edit");
  assert.equal(JSON.stringify(result.accelerationNoNewEvidenceV1), snapshot);
});

test("ACC-2 concurrent uses of a strategy never become a repetition", async () => {
  const input = normalInput();
  input.lanes = input.lanes.filter(lane => lane.laneId !== "b").map(lane => ({ ...lane, dependencies: [] }));
  input.accelerationNoNewEvidenceV1 = shadow();
  const result = await new ContinuationCoordinator().runUntilStop(input, async lane => { await new Promise<void>(resolve => setImmediate(resolve)); return run(lane); });
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.wouldBlockStrategyIds, []);
  assert.equal(result.results.length, 3);
  assert.ok(result.accelerationNoNewEvidenceV1?.observations.slice(1).every(row => row.reasonCodes.includes("STRATEGY_ATTEMPTS_OVERLAP")));
});

test("ACC-2 incomplete strategy identity does not invoke a provider", async () => {
  let reads = 0;
  const input = normalInput();
  input.lanes = input.lanes.map(({ semanticStrategyIdV1: _identity, ...lane }) => lane);
  input.accelerationNoNewEvidenceV1 = { mode: "SHADOW", readProgressObservation: () => { reads += 1; return null; } };
  const result = await new ContinuationCoordinator().runUntilStop(input, run);
  assert.equal(reads, 0);
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.reasonCodes, ["STRATEGY_NOT_MAPPED"]);
  assert.equal(result.results.length, 4);
});

test("ACC-2 unknown run identity cannot be manufactured from a lane or provider", async () => {
  const input = normalInput();
  input.executionResilience = { ...input.executionResilience!, executionRunId: "wrong-bound-run", authorityRevision: 4 };
  let reads = 0;
  input.accelerationNoNewEvidenceV1 = shadow(() => { reads += 1; return null; });
  const result = await new ContinuationCoordinator().advance(input, run);
  assert.equal(reads, 0);
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.observations, []);
  assert.equal(result.results.length, 4);
});

for (const badConfig of ["top-getter", "reader-getter", "observation-getter"] as const) {
  test(`ACC-2 ${badConfig} failure cannot change Normal execution`, async () => {
    const baseline = await new ContinuationCoordinator().runUntilStop(normalInput(), run);
    const input = normalInput();
    const config = shadow();
    if (badConfig === "top-getter") Object.defineProperty(input, "accelerationNoNewEvidenceV1", { get: () => { throw new Error("optional config failed"); } });
    else {
      if (badConfig === "reader-getter") Object.defineProperty(config, "readProgressObservation", { get: () => { throw new Error("optional reader failed"); } });
      if (badConfig === "observation-getter") Object.defineProperty(config, "readProgressObservation", { value: () => Object.defineProperty({}, "attempt", { enumerable: true, get: () => { throw new Error("optional observation failed"); } }) });
      input.accelerationNoNewEvidenceV1 = config;
    }
    const result = await new ContinuationCoordinator().runUntilStop(input, run);
    assert.deepEqual(governed(result), governed(baseline));
    assert.deepEqual(result.accelerationNoNewEvidenceV1?.wouldBlockStrategyIds, []);
    assert.equal(result.accelerationNoNewEvidenceV1?.executionControl, "NONE");
  });
}

for (const mode of ["DISABLED", "ENFORCE", "ACTIVE"] as const) {
  test(`ACC-2 injected mode ${mode} never controls execution or reads the provider`, async () => {
    let reads = 0;
    const config = { mode, readProgressObservation: () => { reads += 1; return null; } } as unknown as ContinuationNoNewEvidenceInputV1;
    const result = await new ContinuationCoordinator().runUntilStop({ ...normalInput(), accelerationNoNewEvidenceV1: config }, run);
    assert.equal(reads, 0);
    assert.equal(result.results.length, 4);
    assert.equal(result.accelerationNoNewEvidenceV1?.enforcement, "DISABLED");
    assert.deepEqual(result.accelerationNoNewEvidenceV1?.wouldBlockStrategyIds, []);
  });
}

test("ACC-2 history is run-local and never retained across advance or checkpoint resume", async () => {
  let saved: ContinuationCheckpoint | undefined;
  const store = { write: async (checkpoint: ContinuationCheckpoint) => { saved = structuredClone(checkpoint); } } as unknown as FileContinuationCheckpointStore;
  const coordinator = new ContinuationCoordinator(store);
  const input = normalInput();
  input.lanes = input.lanes.slice(0, 1);
  input.accelerationNoNewEvidenceV1 = shadow();
  for (let i = 0; i < 2; i += 1) {
    const result = await coordinator.advance(input, run);
    assert.equal(result.accelerationNoNewEvidenceV1?.observations[0].consecutiveNoneCount, 1);
    assert.deepEqual(result.accelerationNoNewEvidenceV1?.wouldBlockStrategyIds, []);
  }
  assert.ok(saved);
  assert.equal(Object.hasOwn(saved, "accelerationNoNewEvidenceV1"), false);
  const serializedCheckpoint = JSON.stringify(saved);
  assert.equal(saved.lanes[0].semanticStrategyIdV1, undefined); // derived identity is recomputed from fresh Goal/Repo inputs
  assert.equal(serializedCheckpoint.includes(strategyA), false);
  assert.equal(serializedCheckpoint.includes("attemptOrdinal"), false); // run-local observation history is not checkpointed
  const resumed = await coordinator.resumeFromCheckpoint(saved, input.authority, input.request, run);
  assert.equal(resumed.accelerationNoNewEvidenceV1, undefined);
});

test("ACC-2 cannot authorize a material-gated PUSH or manufacture attempted work", async () => {
  const input = normalInput();
  input.operation = "PUSH";
  let reads = 0;
  input.accelerationNoNewEvidenceV1 = shadow(() => { reads += 1; return null; });
  const result = await new ContinuationCoordinator().runUntilStop(input, async () => { throw new Error("must not run at a material gate"); });
  assert.equal(result.after.outcome, "HUMAN_MATERIAL_GATE");
  assert.equal(reads, 0);
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.observations, []);
  assert.equal(result.accelerationNoNewEvidenceV1?.executionControl, "NONE");
});

test("ACC-2 leaves the durable Normal turn limit and fail-closed outcome unchanged", async () => {
  const input = normalInput();
  input.lanes = [
    { laneId: "a-one", mode: "WRITER", status: "READY", scope: ["src"], dependencies: [], repairable: true },
    { laneId: "a-two", mode: "REPAIR", status: "READY", scope: ["src"], dependencies: ["a-one"] },
  ];
  const checkpoints: ContinuationCheckpoint[] = [];
  const store = { write: async (checkpoint: ContinuationCheckpoint) => { checkpoints.push(structuredClone(checkpoint)); } } as unknown as FileContinuationCheckpointStore;
  input.accelerationNoNewEvidenceV1 = shadow(attempt => {
    assert.equal(checkpoints.at(-1)?.lastOutcome, "FAIL_CLOSED");
    return gains(attempt);
  });
  const result = await new ContinuationCoordinator(store).runUntilStop(input, async lane => ({ laneId: lane.laneId, status: "FAIL" }), new Date(now), 1);
  assert.equal(result.after.outcome, "FAIL_CLOSED");
  assert.equal(result.checkpoint?.lastOutcome, "FAIL_CLOSED");
  assert.equal(result.accelerationNoNewEvidenceV1?.executionControl, "NONE");
  assert.equal(Object.hasOwn(checkpoints.at(-1)!, "accelerationNoNewEvidenceV1"), false);
});
