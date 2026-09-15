import { describe, expect, it } from "vitest";
import {
  engineeringReconciliationDigest,
  engineeringEvidenceApplicabilityDigest,
  evaluateEngineeringEvidenceApplicability,
  evaluateEngineeringReconciliation,
  parseEngineeringReconciliationResult,
  type EngineeringContinuationFacts,
  type EngineeringCurrentEvidenceContext,
  type EngineeringEvidenceDependencies,
} from "../src/engineeringContextReconciliation.js";

const headA = "a".repeat(40);
const headB = "b".repeat(40);

function continuation(overrides: Partial<EngineeringContinuationFacts> = {}): EngineeringContinuationFacts {
  return {
    previousGoalId: "goal-1",
    currentGoalId: "goal-1",
    previousGoalVersionId: "goal-version-1",
    currentGoalVersionId: "goal-version-1",
    previousRepositoryId: "repo-1",
    currentRepositoryId: "repo-1",
    previousRepositoryBindingId: "binding-1",
    currentRepositoryBindingId: "binding-1",
    previousBranch: "feature/one",
    currentBranch: "feature/one",
    previousWorktree: "/worktrees/one",
    currentWorktree: "/worktrees/one",
    headLineage: "SAME",
    previousHead: headA,
    currentHead: headA,
    previousDirtyDigest: "dirty-a",
    currentDirtyDigest: "dirty-a",
    dirtyChange: "UNCHANGED",
    writerCustody: "MATCH",
    previousWriterLeaseId: "lease-1",
    currentWriterLeaseId: "lease-1",
    authorityRevision: "MATCH",
    runtimeBinding: "MATCH",
    localRepository: "PROVEN",
    goalTerminal: false,
    executionRunTerminal: false,
    workIdentityTerminal: false,
    ...overrides,
  };
}

function evidence(overrides: Partial<EngineeringEvidenceDependencies> = {}): EngineeringEvidenceDependencies {
  return {
    goalVersionId: "goal-version-1",
    repositoryBindingId: "binding-1",
    head: headA,
    branch: "feature/one",
    worktree: "/worktrees/one",
    deviceId: "device-1",
    filesystemDeviceId: "disk-1",
    filesystemInode: "inode-1",
    environmentId: "env-1",
    toolchain: "node-24",
    runtime: "local",
    authorityRevision: 4,
    ...overrides,
  };
}

function current(overrides: Partial<EngineeringCurrentEvidenceContext> = {}): EngineeringCurrentEvidenceContext {
  return {
    goalVersionId: "goal-version-1",
    repositoryBindingId: "binding-1",
    head: headA,
    branch: "feature/one",
    worktree: "/worktrees/one",
    deviceId: "device-1",
    filesystemDeviceId: "disk-1",
    filesystemInode: "inode-1",
    environmentId: "env-1",
    toolchain: "node-24",
    runtime: "local",
    authorityRevision: 4,
    ...overrides,
  };
}

