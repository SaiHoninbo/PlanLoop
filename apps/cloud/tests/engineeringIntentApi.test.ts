import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createHash, createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, createProvenDonorProfileV1, engineeringIntentDigest, engineeringIntentToGoalContractPayloadV2, GOAL_CONTRACT_SCHEMA_VERSION_V2, parseGoalContractPayloadByVersion, projectProvenDonorTargetSemanticCandidateIdentitiesV1 } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { createEngineeringIntent } from "../src/engineeringIntentService.js";
import { CODEX_USAGE_STATUS_DONOR_CORE_V1 } from "../../../packages/shared-contracts/tests/fixtures/codexUsageStatusProvenDonorProfileV1.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const actorMembershipId = "44444444-4444-4444-8444-444444444444";
const otherMembershipId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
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
  return issueNativeApiTestBearer(provider.organizationId, actorUserId);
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
  const state: any = {
    heads: new Map<string, any>(), revisions: new Map<string, any>(), decisions: new Map<string, any>(), audits: [] as any[], goals: new Map<string, any>(),
    goalVersions: new Map<string, any>(), controlSessions: [] as any[], goalRepoBindings: new Map<string, any>(), devices: new Map<string, any>(), executionJobs: new Map<string, any>(),
  };
  const tx: any = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    membership: { findFirst: async ({ where }: any) => ({ id: actorMembershipId, userId: where.userId ?? actorUserId, workspaceId: where.workspaceId ?? workspaceId, role: "workspace_owner", status: "ACTIVE" }) },
    engineeringIntent: { findUnique: async ({ where }: any) => state.heads.get(where.id) ?? null, create: async ({ data }: any) => { state.heads.set(data.id, { ...data }); return data; }, update: async ({ where, data }: any) => Object.assign(state.heads.get(where.id), data) },
    engineeringIntentRevision: { findUnique: async ({ where }: any) => state.revisions.get(`${where.intentId_revisionNumber.intentId}:${where.intentId_revisionNumber.revisionNumber}`) ?? null, create: async ({ data }: any) => { state.revisions.set(`${data.intentId}:${data.revisionNumber}`, { ...data }); return data; } },
    engineeringProposalDecision: { findFirst: async ({ where }: any) => [...state.decisions.values()].find((row: any) => row.intentId === where.intentId && row.intentRevision === where.intentRevision) ?? null, create: async ({ data }: any) => { state.decisions.set(data.id, { ...data }); return data; } },
    goal: {
      findUnique: async ({ where }: any) => state.goals.get(where.id) ?? null,
      updateMany: async ({ where, data }: any) => {
        const row = state.goals.get(where.id);
        if (!row || row.organizationId !== where.organizationId || row.workspaceId !== where.workspaceId || row.status !== where.status || row.semanticRevision !== where.semanticRevision) return { count: 0 };
        if (data.semanticRevision?.increment) row.semanticRevision += data.semanticRevision.increment;
        if (data.updatedAt) row.updatedAt = data.updatedAt;
        return { count: 1 };
      },
    },
    goalVersion: {
      findFirst: async ({ where, orderBy }: any) => {
        const matches = [...state.goalVersions.values()].filter((row: any) => Object.entries(where ?? {}).every(([key, value]: [string, any]) => {
          if (value && typeof value === "object" && "not" in value) return row[key] !== value.not;
          if (value && typeof value === "object") return true;
          return row[key] === value;
        }));
        if (orderBy?.version === "desc") matches.sort((a: any, b: any) => b.version - a.version);
        return matches[0] ?? null;
      },
      findUnique: async ({ where }: any) => state.goalVersions.get(where.id) ?? null,
      create: async ({ data }: any) => { const row = { ...data }; state.goalVersions.set(row.id, row); return row; },
      update: async ({ where, data }: any) => Object.assign(state.goalVersions.get(where.id), data),
    },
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
  it("authenticates create and PM bootstrap readback without granting execution", async () => {
    const persistenceStore = persistence();
    let role: "workspace_member" | "workspace_owner" = "workspace_member";
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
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
    const cloudflareReadback = await app.inject({ method: "GET", url: "/v1/pm/bootstrap?intentId=intent-api-1&workspaceId=" + workspaceId, headers: { "cf-access-jwt-assertion": await cloudflareAssertion() } });
    expect(cloudflareReadback.statusCode).toBe(401);
    expect(cloudflareReadback.json()).toEqual({ error: "MISSING_BEARER_TOKEN" });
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
    persistenceStore.state.goals.set(goalId, { id: goalId, organizationId, workspaceId });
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

    const missingPaths = await app.inject({
      method: "POST",
      url: path,
      headers: { authorization },
      payload: { organizationId, workspaceId, expectedCurrentRevision: 1, goalId },
    });
    expect(missingPaths.statusCode).toBe(400);
    expect(persistenceStore.state.executionJobs.size).toBe(0);

    const emptyPaths = await app.inject({
      method: "POST",
      url: path,
      headers: { authorization },
      payload: { organizationId, workspaceId, expectedCurrentRevision: 1, goalId, requestedPaths: [] },
    });
    expect(emptyPaths.statusCode).toBe(400);
    expect(persistenceStore.state.executionJobs.size).toBe(0);

    const substitutedPaths = await app.inject({
      method: "POST",
      url: path,
      headers: { authorization },
      payload: { organizationId, workspaceId, expectedCurrentRevision: 1, goalId, requestedPaths: ["src/unowned-change.ts"] },
    });
    expect(substitutedPaths.statusCode).toBe(409);
    expect(substitutedPaths.json()).toEqual({ error: "EXECUTION_JOB_REQUESTED_PATHS_MISMATCH" });
    expect(persistenceStore.state.executionJobs.size).toBe(0);

    const linked = await app.inject({
      method: "POST",
      url: path,
      headers: { authorization },
      payload: { organizationId, workspaceId, expectedCurrentRevision: 1, goalId, requestedPaths: ["src/owned-change.ts"] },
    });
    expect(linked.statusCode).toBe(200);
    expect(persistenceStore.state.executionJobs.get(readyIntent.intentId)).toMatchObject({ targetDeviceId: actorDeviceId, repositoryBindingId: actorBindingId });
    await app.close();
  });

  it("accepts explicit donor decisions through the existing revision API and persists only target semantics", async () => {
    const persistenceStore = persistence();
    const goalId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    persistenceStore.state.goals.set(goalId, { id: goalId, organizationId, workspaceId, status: "ACTIVE", semanticRevision: 0 });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      goalBindingPrisma: persistenceStore,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: actorMembershipId, userId: actorUserId }),
    });
    const authorization = `Bearer ${await token()}`;
    const firstPayload = draftPayload();
    const created = await app.inject({
      method: "POST",
      url: "/v1/engineering-intents",
      headers: { authorization },
      payload: { organizationId, workspaceId, payload: firstPayload, payloadDigest: engineeringIntentDigest(firstPayload as any) },
    });
    expect(created.statusCode).toBe(201);

    const profile = createProvenDonorProfileV1(CODEX_USAGE_STATUS_DONOR_CORE_V1);
    const [acceptedCandidateId, rejectedCandidateId] = projectProvenDonorTargetSemanticCandidateIdentitiesV1(profile).candidateIds;
    expect(acceptedCandidateId).toBeDefined();
    expect(rejectedCandidateId).toBeDefined();
    const revisionDraft = {
      ...draftPayload(),
      version: 2,
      state: "INTENT_READY",
      revisionIdentity: { revisionId: "revision-api-v2-admission", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" },
      acceptance: [{
        criterionId: "criterion-api-v2-admission",
        description: "Explicitly accepted target semantics reach GoalContractV2.",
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
      semanticRequirements: [{ semanticId: "api.v2-existing", statement: "Existing target semantics remain in force.", semanticClass: "ASSUMPTION", closureBlocking: false }],
    };
    const response = await app.inject({
      method: "POST",
      url: "/v1/engineering-intents/intent-api-1/revisions",
      headers: { authorization },
      payload: {
        organizationId,
        workspaceId,
        expectedCurrentRevision: 1,
        payload: revisionDraft,
        payloadDigest: engineeringIntentDigest(revisionDraft as any),
        provenDonorAdmission: {
          profile,
          decisions: [
            {
              candidateId: acceptedCandidateId,
              profileDigest: profile.profileDigest,
              decision: "ACCEPT",
              targetSemanticId: "api.v2-accepted",
              finalStatement: "The target PM explicitly accepts this semantic.",
              semanticClass: "INVARIANT",
              closureBlocking: true,
            },
            { candidateId: rejectedCandidateId, profileDigest: profile.profileDigest, decision: "REJECT" },
          ],
        },
      },
    });
    expect(response.statusCode).toBe(201);
    const persistedPayload = response.json().intent.payload;
    expect(persistedPayload.semanticRequirements).toContainEqual({
      semanticId: "api.v2-accepted",
      statement: "The target PM explicitly accepts this semantic.",
      semanticClass: "INVARIANT",
      closureBlocking: true,
    });
    expect(persistedPayload.semanticRequirements).not.toContainEqual(expect.objectContaining({ semanticId: "api.v2-rejected" }));
    expect(persistedPayload.provenDonorAdmissions.map((item: any) => item.decision)).toEqual(["ACCEPT", "REJECT"]);
    expect(persistenceStore.state.revisions.get("intent-api-1:2")).toMatchObject({ recordedByUserId: actorUserId });
    expect(JSON.stringify(persistedPayload)).not.toContain(profile.semanticProvenance[0]?.statement);
    expect(JSON.stringify(engineeringIntentToGoalContractPayloadV2(persistedPayload))).not.toContain("provenDonorAdmissions");

    const createPath = `/v1/engineering-intents/${encodeURIComponent(persistedPayload.intentId)}/goal-versions`;
    const goalVersion = await app.inject({
      method: "POST",
      url: createPath,
      headers: { authorization },
      payload: { organizationId, workspaceId, expectedCurrentRevision: 2, goalId },
    });
    expect(goalVersion.statusCode).toBe(201);
    expect(goalVersion.json()).toMatchObject({
      authority: "CLOUD_AUTHORITATIVE",
      intentId: persistedPayload.intentId,
      intentRevision: 2,
      organizationId,
      workspaceId,
      goalId,
      version: 1,
      status: "DRAFT",
      contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2,
      created: true,
    });
    const storedGoalVersion = [...persistenceStore.state.goalVersions.values()][0];
    const canonicalContract = engineeringIntentToGoalContractPayloadV2(persistedPayload as any);
    expect(storedGoalVersion.contractPayload).toEqual(canonicalContract);
    expect(storedGoalVersion.contractDigest).toBe(createHash("sha256").update(canonicalGoalVersionBytes(canonicalContract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex"));
    const reparsedContract = parseGoalContractPayloadByVersion(storedGoalVersion.contractPayload, storedGoalVersion.contractSchemaVersion);
    expect(createHash("sha256").update(canonicalGoalVersionBytes(reparsedContract, storedGoalVersion.contractSchemaVersion)).digest("hex")).toBe(storedGoalVersion.contractDigest);
    expect(canonicalGoalVersionBytes(reparsedContract, storedGoalVersion.contractSchemaVersion)).toEqual(canonicalGoalVersionBytes(engineeringIntentToGoalContractPayloadV2(persistedPayload as any), GOAL_CONTRACT_SCHEMA_VERSION_V2));
    expect(storedGoalVersion.contractPayload.semanticDeclarations).toContainEqual(expect.objectContaining({ semanticId: "api.v2-accepted" }));
    expect(storedGoalVersion.contractPayload.semanticDeclarations).not.toContainEqual(expect.objectContaining({ semanticId: "api.v2-rejected" }));
    expect(storedGoalVersion.contractPayload.semanticDeclarations.filter((item: any) => item.semanticId === "api.v2-accepted")).toHaveLength(1);
    expect(storedGoalVersion.contractPayload.acceptanceClaims.filter((item: any) => item.claimId === "semantic:api.v2-accepted")).toHaveLength(1);
    expect(storedGoalVersion.contractPayload.proofObligations.filter((item: any) => item.obligationId === "semantic:api.v2-accepted:proof")).toHaveLength(1);
    expect(storedGoalVersion.contractPayload.acceptanceClaims).not.toContainEqual(expect.objectContaining({ claimId: "semantic:api.v2-rejected" }));
    expect(storedGoalVersion.contractPayload.proofObligations).not.toContainEqual(expect.objectContaining({ obligationId: "semantic:api.v2-rejected:proof" }));
    expect(JSON.stringify(storedGoalVersion.contractPayload)).not.toContain("provenDonorAdmissions");
    expect(JSON.stringify(storedGoalVersion.contractPayload)).not.toContain(profile.semanticProvenance[0]?.statement);

    const stale = await app.inject({ method: "POST", url: createPath, headers: { authorization }, payload: { organizationId, workspaceId, expectedCurrentRevision: 1, goalId } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: "INTENT_REVISION_CONFLICT" });
    const retried = await app.inject({ method: "POST", url: createPath, headers: { authorization }, payload: { organizationId, workspaceId, expectedCurrentRevision: 2, goalId } });
    expect(retried.statusCode, JSON.stringify(retried.json())).toBe(200);
    expect(retried.json()).toMatchObject({ goalVersionId: goalVersion.json().goalVersionId, contractDigest: goalVersion.json().contractDigest, created: false });
    expect(persistenceStore.state.goalVersions.size).toBe(1);

    const activationPayload = {
      workspaceId,
      toStatus: "ACTIVE",
      changeReason: "The authorized PM accepted this exact GoalVersion.",
      diffDigest: createHash("sha256").update(canonicalGoalVersionBytes(canonicalContract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex"),
      evidenceValidityImpact: "No prior GoalVersion evidence is carried forward.",
      planInvalidationAssessment: "Activation follows the existing GoalVersion lifecycle; execution remains separately controlled.",
    };
    const activated = await app.inject({
      method: "POST",
      url: `/v1/goal-versions/${goalVersion.json().goalVersionId}/transition`,
      headers: { authorization },
      payload: activationPayload,
    });
    expect(activated.statusCode).toBe(200);
    expect(activated.json()).toMatchObject({ status: "ACTIVE" });
    const repeatedActivation = await app.inject({
      method: "POST",
      url: `/v1/goal-versions/${goalVersion.json().goalVersionId}/transition`,
      headers: { authorization },
      payload: activationPayload,
    });
    expect(repeatedActivation.statusCode).toBe(409);
    expect(persistenceStore.state.goalVersions.size).toBe(1);
    expect([...persistenceStore.state.goalVersions.values()].filter((version: any) => version.status === "ACTIVE")).toHaveLength(1);
    const admissionPath = `/v1/engineering-intents/${encodeURIComponent(persistedPayload.intentId)}/goal-admission`;
    const staleAdmission = await app.inject({ method: "POST", url: admissionPath, headers: { authorization }, payload: { organizationId, workspaceId, expectedCurrentRevision: 1, goalId } });
    expect(staleAdmission.statusCode).toBe(409);
    expect(staleAdmission.json()).toEqual({ error: "INTENT_REVISION_CONFLICT" });
    const matchingContractPayload = storedGoalVersion.contractPayload;
    const matchingContractDigest = storedGoalVersion.contractDigest;
    const mismatchedIntent = structuredClone(persistedPayload);
    mismatchedIntent.semanticRequirements.find((item: any) => item.semanticId === "api.v2-accepted").statement = "A different target semantic must not be admitted.";
    const mismatchedContract = engineeringIntentToGoalContractPayloadV2(mismatchedIntent);
    storedGoalVersion.contractPayload = mismatchedContract;
    storedGoalVersion.contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(mismatchedContract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex");
    const mismatchedAdmission = await app.inject({ method: "POST", url: admissionPath, headers: { authorization }, payload: { organizationId, workspaceId, expectedCurrentRevision: 2, goalId } });
    expect(mismatchedAdmission.statusCode).toBe(409);
    expect(mismatchedAdmission.json()).toEqual({ error: "INTENT_GOAL_CONTRACT_MISMATCH" });
    expect(persistenceStore.state.heads.get(persistedPayload.intentId).goalId).toBeNull();
    storedGoalVersion.contractPayload = matchingContractPayload;
    storedGoalVersion.contractDigest = matchingContractDigest;
    const admitted = await app.inject({
      method: "POST",
      url: admissionPath,
      headers: { authorization },
      payload: { organizationId, workspaceId, expectedCurrentRevision: 2, goalId },
    });
    expect(admitted.statusCode).toBe(200);
    expect(admitted.json()).toMatchObject({ authority: "CLOUD_AUTHORITATIVE", intent: { id: persistedPayload.intentId, revision: 2 }, goal: { linkedGoalId: goalId, relationship: "LINKED_FROM_INTENT_REVISION", authority: "CLOUD_AUTHORITATIVE" } });
    const bootstrap = await app.inject({ method: "GET", url: `/v1/pm/bootstrap?intentId=${encodeURIComponent(persistedPayload.intentId)}&workspaceId=${workspaceId}`, headers: { authorization } });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json()).toMatchObject({ intent: { id: persistedPayload.intentId, revision: 2 }, goal: { id: goalId, relationship: "LINKED_FROM_INTENT_REVISION", authority: "CLOUD_AUTHORITATIVE" }, authority: { executionAuthorized: false } });
    expect(persistenceStore.state.executionJobs.size).toBe(0);
    await app.close();
  });
});
