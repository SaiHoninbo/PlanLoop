import { describe, expect, it } from "vitest";
import {
  classifyRepositoryLifecycleObservation,
  engineeringClaimReconciliationDigest,
  parseEngineeringClaimEvidence,
  projectEngineeringRealityGovernance,
  reconcileEngineeringRealityGovernance,
  reconcileEngineeringClaim,
  reconcileRepositoryLifecycle,
  repositoryLifecycleReconciliationDigest,
  type EngineeringClaimEvidence,
  type EngineeringClaimIdentity,
  type RepositoryLifecycleObservation,
} from "../src/engineeringRealityGovernance.js";

const CLAIM: EngineeringClaimIdentity = {
  claimId: "claim-desktop-startup",
  domain: "LOCAL",
  kind: "FACT",
  subject: "desktop-startup",
  goalId: "goal-a",
  goalVersionId: "goal-a-v1",
  repositoryBindingId: "binding-a",
};

function evidence(overrides: Partial<EngineeringClaimEvidence> = {}): EngineeringClaimEvidence {
  return {
    evidenceId: "evidence-1",
    claim: CLAIM,
    source: { domain: "LOCAL", reference: "swift-test", revision: 1 },
    authority: "AUTHORITATIVE",
    status: "PROVEN",
    observedAt: "2026-09-17T04:00:00.000Z",
    payloadDigest: "a".repeat(64),
    supersedes: [],
    ...overrides,
  };
}

function lifecycle(overrides: Partial<RepositoryLifecycleObservation> = {}): RepositoryLifecycleObservation {
  return {
    observationId: "observation-1",
    repositoryId: "repo-1",
    branchRef: "refs/heads/codex/example",
    worktreePathDigest: "b".repeat(64),
    head: "c".repeat(40),
    goalId: "goal-a",
    goalVersionId: "goal-a-v1",
    goalState: "ACTIVE",
    custodyState: "OPEN",
    writerState: "ACTIVE",
    worktreeState: "DIRTY",
    uniqueCommits: ["c".repeat(40)],
    ...overrides,
  };
}

