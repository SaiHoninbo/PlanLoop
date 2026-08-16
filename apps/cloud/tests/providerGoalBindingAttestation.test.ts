import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PROVIDER_GOAL_BINDING_ATTESTATION_PATH, canonicalProviderGoalBindingAttestationRequestBytes, digestProviderGoalReadback } from "@planloop/shared-contracts";
import { attestProviderGoalBinding } from "../src/providerGoalBindingAttestationService.js";

const ids = {
  organization: "11111111-1111-4111-8111-111111111111",
  workspace: "22222222-2222-4222-8222-222222222222",
  membership: "33333333-3333-4333-8333-333333333333",
  user: "44444444-4444-4444-8444-444444444444",
  session: "55555555-5555-4555-8555-555555555555",
  device: "66666666-6666-4666-8666-666666666666",
  binding: "77777777-7777-4777-8777-777777777777",
  goal: "88888888-8888-4888-8888-888888888888",
  version: "99999999-9999-4999-8999-999999999999",
  repository: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};

const providerGoalId = "019fe04e-83dc-73a1-bb36-3b5682bd86a9";
const providerThreadId = "provider-thread-active";
const objective = "Repair provider Goal binding attestation";
const now = Date.parse("2026-08-09T02:00:00.000Z");
const deviceKeys = generateKeyPairSync("ed25519");

function activeRequest(overrides: Record<string, unknown> = {}, proofOverrides: Record<string, unknown> = {}) {
  const readback = {
    providerGoalId,
    providerThreadId,
    objective,
    observedState: "ACTIVE" as const,
    observedAt: new Date(now - 30_000).toISOString(),
    ...overrides,
  };
  const unsigned = {
    attestationRequestVersion: 1 as const,
    workspaceId: ids.workspace,
    sessionId: ids.session,
    deviceId: ids.device,
    requestId: "abababab-abab-4bab-8bab-abababababab",
    issuedAt: new Date(now).toISOString(),
    nonce: "provider_attestation_nonce_1",
    httpMethod: "POST" as const,
    requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
    providerReadback: {
      ...readback,
      providerEvidenceDigest: digestProviderGoalReadback(readback as any),
    },
    ...proofOverrides,
  };
  return {
    ...unsigned,
    deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsigned as any)), deviceKeys.privateKey).toString("base64url"),
  };
}

function nullRequest(proofOverrides: Record<string, unknown> = {}) {
  const request = activeRequest({}, proofOverrides);
  const { deviceKeySignature: _deviceKeySignature, ...base } = request;
  const unsigned = { ...base, providerReadback: null };
  return {
    ...unsigned,
    deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsigned as any)), deviceKeys.privateKey).toString("base64url"),
  };
}

function resign(request: ReturnType<typeof activeRequest>) {
  const { deviceKeySignature: _deviceKeySignature, ...unsigned } = request;
  return {
    ...unsigned,
    deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsigned)), deviceKeys.privateKey).toString("base64url"),
  };
}

