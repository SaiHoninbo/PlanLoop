import { describe, expect, it, vi } from "vitest";
import {
  parseControlAuthoritySnapshotV2,
  type CapabilityPolicyRequestV2,
  type SourceRecordV1,
} from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import type { CloudSourcesRuntimeV1 } from "../src/sourcesService.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";

const organizationId = "00000000-0000-4000-8000-000000000801";
const workspaceId = "00000000-0000-4000-8000-000000000802";
const userId = "00000000-0000-4000-8000-000000000803";
const membershipId = "00000000-0000-4000-8000-000000000804";
const sessionId = "00000000-0000-4000-8000-000000000805";

const capabilityRequest: CapabilityPolicyRequestV2 = {
  capabilityId: "EXTERNAL_MCP_CONNECTORS",
  workspaceId,
  sessionId,
  deviceId: "device-source-v1",
  repositoryId: "repository-source-v1",
  goalRef: "goal-source-v1",
  authorityRevision: 5,
};

function authoritySnapshot(allow = true) {
  const issuedAt = new Date(Date.now() - 60_000).toISOString();
  const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
  return parseControlAuthoritySnapshotV2({
    snapshotVersion: 2,
    sessionId: capabilityRequest.sessionId,
    workspaceId,
    deviceId: capabilityRequest.deviceId,
    repositoryId: capabilityRequest.repositoryId,
    canonicalAlias: "planloop",
    canonicalRepoPathHash: "b".repeat(64),
    locationRevision: 1,
    registryRevision: 1,
    activeGoalRef: capabilityRequest.goalRef,
    authorityRevision: capabilityRequest.authorityRevision,
    defaultEffect: "DENY",
    issuedAt,
    expiresAt,
    capabilities: allow ? [{
      capabilityId: capabilityRequest.capabilityId,
      effect: "ALLOW",
      binding: {
        workspaceId,
        sessionId: capabilityRequest.sessionId,
        deviceId: capabilityRequest.deviceId,
        repositoryId: capabilityRequest.repositoryId,
        goalRef: capabilityRequest.goalRef,
      },
      authorityRevision: capabilityRequest.authorityRevision,
      issuedAt,
      expiresAt,
    }] : [],
  });
}

function record(id: string, informationClass: "PUBLIC" | "WORKSPACE" | "RESTRICTED" = "WORKSPACE"): SourceRecordV1 {
  const realitySourceId = `source-${id}`;
  const connectionId = `connection-${id}`;
  const resourceId = `resource-${id}`;
  const bindingId = `binding-${id}`;
  const observationId = `observation-${id}`;
  const evidenceId = `evidence-${id}`;
  const observedAt = new Date(Date.now() - 1_000).toISOString();
  const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
  return {
    connection: { version: 1, connectionId, workspaceId, provider: "GITHUB", externalIdentity: `https://github.com/acme/${id}` },
    resource: { version: 1, resourceId, connectionId, externalResourceId: `repo-${id}`, resourceKind: "repository", displayName: `GitHub ${id}`, informationClass },
    realitySource: { version: 1, realitySourceId, connectionId, resourceId, authorityReference: `authority-${id}` },
    factCapabilities: [{
      version: 1,
      sourceFactCapabilityId: `fact-${id}`,
      realitySourceId,
      factType: "release-status",
      informationClass,
      allowedPurposes: ["ADMIN_READ", "PM_READ"],
      evidenceClass: "OBSERVED_SOURCE_FACT",
      derivationAllowed: true,
    }],
    binding: { version: 1, bindingId, workspaceId, membershipId, realitySourceId, authorityReference: `authority-${id}`, authorityRevision: 5 },
    observation: {
      version: 1,
      observationId,
      bindingId,
      realitySourceId,
      observedAt,
      evidence: { id: evidenceId, payloadDigest: "a".repeat(64), observedAt, sourceRef: realitySourceId },
      facts: [{ sourceFactCapabilityId: `fact-${id}`, factType: "release-status", value: `${id} release is current` }],
    },
    policy: { version: 1, policyId: `policy-${id}`, workspaceId, allowedProviders: ["GITHUB"], allowedPurposes: ["ADMIN_READ", "PM_READ"], maxObservationAgeMs: 60 * 60 * 1000, expiresAt },
    informationPolicy: { version: 1, informationPolicyId: `information-policy-${id}`, workspaceId, allowedClasses: ["PUBLIC", "WORKSPACE"], allowedPurposes: ["ADMIN_READ", "PM_READ"], derivationAllowed: true, expiresAt },
  };
}

async function setup(input: {
  role?: string;
  active?: boolean;
  capabilityAllowed?: boolean;
  records?: readonly SourceRecordV1[];
  runtimeConfigured?: boolean;
} = {}) {
  const nativeHumanAuth = createNativeApiTestRuntime(organizationId, { userId, membershipId, email: "sources@example.test" });
  const bearer = await issueNativeApiTestBearer(organizationId, userId, { membershipId, email: "sources@example.test" });
  const resolveMembership = vi.fn(async () => ({
    membershipActive: input.active ?? true,
    role: input.role ?? "workspace_member",
    membershipId,
    userId,
  }));
  const resolveAuthority = vi.fn(async () => ({
    capabilityRequest,
    authoritySnapshot: authoritySnapshot(input.capabilityAllowed ?? true),
  }));
  const listForMembership = vi.fn(async () => input.records ?? [record("visible"), record("hidden", "RESTRICTED")]);
  const sourcesRuntime: CloudSourcesRuntimeV1 = { resolveAuthority, listForMembership };
  const app = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    nativeHumanAuth,
    resolveMembership,
    ...(input.runtimeConfigured === false ? {} : { sourcesRuntime }),
  });
  return { app, bearer, resolveMembership, resolveAuthority, listForMembership };
}

