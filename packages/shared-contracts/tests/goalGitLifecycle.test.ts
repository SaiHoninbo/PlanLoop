import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/goalBinding.js";
import {
  assertGoalGitLifecycleCloseout,
  evaluateGitLifecycleIdentity,
  evaluateGoalGitLifecycleReconciliation,
  parseGoalGitLifecycleReconciliation,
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
    const empty = evaluateGoalGitLifecycleReconciliation({ sourceCustodyClosed: true, classifications: [] });
    expect(empty.status).toBe("BLOCKED");
    expect(empty.sourceCustodyClosed).toBe(false);
    expect(empty.reasons).toContain("SOURCE_OBSERVATION_NOT_PROVEN");
    expect(() => assertGoalGitLifecycleCloseout(empty)).toThrow(/CLOSEOUT_BLOCKED/u);

    const local = evaluateGoalGitLifecycleReconciliation({
      sourceCustodyClosed: true,
      classifications: [{
        path: "src/a.ts", ownership: "CURRENT_GOAL", overlap: "NON_OVERLAPPING",
        disposition: "COMMITTED", evidenceRef: "local/observation",
        evidenceDigest: digest, provenance: "LOCAL_OBSERVATION_ONLY",
      }],
    });
    expect(local.status).toBe("BLOCKED");
    expect(() => assertGoalGitLifecycleCloseout(local)).toThrow(/CLOSEOUT_BLOCKED/u);

    // Historical V1 PASS remains readable but cannot authorize a new closeout.
    const { contentDigest: _oldDigest, ...summary } = empty;
    const historical = { ...summary, status: "PASS" as const, sourceCustodyClosed: true, reasons: [] };
    const contentDigest = createHash("sha256").update(canonicalJson(historical)).digest("hex");
    const parsed = parseGoalGitLifecycleReconciliation({ ...historical, contentDigest });
    expect(parsed.status).toBe("PASS");
    expect(() => assertGoalGitLifecycleCloseout(parsed)).toThrow(/SOURCE_OBSERVATION_NOT_PROVEN/u);
  });

  it("does not report unresolved path count as bytes without per-path size evidence", () => {
    const result = evaluateGoalGitLifecycleReconciliation({
      sourceCustodyClosed: true,
      classifications: ["src/a.ts", "src/b.ts"].map(path => ({
        path,
        ownership: "CURRENT_GOAL" as const,
        overlap: "NON_OVERLAPPING" as const,
        disposition: "UNRESOLVED" as const,
        evidenceRef: "custody/current",
        evidenceDigest: digest,
        provenance: "LOCAL_OBSERVATION_ONLY" as const,
      })),
    });

    expect(result.currentGoalUnresolvedDirty).toBe(2);
    expect(result.currentGoalUncommittedBytes).toBeNull();
    expect(parseGoalGitLifecycleReconciliation(result).currentGoalUncommittedBytes).toBeNull();
    expect(() => parseGoalGitLifecycleReconciliation({ ...result, currentGoalUncommittedBytes: 2 })).toThrow(/NOT_PROVEN_UNTIL_SIZE_EVIDENCE/u);
  });
});
