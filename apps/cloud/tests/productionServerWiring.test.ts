import { describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  canonicalOrphanDispositionSupervisorBytesV1,
  orphanDispositionRepositoryBaselineDigestV1,
  orphanDispositionSupervisorDigestV1,
  type OrphanDispositionSupervisorObservationV1,
} from "@planloop/shared-contracts";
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
  resolveOrphanDispositionSupervisorVerifier,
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
  it("wires only an explicitly configured independent Supervisor public trust root and stays absent by default", async () => {
    const absent = loadRuntimeConfig({ NODE_ENV: "test" });
    expect(absent.orphanDispositionSupervisorTrustedKeys).toBeNull();
    expect(resolveOrphanDispositionSupervisorVerifier(absent, undefined)).toBeUndefined();

    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const configured = loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_ORPHAN_DISPOSITION_SUPERVISOR_TRUST_ROOTS_JSON: JSON.stringify({
        "supervisor-key-1": { supervisorId: "supervisor-1", publicKeyPem },
      }),
    });
    const verifier = resolveOrphanDispositionSupervisorVerifier(configured, undefined);
    expect(verifier).toBeDefined();
    const baseline = {
      observedAt: "2026-12-05T02:00:00.000Z", repositoryBindingId: "binding-1", repositoryId: "repo-1",
      canonicalRemoteDigest: "f".repeat(64), branch: "main", head: "c".repeat(40), statusDigest: "a".repeat(64),
    };
    const unsigned: OrphanDispositionSupervisorObservationV1 = {
      contractVersion: 1, attestationDigest: "0".repeat(64), attestationKeyId: "supervisor-key-1", attestationSignature: "A".repeat(86),
      observedAt: "2026-12-05T02:00:00.000Z", supervisorId: "supervisor-1", deviceId: "device-1", sessionId: "session-1", hostBootId: "boot-1",
      jobId: "job-1", executionRunId: "run-1", writerLeaseId: "lease-1", repositoryBindingId: "binding-1",
      repositoryBaselineDigest: orphanDispositionRepositoryBaselineDigestV1(baseline), processState: "ABSENT", pid: 1234, processGroupId: 1234,
      processGroupIdentityDigest: "b".repeat(64), observedProcessStartIdentityDigest: null, processGroupState: "EMPTY",
      workspace: { pathDigest: "d".repeat(64), device: "100", inode: "200", writeCapability: "REVOKED", writeRevocationDigest: "e".repeat(64),
        enumerationComplete: true, activeWriterProcessCount: 0, snapshotDigest: "c".repeat(64), durablePreservationDigest: "f".repeat(64) },
    };
    const digested = { ...unsigned, attestationDigest: orphanDispositionSupervisorDigestV1(unsigned) };
    const signed = { ...digested, attestationSignature: sign(null, Buffer.from(canonicalOrphanDispositionSupervisorBytesV1(digested)), privateKey).toString("base64url") };
    await expect(verifier!.verify(signed)).resolves.toMatchObject({
      publicKeyFingerprint: createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex"),
    });
    await expect(verifier!.verify({ ...signed, workspace: { ...signed.workspace, activeWriterProcessCount: 1 } })).resolves.toBeNull();

    const controlledVerifier = { verify: async () => null };
    expect(resolveOrphanDispositionSupervisorVerifier(configured, controlledVerifier)).toBe(controlledVerifier);
    expect(resolveOrphanDispositionSupervisorVerifier(configured, null)).toBeUndefined();
  });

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
