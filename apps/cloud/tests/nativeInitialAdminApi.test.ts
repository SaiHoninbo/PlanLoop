import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryNativeHumanAuthStore, type NativeHumanAuthRuntime } from "../src/nativeHumanAuthService.js";
import { InMemoryPasswordCredentialLifecycleStore, verifyPlanLoopPassword } from "../src/passwordAuthService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import type { PlatformBootstrapRuntime } from "../src/platformBootstrapService.js";

const operationId = "00000000-0000-4000-8000-000000000801";
const organizationId = "00000000-0000-4000-8000-000000000802";
const operatorKey = "native-initial-admin-api-test-key";
const issuer = "https://planloop.example";
const email = "owner@example.test";

function fixture() {
  const state: { rows: Record<string, any[]>; guard: any | null; auditEvents: any[]; admin: any | null } = {
    rows: {},
    guard: null,
    auditEvents: [],
    admin: null,
  };
  const prisma: any = {};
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
        event.organizationId === where.organizationId && event.action === where.action
        && event.metadata?.operationId === where.metadata?.equals,
      ) ?? null,
      create: async ({ data }: any) => { state.auditEvents.push({ ...data }); return data; },
    },
  };
  for (const model of [
    "organization", "workspace", "organizationIdentityProvider", "user", "membership",
    "logicalRepository", "repositoryAlias", "membershipRepositoryAssignment", "passwordCredential",
  ]) {
    state.rows[model] = [];
    tx[model] = {
      count: async () => state.rows[model]!.length,
      create: async ({ data }: any) => {
        const row = { ...data };
        state.rows[model]!.push(row);
        if (model === "user") state.admin = row;
        return row;
      },
    };
  }
  prisma.$transaction = async (callback: (transaction: any) => Promise<unknown>) => callback(tx);
  prisma.user = {
    ...tx.user,
    findUnique: async ({ where }: any) => {
      const user = state.rows.user!.find((candidate: any) => candidate.id === where.id);
      return user ? { id: user.id, emailNormalized: user.emailNormalized, active: true } : null;
    },
  };

  const platformBootstrap = {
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
    subjectHashSecret: "native-initial-admin-api-subject-hash-secret-32-bytes",
  } as unknown as PlatformBootstrapRuntime;
  const deliveredCodes: string[] = [];
  const nativeHumanAuth = {
    config: {
      enabled: true,
      issuer,
      audience: "planloop-desktop",
      organizationId,
      signingSecret: "native-initial-admin-api-signing-secret-with-at-least-256-bits",
      subjectHashSecret: "native-initial-admin-api-subject-hash-secret-with-at-least-256-bits",
      challengeTtlSeconds: 600,
      authorizationCodeTtlSeconds: 300,
      bearerTtlSeconds: 900,
      maxAttempts: 3,
      rateLimitWindowSeconds: 900,
      maxChallengesPerSubject: 3,
      maxChallengesPerSource: 20,
    },
    store: new InMemoryNativeHumanAuthStore(),
    identityStore: {
      findNativePrincipalsByEmail: async ({ organizationId: requestedOrganizationId, emailNormalized }: any) => {
        const admin = state.admin;
        const membership = state.rows.membership!.find((row: any) => row.userId === admin?.id && row.status === "ACTIVE");
        return admin?.emailNormalized === emailNormalized && requestedOrganizationId === organizationId && membership
          ? [{ userId: admin.id, membershipId: membership.id, organizationId, emailNormalized }]
          : [];
      },
      findNativePrincipal: async ({ organizationId: requestedOrganizationId, userId, membershipId }: any) => {
        const admin = state.admin;
        const membership = state.rows.membership!.find((row: any) => row.id === membershipId && row.userId === userId && row.status === "ACTIVE");
        return requestedOrganizationId === organizationId && admin?.id === userId && membership
          ? { userId, membershipId, organizationId, emailNormalized: admin.emailNormalized }
          : null;
      },
    },
    delivery: { sendVerificationCode: async ({ code }: { code: string }) => { deliveredCodes.push(code); } },
    now: () => 1_700_000_000_000,
    generateVerificationCode: () => "123456",
  } as NativeHumanAuthRuntime;
  const credentials = new InMemoryPasswordCredentialLifecycleStore();
  nativeHumanAuth.passwordAuth = { config: { enabled: true }, store: credentials };
  nativeHumanAuth.passwordCredentialLifecycle = { config: { enabled: true }, store: credentials };

  const app = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    platformBootstrap,
    nativeHumanAuth,
    humanAuthMode: "NATIVE_ONLY",
    cloudAdministrationPrisma: prisma,
    resolveFreshSessionWorkspaces: async () => {
      const admin = state.admin;
      const membership = state.rows.membership!.find((row: any) => row.userId === admin?.id);
      const workspace = state.rows.workspace!.find((row: any) => row.id === membership?.workspaceId);
      return {
        userId: admin?.id ?? null,
        identityResolution: "EXACT_BOUND_PRINCIPAL",
        truncated: false,
        workspaces: membership && workspace ? [{
          organizationId,
          workspaceId: workspace.id,
          membershipId: membership.id,
          displayName: workspace.displayName,
          role: membership.role,
          status: membership.status,
        }] : [],
      };
    },
    resolveMembership: async () => {
      const membership = state.rows.membership![0];
      return membership
        ? { membershipActive: true, role: membership.role, membershipId: membership.id, userId: membership.userId }
        : { membershipActive: false, role: "" };
    },
  } as any);
  return { app, state, deliveredCodes, credentials };
}

