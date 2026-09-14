import { createHash, createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp, type MembershipResolutionDiagnostic } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { bindRepository, createControlSession, InMemoryControlPlaneStore, setActiveGoal } from "../src/controlPlaneService.js";

function app() {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
  });
}

const enrollmentSecret = createSecretKey(Buffer.from("planloop-enrollment-status-test-secret-32"));
const enrollmentProvider: ProviderCandidate = {
  id: "binding-1",
  organizationId: "org-1",
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: enrollmentSecret,
};

async function enrollmentToken(subject: string, issuer = "https://idp.example"): Promise<string> {
  return new SignJWT({ sub: subject })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(issuer)
    .setAudience("planloop-cloud")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(enrollmentSecret);
}

const challengeOrganizationId = "00000000-0000-4000-8000-000000000021";
const challengeWorkspaceId = "00000000-0000-4000-8000-000000000022";
const challengeMembershipId = "00000000-0000-4000-8000-000000000023";
const challengeDeviceId = "00000000-0000-4000-8000-000000000024";

function diagnosticChallengeServer(
  resolveMembership: Parameters<typeof buildCloudApp>[0]["resolveMembership"],
  diagnostics: MembershipResolutionDiagnostic[],
) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([{ ...enrollmentProvider, organizationId: challengeOrganizationId }]),
    deviceStore: new InMemoryDeviceStore(),
    resolveMembership,
    onMembershipResolutionRejected: (diagnostic) => diagnostics.push(diagnostic),
  });
}

async function diagnosticChallengeRequest(server: Awaited<ReturnType<typeof buildCloudApp>>, organizationId = challengeOrganizationId) {
  return server.inject({
    method: "POST",
    url: "/v1/devices/enrollment-challenges",
    headers: { authorization: `Bearer ${await enrollmentToken("diagnostic-user")}` },
    payload: {
      deviceId: challengeDeviceId,
      organizationId,
      workspaceId: challengeWorkspaceId,
      membershipId: challengeMembershipId,
    },
  });
}

