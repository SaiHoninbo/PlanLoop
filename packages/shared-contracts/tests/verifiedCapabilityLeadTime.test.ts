import { describe, expect, it } from "vitest";
import {
  deriveVerifiedCapabilityLeadTime,
  parseVerifiedCapabilityLeadTime,
  type VcltObservation,
} from "../src/verifiedCapabilityLeadTime.js";

const at = (minutes: number): string => `2026-09-07T00:${String(minutes).padStart(2, "0")}:00.000Z`;

function observation(
  observationId: string,
  stage: VcltObservation["stage"],
  phase: VcltObservation["phase"],
  minute: number,
  idempotencyKey = observationId,
): VcltObservation {
  return { observationId, idempotencyKey, stage, phase, at: at(minute), source: "CLOUD_AUDIT_EVENT", provenance: "PROVEN", ...(stage === "INDEPENDENT_VERIFICATION" && phase === "END" ? { outcome: "PASS" as const } : {}) };
}

function completeLifecycle(): VcltObservation[] {
  return [
    observation("admission-end", "ADMISSION_CONTEXT", "END", 3),
    observation("execution-start", "EXECUTION", "START", 3),
    observation("execution-end", "EXECUTION", "END", 19),
    observation("test-start", "TEST_BUILD", "START", 19),
    observation("test-end", "TEST_BUILD", "END", 27),
    observation("repair-start-1", "REPAIR", "START", 27),
    observation("repair-end-1", "REPAIR", "END", 29),
    observation("repair-start-2", "REPAIR", "START", 30),
    observation("repair-end-2", "REPAIR", "END", 32),
    observation("verifier-start", "INDEPENDENT_VERIFICATION", "START", 32),
    observation("verifier-end", "INDEPENDENT_VERIFICATION", "END", 38),
    observation("pm-start", "PM_ACCEPTANCE", "START", 39),
    observation("pm-end", "PM_ACCEPTANCE", "END", 41),
    observation("closeout-start", "CLOSEOUT_TRANSITION", "START", 41),
    observation("closeout-end", "CLOSEOUT_TRANSITION", "END", 47),
  ];
}