describe("claim-scoped evidence reconciliation", () => {
  it("selects authoritative evidence for the exact claim", () => {
    const result = reconcileEngineeringClaim({ claim: CLAIM, evidence: [evidence()] });
    expect(result.state).toBe("PROVEN");
    expect(result.selectedEvidenceId).toBe("evidence-1");
    expect(result.activeEvidenceIds).toEqual(["evidence-1"]);
    expect(result.reasons).toContain("CLAIM_EVIDENCE_SELECTED");
    expect(engineeringClaimReconciliationDigest(result)).toBe(result.contentDigest);
  });

  it("rejects evidence from another claim instead of substituting it", () => {
    const result = reconcileEngineeringClaim({
      claim: CLAIM,
      evidence: [evidence({ claim: { ...CLAIM, claimId: "other-claim" } })],
    });
    expect(result.state).toBe("NOT_PROVEN");
    expect(result.selectedEvidenceId).toBeNull();
    expect(result.reasons).toContain("CROSS_CLAIM_SUBSTITUTION_REJECTED");
  });

  it("rejects a mismatched source domain", () => {
    const result = reconcileEngineeringClaim({
      claim: CLAIM,
      evidence: [evidence({ source: { domain: "REMOTE", reference: "remote", revision: 1 } })],
    });
    expect(result.state).toBe("NOT_PROVEN");
    expect(result.reasons).toContain("SOURCE_DOMAIN_MISMATCH");
  });

  it("requires an authoritative source for PROVEN", () => {
    const result = reconcileEngineeringClaim({ claim: CLAIM, evidence: [evidence({ authority: "OBSERVATION" })] });
    expect(result.state).toBe("NOT_PROVEN");
    expect(result.reasons).toContain("PROVEN_REQUIRES_AUTHORITATIVE_SOURCE");
  });

  it("surfaces conflicting same-claim evidence fail-closed", () => {
    const result = reconcileEngineeringClaim({
      claim: CLAIM,
      evidence: [
        evidence({ evidenceId: "evidence-a", payloadDigest: "a".repeat(64) }),
        evidence({ evidenceId: "evidence-b", payloadDigest: "b".repeat(64), observedAt: "2026-09-17T04:01:00.000Z" }),
      ],
    });
    expect(result.state).toBe("CONFLICTED");
    expect(result.selectedEvidenceId).toBeNull();
    expect(result.reasons).toContain("CONFLICTING_EVIDENCE");
  });

  it("allows only an explicit newer PM decision to supersede an older decision", () => {
    const decisionClaim = { ...CLAIM, kind: "DECISION" as const };
    const oldDecision = evidence({ evidenceId: "decision-old", claim: decisionClaim, status: "NOT_PROVEN", observedAt: "2026-09-17T04:00:00.000Z" });
    const newDecision = evidence({ evidenceId: "decision-new", claim: decisionClaim, observedAt: "2026-09-17T04:02:00.000Z", supersedes: ["decision-old"], payloadDigest: "d".repeat(64) });
    const result = reconcileEngineeringClaim({ claim: decisionClaim, evidence: [oldDecision, newDecision] });
    expect(result.state).toBe("PROVEN");
    expect(result.selectedEvidenceId).toBe("decision-new");
    expect(result.supersededEvidenceIds).toEqual(["decision-old"]);
    expect(result.reasons).toContain("PM_DECISION_SUPERSEDES");
  });

  it("does not allow supersession on a FACT claim", () => {
    const result = reconcileEngineeringClaim({ claim: CLAIM, evidence: [evidence({ supersedes: ["prior"] })] });
    expect(result.state).toBe("NOT_PROVEN");
    expect(result.reasons).toContain("SUPERSESSION_NOT_ALLOWED");
  });

  it("preserves PENDING as a known, non-PASS claim state", () => {
    const result = reconcileEngineeringClaim({ claim: CLAIM, evidence: [evidence({ status: "PENDING" })] });
    expect(result.state).toBe("PENDING");
    expect(result.selectedEvidenceId).toBe("evidence-1");
  });

  it("rejects malformed evidence rather than widening the contract", () => {
    expect(() => parseEngineeringClaimEvidence({ ...evidence(), unexpected: true })).toThrowError(/UNKNOWN_FIELD/);
  });
});

describe("repository Git lifecycle reconciliation", () => {
  it("classifies an active goal branch without implying retirement", () => {
    const result = classifyRepositoryLifecycleObservation(lifecycle());
    expect(result.state).toBe("ACTIVE");
    expect(result.reasons).toContain("LIFECYCLE_ACTIVE");
  });

  it("classifies a terminal, clean, closed custody as a retirement candidate", () => {
    const result = classifyRepositoryLifecycleObservation(lifecycle({ goalState: "TERMINAL", custodyState: "CLOSED", writerState: "RELEASED", worktreeState: "CLEAN", uniqueCommits: [] }));
    expect(result.state).toBe("RETIREMENT_CANDIDATE");
    expect(result.reasons).toContain("LIFECYCLE_RETIREMENT_CANDIDATE");
  });

  it("exposes an unowned clean branch as an orphan, not as a delete command", () => {
    const result = reconcileRepositoryLifecycle({ repositoryId: "repo-1", observations: [lifecycle({ goalId: null, goalVersionId: null, goalState: "TERMINAL", custodyState: "CLOSED", writerState: "RELEASED", worktreeState: "CLEAN", uniqueCommits: [] })] });
    expect(result.entries[0].state).toBe("ORPHAN");
    expect(result.nextAction).toBe("REVIEW_REPOSITORY_LIFECYCLE");
    expect(result.contentDigest).toBe(repositoryLifecycleReconciliationDigest(result));
  });

  it("fails closed when identity facts are incomplete", () => {
    const result = classifyRepositoryLifecycleObservation(lifecycle({ worktreePathDigest: null }));
    expect(result.state).toBe("NOT_PROVEN");
    expect(result.reasons).toContain("LIFECYCLE_IDENTITY_INCOMPLETE");
  });

  it("marks duplicate branch or worktree identity as ambiguous", () => {
    const result = reconcileRepositoryLifecycle({ repositoryId: "repo-1", observations: [lifecycle(), lifecycle({ observationId: "observation-2", goalId: "goal-b", goalVersionId: "goal-b-v1" })] });
    expect(result.summary.ambiguous).toBe(2);
    expect(result.entries.every(entry => entry.state === "AMBIGUOUS")).toBe(true);
    expect(result.nextAction).toBe("PM_DECISION_REQUIRED");
  });

  it("does not combine observations from another repository", () => {
    const result = reconcileRepositoryLifecycle({ repositoryId: "repo-1", observations: [lifecycle({ repositoryId: "repo-2" })] });
    expect(result.entries[0].state).toBe("AMBIGUOUS");
    expect(result.entries[0].reasons).toContain("LIFECYCLE_REPOSITORY_MISMATCH");
  });
});

