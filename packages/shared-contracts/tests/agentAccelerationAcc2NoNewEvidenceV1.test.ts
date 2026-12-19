import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  INFORMATION_GAIN_KEYS_V1,
  MAX_NO_NEW_EVIDENCE_ATTEMPTS_V1,
  canonicalAcc2ShadowAttemptReportV1Bytes,
  deriveInformationGainV1,
  evaluateNoNewEvidenceShadowV1,
  isInformationGainObservationV1,
  parseAcc2ShadowAttemptHistoryReadbackV1,
  type Acc2ShadowAttemptReportFactsV1,
  type InformationGainAttemptV1,
  type InformationGainObservationV1,
  type NoNewEvidenceReadbackV1,
} from "../src/agentAccelerationAcc2NoNewEvidenceV1.js";

const at = "2026-10-04T00:00:00.000Z";
function attempt(n = 1, changes: Partial<InformationGainAttemptV1> = {}): InformationGainAttemptV1 {
  return {
    goalId: "goal-1", repositoryId: "repo-1", executionRunId: "run-1", authorityRevision: 3,
    laneId: `lane-${n}`, strategyId: "strategy-A", turn: 1,
    attemptOrdinal: n * 2 - 1, completionOrdinal: n * 2, startedAt: at, completedAt: at, ...changes,
  };
}
function observation(context = attempt()): InformationGainObservationV1 {
  return {
    contractVersion: 1, attempt: { ...context },
    gains: Object.fromEntries(INFORMATION_GAIN_KEYS_V1.map(key => [key, {
      value: false, sourceRefs: [`source:${key}`], observedAt: at,
    }])) as unknown as InformationGainObservationV1["gains"],
  };
}
function readback(n = 1, changes: Partial<InformationGainAttemptV1> = {}): NoNewEvidenceReadbackV1 {
  const context = attempt(n, changes);
  return { attempt: context, observation: observation(context), observedThrough: at };
}
function withGain(row: NoNewEvidenceReadbackV1, key: typeof INFORMATION_GAIN_KEYS_V1[number], value: boolean | "NOT_PROVEN"): NoNewEvidenceReadbackV1 {
  const obs = row.observation as InformationGainObservationV1;
  return { ...row, observation: { ...obs, gains: { ...obs.gains, [key]: { ...obs.gains[key], value } } } };
}

