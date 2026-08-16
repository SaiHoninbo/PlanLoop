import { createSecretKey, generateKeyPairSync, sign } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { PROVIDER_GOAL_BINDING_ATTESTATION_PATH, PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE, canonicalProviderGoalBindingAttestationRequestBytes, digestProviderGoalReadback } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const secret = createSecretKey(Buffer.from("provider-goal-attestation-api-secret"));
const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const provider: ProviderCandidate = {
  id: "provider-attestation-idp",
  organizationId,
  normalizedIssuer: "https://idp.attestation.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.attestation.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

const providerReadback = {
  providerGoalId: "019fe04e-83dc-73a1-bb36-3b5682bd86a9",
  providerThreadId: "provider-thread-active",
  objective: "Repair provider Goal binding attestation",
  observedState: "ACTIVE" as const,
  observedAt: "2026-08-09T02:00:00.000Z",
};
const payload = {
  attestationRequestVersion: 1,
  workspaceId,
  sessionId,
  deviceId: "66666666-6666-4666-8666-666666666666",
  requestId: "77777777-7777-4777-8777-777777777777",
  issuedAt: "2026-08-09T02:00:01.000Z",
  nonce: "provider_attestation_api_nonce",
  httpMethod: "POST",
  requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
  providerReadback: {
    ...providerReadback,
    providerEvidenceDigest: digestProviderGoalReadback(providerReadback),
  },
  deviceKeySignature: "A".repeat(86),
};

async function token(): Promise<string> {
  return new SignJWT({ sub: "attestation-admin" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(provider.normalizedIssuer)
    .setAudience(provider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function app(options: { persistence?: boolean; membershipActive?: boolean; role?: string; prisma?: any } = {}) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: new InMemoryDeviceStore(),
    ...(options.prisma ? { goalBindingPrisma: options.prisma } : options.persistence ? { goalBindingPrisma: {} as any } : {}),
    resolveMembership: async () => ({
      membershipActive: options.membershipActive ?? true,
      role: options.role ?? "workspace_admin",
      membershipId: "44444444-4444-4444-8444-444444444444",
      userId: "55555555-5555-4555-8555-555555555555",
    }),
  });
}

function degradedHarness(now: number) {
  const keys = generateKeyPairSync("ed25519");
  const actorUserId = "55555555-5555-4555-8555-555555555555";
  const membershipId = "44444444-4444-4444-8444-444444444444";
  const deviceId = "66666666-6666-4666-8666-666666666666";
  const bindingId = "88888888-8888-4888-8888-888888888888";
  const goalId = "99999999-9999-4999-8999-999999999999";
  const goalVersionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const repositoryId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const locationId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const threadBindingId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const observedAt = new Date(now - 60_000);
  const proofIssuedAt = new Date(now - 59_000);
  const goalContractDigest = "a".repeat(64);
  const inheritedStatusDigest = "b".repeat(64);
  const pathDigest = "c".repeat(64);
  const evidence = { ...providerReadback, observedAt: observedAt.toISOString() };
  const providerEvidenceDigest = digestProviderGoalReadback(evidence);
  const organization = { id: organizationId, active: true };
  const workspace = { id: workspaceId, organizationId, active: true };
  const membership = { id: membershipId, userId: actorUserId, workspaceId, role: "workspace_admin", status: "ACTIVE" };
  const session = { id: sessionId, organizationId, workspaceId, membershipId, deviceId, repositoryId, activeGoalRef: evidence.providerGoalId, currentGoalRepoBindingId: bindingId, authorityRevision: 4, status: "ACTIVE" };
  const device = { id: deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(now + 10 * 60_000), publicKeyPem: keys.publicKey.export({ type: "spki", format: "pem" }).toString() };
  const binding = { id: bindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId, goalVersion: 1, repositoryId, legacyActiveGoalRef: evidence.providerGoalId, canonicalRemoteIdentity: "https://github.com/saihoninbo/planloop", branch: "main", inheritedHead: "2bd12cb782af39221251c7afe46fa288cb6968d8", inheritedStatusDigest, authorityRevision: 4, boundAt: new Date(now - 120_000) };
  const goal = { id: goalId, organizationId, workspaceId, codexGoalId: evidence.providerGoalId, status: "ACTIVE", runtimeDisposition: null };
  const goalVersion = { id: goalVersionId, organizationId, workspaceId, goalId, version: 1, status: "ACTIVE", contractDigest: goalContractDigest, contractPayload: { objective: evidence.objective } };
  const repository = { id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: binding.branch };
  const repositoryLocation = { id: locationId, organizationId, workspaceId, membershipId, deviceId, repositoryId, locationRevision: 1, canonicalRepoPathHash: pathDigest, observedAt: new Date(now - 180_000) };
  const thread = { id: threadBindingId, organizationId, workspaceId, goalId, providerGoalId: evidence.providerGoalId, providerThreadId: evidence.providerThreadId, reusable: true, terminalDisposition: null, terminalAt: null };
  const attestation = {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    organizationId,
    workspaceId,
    goalId,
    goalRepoBindingId: bindingId,
    providerThreadBindingId: threadBindingId,
    sessionId,
    deviceId,
    membershipId,
    repositoryId,
    goalVersionId,
    goalVersion: 1,
    goalContractDigest,
    providerGoalId: evidence.providerGoalId,
    providerThreadId: evidence.providerThreadId,
    objective: evidence.objective,
    observedState: "ACTIVE",
    observedAt,
    expiresAt: new Date(observedAt.getTime() + 10 * 60_000),
    providerEvidenceDigest,
    canonicalRemoteIdentity: binding.canonicalRemoteIdentity,
    branch: binding.branch,
    inheritedHead: binding.inheritedHead,
    inheritedStatusDigest,
    authorityRevision: 4,
    deviceRepositoryLocationId: locationId,
    deviceRepositoryLocationRevision: 1,
    deviceRepositoryPathDigest: pathDigest,
    deviceRepositoryObservedAt: repositoryLocation.observedAt,
    provenanceKind: PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE,
    proofRequestId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    proofIssuedAt,
    deviceProofDigest: "d".repeat(64),
    attestedByUserId: actorUserId,
    createdAt: proofIssuedAt,
  };
  const tx: any = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => organization },
    workspace: { findUnique: async () => workspace },
    membership: { findFirst: async () => membership },
    controlSession: { findUnique: async () => session },
    device: { findUnique: async () => device },
    goalRepoBinding: { findUnique: async () => binding },
    goal: { findUnique: async () => goal },
    goalVersion: { findUnique: async () => goalVersion },
    logicalRepository: { findUnique: async () => repository },
    deviceRepositoryLocation: { findUnique: async () => repositoryLocation },
    providerThreadBinding: { findMany: async () => [thread] },
    providerGoalBindingAttestation: { findFirst: async () => attestation },
  };
  const prisma: any = { $transaction: async (callback: (value: any) => unknown) => callback(tx) };
  const unsigned = {
    attestationRequestVersion: 1 as const,
    workspaceId,
    sessionId,
    deviceId,
    requestId: "12121212-1212-4212-8212-121212121212",
    issuedAt: new Date(now).toISOString(),
    nonce: "degraded_http_readback_nonce",
    httpMethod: "POST" as const,
    requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
    providerReadback: null,
  };
  return {
    prisma,
    request: { ...unsigned, deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsigned)), keys.privateKey).toString("base64url") },
    attestation,
  };
}

