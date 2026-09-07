import { test } from "node:test";
import assert from "node:assert/strict";
import { planFastPaths, type FastPathPlanningContext } from "../src/fastPath.js";

const base: FastPathPlanningContext = {
  repositoryBindingId: "binding-1",
  executionRunId: "run-1",
  expectedHead: "a".repeat(40),
  currentHead: "a".repeat(40),
  leaseStatus: "ACTIVE",
  readonlyVerifierAvailable: true,
  cleanWorktree: true,
  operationClasses: ["CHECK", "TEST", "BUILD"],
  evidenceBaseline: {
    baselineDigest: "b".repeat(64),
    currentBaselineDigest: "b".repeat(64),
    canonicalHead: "a".repeat(40),
    capturedAt: "2026-09-07T00:00:00.000Z",
    verificationStatus: "VERIFIED",
    stale: false,
  },
};

test("plans all three fast paths as readonly, non-authoritative metadata", () => {
  const decisions = planFastPaths(base);
  assert.deepEqual(decisions.map(decision => [decision.kind, decision.eligible]), [
    ["VERIFIER_PREWARM", true],
    ["EVIDENCE_BASELINE_DELTA_REUSE", true],
    ["TEST_BUILD_PREWARM", true],
  ]);
  for (const decision of decisions) {
    assert.equal(decision.repositoryBindingId, base.repositoryBindingId);
    assert.equal(decision.executionRunId, base.executionRunId);
    assert.equal(decision.expectedHead, base.expectedHead);
    assert.equal(decision.mode, "READONLY_PLAN");
    assert.equal(decision.discardable, true);
    assert.equal(decision.authoritative, false);
    assert.equal(decision.canMutateSource, false);
    assert.equal(decision.canMutateGit, false);
    assert.equal(decision.canMutateProduction, false);
    assert.match(decision.decisionDigest, /^[a-f0-9]{64}$/);
  }
});

test("fails closed when authority, HEAD, cleanliness, or evidence baseline is unsafe", () => {
  const decisions = planFastPaths({ ...base, leaseStatus: "FENCED", currentHead: "c".repeat(40), cleanWorktree: false, evidenceBaseline: { ...base.evidenceBaseline!, stale: true } });
  assert.deepEqual(decisions.map(decision => decision.eligible), [false, false, false]);
  assert.ok(decisions.every(decision => decision.mode === "READONLY_PLAN"));
});

test("does not mutate input and produces deterministic decisions", () => {
  const first = planFastPaths(base);
  const second = planFastPaths(structuredClone(base));
  assert.deepEqual(second, first);
});
