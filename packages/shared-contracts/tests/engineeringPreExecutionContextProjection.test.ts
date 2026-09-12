import { describe, expect, it } from "vitest";
import {
  ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_KIND,
  buildEngineeringPreExecutionContextProjection,
  engineeringPreExecutionContextProjectionDigest,
  parseEngineeringPreExecutionContextProjection,
  type LunaPreExecutionContextProjection,
} from "../src/engineeringPreExecutionContextProjection.js";
import { buildEngineeringContextMatrix } from "../src/engineeringContextMatrix.js";

const digest = "a".repeat(64);
const head = "b".repeat(40);

function provenIdentity() {
  return {
    status: "PROVEN" as const,
    workspaceId: "workspace-1",
    intentId: "intent-1",
    goalId: "goal-1",
    goalVersionId: "goal-version-1",
    sessionId: "session-1",
    executionRunId: "run-1",
    repositoryId: "repository-1",
    repositoryBindingId: "binding-1",
    branch: "main",
    worktree: "/tmp/luna-worktree",
    head,
    dirtyStatusDigest: digest,
    writerCustody: "UNPROVEN" as const,
    activeSourceWriter: null,
    authorityRevision: 1,
    runtimeProviderBinding: "codex-local",
    repositoryReality: "PROVEN" as const,
    provenance: {
      sourceReference: "fixture:identity",
      sourceRevision: 1,
      observedAt: "2026-09-13T00:00:00.000Z",
      payloadDigest: digest,
      freshness: "FRESH" as const,
      applicability: "PROVEN" as const,
    },
  };
}

function projection(overrides: Parameters<typeof buildEngineeringPreExecutionContextProjection>[0] = {}) {
  return buildEngineeringPreExecutionContextProjection({
    identity: provenIdentity(),
    observedAt: "2026-09-13T00:00:00.000Z",
    ...overrides,
  });
}

describe("EngineeringPreExecutionContextProjection", () => {
  it("composes the six sections deterministically and never grants authority", () => {
    const first = projection();
    const second = projection();

    expect(first).toEqual(second);
    expect(first.kind).toBe(ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_KIND);
    expect(first.contentDigest).toHaveLength(64);
    expect(first.executionAuthority).toBe(false);
    expect(first.canGrantExecution).toBe(false);
    expect(first.automaticContinuation).toBe(false);
    expect(first.executionNavigation.value).toEqual(first.navigation);
    expect(Object.keys(first.navigation)).toEqual([
      "WHAT_TO_DO",
      "WHAT_NOT_TO_DO",
      "HOW_TO_DO_IT",
      "HOW_TO_PROVE_IT",
      "WHERE_TO_RESUME",
    ]);
    expect(first.workIdentity.value?.head).toBe(head);
  });

  it("downgrades an asserted PROVEN section when its source provenance is absent", () => {
    const value = buildEngineeringPreExecutionContextProjection({
      identity: { ...provenIdentity(), provenance: null },
    });

    expect(value.workIdentity.status).toBe("NOT_PROVEN");
  });

  it("does not expose nested PROVEN facts without evidence provenance", () => {
    const value = buildEngineeringPreExecutionContextProjection({
      reality: {
        cloudGovernance: { status: "PROVEN", summary: "claimed" },
        localEngineering: { status: "PROVEN", summary: "claimed" },
        remoteScm: { status: "PROVEN", summary: "claimed" },
        runtime: { status: "PROVEN", summary: "claimed" },
        evidence: { status: "PROVEN", summary: "claimed" },
      },
      completionContract: {
        status: "PROVEN",
        ciEvidence: "PROVEN",
        runtimeVerification: "PROVEN",
        independentVerifier: "PROVEN",
        evidenceApplicability: "PROVEN",
      },
    });

    expect(value.engineeringReality.value?.cloudGovernance.status).toBe("NOT_PROVEN");
    expect(value.engineeringReality.value?.runtime.status).toBe("NOT_PROVEN");
    expect(value.completionContract.value?.ciEvidence).toBe("NOT_PROVEN");
    expect(value.completionContract.value?.evidenceApplicability).toBe("NOT_PROVEN");
  });

  it("does not turn absent runtime or repository facts into partial proof", () => {
    const value = buildEngineeringPreExecutionContextProjection();

    expect(value.engineeringReality.value?.localEngineering.status).toBe("NOT_PROVEN");
    expect(value.engineeringReality.value?.runtime.status).toBe("NOT_PROVEN");
    expect(value.claimCeiling).toBe("NO_LOCAL_REPO_CLAIM");
  });

  it("fails closed when fresh session identity is ambiguous", () => {
    const ambiguous = projection({
      freshSession: {
        resolution: "AMBIGUOUS",
        identityClassification: "AMBIGUOUS",
      } as never,
    });

    expect(ambiguous.status).toBe("AMBIGUOUS");
    expect(ambiguous.workIdentity.status).toBe("AMBIGUOUS");
    expect(ambiguous.engineeringReality.status).toBe("AMBIGUOUS");
    expect(ambiguous.claimCeiling).toBe("NO_LOCAL_REPO_CLAIM");
    expect(ambiguous.executionNavigation.value?.WHAT_TO_DO).toMatch(/readonly/u);
  });

  it("preserves stale continuation as a reconciliation instruction", () => {
    const stale = projection({
      repositoryBinding: { status: "STALE" } as never,
      navigation: { WHERE_TO_RESUME: "resume after stale binding reconciliation" },
    });

    expect(stale.workIdentity.status).toBe("STALE");
    expect(stale.continuationDecision).toBe("NOT_PROVEN");
    expect(stale.navigation.WHERE_TO_RESUME).toBe("resume after stale binding reconciliation");
    expect(stale.claimCeiling).toBe("NO_LOCAL_REPO_CLAIM");
  });

  it("uses a reconciliation decision when the matrix has no continuation decision", () => {
    const reconciliation = {
      decision: "RECONCILE_AND_CONTINUE" as const,
      reasons: ["REQUIRED_FACT_NOT_PROVEN" as const],
      contentDigest: digest,
    };
    const value = projection({ contextMatrix: buildEngineeringContextMatrix({}), reconciliation });

    expect(value.continuationDecision).toBe("RECONCILE_AND_CONTINUE");
    expect(value.engineeringSituation.value?.continuationDecision).toBe("RECONCILE_AND_CONTINUE");
  });

  it("round-trips and verifies the content digest", () => {
    const value = projection();
    expect(parseEngineeringPreExecutionContextProjection(value)).toEqual(value);
    expect(engineeringPreExecutionContextProjectionDigest(value)).toBe(value.contentDigest);
    expect(() => parseEngineeringPreExecutionContextProjection({ ...value, extra: true })).toThrow(/unknown field/u);
    expect(() => parseEngineeringPreExecutionContextProjection({ ...value, contentDigest: "c".repeat(64) })).toThrow(/contentDigest mismatch/u);
    expect(() => parseEngineeringPreExecutionContextProjection({ ...value, executionAuthority: true })).toThrow(/authority flags/u);
  });

  it("rejects malformed section values instead of widening claims", () => {
    const value = projection();
    const malformed = {
      ...value,
      workIntent: {
        ...value.workIntent,
        value: { ...value.workIntent.value, state: "MADE_UP_STATE" },
      },
    } as unknown as LunaPreExecutionContextProjection;
    expect(() => parseEngineeringPreExecutionContextProjection(malformed)).toThrow(/state/u);
  });
});
