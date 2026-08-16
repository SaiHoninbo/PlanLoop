import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalAuthoritySnapshotRequestBytes,
  type AuthoritySnapshotRequest,
} from "@planloop/shared-contracts";
import {
  bindRepository,
  closeControlSession,
  createControlSession,
  InMemoryControlPlaneStore,
  setActiveGoal,
} from "../src/controlPlaneService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import {
  InMemoryAuthoritySnapshotStore,
  issueAuthoritySnapshot,
} from "../src/authoritySnapshotService.js";
import { buildCloudApp } from "../src/app.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const now = Date.parse("2026-07-19T00:00:00.000Z");
const human = {
  subject: "user-1",
  normalizedIssuer: "https://idp.example",
  organizationId: "org-1",
  membershipId: "membership-1",
  membershipActive: true,
  providerBindingId: "binding-1",
  tenantClaimValue: null,
  claims: {},
  userId: "user-1",
};

function signedRequest(
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  input: Omit<AuthoritySnapshotRequest, "deviceKeySignature">,
): AuthoritySnapshotRequest {
  return {
    ...input,
    deviceKeySignature: sign(null, Buffer.from(canonicalAuthoritySnapshotRequestBytes(input)), privateKey).toString("base64url"),
  };
}

async function setup() {
  const keyPair = generateKeyPairSync("ed25519");
  const deviceId = randomUUID();
  const devices = new InMemoryDeviceStore();
  await devices.saveDevice({
    id: deviceId,
    organizationId: "org-1",
    workspaceId: "workspace-1",
    membershipId: "membership-1",
    publicKeyPem: keyPair.publicKey.export({ type: "spki", format: "pem" }).toString(),
    status: "ACTIVE",
    lastHeartbeatAt: null,
  });
  const store = new InMemoryControlPlaneStore();
  store.addMembership("membership-1");
  const repositoryId = randomUUID();
  store.addRepository({
    id: repositoryId,
    organizationId: "org-1",
    workspaceId: "workspace-1",
    logicalKey: "planloop",
    displayName: "PlanLoop",
    normalizedRemoteIdentity: null,
    status: "ACTIVE",
  });
  store.addMembershipRepositoryAssignment("membership-1", repositoryId);
  store.addDeviceRepositoryDeclaration("membership-1", repositoryId, "workspace-1", deviceId);
  const session = await createControlSession(human, {
    workspaceId: "workspace-1",
    deviceId,
    membershipId: "membership-1",
    projectRef: "project_ref-01",
  }, store, devices);
  await bindRepository(session.id, repositoryId, store);
  await setActiveGoal(session.id, "PL_CONTROL_PLANE_G1", store);
  const authority = new InMemoryAuthoritySnapshotStore(store, devices);

  function request(overrides: Partial<Omit<AuthoritySnapshotRequest, "deviceKeySignature">> = {}) {
    return signedRequest(keyPair.privateKey, {
      snapshotRequestVersion: 1,
      deviceId,
      sessionId: session.id,
      requestId: randomUUID(),
      runId: "PLCP-20260719-S2A-01",
      purpose: "PLAN_IDENTITY_VERIFY",
      expectedAuthorityRevision: session.authorityRevision + 2,
      issuedAt: new Date(now).toISOString(),
      nonce: randomUUID(),
      httpMethod: "POST",
      requestPath: `/v1/control-sessions/${session.id}/authority-snapshot`,
      ...overrides,
    });
  }

  return { keyPair, deviceId, devices, store, session, authority, request };
}

