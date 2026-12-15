import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalGoalGitCustodyObservationV1Bytes,
  canonicalGoalGitCustodyObservationV2Bytes,
  parseGoalGitCustodyObservationV1,
  parseGoalGitCustodyObservationV2,
  type GoalGitCustodyObservationV2Facts,
} from "../src/goalGitCustodyObservation.js";
import { createCompleteV2Facts as completeFacts, createV2Envelope as envelope } from "./goalGitCustodyV2Fixture.js";

const v1Fixture = JSON.parse(readFileSync(new URL("../fixtures/goalGitCustodyObservationV1.json", import.meta.url), "utf8")) as {
  payload: Record<string, unknown>;
  canonicalBase64: string;
};
describe("Goal Git custody observation V2", () => {
  it("round trips a complete clean writer inventory and domain-separates canonical bytes", () => {
    const facts = completeFacts();
    const parsed = parseGoalGitCustodyObservationV2(envelope(facts));
    const first = canonicalGoalGitCustodyObservationV2Bytes(parsed.facts);
    const second = canonicalGoalGitCustodyObservationV2Bytes(facts);

    expect(parsed.requestVersion).toBe(2);
    expect(parsed.purpose).toBe("GOAL_GIT_CUSTODY_OBSERVATION_V2");
    expect(parsed.facts.companionInventory.worktrees).toHaveLength(1);
    expect(parsed.facts.statusDigest).not.toBe(parsed.facts.readObservationAnchors.statusDigest);
    expect(parsed.facts.readObservationAnchors.statusDigest).toBe(parsed.facts.companionInventory.worktrees[0]?.rawStatusDigest);
    expect(Buffer.from(first).toString("base64")).toBe(Buffer.from(second).toString("base64"));
    const canonicalText = Buffer.from(first).toString("utf8");
    expect(Buffer.from(first).toString("base64")).not.toBe(v1Fixture.canonicalBase64);
    expect(canonicalText).toContain("/v2/goals/66666666-6666-4666-8666-666666666666/git-custody/observations");
    expect(canonicalText).toContain("POST");
    expect(canonicalText).not.toContain("/private/");
  });

  it("preserves the exact V1 canonical fixture while projecting V1 facts through V2", () => {
    const v1 = parseGoalGitCustodyObservationV1({
      requestVersion: 1,
      purpose: "GOAL_GIT_CUSTODY_OBSERVATION",
      facts: v1Fixture.payload,
      signature: "A".repeat(86),
    });
    expect(Buffer.from(canonicalGoalGitCustodyObservationV1Bytes(v1.facts)).toString("base64")).toBe(v1Fixture.canonicalBase64);
    expect(parseGoalGitCustodyObservationV2(envelope(completeFacts())).facts.goalId).toBe(v1.facts.goalId);
  });

  it("keeps repository and isolated writer identities distinct while binding writer to both observations", () => {
    const facts = completeFacts();
    expect(facts.writerWorktreeIdentity.pathDigest).not.toBe(facts.worktreeIdentity.pathDigest);
    expect(() => parseGoalGitCustodyObservationV2(envelope(facts))).not.toThrow();

    const writerMismatch = completeFacts();
    writerMismatch.writerWorktreeIdentity.device = "44";
    expect(() => parseGoalGitCustodyObservationV2(envelope(writerMismatch))).toThrow(/readObservationAnchors.device_mismatch/u);

    const repositoryMismatch = completeFacts();
    repositoryMismatch.companionInventory.repositoryPathDigest = "f".repeat(64);
    expect(() => parseGoalGitCustodyObservationV2(envelope(repositoryMismatch))).toThrow(/repositoryPathDigest_mismatch/u);

    const conflatedIdentity = completeFacts();
    conflatedIdentity.writerWorktreeIdentity.pathDigest = conflatedIdentity.worktreeIdentity.pathDigest;
    expect(() => parseGoalGitCustodyObservationV2(envelope(conflatedIdentity))).toThrow(/MUST_BE_DISTINCT_FROM_REPOSITORY/u);
  });

  it("binds complete MCP anchors and Companion writer HEAD to the V1 terminal currentHead/status", () => {
    const facts = completeFacts();
    facts.readObservationAnchors.headAnchor = "c".repeat(40);
    expect(() => parseGoalGitCustodyObservationV2(envelope(facts))).toThrow(/terminal_currentHead_mismatch/u);

    const writerHeadMismatch = completeFacts();
    writerHeadMismatch.companionInventory.worktrees[0]!.head = "c".repeat(40);
    expect(() => parseGoalGitCustodyObservationV2(envelope(writerHeadMismatch))).toThrow(/writer_currentHead_mismatch/u);

    const rawStatusMismatch = completeFacts();
    rawStatusMismatch.companionInventory.worktrees[0]!.rawStatusDigest = "8".repeat(64);
    expect(() => parseGoalGitCustodyObservationV2(envelope(rawStatusMismatch))).toThrow(/MCP_COMPANION_raw_status_mismatch/u);
  });

  it("rejects a complete inventory without the exact writer worktree and binding", () => {
    const missingWriter = completeFacts();
    missingWriter.companionInventory.worktrees[0]!.device = "44";
    expect(() => parseGoalGitCustodyObservationV2(envelope(missingWriter))).toThrow(/writer_identity_missing/u);

    const bindingMismatch = completeFacts();
    bindingMismatch.companionInventory.worktrees[0]!.binding!.writerLeaseId = "other-lease";
    expect(() => parseGoalGitCustodyObservationV2(envelope(bindingMismatch))).toThrow(/writer_binding_V1_mismatch/u);
  });

  it("preserves explicit partial and NOT_REQUESTED observations without promoting them", () => {
    const facts = completeFacts();
    facts.readObservationAnchors = {
      ...facts.readObservationAnchors,
      headAnchor: null,
      statusDigest: null,
      observationCoherence: "NOT_PROVEN",
      gitProbeStatus: "NOT_REQUESTED",
      worktreeIdentity: { status: "NOT_PROVEN", pathDigest: null, device: null, inode: null },
    };
    facts.companionInventory = {
      ...facts.companionInventory,
      status: "PARTIAL",
      completeness: "PARTIAL",
      worktrees: [{
        ...facts.companionInventory.worktrees[0]!,
        statusCompleteness: "PARTIAL",
        cleanliness: "UNKNOWN",
        rawStatusDigest: null,
        changedPathDigest: null,
        identityStatus: "PARTIAL",
      }],
    };
    const parsed = parseGoalGitCustodyObservationV2(envelope(facts));
    expect(parsed.facts.readObservationAnchors.gitProbeStatus).toBe("NOT_REQUESTED");
    expect(parsed.facts.companionInventory.completeness).toBe("PARTIAL");
    expect(parsed.facts.companionInventory.worktrees[0]?.rawStatusDigest).toBeNull();
  });

  it("rejects inconsistent complete inventory status and missing raw status digest", () => {
    const statusMismatch = completeFacts();
    statusMismatch.companionInventory.status = "PARTIAL";
    expect(() => parseGoalGitCustodyObservationV2(envelope(statusMismatch))).toThrow(/status_completeness_mismatch/u);

    const missingRawStatus = completeFacts();
    missingRawStatus.companionInventory.worktrees[0]!.rawStatusDigest = null;
    expect(() => parseGoalGitCustodyObservationV2(envelope(missingRawStatus))).toThrow(/COMPLETE_REQUIRES_RAW_STATUS/u);
  });

  it("rejects unknown V2 fields rather than silently dropping binding data", () => {
    const facts = { ...completeFacts(), verified: true } as GoalGitCustodyObservationV2Facts & { verified: boolean };
    expect(() => parseGoalGitCustodyObservationV2(envelope(facts))).toThrow(/v2Facts\.keys/u);

    const complete = completeFacts();
    const absoluteRepositoryPath = {
      ...complete,
      companionInventory: { ...complete.companionInventory, repositoryPath: "/private/PlanLoop" },
    } as unknown as GoalGitCustodyObservationV2Facts;
    expect(() => parseGoalGitCustodyObservationV2(envelope(absoluteRepositoryPath))).toThrow(/companionInventory\.keys/u);

    const absoluteWorktreePath = completeFacts();
    (absoluteWorktreePath.companionInventory.worktrees[0] as unknown as Record<string, unknown>).path = "/private/PlanLoop/.git/worktrees/writer";
    expect(() => parseGoalGitCustodyObservationV2(envelope(absoluteWorktreePath))).toThrow(/worktrees\[0\]\.keys/u);
  });
});
