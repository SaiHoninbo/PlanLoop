import { describe, expect, it } from "vitest";
import {
  buildEngineeringContextMatrix,
  deriveEngineeringContextClaimCeiling,
  deriveEngineeringContextConsistency,
  engineeringContextMatrixDigest,
  parseEngineeringContextMatrix,
  type EngineeringContextMatrixInput,
} from "../src/engineeringContextMatrix.js";

const provenance = { sourceReference: "fixture:source", sourceRevision: 1, observedAt: "2026-09-10T00:00:00.000Z", payloadDigest: "a".repeat(64) };

function fresh(overrides: EngineeringContextMatrixInput = {}): EngineeringContextMatrixInput {
  return {
    engineeringVisibility: { status: "PROVEN", value: "FRESH_READ", provenance },
    evidenceSummary: { status: "PROVEN", value: { provenance: "PROVEN", freshness: "FRESH", coverage: "COMPLETE", applicability: "PROVEN", verification: "PROVEN", runtimeExecution: "NOT_PROVEN" }, provenance },
    runtimeCapability: { status: "PROVEN", value: "AVAILABLE", provenance, details: { desktopInstalled: true, desktopRunning: true, mcpReachable: true, providerChatBound: true, localEngineeringServiceAvailable: true } },
    environmentBinding: { status: "PROVEN", value: { repositoryBindingId: "binding-1", head: "abc123" }, provenance },
    correlation: { currentRepositoryBindingId: "binding-1", evidenceRepositoryBindingId: "binding-1", environmentRepositoryBindingId: "binding-1", evidenceHead: "abc123", environmentHead: "abc123" },
    repositoryReality: { observationCoherence: "COHERENT", worktreeIdentity: "PROVEN", goalWorktreeBinding: "PROVEN" },
    ...overrides,
  };
}

