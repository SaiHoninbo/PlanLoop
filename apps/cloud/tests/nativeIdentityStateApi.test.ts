import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import type { NativeIdentityStateProjection } from "../src/nativeIdentityStateService.js";

const projection: NativeIdentityStateProjection = {
  schemaVersion: 1,
  scope: "CANONICAL_NATIVE_ACCOUNT",
  classification: "IDENTITY_STATE_NOT_PROVEN",
  userRecord: "NOT_PROVEN",
  planLoopNativeEmailBinding: "NOT_PROVEN",
  activeOrganization: "NOT_PROVEN",
  activeWorkspace: "NOT_PROVEN",
  activeMembership: "NOT_PROVEN",
  passwordCredentialPresent: "NOT_PROVEN",
  passwordCredentialActive: "NOT_PROVEN",
  activationAuditPresent: "NOT_PROVEN",
  successfulLoginEvidence: "NOT_PROVEN",
  deviceBinding: "NOT_PROVEN",
};

describe("operator native identity state readback", () => {
  it("reuses the configured operator verifier and returns only redacted state", async () => {
    const operator = vi.fn().mockResolvedValue({
      subject: "redacted-operator",
      normalizedIssuer: "https://issuer.example.test",
      organizationId: "org-1",
      providerBindingId: null,
      authoritySource: "CONFIGURED_TRUST_ROOT",
    });
    const reader = { read: vi.fn().mockResolvedValue(projection) };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
      providerBindingReconciliationOperator: operator,
      nativeIdentityState: reader,
    });
    try {
      const response = await app.inject({ method: "GET", url: "/v1/operator/native-identity/state", headers: { authorization: "Bearer ephemeral" } });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual(projection);
      expect(operator).toHaveBeenCalledOnce();
      expect(reader.read).toHaveBeenCalledOnce();
      expect(response.body).not.toMatch(/redacted-operator|issuer\.example|Bearer|secret|passwordHash/iu);
    } finally {
      await app.close();
    }
  });

  it("fails closed when the existing operator verifier rejects the request", async () => {
    const operator = vi.fn().mockRejectedValue(new Error("not authorized"));
    const reader = { read: vi.fn().mockResolvedValue(projection) };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
      providerBindingReconciliationOperator: operator,
      nativeIdentityState: reader,
    });
    try {
      const response = await app.inject({ method: "GET", url: "/v1/operator/native-identity/state" });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "NATIVE_IDENTITY_STATE_READBACK_REJECTED" });
      expect(reader.read).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
