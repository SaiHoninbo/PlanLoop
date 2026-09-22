import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type {
  NativeAccountActivationPersistence,
  NativeActivationReadback,
  NativeActivationTargetRecord,
} from "../src/nativeAccountActivationService.js";
import {
  CANONICAL_NATIVE_ACCOUNT_EMAIL,
  activateCanonicalNativeAccount,
  type NativeAccountActivationRuntime,
} from "../src/nativeAccountActivationService.js";
import type {
  ProviderBindingReconciliationConfig,
  ProviderBindingReconciliationOperatorIdentity,
} from "../src/providerBindingReconciliationService.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const userId = "00000000-0000-4000-8000-000000000003";
const membershipId = "00000000-0000-4000-8000-000000000004";
const repositoryId = "00000000-0000-4000-8000-000000000005";
const operationId = "00000000-0000-4000-8000-000000000006";
const operatorKey = "native-activation-operator-key";

function config(overrides: Partial<ProviderBindingReconciliationConfig> = {}): ProviderBindingReconciliationConfig {
  return {
    enabled: true,
    operationId,
    operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    organizationId,
    organizationSlug: "foodiebro",
    production: {
      id: "00000000-0000-4000-8000-000000000007",
      normalizedIssuer: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client",
      canonicalAudience: "planloop-desktop",
      jwksUri: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/keys",
      authorizationEndpoint: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/authorize",
      tokenEndpoint: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/token",
      oauthClientId: "client",
      oauthScopes: ["openid", "profile", "email"],
    },
    ...overrides,
  };
}

const operatorIdentity: ProviderBindingReconciliationOperatorIdentity = {
  subject: "bootstrap-operator",
  normalizedIssuer: "https://planloop.example.test/operator",
  organizationId,
  providerBindingId: null,
  authoritySource: "PLATFORM_BOOTSTRAP",
};

function target(overrides: Partial<NativeActivationTargetRecord> = {}): NativeActivationTargetRecord {
  return {
    organizationId,
    organizationSlug: "foodiebro",
    organizationActive: true,
    workspaceId,
    workspaceOrganizationId: organizationId,
    workspaceActive: true,
    userId,
    userActive: true,
    emailNormalized: null,
    membershipId,
    membershipUserId: userId,
    membershipWorkspaceId: workspaceId,
    membershipStatus: "ACTIVE",
    logicalRepositoryId: repositoryId,
    logicalRepositoryOrganizationId: organizationId,
    logicalRepositoryWorkspaceId: workspaceId,
    logicalRepositoryStatus: "ACTIVE",
    canonicalEmailUserCount: 0,
    providerIdentityBindingCount: 0,
    providerBindingCount: 0,
    passwordCredentialCount: 0,
    humanAuthChallengeCount: 0,
    ...overrides,
  };
}

function readback(overrides: Partial<NativeActivationReadback> = {}): NativeActivationReadback {
  return {
    status: "ACTIVATED",
    idempotentReplay: false,
    organizationId,
    workspaceId,
    userId,
    membershipId,
    logicalRepositoryId: repositoryId,
    emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL,
    userActive: true,
    membershipActive: true,
    auditEventId: "00000000-0000-4000-8000-000000000008",
    providerBindingCountBefore: 0,
    providerBindingCountAfter: 0,
    providerIdentityBindingCount: 0,
    passwordCredentialCount: 0,
    humanAuthChallengeCount: 0,
    ...overrides,
  };
}

class FakeActivationPersistence implements NativeAccountActivationPersistence {
  rows: readonly NativeActivationTargetRecord[];
  calls = 0;
  lastInput: Parameters<NativeAccountActivationPersistence["activateNativePrincipal"]>[0] | null = null;
  result: NativeActivationReadback = readback();

  constructor(rows: readonly NativeActivationTargetRecord[]) {
    this.rows = rows;
  }

  async findApprovedNativeActivationTargets(): Promise<readonly NativeActivationTargetRecord[]> {
    return this.rows;
  }

  async activateNativePrincipal(input: Parameters<NativeAccountActivationPersistence["activateNativePrincipal"]>[0]): Promise<NativeActivationReadback> {
    this.calls += 1;
    this.lastInput = input;
    return this.result;
  }
}

function runtime(persistence: NativeAccountActivationPersistence, overrides: Partial<ProviderBindingReconciliationConfig> = {}): NativeAccountActivationRuntime {
  return { config: config(overrides), persistence };
}

