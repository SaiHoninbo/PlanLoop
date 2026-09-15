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
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  let sequence = 0;
  return {
    calls,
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
      calls.push({ method: "PUT", path: `/cfd_tunnel/${tunnelId}/configurations`, body: input });
    }),
    getTunnelToken: vi.fn(async (tunnelId) => {
      calls.push({ method: "GET", path: `/cfd_tunnel/${tunnelId}/token` });
      return `cloudflare-token-${tunnelId}`.padEnd(48, "x");
    }),
    listDnsCnameRecords: vi.fn(async (hostname) => {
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
    expect(JSON.stringify(api.calls)).not.toContain("test-api-token");
  });

  it("reuses a bound tunnel and rejects a pre-existing DNS mismatch", async () => {
    const api = fakeCloudflareApi();
    const store = new InMemoryCloudflareManagedTransportBindingStore();
    const provider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api, bindingStore: store });
    const context = { tunnelHostname: "legacy.example.test", ttlSeconds: 90, now: Date.parse("2026-09-15T00:00:00.000Z") };
    await provider.issue(bindingA, context);
    await provider.issue(bindingA, context);
    expect(api.createTunnel).toHaveBeenCalledTimes(1);

    const mismatched: CloudflareTunnelApi = { ...api, listDnsCnameRecords: vi.fn(async () => [{ id: "dns-1", type: "CNAME", name: deriveCloudflareManagedTransportRoute(bindingB, "mcp.example.test").publicHostname, content: "wrong.cfargotunnel.com", proxied: true }]) };
    const mismatchProvider = new CloudflareManagedTransportBootstrapProvider({ accountId: "account-1", zoneId: "zone-1", apiToken: "test-api-token", managedBaseDomain: "mcp.example.test", api: mismatched, bindingStore: new InMemoryCloudflareManagedTransportBindingStore() });
    await expect(mismatchProvider.issue(bindingB, context)).rejects.toMatchObject({ code: "CLOUDFLARE_DNS_MISMATCH", httpStatus: 503 });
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

  it("uses the documented native-fetch API paths for tunnel, configuration, DNS, token, and connector readback", async () => {
    const tunnelId = "00000000-0000-4000-8000-000000000477";
    const connectorId = "00000000-0000-4000-8000-000000000478";
    const requests: Array<{ url: string; method: string; body: string | undefined; authorization: string | null }> = [];
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      const headers = new Headers(init?.headers);
      requests.push({ url, method, body, authorization: headers.get("authorization") });
      if (method === "POST" && url.endsWith("/cfd_tunnel")) return apiResponse({ id: tunnelId, name: "planloop-test", config_src: "cloudflare" });
      if (method === "GET" && url.endsWith(`/cfd_tunnel/${tunnelId}`)) return apiResponse({ id: tunnelId, config_src: "cloudflare", status: "healthy" });
      if (method === "PATCH" && url.endsWith(`/cfd_tunnel/${tunnelId}`)) return apiResponse({ id: tunnelId, config_src: "cloudflare", status: "healthy" });
      if (method === "PUT" && url.endsWith(`/cfd_tunnel/${tunnelId}/configurations`)) return apiResponse({});
      if (method === "GET" && url.endsWith(`/cfd_tunnel/${tunnelId}/token`)) return apiResponse("f".repeat(48));
      if (method === "GET" && url.includes("/dns_records?")) return apiResponse([]);
      if (method === "POST" && url.endsWith("/dns_records")) return apiResponse({ id: "dns-1", type: "CNAME", name: "pl-test.mcp.example.test", content: `${tunnelId}.cfargotunnel.com`, proxied: true });
      if (method === "PUT" && url.endsWith("/dns_records/dns-1")) return apiResponse({ id: "dns-1", type: "CNAME", name: "pl-test.mcp.example.test", content: `${tunnelId}.cfargotunnel.com`, proxied: true });
      if (method === "GET" && url.endsWith(`/cfd_tunnel/${tunnelId}/connections`)) return apiResponse({ conns: [{ id: connectorId }] });
      if (method === "GET" && url.endsWith(`/cfd_tunnel/${tunnelId}/connectors/${connectorId}`)) return apiResponse({ id: connectorId });
      if (method === "DELETE" && url.includes(`/cfd_tunnel/${tunnelId}/connections`)) return apiResponse(null);
      return apiResponse({ error: "unhandled" }, 500);
    });
    const client = new CloudflareApiClient({ accountId: "account-1", zoneId: "zone-1", apiToken: "secret-api-token", apiBaseUrl: "https://api.example.test", fetch: fetchImpl });
    const tunnel = await client.createTunnel({ name: "planloop-test", configSrc: "cloudflare" });
    await client.getTunnel(tunnel.id);
    await client.updateTunnelConfiguration(tunnel.id, { ingress: [{ hostname: "pl-test.mcp.example.test", service: "http://127.0.0.1:8888" }] });
    await client.getTunnelToken(tunnel.id);
    await client.listDnsCnameRecords("pl-test.mcp.example.test");
    await client.createDnsCnameRecord({ hostname: "pl-test.mcp.example.test", target: `${tunnel.id}.cfargotunnel.com`, proxied: true });
    await client.updateDnsCnameRecord("dns-1", { hostname: "pl-test.mcp.example.test", target: `${tunnel.id}.cfargotunnel.com`, proxied: true });
    await client.listConnections(tunnel.id);
    await client.getConnector(tunnel.id, connectorId);
    await client.deleteConnections(tunnel.id, connectorId);
    const rotatedToken = await client.rotateTunnelToken(tunnel.id);
    expect(rotatedToken).toBe("f".repeat(48));
    expect(requests.map(request => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
      "POST /accounts/account-1/cfd_tunnel",
      `GET /accounts/account-1/cfd_tunnel/${tunnelId}`,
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
    expect(requests.every(request => request.authorization === "Bearer secret-api-token")).toBe(true);
    expect(JSON.stringify(requests)).not.toContain("tunnel-token");
    expect(JSON.stringify(client)).not.toContain("secret-api-token");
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
