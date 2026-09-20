import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { engineeringIntentDigest } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { createEngineeringIntent } from "../src/engineeringIntentService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const secret = createSecretKey(Buffer.from("engineering-intent-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "provider-engineering-intent",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};
const cloudflareProvider: ProviderCandidate = {
  ...provider,
  id: "provider-cloudflare-pm",
  normalizedIssuer: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/cloud-client",
};

async function token(): Promise<string> {
  return new SignJWT({ sub: actorUserId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(provider.normalizedIssuer)
    .setAudience(provider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

async function cloudflareAssertion(): Promise<string> {
  return new SignJWT({ sub: actorUserId, type: "app" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(cloudflareProvider.normalizedIssuer)
    .setAudience(cloudflareProvider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function persistence() {
  const state: any = { heads: new Map<string, any>(), revisions: new Map<string, any>(), decisions: new Map<string, any>(), audits: [] as any[], goals: new Map<string, any>() };
  const tx: any = {
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    engineeringIntent: { findUnique: async ({ where }: any) => state.heads.get(where.id) ?? null, create: async ({ data }: any) => { state.heads.set(data.id, { ...data }); return data; }, update: async ({ where, data }: any) => Object.assign(state.heads.get(where.id), data) },
    engineeringIntentRevision: { findUnique: async ({ where }: any) => state.revisions.get(`${where.intentId_revisionNumber.intentId}:${where.intentId_revisionNumber.revisionNumber}`) ?? null, create: async ({ data }: any) => { state.revisions.set(`${data.intentId}:${data.revisionNumber}`, { ...data }); return data; } },
    engineeringProposalDecision: { findFirst: async ({ where }: any) => [...state.decisions.values()].find((row: any) => row.intentId === where.intentId && row.intentRevision === where.intentRevision) ?? null, create: async ({ data }: any) => { state.decisions.set(data.id, { ...data }); return data; } },
    goal: { findUnique: async ({ where }: any) => state.goals.get(where.id) ?? null },
    auditEvent: { findUnique: async ({ where }: any) => state.audits.find((row: any) => row.id === where.id) ?? null, create: async ({ data }: any) => { state.audits.push(data); return data; } },
  };
  return { state, $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
}

function draftPayload() {
  return {
    kind: "planloop.engineering-intent",
    version: 1,
    intentId: "intent-api-1",
    state: "INTENT_DRAFT",
    originalHumanIntentReference: "human-request-api-1",
    problem: "A new PM session needs durable context.",
    desiredOutcome: "The PM can resume from Cloud state.",
    currentReality: "Only local contract state exists.",
    targetCapability: "Cloud PM bootstrap.",
    engineeringDelta: "Persist current intent and revision history.",
    nonGoals: ["execution"],
    acceptance: [],
    assumptions: [],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: { revisionId: "revision-api-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
  };
}

describe("Engineering Intent Cloud API", () => {
  it("authenticates create and PM bootstrap readback without granting execution", async () => {
    const persistenceStore = persistence();
    let role: "workspace_member" | "workspace_owner" = "workspace_member";
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider, cloudflareProvider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      resolveMembership: async () => ({ membershipActive: true, role, membershipId: "membership-1", userId: actorUserId }),
    });
    const authorization = `Bearer ${await token()}`;
    const payload = draftPayload();
    const created = await app.inject({ method: "POST", url: "/v1/engineering-intents", headers: { authorization }, payload: { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) } });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ authority: "CLOUD_AUTHORITATIVE", intent: { id: "intent-api-1", revision: 1, state: "INTENT_DRAFT" } });
    persistenceStore.state.audits.push({ id: "api-evidence", organizationId, resourceId: "intent-api-1", action: "ENGINEERING_EVIDENCE_RECORDED" });
    const decisionPayload = {
      organizationId, workspaceId, expectedCurrentRevision: 1, proposalDigest: engineeringIntentDigest(payload as any),
      proposalDecision: { baseRevision: 1, frozenScopeDigest: "a".repeat(64), incomingSemanticIdentityDigest: "b".repeat(64), requestedDisposition: "REQUIRED_CHANGE", promotionBasis: "NEW_EVIDENCE", evidenceReferences: ["api-evidence"], materiality: "MATERIAL" },
    };
    // Intent creation is member-authorized, but a material proposal decision
    // must remain reserved to the workspace owner/admin authority.
    const memberDecision = await app.inject({ method: "POST", url: "/v1/engineering-intents/intent-api-1/proposal-decisions", headers: { authorization }, payload: decisionPayload });
    expect(memberDecision.statusCode).toBe(403);
    expect(memberDecision.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
    role = "workspace_owner";
    const decision = await app.inject({ method: "POST", url: "/v1/engineering-intents/intent-api-1/proposal-decisions", headers: { authorization }, payload: decisionPayload });
    expect(decision.statusCode).toBe(201);
    expect(decision.json()).toMatchObject({ disposition: "PROMOTE_REQUIRED_CHANGE", intentId: "intent-api-1", intentRevision: 2 });
    const bootstrap = await app.inject({ method: "GET", url: "/v1/pm/bootstrap?intentId=intent-api-1&workspaceId=" + workspaceId, headers: { authorization } });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json()).toMatchObject({ identity: { role: "WEB_GPT_PM" }, intent: { id: "intent-api-1", state: "INTENT_DRAFT" }, authority: { executionAuthorized: false }, nextAction: "CONTINUE_DRAFT" });
    const cloudflareReadback = await app.inject({ method: "GET", url: "/v1/pm/bootstrap?intentId=intent-api-1&workspaceId=" + workspaceId, headers: { "cf-access-jwt-assertion": await cloudflareAssertion() } });
    expect(cloudflareReadback.statusCode).toBe(200);
    expect(cloudflareReadback.json()).toMatchObject({ identity: { role: "WEB_GPT_PM" }, provenance: { intent: "CLOUD_AUTHORITATIVE" }, authority: { executionAuthorized: false } });
    await app.close();
  });
});