async function activate(
  persistence: NativeAccountActivationPersistence,
  input: Record<string, unknown> = {},
  configOverrides: Partial<ProviderBindingReconciliationConfig> = {},
) {
  return activateCanonicalNativeAccount(runtime(persistence, configOverrides), {
    identity: operatorIdentity,
    rawOperatorKey: operatorKey,
    ...input,
  } as never);
}

describe("governed native account activation", () => {
  it("resolves the one fixed active chain and binds only the approved native email", async () => {
    const persistence = new FakeActivationPersistence([target()]);
    const result = await activate(persistence);
    expect(result).toMatchObject({ status: "ACTIVATED", emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL, idempotentReplay: false });
    expect(persistence.calls).toBe(1);
    expect(persistence.lastInput).toMatchObject({
      target: {
        organizationId,
        userId,
        membershipId,
        workspaceId,
        logicalRepositoryId: repositoryId,
      },
      emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL,
    });
  });

  it.each([
    ["zero target", [], "HUMAN_AUTH_ACTIVATION_TARGET_NOT_FOUND"],
    ["ambiguous target", [target(), target({ userId: "00000000-0000-4000-8000-000000000009" })], "HUMAN_AUTH_ACTIVATION_TARGET_AMBIGUOUS"],
    ["inactive user", [target({ userActive: false })], "HUMAN_AUTH_ACTIVATION_TARGET_INVALID"],
    ["inactive membership", [target({ membershipStatus: "SUSPENDED" })], "HUMAN_AUTH_ACTIVATION_TARGET_INVALID"],
    ["wrong organization", [target({ organizationId: "00000000-0000-4000-8000-000000000010" })], "HUMAN_AUTH_ACTIVATION_TARGET_INVALID"],
    ["wrong workspace", [target({ workspaceOrganizationId: "00000000-0000-4000-8000-000000000010" })], "HUMAN_AUTH_ACTIVATION_TARGET_INVALID"],
    ["duplicate native email", [target({ canonicalEmailUserCount: 2 })], "HUMAN_AUTH_ACTIVATION_TARGET_CONFLICT"],
    ["conflicting emailNormalized", [target({ emailNormalized: "other@example.test" })], "HUMAN_AUTH_ACTIVATION_TARGET_CONFLICT"],
    ["provider identity conflict", [target({ providerIdentityBindingCount: 1 })], "HUMAN_AUTH_ACTIVATION_TARGET_CONFLICT"],
  ] as const)("fails closed for %s", async (_label, rows, code) => {
    const persistence = new FakeActivationPersistence(rows);
    await expect(activate(persistence)).rejects.toMatchObject({ code });
    expect(persistence.calls).toBe(0);
  });

  it("accepts an already-bound exact target only through the idempotent transaction readback", async () => {
    const persistence = new FakeActivationPersistence([target({ emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL, canonicalEmailUserCount: 1 })]);
    persistence.result = readback({ status: "ALREADY_ACTIVATED", idempotentReplay: true });
    const result = await activate(persistence);
    expect(result).toMatchObject({ status: "ALREADY_ACTIVATED", idempotentReplay: true });
    expect(persistence.calls).toBe(1);
  });

  it("rejects invalid operator custody before reading or mutating the target", async () => {
    const persistence = new FakeActivationPersistence([target()]);
    await expect(activate(persistence, { rawOperatorKey: "wrong" })).rejects.toMatchObject({ code: "OPERATOR_KEY_INVALID" });
    await expect(activate(persistence, { identity: { ...operatorIdentity, providerBindingId: "00000000-0000-4000-8000-000000000011" } })).rejects.toMatchObject({ code: "HUMAN_AUTH_ACTIVATION_OPERATOR_INVALID" });
    await expect(activate(persistence, { target: { userId } })).rejects.toMatchObject({ code: "HUMAN_AUTH_ACTIVATION_INPUT_INVALID" });
    expect(persistence.calls).toBe(0);
  });

  it("requires the exact current organization and fixed action operation", async () => {
    const persistence = new FakeActivationPersistence([target()]);
    await expect(activate(persistence, {}, { organizationId: "00000000-0000-4000-8000-000000000012" })).rejects.toMatchObject({ code: "PROVIDER_RECONCILIATION_ORGANIZATION_MISMATCH" });
    expect(persistence.calls).toBe(0);
  });

  it("requires the persistence adapter to prove bounded post-mutation readback", async () => {
    const persistence = new FakeActivationPersistence([target()]);
    persistence.result = readback({ providerBindingCountBefore: 0, providerBindingCountAfter: 1 });
    await expect(activate(persistence)).rejects.toMatchObject({ code: "HUMAN_AUTH_ACTIVATION_READBACK_INVALID" });
    expect(persistence.calls).toBe(1);
  });
});
