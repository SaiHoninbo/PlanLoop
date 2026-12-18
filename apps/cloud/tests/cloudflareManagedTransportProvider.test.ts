import { describe, expect, it, vi } from "vitest";
import {
  CloudflareApiClient,
  CloudflareManagedTransportBootstrapProvider,
  InMemoryCloudflareManagedTransportBindingStore,
  PrismaCloudflareManagedTransportBindingStore,
  deriveCloudflareManagedTransportRoute,
  type CloudflareTunnelApi,
} from "../src/cloudflareManagedTransportProvider.js";
import {
  ProviderManagedTransportBootstrapIssuer,
  consumeManagedTransportBootstrap,
  type ManagedTransportBootstrapBinding,
} from "../src/managedTransportBootstrapService.js";

const bindingA: ManagedTransportBootstrapBinding = {
  organizationId: "00000000-0000-4000-8000-000000000401",
  deviceId: "00000000-0000-4000-8000-000000000402",
  workspaceId: "00000000-0000-4000-8000-000000000403",
  membershipId: "00000000-0000-4000-8000-000000000404",
  sessionId: "00000000-0000-4000-8000-000000000405",
  endpointIdentity: "endpoint_A_123456",
};
const bindingB = { ...bindingA, deviceId: "00000000-0000-4000-8000-000000000412", endpointIdentity: "endpoint_B_123456" };

function fakeCloudflareApi(): CloudflareTunnelApi & { calls: Array<{ method: string; path: string; body?: unknown }> } {
  const tunnels = new Map<string, { id: string; name: string; configSrc: "cloudflare" }>();
  const dns = new Map<string, { id: string; type: "CNAME"; name: string; content: string; proxied: boolean }>();
  const configurations = new Map<string, unknown>();
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  let sequence = 0;
  return {
    calls,
    listTunnelsByName: vi.fn(async (name) => {
      calls.push({ method: "GET", path: `/cfd_tunnel?name=${name}` });
      return [...tunnels.values()].filter(tunnel => tunnel.name === name);
    }),
    getTunnelConfiguration: vi.fn(async (tunnelId) => {
      calls.push({ method: "GET", path: `/cfd_tunnel/${tunnelId}/configurations` });
      return configurations.get(tunnelId) ?? { ingress: [] };
    }),
    createTunnel: vi.fn(async ({ name }) => {
      sequence += 1;
      const id = `00000000-0000-4000-8000-0000000004${20 + sequence}`;
      const tunnel = { id, name, configSrc: "cloudflare" as const };
      tunnels.set(id, tunnel);
      calls.push({ method: "POST", path: "/cfd_tunnel", body: { name, configSrc: "cloudflare" } });
      return tunnel;
    }),
    getTunnel: vi.fn(async (tunnelId) => {
      calls.push({ method: "GET", path: `/cfd_tunnel/${tunnelId}` });
      const tunnel = tunnels.get(tunnelId);
      if (!tunnel) throw new Error("missing tunnel");
      return tunnel;
    }),
    updateTunnelConfiguration: vi.fn(async (tunnelId, input) => {
      configurations.set(tunnelId, { ingress: [...input.ingress, { service: "http_status:404" }] });
      calls.push({ method: "PUT", path: `/cfd_tunnel/${tunnelId}/configurations`, body: input });
    }),
    getTunnelToken: vi.fn(async (tunnelId) => {
      calls.push({ method: "GET", path: `/cfd_tunnel/${tunnelId}/token` });
      return `cloudflare-token-${tunnelId}`.padEnd(48, "x");
    }),
    listDnsRecords: vi.fn(async (hostname) => {
      calls.push({ method: "GET", path: `/dns_records?name=${hostname}` });
      const record = dns.get(hostname);
      return record ? [record] : [];
    }),
    createDnsCnameRecord: vi.fn(async ({ hostname, target, proxied }) => {
      const record = { id: `dns-${hostname}`, type: "CNAME" as const, name: hostname, content: target, proxied };
      dns.set(hostname, record);
      calls.push({ method: "POST", path: "/dns_records", body: record });
      return record;
    }),
    updateDnsCnameRecord: vi.fn(async ({ ...input }: any) => input),
    listConnections: vi.fn(async () => []),
    getConnector: vi.fn(async (tunnelId, connectorId) => ({ id: connectorId, tunnelId })),
    rotateTunnelToken: vi.fn(async () => "rotated-cloudflare-token-123456789012345678901234"),
    deleteConnections: vi.fn(async () => undefined),
  };
}

function apiResponse(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ success: status >= 200 && status < 300, errors: status >= 300 ? [{ code: 1000, message: "redacted" }] : [], result }), { status, headers: { "content-type": "application/json" } });
}