describe("ACC-2 evidence derivation", () => {
  it("derives NONE only from all six explicit sourced false observations and freezes evidence", () => {
    const result = deriveInformationGainV1(readback());
    expect(result.informationGain).toBe("NONE");
    expect(Object.isFrozen(result.observation?.gains.NEW_EVIDENCE.sourceRefs)).toBe(true);
    expect(result.reasonCode).toBe("ALL_SIX_GAINS_FALSE");
    const input = readback();
    const evaluation = evaluateNoNewEvidenceShadowV1("SHADOW", [input]);
    expect(evaluateNoNewEvidenceShadowV1("SHADOW", [input])).toEqual(evaluation);
    expect(Object.isFrozen(evaluation.observations[0])).toBe(true);
  });
  for (const key of INFORMATION_GAIN_KEYS_V1) {
    it(`${key}: NOT_PROVEN prevents NONE`, () => {
      expect(deriveInformationGainV1(withGain(readback(), key, "NOT_PROVEN")).informationGain).toBe("NOT_PROVEN");
    });
    it(`${key}: explicit sourced true proves some information gain`, () => {
      expect(deriveInformationGainV1(withGain(readback(), key, true)).informationGain).toBe("PRESENT");
    });
  }
  it("does not erase a proven gain when a different dimension is unknown", () => {
    expect(deriveInformationGainV1(withGain(withGain(readback(), "NEW_EVIDENCE", true), "NEW_STATE", "NOT_PROVEN")).informationGain).toBe("PRESENT");
  });
  it("rejects changing and throwing accessors instead of reading a second set of facts", () => {
    for (const throws of [false, true]) {
      const obs = observation();
      const gain = { ...obs.gains.NEW_EVIDENCE, sourceRefs: [] };
      let reads = 0;
      Object.defineProperty(gain, "value", { enumerable: true, get: () => {
        reads += 1;
        if (throws) throw new Error("untrusted accessor");
        return reads <= 4 ? "NOT_PROVEN" : false;
      } });
      const bad = { ...obs, gains: { ...obs.gains, NEW_EVIDENCE: gain } };
      expect(isInformationGainObservationV1(bad)).toBe(false);
      expect(deriveInformationGainV1({ ...readback(), observation: bad }).informationGain).toBe("NOT_PROVEN");
      expect(reads).toBe(0);
    }
    const badRow = Object.defineProperty({}, "attempt", { enumerable: true, get: () => { throw new Error("untrusted row"); } });
    expect(deriveInformationGainV1(badRow as NoNewEvidenceReadbackV1).informationGain).toBe("NOT_PROVEN");
    expect(evaluateNoNewEvidenceShadowV1("SHADOW", [badRow as NoNewEvidenceReadbackV1]).wouldBlockStrategyIds).toEqual([]);
  });
  it("rejects missing dimensions, empty provenance for false, duplicate refs and lane status payloads", () => {
    const good = observation();
    for (const bad of [
      { ...good, gains: { NEW_EVIDENCE: good.gains.NEW_EVIDENCE } },
      { ...good, gains: { ...good.gains, NEW_STATE: { ...good.gains.NEW_STATE, sourceRefs: [] } } },
      { ...good, gains: { ...good.gains, NEW_CLAIM: { ...good.gains.NEW_CLAIM, sourceRefs: ["same", "same"] } } },
      { ...good, status: "PASS", reason: "unchanged" },
      { laneId: "lane-1", status: "FAIL", reason: "same failure" },
    ]) {
      expect(isInformationGainObservationV1(bad)).toBe(false);
      expect(deriveInformationGainV1({ ...readback(), observation: bad }).informationGain).toBe("NOT_PROVEN");
    }
  });
  for (const [key, value] of Object.entries({
    goalId: "other-goal", repositoryId: "other-repo", executionRunId: "other-run", authorityRevision: 4,
    laneId: "other-lane", strategyId: "other-strategy", turn: 2, attemptOrdinal: 2, completionOrdinal: 3,
    startedAt: "2026-10-03T23:59:59.000Z", completedAt: "2026-10-04T00:00:01.000Z",
  })) {
    it(`rejects wrong observation ${key}`, () => {
      const input = readback();
      const obs = input.observation as InformationGainObservationV1;
      expect(deriveInformationGainV1({ ...input, observation: { ...obs, attempt: { ...obs.attempt, [key]: value } } }).informationGain).toBe("NOT_PROVEN");
    });
  }
  it("rejects observations before completion or after the readback finished", () => {
    for (const observedAt of ["2026-10-03T23:59:59.000Z", "2026-10-04T00:00:01.000Z"]) {
      const row = readback();
      const obs = row.observation as InformationGainObservationV1;
      const result = deriveInformationGainV1({ ...row, observation: { ...obs, gains: { ...obs.gains, NEW_ARTIFACT: { ...obs.gains.NEW_ARTIFACT, observedAt } } } });
      expect(result.reasonCode).toBe("OBSERVATION_TIME_MISMATCH");
      expect(result.informationGain).toBe("NOT_PROVEN");
    }
  });
  it("keeps Cloud Goal-level progress separate from attempt gains and resets the Shadow no-progress streak", () => {
    const context = attempt(2);
    const sharedGoalProgressV1 = {
      contractVersion: 1 as const,
      scope: "GOAL_SHARED" as const,
      attemptAttribution: "NOT_PROVEN" as const,
      baselineSemanticRevision: 10,
      observedSemanticRevision: 11,
      revisionAdvanced: true,
      sourceSnapshotDigest: "f".repeat(64),
      observedAt: at,
      reportedAttemptHistoryV1: {
        contractVersion: 1 as const,
        source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS" as const,
        attemptAttribution: "NOT_PROVEN" as const,
        observedThrough: at,
        reports: [{
          reportId: "11111111-1111-4111-8111-111111111111",
          sequence: 2,
          reportDigest: "e".repeat(64),
          acceptedAt: at,
          jobId: "22222222-2222-4222-8222-222222222222",
          attempt: { ...attempt(1), executionRunId: "33333333-3333-4333-8333-333333333333", strategyId: `acc2-v1-${"c".repeat(64)}` },
        }],
        hasMore: true,
        nextBeforeSequence: 2,
      },
    };
    const sharedObservation = { ...observation(context), sharedGoalProgressV1 };
    const sharedProgressReadback: NoNewEvidenceReadbackV1 = { ...readback(2), observation: sharedObservation };
    expect(isInformationGainObservationV1(sharedObservation)).toBe(true);
    const derived = deriveInformationGainV1(sharedProgressReadback);
    expect(derived.informationGain).toBe("NOT_PROVEN");
    expect(derived.reasonCode).toBe("SHARED_GOAL_PROGRESS_CHANGED");
    expect(derived.observation?.gains.NEW_STATE.value).toBe(false);
    expect(derived.observation?.sharedGoalProgressV1?.attemptAttribution).toBe("NOT_PROVEN");

    const reportAttempt: InformationGainAttemptV1 = {
      ...context,
      executionRunId: "33333333-3333-4333-8333-333333333333",
      strategyId: `acc2-v1-${"b".repeat(64)}`,
    };
    const history = {
      contractVersion: 1 as const,
      source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS" as const,
      attemptAttribution: "NOT_PROVEN" as const,
      observedThrough: at,
      reports: [{
        reportId: "44444444-4444-4444-8444-444444444444",
        sequence: 2,
        reportDigest: "a".repeat(64),
        acceptedAt: at,
        jobId: "55555555-5555-4555-8555-555555555555",
        attempt: reportAttempt,
      }],
      hasMore: true,
      nextBeforeSequence: 2,
    };
    const withHistory = { ...sharedObservation, sharedGoalProgressV1: { ...sharedGoalProgressV1, reportedAttemptHistoryV1: history } };
    expect(isInformationGainObservationV1(withHistory)).toBe(true);
    const historyDerived = deriveInformationGainV1({ ...readback(2), observation: withHistory });
    expect(historyDerived.informationGain).toBe("NOT_PROVEN");
    expect(historyDerived.observation?.sharedGoalProgressV1?.reportedAttemptHistoryV1?.reports[0]?.attempt.executionRunId)
      .toBe(reportAttempt.executionRunId);
    expect(derived.observation?.sharedGoalProgressV1?.reportedAttemptHistoryV1?.reports).toHaveLength(1);

    const shadow = evaluateNoNewEvidenceShadowV1("SHADOW", [readback(1), sharedProgressReadback, readback(3)]);
    expect(shadow.wouldBlockStrategyIds).toEqual([]);
    expect(shadow.observations.map(row => row.consecutiveNoneCount)).toEqual([1, 0, 1]);
    expect(shadow.observations[1]?.disposition).toBe("NOT_PROVEN");
    expect(shadow.observations[1]?.observation?.sharedGoalProgressV1?.revisionAdvanced).toBe(true);
    const timeMismatch = {
      ...sharedProgressReadback,
      observation: { ...sharedObservation, sharedGoalProgressV1: {
        ...sharedGoalProgressV1,
        observedAt: "2026-10-04T00:00:01.000Z",
        reportedAttemptHistoryV1: { ...history, observedThrough: "2026-10-04T00:00:01.000Z" },
      } },
    };
    expect(deriveInformationGainV1(timeMismatch).reasonCode).toBe("OBSERVATION_TIME_MISMATCH");
    expect(isInformationGainObservationV1({
      ...sharedObservation,
      sharedGoalProgressV1: { ...sharedGoalProgressV1, revisionAdvanced: false },
    })).toBe(false);
    expect(isInformationGainObservationV1({
      ...sharedObservation,
      sharedGoalProgressV1: { ...sharedGoalProgressV1, reportedAttemptHistoryV1: { ...history, nextBeforeSequence: 1 } },
    })).toBe(false);
  });
});