describe("native initial admin and account lifecycle product path", () => {
  it("provisions one owner, sets a password through verified recovery, and reads back the same owner", async () => {
    const { app, state, deliveredCodes, credentials } = fixture();
    try {
      const created = await app.inject({
        method: "POST",
        url: "/v1/operator/platform-native-initial-admin",
        headers: {
          "x-planloop-operator-key": operatorKey,
          "x-planloop-operator-operation-id": operationId,
        },
        payload: {
          email,
          repository: {
            logicalKey: "planloop",
            displayName: "PlanLoop",
            normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop.git",
            defaultBranch: "main",
          },
        },
      });

      expect(created.statusCode).toBe(201);
      expect(created.headers["cache-control"]).toBe("no-store");
      const initialAdmin = created.json() as { userId: string; workspaceId: string; membershipId: string; role: string; passwordCredentialCreated: boolean };
      expect(initialAdmin).toMatchObject({ role: "workspace_owner", passwordCredentialCreated: false });
      expect(state.rows.passwordCredential).toHaveLength(0);

      const recovery = await app.inject({ method: "POST", url: "/v1/account/password/recovery/start", payload: { email } });
      expect(recovery.statusCode).toBe(200);
      const challenge = recovery.json() as { transactionId: string; state: string; status: string };
      expect(challenge.status).toBe("CODE_SENT");
      expect(challenge).not.toHaveProperty("code");
      expect(deliveredCodes).toEqual(["123456"]);

      const password = "owner-password-2026";
      const completed = await app.inject({
        method: "POST",
        url: "/v1/account/password/recovery/complete",
        payload: { transaction_id: challenge.transactionId, state: challenge.state, email, code: deliveredCodes[0], new_password: password },
      });
      expect(completed.statusCode).toBe(200);
      expect(completed.json()).toEqual({ status: "PASSWORD_READY" });
      const credential = await credentials.findByUserId(initialAdmin.userId);
      expect(await verifyPlanLoopPassword(password, credential!.passwordHash)).toBe(true);

      const reusedChallenge = await app.inject({
        method: "POST",
        url: "/v1/account/password/recovery/complete",
        payload: { transaction_id: challenge.transactionId, state: challenge.state, email, code: deliveredCodes[0], new_password: password },
      });
      expect(reusedChallenge.statusCode).toBe(409);

      const verifier = "C".repeat(43);
      const codeChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
      const redirectUri = `${issuer}/admin/callback`;
      const authorize = await app.inject({
        method: "GET",
        url: `/v1/auth/human/authorize?response_type=code&client_id=planloop-cloud-admin&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid&state=admin-state&code_challenge=${codeChallenge}&code_challenge_method=S256`,
      });
      expect(authorize.statusCode).toBe(302);
      const verificationUrl = new URL(authorize.headers.location!);
      const passwordLogin = await app.inject({
        method: "POST",
        url: "/v1/auth/human/password",
        headers: { accept: "application/json" },
        payload: {
          transaction_id: verificationUrl.searchParams.get("transaction_id"),
          state: verificationUrl.searchParams.get("state"),
          email,
          password,
        },
      });
      expect(passwordLogin.statusCode).toBe(200);
      const authorization = passwordLogin.json() as { code: string; state: string; redirectUri: string };
      expect(authorization.redirectUri).toBe(redirectUri);

      const token = await app.inject({
        method: "POST",
        url: "/v1/auth/human/token",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: "planloop-cloud-admin",
          code: authorization.code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          state: authorization.state,
        }).toString(),
      });
      expect(token.statusCode).toBe(200);
      const readback = await app.inject({
        method: "GET",
        url: "/v1/admin/workspaces",
        headers: { authorization: `Bearer ${token.json().access_token}` },
      });
      expect(readback.statusCode).toBe(200);
      expect(readback.json()).toMatchObject({
        account: { userId: initialAdmin.userId, email },
        workspaces: [{ workspaceId: initialAdmin.workspaceId, membershipId: initialAdmin.membershipId, role: "workspace_owner", status: "ACTIVE" }],
      });
      expect(JSON.stringify(readback.json())).not.toContain(password);
    } finally {
      await app.close();
    }
  });

  it("requires both operator operation ID and the configured operator key before provisioning", async () => {
    const { app, state } = fixture();
    const payload = {
      email,
      repository: {
        logicalKey: "planloop",
        displayName: "PlanLoop",
        normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop.git",
        defaultBranch: "main",
      },
    };
    try {
      const missingOperation = await app.inject({
        method: "POST", url: "/v1/operator/platform-native-initial-admin",
        headers: { "x-planloop-operator-key": operatorKey }, payload,
      });
      expect(missingOperation.statusCode).toBe(403);
      expect(missingOperation.json()).toEqual({ error: "OPERATOR_OPERATION_ID_REQUIRED" });

      const missingKey = await app.inject({
        method: "POST", url: "/v1/operator/platform-native-initial-admin",
        headers: { "x-planloop-operator-operation-id": operationId }, payload,
      });
      expect(missingKey.statusCode).toBe(403);
      expect(missingKey.json()).toEqual({ error: "OPERATOR_KEY_REQUIRED" });
      expect(state.rows.user).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