describe("Cloudflare managed transport provider", () => {
  it("requires durable binding storage at the production adapter boundary", () => {
    expect(() => new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api: fakeCloudflareApi() })).toThrowError(expect.objectContaining({ code: "CLOUDFLARE_PROVIDER_BINDING_STORE_REQUIRED" }));
  });

  it("derives deterministic, DNS-safe dedicated routes per endpoint", () => {
    const first = deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test");
    const second = deriveCloudflareManagedTransportRoute(bindingB, "mcp.example.test");
    expect(first).toEqual(deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test"));
    expect(first.publicHostname).not.toBe(second.publicHostname);
    expect(first.tunnelName).not.toBe(second.tunnelName);
    expect(first.target).toBe("http://127.0.0.1:8888");
    expect(first.publicHostname).toMatch(/^[a-z0-9.-]+$/);
    expect(first.publicHostname).not.toContain(bindingA.endpointIdentity);
  });

  it("provisions one tunnel, ingress, CNAME, and token per authoritative endpoint", async () => {
    const api = fakeCloudflareApi();
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: new InMemoryCloudflareManagedTransportBindingStore() });
    const context = { tunnelHostname: "legacy.example.test", ttlSeconds: 90, now: Date.parse("2026-09-15T00:00:00.000Z") };
    const first = await provider.issue(bindingA, context);
    const second = await provider.issue(bindingB, context);
    expect(first.tunnelHostname).toBe(deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test").publicHostname);
    expect(second.tunnelHostname).toBe(deriveCloudflareManagedTransportRoute(bindingB, "mcp.example.test").publicHostname);
    expect(first.tunnelHostname).not.toBe(second.tunnelHostname);
    expect(first.providerTokenLifetime).toBe("PROVIDER_TOKEN_UNTIL_ROTATION");
    expect(api.createTunnel).toHaveBeenCalledTimes(2);
    expect(api.updateTunnelConfiguration).toHaveBeenCalledTimes(2);
    expect(api.createDnsCnameRecord).toHaveBeenCalledTimes(2);
    expect(api.getTunnelToken).toHaveBeenCalledTimes(2);
    const firstWrite = api.calls.findIndex(call => call.method !== "GET");
    expect(api.calls.slice(0, firstWrite).map(call => call.path)).toEqual([
      `/dns_records?name=${first.tunnelHostname}`,
      `/cfd_tunnel?name=${deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test").tunnelName}`,
    ]);
    expect(JSON.stringify(api.calls)).not.toContain("test-api-token");
  });

  it("reuses a bound tunnel with Cloudflare's disabled WARP routing and rejects a pre-existing DNS mismatch", async () => {
    const api = fakeCloudflareApi();
    const store = new InMemoryCloudflareManagedTransportBindingStore();
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: store });
    const context = { tunnelHostname: "legacy.example.test", ttlSeconds: 90, now: Date.parse("2026-09-15T00:00:00.000Z") };
    vi.mocked(api.getTunnelToken).mockRejectedValueOnce(new Error("temporary token read failure"));
    await expect(provider.issue(bindingA, context)).rejects.toThrow("temporary token read failure");
    const route = deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test");
    vi.mocked(api.getTunnelConfiguration).mockResolvedValueOnce({
      ingress: [{ hostname: route.publicHostname, service: route.target }, { service: "http_status:404" }],
      "warp-routing": { enabled: false },
    });
    const existing = await store.find(bindingA);
    expect(existing).toMatchObject({ state: "PROVISIONING" });
    await expect(provider.issue(bindingA, context)).resolves.toMatchObject({ tunnelHostname: route.publicHostname });
    expect(api.createTunnel).toHaveBeenCalledTimes(1);
    expect(api.createDnsCnameRecord).toHaveBeenCalledTimes(1);
    await expect(store.find(bindingA)).resolves.toEqual({ ...existing, state: "ACTIVE" });

    const mismatched: CloudflareTunnelApi = { ...api, listDnsRecords: vi.fn(async () => [{ id: "dns-1", type: "CNAME", name: deriveCloudflareManagedTransportRoute(bindingB, "mcp.example.test").publicHostname, content: "wrong.cfargotunnel.com", proxied: true }]) };
    const mismatchProvider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api: mismatched, bindingStore: new InMemoryCloudflareManagedTransportBindingStore() });
    await expect(mismatchProvider.issue(bindingB, context)).rejects.toMatchObject({ code: "CLOUDFLARE_DNS_MISMATCH", httpStatus: 503 });
  });

  it.each(["foreign CNAME", "non-CNAME", "ambiguous DNS"])("rejects %s before any provider or binding write", async (scenario) => {
    const api = fakeCloudflareApi();
    const store = new InMemoryCloudflareManagedTransportBindingStore();
    const route = deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test");
    const foreign = { id: "foreign-record", type: scenario === "non-CNAME" ? "A" : "CNAME", name: route.publicHostname, content: "foreign.example.test", proxied: true };
    api.listDnsRecords = vi.fn(async () => scenario === "ambiguous DNS" ? [foreign, { ...foreign, id: "other-record" }] : [foreign]);
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: store });
    await expect(provider.issue(bindingA, { tunnelHostname: "ignored.example.test", ttlSeconds: 90, now: 0 })).rejects.toMatchObject({ code: scenario === "ambiguous DNS" ? "CLOUDFLARE_DNS_AMBIGUOUS" : "CLOUDFLARE_DNS_MISMATCH" });
    expect(api.calls.filter(call => call.method !== "GET")).toEqual([]);
    expect(api.createTunnel).not.toHaveBeenCalled();
    expect(api.updateTunnelConfiguration).not.toHaveBeenCalled();
    expect(api.createDnsCnameRecord).not.toHaveBeenCalled();
    expect(api.getTunnelToken).not.toHaveBeenCalled();
    await expect(store.find(bindingA)).resolves.toBeNull();
  });

  it.each(["unbound", "ambiguous", "wrong name", "local mode"])("rejects %s named tunnels before any provider or binding write", async (scenario) => {
    const api = fakeCloudflareApi();
    const store = new InMemoryCloudflareManagedTransportBindingStore();
    const route = deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test");
    const tunnel = { id: "00000000-0000-4000-8000-000000000490", name: scenario === "wrong name" ? "unrelated-tunnel" : route.tunnelName, configSrc: scenario === "local mode" ? "local" : "cloudflare" };
    api.listTunnelsByName = vi.fn(async () => scenario === "ambiguous" ? [tunnel, { ...tunnel, id: "00000000-0000-4000-8000-000000000491" }] : [tunnel]);
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: store });
    const code = scenario === "ambiguous" ? "CLOUDFLARE_TUNNEL_AMBIGUOUS" : scenario === "unbound" ? "CLOUDFLARE_PROVIDER_BINDING_CONFLICT" : "CLOUDFLARE_TUNNEL_BINDING_MISMATCH";
    await expect(provider.issue(bindingA, { tunnelHostname: "ignored.example.test", ttlSeconds: 90, now: 0 })).rejects.toMatchObject({ code });
    expect(api.calls.filter(call => call.method !== "GET")).toEqual([]);
    expect(api.createTunnel).not.toHaveBeenCalled();
    expect(api.updateTunnelConfiguration).not.toHaveBeenCalled();
    expect(api.getTunnelToken).not.toHaveBeenCalled();
    await expect(store.find(bindingA)).resolves.toBeNull();
  });

  it.each(["other hostname", "other service", "other ingress", "origin policy", "tunnel policy", "extended disabled WARP policy"])("preserves an existing bound tunnel when its %s is outside scope", async (scenario) => {
    const api = fakeCloudflareApi();
    const store = new InMemoryCloudflareManagedTransportBindingStore();
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: store });
    const context = { tunnelHostname: "ignored.example.test", ttlSeconds: 90, now: 0 };
    await provider.issue(bindingA, context);
    const before = await store.find(bindingA);
    const route = deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test");
    const rule = { hostname: scenario === "other hostname" ? "other.example.test" : route.publicHostname, service: scenario === "other service" ? "http://127.0.0.1:9000" : route.target };
    const configuration = scenario === "tunnel policy" || scenario === "extended disabled WARP policy"
      ? { ingress: [rule, { service: "http_status:404" }], "warp-routing": scenario === "tunnel policy" ? { enabled: true } : { enabled: false, extraSetting: true } }
      : { ingress: scenario === "other ingress" ? [rule, { hostname: "other.example.test", service: route.target }, { service: "http_status:404" }] : [{ ...rule, ...(scenario === "origin policy" ? { originRequest: { noTLSVerify: true } } : {}) }, { service: "http_status:404" }] };
    api.getTunnelConfiguration = vi.fn(async () => configuration);
    api.calls.length = 0;
    vi.mocked(api.getTunnelToken).mockClear();
    await expect(provider.issue(bindingA, context)).rejects.toMatchObject({ code: "CLOUDFLARE_TUNNEL_CONFIGURATION_MISMATCH" });
    expect(api.calls.filter(call => call.method !== "GET")).toEqual([]);
    expect(api.getTunnelToken).not.toHaveBeenCalled();
    await expect(store.find(bindingA)).resolves.toEqual(before);
  });

  it("stops on a DNS race without overwriting the record or issuing a token", async () => {
    const api = fakeCloudflareApi();
    const store = new InMemoryCloudflareManagedTransportBindingStore();
    const route = deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test");
    api.listDnsRecords = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: "raced-record", type: "CNAME", name: route.publicHostname, content: "foreign.cfargotunnel.com", proxied: true }]);
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: store });
    await expect(provider.issue(bindingA, { tunnelHostname: "ignored.example.test", ttlSeconds: 90, now: 0 })).rejects.toMatchObject({ code: "CLOUDFLARE_DNS_MISMATCH" });
    expect(api.createDnsCnameRecord).not.toHaveBeenCalled();
    expect(api.updateDnsCnameRecord).not.toHaveBeenCalled();
    expect(api.getTunnelToken).not.toHaveBeenCalled();
    await expect(store.find(bindingA)).resolves.toMatchObject({ state: "PROVISIONING" });
  });

  it("fails closed for invalid authority bindings, remote tunnel mismatch, and local tunnel mode", async () => {
    const api = fakeCloudflareApi();
    const store = new InMemoryCloudflareManagedTransportBindingStore();
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: store });
    const context = { tunnelHostname: "legacy.example.test", ttlSeconds: 90, now: Date.parse("2026-09-15T00:00:00.000Z") };
    for (const field of ["organizationId", "deviceId", "workspaceId", "membershipId", "sessionId"] as const) {
      await expect(provider.issue({ ...bindingA, [field]: "not-a-uuid" }, context)).rejects.toMatchObject({ code: "CLOUDFLARE_PROVIDER_BINDING_INVALID" });
    }
    await expect(provider.issue({ ...bindingA, endpointIdentity: "bad\u0000endpoint" }, context)).rejects.toMatchObject({ code: "CLOUDFLARE_PROVIDER_BINDING_INVALID" });

    await provider.issue(bindingA, context);
    const wrongTunnelApi: CloudflareTunnelApi = { ...api, getTunnel: vi.fn(async () => ({ id: "00000000-0000-4000-8000-000000000499", configSrc: "cloudflare" as const })) };
    const wrongTunnelProvider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api: wrongTunnelApi, bindingStore: store });
    await expect(wrongTunnelProvider.issue(bindingA, context)).rejects.toMatchObject({ code: "CLOUDFLARE_TUNNEL_BINDING_MISMATCH" });

    const localModeApi: CloudflareTunnelApi = { ...api, getTunnel: vi.fn(async () => ({ id: (await store.find(bindingA))!.tunnelId, configSrc: "local" as const })) };
    const localModeProvider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api: localModeApi, bindingStore: store });
    await expect(localModeProvider.issue(bindingA, context)).rejects.toMatchObject({ code: "CLOUDFLARE_TUNNEL_MODE_MISMATCH" });
  });

  it("rotates before device revoke or transport retirement and then closes connectors", async () => {
    const api = fakeCloudflareApi();
    const store = new InMemoryCloudflareManagedTransportBindingStore();
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: store });
    const context = { tunnelHostname: "legacy.example.test", ttlSeconds: 90, now: Date.parse("2026-09-15T00:00:00.000Z") };
    await provider.issue(bindingA, context);
    await provider.onDeviceRevoked(bindingA);
    expect(api.rotateTunnelToken).toHaveBeenCalledOnce();
    expect(api.deleteConnections).toHaveBeenCalledOnce();
    await expect(store.find(bindingA)).resolves.toMatchObject({ state: "RETIRED" });
    await expect(provider.onDeviceRevoked(bindingA)).resolves.toBeUndefined();
    expect(api.rotateTunnelToken).toHaveBeenCalledOnce();
    expect(api.deleteConnections).toHaveBeenCalledOnce();
  });

  it("rejects an endpoint collision instead of moving an active route", async () => {
    const store = new InMemoryCloudflareManagedTransportBindingStore();
    const route = deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test");
    await store.save({ organizationId: bindingA.organizationId, deviceId: bindingA.deviceId, endpointIdentity: bindingA.endpointIdentity, tunnelId: "00000000-0000-4000-8000-000000000490", publicHostname: route.publicHostname, providerType: "cloudflare", state: "ACTIVE", updatedAt: "2026-09-15T00:00:00.000Z" });
    await expect(store.save({ organizationId: bindingA.organizationId, deviceId: bindingA.deviceId, endpointIdentity: bindingA.endpointIdentity, tunnelId: "00000000-0000-4000-8000-000000000491", publicHostname: route.publicHostname, providerType: "cloudflare", state: "ACTIVE", updatedAt: "2026-09-15T00:00:01.000Z" })).rejects.toMatchObject({ code: "CLOUDFLARE_PROVIDER_BINDING_CONFLICT" });
  });

  it("preserves PlanLoop one-shot semantics separately from provider token rotation", async () => {
    const api = fakeCloudflareApi();
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: new InMemoryCloudflareManagedTransportBindingStore() });
    const issuer = new ProviderManagedTransportBootstrapIssuer(provider);
    const now = Date.parse("2026-09-15T00:00:00.000Z");
    const response = await issuer.issue(bindingA, { tunnelHostname: "ignored.example.test", ttlSeconds: 1, now });
    expect(response.tunnelHostname).not.toBe("ignored.example.test");
    await consumeManagedTransportBootstrap({ issuer, tunnelHostname: response.tunnelHostname, ttlSeconds: 1 }, { bootstrapId: response.bootstrapId, token: response.token }, bindingA, now + 1);
    await expect(consumeManagedTransportBootstrap({ issuer, tunnelHostname: response.tunnelHostname, ttlSeconds: 1 }, { bootstrapId: response.bootstrapId, token: response.token }, bindingA, now + 2)).rejects.toMatchObject({ code: "MANAGED_TRANSPORT_BOOTSTRAP_REPLAY" });
    const rotated = await provider.onCredentialCompromise(bindingA);
    expect(rotated.providerTokenLifetime).toBe("PROVIDER_TOKEN_UNTIL_ROTATION");
    expect(rotated.reason).toBe("CREDENTIAL_COMPROMISE");
  });

  it("maps Cloudflare HTTP failures, malformed responses, timeout, and rotation failures fail closed", async () => {
    for (const status of [401, 403, 429, 500]) {
      const fetchImpl = vi.fn(async () => apiResponse({ error: "do-not-forward" }, status));
      const client = new CloudflareApiClient({ accountId: "account-1", zoneId: "zone-1", apiToken: "secret-api-token", apiBaseUrl: "https://api.example.test", fetch: fetchImpl });
      await expect(client.createTunnel({ name: "planloop-test", configSrc: "cloudflare" })).rejects.toSatisfy((error: Error) => !error.message.includes("secret-api-token") && !error.message.includes("do-not-forward"));
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
    const malformed = new CloudflareApiClient({ accountId: "account-1", zoneId: "zone-1", apiToken: "secret-api-token", apiBaseUrl: "https://api.example.test", fetch: vi.fn(async () => new Response("not-json", { status: 200 })) });
    await expect(malformed.createTunnel({ name: "planloop-test", configSrc: "cloudflare" })).rejects.toMatchObject({ code: "CLOUDFLARE_RESPONSE_INVALID" });
    const rotation = new CloudflareApiClient({ accountId: "account-1", zoneId: "zone-1", apiToken: "secret-api-token", apiBaseUrl: "https://api.example.test", fetch: vi.fn(async () => apiResponse({ error: "do-not-forward" }, 403)) });
    await expect(rotation.rotateTunnelToken(bindingA.deviceId)).rejects.toMatchObject({ code: "CLOUDFLARE_AUTHORIZATION_FAILED" });
    const timeout = new CloudflareApiClient({ accountId: "account-1", zoneId: "zone-1", apiToken: "secret-api-token", apiBaseUrl: "https://api.example.test", fetch: vi.fn(async () => { throw new Error("timeout"); }) });
    await expect(timeout.getTunnel(bindingA.deviceId)).rejects.toMatchObject({ code: "CLOUDFLARE_API_UNAVAILABLE" });
    const noContent = new CloudflareApiClient({ accountId: "account-1", zoneId: "zone-1", apiToken: "secret-api-token", apiBaseUrl: "https://api.example.test", fetch: vi.fn(async () => new Response(null, { status: 204 })) });
    await expect(noContent.deleteConnections(bindingA.deviceId)).resolves.toBeUndefined();
  });

  it("logs only safe Cloudflare operation diagnostics while preserving the generic provider error", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const upstream = new CloudflareApiClient({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        apiBaseUrl: "https://api.example.test",
        fetch: vi.fn(async () => new Response(JSON.stringify({ success: false, errors: [{ code: 1016, message: "do-not-forward" }] }), {
          status: 503,
          headers: { "content-type": "application/json", "cf-ray": "abcdef1234567890-YYZ" },
        })),
      });
      await expect(upstream.createTunnel({ name: "planloop-private-tunnel-name", configSrc: "cloudflare" }, { appRequestId: "app-request-abc-123" }))
        .rejects.toMatchObject({ code: "CLOUDFLARE_API_UNAVAILABLE", httpStatus: 503 });

      const upstreamLog = String(warning.mock.calls[0]?.[0]);
      expect(JSON.parse(upstreamLog)).toEqual({
        event: "cloudflare.api_attempt_unavailable",
        operation: "tunnel.create",
        failureKind: "upstream_http_5xx",
        attempt: 1,
        retrying: false,
        upstreamStatus: 503,
        cfRay: "abcdef1234567890-YYZ",
        appRequestId: "app-request-abc-123",
      });
      expect(upstreamLog).not.toContain("secret-api-token");
      expect(upstreamLog).not.toContain("account-1");
      expect(upstreamLog).not.toContain("zone-1");
      expect(upstreamLog).not.toContain("api.example.test");
      expect(upstreamLog).not.toContain("planloop-private-tunnel-name");
      expect(upstreamLog).not.toContain("do-not-forward");

      const errorCodesLog = String(warning.mock.calls[1]?.[0]);
      expect(JSON.parse(errorCodesLog)).toEqual({
        event: "cloudflare.api_error_codes",
        operation: "tunnel.create",
        attempt: 1,
        upstreamStatus: 503,
        cfRay: "abcdef1234567890-YYZ",
        errorCodes: [1016],
        appRequestId: "app-request-abc-123",
      });
      expect(errorCodesLog).not.toContain("secret-api-token");
      expect(errorCodesLog).not.toContain("account-1");
      expect(errorCodesLog).not.toContain("zone-1");
      expect(errorCodesLog).not.toContain("planloop-private-tunnel-name");
      expect(errorCodesLog).not.toContain("do-not-forward");

      const networkFetch = vi.fn(async () => { throw new Error("private network details"); });
      const network = new CloudflareApiClient({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        apiBaseUrl: "https://api.example.test",
        fetch: networkFetch,
      });
      await expect(network.getTunnel(bindingA.deviceId)).rejects.toMatchObject({ code: "CLOUDFLARE_API_UNAVAILABLE", httpStatus: 503 });
      const networkLog = String(warning.mock.calls[2]?.[0]);
      expect(JSON.parse(networkLog)).toEqual({
        event: "cloudflare.api_attempt_unavailable",
        operation: "tunnel.read",
        failureKind: "network_request",
        attempt: 1,
        retrying: true,
      });
      const secondNetworkLog = String(warning.mock.calls[3]?.[0]);
      expect(JSON.parse(secondNetworkLog)).toEqual({
        event: "cloudflare.api_attempt_unavailable",
        operation: "tunnel.read",
        failureKind: "network_request",
        attempt: 2,
        retrying: false,
      });
      expect(networkFetch).toHaveBeenCalledTimes(2);
      expect(networkLog).not.toContain("secret-api-token");
      expect(networkLog).not.toContain(bindingA.deviceId);
      expect(networkLog).not.toContain("private network details");
      expect(secondNetworkLog).not.toContain("secret-api-token");
      expect(secondNetworkLog).not.toContain(bindingA.deviceId);
      expect(secondNetworkLog).not.toContain("private network details");
      expect(warning).toHaveBeenCalledTimes(4);
    } finally {
      warning.mockRestore();
    }
  });

  it("correlates provider API diagnostics with scoped app and Railway request ids", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const api = new CloudflareApiClient({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        apiBaseUrl: "https://api.example.test",
        fetch: vi.fn(async () => new Response(JSON.stringify({ success: false, errors: [{ code: 1016, message: "do-not-forward" }] }), {
          status: 503,
          headers: { "content-type": "application/json", "cf-ray": "abcdef1234567890-YYZ" },
        })),
      });
      const provider = new CloudflareManagedTransportBootstrapProvider({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        managedBaseDomain: "mcp.example.test",
        api,
        bindingStore: new InMemoryCloudflareManagedTransportBindingStore(),
      });
      await expect(provider.issue(bindingA, {
        tunnelHostname: "ignored.example.test",
        ttlSeconds: 90,
        now: Date.parse("2026-12-15T00:00:00.000Z"),
        appRequestId: "app-request-abc-123",
        railwayRequestIdHeader: "DI0pIGptQ42JuIE7AQeqjw",
      })).rejects.toMatchObject({ code: "CLOUDFLARE_API_UNAVAILABLE", httpStatus: 503 });

      const events = warning.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(events).toHaveLength(3);
      expect(events.every(event => event.appRequestId === "app-request-abc-123")).toBe(true);
      expect(events.every(event => event.railwayRequestIdHeader === "DI0pIGptQ42JuIE7AQeqjw")).toBe(true);
      expect(events[0]).toMatchObject({ event: "cloudflare.api_attempt_unavailable", operation: "dns.records.list", attempt: 1, retrying: true });
      expect(events[1]).toMatchObject({ event: "cloudflare.api_attempt_unavailable", operation: "dns.records.list", attempt: 2, retrying: false });
      expect(events[2]).toMatchObject({ event: "cloudflare.api_error_codes", operation: "dns.records.list", errorCodes: [1016] });
      const encoded = JSON.stringify(events);
      expect(encoded).not.toContain("secret-api-token");
      expect(encoded).not.toContain("account-1");
      expect(encoded).not.toContain(bindingA.deviceId);
      expect(encoded).not.toContain(bindingA.sessionId);
      expect(encoded).not.toContain("do-not-forward");
    } finally {
      warning.mockRestore();
    }
  });

  it("omits unsafe Railway request-id headers from provider logs", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const client = new CloudflareApiClient({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        apiBaseUrl: "https://api.example.test",
        fetch: vi.fn(async () => new Response(JSON.stringify({ success: false, errors: [] }), { status: 503 })),
      });

      await expect(client.createTunnel(
        { name: "planloop-test", configSrc: "cloudflare" },
        { railwayRequestIdHeader: "railway-id\nspoof" },
      )).rejects.toMatchObject({ code: "CLOUDFLARE_API_UNAVAILABLE", httpStatus: 503 });

      expect(warning).toHaveBeenCalledOnce();
      const event = JSON.parse(String(warning.mock.calls[0]?.[0])) as Record<string, unknown>;
      expect(event).not.toHaveProperty("railwayRequestIdHeader");
      expect(JSON.stringify(event)).not.toContain("spoof");
    } finally {
      warning.mockRestore();
    }
  });

  it("retries a single read-only Cloudflare GET after an upstream 5xx", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const tunnelId = "00000000-0000-4000-8000-000000000477";
      let readAttempt = 0;
      const fetchImpl = vi.fn(async () => {
        readAttempt += 1;
        if (readAttempt === 1) {
          return new Response(JSON.stringify({ success: false }), {
            status: 503,
            headers: { "content-type": "application/json", "cf-ray": "fedcba9876543210-LHR" },
          });
        }
        return apiResponse({ id: tunnelId, name: "planloop-test", config_src: "cloudflare" });
      });
      const client = new CloudflareApiClient({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        apiBaseUrl: "https://api.example.test",
        fetch: fetchImpl,
      });

      await expect(client.getTunnel(tunnelId)).resolves.toMatchObject({ id: tunnelId, name: "planloop-test" });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(warning).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(warning.mock.calls[0]?.[0]))).toEqual({
        event: "cloudflare.api_attempt_unavailable",
        operation: "tunnel.read",
        failureKind: "upstream_http_5xx",
        attempt: 1,
        retrying: true,
        upstreamStatus: 503,
        cfRay: "fedcba9876543210-LHR",
      });
    } finally {
      warning.mockRestore();
    }
  });

  it("bounds Cloudflare API calls and never retries a timed-out mutation", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const timeout = new Error("private timeout detail");
      timeout.name = "TimeoutError";
      const getSignals: AbortSignal[] = [];
      let getAttempt = 0;
      const getFetch = vi.fn(async (_input: string | URL, init?: RequestInit) => {
        getAttempt += 1;
        if (init?.signal instanceof AbortSignal) getSignals.push(init.signal);
        if (getAttempt === 1) throw timeout;
        return apiResponse({ id: bindingA.deviceId, name: "planloop-test", config_src: "cloudflare" });
      });
      const getClient = new CloudflareApiClient({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        apiBaseUrl: "https://api.example.test",
        fetch: getFetch,
      });
      await expect(getClient.getTunnel(bindingA.deviceId)).resolves.toMatchObject({ id: bindingA.deviceId });
      expect(getFetch).toHaveBeenCalledTimes(2);
      expect(getSignals).toHaveLength(2);
      expect(getSignals[0]).not.toBe(getSignals[1]);
      expect(JSON.parse(String(warning.mock.calls[0]?.[0]))).toMatchObject({
        event: "cloudflare.api_attempt_unavailable",
        operation: "tunnel.read",
        failureKind: "request_timeout",
        attempt: 1,
        retrying: true,
      });

      const mutationFetch = vi.fn(async () => { throw timeout; });
      const mutationClient = new CloudflareApiClient({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        apiBaseUrl: "https://api.example.test",
        fetch: mutationFetch,
      });
      await expect(mutationClient.createTunnel({ name: "planloop-test", configSrc: "cloudflare" }))
        .rejects.toMatchObject({ code: "CLOUDFLARE_API_UNAVAILABLE" });
      expect(mutationFetch).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(warning.mock.calls[1]?.[0]))).toMatchObject({
        event: "cloudflare.api_attempt_unavailable",
        operation: "tunnel.create",
        failureKind: "request_timeout",
        attempt: 1,
        retrying: false,
      });
      expect(warning).toHaveBeenCalledTimes(2);
    } finally {
      warning.mockRestore();
    }
  });

  it("retries a read-only GET after response-body timeout but never retries a mutation body", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const timeout = new Error("private response-body timeout");
      timeout.name = "TimeoutError";
      const tunnelId = "00000000-0000-4000-8000-000000000477";
      let getAttempts = 0;
      const getFetch = vi.fn(async () => {
        getAttempts += 1;
        if (getAttempts === 1) {
          return new Response(new ReadableStream({ start: controller => controller.error(timeout) }), { status: 200 });
        }
        return apiResponse({ id: tunnelId, name: "planloop-test", config_src: "cloudflare" });
      });
      const getClient = new CloudflareApiClient({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        apiBaseUrl: "https://api.example.test",
        fetch: getFetch,
      });

      await expect(getClient.getTunnel(tunnelId)).resolves.toMatchObject({ id: tunnelId });
      expect(getFetch).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(warning.mock.calls[0]?.[0]))).toMatchObject({
        event: "cloudflare.api_attempt_unavailable",
        operation: "tunnel.read",
        failureKind: "request_timeout",
        attempt: 1,
        retrying: true,
      });

      const mutationFetch = vi.fn(async () => new Response(
        new ReadableStream({ start: controller => controller.error(timeout) }),
        { status: 200 },
      ));
      const mutationClient = new CloudflareApiClient({
        accountId: "account-1",
        zoneId: "zone-1",
        apiToken: "secret-api-token",
        apiBaseUrl: "https://api.example.test",
        fetch: mutationFetch,
      });
      await expect(mutationClient.createTunnel({ name: "planloop-test", configSrc: "cloudflare" }))
        .rejects.toMatchObject({ code: "CLOUDFLARE_API_UNAVAILABLE" });
      expect(mutationFetch).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(warning.mock.calls[1]?.[0]))).toMatchObject({
        event: "cloudflare.api_attempt_unavailable",
        operation: "tunnel.create",
        failureKind: "request_timeout",
        attempt: 1,
        retrying: false,
      });
      expect(warning).toHaveBeenCalledTimes(2);
      expect(warning.mock.calls.flat().join("\n")).not.toContain("private response-body timeout");
      expect(warning.mock.calls.flat().join("\n")).not.toContain("secret-api-token");
    } finally {
      warning.mockRestore();
    }
  });

  it("uses the documented native-fetch API paths for tunnel, configuration, DNS, token, and connector readback", async () => {
    const tunnelId = "00000000-0000-4000-8000-000000000477";
    const connectorId = "00000000-0000-4000-8000-000000000478";
    const tunnelName = deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test").tunnelName;
    const requests: Array<{ url: string; method: string; body: string | undefined; authorization: string | null }> = [];
    const tunnelToken = Buffer.alloc(34, 0xfb).toString("base64");
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      const headers = new Headers(init?.headers);
      requests.push({ url, method, body, authorization: headers.get("authorization") });
      if (method === "GET" && url.includes("/cfd_tunnel?")) return apiResponse([{ id: tunnelId, name: tunnelName, config_src: "cloudflare" }]);
      if (method === "POST" && url.endsWith("/cfd_tunnel")) return apiResponse({ id: tunnelId, name: "planloop-test", config_src: "cloudflare" });
      if (method === "GET" && url.endsWith(`/cfd_tunnel/${tunnelId}`)) return apiResponse({ id: tunnelId, config_src: "cloudflare", status: "healthy" });
      if (method === "PATCH" && url.endsWith(`/cfd_tunnel/${tunnelId}`)) return apiResponse({ id: tunnelId, config_src: "cloudflare", status: "healthy" });
      if (method === "PUT" && url.endsWith(`/cfd_tunnel/${tunnelId}/configurations`)) return apiResponse({});
      if (method === "GET" && url.endsWith(`/cfd_tunnel/${tunnelId}/configurations`)) return apiResponse({ tunnel_id: tunnelId, config: { ingress: [{ hostname: "pl-test.mcp.example.test", service: "http://127.0.0.1:8888" }, { service: "http_status:404" }] } });
      if (method === "GET" && url.endsWith(`/cfd_tunnel/${tunnelId}/token`)) return apiResponse(tunnelToken);
      if (method === "GET" && url.includes("/dns_records?")) return apiResponse([]);
      if (method === "POST" && url.endsWith("/dns_records")) return apiResponse({ id: "dns-1", type: "CNAME", name: "pl-test.mcp.example.test", content: `${tunnelId}.cfargotunnel.com`, proxied: true });
      if (method === "PUT" && url.endsWith("/dns_records/dns-1")) return apiResponse({ id: "dns-1", type: "CNAME", name: "pl-test.mcp.example.test", content: `${tunnelId}.cfargotunnel.com`, proxied: true });
      if (method === "GET" && url.endsWith(`/cfd_tunnel/${tunnelId}/connections`)) return apiResponse({ conns: [{ id: connectorId }] });
      if (method === "GET" && url.endsWith(`/cfd_tunnel/${tunnelId}/connectors/${connectorId}`)) return apiResponse({ id: connectorId });
      if (method === "DELETE" && url.includes(`/cfd_tunnel/${tunnelId}/connections`)) return apiResponse(null);
      return apiResponse({ error: "unhandled" }, 500);
    });
    const client = new CloudflareApiClient({ accountId: "account-1", zoneId: "zone-1", apiToken: "secret-api-token", apiBaseUrl: "https://api.example.test", fetch: fetchImpl });
    await expect(client.listTunnelsByName(tunnelName)).resolves.toMatchObject([{ id: tunnelId, name: tunnelName, configSrc: "cloudflare" }]);
    const tunnel = await client.createTunnel({ name: "planloop-test", configSrc: "cloudflare" });
    await client.getTunnel(tunnel.id);
    await expect(client.getTunnelConfiguration(tunnel.id)).resolves.toMatchObject({ ingress: [{ hostname: "pl-test.mcp.example.test" }, { service: "http_status:404" }] });
    await client.updateTunnelConfiguration(tunnel.id, { ingress: [{ hostname: "pl-test.mcp.example.test", service: "http://127.0.0.1:8888" }] });
    await expect(client.getTunnelToken(tunnel.id)).resolves.toBe(tunnelToken);
    await client.listDnsRecords("pl-test.mcp.example.test");
    await client.createDnsCnameRecord({ hostname: "pl-test.mcp.example.test", target: `${tunnel.id}.cfargotunnel.com`, proxied: true });
    await client.updateDnsCnameRecord("dns-1", { hostname: "pl-test.mcp.example.test", target: `${tunnel.id}.cfargotunnel.com`, proxied: true });
    await client.listConnections(tunnel.id);
    await client.getConnector(tunnel.id, connectorId);
    await client.deleteConnections(tunnel.id, connectorId);
    const rotatedToken = await client.rotateTunnelToken(tunnel.id);
    expect(rotatedToken).toBe(tunnelToken);
    expect(requests.map(request => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
      "GET /accounts/account-1/cfd_tunnel",
      "POST /accounts/account-1/cfd_tunnel",
      `GET /accounts/account-1/cfd_tunnel/${tunnelId}`,
      `GET /accounts/account-1/cfd_tunnel/${tunnelId}/configurations`,
      `PUT /accounts/account-1/cfd_tunnel/${tunnelId}/configurations`,
      `GET /accounts/account-1/cfd_tunnel/${tunnelId}/token`,
      "GET /zones/zone-1/dns_records",
      "POST /zones/zone-1/dns_records",
      "PUT /zones/zone-1/dns_records/dns-1",
      `GET /accounts/account-1/cfd_tunnel/${tunnelId}/connections`,
      `GET /accounts/account-1/cfd_tunnel/${tunnelId}/connectors/${connectorId}`,
      `DELETE /accounts/account-1/cfd_tunnel/${tunnelId}/connections`,
      `PATCH /accounts/account-1/cfd_tunnel/${tunnelId}`,
      `GET /accounts/account-1/cfd_tunnel/${tunnelId}/token`,
    ]);
    const dnsQuery = new URL(requests.find(request => request.url.includes("/dns_records?"))!.url).searchParams;
    expect(dnsQuery.get("name.exact")).toBe("pl-test.mcp.example.test");
    expect(dnsQuery.has("type")).toBe(false);
    const tunnelQuery = new URL(requests[0].url).searchParams;
    expect(tunnelQuery.get("name")).toBe(tunnelName);
    expect(tunnelQuery.get("is_deleted")).toBe("false");
    expect(tunnelQuery.get("per_page")).toBe("2");
    const ingressRequest = requests.find(request => request.method === "PUT" && request.url.endsWith("/configurations"))!;
    expect(JSON.parse(ingressRequest.body!)).toEqual({ config: { ingress: [{ hostname: "pl-test.mcp.example.test", service: "http://127.0.0.1:8888" }, { service: "http_status:404" }] } });
    expect(requests.every(request => request.authorization === "Bearer secret-api-token")).toBe(true);
    expect(JSON.stringify(requests)).not.toContain("tunnel-token");
    expect(JSON.stringify(client)).not.toContain("secret-api-token");
  });

  it.each(["DNS", "tunnel"])("rejects an incomplete %s uniqueness readback", async (lookup) => {
    const fetchImpl = vi.fn(async (_input: string | URL, _init?: RequestInit) => new Response(JSON.stringify({ success: true, result: [], result_info: { total_count: 3 } }), { status: 200, headers: { "content-type": "application/json" } }));
    const client = new CloudflareApiClient({ accountId: "account-1", zoneId: "zone-1", apiToken: "secret-api-token", apiBaseUrl: "https://api.example.test", fetch: fetchImpl });
    const route = deriveCloudflareManagedTransportRoute(bindingA, "mcp.example.test");
    await expect(lookup === "DNS" ? client.listDnsRecords(route.publicHostname) : client.listTunnelsByName(route.tunnelName)).rejects.toMatchObject({ code: "CLOUDFLARE_RESPONSE_INVALID" });
    expect(fetchImpl.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });

  it("rejects a configuration readback for another tunnel", async () => {
    const client = new CloudflareApiClient({ accountId: "account-1", zoneId: "zone-1", apiToken: "secret-api-token", apiBaseUrl: "https://api.example.test", fetch: vi.fn(async () => apiResponse({ tunnel_id: "00000000-0000-4000-8000-000000000499", config: { ingress: [] } })) });
    await expect(client.getTunnelConfiguration("00000000-0000-4000-8000-000000000490")).rejects.toMatchObject({ code: "CLOUDFLARE_RESPONSE_INVALID" });
  });
});