describe("ACC-2 Shadow repetition", () => {
  it("observes only strategy A after two sequential NONE attempts; independent B remains observable", () => {
    const rows = [readback(1), withGain(readback(2, { strategyId: "strategy-B" }), "NEW_ARTIFACT", true), readback(3)];
    const result = evaluateNoNewEvidenceShadowV1("SHADOW", rows);
    expect(result.wouldBlockStrategyIds).toEqual(["strategy-A"]);
    expect(result.observations.map(row => row.disposition)).toEqual(["OBSERVE_STRATEGY", "OBSERVE_STRATEGY", "WOULD_BLOCK_STRATEGY"]);
    expect(result.executionControl).toBe("NONE");
    expect(result.enforcement).toBe("DISABLED");
    expect(result.normalPathDisposition).toBe("CONTINUE_NORMAL_GOVERNED_PATH");
  });
  for (const value of [true, "NOT_PROVEN"] as const) {
    it(`${value} breaks the consecutive NONE streak`, () => {
      const result = evaluateNoNewEvidenceShadowV1("SHADOW", [readback(1), withGain(readback(2), "NEW_DEPENDENCY", value), readback(3)]);
      expect(result.wouldBlockStrategyIds).toEqual([]);
      expect(result.observations.map(row => row.consecutiveNoneCount)).toEqual([1, 0, 1]);
    });
  }
  it("wrong identity breaks, rather than skips, an observation in the streak", () => {
    const second = readback(2);
    const obs = second.observation as InformationGainObservationV1;
    const result = evaluateNoNewEvidenceShadowV1("SHADOW", [readback(1), { ...second, observation: { ...obs, attempt: { ...obs.attempt, executionRunId: "other-run" } } }, readback(3)]);
    expect(result.wouldBlockStrategyIds).toEqual([]);
    expect(result.observations.map(row => row.consecutiveNoneCount)).toEqual([1, 0, 1]);
  });
  it("duplicate/replayed and reversed attempts cannot create a NONE streak", () => {
    for (const rows of [[readback(1), readback(1)], [readback(2), readback(1)]]) {
      const result = evaluateNoNewEvidenceShadowV1("SHADOW", rows);
      expect(result.wouldBlockStrategyIds).toEqual([]);
      expect(result.observations.length === 0 || result.observations.at(-1)?.informationGain === "NOT_PROVEN").toBe(true);
    }
  });
  it("a missing attempt is detected from the complete start/end event sequence", () => {
    const result = evaluateNoNewEvidenceShadowV1("SHADOW", [readback(1), readback(3)]);
    expect(result.wouldBlockStrategyIds).toEqual([]);
    expect(result.reasonCodes).toEqual(["ATTEMPT_ORDER_INVALID"]);
  });
  it("same lane/turn replay with fresh ordinals cannot fabricate a repetition", () => {
    const result = evaluateNoNewEvidenceShadowV1("SHADOW", [readback(1), readback(2, { laneId: "lane-1" })]);
    expect(result.wouldBlockStrategyIds).toEqual([]);
    expect(result.observations.every(row => row.reasonCodes.includes("ATTEMPT_REPLAYED"))).toBe(true);
  });
  it("missing or malformed readback resets a strategy rather than skipping the attempt", () => {
    for (const observation of [null, {}, { status: "PASS" }]) {
      const result = evaluateNoNewEvidenceShadowV1("SHADOW", [readback(1), { ...readback(2), observation }, readback(3)]);
      expect(result.wouldBlockStrategyIds).toEqual([]);
      expect(result.observations.map(row => row.consecutiveNoneCount)).toEqual([1, 0, 1]);
    }
  });
  it("different run, authority or Goal never adds to the current streak", () => {
    for (const changes of [{ executionRunId: "other-run" }, { authorityRevision: 4 }, { goalId: "other-goal" }]) {
      const result = evaluateNoNewEvidenceShadowV1("SHADOW", [readback(1), readback(2, changes), readback(3)]);
      expect(result.wouldBlockStrategyIds).toEqual([]);
    }
  });
  it("same-strategy concurrent attempts cannot be classified as repetition even in one wall-clock millisecond", () => {
    const result = evaluateNoNewEvidenceShadowV1("SHADOW", [readback(1, { completionOrdinal: 3 }), readback(2, { attemptOrdinal: 2 })]);
    expect(result.wouldBlockStrategyIds).toEqual([]);
    expect(result.observations[1].reasonCodes).toEqual(["STRATEGY_ATTEMPTS_OVERLAP"]);
  });
  it("oversized attempt history fails comparison without creating enforcement", () => {
    const result = evaluateNoNewEvidenceShadowV1("SHADOW", Array.from({ length: MAX_NO_NEW_EVIDENCE_ATTEMPTS_V1 + 1 }, (_, i) => readback(i + 1)));
    expect(result.observations).toEqual([]);
    expect(result.reasonCodes).toEqual(["ATTEMPT_CAPACITY_EXCEEDED"]);
    expect(result.executionControl).toBe("NONE");
  });
  for (const mode of ["DISABLED", "ENFORCE", "ACTIVE", undefined]) {
    it(`mode ${mode} cannot activate control`, () => {
      const result = evaluateNoNewEvidenceShadowV1(mode, [readback(1), readback(2)]);
      expect(result.observations).toEqual([]);
      expect(result.wouldBlockStrategyIds).toEqual([]);
      expect(result.executionControl).toBe("NONE");
      expect(result.enforcement).toBe("DISABLED");
    });
  }
});