function harness() {
  const state = {
    organization: { id: ids.organization, active: true },
    workspace: { id: ids.workspace, organizationId: ids.organization, active: true },
    membership: { id: ids.membership, userId: ids.user, workspaceId: ids.workspace, status: "ACTIVE", role: "workspace_admin" },
    session: { id: ids.session, organizationId: ids.organization, workspaceId: ids.workspace, membershipId: ids.membership, deviceId: ids.device, repositoryId: ids.repository, activeGoalRef: providerGoalId, currentGoalRepoBindingId: ids.binding, authorityRevision: 4, status: "ACTIVE" },
    device: { id: ids.device, organizationId: ids.organization, workspaceId: ids.workspace, membershipId: ids.membership, status: "ACTIVE", desktopLeaseExpiresAt: new Date(now + 20 * 60_000), publicKeyPem: deviceKeys.publicKey.export({ type: "spki", format: "pem" }).toString() },
    binding: { id: ids.binding, organizationId: ids.organization, workspaceId: ids.workspace, sessionId: ids.session, goalId: ids.goal, goalVersionId: ids.version, goalVersion: 1, repositoryId: ids.repository, legacyActiveGoalRef: providerGoalId, canonicalRemoteIdentity: "https://github.com/saihoninbo/planloop", branch: "main", inheritedHead: "2bd12cb782af39221251c7afe46fa288cb6968d8", inheritedStatusDigest: "f".repeat(64), authorityRevision: 4, boundAt: new Date(now - 120_000) },
    goal: { id: ids.goal, organizationId: ids.organization, workspaceId: ids.workspace, codexGoalId: providerGoalId, status: "ACTIVE", runtimeDisposition: null },
    goalVersion: { id: ids.version, organizationId: ids.organization, workspaceId: ids.workspace, goalId: ids.goal, version: 1, status: "ACTIVE", contractDigest: "d".repeat(64), contractPayload: { objective } },
    repository: { id: ids.repository, organizationId: ids.organization, workspaceId: ids.workspace, status: "ACTIVE", normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop", defaultBranch: "main" },
    location: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", organizationId: ids.organization, workspaceId: ids.workspace, membershipId: ids.membership, deviceId: ids.device, repositoryId: ids.repository, locationRevision: 1, canonicalRepoPathHash: "e".repeat(64), observedAt: new Date(now - 180_000) },
    threads: [] as any[],
    attestations: [] as any[],
    audits: [] as any[],
    nonces: [] as any[],
  };

  const tx: any = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => state.organization },
    workspace: { findUnique: async () => state.workspace },
    membership: { findFirst: async () => state.membership },
    controlSession: { findUnique: async () => state.session },
    device: { findUnique: async () => state.device },
    goalRepoBinding: { findUnique: async () => state.binding },
    goal: { findUnique: async () => state.goal },
    goalVersion: { findUnique: async () => state.goalVersion },
    logicalRepository: { findUnique: async () => state.repository },
    deviceRepositoryLocation: { findUnique: async () => state.location },
    providerThreadBinding: {
      findMany: async () => [...state.threads],
      create: async ({ data }: any) => {
        const row = { ...data, terminalDisposition: null, terminalAt: null, createdAt: new Date(now), updatedAt: new Date(now) };
        state.threads.push(row);
        return row;
      },
    },
    providerGoalBindingAttestation: {
      findFirst: async () => [...state.attestations].sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime())[0] ?? null,
      findUnique: async ({ where }: any) => {
        const key = where.goalRepoBindingId_providerEvidenceDigest;
        return state.attestations.find(row => row.goalRepoBindingId === key.goalRepoBindingId && row.providerEvidenceDigest === key.providerEvidenceDigest) ?? null;
      },
      create: async ({ data }: any) => {
        const row = { ...data, createdAt: new Date(now) };
        state.attestations.push(row);
        return row;
      },
    },
    providerGoalBindingAttestationNonce: {
      findFirst: async ({ where }: any) => state.nonces.find(row => row.deviceId === where.deviceId && (row.nonce === where.OR[0].nonce || row.requestId === where.OR[1].requestId)) ?? null,
      create: async ({ data }: any) => { state.nonces.push(data); return data; },
    },
    auditEvent: { create: async ({ data }: any) => { state.audits.push(data); return data; } },
  };
  const prisma: any = { $transaction: async (callback: (transaction: any) => unknown) => callback(tx) };
  return { state, prisma };
}

