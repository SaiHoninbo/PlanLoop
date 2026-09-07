import test from "node:test";
import assert from "node:assert/strict";
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import {
  ENGINEERING_INTENT_KIND,
  ENGINEERING_INTENT_VERSION,
  PM_OPERATING_CONTRACT,
  engineeringIntentDigest,
  parseEngineeringIntent,
  pmOperatingContractDigest,
} from "@planloop/shared-contracts";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const criterion = {
  criterionId: "criterion-1",
  description: "The PM bootstrap is deterministic.",
  required: true,
  verification: {
    verifierId: "planloop.verifier",
    verifierVersion: "1",
    verifierPolicyVersion: "1",
    typedParameters: { mode: "bounded" },
    expectedResult: { outcome: "PASS" },
    freeFormCommand: false,
  },
};

const intent = parseEngineeringIntent({
  kind: ENGINEERING_INTENT_KIND,
  version: ENGINEERING_INTENT_VERSION,
  intentId: "intent-bootstrap-client-1",
  state: "NEEDS_ENGINEERING_READBACK",
  originalHumanIntentReference: "human-request-1",
  problem: "The PM must recover intent without chat memory.",
  desiredOutcome: "A bounded Cloud PM bootstrap exists.",
  currentReality: "The contract is local-only.",
  targetCapability: "Cloud-authoritative intent readback.",
  engineeringDelta: "Persist typed revisions and expose a PM projection.",
  nonGoals: ["execution"],
  acceptance: [criterion],
  assumptions: [],
  unresolvedMaterialDecisions: [],
  engineeringQuestions: [{ questionId: "question-1", question: "Which repository boundary owns this?" }],
  revisionIdentity: { revisionId: "revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
});

const bootstrap = {
  kind: "planloop.engineering-intent-pm-bootstrap" as const,
  version: 1 as const,
  operatingContract: {
    id: "ENGINEERING_INTENT_AND_PM_OPERATING_CONTRACT_V1" as const,
    version: 1 as const,
    digest: pmOperatingContractDigest(),
    contract: PM_OPERATING_CONTRACT,
  },
  identity: { role: "WEB_GPT_PM" as const },
  intent: {
    id: intent.intentId,
    revision: 1,
    revisionId: intent.revisionIdentity.revisionId,
    state: intent.state,
    payloadDigest: engineeringIntentDigest(intent),
    payload: intent,
  },
  goal: { id: null, authority: "NOT_PROVEN" as const, relationship: "NONE" as const },
  baton: { owner: "CODEX_READONLY" as const, state: intent.state },
  nextAction: "REQUEST_ENGINEERING_READBACK" as const,
  responsibility: PM_OPERATING_CONTRACT.responsibilities,
  unresolved: { engineeringQuestions: intent.engineeringQuestions, materialDecisions: intent.unresolvedMaterialDecisions },
  provenance: { intent: "CLOUD_AUTHORITATIVE" as const, goal: "NOT_PROVEN" as const },
  authority: { executionAuthorized: false as const },
};

test("HttpControlPlaneClient reads a strict Cloud PM bootstrap", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (url, init) => {
    seenUrl = String(url);
    seenInit = init;
    return response(bootstrap);
  });

  const result = await client.getPmBootstrap!("capability-token-1234567890", intent.intentId, "workspace-1");
  assert.equal(result.intent.state, "NEEDS_ENGINEERING_READBACK");
  assert.equal(result.authority.executionAuthorized, false);
  assert.equal(seenUrl, `https://cloud.example/v1/control-capabilities/pm/bootstrap?intentId=${encodeURIComponent(intent.intentId)}&workspaceId=workspace-1`);
  assert.deepEqual(seenInit?.headers, { authorization: "Bearer capability-token-1234567890" });
  assert.equal(seenInit?.method, "GET");
  assert.equal(seenInit?.redirect, "error");
});

test("HttpControlPlaneClient reads pre-Goal PM bootstrap with the Cloudflare assertion path", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (url, init) => {
    seenUrl = String(url);
    seenInit = init;
    return response(bootstrap);
  });
  const result = await client.getPmBootstrapFromAccessAssertion!("header.payload.signature", intent.intentId, "workspace-1");
  assert.equal(result.intent.id, intent.intentId);
  assert.equal(seenUrl, `https://cloud.example/v1/pm/bootstrap?intentId=${encodeURIComponent(intent.intentId)}&workspaceId=workspace-1`);
  assert.deepEqual(seenInit?.headers, { "cf-access-jwt-assertion": "header.payload.signature" });
});

test("HttpControlPlaneClient fails closed on malformed Cloud PM bootstrap", async () => {
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async () => response({ ...bootstrap, authority: { executionAuthorized: true } }));
  await assert.rejects(
    () => client.getPmBootstrap!("capability-token-1234567890", intent.intentId, "workspace-1"),
    (error: unknown) => error instanceof Error && error.message === "Cloud PM bootstrap response is invalid.",
  );
});
