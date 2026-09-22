import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import {
  bindRepository,
  closeControlSession,
  createControlSession,
  InMemoryControlPlaneStore,
  introspectReadonlyCapability,
  issueReadonlyCapability,
  revokeReadonlyCapability,
  setActiveGoal,
} from "../src/controlPlaneService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import {
  exchangePluginHumanBearer,
  exchangeValidatedPluginHumanIdentity,
  type PluginHumanBearerExchangeRuntime,
} from "../src/pluginHumanBearerExchangeService.js";

const now = Date.parse("2026-07-19T00:00:00.000Z");
const secret = createSecretKey(new TextEncoder().encode("planloop-plugin-bearer-test-secret-32-bytes"));
const provider: ProviderCandidate = {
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
  verificationKey: secret,
};

async function humanBearer(overrides: Record<string, unknown> = {}, issuer = "https://idp.example"): Promise<string> {
  return new SignJWT({ sub: "human-1", ...overrides })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(issuer)
    .setAudience("planloop-cloud")
    .setIssuedAt(Math.floor(now / 1_000))
    .setExpirationTime(Math.floor(now / 1_000) + 300)
    .sign(secret);
}

async function authorityFixture(withRepository = true) {
  const devices = new InMemoryDeviceStore();
  const controlPlane = new InMemoryControlPlaneStore();
  await devices.saveDevice({
    id: "device-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    membershipId: "membership-1",
    publicKeyPem: "pem",
    status: "ACTIVE",
    lastHeartbeatAt: null,
  });
  await devices.registerEndpointAtomically({
    deviceId: "device-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    endpointIdentity: "endpoint_identity_123456",
  });
  controlPlane.addMembership("membership-1");
  if (withRepository) {
    controlPlane.addRepository({
      id: "repo-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      logicalKey: "planloop",
      displayName: "PlanLoop",
      normalizedRemoteIdentity: null,
      status: "ACTIVE",
    });
    controlPlane.addDeviceRepositoryDeclaration("membership-1", "repo-1", "workspace-1", "device-1");
  }
  const human = {
    subject: "human-1",
    normalizedIssuer: "https://idp.example",
    organizationId: "org-1",
    providerBindingId: "binding-1",
    tenantClaimValue: null,
    claims: {},
    userId: "human-1",
    membershipId: "membership-1",
    membershipActive: true,
  } as const;
  const session = await createControlSession(
    human,
    { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: "project_ref-01" },
    controlPlane,
    devices,
    now,
  );
  if (withRepository) {
    await bindRepository(session.id, "repo-1", controlPlane, now);
  }
  await setActiveGoal(session.id, "goal-1", controlPlane, now);

  const runtime: PluginHumanBearerExchangeRuntime = {
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: devices,
    controlPlaneStore: controlPlane,
    resolveMembership: vi.fn(async (identity, workspaceId) => {
      expect(identity.subject).toBe("human-1");
      expect(workspaceId).toBe("workspace-1");
      return { membershipActive: true, membershipId: "membership-1" };
    }),
    resolveRepositoryAlias: vi.fn(async ({ alias }) => ({
      repositoryId: alias === "planloop" ? "repo-1" : "repo-wrong",
      locationRevision: 1,
      registryRevision: 1,
      canonicalAlias: alias,
    })),
  };
  return { runtime, controlPlane, devices, session };
}