describe("provider Goal binding attestation service", () => {
  it("appends one immutable ACTIVE attestation and returns exact replay idempotently", async () => {
    const { state, prisma } = harness();
    const firstRequest = activeRequest();
    const first = await attestProviderGoalBinding(prisma, ids.user, firstRequest, now);
    await expect(attestProviderGoalBinding(prisma, ids.user, firstRequest, now + 1_000)).rejects.toMatchObject({ code: "PROVIDER_EVIDENCE_REPLAY_CONFLICT" });
    const newProof = activeRequest({}, {
      requestId: "acacacac-acac-4cac-8cac-acacacacacac",
      nonce: "provider_attestation_nonce_2",
      issuedAt: new Date(now + 6 * 60_000).toISOString(),
    });
    const replay = await attestProviderGoalBinding(prisma, ids.user, newProof, now + 6 * 60_000);
    await expect(attestProviderGoalBinding(prisma, ids.user, newProof, now + 6 * 60_000 + 1_000)).rejects.toMatchObject({ code: "PROVIDER_EVIDENCE_REPLAY_CONFLICT" });
    expect(first.created).toBe(true);
    expect(first.readback.classification).toBe("VALID");
    expect(replay.created).toBe(false);
    expect(replay.readback.attestation.attestationId).toBe(first.readback.attestation.attestationId);
    expect(state.attestations).toHaveLength(1);
    expect(state.audits).toHaveLength(1);
    expect(state.nonces).toHaveLength(2);
    expect(Date.parse(first.readback.attestation.expiresAt) - Date.parse(first.readback.attestation.observedAt)).toBe(10 * 60_000);
  });

  it("uses an unexpired row for null degraded readback without refreshing or writing", async () => {
    const { state, prisma } = harness();
    const first = await attestProviderGoalBinding(prisma, ids.user, activeRequest(), now);
    const before = structuredClone(first.readback.attestation);
    const degraded = await attestProviderGoalBinding(prisma, ids.user, nullRequest({
      requestId: "adadadad-adad-4dad-8dad-adadadadadad",
      nonce: "provider_attestation_nonce_degraded",
      issuedAt: new Date(now + 60_000).toISOString(),
    }), now + 60_000);
    expect(degraded.created).toBe(false);
    expect(degraded.readback.classification).toBe("PROVIDER_READBACK_DEGRADED");
    expect(degraded.readback.attestation).toEqual(before);
    expect(state.attestations).toHaveLength(1);
    expect(state.audits).toHaveLength(1);
    expect(state.nonces).toHaveLength(1);
  });

  it("fails closed for null without evidence and after expiry", async () => {
    const empty = harness();
    await expect(attestProviderGoalBinding(empty.prisma, ids.user, nullRequest(), now)).rejects.toMatchObject({ code: "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED" });
    const expired = harness();
    await attestProviderGoalBinding(expired.prisma, ids.user, activeRequest(), now);
    await expect(attestProviderGoalBinding(expired.prisma, ids.user, nullRequest({
      requestId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae",
      nonce: "provider_attestation_nonce_expired",
      issuedAt: new Date(now + 11 * 60_000).toISOString(),
    }), now + 11 * 60_000)).rejects.toMatchObject({ code: "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED" });
  });

  it("stops matching BLOCKED and COMPLETE observations without mutation", async () => {
    for (const [observedState, code] of [["BLOCKED", "PROVIDER_GOAL_BLOCKED"], ["COMPLETE", "PROVIDER_GOAL_COMPLETE"]] as const) {
      const { state, prisma } = harness();
      state.threads.push({
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        organizationId: ids.organization,
        workspaceId: ids.workspace,
        goalId: ids.goal,
        providerGoalId,
        providerThreadId,
        reusable: true,
        terminalDisposition: null,
        terminalAt: null,
      });
      await expect(attestProviderGoalBinding(prisma, ids.user, activeRequest({ observedState }), now)).rejects.toMatchObject({ code });
      expect(state.attestations).toHaveLength(0);
      expect(state.audits).toHaveLength(0);
      expect(state.goal.runtimeDisposition).toBeNull();
    }

    const forgedTerminal = harness();
    forgedTerminal.state.threads.push({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      organizationId: ids.organization,
      workspaceId: ids.workspace,
      goalId: ids.goal,
      providerGoalId,
      providerThreadId,
      reusable: true,
      terminalDisposition: null,
      terminalAt: null,
    });
    const badDigest = activeRequest({ observedState: "COMPLETE" });
    badDigest.providerReadback.providerEvidenceDigest = "0".repeat(64);
    await expect(attestProviderGoalBinding(forgedTerminal.prisma, ids.user, resign(badDigest), now)).rejects.toMatchObject({ code: "PROVIDER_OBSERVATION_INVALID" });

    for (const observedState of ["BLOCKED", "COMPLETE"] as const) {
      const knownActive = harness();
      const accepted = activeRequest();
      await attestProviderGoalBinding(knownActive.prisma, ids.user, accepted, now);
      const forgedKnownDigest = activeRequest({ observedState }, {
        requestId: observedState === "BLOCKED" ? "cececece-cece-4ece-8ece-cececececece" : "cfcfcfcf-cfcf-4fcf-8fcf-cfcfcfcfcfcf",
        nonce: `provider_attestation_terminal_${observedState.toLowerCase()}`,
        issuedAt: new Date(now + 1_000).toISOString(),
      });
      forgedKnownDigest.providerReadback.providerEvidenceDigest = accepted.providerReadback.providerEvidenceDigest;
      await expect(attestProviderGoalBinding(knownActive.prisma, ids.user, resign(forgedKnownDigest), now + 1_000)).rejects.toMatchObject({ code: "PROVIDER_OBSERVATION_INVALID" });
      expect(knownActive.state.attestations).toHaveLength(1);
      expect(knownActive.state.nonces).toHaveLength(1);
      expect(knownActive.state.audits).toHaveLength(1);
    }
  });

  it("rejects historical, future, and incorrectly digested observations", async () => {
    const stale = harness();
    await expect(attestProviderGoalBinding(stale.prisma, ids.user, activeRequest({ observedAt: new Date(now - 6 * 60_000).toISOString() }), now)).rejects.toMatchObject({ code: "PROVIDER_OBSERVATION_INVALID" });
    const future = harness();
    await expect(attestProviderGoalBinding(future.prisma, ids.user, activeRequest({ observedAt: new Date(now + 1).toISOString() }), now)).rejects.toMatchObject({ code: "PROVIDER_OBSERVATION_INVALID" });
    const digest = harness();
    const bad = activeRequest();
    bad.providerReadback.providerEvidenceDigest = "0".repeat(64);
    await expect(attestProviderGoalBinding(digest.prisma, ids.user, resign(bad), now)).rejects.toMatchObject({ code: "PROVIDER_OBSERVATION_INVALID" });

    const invalidProof = harness();
    const tampered = activeRequest();
    tampered.deviceKeySignature = `${tampered.deviceKeySignature.slice(0, -1)}${tampered.deviceKeySignature.endsWith("A") ? "B" : "A"}`;
    await expect(attestProviderGoalBinding(invalidProof.prisma, ids.user, tampered, now)).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });

    const staleProof = harness();
    await expect(attestProviderGoalBinding(staleProof.prisma, ids.user, activeRequest({}, { issuedAt: new Date(now - 6 * 60_000).toISOString() }), now)).rejects.toMatchObject({ code: "STALE_DEVICE_PROOF" });

    const wrongDevice = harness();
    await expect(attestProviderGoalBinding(wrongDevice.prisma, ids.user, activeRequest({}, { deviceId: "dededede-dede-4ede-8ede-dededededede" }), now)).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });

    const rsaDevice = harness();
    const rsaKeys = generateKeyPairSync("rsa", { modulusLength: 512 });
    rsaDevice.state.device.publicKeyPem = rsaKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
    const rsaUnsigned = activeRequest();
    const { deviceKeySignature: _rsaSignature, ...rsaPayload } = rsaUnsigned;
    const rsaRequest = {
      ...rsaPayload,
      deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(rsaPayload)), rsaKeys.privateKey).toString("base64url"),
    };
    await expect(attestProviderGoalBinding(rsaDevice.prisma, ids.user, rsaRequest, now)).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
  });

  it("rejects Goal, thread, and objective contradictions", async () => {
    for (const override of [
      { providerGoalId: "different-provider-goal" },
      { objective: "Different objective" },
    ]) {
      const { prisma } = harness();
      await expect(attestProviderGoalBinding(prisma, ids.user, activeRequest(override), now)).rejects.toMatchObject({ code: "PROVIDER_BINDING_CONTRADICTION" });
    }
    const conflict = harness();
    await attestProviderGoalBinding(conflict.prisma, ids.user, activeRequest(), now);
    await expect(attestProviderGoalBinding(conflict.prisma, ids.user, activeRequest(
      { providerThreadId: "different-thread", observedAt: new Date(now - 20_000).toISOString() },
      { requestId: "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd", nonce: "provider_attestation_nonce_conflict" },
    ), now)).rejects.toMatchObject({ code: "PROVIDER_BINDING_CONTRADICTION" });

    const crossGoal = harness();
    crossGoal.state.threads.push({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      organizationId: ids.organization,
      workspaceId: ids.workspace,
      goalId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      providerGoalId,
      providerThreadId,
      reusable: true,
      terminalDisposition: null,
      terminalAt: null,
    });
    await expect(attestProviderGoalBinding(crossGoal.prisma, ids.user, activeRequest(), now)).rejects.toMatchObject({ code: "PROVIDER_BINDING_CONTRADICTION" });
  });

  it("rejects stale session authority, an absent device repository location, and a fenced thread", async () => {
    const stale = harness();
    await attestProviderGoalBinding(stale.prisma, ids.user, activeRequest(), now);
    stale.state.session.authorityRevision += 1;
    await expect(attestProviderGoalBinding(stale.prisma, ids.user, nullRequest({ requestId: "afafafaf-afaf-4faf-8faf-afafafafafaf", nonce: "provider_attestation_nonce_stale", issuedAt: new Date(now + 1_000).toISOString() }), now + 1_000)).rejects.toMatchObject({ code: "ATTESTATION_STALE" });

    const noLocation = harness();
    noLocation.state.location = null as any;
    await expect(attestProviderGoalBinding(noLocation.prisma, ids.user, activeRequest(), now)).rejects.toMatchObject({ code: "REPOSITORY_AUTHORITY_INVALID" });

    const fenced = harness();
    await attestProviderGoalBinding(fenced.prisma, ids.user, activeRequest(), now);
    fenced.state.threads[0].reusable = false;
    fenced.state.threads[0].terminalDisposition = "BLOCKED_MATERIAL";
    fenced.state.threads[0].terminalAt = new Date(now);
    await expect(attestProviderGoalBinding(fenced.prisma, ids.user, nullRequest({ requestId: "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc", nonce: "provider_attestation_nonce_fenced", issuedAt: new Date(now + 1_000).toISOString() }), now + 1_000)).rejects.toMatchObject({ code: "PROVIDER_THREAD_NOT_REUSABLE" });
  });

  it("rejects inactive membership and an expired desktop lease", async () => {
    const membership = harness();
    membership.state.membership.status = "SUSPENDED";
    await expect(attestProviderGoalBinding(membership.prisma, ids.user, activeRequest(), now)).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
    const lease = harness();
    lease.state.device.desktopLeaseExpiresAt = new Date(now);
    await expect(attestProviderGoalBinding(lease.prisma, ids.user, activeRequest(), now)).rejects.toMatchObject({ code: "DESKTOP_LEASE_REQUIRED" });
  });

  it("maps exhausted serialization retries to a stable 409 domain error", async () => {
    let attempts = 0;
    const prisma: any = {
      $transaction: async () => {
        attempts += 1;
        throw Object.assign(new Error("serialization failure"), { code: "P2034" });
      },
    };
    await expect(attestProviderGoalBinding(prisma, ids.user, activeRequest(), now)).rejects.toMatchObject({
      code: "PROVIDER_ATTESTATION_CONCURRENCY_CONFLICT",
      httpStatus: 409,
    });
    expect(attempts).toBe(3);
  });
});