describe("durable Cloudflare provider binding projection", () => {
  function fakePrisma() {
    const rows: any[] = [];
    const tx = {
      auditEvent: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) => rows.find(row => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => { const row = { id: `audit-${rows.length + 1}`, ...data, createdAt: new Date() }; rows.push(row); return row; },
      },
    };
    return { rows, auditEvent: tx.auditEvent, $transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx) };
  }

  it("persists and recovers binding metadata without raw provider tokens", async () => {
    const prisma = fakePrisma();
    const store = new PrismaCloudflareManagedTransportBindingStore(prisma as any);
    const binding = { organizationId: bindingA.organizationId, deviceId: bindingA.deviceId, endpointIdentity: bindingA.endpointIdentity, tunnelId: "00000000-0000-4000-8000-000000000499", publicHostname: "pl-test.mcp.example.test", providerType: "cloudflare" as const, state: "ACTIVE" as const, updatedAt: "2026-09-15T00:00:00.000Z" };
    await store.save(binding);
    expect(JSON.stringify(prisma.rows)).not.toContain("token");
    await expect(store.find(bindingA)).resolves.toEqual(binding);
  });

  it("rejects corrupt provider binding metadata instead of fabricating a route", async () => {
    const prisma = fakePrisma();
    const store = new PrismaCloudflareManagedTransportBindingStore(prisma as any);
    const valid = { organizationId: bindingA.organizationId, deviceId: bindingA.deviceId, endpointIdentity: bindingA.endpointIdentity, tunnelId: "00000000-0000-4000-8000-000000000498", publicHostname: "pl-test.mcp.example.test", providerType: "cloudflare" as const, state: "ACTIVE" as const, updatedAt: "2026-09-15T00:00:00.000Z" };
    await store.save(valid);
    prisma.rows[0].metadata = { schemaVersion: 1, providerType: "cloudflare" };
    await expect(store.find(bindingA)).rejects.toMatchObject({ code: "CLOUDFLARE_PROVIDER_BINDING_CORRUPT", httpStatus: 503 });
  });

  it("rejects a malformed binding timestamp", async () => {
    const prisma = fakePrisma();
    const store = new PrismaCloudflareManagedTransportBindingStore(prisma as any);
    const valid = { organizationId: bindingA.organizationId, deviceId: bindingA.deviceId, endpointIdentity: bindingA.endpointIdentity, tunnelId: "00000000-0000-4000-8000-000000000497", publicHostname: "pl-test.mcp.example.test", providerType: "cloudflare" as const, state: "ACTIVE" as const, updatedAt: "2026-09-15T00:00:00.000Z" };
    await store.save(valid);
    prisma.rows[0].metadata.updatedAt = "not-a-timestamp";
    await expect(store.find(bindingA)).rejects.toMatchObject({ code: "CLOUDFLARE_PROVIDER_BINDING_CORRUPT" });
  });
});
