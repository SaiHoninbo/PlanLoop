import { createNativeApiTestRuntime, issueNativeApiTestBearer, NATIVE_API_TEST_ISSUER } from "./helpers/nativeApiAuthFixture.js";
import { createHash, createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, engineeringIntentDigest, engineeringIntentToGoalContractPayloadV2, GOAL_CONTRACT_SCHEMA_VERSION_V2 } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { createEngineeringIntent } from "../src/engineeringIntentService.js";
import { deriveSubjectHash } from "../src/subjectIdentity.js";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";
import { createFreshSessionDiscoveryResolvers } from "../src/freshSessionWorkContextDiscoveryService.js";
import { createOrReplacePlanLoopPasswordCredential, InMemoryPasswordCredentialLifecycleStore } from "../src/passwordAuthService.js";
import {
  CHATGPT_PM_CLIENT_ID, CHATGPT_PM_REDIRECT_URI, CODEX_PM_CLIENT_ID, NATIVE_PM_OAUTH_SCOPE, NATIVE_PM_OFFLINE_SCOPE,
  NATIVE_PM_REFRESH_TTL_SECONDS, NATIVE_PM_RENEWABLE_SCOPE, WORKSPACE_MCP_OAUTH_SCOPE,
} from "../src/nativePmOAuth.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const actorMembershipId = "44444444-4444-4444-8444-444444444444";
const otherMembershipId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const originalMcpCloudflareAudience = "4aa93bf0c17b64d838f97585594e91aeca70bd1681ed606cde16dfdf6a04098a";
const otherCloudflareAudience = "5bb93bf0c17b64d838f97585594e91aeca70bd1681ed606cde16dfdf6a04098b";
const originalMcpCloudflareIssuer = "https://foodiebrotech.cloudflareaccess.com";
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
  normalizedIssuer: originalMcpCloudflareIssuer,
  canonicalAudience: originalMcpCloudflareAudience,
};
const otherCloudflareProvider: ProviderCandidate = {
  ...cloudflareProvider,
  id: "provider-cloudflare-other-app",
  canonicalAudience: otherCloudflareAudience,
};

async function token(): Promise<string> {
  return issueNativeApiTestBearer(provider.organizationId, actorUserId);
}