describe("Verified Capability Lead Time derivation", () => {
  it("derives a complete monotonic lifecycle and repair-loop duration", () => {
    const result = deriveVerifiedCapabilityLeadTime({ goalStartedAt: at(0), observations: completeLifecycle() });
    expect(result.totalMs).toBe(41 * 60_000);
    expect(result.verifiedCapabilityAt).toBe(at(41));
    expect(result.totalClassification).toBe("DERIVED");
    expect(result.totalProvenance).toBe("PROVEN");
    expect(result.stages.find(stage => stage.stage === "REPAIR")?.durationMs).toBe(4 * 60_000);
    expect(result.largestBottleneck).toMatchObject({ stage: "EXECUTION", durationMs: 16 * 60_000 });
    expect(result.unavailableStages).toEqual([]);
    expect(result.avoidableLatencyMs).toBeNull();
    expect(result.avoidableLatencyClassification).toBe("UNAVAILABLE");
    expect(result.contradiction).toBe(false);
  });

  it("keeps missing timestamps explicitly unavailable", () => {
    const result = deriveVerifiedCapabilityLeadTime({
      observations: [observation("verification-start", "INDEPENDENT_VERIFICATION", "START", 3), observation("verification-end", "INDEPENDENT_VERIFICATION", "END", 4)],
    });
    expect(result.totalMs).toBeNull();
    expect(result.totalClassification).toBe("UNAVAILABLE");
    expect(result.unavailableStages).toContain("ADMISSION_CONTEXT");
    expect(result.goalStartedAt).toBeNull();
  });

  it("rejects out-of-order and replay-conflicting timestamps", () => {
    const outOfOrder = deriveVerifiedCapabilityLeadTime({
      observations: [observation("admission-end", "ADMISSION_CONTEXT", "END", 2), observation("admission-start", "ADMISSION_CONTEXT", "START", 3)],
    });
    expect(outOfOrder.contradiction).toBe(true);
    expect(outOfOrder.stages[0].reason).toBe("END_PRECEDES_START");

    const replay = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      observations: [
        observation("execution-start-a", "EXECUTION", "START", 1, "same-event"),
        observation("execution-start-replay", "EXECUTION", "START", 1, "same-event"),
        observation("execution-end", "EXECUTION", "END", 2),
      ],
    });
    expect(replay.stages.find(stage => stage.stage === "EXECUTION")?.durationMs).toBe(60_000);

    const conflictingReplay = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      observations: [observation("execution-start-a", "EXECUTION", "START", 1, "same-event"), observation("execution-start-conflict", "EXECUTION", "START", 2, "same-event"), observation("execution-end", "EXECUTION", "END", 3)],
    });
    expect(conflictingReplay.stages.find(stage => stage.stage === "EXECUTION")?.classification).toBe("UNAVAILABLE");
    expect(conflictingReplay.contradiction).toBe(true);
  });

  it("deduplicates the same semantic boundary projected by Goal and Audit adapters", () => {
    const input = {
      goalStartedAt: at(0),
      observations: [observation("goal-binding", "ADMISSION_CONTEXT", "END", 2)],
      auditEvents: [
        { eventId: "goal-created", action: "GOAL_CREATED", createdAt: at(0) },
        { eventId: "goal-bound", action: "GOAL_REPO_BOUND", createdAt: at(2) },
        { eventId: "verifier-start", action: "VERIFIER_STARTED", createdAt: at(2) },
        { eventId: "verifier-end", action: "VERIFIER_PASSED", createdAt: at(4) },
        { eventId: "pm-start", action: "PM_ACCEPTANCE_STARTED", createdAt: at(4) },
        { eventId: "pm-end", action: "PM_ACCEPTED", createdAt: at(5) },
      ],
    };
    const result = deriveVerifiedCapabilityLeadTime(input);
    const reordered = deriveVerifiedCapabilityLeadTime({ ...input, auditEvents: [...input.auditEvents].reverse(), observations: [...input.observations].reverse() });
    expect(result.contradiction).toBe(false);
    expect(result.totalMs).toBe(5 * 60_000);
    expect(result.stages.find(stage => stage.stage === "ADMISSION_CONTEXT")?.durationMs).toBe(2 * 60_000);
    expect(reordered).toEqual(result);
  });

  it("requires an independent verifier pass and handles missing, failed, and passed evidence", () => {
    const missing = deriveVerifiedCapabilityLeadTime({ goalStartedAt: at(0), observations: [observation("admission-end", "ADMISSION_CONTEXT", "END", 1)] });
    expect(missing.totalMs).toBeNull();

    const failed = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      evidence: [{ evidenceId: "failed", capturedAt: at(2), verificationStatus: "REJECTED", verifierIds: ["verifier-1"], verifiedAt: at(3) }],
    });
    expect(failed.unavailableStages).toContain("INDEPENDENT_VERIFICATION");

    const passed = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      observations: [
        observation("verification-start", "INDEPENDENT_VERIFICATION", "START", 2),
        observation("pm-start", "PM_ACCEPTANCE", "START", 4),
        observation("pm-end", "PM_ACCEPTANCE", "END", 5),
      ],
      evidence: [{ evidenceId: "passed", capturedAt: at(2), verificationStatus: "VERIFIED", verifierIds: ["verifier-1"], verifiedAt: at(4), provenance: "PROVEN" }],
    });
    expect(passed.totalMs).toBe(5 * 60_000);
    expect(passed.totalProvenance).toBe("PROVEN");
  });

  it("does not treat an unclassified verifier completion as a PASS", () => {
    const result = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      observations: [
        observation("verification-start", "INDEPENDENT_VERIFICATION", "START", 2),
        { ...observation("verification-end", "INDEPENDENT_VERIFICATION", "END", 4), outcome: undefined },
        observation("pm-start", "PM_ACCEPTANCE", "START", 4),
        observation("pm-end", "PM_ACCEPTANCE", "END", 5),
      ],
    });
    expect(result.stages.find(stage => stage.stage === "INDEPENDENT_VERIFICATION")?.durationMs).toBe(2 * 60_000);
    expect(result.totalMs).toBeNull();
    expect(result.verifiedCapabilityAt).toBeNull();
    const auditResult = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      auditEvents: [
        { eventId: "verifier-start", action: "VERIFIER_STARTED", createdAt: at(2) },
        { eventId: "verifier-end", action: "VERIFIER_COMPLETED", createdAt: at(4) },
        { eventId: "pm-start", action: "PM_ACCEPTANCE_STARTED", createdAt: at(4) },
        { eventId: "pm-end", action: "PM_ACCEPTED", createdAt: at(5) },
      ],
    });
    expect(auditResult.totalMs).toBeNull();
  });

  it("marks stale evidence unavailable and leaves missing PM/closeout stages visible", () => {
    const stale = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      now: at(20),
      evidenceMaxAgeMs: 5 * 60_000,
      observations: [observation("verification-start", "INDEPENDENT_VERIFICATION", "START", 1)],
      evidence: [{ evidenceId: "stale", capturedAt: at(4), verificationStatus: "VERIFIED", verifierIds: ["verifier-1"], verifiedAt: at(4), provenance: "PROVEN" }],
    });
    expect(stale.evidenceFreshness.status).toBe("STALE");
    expect(stale.stages.find(stage => stage.stage === "INDEPENDENT_VERIFICATION")?.reason).toBe("STALE_EVIDENCE");
    expect(stale.totalMs).toBeNull();

    const partial = deriveVerifiedCapabilityLeadTime({ goalStartedAt: at(0), observations: [observation("verification-start", "INDEPENDENT_VERIFICATION", "START", 1), observation("verification-end", "INDEPENDENT_VERIFICATION", "END", 4)] });
    expect(partial.totalMs).toBeNull();
    expect(partial.verifiedCapabilityAt).toBeNull();
    expect(partial.unavailableStages).toEqual(["ADMISSION_CONTEXT", "EXECUTION", "TEST_BUILD", "REPAIR", "PM_ACCEPTANCE", "CLOSEOUT_TRANSITION"]);
    expect(partial.largestBottleneck).toBeNull();
  });

  it("is deterministic for identical input", () => {
    const input = { goalStartedAt: at(0), observations: completeLifecycle() };
    const first = deriveVerifiedCapabilityLeadTime(input);
    const second = deriveVerifiedCapabilityLeadTime(structuredClone(input));
    expect(second).toEqual(first);
    expect(first.readbackDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(parseVerifiedCapabilityLeadTime(first)).toEqual(first);
    expect(() => parseVerifiedCapabilityLeadTime({ ...first, readbackDigest: "0".repeat(64) })).toThrow(/digest mismatch/);
  });

  it("freezes the PM terminal boundary and keeps closeout post-acceptance", () => {
    const beforeCloseout = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      observations: completeLifecycle().filter(item => item.stage !== "CLOSEOUT_TRANSITION"),
    });
    const afterCloseout = deriveVerifiedCapabilityLeadTime({ goalStartedAt: at(0), observations: completeLifecycle() });
    expect(beforeCloseout.totalMs).toBe(41 * 60_000);
    expect(beforeCloseout.verifiedCapabilityAt).toBe(at(41));
    expect(afterCloseout.totalMs).toBe(beforeCloseout.totalMs);
    expect(afterCloseout.verifiedCapabilityAt).toBe(beforeCloseout.verifiedCapabilityAt);
    expect(afterCloseout.stages.find(stage => stage.stage === "CLOSEOUT_TRANSITION")).toMatchObject({ durationMs: 6 * 60_000 });
  });

  it("does not infer avoidability from positive inter-stage gaps", () => {
    const result = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      observations: [
        observation("admission-end", "ADMISSION_CONTEXT", "END", 1),
        observation("execution-start", "EXECUTION", "START", 5),
        observation("execution-end", "EXECUTION", "END", 6),
        observation("verifier-start", "INDEPENDENT_VERIFICATION", "START", 7),
        observation("verifier-end", "INDEPENDENT_VERIFICATION", "END", 8),
        observation("pm-start", "PM_ACCEPTANCE", "START", 9),
        observation("pm-end", "PM_ACCEPTANCE", "END", 10),
      ],
    });
    expect(result.totalMs).toBe(10 * 60_000);
    expect(result.avoidableLatencyMs).toBeNull();
    expect(result.avoidableLatencyClassification).toBe("UNAVAILABLE");
  });

  it("withholds largest bottleneck until all pre-acceptance stages are covered", () => {
    const result = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      observations: [
        observation("execution-start", "EXECUTION", "START", 1),
        observation("execution-end", "EXECUTION", "END", 10),
        observation("verifier-start", "INDEPENDENT_VERIFICATION", "START", 10),
        observation("verifier-end", "INDEPENDENT_VERIFICATION", "END", 11),
        observation("pm-start", "PM_ACCEPTANCE", "START", 11),
        observation("pm-end", "PM_ACCEPTANCE", "END", 12),
      ],
    });
    expect(result.totalMs).toBe(12 * 60_000);
    expect(result.unavailableStages).toContain("TEST_BUILD");
    expect(result.largestBottleneck).toBeNull();
  });

  it("rejects a readback that carries an unsupported avoidable-latency claim", () => {
    const result = deriveVerifiedCapabilityLeadTime({ goalStartedAt: at(0), observations: completeLifecycle() });
    expect(() => parseVerifiedCapabilityLeadTime({ ...result, avoidableLatencyMs: 1, avoidableLatencyClassification: "DERIVED", readbackDigest: result.readbackDigest })).toThrow(/avoidable latency/);
  });

  it("keeps contradictory terminal timestamps self-consistent and rejects incomplete unavailable sets", () => {
    const negative = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(10),
      observations: [
        observation("verification-start", "INDEPENDENT_VERIFICATION", "START", 2),
        observation("verification-end", "INDEPENDENT_VERIFICATION", "END", 4),
        observation("pm-start", "PM_ACCEPTANCE", "START", 4),
        observation("pm-end", "PM_ACCEPTANCE", "END", 5),
      ],
    });
    expect(negative.totalMs).toBeNull();
    expect(negative.verifiedCapabilityAt).toBeNull();
    expect(parseVerifiedCapabilityLeadTime(negative)).toEqual(negative);
    const incomplete = { ...negative, unavailableStages: negative.unavailableStages.filter(stage => stage !== "EXECUTION") };
    expect(() => parseVerifiedCapabilityLeadTime(incomplete)).toThrow(/unavailable stage set/);
    const complete = deriveVerifiedCapabilityLeadTime({ goalStartedAt: at(0), observations: completeLifecycle() });
    const pathBearing = structuredClone(complete);
    const verificationStage = pathBearing.stages.find(stage => stage.stage === "INDEPENDENT_VERIFICATION")!;
    (verificationStage.intervals[0]!.observationIds as string[])[0] = "/Users/boss/secret";
    expect(() => parseVerifiedCapabilityLeadTime(pathBearing)).toThrow(/stage readback/);
    const arithmeticTamper = structuredClone(complete);
    const executionStage = arithmeticTamper.stages.find(stage => stage.stage === "EXECUTION")!;
    executionStage.durationMs = 999999;
    executionStage.intervals[0]!.durationMs = 999999;
    expect(() => parseVerifiedCapabilityLeadTime(arithmeticTamper)).toThrow(/stage readback/);
  });

  it("fails closed on path-bearing observation identities without exporting them", () => {
    const result = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: at(0),
      observations: [{ ...observation("/Users/boss/secret", "INDEPENDENT_VERIFICATION", "START", 1), idempotencyKey: "/Users/boss/secret" }, observation("verification-end", "INDEPENDENT_VERIFICATION", "END", 2)],
    });
    expect(result.stages.find(stage => stage.stage === "INDEPENDENT_VERIFICATION")?.classification).toBe("UNAVAILABLE");
    expect(JSON.stringify(result)).not.toContain("/Users/boss/secret");
  });
});
