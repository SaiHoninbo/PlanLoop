import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseGoalGitCustodyObservationV1 } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { readGoalGitCustodyObservationReceipt } from "../src/goalGitCustodyObservationService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "66666666-6666-4666-8666-666666666666";
const goalVersionId = "77777777-7777-4777-8777-777777777777";
const repositoryBindingId = "88888888-8888-4888-8888-888888888888";
const repositoryId = "55555555-5555-4555-8555-555555555555";

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`)
    .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function digest(value: unknown): string {
  return createHash("sha256").update(stableSerialize(value)).digest("hex");
}

function signedEnvelope() {
  const fixture = JSON.parse(readFileSync(new URL("../../../packages/shared-contracts/fixtures/goalGitCustodyObservationV1.json", import.meta.url), "utf8")) as { payload: unknown };
  return parseGoalGitCustodyObservationV1({
    requestVersion: 1,
    purpose: "GOAL_GIT_CUSTODY_OBSERVATION",
    facts: fixture.payload,
    signature: "A".repeat(86),
  });
}

describe("Goal Git custody write boundary", () => {
  it("recovers only the exact durable signed observation receipt", async () => {
    const envelope = signedEnvelope();
    const evaluation = { deviceAttestation: envelope };
    const decision = { state: "WORKING" };
    const row = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      custodyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      revision: 4,
      state: "WORKING",
      decisionDigest: digest(decision),
      decision,
      evaluationDigest: digest(evaluation),
      evaluation,
      custody: { organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId },
    };
    const prisma = { goalGitCustodyRevision: { findMany: async () => [row] } };

    await expect(readGoalGitCustodyObservationReceipt(prisma as any, envelope)).resolves.toEqual({
      custodyId: row.custodyId,
      revisionId: row.id,
      revision: row.revision,
      state: row.state,
      decisionDigest: row.decisionDigest,
    });

    const changedFacts = { ...envelope.facts, branch: "release" };
    await expect(readGoalGitCustodyObservationReceipt(prisma as any, { ...envelope, facts: changedFacts }))
      .rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT" });
  });

  it("fails closed on the historical caller-supplied revision route", async () => {
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "workspace_member", userId: null }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/v1/goals/66666666-6666-4666-8666-666666666666/git-custody/revisions",
      payload: { evaluation: { proofs: { pmAcceptance: "VALID", explicitPushAuthority: true } } },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "GOAL_GIT_CUSTODY_SIGNED_OBSERVATION_REQUIRED" });
    await app.close();
  });
});