describe("Cloud Sources authorized projection API", () => {
  it("requires the existing human bearer and active workspace membership before reading Sources", async () => {
    const fixture = await setup({ active: false });
    try {
      const anonymous = await fixture.app.inject({
        method: "GET",
        url: `/v1/sources/projection?workspaceId=${workspaceId}&sessionId=${capabilityRequest.sessionId}&surface=WEB_PM`,
      });
      expect(anonymous.statusCode).toBe(401);
      expect(fixture.resolveMembership).not.toHaveBeenCalled();
      expect(fixture.listForMembership).not.toHaveBeenCalled();

      const denied = await fixture.app.inject({
        method: "GET",
        url: `/v1/sources/projection?workspaceId=${workspaceId}&sessionId=${capabilityRequest.sessionId}&surface=WEB_PM`,
        headers: { authorization: `Bearer ${fixture.bearer}` },
      });
      expect(denied.statusCode).toBe(403);
      expect(fixture.resolveAuthority).not.toHaveBeenCalled();
      expect(fixture.listForMembership).not.toHaveBeenCalled();
    } finally {
      await fixture.app.close();
    }
  });

  it("returns only authorized facts and hides restricted sources from PM counts and relevance", async () => {
    const fixture = await setup();
    try {
      const response = await fixture.app.inject({
        method: "GET",
        url: `/v1/sources/projection?workspaceId=${workspaceId}&sessionId=${capabilityRequest.sessionId}&surface=WEB_PM&q=visible`,
        headers: { authorization: `Bearer ${fixture.bearer}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as { projection: { sources: unknown[]; summary: { visibleSourceCount: number; visibleFactCount: number; visibleCapabilityCount: number; coverage: number | null } } };
      expect(body.projection.sources).toHaveLength(1);
      expect(body.projection.summary).toEqual({ visibleSourceCount: 1, visibleFactCount: 1, visibleCapabilityCount: 1, coverage: 1 });
      expect(response.body).not.toContain("hidden");
      expect(response.body).not.toContain("RESTRICTED");
      expect(fixture.resolveMembership).toHaveBeenCalledTimes(1);
      expect(fixture.resolveAuthority).toHaveBeenCalledTimes(1);
      expect(fixture.listForMembership).toHaveBeenCalledWith({ workspaceId, membershipId });
    } finally {
      await fixture.app.close();
    }
  });

  it("requires the existing admin role for the Cloud Admin projection", async () => {
    const fixture = await setup({ role: "workspace_member" });
    try {
      const response = await fixture.app.inject({
        method: "GET",
        url: `/v1/sources/projection?workspaceId=${workspaceId}&sessionId=${capabilityRequest.sessionId}&surface=CLOUD_ADMIN`,
        headers: { authorization: `Bearer ${fixture.bearer}` },
      });
      expect(response.statusCode).toBe(403);
      expect(fixture.resolveAuthority).not.toHaveBeenCalled();
      expect(fixture.listForMembership).not.toHaveBeenCalled();
    } finally {
      await fixture.app.close();
    }
  });

  it("serves the Cloud Admin projection only after the existing admin and connector-capability checks", async () => {
    const fixture = await setup({ role: "workspace_admin" });
    try {
      const response = await fixture.app.inject({
        method: "GET",
        url: `/v1/sources/projection?workspaceId=${workspaceId}&sessionId=${capabilityRequest.sessionId}&surface=CLOUD_ADMIN&q=visible`,
        headers: { authorization: `Bearer ${fixture.bearer}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as { projection: { surface: string; sources: unknown[]; summary: { visibleSourceCount: number } } };
      expect(body.projection.surface).toBe("CLOUD_ADMIN");
      expect(body.projection.sources).toHaveLength(1);
      expect(body.projection.summary.visibleSourceCount).toBe(1);
      expect(response.body).not.toContain("hidden");
      expect(fixture.resolveAuthority).toHaveBeenCalledTimes(1);
      expect(fixture.listForMembership).toHaveBeenCalledWith({ workspaceId, membershipId });
    } finally {
      await fixture.app.close();
    }
  });

  it("checks existing capability authority before loading source records", async () => {
    const fixture = await setup({ capabilityAllowed: false });
    try {
      const response = await fixture.app.inject({
        method: "GET",
        url: `/v1/sources/projection?workspaceId=${workspaceId}&sessionId=${capabilityRequest.sessionId}&surface=WEB_PM`,
        headers: { authorization: `Bearer ${fixture.bearer}` },
      });
      expect(response.statusCode).toBe(403);
      expect(fixture.resolveAuthority).toHaveBeenCalledTimes(1);
      expect(fixture.listForMembership).not.toHaveBeenCalled();
    } finally {
      await fixture.app.close();
    }
  });

  it("fails closed with runtime unavailable instead of returning an empty synthetic projection", async () => {
    const fixture = await setup({ runtimeConfigured: false });
    try {
      const response = await fixture.app.inject({
        method: "GET",
        url: `/v1/sources/projection?workspaceId=${workspaceId}&sessionId=${capabilityRequest.sessionId}&surface=WEB_PM`,
        headers: { authorization: `Bearer ${fixture.bearer}` },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "SOURCES_RUNTIME_NOT_READY" });
      expect(fixture.resolveMembership).toHaveBeenCalledTimes(1);
      expect(fixture.listForMembership).not.toHaveBeenCalled();
    } finally {
      await fixture.app.close();
    }
  });
});
