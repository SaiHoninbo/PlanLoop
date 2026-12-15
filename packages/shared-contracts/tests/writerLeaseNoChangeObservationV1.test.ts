import { describe, expect, it } from "vitest";
import {
  canonicalWriterLeaseNoChangeObservationV1Bytes,
  parseWriterLeaseNoChangeObservationV1,
  writerLeaseNoChangeObservationStatusDigest,
  writerLeaseNoChangePathDigest,
  writerLeaseNoChangeTerminalWorkspaceObservationDigest,
  type WriterLeaseNoChangeObservationV1Facts,
} from "../src/writerLeaseNoChangeObservationV1.js";

const hash = (value: string) => value.repeat(64).slice(0, 64);
const emptyChangedPathsDigest = writerLeaseNoChangePathDigest("changedPaths", []);
const terminalWorkspaceObservation = {
  branchRef: "refs/heads/codex/no-change",
  worktreeStatusDigest: "b".repeat(64),
  worktreeState: "CLEAN" as const,
  indexState: "EMPTY" as const,
  currentHead: "a".repeat(40),
  workspaceIdentity: { pathDigest: "f".repeat(64), device: "1", inode: "42" },
};

function facts(): WriterLeaseNoChangeObservationV1Facts {
  const sourceStatus = {
    policyVersion: "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1" as const,
    gitStatusOutputDigest: hash("a"),
    indexState: "EMPTY" as const,
    worktreeState: "CLEAN" as const,
    changedPaths: [] as string[],
    changedPathsDigest: emptyChangedPathsDigest,
    generatedMetadataPaths: [] as string[],
    generatedMetadataPathsDigest: writerLeaseNoChangePathDigest("generatedMetadataPaths", []),
    untrackedState: "NONE" as const,
    untrackedPaths: [] as string[],
    untrackedPathsDigest: writerLeaseNoChangePathDigest("untrackedPaths", []),
    ignoredPaths: [] as string[],
    ignoredPathsDigest: writerLeaseNoChangePathDigest("ignoredPaths", []),
    submoduleState: "CLEAN" as const,
    submoduleStatusDigest: hash("b"),
  };
  return {
    organizationId: "00000000-0000-4000-8000-000000000001",
    workspaceId: "00000000-0000-4000-8000-000000000002",
    sessionId: "00000000-0000-4000-8000-000000000003",
    deviceId: "00000000-0000-4000-8000-000000000004",
    intentId: "intent-1",
    repositoryId: "00000000-0000-4000-8000-000000000005",
    goalId: "00000000-0000-4000-8000-000000000006",
    goalVersionId: "00000000-0000-4000-8000-000000000007",
    repositoryBindingId: "00000000-0000-4000-8000-000000000008",
    branch: "refs/heads/codex/no-change",
    head: "a".repeat(40),
    statusDigest: writerLeaseNoChangeObservationStatusDigest(sourceStatus),
    worktreeIdentity: {
      pathDigest: hash("c"),
      device: "1",
      inode: "42",
      locationRevision: 1,
    },
    requestId: "no-change-request-1",
    nonce: "nonce_0123456789",
    issuedAt: "2026-11-04T01:00:00.000Z",
    engineeringExecutionJobId: "00000000-0000-4000-8000-000000000009",
    executionRunId: "00000000-0000-4000-8000-000000000010",
    writerLeaseId: "writer-lease-1",
    writerEpoch: 3,
    writerFencingToken: 5,
    writerLeaseDigest: hash("d"),
    expectedHead: "a".repeat(40),
    terminalProofDigest: hash("e"),
    terminalStatus: "completed",
    terminalChangedPathsDigest: emptyChangedPathsDigest,
    terminalWorkspaceObservationDigest: writerLeaseNoChangeTerminalWorkspaceObservationDigest(terminalWorkspaceObservation),
    sourceStatus,
  };
}

function envelope(factsValue = facts()) {
  return {
    requestVersion: 1,
    purpose: "WRITER_LEASE_NO_CHANGE_OBSERVATION",
    facts: factsValue,
    signature: "A".repeat(86),
  };
}