describe("engineering reconciliation", () => {
  it("allows reconnect with no changes", () => {
    expect(evaluateEngineeringReconciliation(continuation()).decision).toBe("CONTINUE_ALLOWED");
  });

  it("returns bounded reconciliation for compatible HEAD advancement", () => {
    const result = evaluateEngineeringReconciliation(continuation({ headLineage: "COMPATIBLE_ADVANCEMENT", currentHead: headB }));
    expect(result.decision).toBe("RECONCILE_AND_CONTINUE");
    expect(result.reasons).toContain("COMPATIBLE_HEAD_ADVANCEMENT");
  });

  it.each([
    ["branch", { currentBranch: "feature/other" }, "BRANCH_MISMATCH"],
    ["worktree", { currentWorktree: "/worktrees/other" }, "WORKTREE_MISMATCH"],
    ["repository binding", { currentRepositoryBindingId: "binding-2" }, "REPOSITORY_BINDING_MISMATCH"],
    ["writer custody", { writerCustody: "MISMATCH" as const }, "WRITER_CUSTODY_CONFLICT"],
    ["authority revision", { authorityRevision: "MISMATCH" as const }, "AUTHORITY_REVISION_CONFLICT"],
  ])("requires PM decision for %s conflict", (_label, overrides, reason) => {
    const result = evaluateEngineeringReconciliation(continuation(overrides));
    expect(result.decision).toBe("PM_DECISION_REQUIRED");
    expect(result.reasons).toContain(reason);
  });

  it("blocks a terminal goal after reconnect", () => {
    expect(evaluateEngineeringReconciliation(continuation({ goalTerminal: true })).decision).toBe("PM_DECISION_REQUIRED");
  });

  it("does not mistake reconnect for reauthorization", () => {
    const result = evaluateEngineeringReconciliation(continuation({ runtimeBinding: "REFRESHED", runtimeRequired: true }));
    expect(result.decision).toBe("RECONCILE_AND_CONTINUE");
    expect(result.reasons).toContain("FRESH_RUNTIME_BINDING");
  });

  it("does not require an irrelevant runtime binding for source-only continuation", () => {
    expect(evaluateEngineeringReconciliation(continuation({ runtimeBinding: "NOT_PROVEN" })).decision).toBe("CONTINUE_ALLOWED");
  });

  it("allows unchanged physical identity and requires bounded reconciliation when it changes", () => {
    const same = continuation({ previousFilesystemDeviceId: "disk-1", currentFilesystemDeviceId: "disk-1", previousFilesystemInode: "inode-1", currentFilesystemInode: "inode-1" });
    expect(evaluateEngineeringReconciliation(same).decision).toBe("CONTINUE_ALLOWED");
    const changed = continuation({ ...same, currentFilesystemInode: "inode-2" });
    const result = evaluateEngineeringReconciliation(changed);
    expect(result.decision).toBe("RECONCILE_AND_CONTINUE");
    expect(result.reasons).toContain("FILESYSTEM_IDENTITY_CHANGED");
  });

  it("fails closed for an incomplete physical identity pair", () => {
    const result = evaluateEngineeringReconciliation(continuation({ currentFilesystemDeviceId: "disk-1" }));
    expect(result.decision).toBe("PM_DECISION_REQUIRED");
    expect(result.reasons).toContain("FILESYSTEM_IDENTITY_INCOMPLETE");
  });

  it("returns a partial fail-closed result when local repo is unavailable", () => {
    const result = evaluateEngineeringReconciliation(continuation({ localRepository: "UNAVAILABLE" }));
    expect(result.decision).toBe("PM_DECISION_REQUIRED");
    expect(result.reasons).toContain("LOCAL_REPOSITORY_UNAVAILABLE");
  });

  it("fails closed when critical facts are absent", () => {
    expect(evaluateEngineeringReconciliation(continuation({ headLineage: "NOT_PROVEN" })).decision).toBe("PM_DECISION_REQUIRED");
    expect(evaluateEngineeringReconciliation(continuation({ currentGoalId: null })).decision).toBe("PM_DECISION_REQUIRED");
  });

  it("is deterministic and has a verifiable digest", () => {
    const first = evaluateEngineeringReconciliation(continuation());
    const second = evaluateEngineeringReconciliation(continuation());
    expect(second).toEqual(first);
    expect(engineeringReconciliationDigest(first)).toBe(first.contentDigest);
    expect(parseEngineeringReconciliationResult(first)).toEqual(first);
  });
});