describe("ACC-2 signed attempt report canonical bytes", () => {
  it("matches the Desktop Swift golden signing vector", () => {
    const attempt: Acc2ShadowAttemptReportFactsV1["attempt"] = {
      goalId: "11111111-1111-4111-8111-111111111111",
      repositoryId: "33333333-3333-4333-8333-333333333333",
      executionRunId: "66666666-6666-4666-8666-666666666666",
      authorityRevision: 7,
      laneId: "writer:goal",
      strategyId: `acc2-v1-${"f".repeat(64)}`,
      turn: 2,
      attemptOrdinal: 3,
      completionOrdinal: 4,
      startedAt: "2026-12-12T11:59:58.000Z",
      completedAt: "2026-12-12T12:00:00.000Z",
    };
    const facts: Acc2ShadowAttemptReportFactsV1 = {
      requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      nonce: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      issuedAt: "2026-12-12T12:00:00.000Z",
      organizationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      workspaceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      sessionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      deviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      goalId: "11111111-1111-4111-8111-111111111111",
      goalVersionId: "22222222-2222-4222-8222-222222222222",
      goalVersionDigest: "1".repeat(64),
      repositoryId: "33333333-3333-4333-8333-333333333333",
      repositoryBindingId: "44444444-4444-4444-8444-444444444444",
      authorityRevision: 7,
      jobId: "55555555-5555-4555-8555-555555555555",
      executionRunId: "66666666-6666-4666-8666-666666666666",
      baselineSemanticRevision: 10,
      attempt,
    };
    const digest = createHash("sha256").update(canonicalAcc2ShadowAttemptReportV1Bytes(facts)).digest("hex");
    expect(digest).toBe("e99b369def8f4e1da80495d6920c8919a569c94bfa95b8a2f71298a3e03a50a4");
  });
});