describe("Plugin human bearer Cloud capability exchange", () => {
  it("validates the external bearer and reuses endpoint/session/repository authority", async () => {
    const fixture = await authorityFixture();
    const result = await exchangePluginHumanBearer(
      await humanBearer(),
      { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
      fixture.runtime,
      now,
    );

    expect(result.exchangeVersion).toBe(1);
    expect(result.capabilityToken).toEqual(expect.any(String));
    await expect(introspectReadonlyCapability(result.capabilityToken, fixture.controlPlane, now + 1)).resolves.toMatchObject({
      sessionId: fixture.session.id,
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      activeGoalRef: "goal-1",
      scope: ["readonly_filesystem"],
    });
    expect(fixture.runtime.resolveMembership).toHaveBeenCalledTimes(1);
    expect(fixture.runtime.resolveRepositoryAlias).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      membershipId: "membership-1",
      deviceId: "device-1",
      alias: "planloop",
    });
  });

  it("fails closed before authority lookup when a bearer is missing or malformed", async () => {
    const fixture = await authorityFixture();
    await expect(exchangePluginHumanBearer("", { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" }, fixture.runtime, now)).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED", httpStatus: 401 });
    await expect(exchangePluginHumanBearer(`Bearer ${await humanBearer()}`, { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" }, fixture.runtime, now)).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED", httpStatus: 401 });
    expect(fixture.runtime.resolveMembership).not.toHaveBeenCalled();
  });

  it("rejects a valid bearer when endpoint identity is absent or malformed", async () => {
    const fixture = await authorityFixture();
    await expect(exchangePluginHumanBearer(
      await humanBearer(),
      { endpointIdentity: "", repositoryAlias: "planloop" },
      fixture.runtime,
      now,
    )).rejects.toMatchObject({ code: "INVALID_ENDPOINT_IDENTITY", httpStatus: 400 });
    await expect(exchangePluginHumanBearer(
      await humanBearer(),
      { endpointIdentity: "short", repositoryAlias: "planloop" },
      fixture.runtime,
      now,
    )).rejects.toMatchObject({ code: "INVALID_ENDPOINT_IDENTITY", httpStatus: 400 });
  });

  it("rejects Cloudflare Access as the Plugin authentication broker", async () => {
    const fixture = await authorityFixture();
    fixture.runtime.providerStore = new InMemoryProviderCandidateStore([{ ...provider, normalizedIssuer: "https://tenant.cloudflareaccess.com" }]);
    await expect(exchangePluginHumanBearer(
      await humanBearer({}, "https://tenant.cloudflareaccess.com"),
      { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
      fixture.runtime,
      now,
    )).rejects.toMatchObject({ code: "PLUGIN_EXTERNAL_IDP_FORBIDDEN", httpStatus: 403 });
  });

  it("does not let a valid bearer alone grant repository authority", async () => {
    const fixture = await authorityFixture(false);
    await expect(exchangePluginHumanBearer(
      await humanBearer(),
      { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
      fixture.runtime,
      now,
    )).rejects.toMatchObject({ code: "REPOSITORY_DECLARATION_REQUIRED", httpStatus: 403 });
  });

  it("rejects endpoint and membership mismatches through the shared Cloud authority path", async () => {
    const fixture = await authorityFixture();
    await expect(exchangePluginHumanBearer(
      await humanBearer(),
      { endpointIdentity: "unknown_endpoint_123456", repositoryAlias: "planloop" },
      fixture.runtime,
      now,
    )).rejects.toMatchObject({ code: "ENDPOINT_NOT_FOUND", httpStatus: 403 });

    fixture.runtime.resolveMembership = vi.fn(async () => ({ membershipActive: false, membershipId: null }));
    await expect(exchangePluginHumanBearer(
      await humanBearer(),
      { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
      fixture.runtime,
      now,
    )).rejects.toMatchObject({ code: "MEMBERSHIP_DEVICE_BINDING_INVALID", httpStatus: 403 });
  });

  it("rejects a revoked or inactive device before issuing a capability", async () => {
    const fixture = await authorityFixture();
    await fixture.devices.saveDevice({ ...(await fixture.devices.getDevice("device-1"))!, status: "INACTIVE" });
    await expect(exchangePluginHumanBearer(
      await humanBearer(),
      { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
      fixture.runtime,
      now,
    )).rejects.toMatchObject({ code: "DEVICE_NOT_ACTIVE", httpStatus: 403 });
  });

  it("rejects an inactive control session and never fabricates successor authority", async () => {
    const fixture = await authorityFixture();
    await closeControlSession(fixture.session.id, fixture.controlPlane, now + 1);
    await expect(exchangePluginHumanBearer(
      await humanBearer(),
      { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
      fixture.runtime,
      now + 2,
    )).rejects.toMatchObject({ code: "CONTROL_SESSION_NOT_FOUND", httpStatus: 403 });
  });

  it("rejects a selected repository that is not declared for the endpoint", async () => {
    const fixture = await authorityFixture();
    fixture.runtime.resolveRepositoryAlias = async () => ({
      repositoryId: "repo-wrong",
      locationRevision: 1,
      registryRevision: 1,
      canonicalAlias: "wrong-repository",
    });
    await expect(exchangePluginHumanBearer(
      await humanBearer(),
      { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "wrong-repository" },
      fixture.runtime,
      now,
    )).rejects.toMatchObject({ code: "REPOSITORY_DECLARATION_REQUIRED", httpStatus: 403 });
  });

  it("preserves revoked and expired capability fail-closed semantics", async () => {
    const fixture = await authorityFixture();
    const issued = await issueReadonlyCapability(fixture.session.id, { ttlSeconds: 1 }, fixture.controlPlane, now);
    await revokeReadonlyCapability(issued.capabilityId, fixture.controlPlane, now + 1);
    await expect(introspectReadonlyCapability(issued.token, fixture.controlPlane, now + 2)).rejects.toMatchObject({ code: "CAPABILITY_REVOKED" });

    const expired = await issueReadonlyCapability(fixture.session.id, { ttlSeconds: 1 }, fixture.controlPlane, now);
    await expect(introspectReadonlyCapability(expired.token, fixture.controlPlane, now + 1_001)).rejects.toMatchObject({ code: "CAPABILITY_EXPIRED" });
  });

  it("allows a route to reuse an already validated identity without revalidating bearer material", async () => {
    const fixture = await authorityFixture();
    const identity = {
      subject: "human-1",
      normalizedIssuer: "https://idp.example",
      organizationId: "org-1",
      providerBindingId: "binding-1",
      tenantClaimValue: null,
      claims: {},
    };
    const result = await exchangeValidatedPluginHumanIdentity(
      identity,
      { endpointIdentity: "endpoint_identity_123456", repositoryAlias: "planloop" },
      fixture.runtime,
      now,
    );
    expect(result.capabilityToken).toEqual(expect.any(String));
  });
});
