import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PlatformBootstrapRuntime } from "../src/platformBootstrapService.js";
import { provisionNativeInitialAdmin } from "../src/nativeInitialAdminService.js";

const operationId = "00000000-0000-4000-8000-000000000701";
const organizationId = "00000000-0000-4000-8000-000000000702";
const operatorKey = "native-initial-admin-test-key";
const email = "Owner@Example.Test";
const input = {
  operationId,
  email,
  repository: {
    logicalKey: "planloop",
    displayName: "PlanLoop",
    normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop.git",
    defaultBranch: "main",
  },
};

type FakeState = {
  guard: any | null;
  rows: Record<string, any[]>;
  auditEvents: any[];
};

function fixture(options: { partialRows?: string[] } = {}) {
  const state: FakeState = {
    guard: null,
    rows: Object.fromEntries((options.partialRows ?? []).map(name => [name, [{ id: `existing-${name}` }]])),
    auditEvents: [],
  };
  const tx: any = {
    platformBootstrapGuard: {
      findUnique: async ({ where }: any) => {
        if (where.operationId && state.guard?.operationId === where.operationId) return state.guard;
        if (where.platformKey && state.guard?.platformKey === where.platformKey) return state.guard;
        return null;
      },
      create: async ({ data }: any) => { state.guard = { ...data }; return state.guard; },
    },
    auditEvent: {
      findFirst: async ({ where }: any) => state.auditEvents.find(event =>
        event.organizationId === where.organizationId
        && event.action === where.action
        && event.metadata?.operationId === where.metadata?.equals,
      ) ?? null,
      create: async ({ data }: any) => { state.auditEvents.push({ ...data }); return data; },
    },
  };
  for (const model of [
    "organization", "workspace", "organizationIdentityProvider", "user", "membership",
    "logicalRepository", "repositoryAlias", "membershipRepositoryAssignment", "passwordCredential",
  ]) {
    state.rows[model] ??= [];
    tx[model] = {
      count: async () => state.rows[model]!.length,
      create: async ({ data }: any) => { state.rows[model]!.push({ ...data }); return data; },
    };
  }
  const prisma: any = { $transaction: async (callback: (transaction: any) => Promise<unknown>) => callback(tx) };
  const runtime = {
    config: {
      enabled: true,
      operationId,
      operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
      firstUser: {
        enabled: true,
        organizationId,
        organizationSlug: "planloop",
        organizationDisplayName: "PlanLoop",
        workspaceSlug: "main",
        workspaceDisplayName: "Main",
      },
    },
    prisma,
    subjectHashSecret: "native-initial-admin-subject-hash-secret-32-bytes",
  } as unknown as PlatformBootstrapRuntime;
  return { runtime, state };
}

describe("native initial administrator provisioning", () => {
  it("creates one fixed-scope owner graph without creating or disclosing a password", async () => {
    const { runtime, state } = fixture();
    const result = await provisionNativeInitialAdmin(runtime, input, operatorKey, {
      organizationId,
      issuer: "https://planloop.example",
    });

    expect(result).toMatchObject({
      created: true,
      status: "PROVISIONED_NEEDS_EMAIL_VERIFICATION",
      organizationId,
      email: "owner@example.test",
      role: "workspace_owner",
      passwordCredentialCreated: false,
    });
    expect(state.rows.organization).toHaveLength(1);
    expect(state.rows.workspace).toHaveLength(1);
    expect(state.rows.user).toMatchObject([{ emailNormalized: "owner@example.test" }]);
    expect(state.rows.membership).toMatchObject([{ role: "workspace_owner", status: "ACTIVE" }]);
    expect(state.rows.logicalRepository).toMatchObject([{ logicalKey: "planloop", status: "ACTIVE" }]);
    expect(state.rows.repositoryAlias).toMatchObject([{ alias: "planloop", kind: "CANONICAL" }]);
    expect(state.rows.membershipRepositoryAssignment).toHaveLength(1);
    expect(state.rows.passwordCredential).toHaveLength(0);
    expect(state.auditEvents).toHaveLength(1);
    expect(JSON.stringify(state.auditEvents)).not.toContain("owner@example.test");
    expect(result).not.toHaveProperty("password");
    expect(JSON.stringify(result)).not.toContain("owner-password");
  });

  it("replays the same operation with the same identity and rejects changed input", async () => {
    const { runtime, state } = fixture();
    const created = await provisionNativeInitialAdmin(runtime, input, operatorKey, { organizationId, issuer: "https://planloop.example" });
    const replay = await provisionNativeInitialAdmin(runtime, input, operatorKey, { organizationId, issuer: "https://planloop.example" });

    expect(replay).toMatchObject({ created: false, userId: created.userId, membershipId: created.membershipId, repositoryId: created.repositoryId });
    expect(state.auditEvents).toHaveLength(1);
    expect(state.rows.user).toHaveLength(1);
    await expect(provisionNativeInitialAdmin(runtime, { ...input, email: "other@example.test" }, operatorKey, {
      organizationId,
      issuer: "https://planloop.example",
    })).rejects.toMatchObject({ code: "INITIAL_ADMIN_IDEMPOTENCY_CONFLICT", httpStatus: 409 });
  });

  it("fails closed on partial authority state and on an invalid operator key", async () => {
    const partial = fixture({ partialRows: ["workspace"] });
    await expect(provisionNativeInitialAdmin(partial.runtime, input, operatorKey, { organizationId, issuer: "https://planloop.example" }))
      .rejects.toMatchObject({ code: "PLATFORM_PARTIAL_STATE", httpStatus: 409 });
    expect(partial.state.rows.organization).toHaveLength(0);

    const unauthorized = fixture();
    await expect(provisionNativeInitialAdmin(unauthorized.runtime, input, "wrong-key", { organizationId, issuer: "https://planloop.example" }))
      .rejects.toMatchObject({ code: "OPERATOR_KEY_INVALID", httpStatus: 403 });
    expect(unauthorized.state.rows.user).toHaveLength(0);
  });

  it("rejects a noncanonical repository key and mismatched organization before any write", async () => {
    const { runtime, state } = fixture();
    await expect(provisionNativeInitialAdmin(runtime, {
      ...input,
      repository: { ...input.repository, logicalKey: "other" },
    }, operatorKey, { organizationId, issuer: "https://planloop.example" })).rejects.toMatchObject({ code: "INVALID_REPOSITORY_IDENTITY" });
    await expect(provisionNativeInitialAdmin(runtime, input, operatorKey, {
      organizationId: "00000000-0000-4000-8000-000000000799",
      issuer: "https://planloop.example",
    })).rejects.toMatchObject({ code: "INITIAL_ADMIN_SCOPE_UNAVAILABLE" });
    expect(state.rows.organization).toHaveLength(0);
  });
});
