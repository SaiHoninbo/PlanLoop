import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ContinuationCoordinator,
  FileContinuationCheckpointStore,
  createAuthoritySatisfactionRecord,
  createMaterialGateRequirement,
  type AuthoritySatisfactionRecord,
  type ContinuationLane,
  type MaterialReadyEvent,
} from "../src/continuationEngine.js";
import { MaterialGateContinuationRuntime } from "../src/materialGateContinuation.js";

const digest = (value: string): string => createHash("sha256").update(value).digest("hex");

function authority(overrides: Partial<Parameters<typeof createAuthoritySatisfactionRecord>[0]> = {}): AuthoritySatisfactionRecord {
  return createAuthoritySatisfactionRecord({
    recordId: "authority-record-1",
    goalId: "goal-1",
    workspaceId: "workspace-1",
    repositoryId: "repo-1",
    approvedScope: ["src/a.ts"],
    allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD"],
    authorityRevision: 3,
    approvedBy: "human-1",
    approvalEvidenceRef: "approval-1",
    approvedAt: "2026-09-18T00:00:00.000Z",
    validUntil: "2026-09-19T00:00:00.000Z",
    executionContextId: "context-1",
    ...overrides,
  });
}

function lanes(): readonly ContinuationLane[] {
  return [{ laneId: "lane-1", mode: "READONLY", status: "READY", dependencies: [], scope: ["src/a.ts"] }];
}

function requirement() {
  return createMaterialGateRequirement({
    requirementId: "material-requirement-1",
    goalId: "goal-1",
    repositoryId: "repo-1",
    action: "RUN_PRODUCT_CLOSURE_END_TO_END",
    authorityRevision: 3,
    scopeDigest: digest("scope"),
    targetDigest: digest("target"),
    planDigest: digest("plan"),
    requiredMaterial: ["PLANLOOP_PLATFORM_BOOTSTRAP_ISSUER", "PLANLOOP_PLATFORM_BOOTSTRAP_JWKS_URI"],
    createdAt: "2026-09-18T12:00:00.000Z",
  });
}

function event(overrides: Partial<MaterialReadyEvent> = {}): MaterialReadyEvent {
  return {
    contractVersion: 1,
    requirementId: "material-requirement-1",
    goalId: "goal-1",
    repositoryId: "repo-1",
    action: "RUN_PRODUCT_CLOSURE_END_TO_END",
    authorityRevision: 3,
    scopeDigest: digest("scope"),
    targetDigest: digest("target"),
    planDigest: digest("plan"),
    environment: "UNKNOWN",
    materialRevision: "staging-material-revision-1",
    provenanceRef: "staging-authority-event-1",
    observedAt: "2026-09-18T12:01:00.000Z",
    ...overrides,
  };
}

function input() {
  const record = authority();
  return {
    authority: record,
    request: {
      goalId: record.goalId,
      workspaceId: record.workspaceId,
      repositoryId: record.repositoryId,
      scope: record.approvedScope,
      capabilities: record.allowedCapabilities,
      authorityRevision: record.authorityRevision,
      scopeDigest: digest("scope"),
      targetDigest: digest("target"),
      planDigest: digest("plan"),
    },
    lanes: lanes(),
    criteria: [{ criterionId: "criterion-1", status: "PENDING" as const, required: true }],
    operation: "DEPLOY" as const,
  };
}

async function tempStore(): Promise<{ directory: string; store: FileContinuationCheckpointStore }> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-material-gate-resume-"));
  return { directory, store: new FileContinuationCheckpointStore(path.join(directory, "checkpoint.json")) };
}

