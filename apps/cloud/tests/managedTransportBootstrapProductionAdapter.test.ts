import { describe, expect, it, vi } from "vitest";
import {
  ProviderManagedTransportBootstrapIssuer,
  consumeManagedTransportBootstrap,
  type ManagedTransportBootstrapBinding,
} from "../src/managedTransportBootstrapService.js";

const binding: ManagedTransportBootstrapBinding = {
  organizationId: "00000000-0000-4000-8000-000000000301",
  deviceId: "00000000-0000-4000-8000-000000000302",
  workspaceId: "00000000-0000-4000-8000-000000000303",
  membershipId: "00000000-0000-4000-8000-000000000304",
  sessionId: "00000000-0000-4000-8000-000000000305",
  endpointIdentity: "endpoint_identity_123456",
};

function runtime(issuer: ProviderManagedTransportBootstrapIssuer) {
  return { issuer, tunnelHostname: "mcp.example.test", ttlSeconds: 90 };
}

describe("managed transport production adapter", () => {
  it("keeps provider issuance injectable and consumes a grant exactly once", async () => {
    const provider = { issue: vi.fn(async () => ({ token: "t".repeat(48) })) };
    const issuer = new ProviderManagedTransportBootstrapIssuer(provider);
    const now = Date.parse("2026-09-15T00:00:00.000Z");
    const response = await issuer.issue(binding, { tunnelHostname: "mcp.example.test", ttlSeconds: 90, now });

    expect(provider.issue).toHaveBeenCalledOnce();
    expect(response.oneShot).toBe(true);
    await consumeManagedTransportBootstrap(runtime(issuer), { bootstrapId: response.bootstrapId, token: response.token }, binding, now + 1);
    await expect(consumeManagedTransportBootstrap(runtime(issuer), { bootstrapId: response.bootstrapId, token: response.token }, binding, now + 2)).rejects.toMatchObject({
      code: "MANAGED_TRANSPORT_BOOTSTRAP_REPLAY",
      httpStatus: 409,
    });
  });

  it("rejects a token replay with a different binding and never consumes it", async () => {
    const issuer = new ProviderManagedTransportBootstrapIssuer({ issue: async () => ({ token: "u".repeat(48) }) });
    const now = Date.parse("2026-09-15T00:00:00.000Z");
    const response = await issuer.issue(binding, { tunnelHostname: "mcp.example.test", ttlSeconds: 90, now });
    const wrongBinding = { ...binding, workspaceId: "00000000-0000-4000-8000-000000000399" };

    await expect(consumeManagedTransportBootstrap(runtime(issuer), { bootstrapId: response.bootstrapId, token: response.token }, wrongBinding, now + 1)).rejects.toMatchObject({
      code: "MANAGED_TRANSPORT_BOOTSTRAP_BINDING_MISMATCH",
      httpStatus: 409,
    });
    await expect(consumeManagedTransportBootstrap(runtime(issuer), { bootstrapId: response.bootstrapId, token: response.token }, binding, now + 2)).resolves.toBeUndefined();
  });

  it("rejects expired, unknown, and malformed grants fail closed", async () => {
    const issuer = new ProviderManagedTransportBootstrapIssuer({ issue: async () => ({ token: "v".repeat(48) }) });
    const now = Date.parse("2026-09-15T00:00:00.000Z");
    const response = await issuer.issue(binding, { tunnelHostname: "mcp.example.test", ttlSeconds: 1, now });

    await expect(consumeManagedTransportBootstrap(runtime(issuer), { bootstrapId: response.bootstrapId, token: response.token }, binding, now + 1_001)).rejects.toMatchObject({
      code: "MANAGED_TRANSPORT_BOOTSTRAP_EXPIRED",
      httpStatus: 401,
    });
    await expect(consumeManagedTransportBootstrap(runtime(issuer), { bootstrapId: response.bootstrapId, token: "short" }, binding, now + 1)).rejects.toMatchObject({
      code: "MANAGED_TRANSPORT_BOOTSTRAP_INVALID",
      httpStatus: 401,
    });
    await expect(consumeManagedTransportBootstrap(runtime(issuer), { bootstrapId: "00000000-0000-4000-8000-000000000399", token: response.token }, binding, now + 1)).rejects.toMatchObject({
      code: "MANAGED_TRANSPORT_BOOTSTRAP_INVALID",
      httpStatus: 401,
    });
  });

  it("maps provider failures and malformed grants to an unavailable boundary", async () => {
    const unavailable = new ProviderManagedTransportBootstrapIssuer({ issue: async () => { throw new Error("provider down"); } });
    const now = Date.parse("2026-09-15T00:00:00.000Z");
    await expect(unavailable.issue(binding, { tunnelHostname: "mcp.example.test", ttlSeconds: 90, now })).rejects.toMatchObject({
      code: "MANAGED_TRANSPORT_BOOTSTRAP_PROVIDER_UNAVAILABLE",
      httpStatus: 503,
    });

    const malformed = new ProviderManagedTransportBootstrapIssuer({ issue: async () => ({ token: "short" }) });
    await expect(malformed.issue(binding, { tunnelHostname: "mcp.example.test", ttlSeconds: 90, now })).rejects.toMatchObject({
      code: "MANAGED_TRANSPORT_BOOTSTRAP_INVALID",
      httpStatus: 503,
    });
  });
});