describe("Writer Lease No-change Observation V1", () => {
  it("parses a fresh, candidate-free, clean-source observation", () => {
    const parsed = parseWriterLeaseNoChangeObservationV1(envelope());
    expect(parsed.facts.terminalStatus).toBe("completed");
    expect(parsed.facts.sourceStatus.changedPaths).toEqual([]);
    expect(parsed.facts.sourceStatus.untrackedPaths).toEqual([]);
    expect(parsed.facts.sourceStatus.ignoredPaths).toEqual([]);
    expect(parsed.facts).not.toHaveProperty("candidateContentDigest");
    expect(new TextDecoder().decode(canonicalWriterLeaseNoChangeObservationV1Bytes(parsed.facts)))
      .toContain("PLANLOOP_WRITER_LEASE_NO_CHANGE_OBSERVATION_V1");
  });

  it("binds the independent purpose, Goal route, source policy, and empty-path digest", () => {
    const bytes = new TextDecoder().decode(canonicalWriterLeaseNoChangeObservationV1Bytes(facts()));
    expect(bytes).toContain("WRITER_LEASE_NO_CHANGE_OBSERVATION");
    expect(bytes).toContain("/v1/goals/00000000-0000-4000-8000-000000000006/writer-lease/no-change-closures");
    expect(bytes).toContain("PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1");
    expect(emptyChangedPathsDigest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("records AppleDouble sidecars as generated metadata without treating them as untracked source", () => {
    const value = facts();
    const paths = ["Sources/._Main.swift"];
    value.sourceStatus = {
      ...value.sourceStatus,
      generatedMetadataPaths: paths,
      generatedMetadataPathsDigest: writerLeaseNoChangePathDigest("generatedMetadataPaths", paths),
    };
    value.statusDigest = writerLeaseNoChangeObservationStatusDigest(value.sourceStatus);
    const parsed = parseWriterLeaseNoChangeObservationV1(envelope(value));
    expect(parsed.facts.sourceStatus.generatedMetadataPaths).toEqual(paths);
    expect(parsed.facts.sourceStatus.untrackedPaths).toEqual([]);
    expect(parsed.facts.sourceStatus.worktreeState).toBe("CLEAN");
  });

  it("does not allow arbitrary files to be labeled as generated metadata", () => {
    const value = facts();
    const paths = ["Sources/generated.swift"];
    value.sourceStatus = {
      ...value.sourceStatus,
      generatedMetadataPaths: paths,
      generatedMetadataPathsDigest: writerLeaseNoChangePathDigest("generatedMetadataPaths", paths),
    };
    value.statusDigest = writerLeaseNoChangeObservationStatusDigest(value.sourceStatus);
    expect(() => parseWriterLeaseNoChangeObservationV1(envelope(value))).toThrow(/generatedMetadataPaths\.kind/u);
  });

  it("rejects candidate identities and source changes", () => {
    expect(() => parseWriterLeaseNoChangeObservationV1({
      ...envelope(),
      facts: { ...facts(), candidateContentDigest: hash("f") },
    })).toThrow(/facts\.keys/u);

    const changed = facts();
    const changedPaths = ["Sources/Changed.swift"];
    changed.sourceStatus = {
      ...changed.sourceStatus,
      changedPaths,
      changedPathsDigest: writerLeaseNoChangePathDigest("changedPaths", changedPaths),
    };
    changed.terminalChangedPathsDigest = changed.sourceStatus.changedPathsDigest;
    changed.statusDigest = writerLeaseNoChangeObservationStatusDigest(changed.sourceStatus);
    expect(() => parseWriterLeaseNoChangeObservationV1(envelope(changed))).toThrow(/no_change_claim_mismatch/u);
  });

  it("binds a clean managed-worktree identity to the terminal Job", () => {
    const value = facts();
    expect(value.terminalWorkspaceObservationDigest).toBe(writerLeaseNoChangeTerminalWorkspaceObservationDigest(terminalWorkspaceObservation));
    expect(() => writerLeaseNoChangeTerminalWorkspaceObservationDigest({
      ...terminalWorkspaceObservation,
      worktreeState: "DIRTY",
    })).toThrow(/terminalWorkspaceObservation\.worktreeState/u);
    expect(() => writerLeaseNoChangeTerminalWorkspaceObservationDigest({
      ...terminalWorkspaceObservation,
      workspaceIdentity: { ...terminalWorkspaceObservation.workspaceIdentity, pathDigest: "bad" },
    })).toThrow(/terminalWorkspaceObservation\.workspaceIdentity\.pathDigest/u);
  });

  it("rejects incomplete or dirty index, worktree, untracked, ignored, and submodule evidence", () => {
    const dirty = facts();
    dirty.sourceStatus = { ...dirty.sourceStatus, indexState: "UNKNOWN" };
    dirty.statusDigest = writerLeaseNoChangeObservationStatusDigest(dirty.sourceStatus);
    expect(() => parseWriterLeaseNoChangeObservationV1(envelope(dirty))).toThrow(/no_change_claim_mismatch/u);

    const untracked = facts();
    const paths = ["Sources/New.swift"];
    untracked.sourceStatus = {
      ...untracked.sourceStatus,
      untrackedState: "PRESENT",
      untrackedPaths: paths,
      untrackedPathsDigest: writerLeaseNoChangePathDigest("untrackedPaths", paths),
    };
    untracked.statusDigest = writerLeaseNoChangeObservationStatusDigest(untracked.sourceStatus);
    expect(() => parseWriterLeaseNoChangeObservationV1(envelope(untracked))).toThrow(/no_change_claim_mismatch/u);

    const statusTamper = facts();
    statusTamper.statusDigest = hash("9");
    expect(() => parseWriterLeaseNoChangeObservationV1(envelope(statusTamper))).toThrow(/no_change_claim_mismatch/u);
  });
});
