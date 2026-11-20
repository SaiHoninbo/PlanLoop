import { describe, expect, it, vi } from "vitest";
import {
  PrismaManagedTransportBootstrapReplayStore,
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

function fakePrismaAuditLedger() {
  const rows: any[] = [];
  const tx = {
    auditEvent: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => rows
        .filter(row => Object.entries(where).every(([key, value]) => row[key] === value))
        .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0] ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `audit-${rows.length + 1}`, ...data, createdAt: data.createdAt ?? new Date() };
        rows.push(row);
        return row;
      },
    },
  };
  let tail = Promise.resolve();
  const prisma = {
    rows,
    $transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => {
      const run = tail.then(() => callback(tx));
      tail = run.then(() => undefined, () => undefined);
      return run;
    },
  };
  return prisma;
}

describe("managed transport production adapter", () => {
  it("preserves padded provider credentials and consumes a grant exactly once", async () => {
    const token = Buffer.alloc(34, 0xfb).toString("base64");
    const provider = { issue: vi.fn(async () => ({ token })) };
    const issuer = new ProviderManagedTransportBootstrapIssuer(provider);
    const now = Date.parse("2026-09-15T00:00:00.000Z");
    const response = await issuer.issue(binding, { tunnelHostname: "mcp.example.test", ttlSeconds: 90, now });

    expect(provider.issue).toHaveBeenCalledOnce();
    expect(response.oneShot).toBe(true);
    expect(response.token).toBe(token);
    await expect(consumeManagedTransportBootstrap(runtime(issuer), {
      bootstrapId: response.bootstrapId, token: token + "\n",
    }, binding, now + 1)).rejects.toMatchObject({
      code: "MANAGED_TRANSPORT_BOOTSTRAP_INVALID",
      httpStatus: 401,
    });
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

  it("uses the existing AuditEvent ledger for durable, digest-only, atomic one-shot consumption", async () => {
    const prisma = fakePrismaAuditLedger();
    const replayStore = new PrismaManagedTransportBootstrapReplayStore(prisma as any);
    const token = "d".repeat(48);
    const issuer = new ProviderManagedTransportBootstrapIssuer({ issue: async () => ({ token }) }, replayStore);
    const now = Date.parse("2026-09-15T00:00:00.000Z");
    const response = await issuer.issue(binding, { tunnelHostname: "mcp.example.test", ttlSeconds: 90, now });

    expect(JSON.stringify(prisma.rows)).not.toContain(token);
    expect(prisma.rows).toHaveLength(1);

    const results = await Promise.all([
      replayStore.consume({ request: { bootstrapId: response.bootstrapId, token }, binding, now: now + 1 }),
      replayStore.consume({ request: { bootstrapId: response.bootstrapId, token }, binding, now: now + 1 }),
    ]);
    expect(results.sort()).toEqual(["CONSUMED", "REPLAY"]);
    expect(prisma.rows).toHaveLength(2);
    expect(prisma.rows.filter(row => row.action === "MANAGED_TRANSPORT_BOOTSTRAP_CONSUMED")).toHaveLength(1);
  });

  it("keeps durable replay fail-closed for wrong binding, wrong token, and expiry", async () => {
    const prisma = fakePrismaAuditLedger();
    const replayStore = new PrismaManagedTransportBootstrapReplayStore(prisma as any);
    const token = "e".repeat(48);
    const issuer = new ProviderManagedTransportBootstrapIssuer({ issue: async () => ({ token }) }, replayStore);
    const now = Date.parse("2026-09-15T00:00:00.000Z");
    const response = await issuer.issue(binding, { tunnelHostname: "mcp.example.test", ttlSeconds: 1, now });

    await expect(replayStore.consume({ request: { bootstrapId: response.bootstrapId, token }, binding: { ...binding, sessionId: "00000000-0000-4000-8000-000000000399" }, now: now + 1 }))
      .resolves.toBe("BINDING_MISMATCH");
    await expect(replayStore.consume({ request: { bootstrapId: response.bootstrapId, token: "f".repeat(48) }, binding, now: now + 1 }))
      .resolves.toBe("TOKEN_MISMATCH");
    await expect(replayStore.consume({ request: { bootstrapId: response.bootstrapId, token }, binding, now: now + 1_001 }))
      .resolves.toBe("EXPIRED");
    expect(prisma.rows).toHaveLength(1);
  });

  it("maps durable replay-store failures to a 503 instead of granting consumption", async () => {
    const unavailable = new ProviderManagedTransportBootstrapIssuer(
      { issue: async () => ({ token: "g".repeat(48) }) },
      {
        register: async () => undefined,
        consume: async () => { throw new Error("database unavailable"); },
      },
    );
    const now = Date.parse("2026-09-15T00:00:00.000Z");
    const response = await unavailable.issue(binding, { tunnelHostname: "mcp.example.test", ttlSeconds: 90, now });
    await expect(consumeManagedTransportBootstrap(runtime(unavailable), { bootstrapId: response.bootstrapId, token: response.token }, binding, now + 1))
      .rejects.toMatchObject({ code: "MANAGED_TRANSPORT_BOOTSTRAP_REPLAY_STORE_UNAVAILABLE", httpStatus: 503 });
  });
});
