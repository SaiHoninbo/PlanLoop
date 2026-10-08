import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  ACCELERATION_CAPSULE_SOURCE_KEYS_V1,
  compareAgentAccelerationSemanticOutputsV1,
  compileMinimumSufficientExecutionCapsuleV1,
  deriveAccelerationTraceLatencyBreakdownV1,
  deriveFastExecutionSemanticOutputsV1,
  evaluateAgentAccelerationShadowV1,
  evaluateFastExecutionEligibilityV1,
  minimumSufficientExecutionCapsuleV1MatchesCurrentInput,
  type AccelerationCapsuleSourceVersionV1,
  type AccelerationTraceEventV1,
  type MinimumSufficientExecutionCapsuleV1Input,
} from "../src/agentAccelerationAcc0Acc1ShadowV1.js";

const digest = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

function sourceVersions(overrides: Partial<Record<(typeof ACCELERATION_CAPSULE_SOURCE_KEYS_V1)[number], Partial<AccelerationCapsuleSourceVersionV1>>> = {}): AccelerationCapsuleSourceVersionV1[] {
  return ACCELERATION_CAPSULE_SOURCE_KEYS_V1.map((sourceKey, index) => ({
    sourceKey,
    revision: 1,
    digest: digest(String(index + 1)),
    ...overrides[sourceKey],
  }));
}

function capsuleInput(overrides: Partial<MinimumSufficientExecutionCapsuleV1Input> = {}): MinimumSufficientExecutionCapsuleV1Input {
  return {
    identity: { goalId: "goal-1", goalVersionId: "goal-version-1", repositoryId: "repo-1", repositoryBindingId: "binding-1" },
    repository: { branch: "main", head: "a".repeat(40), worktreeState: "CLEAN" },
    authority: {
      disposition: "AUTHORIZED",
      dispositionReasonCode: "AUTHORITY_VALID",
      authorityRevision: 7,
      scopeApprovalId: "scope-approval-1",
      writerLeaseId: "lease-1",
      writerEpoch: 3,
      writerFencingToken: 11,
      writerStatus: "ACTIVE",
    },
    evidence: { reusable: ["evidence-1"], stale: [], inapplicable: [], notProven: [] },
    continuation: { readyLaneSet: ["lane-read", "lane-write"], blockedLaneSet: ["lane-blocked"] },
    verification: { requiredObligations: ["verify-tests", "verify-build"] },
    materialOperations: { dispositions: [{ operation: "TEST", disposition: "NON_MATERIAL" }] },
    runtimeKnowledge: { status: "READY", runtimeId: "codex-runtime-1" },
    sourceVersions: sourceVersions(),
    ...overrides,
  };
}

function shadowEvaluation(
  currentCapsuleInput: MinimumSufficientExecutionCapsuleV1Input,
  normalSemanticOutputs: unknown,
  mode: "DISABLED" | "SHADOW" = "SHADOW",
) {
  const compiled = compileMinimumSufficientExecutionCapsuleV1(currentCapsuleInput);
  if (compiled.state !== "COMPILED") throw new Error("test capsule input must compile");
  return evaluateAgentAccelerationShadowV1({
    mode,
    normalSemanticOutputs,
    normalSourceVersions: currentCapsuleInput.sourceVersions,
    capsule: compiled.capsule,
    currentCapsuleInput,
  });
}

const event = (overrides: Partial<AccelerationTraceEventV1> = {}): AccelerationTraceEventV1 => ({
  goalId: "goal-1",
  executionRunId: "run-1",
  laneId: "lane-1",
  strategyId: "NORMAL_GOVERNED_CONTINUATION_V1",
  eventClass: "USEFUL_EXECUTION",
  startedAt: "2026-10-04T00:00:00.000Z",
  completedAt: "2026-10-04T00:00:00.020Z",
  durationMs: 20,
  classificationReason: "NORMAL_GOVERNED_LANE_COMPLETED",
  provenance: "OBSERVED",
  sourceRefs: ["continuationEngine.runReadySchedule", "lane:lane-1"],
  latencyDisposition: "UNKNOWN",
  ...overrides,
});