async function cloudflareAssertion(audience = cloudflareProvider.canonicalAudience, subject = actorUserId, email = "pm-member@example.test"): Promise<string> {
  return new SignJWT({ sub: subject, type: "app", email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(cloudflareProvider.normalizedIssuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function persistence() {
  const state: any = {
    heads: new Map<string, any>(), revisions: new Map<string, any>(), decisions: new Map<string, any>(), audits: [] as any[], goals: new Map<string, any>(),
    goalVersions: new Map<string, any>(), goalLifecycleDispositions: new Map<string, any>(), controlSessions: [] as any[], goalRepoBindings: new Map<string, any>(), devices: new Map<string, any>(), executionJobs: new Map<string, any>(),
  };
  const tx: any = {
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    engineeringIntent: { findUnique: async ({ where }: any) => state.heads.get(where.id) ?? null, create: async ({ data }: any) => { state.heads.set(data.id, { ...data }); return data; }, update: async ({ where, data }: any) => Object.assign(state.heads.get(where.id), data) },
    engineeringIntentRevision: { findUnique: async ({ where }: any) => state.revisions.get(`${where.intentId_revisionNumber.intentId}:${where.intentId_revisionNumber.revisionNumber}`) ?? null, create: async ({ data }: any) => { state.revisions.set(`${data.intentId}:${data.revisionNumber}`, { ...data }); return data; } },
    engineeringProposalDecision: { findFirst: async ({ where }: any) => [...state.decisions.values()].find((row: any) => row.intentId === where.intentId && row.intentRevision === where.intentRevision) ?? null, create: async ({ data }: any) => { state.decisions.set(data.id, { ...data }); return data; } },
    goal: { findUnique: async ({ where }: any) => state.goals.get(where.id) ?? null },
    goalLifecycleDisposition: { findUnique: async ({ where }: any) => state.goalLifecycleDispositions.get(where.goalId_organizationId_workspaceId.goalId) ?? null },
    goalSuccession: { findUnique: async () => null },
    goalVersion: { findFirst: async ({ where }: any) => [...state.goalVersions.values()].find((row: any) => row.goalId === where.goalId && row.organizationId === where.organizationId && row.workspaceId === where.workspaceId && row.status === where.status) ?? null },
    controlSession: { findMany: async ({ where }: any) => state.controlSessions.filter((row: any) => row.organizationId === where.organizationId && row.workspaceId === where.workspaceId && row.membershipId === where.membershipId && row.projectRef === where.projectRef && row.status === where.status && row.currentGoalRepoBindingId !== null) },
    device: { findUnique: async ({ where }: any) => state.devices.get(where.id) ?? null },
    goalRepoBinding: { findUnique: async ({ where }: any) => state.goalRepoBindings.get(where.id) ?? null },
    engineeringExecutionJob: {
      findUnique: async ({ where }: any) => state.executionJobs.get(where.intentId) ?? null,
      create: async ({ data }: any) => { const row = { ...data }; state.executionJobs.set(data.intentId, row); return row; },
    },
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
  it("connects the ChatGPT public client, creates the first draft, and rejects revoked and cross-resource grants", async () => {
    const resource = "https://planloop-cloud-native-mcp-production.up.railway.app/pm/mcp";
    const workspaceResource = "https://workspace-mcp.example.test/mcp";
    const email = "pm-member@example.test";
    const password = "isolated-PM-fixture-password-2026";
    const native = createNativeApiTestRuntime(organizationId, { userId: actorUserId, membershipId: actorMembershipId, email });
    native.config.pmOAuthResource = resource;
    native.config.workspaceMcpOAuthResource = workspaceResource;
    const clock = { now: Date.now() };
    native.now = () => clock.now;
    const credentials = new InMemoryPasswordCredentialLifecycleStore();
    const passwordRuntime = { config: { enabled: true as const }, store: credentials };
    native.passwordAuth = passwordRuntime;
    await createOrReplacePlanLoopPasswordCredential(passwordRuntime, { userId: actorUserId, password });
    const revoked = new Set<string>();
    const consumed = new Set<string>();
    native.pmTokenRevocations = {
      isRevoked: async tokenId => revoked.has(tokenId),
      revoke: async ({ tokenId }) => { revoked.add(tokenId); },
      consumeRefresh: async ({ tokenId }) => {
        if (consumed.has(tokenId)) return false;
        consumed.add(tokenId);
        return true;
      },
    };
    let metadataReads = 0;
    native.pmClientMetadataFetch = async (url, options) => {
      expect([CHATGPT_PM_CLIENT_ID, CODEX_PM_CLIENT_ID]).toContain(url);
      expect(options?.redirect).toBe("error");
      metadataReads += 1;
      return Response.json(url === CODEX_PM_CLIENT_ID ? {
        client_id: CODEX_PM_CLIENT_ID, application_type: "native",
        redirect_uris: ["http://127.0.0.1/callback", "http://localhost/callback"],
        grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
        token_endpoint_auth_method: "none", token_endpoint_auth_methods_supported: ["none"],
      } : {
        client_id: CHATGPT_PM_CLIENT_ID, redirect_uris: [CHATGPT_PM_REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
        token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      });
    };
    const store = persistence();
    const storeTransaction = store.$transaction;
    store.$transaction = (callback: (tx: any) => unknown) => storeTransaction((tx: any) => {
      tx.controlSession.findFirst = async () => null;
      return callback(tx);
    });
    const projects: Array<{ id: string; createdByUserId: string; name: string }> = [];
    const projectsDb = {
      organization: { findUnique: async () => ({ id: organizationId, active: true }) },
      workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
      membership: { findFirst: async () => ({ id: actorMembershipId, userId: actorUserId, workspaceId, status: "ACTIVE", role: "workspace_owner" }) },
      project: {
        create: async ({ data }: { data: typeof projects[number] }) => {
          projects.push(data);
          return { ...data, createdAt: new Date(), updatedAt: new Date() };
        },
        findMany: async () => projects.map(project => ({ ...project, createdAt: new Date(), updatedAt: new Date() })),
      },
      auditEvent: { create: async () => ({}) },
      $transaction: async (work: (db: unknown) => unknown) => work(projectsDb),
    };
    let active = true;
    const workspace = {
      organizationId, workspaceId, membershipId: actorMembershipId, role: "workspace_owner", displayName: "PM Fixture",
    };
    const app = buildCloudApp({
      nativeHumanAuth: native,
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: store,
      projectsPrisma: projectsDb as never,
      goalBindingPrisma: store,
      resolveMembership: async (_identity, requestedWorkspace) => ({
        membershipActive: active && requestedWorkspace === workspaceId,
        membershipId: actorMembershipId, role: workspace.role, userId: actorUserId,
      }),
      resolveFreshSessionWorkspaces: async () => ({
        identityResolution: "NEW_ONLY", userId: actorUserId, truncated: false,
        workspaces: active ? [{ ...workspace, status: "ACTIVE" }] : [],
      }),
    });
    const verifier = "fixture-pm-code-verifier".padEnd(44, "x");
    const authorizationQuery = {
      client_id: CHATGPT_PM_CLIENT_ID, redirect_uri: CHATGPT_PM_REDIRECT_URI,
      response_type: "code", scope: NATIVE_PM_OAUTH_SCOPE, resource, state: "pm-state",
      code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    };
    const getAuthorization = (overrides = {}) => app.inject({
      method: "GET", url: "/v1/auth/pm/authorize?" + new URLSearchParams({ ...authorizationQuery, ...overrides }),
    });
    const form = (url: string, values: Record<string, string>) => app.inject({
      method: "POST", url, headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(values).toString(),
    });
    const readWith = (value: string, url = "/v1/pm/bootstrap") => app.inject({
      method: "GET", url, headers: { authorization: "Bearer " + value },
    });
    try {
      const discovery = await app.inject("/.well-known/oauth-authorization-server");
      expect(discovery.json()).toMatchObject({
        issuer: NATIVE_API_TEST_ISSUER, authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true, token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: [NATIVE_PM_OAUTH_SCOPE, WORKSPACE_MCP_OAUTH_SCOPE, NATIVE_PM_OFFLINE_SCOPE], code_challenge_methods_supported: ["S256"],
        grant_types_supported: ["authorization_code", "refresh_token"],
      });
      expect(discovery.json()).not.toHaveProperty("registration_endpoint");
      const unsafeClient = await getAuthorization({ client_id: "https://unregistered.example.test/client.json" });
      const unsafeCallback = await getAuthorization({ redirect_uri: CHATGPT_PM_REDIRECT_URI + "/other" });
      expect([unsafeClient.statusCode, unsafeCallback.statusCode]).toEqual([400, 400]);
      const invalidCodexRedirects = await Promise.all([
        "http://127.0.0.1/callback", // the runtime port must be explicit in the authorization request
        "http://localhost:49152/callback",
        "http://127.0.0.1:49152/other",
        "http://127.0.0.1:49152/callback?next=https://example.test",
        "http://user@127.0.0.1:49152/callback",
      ].map(redirect_uri => getAuthorization({ client_id: CODEX_PM_CLIENT_ID, redirect_uri })));
      expect(invalidCodexRedirects.map(response => response.statusCode)).toEqual([400, 400, 400, 400, 400]);
      const wrongResource = await getAuthorization({ resource: resource.replace("/pm/mcp", "/mcp") });
      expect(new URL(wrongResource.headers.location!).searchParams.get("error")).toBe("invalid_target");
      expect(new URL(wrongResource.headers.location!).searchParams.get("iss")).toBe(NATIVE_API_TEST_ISSUER);
      const wrongLocale = await getAuthorization({ ui_locales: "https://example.test" });
      expect(new URL(wrongLocale.headers.location!).searchParams.get("error")).toBe("invalid_request");
      const unsupportedField = await getAuthorization({ ui_locales: "zh-TW", audience: resource });
      expect(new URL(unsupportedField.headers.location!).searchParams.get("error")).toBe("invalid_request");
      expect(metadataReads).toBe(0);
      const crossScope = await getAuthorization({ resource: workspaceResource, scope: NATIVE_PM_OAUTH_SCOPE });
      expect(new URL(crossScope.headers.location!).searchParams.get("error")).toBe("invalid_request");
      const started = await getAuthorization({ ui_locales: "zh-TW en" });
      const consentUrl = new URL(started.headers.location!);
      expect(consentUrl.pathname).toBe("/v1/auth/pm/consent");
      expect(metadataReads).toBe(1);
      const consent = await app.inject(consentUrl.pathname + consentUrl.search);
      expect(consent.body).toContain("Sign in and authorize");
      expect(consent.body).toContain('<input type="checkbox" name="pm_renewal" value="approve">');
      expect(consent.body).not.toContain("Use email verification");
      const fields = { transaction_id: consentUrl.searchParams.get("transaction_id")!, state: authorizationQuery.state };
      const cancelled = await form("/v1/auth/pm/cancel", fields);
      expect(new URL(cancelled.headers.location!).searchParams.get("error")).toBe("access_denied");
      const withoutConsent = await form("/v1/auth/human/password", { ...fields, email, password, pm_renewal: "approve" });
      expect(withoutConsent.statusCode).toBe(400);
      const permit = await form("/v1/auth/human/password", { ...fields, email, password, pm_consent: "approve" });
      const callback = new URL(permit.headers.location!);
      expect(callback.origin + callback.pathname).toBe(CHATGPT_PM_REDIRECT_URI);
      expect(callback.searchParams.get("state")).toBe(authorizationQuery.state);
      expect(callback.searchParams.get("iss")).toBe(NATIVE_API_TEST_ISSUER);
      const exchange = {
        grant_type: "authorization_code", client_id: CHATGPT_PM_CLIENT_ID, redirect_uri: CHATGPT_PM_REDIRECT_URI,
        resource, code: callback.searchParams.get("code")!, code_verifier: verifier,
      };
      const invalidPkce = await form("/v1/auth/pm/token", { ...exchange, code_verifier: "a".repeat(44) });
      expect(invalidPkce.json()).toEqual({ error: "invalid_grant" });
      const crossResource = await form("/v1/auth/pm/token", { ...exchange, resource: resource.replace("/pm/mcp", "/mcp") });
      expect(crossResource.json()).toEqual({ error: "invalid_target" });
      const granted = await form("/v1/auth/pm/token", exchange);
      expect(granted.statusCode).toBe(200);
      const grant = granted.json();
      expect(grant).toMatchObject({ token_type: "Bearer", expires_in: 600, scope: NATIVE_PM_OAUTH_SCOPE });
      expect(grant).not.toHaveProperty("refresh_token");
      const ownerAuthorityReadback = await readWith(
        grant.access_token,
        `/v1/admin/sessions/66666666-6666-4666-8666-666666666666/goal-authority-readback?workspaceId=${workspaceId}`,
      );
      expect(ownerAuthorityReadback.statusCode).toBe(404);
      expect(ownerAuthorityReadback.json()).toEqual({ error: "GOAL_REPO_BINDING_NOT_FOUND" });
      expect((await form("/v1/auth/pm/token", exchange)).json()).toEqual({ error: "invalid_grant" });
      const headers = { authorization: "Bearer " + grant.access_token };
      expect(store.state.heads.size).toBe(0);
      const workspaces = await app.inject({ method: "GET", url: "/v1/pm/bootstrap", headers });
      expect(workspaces.json()).toEqual({
        authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", executionAuthorized: false, workspaces: [workspace],
      });
      expect((await app.inject({ method: "GET", url: "/v1/account", headers })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url: "/v1/pm/bootstrap?workspaceMcp=true", headers })).statusCode).toBe(401);
      expect((await app.inject({ method: "POST", url: "/v1/projects", headers, payload: { workspaceId, name: "Denied" } })).statusCode).toBe(401);
      expect(projects).toHaveLength(0);
      const payload = draftPayload();
      const created = await app.inject({
        method: "POST", url: "/v1/engineering-intents", headers,
        payload: { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) },
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ intent: { id: payload.intentId, revision: 1, state: "INTENT_DRAFT" } });
      const read = await app.inject({ method: "GET", url: "/v1/pm/bootstrap?intentId=" + payload.intentId + "&workspaceId=" + workspaceId, headers });
      expect(read.json()).toMatchObject({ authority: { executionAuthorized: false }, intent: { id: payload.intentId } });
      const linked = await app.inject({
        method: "POST", url: "/v1/engineering-intents/" + payload.intentId + "/goal-link", headers,
        payload: { organizationId, workspaceId, expectedCurrentRevision: 1, goalId: actorMembershipId },
      });
      expect(linked.statusCode).toBe(401);
      expect(linked.json()).toEqual({ error: "ACCESS_TOKEN_NOT_AUTHORIZED" });
      const revised = { ...payload, revisionIdentity: { ...payload.revisionIdentity, revisionNumber: 2, revisionId: "revision-api-2", reason: "PM_INTENT_RESOLUTION_ERROR" } };
      const revision = { organizationId, workspaceId, expectedCurrentRevision: 1, payload: revised, payloadDigest: engineeringIntentDigest(revised as any) };
      const revisionPath = "/v1/engineering-intents/" + payload.intentId + "/revisions";
      const forbiddenDecision = await app.inject({
        method: "POST", url: revisionPath, headers,
        payload: { ...revision, proposalDecision: { baseRevision: 1, frozenScopeDigest: "a".repeat(64) } },
      });
      expect(forbiddenDecision.json()).toEqual({ error: "PM_OAUTH_SCOPE_INSUFFICIENT" });
      expect((await app.inject({ method: "POST", url: revisionPath, headers, payload: revision })).statusCode).toBe(201);
      active = false;
      expect((await app.inject({ method: "GET", url: "/v1/pm/bootstrap", headers })).statusCode).toBe(403);
      active = true;
      clock.now += 601_000;
      expect((await app.inject({ method: "GET", url: "/v1/pm/bootstrap", headers })).statusCode).toBe(401);
      clock.now -= 601_000;
      const revocation = { client_id: CHATGPT_PM_CLIENT_ID, token: grant.access_token, token_type_hint: "access_token" };
      expect((await form("/v1/auth/pm/revoke", revocation)).statusCode).toBe(200);
      expect((await form("/v1/auth/pm/revoke", revocation)).statusCode).toBe(200);
      expect(revoked.size).toBe(1);
      expect((await app.inject({ method: "GET", url: "/v1/pm/bootstrap", headers })).statusCode).toBe(401);

      const codexRedirectUri = "http://127.0.0.1:49152/callback";
      const codexAuthorization = {
        client_id: CODEX_PM_CLIENT_ID, redirect_uri: codexRedirectUri,
        response_type: "code", scope: `${WORKSPACE_MCP_OAUTH_SCOPE} offline_access`, resource: workspaceResource,
        state: "codex-state", code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      };
      const codexStart = await getAuthorization(codexAuthorization);
      const codexConsentUrl = new URL(codexStart.headers.location!);
      expect(metadataReads).toBe(2);
      const codexConsentPage = await app.inject(codexConsentUrl.pathname + codexConsentUrl.search);
      expect(codexConsentPage.body).toContain("Authorize Codex in PlanLoop");
      expect(codexConsentPage.headers["content-security-policy"]).toContain(codexRedirectUri);
      const codexFields = { transaction_id: codexConsentUrl.searchParams.get("transaction_id")!, state: codexAuthorization.state };
      const codexCancel = await form("/v1/auth/pm/cancel", codexFields);
      const codexCancelCallback = new URL(codexCancel.headers.location!);
      expect(codexCancelCallback.origin + codexCancelCallback.pathname).toBe(codexRedirectUri);
      expect(codexCancelCallback.searchParams.get("state")).toBe(codexAuthorization.state);
      expect(codexCancelCallback.searchParams.get("iss")).toBe(NATIVE_API_TEST_ISSUER);
      expect(codexCancelCallback.searchParams.get("error")).toBe("access_denied");

      const codexStartForGrant = await getAuthorization(codexAuthorization);
      const codexConsentForGrant = new URL(codexStartForGrant.headers.location!);
      const codexLogin = await form("/v1/auth/human/password", {
        transaction_id: codexConsentForGrant.searchParams.get("transaction_id")!,
        state: codexAuthorization.state, email, password, pm_consent: "approve",
      });
      const codexCallback = new URL(codexLogin.headers.location!);
      expect(codexCallback.origin + codexCallback.pathname).toBe(codexRedirectUri);
      expect(codexCallback.searchParams.get("state")).toBe(codexAuthorization.state);
      expect(codexCallback.searchParams.get("iss")).toBe(NATIVE_API_TEST_ISSUER);
      const codexCode = codexCallback.searchParams.get("code")!;
      const codexExchange = {
        grant_type: "authorization_code", client_id: CODEX_PM_CLIENT_ID, redirect_uri: codexRedirectUri,
        resource: workspaceResource, code: codexCode, code_verifier: verifier,
      };
      const mismatchedCodexCallback = await form("/v1/auth/pm/token", {
        ...codexExchange, redirect_uri: "http://127.0.0.1:49153/callback",
      });
      expect(mismatchedCodexCallback.json()).toEqual({ error: "invalid_grant" });
      const codexGrantResponse = await form("/v1/auth/pm/token", codexExchange);
      expect(codexGrantResponse.statusCode).toBe(200);
      const codexGrant = codexGrantResponse.json() as { access_token: string; refresh_token: string; scope: string };
      expect(codexGrant.scope).toBe(`${WORKSPACE_MCP_OAUTH_SCOPE} offline_access`);
      expect((await readWith(codexGrant.access_token, "/v1/pm/bootstrap?workspaceMcp=true")).statusCode).toBe(200);
      const mismatchedCodexRefresh = await form("/v1/auth/pm/token", {
        grant_type: "refresh_token", client_id: CHATGPT_PM_CLIENT_ID, refresh_token: codexGrant.refresh_token,
      });
      expect(mismatchedCodexRefresh.json()).toEqual({ error: "invalid_grant" });
      const codexRotation = await form("/v1/auth/pm/token", {
        grant_type: "refresh_token", client_id: CODEX_PM_CLIENT_ID, refresh_token: codexGrant.refresh_token,
      });
      expect(codexRotation.statusCode).toBe(200);
      const codexRotated = codexRotation.json() as { access_token: string; refresh_token: string };
      expect((await form("/v1/auth/pm/revoke", {
        client_id: CHATGPT_PM_CLIENT_ID, token: codexRotated.refresh_token, token_type_hint: "refresh_token",
      })).statusCode).toBe(200);
      expect((await form("/v1/auth/pm/token", {
        grant_type: "refresh_token", client_id: CODEX_PM_CLIENT_ID, refresh_token: codexRotated.refresh_token,
      })).statusCode).toBe(200);
      const codexRevoked = await form("/v1/auth/pm/revoke", {
        client_id: CODEX_PM_CLIENT_ID, token: codexRotated.access_token, token_type_hint: "access_token",
      });
      expect(codexRevoked.statusCode).toBe(200);
      expect((await readWith(codexRotated.access_token, "/v1/pm/bootstrap?workspaceMcp=true")).statusCode).toBe(401);

      const authorizeRenewal = async (scope: typeof NATIVE_PM_OAUTH_SCOPE | typeof NATIVE_PM_RENEWABLE_SCOPE = NATIVE_PM_RENEWABLE_SCOPE) => {
        const started = await getAuthorization({ scope });
        const location = new URL(started.headers.location!);
        expect((await app.inject(location.pathname + location.search)).body).toContain("up to seven days");
        const signedIn = await form("/v1/auth/human/password", {
          email, password, transaction_id: location.searchParams.get("transaction_id")!,
          state: authorizationQuery.state, pm_consent: "approve",
          ...(scope === NATIVE_PM_OAUTH_SCOPE ? { pm_renewal: "approve" } : {}),
        });
        const code = new URL(signedIn.headers.location!).searchParams.get("code")!;
        const response = await form("/v1/auth/pm/token", { ...exchange, code });
        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toMatchObject({ scope, refresh_token: expect.any(String) });
        return response.json() as { access_token: string; refresh_token: string };
      };
      const renew = (value: string, parameters: Record<string, string> = {}) => form("/v1/auth/pm/token", {
        grant_type: "refresh_token", client_id: CHATGPT_PM_CLIENT_ID, refresh_token: value, ...parameters,
      });
      const firstGrant = await authorizeRenewal(NATIVE_PM_OAUTH_SCOPE);
      expect((await readWith(firstGrant.refresh_token)).statusCode).toBe(401);
      clock.now += 601_000;
      expect((await readWith(firstGrant.access_token)).statusCode).toBe(401);
      expect((await renew(firstGrant.refresh_token, { resource: resource.replace("/pm/mcp", "/mcp") })).json()).toEqual({ error: "invalid_target" });
      expect((await renew(firstGrant.refresh_token, { scope: "planloop.pm execution" })).json()).toEqual({ error: "invalid_request" });
      expect((await renew(firstGrant.refresh_token, { scope: NATIVE_PM_RENEWABLE_SCOPE })).json()).toEqual({ error: "invalid_request" });
      const rotation = await renew(firstGrant.refresh_token, { resource, scope: NATIVE_PM_OAUTH_SCOPE });
      expect(rotation.statusCode).toBe(200);
      const rotated = rotation.json();
      expect(rotated.scope).toBe(NATIVE_PM_OAUTH_SCOPE);
      expect(rotated.refresh_token).not.toBe(firstGrant.refresh_token);
      expect((await readWith(rotated.access_token)).statusCode).toBe(200);
      expect((await readWith(rotated.access_token, "/v1/account")).statusCode).toBe(401);
      expect((await renew(firstGrant.refresh_token)).json()).toEqual({ error: "invalid_grant" });
      expect((await renew(rotated.refresh_token)).json()).toEqual({ error: "invalid_grant" });
      expect((await readWith(rotated.access_token)).statusCode).toBe(401);

      const disconnected = await authorizeRenewal();
      expect((await form("/v1/auth/pm/revoke", {
        client_id: CHATGPT_PM_CLIENT_ID, token: disconnected.refresh_token, token_type_hint: "refresh_token",
      })).statusCode).toBe(200);
      expect((await renew(disconnected.refresh_token)).json()).toEqual({ error: "invalid_grant" });
      expect((await readWith(disconnected.access_token)).statusCode).toBe(401);

      const fixedLifetime = await authorizeRenewal();
      clock.now += (NATIVE_PM_REFRESH_TTL_SECONDS - 60) * 1_000;
      const finalRotation = await renew(fixedLifetime.refresh_token);
      expect(finalRotation.statusCode).toBe(200);
      expect(finalRotation.json().expires_in).toBe(60);
      clock.now += 61_000;
      expect((await renew(finalRotation.json().refresh_token)).json()).toEqual({ error: "invalid_grant" });

      const beforePasswordChange = await authorizeRenewal();
      const workspaceAuthorization = await getAuthorization({ resource: workspaceResource, scope: `${WORKSPACE_MCP_OAUTH_SCOPE} offline_access` });
      const workspaceConsent = new URL(workspaceAuthorization.headers.location!);
      expect((await app.inject(workspaceConsent.pathname + workspaceConsent.search)).body).toContain("delete selected Cards");
      const workspaceLogin = await form("/v1/auth/human/password", {
        email, password, transaction_id: workspaceConsent.searchParams.get("transaction_id")!,
        state: authorizationQuery.state, pm_consent: "approve",
      });
      const workspaceCode = new URL(workspaceLogin.headers.location!).searchParams.get("code")!;
      expect((await form("/v1/auth/pm/token", { ...exchange, code: workspaceCode })).json()).toEqual({ error: "invalid_grant" });
      const workspaceGrantResponse = await form("/v1/auth/pm/token", { ...exchange, resource: workspaceResource, code: workspaceCode });
      expect(workspaceGrantResponse.statusCode).toBe(200);
      const workspaceGrant = workspaceGrantResponse.json();
      expect(workspaceGrant).toMatchObject({ scope: `${WORKSPACE_MCP_OAUTH_SCOPE} offline_access`, refresh_token: expect.any(String) });
      expect((await readWith(workspaceGrant.access_token)).statusCode).toBe(401);
      const workspaceReadback = "/v1/pm/bootstrap?workspaceMcp=true";
      expect((await readWith(workspaceGrant.access_token, workspaceReadback)).json()).toMatchObject({ workspaces: [workspace], executionAuthorized: false });
      expect((await readWith(workspaceGrant.access_token, "/v1/account")).statusCode).toBe(401);
      const workspaceAuthorityReadback = await readWith(
        workspaceGrant.access_token,
        `/v1/admin/sessions/66666666-6666-4666-8666-666666666666/goal-authority-readback?workspaceId=${workspaceId}`,
      );
      expect(workspaceAuthorityReadback.statusCode).toBe(404);
      expect(workspaceAuthorityReadback.json()).toEqual({ error: "GOAL_REPO_BINDING_NOT_FOUND" });
      expect((await readWith(workspaceGrant.access_token, "/v1/pm/bootstrap?intentId=" + payload.intentId + "&workspaceId=" + workspaceId)).statusCode).toBe(200);
      const workspaceHeaders = { authorization: "Bearer " + workspaceGrant.access_token };
      const lifecycleGoalId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
      const lifecycleProviderGoalId = "provider-goal-m2c-lifecycle";
      const lifecycleProviderThreadId = "provider-thread-m2c-lifecycle";
      store.state.goals.set(lifecycleGoalId, {
        id: lifecycleGoalId, organizationId, workspaceId, codexGoalId: lifecycleProviderGoalId,
        status: "BLOCKED", runtimeDisposition: "BLOCKED_MATERIAL", createdByUserId: actorUserId,
      });
      store.state.goalLifecycleDispositions.set(lifecycleGoalId, {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", goalId: lifecycleGoalId, organizationId, workspaceId,
        disposition: "BLOCKED_MATERIAL", providerState: "BLOCKED", providerGoalId: lifecycleProviderGoalId,
        providerThreadId: lifecycleProviderThreadId, providerThreadReusable: false, actorUserId,
        reason: "M2-C lifecycle fixture", idempotencyKey: "m2c-lifecycle-once", requestDigest: "a".repeat(64),
        terminalAt: new Date(clock.now),
      });
      const lifecycleUrl = `/v1/goals/${lifecycleGoalId}/lifecycle?workspaceId=${workspaceId}`;
      const connectorLifecycleRead = await app.inject({ method: "GET", url: lifecycleUrl, headers: workspaceHeaders });
      expect(connectorLifecycleRead.statusCode).toBe(200);
      expect(connectorLifecycleRead.headers["cache-control"]).toBe("no-store");
      expect(connectorLifecycleRead.json()).toMatchObject({
        goalId: lifecycleGoalId, workspaceId, organizationId, codexGoalId: lifecycleProviderGoalId,
        goalStatus: "BLOCKED", planloopDisposition: "BLOCKED_MATERIAL", providerState: "BLOCKED",
        providerGoalId: lifecycleProviderGoalId, providerThreadId: lifecycleProviderThreadId, providerThreadReusable: false,
      });
      const connectorWrongWorkspace = await app.inject({
        method: "GET", url: `/v1/goals/${lifecycleGoalId}/lifecycle?workspaceId=${otherMembershipId}`, headers: workspaceHeaders,
      });
      expect(connectorWrongWorkspace.statusCode).toBe(403);
      expect(connectorWrongWorkspace.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
      const wrongResourceToken = await app.inject({
        method: "GET", url: lifecycleUrl, headers: { authorization: "Bearer " + beforePasswordChange.access_token },
      });
      expect(wrongResourceToken.statusCode).toBe(401);
      expect(wrongResourceToken.json()).toEqual({ error: "ACCESS_TOKEN_NOT_AUTHORIZED" });
      clock.now += 601_000;
      const expiredConnectorToken = await app.inject({ method: "GET", url: lifecycleUrl, headers: workspaceHeaders });
      expect(expiredConnectorToken.statusCode).toBe(401);
      expect(expiredConnectorToken.json()).toEqual({ error: "ACCESS_TOKEN_NOT_AUTHORIZED" });
      clock.now -= 601_000;
      expect((await app.inject({ method: "POST", url: "/v1/projects", headers: workspaceHeaders, payload: { workspaceId, name: "Scoped Project" } })).statusCode).toBe(201);
      expect(projects).toHaveLength(1);
      expect((await app.inject({
        method: "POST", url: "/v1/engineering-intents/" + payload.intentId + "/goal-link", headers: workspaceHeaders,
        payload: { organizationId, workspaceId, expectedCurrentRevision: 2, goalId: actorMembershipId },
      })).statusCode).toBe(401);
      expect((await renew(workspaceGrant.refresh_token, { resource })).json()).toEqual({ error: "invalid_grant" });
      const renewedWorkspace = await renew(workspaceGrant.refresh_token);
      expect(renewedWorkspace.statusCode).toBe(200);
      expect((await readWith(renewedWorkspace.json().access_token, workspaceReadback)).statusCode).toBe(200);
      await createOrReplacePlanLoopPasswordCredential(passwordRuntime, { userId: actorUserId, password: password + "-changed" });
      expect((await renew(beforePasswordChange.refresh_token)).json()).toEqual({ error: "invalid_grant" });
      expect((await readWith(renewedWorkspace.json().access_token, workspaceReadback)).statusCode).toBe(401);
      expect((await renew(renewedWorkspace.json().refresh_token)).json()).toEqual({ error: "invalid_grant" });
    } finally {
      await app.close();
    }
  });

  it("authenticates create and PM bootstrap readback without granting execution", async () => {
    const persistenceStore = persistence();
    let role: "workspace_member" | "workspace_owner" = "workspace_member";
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider, cloudflareProvider, otherCloudflareProvider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      originalMcpCloudflareAudience,
      resolveMembership: async () => ({ membershipActive: true, role, membershipId: "membership-1", userId: actorUserId }),
      resolveFreshSessionWorkspaces: async () => ({
        identityResolution: "NEW_ONLY", userId: actorUserId, truncated: false,
        workspaces: [{ organizationId, workspaceId, membershipId: "membership-1", role,
          displayName: "PM Fixture", status: "ACTIVE" }],
      }),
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
    const v2Payload = {
      ...draftPayload(),
      version: 2,
      intentId: "intent-api-v2",
      revisionIdentity: { revisionId: "revision-api-v2", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
      semanticRequirements: [{ semanticId: "api.v2-declaration", statement: "V2 semantics survive Cloud readback.", semanticClass: "ACCEPTANCE_REQUIREMENT", closureBlocking: false }],
    };
    const v2Created = await app.inject({ method: "POST", url: "/v1/engineering-intents", headers: { authorization }, payload: { organizationId, workspaceId, payload: v2Payload, payloadDigest: engineeringIntentDigest(v2Payload as any) } });
    expect(v2Created.statusCode).toBe(201);
    expect(v2Created.json()).toMatchObject({ intent: { id: "intent-api-v2", payload: { version: 2, semanticRequirements: [{ semanticId: "api.v2-declaration" }] } } });
    const v2Bootstrap = await app.inject({ method: "GET", url: "/v1/pm/bootstrap?intentId=intent-api-v2&workspaceId=" + workspaceId, headers: { authorization } });
    expect(v2Bootstrap.statusCode).toBe(200);
    expect(v2Bootstrap.json()).toMatchObject({ intent: { payload: { version: 2, semanticRequirements: [{ semanticId: "api.v2-declaration" }] } }, authority: { executionAuthorized: false } });
    const assertion = await cloudflareAssertion();
    role = "workspace_member";
    const cfPayload = { ...draftPayload(), intentId: "intent-cloudflare-access", revisionIdentity: { revisionId: "revision-cloudflare-access", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } };
    const cfCreated = await app.inject({ method: "POST", url: "/v1/engineering-intents",
      headers: { "cf-access-jwt-assertion": assertion }, payload: { organizationId, workspaceId, payload: cfPayload, payloadDigest: engineeringIntentDigest(cfPayload as any) } });
    expect(cfCreated.statusCode).toBe(201);
    expect(cfCreated.json()).toMatchObject({ authority: "CLOUD_AUTHORITATIVE", intent: { id: cfPayload.intentId, revision: 1, state: "INTENT_DRAFT" } });
    const cloudflareReadback = await app.inject({ method: "GET", url: "/v1/pm/bootstrap?intentId=" + cfPayload.intentId + "&workspaceId=" + workspaceId, headers: { "cf-access-jwt-assertion": assertion } });
    expect(cloudflareReadback.statusCode).toBe(200);
    expect(cloudflareReadback.json()).toMatchObject({ intent: { id: cfPayload.intentId, payloadDigest: engineeringIntentDigest(cfPayload as any) }, authority: { executionAuthorized: false } });
    const workspaces = await app.inject({ method: "GET", url: "/v1/pm/bootstrap?cloudflareAccess=true", headers: { "cf-access-jwt-assertion": assertion } });
    expect(workspaces.statusCode).toBe(200);
    expect(workspaces.json()).toMatchObject({ workspaces: [{ workspaceId, role: "workspace_member" }], executionAuthorized: false });
    const otherAppAssertion = await cloudflareAssertion(otherCloudflareAudience);
    const wrongAudienceCreate = await app.inject({ method: "POST", url: "/v1/engineering-intents",
      headers: { "cf-access-jwt-assertion": otherAppAssertion }, payload: { organizationId, workspaceId, payload: cfPayload, payloadDigest: engineeringIntentDigest(cfPayload as any) } });
    expect(wrongAudienceCreate.statusCode).toBe(401);
    expect(wrongAudienceCreate.json()).toEqual({ error: "ACCESS_ASSERTION_AUDIENCE_INVALID" });
    const wrongAudienceWorkspaceRead = await app.inject({ method: "GET", url: "/v1/pm/bootstrap?cloudflareAccess=true",
      headers: { "cf-access-jwt-assertion": otherAppAssertion } });
    expect(wrongAudienceWorkspaceRead.statusCode).toBe(401);
    expect(wrongAudienceWorkspaceRead.json()).toEqual({ error: "ACCESS_ASSERTION_AUDIENCE_INVALID" });
    const cfRevisionPayload = { ...cfPayload, revisionIdentity: { revisionId: "revision-cloudflare-decision", revisionNumber: 2, reason: "HUMAN_REQUIREMENT_CHANGED" } };
    const cfDecisionRevision = await app.inject({ method: "POST", url: "/v1/engineering-intents/intent-cloudflare-access/revisions",
      headers: { "cf-access-jwt-assertion": assertion }, payload: {
        organizationId, workspaceId, expectedCurrentRevision: 1, payload: cfRevisionPayload,
        payloadDigest: engineeringIntentDigest(cfRevisionPayload as any), proposalDecision: decisionPayload.proposalDecision,
      } });
    expect(cfDecisionRevision.statusCode).toBe(403);
    expect(cfDecisionRevision.json()).toEqual({ error: "PM_ACCESS_SCOPE_INSUFFICIENT" });
    const cfProposal = await app.inject({ method: "POST", url: "/v1/engineering-intents/intent-cloudflare-access/proposal-decisions",
      headers: { "cf-access-jwt-assertion": assertion }, payload: { ...decisionPayload, proposalDigest: engineeringIntentDigest(cfPayload as any) } });
    expect(cfProposal.statusCode).toBe(401);
    const wrongOrganization = await app.inject({ method: "POST", url: "/v1/engineering-intents",
      headers: { "cf-access-jwt-assertion": assertion }, payload: { organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", workspaceId, payload: cfPayload, payloadDigest: engineeringIntentDigest(cfPayload as any) } });
    expect(wrongOrganization.statusCode).toBe(403);
    const noIdentity = await app.inject({ method: "POST", url: "/v1/engineering-intents", payload: { organizationId, workspaceId, payload: cfPayload, payloadDigest: engineeringIntentDigest(cfPayload as any) } });
    expect(noIdentity.statusCode).toBe(401);
    await app.close();
  });

  it("requires an existing Cloudflare subject-hash binding to a PlanLoop user", async () => {
    const subjectHashSecret = "cloudflare-subject-hash-test-secret-32-bytes!";
    const user = { id: actorUserId, subjectHash: deriveSubjectHash(originalMcpCloudflareIssuer, actorUserId, subjectHashSecret), active: true };
    const membership = {
      id: actorMembershipId, userId: actorUserId, workspaceId, role: "workspace_owner", status: "ACTIVE",
      user: { active: true }, workspace: { active: true, organizationId, organization: { active: true } },
    };
    const prisma: any = {
      user: { findMany: async ({ where }: any) => [user].filter(candidate => where.subjectHash.in.includes(candidate.subjectHash)) },
      membership: {
        findFirst: async ({ where }: any) => where.userId === actorUserId && where.workspaceId === workspaceId ? membership : null,
        findMany: async () => [{ id: actorMembershipId, workspaceId, role: "workspace_owner",
          workspace: { organizationId, displayName: "Linked workspace", active: true } }],
      },
    };
    const membershipStore = new PrismaMembershipStore(prisma, subjectHashSecret);
    const freshSession = createFreshSessionDiscoveryResolvers({ prisma, subjectHashSecret });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(organizationId),
      providerStore: new InMemoryProviderCandidateStore([cloudflareProvider, otherCloudflareProvider]),
      deviceStore: new InMemoryDeviceStore(), engineeringIntentPrisma: persistence(),
      originalMcpCloudflareAudience,
      resolveMembership: (identity, targetWorkspaceId) => membershipStore.resolveMembership(identity, targetWorkspaceId),
      resolveFreshSessionWorkspaces: freshSession.resolveFreshSessionWorkspaces,
    });
    try {
      const linkedPayload = { ...draftPayload(), intentId: "intent-linked-cloudflare-subject-hash" };
      const linked = await app.inject({ method: "POST", url: "/v1/engineering-intents",
        headers: { "cf-access-jwt-assertion": await cloudflareAssertion() },
        payload: { organizationId, workspaceId, payload: linkedPayload, payloadDigest: engineeringIntentDigest(linkedPayload as any) } });
      expect(linked.statusCode).toBe(201);
      expect(linked.json()).toMatchObject({ intent: { id: linkedPayload.intentId, revision: 1 } });

      const unlinkedPayload = { ...draftPayload(), intentId: "intent-unlinked-cloudflare-subject-hash" };
      const unlinked = await app.inject({ method: "POST", url: "/v1/engineering-intents",
        headers: { "cf-access-jwt-assertion": await cloudflareAssertion(cloudflareProvider.canonicalAudience, "cf-unlinked-subject", "pm-member@example.test") },
        payload: { organizationId, workspaceId, payload: unlinkedPayload, payloadDigest: engineeringIntentDigest(unlinkedPayload as any) } });
      expect(unlinked.statusCode).toBe(403);
      expect(unlinked.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
    } finally {
      await app.close();
    }
  });

  it("fails closed for original MCP Access assertions until the exact audience is configured", async () => {
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([cloudflareProvider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistence(),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: "membership-1", userId: actorUserId }),
      resolveFreshSessionWorkspaces: async () => ({ identityResolution: "NEW_ONLY", userId: actorUserId, truncated: false, workspaces: [] }),
    });
    const assertion = await cloudflareAssertion();
    const payload = { ...draftPayload(), intentId: "intent-unconfigured-cloudflare-access", revisionIdentity: { revisionId: "revision-unconfigured-cloudflare-access", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } };
    const create = await app.inject({
      method: "POST", url: "/v1/engineering-intents", headers: { "cf-access-jwt-assertion": assertion },
      payload: { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) },
    });
    expect(create.statusCode).toBe(503);
    expect(create.json()).toEqual({ error: "ORIGINAL_MCP_ACCESS_AUDIENCE_NOT_CONFIGURED" });
    const workspaces = await app.inject({ method: "GET", url: "/v1/pm/bootstrap?cloudflareAccess=true", headers: { "cf-access-jwt-assertion": assertion } });
    expect(workspaces.statusCode).toBe(503);
    expect(workspaces.json()).toEqual({ error: "ORIGINAL_MCP_ACCESS_AUDIENCE_NOT_CONFIGURED" });
    await app.close();
  });

  it("routes goal-link to the authenticated membership Desktop and ignores caller-supplied membership authority", async () => {
    const persistenceStore = persistence();
    const readyIntent = {
      ...draftPayload(),
      state: "INTENT_READY",
      requestedPaths: ["src/owned-change.ts"],
      acceptance: [{
        criterionId: "criterion-api-route",
        description: "The authenticated membership owns the target Desktop.",
        required: true,
        verification: {
          verifierId: "planloop.verifier",
          verifierVersion: "1",
          verifierPolicyVersion: "1",
          typedParameters: { mode: "bounded" },
          expectedResult: { outcome: "PASS" },
          freeFormCommand: false,
        },
      }],
      revisionIdentity: { revisionId: "revision-api-ready-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
    };
    await createEngineeringIntent(persistenceStore, actorUserId, {
      organizationId,
      workspaceId,
      payload: readyIntent as any,
      payloadDigest: engineeringIntentDigest(readyIntent as any),
    });

    const goalId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const goalVersionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const actorDeviceId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const otherDeviceId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const actorSessionId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const otherSessionId = "99999999-9999-4999-8999-999999999999";
    const actorBindingId = "12121212-1212-4212-8212-121212121212";
    const otherBindingId = "13131313-1313-4313-8313-131313131313";
    const repositoryId = "14141414-1414-4414-8414-141414141414";
    persistenceStore.state.goals.set(goalId, { id: goalId, organizationId, workspaceId, codexGoalId: "actor-provider-goal" });
    const contract = engineeringIntentToGoalContractPayloadV2(readyIntent as any);
    persistenceStore.state.goalVersions.set(goalVersionId, {
      id: goalVersionId,
      goalId,
      organizationId,
      workspaceId,
      status: "ACTIVE",
      version: 1,
      contractPayload: contract,
      contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(contract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex"),
      contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2,
    });
    persistenceStore.state.controlSessions.push(
      { id: actorSessionId, organizationId, workspaceId, membershipId: actorMembershipId, projectRef: readyIntent.intentId, status: "ACTIVE", deviceId: actorDeviceId, repositoryId, authorityRevision: 7, currentGoalRepoBindingId: actorBindingId },
      { id: otherSessionId, organizationId, workspaceId, membershipId: otherMembershipId, projectRef: readyIntent.intentId, status: "ACTIVE", deviceId: otherDeviceId, repositoryId, authorityRevision: 8, currentGoalRepoBindingId: otherBindingId },
    );
    persistenceStore.state.devices.set(actorDeviceId, { id: actorDeviceId, organizationId, workspaceId, membershipId: actorMembershipId, status: "ACTIVE" });
    persistenceStore.state.devices.set(otherDeviceId, { id: otherDeviceId, organizationId, workspaceId, membershipId: otherMembershipId, status: "ACTIVE" });
    persistenceStore.state.goalRepoBindings.set(actorBindingId, { id: actorBindingId, organizationId, workspaceId, sessionId: actorSessionId, goalId, goalVersionId, repositoryId, authorityRevision: 7 });
    persistenceStore.state.goalRepoBindings.set(otherBindingId, { id: otherBindingId, organizationId, workspaceId, sessionId: otherSessionId, goalId, goalVersionId, repositoryId, authorityRevision: 8 });

    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      goalBindingPrisma: {} as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: actorMembershipId, userId: actorUserId }),
    });
    const authorization = `Bearer ${await token()}`;
    const path = `/v1/engineering-intents/${readyIntent.intentId}/goal-link`;
    const hostile = await app.inject({
      method: "POST",
      url: path,
      headers: { authorization },
      payload: { organizationId, workspaceId, expectedCurrentRevision: 1, goalId, actorMembershipId: otherMembershipId },
    });
    expect(hostile.statusCode).toBe(400);
    expect(persistenceStore.state.executionJobs.size).toBe(0);

    const linked = await app.inject({
      method: "POST",
      url: path,
      headers: { authorization },
      payload: { organizationId, workspaceId, expectedCurrentRevision: 1, goalId },
    });
    expect(linked.statusCode).toBe(200);
    expect(persistenceStore.state.executionJobs.get(readyIntent.intentId)).toMatchObject({ targetDeviceId: actorDeviceId, repositoryBindingId: actorBindingId });
    await app.close();
  });
});
