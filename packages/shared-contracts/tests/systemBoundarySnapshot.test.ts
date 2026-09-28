import { describe, expect, it } from "vitest";
import {
  projectSystemBoundarySnapshot,
  type GoalClaimCoverageProjection,
  type GoalScopedGovernanceConvergenceProjection,
  type SystemBoundarySnapshotInput,
} from "../src/index.js";

const digest = "a".repeat(64);
const sourceFingerprint = "b".repeat(64);

function coverage(overrides: Partial<GoalClaimCoverageProjection> = {}): GoalClaimCoverageProjection {
  return {
    coverageNumerator: 1,
    coverageDenominator: 1,
    coverageRatio: 1,
    coverageState: "COMPLETE",
    unresolvedRequiredClaimIds: [],
    conflictedRequiredClaimIds: [],
    requiredObligationCount: 1,
    satisfiedObligationCount: 1,
    obligationCoverageRatio: 1,
    unresolvedObligationIds: [],
    conflictedCriticalClaimIds: [],
    closureCoverageState: "COMPLETE",
    ...overrides,
  };
}

function governance(state: "PROVEN" | "PARTIAL" | "NOT_PROVEN" | "CONFLICTED" = "PROVEN") {
  return {
    state,
    goalId: "goal-1",
    goalVersionId: "goal-version-1",
    goalVersionDigest: digest,
    semanticRevision: 4,
    coverage: coverage(),
    unresolvedClaimIds: [],
    conflictedClaimIds: [],
    unresolvedSearchRequirementIds: [],
    conflictedSearchRequirementIds: [],
    blockers: [],
    projectionAuthority: { canGrantExecution: false },
  } as unknown as GoalScopedGovernanceConvergenceProjection;
}

function input(overrides: Partial<SystemBoundarySnapshotInput> = {}): SystemBoundarySnapshotInput {
  return {
    sourceIdentity: "repo:https://example.test/planloop",
    sourceFingerprint,
    structuralGraphAdvisory: {
      provider: { providerId: "codebase-memory", providerVersion: "1" },
      generationId: "generation-4",
      sourceFingerprint,
      snapshotDigest: "c".repeat(64),
      freshness: "FRESH",
      advisoryOnly: true,
    },
    engineeringContextMatrixDigest: "d".repeat(64),
    engineeringRealityGovernance: governance(),
    engineeringRealityGovernanceDigest: "e".repeat(64),
    goalContractDigest: digest,
    claimGraphRevision: { semanticRevision: 4, graphDigest: "f".repeat(64) },
    claimCoverageProjection: coverage(),
    evidenceApplicability: [{ evidenceId: "evidence-1", state: "REUSABLE", applicabilityDigest: "1".repeat(64) }],
    runtimeReadiness: {
      protocolSupport: "SUPPORTED",
      activeReadiness: "READY",
      readinessSource: "ACTIVE_RUNTIME_READBACK",
      authorityBinding: "MATCHED",
      authorityRevision: 8,
    },
    ...overrides,
  };
}

describe("derived SystemBoundary snapshot", () => {
  it("projects coherent cross-lane source, governance, evidence, and runtime references", () => {
    const snapshot = projectSystemBoundarySnapshot(input());

    expect(snapshot).toMatchObject({
      state: "PROVEN",
      sourceIdentity: "repo:https://example.test/planloop",
      sourceFingerprint,
      structuralGraphAdvisory: { generationId: "generation-4", advisoryOnly: true },
      goalContractDigest: digest,
      claimGraphRevision: { semanticRevision: 4 },
      runtimeReadiness: { protocolSupport: "SUPPORTED", activeReadiness: "READY", authorityBinding: "MATCHED", authorityRevision: 8 },
      authority: { canGrantExecution: false, persistsCanonicalTruth: false },
    });
    expect(snapshot.claimCoverageProjection).toEqual(input().claimCoverageProjection);
  });

  it("does not treat protocol support as active readiness or owner authority", () => {
    const snapshot = projectSystemBoundarySnapshot(input({
      runtimeReadiness: { protocolSupport: "SUPPORTED", activeReadiness: "UNKNOWN", readinessSource: "UNKNOWN", authorityBinding: "UNKNOWN", authorityRevision: null },
    }));

    expect(snapshot.state).toBe("PARTIAL");
    expect(snapshot.blockers).toContain("ACTIVE_RUNTIME_READINESS_NOT_PROVEN");
    expect(snapshot.blockers).toContain("RUNTIME_AUTHORITY_BINDING_NOT_PROVEN");
  });

  it("keeps stale graph facts partial and contradictory governance conflicted", () => {
    expect(projectSystemBoundarySnapshot(input({
      structuralGraphAdvisory: { ...input().structuralGraphAdvisory!, freshness: "STALE" },
    })).state).toBe("PARTIAL");
    expect(projectSystemBoundarySnapshot(input({ engineeringRealityGovernance: governance("CONFLICTED") })).state).toBe("CONFLICTED");
  });

  it("rejects mismatched source fingerprints and never claims proof from empty references", () => {
    expect(projectSystemBoundarySnapshot(input({ sourceFingerprint: "9".repeat(64) })).blockers)
      .toContain("STRUCTURAL_GRAPH_ADVISORY_NOT_FRESH");
    const empty = projectSystemBoundarySnapshot(input({
      sourceIdentity: "",
      sourceFingerprint: null,
      structuralGraphAdvisory: null,
      engineeringContextMatrixDigest: null,
      engineeringRealityGovernance: null,
      engineeringRealityGovernanceDigest: null,
      goalContractDigest: null,
      claimGraphRevision: null,
      claimCoverageProjection: null,
      evidenceApplicability: [],
      runtimeReadiness: { protocolSupport: "UNKNOWN", activeReadiness: "UNKNOWN", readinessSource: "UNKNOWN", authorityBinding: "UNKNOWN", authorityRevision: null },
    }));
    expect(empty.state).toBe("NOT_PROVEN");
    expect(empty.authority).toEqual({ canGrantExecution: false, persistsCanonicalTruth: false });
  });
});
