import { describe, expect, it } from "vitest";
import {
  CloudflareManagedTransportBootstrapProvider,
  PrismaCloudflareManagedTransportBindingStore,
  type CloudflareTunnelApi,
} from "../src/cloudflareManagedTransportProvider.js";
import {
  PrismaManagedTransportBootstrapReplayStore,
  createManagedTransportBootstrapRuntime,
} from "../src/managedTransportBootstrapService.js";
import {
  createManagedTransportProductionWiring,
} from "../src/server.js";
import { loadRuntimeConfig } from "../src/runtimeConfig.js";

const deploymentEnv = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://production",
  SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
  PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_ENABLED: "true",
  PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_HOSTNAME: "mcp.example.test",
  PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_TTL_SECONDS: "90",
  PLANLOOP_CLOUDFLARE_ACCOUNT_ID: "account-1",
  PLANLOOP_CLOUDFLARE_ZONE_ID: "zone-1",
  PLANLOOP_CLOUDFLARE_API_TOKEN: "deployment-token-that-must-not-escape",
  PLANLOOP_MANAGED_TRANSPORT_BASE_DOMAIN: "mcp.example.test",
};

function fakePrisma() {
  return {} as any;
}

describe("production managed transport entrypoint wiring", () => {
  it("constructs the native provider and existing durable stores from deployment configuration", async () => {
    const config = loadRuntimeConfig(deploymentEnv);
    expect(config.managedTransportBootstrap?.cloudflare).toEqual({
      accountId: "account-1",
      zoneId: "zone-1",
      managedBaseDomain: "mcp.example.test",
    });

    const fakeApi = {} as CloudflareTunnelApi;
    const wiring = createManagedTransportProductionWiring(
      config.managedTransportBootstrap!,
      deploymentEnv,
      fakePrisma(),
      fakeApi,
    );

    expect(wiring.provider).toBeInstanceOf(CloudflareManagedTransportBootstrapProvider);
    expect((wiring.provider as CloudflareManagedTransportBootstrapProvider).api).toBe(fakeApi);
    expect(wiring.replayStore).toBeInstanceOf(PrismaManagedTransportBootstrapReplayStore);
    expect((wiring.provider as CloudflareManagedTransportBootstrapProvider).bindingStore)
      .toBeInstanceOf(PrismaCloudflareManagedTransportBindingStore);
    expect(JSON.stringify(wiring.provider)).not.toContain(deploymentEnv.PLANLOOP_CLOUDFLARE_API_TOKEN);

    const revoked: unknown[] = [];
    (wiring.provider as CloudflareManagedTransportBootstrapProvider).onDeviceRevoked = async input => { revoked.push(input); };
    await wiring.onDeviceRevokedTransport({ organizationId: "org-1", deviceId: "device-1", endpointIdentity: "endpoint-1" });
    expect(revoked).toEqual([{ organizationId: "org-1", deviceId: "device-1", endpointIdentity: "endpoint-1" }]);

    const runtime = createManagedTransportBootstrapRuntime(
      config.managedTransportBootstrap!,
      wiring.provider,
      wiring.replayStore,
    );
    expect(runtime).toBeDefined();
    expect(runtime?.issuer).toBeDefined();
  });

  it("does not require provider credentials while the feature is disabled", () => {
    const config = loadRuntimeConfig({ NODE_ENV: "test" });
    expect(config.managedTransportBootstrap).toBeNull();
  });

  it("fails closed before server construction when enabled configuration is incomplete", () => {
    const incomplete: Record<string, string | undefined> = {
      ...deploymentEnv,
      PLANLOOP_CLOUDFLARE_API_TOKEN: undefined,
    };
    expect(() => loadRuntimeConfig(incomplete)).toThrowError("PLANLOOP_CLOUDFLARE_API_TOKEN");
    expect(() => createManagedTransportProductionWiring(
      {
        enabled: true,
        tunnelHostname: "mcp.example.test",
        ttlSeconds: 90,
        cloudflare: { accountId: "account-1", zoneId: "zone-1", managedBaseDomain: "mcp.example.test" },
      },
      incomplete,
      fakePrisma(),
    )).toThrowError("PLANLOOP_CLOUDFLARE_API_TOKEN");
  });
});
