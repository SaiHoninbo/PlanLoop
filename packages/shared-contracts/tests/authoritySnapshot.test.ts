import { describe, expect, it } from "vitest";
import authorityVector from "../vectors/authority-snapshot-request-v1.1.json" with { type: "json" };
import {
  bytesToBase64,
  canonicalAuthoritySnapshotRequestBytes,
  parseAuthoritySnapshotRequest,
  parseProjectRef,
  parseSessionAuthoritySnapshot,
} from "../src/index.js";

const request = {
  snapshotRequestVersion: 1,
  deviceId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  requestId: "request-1",
  runId: "run-1",
  purpose: "CLOSURE_INTAKE" as const,
  expectedAuthorityRevision: null,
  issuedAt: "2026-07-19T00:00:00.000Z",
  nonce: "nonce-1234567890",
  httpMethod: "POST",
  requestPath: "/v1/control-sessions/22222222-2222-4222-8222-222222222222/authority-snapshot",
  deviceKeySignature: "A".repeat(86),
} as const;

describe("S2A authority snapshot contracts", () => {
  it("keeps the canonical authority snapshot request bytes stable", () => {
    const bytes = canonicalAuthoritySnapshotRequestBytes(request);
    expect(bytesToBase64(bytes)).toBe(authorityVector.canonicalBytesBase64);
  });

  it("strictly parses the request and rejects unknown or unsupported values", () => {
    expect(parseAuthoritySnapshotRequest(request)).toMatchObject({
      purpose: "CLOSURE_INTAKE",
      expectedAuthorityRevision: null,
    });
    expect(() => parseAuthoritySnapshotRequest({ ...request, unexpected: true })).toThrow();
    expect(() => parseAuthoritySnapshotRequest({ ...request, purpose: "UNKNOWN" })).toThrow();
    expect(() => parseAuthoritySnapshotRequest({ ...request, expectedAuthorityRevision: 0 })).toThrow();
    expect(() => parseAuthoritySnapshotRequest({ ...request, requestPath: "/Users/md/PlanLoop" })).toThrow();
  });

  it("validates projectRef only by its accepted opaque identifier grammar", () => {
    expect(parseProjectRef("project_ref-01")).toBe("project_ref-01");
    expect(parseProjectRef("CaseSensitive_Value")).toBe("CaseSensitive_Value");
    for (const value of ["", " /tmp/repo", "https://example.test", "project:one", "project one", "../repo", "a".repeat(257)]) {
      expect(() => parseProjectRef(value)).toThrow();
    }
  });

  it("strictly discriminates ACTIVE_AUTHORITY from CLOSURE_TOMBSTONE", () => {
    const active = parseSessionAuthoritySnapshot({
      snapshotVersion: 1,
      snapshotKind: "ACTIVE_AUTHORITY",
      requestId: "request-1",
      runId: "run-1",
      purpose: "HANDOFF_COMPILE",
      sessionId: request.sessionId,
      workspaceId: "33333333-3333-4333-8333-333333333333",
      deviceId: request.deviceId,
      projectId: "project_ref-01",
      repositoryId: "44444444-4444-4444-8444-444444444444",
      activeGoalRef: "PL_CONTROL_PLANE_G1",
      authorityRevision: 7,
      expectedAuthorityRevision: null,
      sessionStatus: "ACTIVE",
      deviceStatus: "ACTIVE",
      observedAt: "2026-07-19T00:00:00.000Z",
      expiresAt: "2026-07-19T00:01:00.000Z",
      classificationReasons: [],
    });
    expect(active.snapshotKind).toBe("ACTIVE_AUTHORITY");
    expect(() => parseSessionAuthoritySnapshot({
      ...active,
      authorityUsable: false,
    })).toThrow();

    const tombstone = parseSessionAuthoritySnapshot({
      snapshotVersion: 1,
      snapshotKind: "CLOSURE_TOMBSTONE",
      requestId: "request-1",
      runId: "run-1",
      purpose: "CLOSURE_INTAKE",
      sessionId: request.sessionId,
      workspaceId: "33333333-3333-4333-8333-333333333333",
      deviceId: request.deviceId,
      projectId: null,
      repositoryId: null,
      activeGoalRef: null,
      authorityRevision: 7,
      expectedAuthorityRevision: 5,
      sessionStatus: "CLOSED",
      deviceStatus: "REVOKED",
      observedAt: "2026-07-19T00:00:00.000Z",
      expiresAt: "2026-07-19T00:01:00.000Z",
      classificationReasons: ["SESSION_CLOSED", "DEVICE_REVOKED", "STALE_AUTHORITY_REVISION"],
      authorityUsable: false,
      closureSuccessAuthorized: false,
      executionAuthorized: false,
    });
    expect(tombstone.classificationReasons).toContain("STALE_AUTHORITY_REVISION");
    expect(() => parseSessionAuthoritySnapshot({
      ...tombstone,
      classificationReasons: [],
    })).toThrow();
    expect(() => parseSessionAuthoritySnapshot({
      ...tombstone,
      executionAuthorized: true,
    })).toThrow();
  });
});