describe("Engineering Reality Governance PM projection", () => {
  it("is explicitly fail-closed without authoritative inputs", () => {
    const result = projectEngineeringRealityGovernance();
    expect(result.state).toBe("NOT_PROVEN");
    expect(result.nextAction).toBe("NOT_PROVEN");
    expect(result.projectionAuthority.canGrantExecution).toBe(false);
  });

  it("joins proven claim and lifecycle readbacks without granting authority", () => {
    const claim = reconcileEngineeringClaim({ claim: CLAIM, evidence: [evidence()] });
    const lifecycleResult = reconcileRepositoryLifecycle({ repositoryId: "repo-1", observations: [lifecycle()] });
    const result = projectEngineeringRealityGovernance({ claimReconciliation: claim, repositoryLifecycle: lifecycleResult });
    expect(result.state).toBe("PROVEN");
    expect(result.nextAction).toBe("CONTINUE_ALLOWED");
    expect(result.projectionAuthority.canGrantExecution).toBe(false);
  });

  it("promotes claim conflicts to PM decision required", () => {
    const claim = reconcileEngineeringClaim({
      claim: CLAIM,
      evidence: [evidence({ evidenceId: "a", payloadDigest: "a".repeat(64) }), evidence({ evidenceId: "b", payloadDigest: "b".repeat(64) })],
    });
    const result = projectEngineeringRealityGovernance({ claimReconciliation: claim });
    expect(result.state).toBe("CONFLICTED");
    expect(result.nextAction).toBe("PM_DECISION_REQUIRED");
    expect(result.blockers).toContain("CLAIM_EVIDENCE_CONFLICTED");
  });

  it("reconciles bounded runtime inputs before producing the PM projection", () => {
    const result = reconcileEngineeringRealityGovernance({
      claim: { claim: CLAIM, evidence: [evidence()] },
      repositoryLifecycle: { repositoryId: "repo-1", observations: [lifecycle()] },
    });
    expect(result.state).toBe("PROVEN");
    expect(result.claimReconciliation?.state).toBe("PROVEN");
    expect(result.repositoryLifecycle?.nextAction).toBe("CONTINUE_ALLOWED");
    expect(result.projectionAuthority.canGrantExecution).toBe(false);
  });

  it("keeps malformed runtime input fail-closed without discarding a valid source", () => {
    const result = reconcileEngineeringRealityGovernance({
      claim: { claim: CLAIM, evidence: [{ ...evidence(), payloadDigest: "not-a-digest" }] },
      repositoryLifecycle: { repositoryId: "repo-1", observations: [lifecycle()] },
    });
    expect(result.state).toBe("PARTIAL");
    expect(result.claimReconciliation).toBeNull();
    expect(result.repositoryLifecycle?.summary.active).toBe(1);
    expect(result.projectionAuthority.canGrantExecution).toBe(false);
  });
});
