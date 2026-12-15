import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/goalBinding.js";
import {
  assertGoalGitLifecycleCloseout,
  assertGoalGitLifecycleCloseoutV2,
  evaluateGitLifecycleIdentity,
  evaluateGoalGitLifecycleReconciliation,
  evaluateGoalGitLifecycleReconciliationV2,
  goalGitLifecycleReconciliationV2MatchesObservation,
  parseGoalGitLifecycleReconciliation,
  reconcileGitPathOwnership,
  createGitDurableOrphanRecoveryRecord,
} from "../src/goalGitLifecycle.js";
import { createCompleteV2Facts, createV2Envelope } from "./goalGitCustodyV2Fixture.js";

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
    expect(pass.status).toBe("BLOCKED");
    expect(pass.sourceCustodyClosed).toBe(false);
    expect(pass.reasons).toContain("SOURCE_OBSERVATION_NOT_PROVEN");
    expect(parseGoalGitLifecycleReconciliation(pass)).toEqual(pass);
    expect(() => assertGoalGitLifecycleCloseout(pass)).toThrow(/CLOSEOUT_BLOCKED/u);

    const { contentDigest: _oldDigest, ...summary } = pass;
    const historical = { ...summary, status: "PASS" as const, sourceCustodyClosed: true, reasons: [] };
    const contentDigest = createHash("sha256").update(canonicalJson(historical)).digest("hex");
    const parsedHistorical = parseGoalGitLifecycleReconciliation({ ...historical, contentDigest });
    expect(parsedHistorical.status).toBe("PASS");
    expect(() => assertGoalGitLifecycleCloseout(parsedHistorical)).toThrow(/V1_OBSERVATION_BINDING_NOT_PROVEN/u);
  });

  it("allows an empty classification set only for a complete, fresh, clean V2 observation", () => {
    const deviceAttestation = createV2Envelope(createCompleteV2Facts());
    const result = evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation, classifications: [] });

    expect(result.status).toBe("PASS");
    expect(result.sourceCustodyClosed).toBe(true);
    expect(result.currentGoalUncommittedBytes).toBeNull();
    expect(goalGitLifecycleReconciliationV2MatchesObservation(result, deviceAttestation)).toBe(true);
    expect(() => assertGoalGitLifecycleCloseoutV2(result, deviceAttestation)).not.toThrow();
  });

  it("blocks a dirty inventory when classifications are empty", () => {
    const facts = createCompleteV2Facts();
    facts.companionInventory.worktrees[0]!.cleanliness = "DIRTY";
    facts.companionInventory.worktrees[0]!.stagedPaths = ["src/a.ts"];
    const deviceAttestation = createV2Envelope(facts);
    const result = evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation, classifications: [] });

    expect(result.status).toBe("BLOCKED");
    expect(result.reasons).toContain("EMPTY_CLASSIFICATIONS_WITH_DIRTY_INVENTORY");
    expect(() => assertGoalGitLifecycleCloseoutV2(result, deviceAttestation)).toThrow(/CLOSEOUT_BLOCKED/u);
  });

  it.each([
    ["partial MCP read", "PARTIAL", "FAILED"],
    ["timed out MCP read", "PARTIAL", "TIMED_OUT"],
    ["not-requested MCP read", "PARTIAL", "NOT_REQUESTED"],
  ] as const)("blocks %s even when no path is listed", (_label, coherence, probeStatus) => {
    const facts = createCompleteV2Facts();
    facts.readObservationAnchors = {
      ...facts.readObservationAnchors,
      observationCoherence: coherence,
      gitProbeStatus: probeStatus,
    };
    const deviceAttestation = createV2Envelope(facts);
    const result = evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation, classifications: [] });

    expect(result.status).toBe("BLOCKED");
    expect(result.sourceCustodyClosed).toBe(false);
    expect(result.reasons).toContain("SOURCE_OBSERVATION_NOT_COMPLETE");
  });

  it("blocks stale and future V2 observation timestamps", () => {
    const staleFacts = createCompleteV2Facts();
    const stale = new Date(Date.now() - 6 * 60 * 1_000).toISOString();
    staleFacts.issuedAt = stale;
    staleFacts.readObservationAnchors.observedAt = stale;
    staleFacts.companionInventory.observedAt = stale;
    const staleEnvelope = createV2Envelope(staleFacts);
    expect(evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation: staleEnvelope, classifications: [] }).reasons)
      .toContain("SOURCE_OBSERVATION_NOT_FRESH");

    const futureFacts = createCompleteV2Facts();
    const future = new Date(Date.now() + 60_000).toISOString();
    futureFacts.issuedAt = future;
    futureFacts.readObservationAnchors.observedAt = future;
    futureFacts.companionInventory.observedAt = future;
    const futureEnvelope = createV2Envelope(futureFacts);
    expect(evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation: futureEnvelope, classifications: [] }).reasons)
      .toContain("SOURCE_OBSERVATION_NOT_FRESH");
  });

  it("blocks terminal dispositions based only on local observation", () => {
    const facts = createCompleteV2Facts();
    const deviceAttestation = createV2Envelope(facts);
    const result = evaluateGoalGitLifecycleReconciliationV2({
      deviceAttestation,
      classifications: [{
        path: "src/local-only.ts",
        ownership: "UNRELATED_PROVEN",
        overlap: "NON_OVERLAPPING",
        disposition: "EXPLICITLY_DISPOSITIONED",
        evidenceRef: "local-observation:current",
        evidenceDigest: digest,
        provenance: "LOCAL_OBSERVATION_ONLY",
      }],
    });

    expect(result.status).toBe("BLOCKED");
    expect(result.reasons).toContain("PATH_DISPOSITION_NOT_AUTHORITATIVE");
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

  it("does not accept terminal path dispositions without authoritative evidence", () => {
    const result = evaluateGoalGitLifecycleReconciliation({
      sourceCustodyClosed: true,
      classifications: [{
        path: "src/a.ts",
        ownership: "CURRENT_GOAL",
        overlap: "NON_OVERLAPPING",
        disposition: "COMMITTED",
        evidenceRef: "local-observation:current",
        evidenceDigest: digest,
        provenance: "LOCAL_OBSERVATION_ONLY",
      }],
    });

    expect(result.status).toBe("BLOCKED");
    expect(result.reasons).toContain("PATH_DISPOSITION_NOT_AUTHORITATIVE");
  });
});