describe("ACC-2 cross-client attempt history readback", () => {
  const goalId = "11111111-1111-4111-8111-111111111111";
  const repositoryId = "33333333-3333-4333-8333-333333333333";
  const executionRunId = "66666666-6666-4666-8666-666666666666";
  const scope = {
    organizationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    workspaceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    sessionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    membershipId: "88888888-8888-4888-8888-888888888888",
    deviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    goalId,
    goalVersionId: "22222222-2222-4222-8222-222222222222",
    goalVersionDigest: "1".repeat(64),
    repositoryId,
    repositoryBindingId: "44444444-4444-4444-8444-444444444444",
    authorityRevision: 7,
  };
  const attempt: InformationGainAttemptV1 = {
    goalId, repositoryId, executionRunId, authorityRevision: 7,
    laneId: "writer:goal", strategyId: `acc2-v1-${"f".repeat(64)}`,
    turn: 1, attemptOrdinal: 1, completionOrdinal: 2,
    startedAt: "2026-12-12T11:59:58.000Z", completedAt: "2026-12-12T12:00:00.000Z",
  };
  const readback = () => ({
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    scope,
    reportedAttemptHistoryV1: {
      contractVersion: 1,
      source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS",
      attemptAttribution: "NOT_PROVEN",
      observedThrough: "2026-12-12T12:00:03.000Z",
      reports: [{
        reportId: "77777777-7777-4777-8777-777777777777",
        sequence: 1,
        reportDigest: "a".repeat(64),
        acceptedAt: "2026-12-12T12:00:02.000Z",
        jobId: "55555555-5555-4555-8555-555555555555",
        attempt: { ...attempt },
      }],
      hasMore: false,
      nextBeforeSequence: null,
    },
    executionControl: "NONE",
    enforcement: "DISABLED",
  });

  it("accepts only the exact scoped Cloud shadow projection and retains NOT_PROVEN labels", () => {
    const parsed = parseAcc2ShadowAttemptHistoryReadbackV1(readback());
    expect(parsed.scope).toEqual(scope);
    expect(parsed.reportedAttemptHistoryV1).toMatchObject({
      source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS",
      attemptAttribution: "NOT_PROVEN",
      reports: [{ attempt }],
      hasMore: false,
      nextBeforeSequence: null,
    });
    expect(parsed.executionControl).toBe("NONE");
    expect(parsed.enforcement).toBe("DISABLED");
  });

  it("rejects cross-Goal history, enabled controls, and unlabelled attribution", () => {
    const crossGoal = readback() as any;
    crossGoal.reportedAttemptHistoryV1.reports[0].attempt = { ...attempt, goalId: "99999999-9999-4999-8999-999999999999" };
    expect(() => parseAcc2ShadowAttemptHistoryReadbackV1(crossGoal)).toThrow();
    expect(() => parseAcc2ShadowAttemptHistoryReadbackV1({ ...readback(), executionControl: "WRITER" })).toThrow();
    const attributed = readback() as any;
    attributed.reportedAttemptHistoryV1.attemptAttribution = "PROVEN";
    expect(() => parseAcc2ShadowAttemptHistoryReadbackV1(attributed)).toThrow();
  });

  it("rejects duplicate report identities and non-UUID execution runs", () => {
    const duplicate = readback() as any;
    duplicate.reportedAttemptHistoryV1.reports.push({
      ...duplicate.reportedAttemptHistoryV1.reports[0],
      sequence: 2,
    });
    expect(() => parseAcc2ShadowAttemptHistoryReadbackV1(duplicate)).toThrow();
    const malformedRun = readback() as any;
    malformedRun.reportedAttemptHistoryV1.reports[0].attempt.executionRunId = "run-label";
    expect(() => parseAcc2ShadowAttemptHistoryReadbackV1(malformedRun)).toThrow();
  });

  it("keeps earlier authority revisions as unproven Goal-shared context without treating them as current authority", () => {
    const previous = readback() as any;
    previous.reportedAttemptHistoryV1.reports[0].attempt = { ...attempt, authorityRevision: 4 };
    const parsed = parseAcc2ShadowAttemptHistoryReadbackV1(previous);
    expect(parsed.scope.authorityRevision).toBe(7);
    expect(parsed.reportedAttemptHistoryV1.reports[0]?.attempt.authorityRevision).toBe(4);
    expect(parsed.reportedAttemptHistoryV1.attemptAttribution).toBe("NOT_PROVEN");
  });
});