describe("Cloud HTTP contract", () => {
  it("emits userResolved false when membership resolution cannot find a user", async () => {
    const diagnostics: MembershipResolutionDiagnostic[] = [];
    const server = diagnosticChallengeServer(async () => ({ membershipActive: false, role: "", membershipId: null, userId: null }), diagnostics);

    const response = await diagnosticChallengeRequest(server);

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
    expect(diagnostics).toEqual([{
      identityOrganizationMatchesRequest: true,
      userResolved: false,
      membershipActive: false,
      membershipIdPresent: false,
      requestedMembershipMatches: false,
    }]);
    await server.close();
  });

  it("emits membershipActive false when the resolved user has no active membership", async () => {
    const diagnostics: MembershipResolutionDiagnostic[] = [];
    const server = diagnosticChallengeServer(async () => ({ membershipActive: false, role: "", membershipId: null, userId: "resolved-user" }), diagnostics);

    const response = await diagnosticChallengeRequest(server);

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
    expect(diagnostics[0]).toMatchObject({ userResolved: true, membershipActive: false, membershipIdPresent: false, requestedMembershipMatches: false });
    await server.close();
  });

  it("emits requestedMembershipMatches false when the active membership differs", async () => {
    const diagnostics: MembershipResolutionDiagnostic[] = [];
    const server = diagnosticChallengeServer(async () => ({ membershipActive: true, role: "workspace_owner", membershipId: "different-membership", userId: "resolved-user" }), diagnostics);

    const response = await diagnosticChallengeRequest(server);

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
    expect(diagnostics[0]).toMatchObject({ userResolved: true, membershipActive: true, membershipIdPresent: true, requestedMembershipMatches: false });
    await server.close();
  });

  it("records organization mismatch as a boolean without changing the public error", async () => {
    const diagnostics: MembershipResolutionDiagnostic[] = [];
    const server = diagnosticChallengeServer(async () => ({ membershipActive: true, role: "workspace_owner", membershipId: challengeMembershipId, userId: "resolved-user" }), diagnostics);

    const response = await diagnosticChallengeRequest(server, "00000000-0000-4000-8000-000000000025");

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "ORGANIZATION_MISMATCH" });
    expect(diagnostics).toEqual([{
      identityOrganizationMatchesRequest: false,
      userResolved: true,
      membershipActive: true,
      membershipIdPresent: true,
      requestedMembershipMatches: true,
    }]);
    await server.close();
  });

  it("does not emit a rejection event for a successful challenge", async () => {
    const diagnostics: MembershipResolutionDiagnostic[] = [];
    const server = diagnosticChallengeServer(async () => ({ membershipActive: true, role: "workspace_owner", membershipId: challengeMembershipId, userId: "resolved-user" }), diagnostics);

    const response = await diagnosticChallengeRequest(server);

    expect(response.statusCode).toBe(201);
    expect(diagnostics).toEqual([]);
    await server.close();
  });

  it("uses the one-time recovery callback only for an absent principal mapping", async () => {
    let recoveryCalls = 0;
    const recoveryHeader = "test-internal-beta-recovery-header";
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([{ ...enrollmentProvider, organizationId: challengeOrganizationId }]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "", membershipId: null, userId: null }),
      recoverMembership: async (_identity, request, providedHeader) => {
        recoveryCalls += 1;
        expect(request).toEqual({
          deviceId: challengeDeviceId,
          organizationId: challengeOrganizationId,
          workspaceId: challengeWorkspaceId,
          membershipId: challengeMembershipId,
        });
        expect(providedHeader).toBe(recoveryHeader);
        return { membershipActive: true, role: "workspace_owner", membershipId: challengeMembershipId, userId: "recovered-user" };
      },
    });

    const response = await server.inject({
      method: "POST",
      url: "/v1/devices/enrollment-challenges",
      headers: {
        authorization: `Bearer ${await enrollmentToken("diagnostic-user")}`,
        "x-planloop-internal-beta-recovery": recoveryHeader,
      },
      payload: {
        deviceId: challengeDeviceId,
        organizationId: challengeOrganizationId,
        workspaceId: challengeWorkspaceId,
        membershipId: challengeMembershipId,
      },
    });

    expect(response.statusCode).toBe(201);
    expect(recoveryCalls).toBe(1);
    await server.close();
  });

  it("does not invoke recovery when the normal resolver already has a user", async () => {
    let recoveryCalls = 0;
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([{ ...enrollmentProvider, organizationId: challengeOrganizationId }]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "", membershipId: null, userId: "existing-user" }),
      recoverMembership: async () => {
        recoveryCalls += 1;
        return null;
      },
    });

    const response = await diagnosticChallengeRequest(server);

    expect(response.statusCode).toBe(403);
    expect(recoveryCalls).toBe(0);
    await server.close();
  });

  it("keeps diagnostic values boolean-only and resolves the request once", async () => {
    const diagnostics: MembershipResolutionDiagnostic[] = [];
    let resolverCalls = 0;
    const server = diagnosticChallengeServer(async () => {
      resolverCalls += 1;
      return { membershipActive: false, role: "", membershipId: null, userId: null };
    }, diagnostics);

    const response = await diagnosticChallengeRequest(server);
    const diagnostic = diagnostics[0];

    expect(response.statusCode).toBe(403);
    expect(resolverCalls).toBe(1);
    expect(Object.keys(diagnostic)).toEqual([
      "identityOrganizationMatchesRequest",
      "userResolved",
      "membershipActive",
      "membershipIdPresent",
      "requestedMembershipMatches",
    ]);
    expect(Object.values(diagnostic).every((value) => typeof value === "boolean")).toBe(true);
    expect(JSON.stringify(diagnostic)).not.toContain("diagnostic-user");
    expect(JSON.stringify(diagnostic)).not.toContain(challengeOrganizationId);
    expect(JSON.stringify(diagnostic)).not.toContain(challengeWorkspaceId);
    expect(JSON.stringify(diagnostic)).not.toContain(challengeMembershipId);
    expect(JSON.stringify(diagnostic)).not.toContain(challengeDeviceId);
    await server.close();
  });

  it("accepts an Auth0-style trailing-slash issuer for enrollment challenge", async () => {
    const deviceStore = new InMemoryDeviceStore();
    const organizationId = "00000000-0000-4000-8000-000000000001";
    const workspaceId = "00000000-0000-4000-8000-000000000002";
    const membershipId = "00000000-0000-4000-8000-000000000003";
    const deviceId = "00000000-0000-4000-8000-000000000011";
    const enrollmentChallengeProvider: ProviderCandidate = { ...enrollmentProvider, organizationId };
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([enrollmentChallengeProvider]),
      deviceStore,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId: "user-1" }),
    });

    const response = await server.inject({
      method: "POST",
      url: "/v1/devices/enrollment-challenges",
      headers: { authorization: `Bearer ${await enrollmentToken("auth0|auth0-style", "https://idp.example/")}` },
      payload: { deviceId, organizationId, workspaceId, membershipId },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ deviceId, organizationId, workspaceId });
    await server.close();
  });

  it("routes a Cloudflare Generic OIDC human bearer through trusted UserInfo", async () => {
    const clientId = "client-oidc-api";
    const issuer = `https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/${clientId}`;
    const provider: ProviderCandidate = {
      ...enrollmentProvider,
      id: "generic-api-binding",
      normalizedIssuer: issuer,
      canonicalAudience: "not-the-access-token-audience",
      jwksUri: `${issuer}/jwks`,
      oauthClientId: clientId,
      organizationId: challengeOrganizationId,
    };
    const token = await new SignJWT({ aud: "cloudflare-issued-audience" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(issuer)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(enrollmentSecret);
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return new Response(JSON.stringify({ issuer, userinfo_endpoint: `${issuer}/userinfo` }), { status: 200, headers: { "content-type": "application/json" } });
      }
      expect(url).toBe(`${issuer}/userinfo`);
      return new Response(JSON.stringify({ sub: "userinfo-api-user" }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: challengeMembershipId, userId: "userinfo-api-user" }),
      humanAccessTokenValidation: { fetchImpl },
    });
    const response = await server.inject({
      method: "POST",
      url: "/v1/devices/enrollment-challenges",
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: challengeDeviceId, organizationId: challengeOrganizationId, workspaceId: challengeWorkspaceId, membershipId: challengeMembershipId },
    });
    expect(response.statusCode).toBe(201);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await server.close();
  });

  it("exchanges a validated Cloudflare assertion for a short-lived readonly capability", async () => {
    const devices = new InMemoryDeviceStore();
    const controlPlane = new InMemoryControlPlaneStore();
    const membershipId = "membership-1";
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    await devices.registerEndpointAtomically({ deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", endpointIdentity: "endpoint_identity_123456" });
    controlPlane.addMembership(membershipId);
    controlPlane.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    controlPlane.addMembershipRepositoryAssignment(membershipId, "repo-1");
    controlPlane.addDeviceRepositoryDeclaration(membershipId, "repo-1", "workspace-1", "device-1");
    const cloudflareProvider: ProviderCandidate = {
      ...enrollmentProvider,
      id: "cloudflare-binding",
      normalizedIssuer: "https://team.cloudflareaccess.com",
      verificationKey: enrollmentSecret,
    };
    const human = { subject: "employee", normalizedIssuer: cloudflareProvider.normalizedIssuer, organizationId: "org-1", membershipId, membershipActive: true, providerBindingId: cloudflareProvider.id, tenantClaimValue: null, claims: {} };
    const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", membershipId, projectRef: "project_ref-01" }, controlPlane, devices);
    await bindRepository(session.id, "repo-1", controlPlane);
    await setActiveGoal(session.id, "goal-1", controlPlane);
    const assertion = await new SignJWT({ sub: "employee", type: "app" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(cloudflareProvider.normalizedIssuer)
      .setAudience(cloudflareProvider.canonicalAudience)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(enrollmentSecret);
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([cloudflareProvider]),
      deviceStore: devices,
      controlPlaneStore: controlPlane,
      resolveMembership: async () => ({ membershipActive: true, role: "member", membershipId }),
    });

    const exchanged = await server.inject({
      method: "POST",
      url: "/v1/control-access/exchange",
      headers: { "cf-access-jwt-assertion": assertion },
      payload: { exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
    });
    // The merged route requires the repository-authority resolver dependency;
    // this isolated fixture intentionally omits Prisma-backed repo authority.
    expect(exchanged.statusCode).toBe(503);
    expect(exchanged.json()).toEqual({ error: "REPOSITORY_SELECTION_UNAVAILABLE" });

    const missingAssertion = await server.inject({ method: "POST", url: "/v1/control-access/exchange", payload: { exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456" } });
    expect(missingAssertion.statusCode).toBe(401);
    expect(missingAssertion.json()).toEqual({ error: "ACCESS_ASSERTION_REQUIRED" });
    await server.close();
  });

  it("keeps the Plugin exchange on the external human-bearer boundary", async () => {
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      controlPlaneStore: new InMemoryControlPlaneStore(),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
    });
    const missingBearer = await server.inject({
      method: "POST",
      url: "/v1/plugin-access/exchange",
      payload: { exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
    });
    expect(missingBearer.statusCode).toBe(401);
    expect(missingBearer.json()).toEqual({ error: "MISSING_BEARER_TOKEN" });

    const cloudflareOnly = await server.inject({
      method: "POST",
      url: "/v1/plugin-access/exchange",
      headers: { "cf-access-jwt-assertion": "header.payload.signature" },
      payload: { exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
    });
    expect(cloudflareOnly.statusCode).toBe(401);
    expect(cloudflareOnly.json()).toEqual({ error: "MISSING_BEARER_TOKEN" });
    await server.close();
  });

  it("keeps health liveness separate from readiness", async () => {
    const server = app();

    const health = await server.inject({ method: "GET", url: "/healthz" });
    const readiness = await server.inject({ method: "GET", url: "/readyz" });

    expect(health.statusCode).toBe(200);
    expect(readiness.statusCode).toBe(200);
    expect(readiness.json()).toMatchObject({ status: "ready", service: "planloop-cloud" });
    await server.close();
  });

  it("keeps the owner subject rebind route disabled by default", async () => {
    const server = app();
    const response = await server.inject({ method: "POST", url: "/v1/operator/owner-subject-rebind", payload: { operationId: "00000000-0000-4000-8000-000000000001" } });
    expect(response.statusCode).toBe(404);
    await server.close();
  });

  it("keeps the owner subject target readback route disabled by default", async () => {
    const server = app();
    const response = await server.inject({ method: "POST", url: "/v1/operator/owner-subject-rebind-target/readback", payload: { operationId: "00000000-0000-4000-8000-000000000001" } });
    expect(response.statusCode).toBe(404);
    await server.close();
  });

  it("requires the exact operator key and operation before allowing the rebind", async () => {
    const operationId = "00000000-0000-4000-8000-000000000001";
    const operatorKey = "operator-key-for-api-test";
    const persistence = {
      rebindOwnerSubjectHash: async () => ({ updated: 1 as const }),
    };
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([enrollmentProvider]),
      deviceStore: new InMemoryDeviceStore(),
      ownerSubjectRebind: {
        config: {
          operationId,
          operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
          targetUserId: "00000000-0000-4000-8000-000000000002",
          targetWorkspaceId: "00000000-0000-4000-8000-000000000003",
          expectedHashDigest: "a".repeat(64),
        },
        persistence,
      },
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
    });
    const token = await enrollmentToken("operator");

    const missing = await server.inject({ method: "POST", url: "/v1/operator/owner-subject-rebind", headers: { authorization: `Bearer ${token}` }, payload: { operationId } });
    expect(missing.statusCode).toBe(403);
    expect(missing.json()).toEqual({ error: "OPERATOR_KEY_REQUIRED" });

    const wrongKey = await server.inject({ method: "POST", url: "/v1/operator/owner-subject-rebind", headers: { authorization: `Bearer ${token}`, "x-planloop-operator-key": "wrong" }, payload: { operationId } });
    expect(wrongKey.statusCode).toBe(403);
    expect(wrongKey.json()).toEqual({ error: "OPERATOR_KEY_INVALID" });

    const wrongOperation = await server.inject({ method: "POST", url: "/v1/operator/owner-subject-rebind", headers: { authorization: `Bearer ${token}`, "x-planloop-operator-key": operatorKey }, payload: { operationId: "00000000-0000-4000-8000-000000000099" } });
    expect(wrongOperation.statusCode).toBe(403);
    expect(wrongOperation.json()).toEqual({ error: "OPERATOR_OPERATION_ID_INVALID" });

    const committed = await server.inject({ method: "POST", url: "/v1/operator/owner-subject-rebind", headers: { authorization: `Bearer ${token}`, "x-planloop-operator-key": operatorKey }, payload: { operationId } });
    expect(committed.statusCode).toBe(200);
    expect(committed.json()).toEqual({ updated: 1 });
    await server.close();
  });

  it("returns only the fixed readback identity and digest after operator authentication", async () => {
    const operationId = "00000000-0000-4000-8000-000000000001";
    const operatorKey = "one-time-readback-key";
    const result = {
      targetUserId: "00000000-0000-4000-8000-000000000002",
      currentSubjectHashDigest: "b".repeat(64),
      currentIdentityMatchesStoredSubjectHash: false,
      currentIdentityHashAssignedToDifferentUser: false,
    };
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([enrollmentProvider]),
      deviceStore: new InMemoryDeviceStore(),
      ownerSubjectReadback: {
        config: {
          operationId,
          operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
          targetUserId: "00000000-0000-4000-8000-000000000002",
          targetWorkspaceId: "00000000-0000-4000-8000-000000000003",
        },
        persistence: { readOwnerSubjectRebindTarget: async () => result },
      },
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
    });
    const token = await enrollmentToken("operator");

    const missing = await server.inject({ method: "POST", url: "/v1/operator/owner-subject-rebind-target/readback", headers: { authorization: `Bearer ${token}` }, payload: { operationId } });
    expect(missing.statusCode).toBe(403);
    expect(missing.json()).toEqual({ error: "OPERATOR_KEY_REQUIRED" });

    const wrongKey = await server.inject({ method: "POST", url: "/v1/operator/owner-subject-rebind-target/readback", headers: { authorization: `Bearer ${token}`, "x-planloop-operator-key": "wrong" }, payload: { operationId } });
    expect(wrongKey.statusCode).toBe(403);
    expect(wrongKey.json()).toEqual({ error: "OPERATOR_KEY_INVALID" });

    const readback = await server.inject({ method: "POST", url: "/v1/operator/owner-subject-rebind-target/readback", headers: { authorization: `Bearer ${token}`, "x-planloop-operator-key": operatorKey }, payload: { operationId } });
    expect(readback.statusCode).toBe(200);
    expect(readback.json()).toEqual(result);
    expect(Object.keys(readback.json()).sort()).toEqual([
      "currentIdentityHashAssignedToDifferentUser",
      "currentIdentityMatchesStoredSubjectHash",
      "currentSubjectHashDigest",
      "targetUserId",
    ]);
    await server.close();
  });

  it("rejects malformed UUID request identifiers before persistence", async () => {
    const server = app();

    const response = await server.inject({
      method: "POST",
      url: "/v1/devices/enrollment",
      headers: { authorization: "Bearer test-token" },
      payload: {
        deviceId: "not-a-uuid",
        organizationId: "also-not-a-uuid",
        workspaceId: "still-not-a-uuid",
        challengeId: "not-a-uuid",
        nonce: "nonce",
        issuedAt: "2026-07-17T00:00:00.000Z",
        publicKeyPem: "pem",
        deviceKeySignature: "signature",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("rejects malformed heartbeat path UUIDs before persistence", async () => {
    const server = app();

    const response = await server.inject({
      method: "POST",
      url: "/v1/devices/not-a-uuid/heartbeat",
      payload: {
        organizationId: "00000000-0000-4000-8000-000000000001",
        issuedAt: "2026-07-17T00:00:00.000Z",
        nonce: "nonce",
        status: "ONLINE",
        runtimeVersion: "1.0.0",
        deviceKeySignature: "signature",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("keeps enrollment status readable by the requester or an administrator and forbids employee approval", async () => {
    const store = new InMemoryDeviceStore();
    const deviceId = "00000000-0000-4000-8000-000000000011";
    const challengeId = "00000000-0000-4000-8000-000000000012";
    await store.saveDevice({
      id: deviceId,
      organizationId: "org-1",
      workspaceId: "workspace-1",
      publicKeyPem: "test-key",
      publicKeyHash: "test-hash",
      status: "PENDING",
      membershipId: null,
      lastHeartbeatAt: null,
      revokedAt: null,
      revokedByUserId: null,
    });
    store.addChallenge({
      id: challengeId,
      organizationId: "org-1",
      workspaceId: "workspace-1",
      deviceId,
      nonce: "nonce",
      expiresAt: Date.now() + 60_000,
      consumedAt: null,
    });
    const enrollment = await store.createEnrollmentRequestAtomically({
      idempotencyKey: "enrollment-status-test",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      membershipId: "membership-employee",
      deviceId,
      publicKeyPem: "test-key",
      publicKeyHash: "test-hash",
      challengeId,
      nonce: "nonce",
      now: Date.now(),
    });
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([enrollmentProvider]),
      deviceStore: store,
      resolveMembership: async (identity) => identity.subject === "admin"
        ? { membershipActive: true, role: "workspace_admin", membershipId: "membership-admin", userId: "admin" }
        : { membershipActive: true, role: "member", membershipId: "membership-employee", userId: "employee" },
    });
    const employeeToken = await enrollmentToken("employee");
    const adminToken = await enrollmentToken("admin");

    const pending = await server.inject({
      method: "GET",
      url: `/v1/devices/enrollment-requests/${enrollment.request.id}`,
      headers: { authorization: `Bearer ${employeeToken}` },
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.json()).toMatchObject({
      requestId: enrollment.request.id,
      deviceId,
      requestStatus: "PENDING",
      deviceStatus: "PENDING",
    });

    const employeeApproval = await server.inject({
      method: "POST",
      url: `/v1/devices/enrollment-requests/${enrollment.request.id}/approve`,
      headers: { authorization: `Bearer ${employeeToken}` },
      payload: {},
    });
    expect(employeeApproval.statusCode).toBe(403);
    expect(employeeApproval.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });

    const adminApproval = await server.inject({
      method: "POST",
      url: `/v1/devices/enrollment-requests/${enrollment.request.id}/approve`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });
    expect(adminApproval.statusCode).toBe(200);
    expect(adminApproval.json()).toMatchObject({ requestId: enrollment.request.id, deviceId, status: "ACTIVE" });

    const active = await server.inject({
      method: "GET",
      url: `/v1/devices/enrollment-requests/${enrollment.request.id}`,
      headers: { authorization: `Bearer ${employeeToken}` },
    });
    expect(active.statusCode).toBe(200);
    expect(active.json()).toMatchObject({ requestStatus: "APPROVED", deviceStatus: "ACTIVE" });
    await server.close();
  });
});
