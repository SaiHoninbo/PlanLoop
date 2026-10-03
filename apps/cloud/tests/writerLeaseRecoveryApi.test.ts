import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createSecretKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { InMemoryWriterLeaseCustodyStore } from "../src/writerLeaseRecoveryService.js";
import { computeWriterLeaseDigest } from "@planloop/shared-contracts";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const jobId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "binding-0809";
const lease = {
  contractVersion: 1 as const,
  messageType: "writer.lease" as const,
  leaseId: "lease-0809",
  ownerId: "writer-0809",
  repositoryBindingId,
  executionRunId: "99999999-9999-4999-8999-999999999999",
  scopeDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  expectedHead: "596d4c567197159cf66e525292a3c659f05e0871",
  allowedRelativePaths: ["apps/browser-extension/src", "apps/cloud/src", "packages/shared-contracts"],
  issuedAt: "2026-08-27T00:00:00.000Z",
  expiresAt: "2026-08-27T01:00:00.000Z",
  renewBy: "2026-08-27T00:50:00.000Z",
  epoch: 3,
  fencingToken: 7,
};
const secret = createSecretKey(Buffer.from("writer-recovery-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "writer-recovery-provider",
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

async function token(): Promise<string> {
  return issueNativeApiTestBearer(provider.organizationId, "55555555-5555-4555-8555-555555555555");
}

function app(store?: InMemoryWriterLeaseCustodyStore) {
  return buildCloudApp({
    nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: new InMemoryDeviceStore(),
    ...(store ? { writerLeaseCustody: store } : {}),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", membershipId: "88888888-8888-4888-8888-888888888888", userId: "55555555-5555-4555-8555-555555555555" }),
  });
}

function recoveryPayload(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId,
    repositoryBindingId,
    leaseId: lease.leaseId,
    expectedEpoch: lease.epoch,
    expectedFencingToken: lease.fencingToken,
    expectedLeaseDigest: computeWriterLeaseDigest(lease),
    canonicalHead: lease.expectedHead,
    canonicalStatusDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    fencedWorktreeDigests: ["cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"],
    overlappingPaths: ["apps/browser-extension/src/content/chatgpt/quickActionBar.ts"],
    idempotencyKey: "recovery-api-0809",
    ...overrides,
  };
}

describe("Writer lease custody recovery HTTP boundary", () => {
  it("exposes steady-state authority readback separately from orphan recovery", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const server = app(store);
    const response = await server.inject({ method: "GET", url: `/v1/writer-leases/authority?workspaceId=${workspaceId}&repositoryBindingId=${repositoryBindingId}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({ messageType: "writer.lease.custody.readback", repositoryBindingId });
    await server.close();
  });

  it("records a normal managed execution release through its separate endpoint", async () => {
    const activeLease = { ...lease, expiresAt: "2099-08-27T01:00:00.000Z", renewBy: "2099-08-27T00:50:00.000Z" };
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease: activeLease });
    const terminalProofDigest = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
    const changedPathsDigest = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    const candidateContentDigest = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
    const terminalResponseAt = new Date(Date.now() - 3_000).toISOString();
    const server = app(store);
    const headers = { authorization: `Bearer ${await token()}` };
    const terminal = await server.inject({
      method: "POST",
      url: "/v1/writer-leases/terminal",
      headers,
      payload: {
        workspaceId,
        repositoryBindingId,
        leaseId: activeLease.leaseId,
        expectedEpoch: activeLease.epoch,
        expectedFencingToken: activeLease.fencingToken,
        expectedLeaseDigest: computeWriterLeaseDigest(activeLease),
        terminalProofDigest,
        canonicalHead: activeLease.expectedHead,
        changedPathsDigest,
        candidateContentDigest,
        executionStatus: "completed",
      },
    });
    expect(terminal.statusCode).toBe(200);
    expect(terminal.json()).toMatchObject({ resolutionStatus: "ACTIVE", writerAuthority: "ACTIVE" });
    const releasePayload = {
      workspaceId,
      goalId,
      jobId,
      executionRunId: activeLease.executionRunId,
      integrationCustodyRevision: 1,
      repositoryBindingId,
      leaseId: activeLease.leaseId,
      expectedEpoch: activeLease.epoch,
      expectedFencingToken: activeLease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(activeLease),
      terminalProofDigest,
      canonicalHead: activeLease.expectedHead,
      changedPathsDigest,
      candidateContentDigest,
      executionStatus: "completed",
      testSummary: null,
      buildSummary: null,
    };
    const prematureRelease = await server.inject({
      method: "POST",
      url: "/v1/writer-leases/release",
      headers,
      payload: releasePayload,
    });
    expect(prematureRelease.statusCode).toBe(409);

    store.setIntegrationProofForTests({
      organizationId,
      workspaceId,
      repositoryBindingId,
      goalId,
      jobId,
      executionRunId: activeLease.executionRunId,
      writerLeaseId: activeLease.leaseId,
      writerEpoch: activeLease.epoch,
      writerFencingToken: activeLease.fencingToken,
      terminalProofDigest,
      candidateContentDigest,
      custodyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      revision: 1,
      decisionDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      observedAt: terminalResponseAt,
    });
    const response = await server.inject({
      method: "POST",
      url: "/v1/writer-leases/release",
      headers,
      payload: releasePayload,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ resolutionStatus: "FENCED", writerAuthority: "RELEASED", reason: "LEASE_RELEASED" });
    await server.close();
  });

  it("fails closed when the custody authority is not configured", async () => {
    const server = app();
    const response = await server.inject({ method: "GET", url: `/v1/writer-leases/recovery?workspaceId=${workspaceId}&repositoryBindingId=${repositoryBindingId}` });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "RUNTIME_NOT_READY" });
    await server.close();
  });

  it("requires authentication and an active workspace administrator", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    const server = app(store);
    const response = await server.inject({ method: "GET", url: `/v1/writer-leases/recovery?workspaceId=${workspaceId}&repositoryBindingId=${repositoryBindingId}` });
    expect(response.statusCode).toBe(401);
    expect(response.headers["cache-control"]).toBe("no-store");
    await server.close();
  });

  it("returns expired custody as unproven and fences it through the separate recovery endpoint", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const server = app(store);
    const headers = { authorization: `Bearer ${await token()}` };
    const before = await server.inject({ method: "GET", url: `/v1/writer-leases/recovery?workspaceId=${workspaceId}&repositoryBindingId=${repositoryBindingId}`, headers });
    expect(before.statusCode).toBe(200);
    expect(before.json()).toMatchObject({ resolutionStatus: "EXPIRED", writerAuthority: "UNPROVEN", nextGoalAdmission: "HOLD" });
    const response = await server.inject({ method: "POST", url: "/v1/writer-leases/recovery", headers, payload: recoveryPayload() });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "RECOVERED", resolutionStatus: "FENCED", writerAuthority: "RELEASED", authorityScope: "CUSTODY_LEDGER_ONLY", currentEpoch: 4, currentFencingToken: 8, nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE", predecessor: { pmPass: "NOT_CLAIMED" } });
    expect(response.headers["cache-control"]).toBe("no-store");
    await server.close();
  });

  it("rejects unknown body fields before authentication", async () => {
    const server = app(new InMemoryWriterLeaseCustodyStore());
    const response = await server.inject({ method: "POST", url: "/v1/writer-leases/recovery", payload: { ...recoveryPayload(), unexpected: true } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });
});
