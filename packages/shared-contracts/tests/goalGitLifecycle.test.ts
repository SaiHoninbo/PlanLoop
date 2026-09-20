import { describe, expect, it } from "vitest";
import {
  assertGoalGitLifecycleCloseout,
  evaluateGitLifecycleIdentity,
  evaluateGoalGitLifecycleReconciliation,
  reconcileGitPathOwnership,
  createGitDurableOrphanRecoveryRecord,
} from "../src/goalGitLifecycle.js";

const head = "a".repeat(40);
const digest = "b".repeat(64);

describe("Goal Git lifecycle contract", () => {
  it("accepts attached and detached identities but never infers a missing branch", () => {
    expect(evaluateGitLifecycleIdentity({
      branchRef: "refs/heads/main",
      detached: false,
      head,
      worktreePathDigest: digest,
      statusDigest: digest,
      observationComplete: true,
    }).state).toBe("ATTACHED");
    expect(evaluateGitLifecycleIdentity({
      branchRef: null,
      detached: true,
      head,
      worktreePathDigest: digest,
      statusDigest: digest,
      observationComplete: true,
    }).state).toBe("DETACHED");
    expect(evaluateGitLifecycleIdentity({
      branchRef: null,
      detached: false,
      head,
      worktreePathDigest: digest,
      statusDigest: digest,
      observationComplete: true,
    }).reason).toBe("BRANCH_MISSING");
    expect(evaluateGitLifecycleIdentity({
      branchRef: null,
      detached: true,
      head,
      worktreePathDigest: digest,
      statusDigest: digest,
      expectedHead: "c".repeat(40),
      observationComplete: true,
    }).reason).toBe("EXPECTED_HEAD_MISMATCH");
  });

  it("classifies unproved paths as orphaned without heuristic ownership", () => {
    const result = reconcileGitPathOwnership({ changedPaths: ["src/a.ts", "dist/a.js"], observationDigest: digest, evidence: [] });
    expect(result.scopeBlocking).toBe(true);
    expect(result.classifications.map(item => item.ownership)).toEqual(["UNKNOWN_ORPHANED", "UNKNOWN_ORPHANED"]);
    expect(result.classifications.every(item => item.provenance === "LOCAL_OBSERVATION_ONLY")).toBe(true);
  });

  it("does not make a detached/null branch a duplicate and accepts durable non-overlapping orphan recovery", () => {
    const result = reconcileGitPathOwnership({
      changedPaths: ["old.txt"],
      observationDigest: digest,
      evidence: [{
        path: "old.txt",
        ownership: "UNKNOWN_ORPHANED",
        overlap: "NON_OVERLAPPING",
        disposition: "DURABLE_ORPHAN_RECOVERY",
        evidenceRef: "custody/readback-1",
        evidenceDigest: digest,
      }],
    });
    expect(result.scopeBlocking).toBe(false);
    const orphan = createGitDurableOrphanRecoveryRecord({
      recoveryId: "orphan-1",
      repositoryIdentity: "repo-1",
      worktreePathDigest: digest,
      head,
      statusDigest: digest,
      changedPathDigest: digest,
      pathManifest: ["old.txt"],
      observedAt: "2026-09-20T00:00:00.000Z",
      recoveryReason: "owner-not-proven",
      previousKnownCustody: null,
      overlap: "NON_OVERLAPPING",
      terminalDisposition: "DURABLE_ORPHAN_RECOVERY",
    });
    expect(orphan.pathManifestDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(orphan.contentDigest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("requires source custody and every dirty classification to be terminal before closeout", () => {
    const blocked = evaluateGoalGitLifecycleReconciliation({
      sourceCustodyClosed: true,
      classifications: [{
        path: "src/a.ts",
        ownership: "CURRENT_GOAL",
        overlap: "NON_OVERLAPPING",
        disposition: "UNRESOLVED",
        evidenceRef: "custody/current",
        evidenceDigest: digest,
        provenance: "AUTHORITATIVE_EVIDENCE",
      }],
    });
    expect(blocked.status).toBe("BLOCKED");
    expect(() => assertGoalGitLifecycleCloseout(blocked)).toThrow(/CLOSEOUT_BLOCKED/u);
    const pass = evaluateGoalGitLifecycleReconciliation({ sourceCustodyClosed: true, classifications: [] });
    expect(pass.status).toBe("PASS");
    expect(() => assertGoalGitLifecycleCloseout(pass)).not.toThrow();
  });
});
