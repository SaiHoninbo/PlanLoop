import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalEngineeringWorkStatusObservationV2Bytes,
  canonicalGoalGitCustodyObservationV1Bytes,
  canonicalGoalGitCustodyObservationV2Bytes,
  parseGoalGitCustodyObservationV1,
  parseGoalGitCustodyObservationV2,
} from "@planloop/shared-contracts";
import {
  ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE,
  ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROFILE,
  GOAL_GIT_CUSTODY_OBSERVATION_V1_PROFILE,
  GOAL_GIT_CUSTODY_OBSERVATION_V2_PROFILE,
  verifySignedRepositoryObservationV2,
  type RepositoryObservationV2Facts,
} from "../src/repositoryObservationV2.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  sessionId: "33333333-3333-4333-8333-333333333333",
  deviceId: "44444444-4444-4444-8444-444444444444",
  repositoryId: "55555555-5555-4555-8555-555555555555",
  goalId: "66666666-6666-4666-8666-666666666666",
  goalVersionId: "77777777-7777-4777-8777-777777777777",
  repositoryBindingId: "88888888-8888-4888-8888-888888888888",
};

function observationFacts(): RepositoryObservationV2Facts {
  return {
    ...ids,
    intentId: "intent-observation-v2",
    branch: "main",
    head: "a".repeat(40),
    statusDigest: "b".repeat(64),
    worktreeIdentity: { pathDigest: "c".repeat(64), device: "42", inode: "9001", locationRevision: 7 },
    requestId: "request-observation-v2",
    nonce: "nonce-observation-v2",
    issuedAt: "2026-09-29T00:00:00.000Z",
  };
}

function workStatusPayload(facts: RepositoryObservationV2Facts) {
  return {
    proofVersion: "V2" as const,
    organizationId: facts.organizationId,
    workspaceId: facts.workspaceId,
    sessionId: facts.sessionId,
    deviceId: facts.deviceId,
    intentId: facts.intentId,
    repositoryId: facts.repositoryId,
    goalId: facts.goalId,
    goalVersionId: facts.goalVersionId,
    goalRepoBindingId: facts.repositoryBindingId,
    currentBranch: facts.branch,
    currentHead: facts.head,
    currentStatusDigest: facts.statusDigest,
    worktreeIdentity: facts.worktreeIdentity,
    requestId: facts.requestId,
    nonce: facts.nonce,
    issuedAt: facts.issuedAt,
  };
}

function dependencies(publicKeyPem: string) {
  const consumed: unknown[] = [];
  const deviceStore = {
    getDevice: async () => ({
      id: ids.deviceId,
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      publicKeyPem,
      status: "ACTIVE" as const,
      lastHeartbeatAt: null,
    }),
  } as any;
  const nonceStore = {
    consumeRepositoryObservationNonce: async (input: unknown) => { consumed.push(input); },
  };
  return { consumed, deviceStore, nonceStore };
}