describe("engineering evidence applicability", () => {
  it("reuses evidence when every declared dependency matches", () => {
    expect(evaluateEngineeringEvidenceApplicability({ evidence: evidence(), current: current() }).applicability).toBe("REUSABLE");
  });

  it("compares only dependencies declared by the evidence record", () => {
    expect(evaluateEngineeringEvidenceApplicability({
      evidence: { goalVersionId: "goal-version-1", repositoryBindingId: "binding-1", head: headA },
      current: current(),
    }).applicability).toBe("REUSABLE");
  });

  it("marks relevant HEAD changes stale", () => {
    expect(evaluateEngineeringEvidenceApplicability({ evidence: evidence(), current: current({ head: headB }) }).applicability).toBe("STALE");
  });

  it("does not invalidate evidence for an unrelated declared path change", () => {
    const result = evaluateEngineeringEvidenceApplicability({ evidence: evidence({ sourcePaths: ["src/a.ts"] }), current: current({ head: headB, changedPaths: ["docs/readme.md"] }) });
    expect(result.applicability).toBe("REUSABLE");
  });

  it("marks evidence from another environment inapplicable", () => {
    expect(evaluateEngineeringEvidenceApplicability({ evidence: evidence({ environmentId: "env-other" }), current: current() }).applicability).toBe("INAPPLICABLE");
  });

  it("reuses evidence when the physical worktree identity is unchanged", () => {
    expect(evaluateEngineeringEvidenceApplicability({ evidence: evidence(), current: current() }).applicability).toBe("REUSABLE");
  });

  it.each([
    ["device", { filesystemDeviceId: "disk-2" }, "FILESYSTEMDEVICEID_MISMATCH"],
    ["inode", { filesystemInode: "inode-2" }, "FILESYSTEMINODE_MISMATCH"],
  ])("invalidates evidence when the filesystem %s changes", (_label, overrides, reason) => {
    const result = evaluateEngineeringEvidenceApplicability({ evidence: evidence(), current: current(overrides) });
    expect(result.applicability).toBe("INAPPLICABLE");
    expect(result.reasons).toContain(reason);
  });

  it("does not accept a partial physical identity pair", () => {
    const result = evaluateEngineeringEvidenceApplicability({ evidence: evidence({ filesystemDeviceId: undefined }), current: current() });
    expect(result.applicability).toBe("NOT_PROVEN");
    expect(result.reasons).toContain("DEPENDENCY_CORRELATION_INCOMPLETE");
  });

  it("returns NOT_PROVEN when dependency correlation is incomplete", () => {
    expect(evaluateEngineeringEvidenceApplicability({ evidence: { payloadDigest: "unchanged-but-untrusted" } as EngineeringEvidenceDependencies, current: current() }).applicability).toBe("NOT_PROVEN");
    expect(evaluateEngineeringEvidenceApplicability({ evidence: evidence({ authorityRevision: 4 }), current: current({ authorityRevision: undefined }) }).applicability).toBe("NOT_PROVEN");
  });

  it("does not use payloadDigest as a substitute for dependencies", () => {
    const result = evaluateEngineeringEvidenceApplicability({ evidence: { payloadDigest: "a".repeat(64) } as EngineeringEvidenceDependencies, current: current({ head: headB }) });
    expect(result.applicability).toBe("NOT_PROVEN");
  });

  it("marks deterministically expired evidence stale", () => {
    const result = evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", expiresAt: "2026-09-14T11:00:00.000Z" }),
      current: current({ asOf: "2026-09-14T11:00:00.000Z" }),
    });
    expect(result.applicability).toBe("STALE");
    expect(result.reasons).toEqual(["EVIDENCE_EXPIRED"]);
  });

  it("supports a bounded max-age freshness window", () => {
    const fresh = evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", maxAgeMs: 3_600_000 }),
      current: current({ asOf: "2026-09-14T10:59:59.999Z" }),
    });
    expect(fresh.applicability).toBe("REUSABLE");
    const expired = evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", maxAgeMs: 3_600_000 }),
      current: current({ asOf: "2026-09-14T11:00:00.000Z" }),
    });
    expect(expired.applicability).toBe("STALE");
  });

  it("accepts the deterministic clock alias without consulting wall time", () => {
    const result = evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", expiresAt: "2026-09-14T11:00:00.000Z" }),
      current: current({ now: "2026-09-14T10:30:00.000Z" }),
    });
    expect(result.applicability).toBe("REUSABLE");
  });

  it("fails closed when freshness metadata is invalid or incomplete", () => {
    expect(evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "not-a-time", expiresAt: "2026-09-14T11:00:00.000Z" }),
      current: current({ asOf: "2026-09-14T10:30:00.000Z" }),
    }).applicability).toBe("NOT_PROVEN");
    expect(evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", expiresAt: "2026-09-14T11:00:00.000Z" }),
      current: current(),
    }).applicability).toBe("NOT_PROVEN");
    expect(evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", expiresAt: "2026-09-14T11:00:00.000Z" }),
      current: current({ asOf: "not-a-time" }),
    }).reasons).toEqual(["INVALID_AS_OF"]);
    expect(evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", expiresAt: null }),
      current: current({ asOf: "2026-09-14T10:30:00.000Z" }),
    }).applicability).toBe("NOT_PROVEN");
    expect(evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", maxAgeMs: 0 }),
      current: current({ asOf: "2026-09-14T10:30:00.000Z" }),
    }).applicability).toBe("NOT_PROVEN");
    const earlierExplicitExpiry = evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", expiresAt: "2026-09-14T10:30:00.000Z", maxAgeMs: 7_200_000 }),
      current: current({ asOf: "2026-09-14T10:15:00.000Z" }),
    });
    expect(earlierExplicitExpiry.applicability).toBe("REUSABLE");
    const expiredAtEarlierExplicitDeadline = evaluateEngineeringEvidenceApplicability({
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", expiresAt: "2026-09-14T10:30:00.000Z", maxAgeMs: 7_200_000 }),
      current: current({ asOf: "2026-09-14T10:30:00.000Z" }),
    });
    expect(expiredAtEarlierExplicitDeadline.reasons).toEqual(["EVIDENCE_EXPIRED"]);
  });

  it("keeps expiry decisions deterministic and digest-covered", () => {
    const input = {
      evidence: evidence({ observedAt: "2026-09-14T10:00:00.000Z", expiresAt: "2026-09-14T11:00:00.000Z" }),
      current: current({ asOf: "2026-09-14T10:30:00.000Z" }),
    };
    const first = evaluateEngineeringEvidenceApplicability(input);
    const second = evaluateEngineeringEvidenceApplicability(input);
    expect(second).toEqual(first);
    expect(first.contentDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.contentDigest).toBe(engineeringEvidenceApplicabilityDigest(first));
  });
});