describe("EngineeringContextMatrix", () => {
  it("builds a partial-success projection and preserves non-authorizing authority", () => {
    const matrix = buildEngineeringContextMatrix(fresh());
    expect(matrix.claimCeiling).toBe("VERIFIED_EVIDENCE");
    expect(matrix.pmAcceptance.status).toBe("NOT_PROVEN");
    expect(matrix.continuationDecision).toBe("NOT_PROVEN");
    expect(matrix.projectionAuthority.canGrantExecution).toBe(false);
    expect(matrix.lifecyclePhase.status).toBe("NOT_PROVEN");
    expect(matrix.engineeringVisibility.value).toBe("FRESH_READ");
  });

  it("keeps observed authorization separate from projection authority", () => {
    const matrix = buildEngineeringContextMatrix(fresh({ authoritySummary: { status: "PROVEN", value: { pm: "AUTHORIZED", goal: "AUTHORIZED", writer: "AUTHORIZED", reviewer: "AUTHORIZED", runtime: "AUTHORIZED", observedExecutionAuthorization: "AUTHORIZED" }, provenance } }));
    expect(matrix.authoritySummary.value?.observedExecutionAuthorization).toBe("AUTHORIZED");
    expect(matrix.projectionAuthority).toEqual({ canGrantExecution: false });
  });

  it("does not call unrelated revisions or timestamps mixed", () => {
    expect(deriveEngineeringContextConsistency({ currentRepositoryBindingId: "b", environmentRepositoryBindingId: "b" })).toBe("CONSISTENT");
    expect(deriveEngineeringContextConsistency({ currentRepositoryBindingId: "b", environmentRepositoryBindingId: "other" })).toBe("MIXED");
    expect(deriveEngineeringContextConsistency()).toBe("NOT_PROVEN");
  });

  it("keeps fresh source claims when runtime or applicability is not proven", () => {
    expect(deriveEngineeringContextClaimCeiling({ visibility: "FRESH_READ", consistency: "CONSISTENT", runtime: "DISCONNECTED", evidence: { provenance: "PROVEN", freshness: "FRESH", coverage: "COMPLETE", applicability: "NOT_PROVEN", verification: "NOT_PROVEN", runtimeExecution: "NOT_PROVEN" }, repositoryReality: { observationCoherence: "COHERENT", worktreeIdentity: "PROVEN", goalWorktreeBinding: "PROVEN" } })).toBe("FRESH_REPO_EVIDENCE");
    expect(deriveEngineeringContextClaimCeiling({ visibility: "FRESH_READ", consistency: "CONSISTENT", runtime: "DISCONNECTED", evidence: { provenance: "PROVEN", freshness: "FRESH", coverage: "COMPLETE", applicability: "NOT_PROVEN", verification: "NOT_PROVEN", runtimeExecution: "NOT_PROVEN" } })).toBe("PARTIAL_REPO_EVIDENCE");
  });

  it("permits the fresh repository ceiling only with a proven reality projection", () => {
    expect(deriveEngineeringContextClaimCeiling({
      visibility: "FRESH_READ",
      consistency: "CONSISTENT",
      runtime: "DISCONNECTED",
      evidence: { provenance: "PROVEN", freshness: "FRESH", coverage: "COMPLETE", applicability: "NOT_PROVEN", verification: "NOT_PROVEN", runtimeExecution: "NOT_PROVEN" },
      repositoryReality: { observationCoherence: "COHERENT", worktreeIdentity: "PROVEN", goalWorktreeBinding: "PROVEN" },
    })).toBe("FRESH_REPO_EVIDENCE");
  });

  it("allows PM acceptance with declared limits without runtime evidence", () => {
    const matrix = buildEngineeringContextMatrix(fresh({ pmAcceptance: { status: "ACCEPTED_WITH_DECLARED_LIMITS", acceptedClaimCeiling: "VERIFIED_EVIDENCE", provenance } }));
    expect(matrix.claimCeiling).toBe("VERIFIED_EVIDENCE");
    expect(matrix.pmAcceptance).toMatchObject({ status: "ACCEPTED_WITH_DECLARED_LIMITS", acceptedClaimCeiling: "VERIFIED_EVIDENCE" });
  });

  it("rejects PM acceptance that manufactures a stronger claim", () => {
    expect(() => buildEngineeringContextMatrix(fresh({ pmAcceptance: { status: "ACCEPTED", acceptedClaimCeiling: "EXECUTION_EVIDENCE", provenance } }))).toThrow(/stronger evidence ceiling/u);
  });

  it("propagates unavailable, ambiguous, stale, and NOT_PROVEN states", () => {
    expect(buildEngineeringContextMatrix({}).engineeringVisibility.value).toBe("UNAVAILABLE");
    expect(buildEngineeringContextMatrix({ engineeringVisibility: { status: "AMBIGUOUS", value: "AMBIGUOUS", provenance: null } }).claimCeiling).toBe("NO_LOCAL_REPO_CLAIM");
    expect(buildEngineeringContextMatrix({ engineeringVisibility: { status: "STALE", value: "STALE_READ", provenance } }).claimCeiling).toBe("PARTIAL_REPO_EVIDENCE");
  });

  it("does not mark a dimension proven without provenance", () => {
    expect(() => buildEngineeringContextMatrix({ engineeringVisibility: { status: "PROVEN", value: "FRESH_READ", provenance: null } })).toThrow(/provenance/u);
  });

  it("round-trips with a stable digest and rejects unknown fields", () => {
    const matrix = buildEngineeringContextMatrix(fresh());
    expect(parseEngineeringContextMatrix(matrix)).toEqual(matrix);
    expect(engineeringContextMatrixDigest(matrix)).toBe(matrix.contentDigest);
    expect(() => parseEngineeringContextMatrix({ ...matrix, extra: true })).toThrow(/unknown field/u);
    expect(() => parseEngineeringContextMatrix({ ...matrix, version: 2 })).toThrow(/version/u);
  });
});