test("material boundary persists a non-secret WAITING_FOR_MATERIAL checkpoint", async () => {
  const { directory, store } = await tempStore();
  try {
    let invoked = false;
    const runtime = new MaterialGateContinuationRuntime(store);
    const result = await runtime.runUntilMaterialBoundary(input(), async () => {
      invoked = true;
      return { laneId: "lane-1", status: "PASS" };
    }, requirement(), new Date("2026-09-18T12:00:00.000Z"));
    assert.equal(result.state, "WAITING_FOR_MATERIAL");
    assert.equal(result.result.after.outcome, "WAITING_FOR_MATERIAL");
    assert.equal(invoked, false);
    const checkpoint = await store.read();
    assert.equal(checkpoint?.lastOutcome, "WAITING_FOR_MATERIAL");
    assert.equal(checkpoint?.materialRequirement?.status, "WAITING");
    assert.equal(checkpoint?.materialRequirement?.notificationState, "EMITTED");
    assert.equal(checkpoint?.materialRequirement?.handoffState, "UNRESOLVED");
    assert.doesNotMatch(JSON.stringify(checkpoint), /raw-secret-sentinel/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("unchanged waiting checkpoints emit once, suppress repeats, and survive restart", async () => {
  const { directory, store } = await tempStore();
  try {
    let coordinatorCalls = 0;
    let releases = 0;
    const runtime = new MaterialGateContinuationRuntime(store, new ContinuationCoordinator(store), () => new Date("2026-09-18T12:00:00.000Z"), {
      releaseForWait: async () => { releases += 1; },
    });
    const first = await runtime.runUntilMaterialBoundary(input(), async () => {
      coordinatorCalls += 1;
      return { laneId: "lane-1", status: "PASS" };
    }, requirement(), new Date("2026-09-18T12:00:00.000Z"));
    const second = await runtime.runUntilMaterialBoundary(input(), async () => {
      coordinatorCalls += 1;
      return { laneId: "lane-1", status: "PASS" };
    }, requirement(), new Date("2026-09-18T12:01:00.000Z"));
    const restarted = new MaterialGateContinuationRuntime(store);
    const third = await restarted.runUntilMaterialBoundary(input(), async () => {
      coordinatorCalls += 1;
      return { laneId: "lane-1", status: "PASS" };
    }, requirement(), new Date("2026-09-18T12:02:00.000Z"));
    assert.equal(first.state, "WAITING_FOR_MATERIAL");
    assert.equal(first.result.materialWaitNotification, "EMIT");
    assert.equal(second.result.materialWaitNotification, "SUPPRESS");
    assert.equal(third.result.materialWaitNotification, "SUPPRESS");
    assert.equal(coordinatorCalls, 0);
    assert.equal(releases, 1);
    assert.equal((await store.read())?.materialRequirement?.notificationState, "EMITTED");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("known material owner records a durable handoff without persisting secret material", async () => {
  const { directory, store } = await tempStore();
  try {
    const knownRequirement = createMaterialGateRequirement({
      ...requirement(),
      acquisitionChannel: "APPROVED_STAGING_SECRET_CHANNEL",
      materialOwner: "STAGING_OPERATOR",
      requiredMaterial: ["PLANLOOP_PLATFORM_BOOTSTRAP_ISSUER"],
    });
    const runtime = new MaterialGateContinuationRuntime(store);
    await runtime.runUntilMaterialBoundary(input(), async () => ({ laneId: "lane-1", status: "PASS" }), knownRequirement, new Date("2026-09-18T12:00:00.000Z"));
    const checkpoint = await store.read();
    assert.equal(checkpoint?.materialRequirement?.handoffState, "SENT");
    assert.doesNotMatch(JSON.stringify(checkpoint), /raw-secret-sentinel/);
    assert.doesNotMatch(JSON.stringify(checkpoint), /token|bearer|password/i);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("suspension releases the active writer only after the durable wait is written", async () => {
  const { directory, store } = await tempStore();
  try {
    let released = false;
    let persistedBeforeRelease = false;
    const runtime = new MaterialGateContinuationRuntime(store, new ContinuationCoordinator(store), () => new Date("2026-09-18T12:00:00.000Z"), {
      releaseForWait: async ({ checkpoint }) => {
        persistedBeforeRelease = (await store.read())?.lastOutcome === checkpoint.lastOutcome;
        released = true;
      },
    });
    await runtime.runUntilMaterialBoundary(input(), async () => ({ laneId: "lane-1", status: "PASS" }), requirement(), new Date("2026-09-18T12:00:00.000Z"));
    assert.equal(released, true);
    assert.equal(persistedBeforeRelease, true);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("invalid or unverified material-ready events preserve the wait and never invoke the runner", async () => {
  const { directory, store } = await tempStore();
  try {
    const runtime = new MaterialGateContinuationRuntime(store);
    await runtime.runUntilMaterialBoundary(input(), async () => ({ laneId: "lane-1", status: "PASS" }), requirement(), new Date("2026-09-18T12:00:00.000Z"));
    let invoked = false;
    const invalid = await runtime.resumeFromMaterialReady({
      event: event({ scopeDigest: digest("wrong-scope") }),
      authority: authority(),
      request: input().request,
      runner: async () => {
        invoked = true;
        return { laneId: "lane-1", status: "PASS" };
      },
      executionAction: "RUN_PRODUCT_CLOSURE_END_TO_END",
      readinessVerifier: async () => ({ valid: true }),
    });
    assert.equal(invalid.state, "WAITING_FOR_MATERIAL");
    assert.equal(invoked, false);
    const unverified = await runtime.resumeFromMaterialReady({
      event: event(),
      authority: authority(),
      request: input().request,
      runner: async () => {
        invoked = true;
        return { laneId: "lane-1", status: "PASS" };
      },
      executionAction: "RUN_PRODUCT_CLOSURE_END_TO_END",
      readinessVerifier: async () => ({ valid: false, reason: "EVENT_NOT_FROM_APPROVED_CHANNEL" }),
    });
    assert.equal(unverified.state, "WAITING_FOR_MATERIAL");
    assert.equal(invoked, false);
    assert.equal((await store.read())?.lastOutcome, "WAITING_FOR_MATERIAL");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("material-ready identity mismatches fail closed without crossing the waiting boundary", async () => {
  const cases: Array<{ label: string; event: Partial<MaterialReadyEvent>; reason: string }> = [
    { label: "Goal", event: { goalId: "other-goal" }, reason: "REQUIREMENT_MISMATCH" },
    { label: "Action", event: { action: "OTHER_ACTION" }, reason: "REQUIREMENT_MISMATCH" },
    { label: "repository", event: { repositoryId: "other-repository" }, reason: "REQUIREMENT_MISMATCH" },
    { label: "authority revision", event: { authorityRevision: 2 }, reason: "AUTHORITY_REVISION_MISMATCH" },
    { label: "target", event: { targetDigest: digest("other-target") }, reason: "TARGET_DIGEST_MISMATCH" },
    { label: "plan", event: { planDigest: digest("other-plan") }, reason: "PLAN_DIGEST_MISMATCH" },
    { label: "environment", event: { environment: "staging" }, reason: "REQUIREMENT_MISMATCH" },
  ];
  for (const current of cases) {
    const { directory, store } = await tempStore();
    try {
      const runtime = new MaterialGateContinuationRuntime(store);
      await runtime.runUntilMaterialBoundary(input(), async () => ({ laneId: "lane-1", status: "PASS" }), requirement(), new Date("2026-09-18T12:00:00.000Z"));
      let calls = 0;
      const result = await runtime.resumeFromMaterialReady({
        event: event(current.event),
        authority: authority(),
        request: input().request,
        runner: async lane => {
          calls += 1;
          return { laneId: lane.laneId, status: "PASS" };
        },
        executionAction: "RUN_PRODUCT_CLOSURE_END_TO_END",
        readinessVerifier: async () => ({ valid: true }),
      });
      assert.equal(result.state, "WAITING_FOR_MATERIAL", current.label);
      assert.equal(result.state === "WAITING_FOR_MATERIAL" ? result.reason : "", current.reason, current.label);
      assert.equal(calls, 0, current.label);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
});

test("stale material events do not wake a waiting execution", async () => {
  const { directory, store } = await tempStore();
  try {
    const runtime = new MaterialGateContinuationRuntime(store);
    await runtime.runUntilMaterialBoundary(input(), async () => ({ laneId: "lane-1", status: "PASS" }), requirement(), new Date("2026-09-18T12:00:00.000Z"));
    const result = await runtime.resumeFromMaterialReady({
      event: event({ observedAt: "2026-09-18T11:59:00.000Z" }),
      authority: authority(),
      request: input().request,
      runner: async () => ({ laneId: "lane-1", status: "PASS" }),
      executionAction: "RUN_PRODUCT_CLOSURE_END_TO_END",
      readinessVerifier: async () => ({ valid: true }),
    });
    assert.equal(result.state, "WAITING_FOR_MATERIAL");
    assert.equal(result.state === "WAITING_FOR_MATERIAL" ? result.reason : "", "STALE_EVENT");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("a verified material-ready event resumes the same execution once and rejects duplicate replay", async () => {
  const { directory, store } = await tempStore();
  try {
    const runtime = new MaterialGateContinuationRuntime(store, new ContinuationCoordinator(store));
    await runtime.runUntilMaterialBoundary(input(), async () => ({ laneId: "lane-1", status: "PASS" }), requirement(), new Date("2026-09-18T12:00:00.000Z"));
    let calls = 0;
    const resume = () => runtime.resumeFromMaterialReady({
      event: event(),
      authority: authority(),
      request: input().request,
      runner: async lane => {
        calls += 1;
        return { laneId: lane.laneId, status: "PASS" };
      },
      executionAction: "RUN_PRODUCT_CLOSURE_END_TO_END",
      readinessVerifier: async () => ({ valid: true }),
      now: new Date("2026-09-18T12:02:00.000Z"),
    });
    const resumed = await resume();
    assert.equal(resumed.state, "RESUMED");
    assert.equal(calls, 1);
    assert.equal(resumed.state === "RESUMED" ? resumed.result.after.authority.valid : false, true);
    assert.equal((await store.read())?.materialRequirement?.status, "SATISFIED");
    const duplicate = await resume();
    assert.equal(duplicate.state, "ALREADY_RESUMED");
    assert.equal(calls, 1);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("restart rebinds the exact waiting checkpoint and fails closed on a different authority revision", async () => {
  const { directory, store } = await tempStore();
  try {
    const first = new MaterialGateContinuationRuntime(store);
    await first.runUntilMaterialBoundary(input(), async () => ({ laneId: "lane-1", status: "PASS" }), requirement(), new Date("2026-09-18T12:00:00.000Z"));
    const restarted = new MaterialGateContinuationRuntime(store);
    let calls = 0;
    const mismatched = await restarted.resumeFromMaterialReady({
      event: event(),
      authority: authority({ authorityRevision: 4 }),
      request: { ...input().request, authorityRevision: 4 },
      runner: async lane => {
        calls += 1;
        return { laneId: lane.laneId, status: "PASS" };
      },
      executionAction: "RUN_PRODUCT_CLOSURE_END_TO_END",
      readinessVerifier: async () => ({ valid: true }),
    });
    assert.equal(mismatched.state, "FAIL_CLOSED");
    assert.equal(calls, 0);
    assert.equal((await store.read())?.lastOutcome, "WAITING_FOR_MATERIAL");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