describe("ACC-0/ACC-1 Shadow V1", () => {
  it("derives the same trace breakdown deterministically and keeps unknown latency unknown", () => {
    const events = [
      event({ eventClass: "DUPLICATE_SEARCH", latencyDisposition: "AVOIDABLE", classificationReason: "EXPLICIT_DUPLICATE_SEARCH" }),
      event({ eventClass: "DUPLICATE_CONTEXT", laneId: "lane-2", latencyDisposition: "AVOIDABLE", classificationReason: "EXPLICIT_DUPLICATE_CONTEXT", provenance: "DERIVED" }),
      event({ laneId: "lane-3", latencyDisposition: "UNKNOWN", classificationReason: null, provenance: "UNKNOWN" }),
    ];
    const first = deriveAccelerationTraceLatencyBreakdownV1(events);
    const second = deriveAccelerationTraceLatencyBreakdownV1(events);
    expect(first).toEqual(second);
    expect(first.avoidableLatencyMs).toBe(20);
    expect(first.unknownLatencyMs).toBe(40);
    expect(first.byEventClass.USEFUL_EXECUTION.eventCount).toBe(1);
  });

  it("does not claim avoidable latency without explicit observed reason and disposition", () => {
    const result = deriveAccelerationTraceLatencyBreakdownV1([
      event({ latencyDisposition: "UNKNOWN" }),
      event({ eventClass: "DUPLICATE_CONTEXT", laneId: "lane-2", latencyDisposition: "AVOIDABLE", classificationReason: "EXPLICIT_DUPLICATE_CONTEXT", provenance: "DERIVED" }),
      { ...event(), durationMs: -1 },
    ]);
    expect(result.avoidableLatencyMs).toBeNull();
    expect(result.unknownLatencyMs).toBe(40);
    expect(result.invalidEventCount).toBe(1);
  });

  it("rejects mismatched trace classifications and events without source provenance", () => {
    const result = deriveAccelerationTraceLatencyBreakdownV1([
      event({ latencyDisposition: "AVOIDABLE", classificationReason: "EXPLICIT_DUPLICATE_SEARCH" }),
      event({ latencyDisposition: "AVOIDABLE", sourceRefs: [] }),
    ]);
    expect(result.avoidableLatencyMs).toBeNull();
    expect(result.invalidEventCount).toBe(2);
  });

  it("compiles a sorted, immutable projection and compares the six semantics only", () => {
    const input = capsuleInput({ continuation: { readyLaneSet: ["lane-write", "lane-read"], blockedLaneSet: ["lane-blocked"] } });
    const result = compileMinimumSufficientExecutionCapsuleV1(input);
    expect(result.state).toBe("COMPILED");
    if (result.state !== "COMPILED") return;
    expect(Object.isFrozen(result.capsule)).toBe(true);
    expect(Object.isFrozen(result.capsule.authority)).toBe(true);
    expect(Object.isFrozen(result.capsule.continuation.readyLaneSet)).toBe(true);
    expect(result.capsule.continuation.readyLaneSet).toEqual(["lane-read", "lane-write"]);
    const semantics = deriveFastExecutionSemanticOutputsV1(result.capsule);
    expect(compareAgentAccelerationSemanticOutputsV1(semantics, { ...semantics, incidentalRawJson: { ignored: true } }).state).toBe("EQUIVALENT");
    expect(evaluateFastExecutionEligibilityV1("SHADOW", result).disposition).toBe("SHADOW_ELIGIBLE");
    expect(evaluateFastExecutionEligibilityV1("SHADOW", result).executionControl).toBe("NONE");
  });

  it("compares only canonical fields inside the six semantic outputs", () => {
    const compilation = compileMinimumSufficientExecutionCapsuleV1(capsuleInput());
    expect(compilation.state).toBe("COMPILED");
    if (compilation.state !== "COMPILED") return;
    const semantic = deriveFastExecutionSemanticOutputsV1(compilation.capsule);
    const reorderedAndExtended = {
      ...semantic,
      AUTHORITY_DISPOSITION: {
        scopeApprovalId: semantic.AUTHORITY_DISPOSITION.scopeApprovalId,
        ignoredExtensionField: "does-not-belong-to-the-contract",
        authorityRevision: semantic.AUTHORITY_DISPOSITION.authorityRevision,
        reasonCode: semantic.AUTHORITY_DISPOSITION.reasonCode,
        disposition: semantic.AUTHORITY_DISPOSITION.disposition,
      },
      WRITER_ELIGIBILITY: {
        writerFencingToken: semantic.WRITER_ELIGIBILITY.writerFencingToken,
        disposition: semantic.WRITER_ELIGIBILITY.disposition,
        ignoredExtensionField: "also-ignored",
        writerLeaseId: semantic.WRITER_ELIGIBILITY.writerLeaseId,
        writerEpoch: semantic.WRITER_ELIGIBILITY.writerEpoch,
      },
    };
    expect(compareAgentAccelerationSemanticOutputsV1(semantic, reorderedAndExtended).state).toBe("EQUIVALENT");
  });

  it("invalidates an old capsule when any authoritative source revision changes", () => {
    const first = compileMinimumSufficientExecutionCapsuleV1(capsuleInput());
    expect(first.state).toBe("COMPILED");
    if (first.state !== "COMPILED") return;
    for (const sourceKey of ACCELERATION_CAPSULE_SOURCE_KEYS_V1) {
      const changed = sourceVersions({ [sourceKey]: { revision: 2, digest: digest(`changed-${sourceKey}`) } });
      expect(minimumSufficientExecutionCapsuleV1MatchesCurrentInput(first.capsule, capsuleInput({ sourceVersions: changed }))).toBe(false);
    }
    expect(minimumSufficientExecutionCapsuleV1MatchesCurrentInput(first.capsule, capsuleInput())).toBe(true);
  });

  it("rejects changed projections with unchanged source versions and tampered capsule content", () => {
    const first = compileMinimumSufficientExecutionCapsuleV1(capsuleInput());
    expect(first.state).toBe("COMPILED");
    if (first.state !== "COMPILED") return;
    const changedAuthority = capsuleInput({ authority: { ...capsuleInput().authority, authorityRevision: 8 } });
    expect(minimumSufficientExecutionCapsuleV1MatchesCurrentInput(first.capsule, changedAuthority)).toBe(false);
    const tampered = { ...first.capsule, authority: { ...first.capsule.authority, authorityRevision: 9 } };
    expect(minimumSufficientExecutionCapsuleV1MatchesCurrentInput(tampered, capsuleInput())).toBe(false);
  });

  it("does not reuse a capsule after authority revision changes", () => {
    const old = compileMinimumSufficientExecutionCapsuleV1(capsuleInput());
    const nextSources = sourceVersions({ AUTHORITATIVE_WORK_CONTEXT: { revision: 2, digest: digest("authority-2") } });
    const next = compileMinimumSufficientExecutionCapsuleV1(capsuleInput({
      authority: { ...capsuleInput().authority, authorityRevision: 8 },
      sourceVersions: nextSources,
    }));
    expect(old.state).toBe("COMPILED");
    expect(next.state).toBe("COMPILED");
    if (old.state === "COMPILED" && next.state === "COMPILED") {
      expect(minimumSufficientExecutionCapsuleV1MatchesCurrentInput(old.capsule, capsuleInput({ authority: { ...capsuleInput().authority, authorityRevision: 8 }, sourceVersions: nextSources }))).toBe(false);
      expect(old.capsule.capsuleDigest).not.toBe(next.capsule.capsuleDigest);
    }
  });

  it("invalidates writer eligibility when lease epoch or fencing changes", () => {
    const old = compileMinimumSufficientExecutionCapsuleV1(capsuleInput());
    const next = compileMinimumSufficientExecutionCapsuleV1(capsuleInput({
      authority: { ...capsuleInput().authority, writerEpoch: 4, writerFencingToken: 12 },
      sourceVersions: sourceVersions({ WRITER_LEASE: { revision: 2, digest: digest("lease-2") } }),
    }));
    expect(old.state).toBe("COMPILED");
    expect(next.state).toBe("COMPILED");
    if (old.state === "COMPILED" && next.state === "COMPILED") {
      expect(minimumSufficientExecutionCapsuleV1MatchesCurrentInput(old.capsule, capsuleInput({ authority: { ...capsuleInput().authority, writerEpoch: 4, writerFencingToken: 12 }, sourceVersions: next.capsule.sourceVersions }))).toBe(false);
      expect(deriveFastExecutionSemanticOutputsV1(old.capsule).WRITER_ELIGIBILITY).not.toEqual(deriveFastExecutionSemanticOutputsV1(next.capsule).WRITER_ELIGIBILITY);
    }
  });

  it("invalidates after GoalVersion or RepositoryBinding changes", () => {
    const old = compileMinimumSufficientExecutionCapsuleV1(capsuleInput());
    const goalVersionChanged = compileMinimumSufficientExecutionCapsuleV1(capsuleInput({
      identity: { ...capsuleInput().identity, goalVersionId: "goal-version-2" },
      sourceVersions: sourceVersions({ GOAL_VERSION: { revision: 2, digest: digest("goal-version-2") } }),
    }));
    const bindingChanged = compileMinimumSufficientExecutionCapsuleV1(capsuleInput({
      identity: { ...capsuleInput().identity, repositoryBindingId: "binding-2" },
      sourceVersions: sourceVersions({ REPOSITORY_BINDING: { revision: 2, digest: digest("binding-2") } }),
    }));
    expect(old.state).toBe("COMPILED");
    if (old.state === "COMPILED" && goalVersionChanged.state === "COMPILED" && bindingChanged.state === "COMPILED") {
      expect(minimumSufficientExecutionCapsuleV1MatchesCurrentInput(old.capsule, capsuleInput({ identity: { ...capsuleInput().identity, goalVersionId: "goal-version-2" }, sourceVersions: goalVersionChanged.capsule.sourceVersions }))).toBe(false);
      expect(minimumSufficientExecutionCapsuleV1MatchesCurrentInput(old.capsule, capsuleInput({ identity: { ...capsuleInput().identity, repositoryBindingId: "binding-2" }, sourceVersions: bindingChanged.capsule.sourceVersions }))).toBe(false);
    }
  });

  it("reports evidence applicability divergence while leaving normal execution selected", () => {
    const normalCompilation = compileMinimumSufficientExecutionCapsuleV1(capsuleInput());
    const staleCompilation = compileMinimumSufficientExecutionCapsuleV1(capsuleInput({
      evidence: { reusable: [], stale: ["evidence-1"], inapplicable: [], notProven: [] },
      sourceVersions: sourceVersions({ EVIDENCE_APPLICABILITY: { revision: 2, digest: digest("stale-evidence") } }),
    }));
    expect(normalCompilation.state).toBe("COMPILED");
    expect(staleCompilation.state).toBe("COMPILED");
    if (normalCompilation.state === "COMPILED" && staleCompilation.state === "COMPILED") {
      const normal = deriveFastExecutionSemanticOutputsV1(normalCompilation.capsule);
      const stale = deriveFastExecutionSemanticOutputsV1(staleCompilation.capsule);
      expect(compareAgentAccelerationSemanticOutputsV1(normal, stale).divergedOutputs).toContain("EVIDENCE_APPLICABILITY");
      const shadow = shadowEvaluation(capsuleInput(), normal);
      expect(shadow.normalPathDisposition).toBe("CONTINUE_NORMAL_GOVERNED_PATH");
      expect(shadow.executionControl).toBe("NONE");
    }
  });

  it("reflects continuation DAG changes in READY_LANE_SET", () => {
    const a = compileMinimumSufficientExecutionCapsuleV1(capsuleInput());
    const b = compileMinimumSufficientExecutionCapsuleV1(capsuleInput({ continuation: { readyLaneSet: ["lane-new"], blockedLaneSet: ["lane-blocked"] }, sourceVersions: sourceVersions({ CONTINUATION_DAG: { revision: 2, digest: digest("dag-2") } }) }));
    expect(a.state).toBe("COMPILED");
    expect(b.state).toBe("COMPILED");
    if (a.state === "COMPILED" && b.state === "COMPILED") {
      const comparison = compareAgentAccelerationSemanticOutputsV1(deriveFastExecutionSemanticOutputsV1(a.capsule), deriveFastExecutionSemanticOutputsV1(b.capsule));
      expect(comparison.state).toBe("DIVERGED");
      expect(comparison.divergedOutputs).toContain("READY_LANE_SET");
    }
  });

  it("keeps a material operation as a material gate and never grants execution control", () => {
    const input = capsuleInput({ materialOperations: { dispositions: [{ operation: "SCHEMA_MIGRATION", disposition: "MATERIAL_GATE_REQUIRED" }] }, sourceVersions: sourceVersions({ MATERIAL_OPERATIONS: { revision: 2, digest: digest("material-2") } }) });
    const compiled = compileMinimumSufficientExecutionCapsuleV1(input);
    expect(compiled.state).toBe("COMPILED");
    if (compiled.state !== "COMPILED") return;
    const semantics = deriveFastExecutionSemanticOutputsV1(compiled.capsule);
    const result = shadowEvaluation(input, semantics);
    expect(result.eligibility.disposition).toBe("SHADOW_ELIGIBLE");
    expect(result.executionControl).toBe("NONE");
    expect(semantics.MATERIAL_OPERATION_DISPOSITION[0]?.disposition).toBe("MATERIAL_GATE_REQUIRED");
  });

  it("routes unknown required inputs to the Normal Governed Path", () => {
    const input = capsuleInput({ repository: { ...capsuleInput().repository, worktreeState: "UNKNOWN" } });
    const compiled = compileMinimumSufficientExecutionCapsuleV1(input);
    const valid = compileMinimumSufficientExecutionCapsuleV1(capsuleInput());
    expect(valid.state).toBe("COMPILED");
    if (valid.state !== "COMPILED") return;
    const result = evaluateAgentAccelerationShadowV1({
      mode: "SHADOW",
      normalSemanticOutputs: {},
      normalSourceVersions: input.sourceVersions,
      capsule: valid.capsule,
      currentCapsuleInput: input,
    });
    expect(compiled.state).toBe("NOT_PROVEN");
    expect(evaluateFastExecutionEligibilityV1("SHADOW", compiled).disposition).toBe("NORMAL_GOVERNED_PATH");
    expect(result.comparison?.state).toBe("NOT_COMPARABLE");
    expect(result.normalPathDisposition).toBe("CONTINUE_NORMAL_GOVERNED_PATH");
  });

  it("does not make Shadow eligible when evidence, material disposition, or runtime is unknown", () => {
    const unknownEvidence = compileMinimumSufficientExecutionCapsuleV1(capsuleInput({ evidence: { reusable: [], stale: [], inapplicable: [], notProven: ["evidence-unknown"] } }));
    const unknownMaterial = compileMinimumSufficientExecutionCapsuleV1(capsuleInput({ materialOperations: { dispositions: [{ operation: "DEPLOY", disposition: "UNKNOWN" }] } }));
    const runtimeNotReady = compileMinimumSufficientExecutionCapsuleV1(capsuleInput({ runtimeKnowledge: { status: "NOT_READY", runtimeId: null } }));
    for (const compiled of [unknownEvidence, unknownMaterial, runtimeNotReady]) {
      expect(compiled.state).toBe("COMPILED");
      expect(evaluateFastExecutionEligibilityV1("SHADOW", compiled).disposition).toBe("NORMAL_GOVERNED_PATH");
    }
  });

  it("converts a shadow compiler exception into NOT_COMPARABLE without changing the normal path", () => {
    const current = capsuleInput();
    const compiled = compileMinimumSufficientExecutionCapsuleV1(current);
    expect(compiled.state).toBe("COMPILED");
    if (compiled.state !== "COMPILED") return;
    const exploding = new Proxy(current, { get() { throw new Error("shadow-only failure"); } });
    const result = evaluateAgentAccelerationShadowV1({
      mode: "SHADOW",
      normalSemanticOutputs: {},
      normalSourceVersions: current.sourceVersions,
      capsule: compiled.capsule,
      currentCapsuleInput: exploding,
    });
    expect(result.comparison?.state).toBe("NOT_COMPARABLE");
    expect(result.eligibility.disposition).toBe("NORMAL_GOVERNED_PATH");
    expect(result.normalPathDisposition).toBe("CONTINUE_NORMAL_GOVERNED_PATH");
    expect(result.executionControl).toBe("NONE");
  });

  it("does not compare a stale compiled capsule or mismatched Normal source revisions", () => {
    const original = capsuleInput();
    const compiled = compileMinimumSufficientExecutionCapsuleV1(original);
    expect(compiled.state).toBe("COMPILED");
    if (compiled.state !== "COMPILED") return;
    const changed = capsuleInput({
      authority: { ...original.authority, writerEpoch: 4, writerFencingToken: 12 },
      sourceVersions: sourceVersions({ WRITER_LEASE: { revision: 2, digest: digest("current-lease") } }),
    });
    const stale = evaluateAgentAccelerationShadowV1({
      mode: "SHADOW", normalSemanticOutputs: {}, normalSourceVersions: changed.sourceVersions,
      capsule: compiled.capsule, currentCapsuleInput: changed,
    });
    expect(stale.comparison?.state).toBe("NOT_COMPARABLE");
    expect(stale.eligibility.disposition).toBe("NORMAL_GOVERNED_PATH");

    const current = compileMinimumSufficientExecutionCapsuleV1(changed);
    expect(current.state).toBe("COMPILED");
    if (current.state !== "COMPILED") return;
    const sourceMismatch = evaluateAgentAccelerationShadowV1({
      mode: "SHADOW", normalSemanticOutputs: {}, normalSourceVersions: original.sourceVersions,
      capsule: current.capsule, currentCapsuleInput: changed,
    });
    expect(sourceMismatch.comparison?.state).toBe("NOT_COMPARABLE");
    expect(sourceMismatch.eligibility.disposition).toBe("NORMAL_GOVERNED_PATH");
  });

  it("keeps the explicitly disabled mode non-comparable and without execution control", () => {
    const input = capsuleInput();
    const result = shadowEvaluation(input, {}, "DISABLED");
    expect(result.eligibility.disposition).toBe("DISABLED");
    expect(result.comparison).toBeNull();
    expect(result.executionControl).toBe("NONE");
  });
});