describe("provider Goal binding attestation HTTP boundary", () => {
  it("fails closed before authentication when Prisma persistence is unavailable", async () => {
    const server = app();
    const response = await server.inject({ method: "POST", url: "/v1/provider-goal-binding-attestations", payload });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "RUNTIME_NOT_READY" });
    await server.close();
  });

  it("rejects unknown and client repository-authority fields before authentication", async () => {
    for (const forbiddenPayload of [
      { ...payload, expiresAt: "2026-08-09T02:10:00.000Z" },
      { ...payload, repositoryId: "66666666-6666-4666-8666-666666666666" },
      { ...payload, inheritedHead: "head" },
      { ...payload, authorityRevision: 4 },
      { ...payload, rawProviderPayload: { state: "ACTIVE" } },
      { ...payload, deviceKeySignature: "invalid" },
      { ...payload, requestPath: "/wrong" },
    ]) {
      const server = app({ persistence: true });
      const response = await server.inject({ method: "POST", url: "/v1/provider-goal-binding-attestations", payload: forbiddenPayload });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "PROVIDER_OBSERVATION_INVALID" });
      await server.close();
    }
  });

  it("requires a validated Cloud bearer for a structurally valid request", async () => {
    const server = app({ persistence: true });
    const response = await server.inject({ method: "POST", url: "/v1/provider-goal-binding-attestations", payload });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "MISSING_BEARER_TOKEN" });
    await server.close();
  });

  it("requires an active workspace owner or administrator before persistence", async () => {
    for (const options of [
      { persistence: true, membershipActive: false, role: "workspace_admin" },
      { persistence: true, membershipActive: true, role: "workspace_member" },
    ]) {
      const server = app(options);
      const response = await server.inject({
        method: "POST",
        url: "/v1/provider-goal-binding-attestations",
        headers: { authorization: `Bearer ${await token()}` },
        payload,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
      await server.close();
    }
  });

  it("accepts providerReadback null at the HTTP contract boundary and then fails closed in unavailable persistence", async () => {
    const server = app({ persistence: true });
    const response = await server.inject({
      method: "POST",
      url: "/v1/provider-goal-binding-attestations",
      headers: { authorization: `Bearer ${await token()}` },
      payload: { ...payload, providerReadback: null },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "PROVIDER_GOAL_BINDING_ATTESTATION_REJECTED" });
    await server.close();
  });

  it("returns the unexpired immutable attestation as a degraded 200 without refreshing it", async () => {
    const now = Date.now();
    const harness = degradedHarness(now);
    const server = app({ prisma: harness.prisma });
    const response = await server.inject({
      method: "POST",
      url: "/v1/provider-goal-binding-attestations",
      headers: { authorization: `Bearer ${await token()}` },
      payload: harness.request,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      classification: "PROVIDER_READBACK_DEGRADED",
      continueSameGoal: true,
      attestation: {
        attestationId: harness.attestation.id,
        expiresAt: harness.attestation.expiresAt.toISOString(),
        provenanceKind: PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE,
      },
    });
    await server.close();
  });
});
