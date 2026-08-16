import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PROVIDER_GOAL_BINDING_ATTESTATION_TTL_MS,
  PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
  PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE,
  canonicalProviderGoalBindingAttestationRequestBytes,
  canonicalProviderGoalReadbackBytes,
  digestProviderGoalReadback,
  parseProviderGoalBindingAttestationReadback,
  parseProviderGoalBindingAttestationRequest,
} from "../src/providerGoalBindingAttestation.js";

const workspaceId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const observedAt = "2026-08-09T01:02:03.000Z";
const providerReadback = {
  providerGoalId: "019fe04e-83dc-73a1-bb36-3b5682bd86a9",
  providerThreadId: "provider-thread-current",
  objective: "Repair the provider Goal binding attestation",
  observedState: "ACTIVE" as const,
  observedAt,
};
const providerEvidenceDigest = digestProviderGoalReadback(providerReadback);

function request() {
  return {
    attestationRequestVersion: 1 as const,
    workspaceId,
    sessionId,
    deviceId: "99999999-9999-4999-8999-999999999999",
    requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    issuedAt: "2026-08-09T01:02:04.000Z",
    nonce: "attestation_nonce_1234",
    httpMethod: "POST" as const,
    requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
    providerReadback: { ...providerReadback, providerEvidenceDigest },
    deviceKeySignature: "A".repeat(86),
  };
}

function readback() {
  return {
    classification: "VALID",
    continueSameGoal: true,
    attestation: {
      attestationId: "11111111-1111-4111-8111-111111111111",
      organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      workspaceId,
      goalId: "44444444-4444-4444-8444-444444444444",
      goalRepoBindingId: "55555555-5555-4555-8555-555555555555",
      providerThreadBindingId: "66666666-6666-4666-8666-666666666666",
      sessionId,
      deviceId: "99999999-9999-4999-8999-999999999999",
      membershipId: "12121212-1212-4212-8212-121212121212",
      repositoryId: "77777777-7777-4777-8777-777777777777",
      goalVersionId: "13131313-1313-4313-8313-131313131313",
      goalVersion: 1,
      goalContractDigest: "a".repeat(64),
      providerGoalId: providerReadback.providerGoalId,
      providerThreadId: providerReadback.providerThreadId,
      objective: providerReadback.objective,
      observedState: "ACTIVE",
      observedAt,
      expiresAt: new Date(Date.parse(observedAt) + PROVIDER_GOAL_BINDING_ATTESTATION_TTL_MS).toISOString(),
      providerEvidenceDigest,
      canonicalRemoteIdentity: "https://github.com/saihoninbo/planloop",
      branch: "main",
      inheritedHead: "2bd12cb782af39221251c7afe46fa288cb6968d8",
      inheritedStatusDigest: "b".repeat(64),
      authorityRevision: 4,
      deviceRepositoryLocationId: "14141414-1414-4414-8414-141414141414",
      deviceRepositoryLocationRevision: 2,
      deviceRepositoryPathDigest: "c".repeat(64),
      deviceRepositoryObservedAt: "2026-08-09T01:01:00.000Z",
      provenanceKind: PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE,
      proofRequestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      proofIssuedAt: "2026-08-09T01:02:04.000Z",
      deviceProofDigest: "d".repeat(64),
      attestedByUserId: "88888888-8888-4888-8888-888888888888",
      createdAt: "2026-08-09T01:02:04.000Z",
    },
  };
}

describe("provider Goal binding attestation contract", () => {
  it("parses the minimal ACTIVE request and the null degraded shape", () => {
    expect(parseProviderGoalBindingAttestationRequest(request())).toEqual(request());
    expect(parseProviderGoalBindingAttestationRequest({ ...request(), providerReadback: null })).toEqual({ ...request(), providerReadback: null });
  });

  it("canonicalizes provider metadata deterministically", () => {
    const bytes = canonicalProviderGoalReadbackBytes(providerReadback);
    expect(new TextDecoder().decode(bytes)).toContain("PLANLOOP_PROVIDER_GOAL_READBACK_V1.1");
    expect(digestProviderGoalReadback(providerReadback)).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(digestProviderGoalReadback({ ...providerReadback })).toBe(providerEvidenceDigest);
    const { deviceKeySignature: _deviceKeySignature, ...unsigned } = request();
    expect(new TextDecoder().decode(canonicalProviderGoalBindingAttestationRequestBytes(unsigned))).toContain("PLANLOOP_PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_V1.1");
  });

  it("rejects unknown and client repository-authority fields", () => {
    for (const forbidden of [
      ["expiresAt", "2026-08-09T02:00:00.000Z"],
      ["repositoryId", "77777777-7777-4777-8777-777777777777"],
      ["inheritedHead", "head"],
      ["authorityRevision", 4],
      ["rawProviderPayload", { state: "ACTIVE" }],
    ] as const) {
      expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), [forbidden[0]]: forbidden[1] })).toThrow();
    }
    expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), providerReadback: { ...request().providerReadback, historicalState: "ACTIVE_LAST_KNOWN" } })).toThrow();
  });

  it("rejects malformed identifiers, states, timestamps, and digests", () => {
    expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), workspaceId: "not-a-uuid" })).toThrow();
    expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), providerReadback: { ...request().providerReadback, observedState: "ACTIVE_LAST_KNOWN" } })).toThrow();
    expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), providerReadback: { ...request().providerReadback, observedAt: "2026-08-09T01:02:03" } })).toThrow();
    expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), providerReadback: { ...request().providerReadback, providerEvidenceDigest: providerEvidenceDigest.toUpperCase() } })).toThrow();
    expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), providerReadback: { ...request().providerReadback, providerEvidenceDigest: "a".repeat(63) } })).toThrow();
    expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), nonce: "short" })).toThrow();
    expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), requestPath: "/wrong" })).toThrow();
    expect(() => parseProviderGoalBindingAttestationRequest({ ...request(), deviceKeySignature: "short" })).toThrow();
  });

  it("accepts explicit BLOCKED and COMPLETE only as typed observations for service stop handling", () => {
    expect(parseProviderGoalBindingAttestationRequest({ ...request(), providerReadback: { ...request().providerReadback, observedState: "BLOCKED" } }).providerReadback?.observedState).toBe("BLOCKED");
    expect(parseProviderGoalBindingAttestationRequest({ ...request(), providerReadback: { ...request().providerReadback, observedState: "COMPLETE" } }).providerReadback?.observedState).toBe("COMPLETE");
  });

  it("parses VALID and degraded immutable readbacks with an exact server TTL", () => {
    expect(parseProviderGoalBindingAttestationReadback(readback())).toEqual(readback());
    const degraded = { ...readback(), classification: "PROVIDER_READBACK_DEGRADED" };
    expect(parseProviderGoalBindingAttestationReadback(degraded)).toEqual(degraded);
    expect(() => parseProviderGoalBindingAttestationReadback({ ...readback(), attestation: { ...readback().attestation, expiresAt: "2026-08-09T01:13:03.000Z" } })).toThrow();
  });

  it("rejects readbacks that claim a different state or continuation authority", () => {
    expect(() => parseProviderGoalBindingAttestationReadback({ ...readback(), continueSameGoal: false })).toThrow();
    expect(() => parseProviderGoalBindingAttestationReadback({ ...readback(), attestation: { ...readback().attestation, observedState: "COMPLETE" } })).toThrow();
    expect(() => parseProviderGoalBindingAttestationReadback({ ...readback(), pmVerdict: "PASS" })).toThrow();
  });
});