describe("S2A device-proof authority snapshots", () => {
  it("returns ACTIVE_AUTHORITY only for complete current active identity", async () => {
    const fixture = await setup();
    const snapshot = await issueAuthoritySnapshot(fixture.request(), fixture.authority, now);
    expect(snapshot).toMatchObject({
      snapshotKind: "ACTIVE_AUTHORITY",
      projectId: "project_ref-01",
      repositoryId: expect.any(String),
      activeGoalRef: "PL_CONTROL_PLANE_G1",
      authorityRevision: 3,
      expectedAuthorityRevision: 3,
      classificationReasons: [],
    });
  });

  it("returns a non-authorizing tombstone for closure state and preserves revision evidence", async () => {
    const fixture = await setup();
    await closeControlSession(fixture.session.id, fixture.store, now, "user-1");
    const snapshot = await issueAuthoritySnapshot(fixture.request({
      purpose: "CLOSURE_INTAKE",
      expectedAuthorityRevision: 3,
    }), fixture.authority, now + 1_000);
    expect(snapshot).toMatchObject({
      snapshotKind: "CLOSURE_TOMBSTONE",
      authorityRevision: 4,
      expectedAuthorityRevision: 3,
      authorityUsable: false,
      closureSuccessAuthorized: false,
      executionAuthorized: false,
    });
    expect(snapshot.classificationReasons).toEqual(expect.arrayContaining(["SESSION_CLOSED", "STALE_AUTHORITY_REVISION"]));
  });

  it("consumes a valid proof nonce even when normal authority is rejected", async () => {
    const fixture = await setup();
    const request = fixture.request({ expectedAuthorityRevision: 2 });
    await expect(issueAuthoritySnapshot(request, fixture.authority, now)).rejects.toMatchObject({ code: "STALE_AUTHORITY_REVISION" });
    expect(fixture.authority.getConsumedNonces()).toHaveLength(1);
    await expect(issueAuthoritySnapshot(request, fixture.authority, now)).rejects.toMatchObject({ code: "AUTHORITY_SNAPSHOT_REPLAY" });
  });

  it("does not consume a nonce for invalid signature or stale proof", async () => {
    const fixture = await setup();
    const invalid = { ...fixture.request(), deviceKeySignature: "A".repeat(86) };
    await expect(issueAuthoritySnapshot(invalid, fixture.authority, now)).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
    const stale = fixture.request({ issuedAt: "2020-01-01T00:00:00.000Z" });
    await expect(issueAuthoritySnapshot(stale, fixture.authority, now)).rejects.toMatchObject({ code: "STALE_DEVICE_PROOF" });
    expect(fixture.authority.getConsumedNonces()).toHaveLength(0);
  });

  it("allows a valid enrolled revoked device proof only to classify closure", async () => {
    const fixture = await setup();
    const device = await fixture.devices.getDevice(fixture.deviceId);
    await fixture.devices.saveDevice({ ...device!, status: "REVOKED" });
    await expect(issueAuthoritySnapshot(fixture.request(), fixture.authority, now)).rejects.toMatchObject({ code: "DEVICE_NOT_ACTIVE" });
    const tombstone = await issueAuthoritySnapshot(fixture.request({ purpose: "CLOSURE_INTAKE" }), fixture.authority, now);
    expect(tombstone.snapshotKind).toBe("CLOSURE_TOMBSTONE");
    expect(tombstone.classificationReasons).toContain("DEVICE_REVOKED");
  });

  it("exposes the device-proof snapshot through the unauthenticated proof route", async () => {
    const fixture = await setup();
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: fixture.devices,
      authoritySnapshotStore: fixture.authority,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
    });
    const request = fixture.request({
      issuedAt: new Date().toISOString(),
      requestPath: `/v1/control-sessions/${fixture.session.id}/authority-snapshot`,
    });
    const response = await app.inject({
      method: "POST",
      url: `/v1/control-sessions/${fixture.session.id}/authority-snapshot`,
      payload: request,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      snapshotKind: "ACTIVE_AUTHORITY",
      sessionId: fixture.session.id,
      projectId: "project_ref-01",
    });
    await app.close();
  });

  it("rejects a proof whose body session differs from the route session", async () => {
    const fixture = await setup();
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: fixture.devices,
      authoritySnapshotStore: fixture.authority,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
    });
    const request = fixture.request({
      issuedAt: new Date().toISOString(),
      sessionId: randomUUID(),
    });
    const response = await app.inject({
      method: "POST",
      url: `/v1/control-sessions/${fixture.session.id}/authority-snapshot`,
      payload: request,
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    expect(fixture.authority.getConsumedNonces()).toHaveLength(0);
    await app.close();
  });
});