describe("purpose-bound repository observation V2 verifier", () => {
  it("returns verified Work Status facts and records the matching nonce purpose", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const facts = observationFacts();
    const signature = signBytes(null, Buffer.from(canonicalEngineeringWorkStatusObservationV2Bytes(workStatusPayload(facts))), privateKey).toString("base64url");
    const deps = dependencies(publicKey.export({ type: "spki", format: "pem" }).toString());

    const verified = await verifySignedRepositoryObservationV2({
      profile: ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROFILE,
      envelope: { purpose: ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE, facts, signature },
      session: { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId },
      deviceStore: deps.deviceStore,
      nonceStore: deps.nonceStore,
      now: Date.parse(facts.issuedAt),
    });

    expect(verified).toMatchObject({ purpose: ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE, facts, observedAt: facts.issuedAt });
    expect(deps.consumed).toEqual([expect.objectContaining({
      deviceId: ids.deviceId,
      sessionId: ids.sessionId,
      requestId: facts.requestId,
      nonce: facts.nonce,
      purpose: ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE,
    })]);
  });

  it("rejects bytes signed for another purpose before consuming the nonce", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const facts = observationFacts();
    const signature = signBytes(null, Buffer.from("EXECUTION_ADMISSION"), privateKey).toString("base64url");
    const deps = dependencies(publicKey.export({ type: "spki", format: "pem" }).toString());

    await expect(verifySignedRepositoryObservationV2({
      profile: ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROFILE,
      envelope: { purpose: ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE, facts, signature },
      session: { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId },
      deviceStore: deps.deviceStore,
      nonceStore: deps.nonceStore,
      now: Date.parse(facts.issuedAt),
    })).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
    expect(deps.consumed).toHaveLength(0);
  });

  it("does not accept an Admission purpose through the Work Status verifier", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const facts = observationFacts();
    const signature = signBytes(null, Buffer.from(canonicalEngineeringWorkStatusObservationV2Bytes(workStatusPayload(facts))), privateKey).toString("base64url");
    const deps = dependencies(publicKey.export({ type: "spki", format: "pem" }).toString());

    await expect(verifySignedRepositoryObservationV2({
      profile: ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROFILE,
      envelope: { purpose: "EXECUTION_ADMISSION", facts, signature } as any,
      session: { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId },
      deviceStore: deps.deviceStore,
      nonceStore: deps.nonceStore,
      now: Date.parse(facts.issuedAt),
    })).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
    expect(deps.consumed).toHaveLength(0);
  });

  it("verifies Goal Git custody under its own domain and consumes the matching purpose nonce", async () => {
    const fixture = JSON.parse(readFileSync(new URL("../../../packages/shared-contracts/fixtures/goalGitCustodyObservationV1.json", import.meta.url), "utf8")) as { payload: unknown };
    const parsed = parseGoalGitCustodyObservationV1({
      requestVersion: 1,
      purpose: "GOAL_GIT_CUSTODY_OBSERVATION",
      facts: fixture.payload,
      signature: "A".repeat(86),
    });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const signature = signBytes(null, Buffer.from(canonicalGoalGitCustodyObservationV1Bytes(parsed.facts)), privateKey).toString("base64url");
    const deps = dependencies(publicKey.export({ type: "spki", format: "pem" }).toString());

    const verified = await verifySignedRepositoryObservationV2({
      profile: GOAL_GIT_CUSTODY_OBSERVATION_V1_PROFILE,
      envelope: { ...parsed, signature },
      session: { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId },
      deviceStore: deps.deviceStore,
      nonceStore: deps.nonceStore,
      now: Date.parse(parsed.facts.issuedAt),
    });

    expect(verified).toMatchObject({ purpose: "GOAL_GIT_CUSTODY_OBSERVATION", facts: parsed.facts });
    expect(deps.consumed).toEqual([expect.objectContaining({
      deviceId: ids.deviceId,
      sessionId: ids.sessionId,
      requestId: parsed.facts.requestId,
      nonce: parsed.facts.nonce,
      purpose: "GOAL_GIT_CUSTODY_OBSERVATION",
    })]);
  });

  it("verifies V2 custody under its separate canonical purpose", async () => {
    const fixture = JSON.parse(readFileSync(new URL("../../../packages/shared-contracts/fixtures/goalGitCustodyObservationV1.json", import.meta.url), "utf8")) as { payload: unknown };
    const v1 = parseGoalGitCustodyObservationV1({
      requestVersion: 1,
      purpose: "GOAL_GIT_CUSTODY_OBSERVATION",
      facts: fixture.payload,
      signature: "A".repeat(86),
    }).facts;
    const writerWorktreeIdentity = { pathDigest: "a".repeat(64), device: "42", inode: "9001" };
    const binding = {
      repositoryBindingId: v1.repositoryBindingId,
      goalId: v1.goalId,
      goalVersionId: v1.goalVersionId,
      custodyRevision: v1.custodyRevision,
      writerLeaseId: v1.writerLeaseId,
      writerEpoch: 3,
      writerFencingToken: 7,
      authorityDigest: "d".repeat(64),
    };
    const worktree = {
      head: v1.head,
      branchRef: v1.branch,
      detached: false,
      bare: false,
      locked: false,
      prunable: false,
      statusCompleteness: "COMPLETE",
      cleanliness: "CLEAN",
      stagedPaths: [],
      unstagedPaths: [],
      untrackedPaths: [],
      changedPaths: [],
      changedPathDigest: "c".repeat(64),
      owner: "CURRENT_GOAL",
      bindingStatus: "MATCHED",
      goalId: v1.goalId,
      goalState: "ACTIVE",
      writerCustody: "ACTIVE",
      overlap: "NONE",
      retirement: "NOT_APPLICABLE",
      canonicalPathDigest: writerWorktreeIdentity.pathDigest,
      device: writerWorktreeIdentity.device,
      inode: writerWorktreeIdentity.inode,
      rawStatusDigest: v1.statusDigest,
      identityStatus: "PROVEN",
      binding,
    };
    const parsed = parseGoalGitCustodyObservationV2({
      requestVersion: 2,
      purpose: "GOAL_GIT_CUSTODY_OBSERVATION_V2",
      facts: {
        ...v1,
        writerWorktreeIdentity,
        readObservationAnchors: {
          observedAt: v1.issuedAt,
          headAnchor: v1.head,
          statusDigest: v1.statusDigest,
          observationId: v1.requestId,
          observationCoherence: "COHERENT",
          gitProbeStatus: "COMPLETE",
          worktreeIdentity: { status: "PROVEN", ...writerWorktreeIdentity },
        },
        companionInventory: {
          contractVersion: 2,
          repositoryPathDigest: v1.worktreeIdentity.pathDigest,
          observedAt: v1.issuedAt,
          status: "PASS",
          completeness: "COMPLETE",
          worktrees: [worktree],
        },
      },
      signature: "A".repeat(86),
    });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const signature = signBytes(null, Buffer.from(canonicalGoalGitCustodyObservationV2Bytes(parsed.facts)), privateKey).toString("base64url");
    const deps = dependencies(publicKey.export({ type: "spki", format: "pem" }).toString());

    const verified = await verifySignedRepositoryObservationV2({
      profile: GOAL_GIT_CUSTODY_OBSERVATION_V2_PROFILE,
      envelope: { ...parsed, signature },
      session: { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId },
      deviceStore: deps.deviceStore,
      nonceStore: deps.nonceStore,
      now: Date.parse(parsed.facts.issuedAt),
    });

    expect(verified).toMatchObject({ purpose: "GOAL_GIT_CUSTODY_OBSERVATION_V2", facts: parsed.facts });
    expect(deps.consumed).toEqual([expect.objectContaining({
      deviceId: ids.deviceId,
      sessionId: ids.sessionId,
      requestId: parsed.facts.requestId,
      nonce: parsed.facts.nonce,
      purpose: "GOAL_GIT_CUSTODY_OBSERVATION_V2",
    })]);

    const v1PathSignature = signBytes(null, Buffer.from(canonicalGoalGitCustodyObservationV1Bytes(v1)), privateKey).toString("base64url");
    const crossPathDeps = dependencies(publicKey.export({ type: "spki", format: "pem" }).toString());
    await expect(verifySignedRepositoryObservationV2({
      profile: GOAL_GIT_CUSTODY_OBSERVATION_V2_PROFILE,
      envelope: { ...parsed, signature: v1PathSignature },
      session: { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId },
      deviceStore: crossPathDeps.deviceStore,
      nonceStore: crossPathDeps.nonceStore,
      now: Date.parse(parsed.facts.issuedAt),
    })).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
    expect(crossPathDeps.consumed).toHaveLength(0);
  });
});
