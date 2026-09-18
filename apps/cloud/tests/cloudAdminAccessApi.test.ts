import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { InMemoryHumanAuthPersistence, MemoryEmailOtpSender, type EmailOtpRuntime } from "../src/emailOtpHumanAuthService.js";
import { issuePlanLoopNativeHumanBearer, type FirstPartyHumanAuthRuntime } from "../src/firstPartyHumanAuthService.js";
import { PrismaCloudAdminAccessRuntime, type CloudAdminAccessRuntime, type CloudAdminActor, type CloudAdminUserSummary } from "../src/cloudAdminAccessService.js";
import { renderCloudAdminCallbackPage } from "../src/cloudAdminSurface.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const adminUserId = "33333333-3333-4333-8333-333333333333";
const adminMembershipId = "44444444-4444-4444-8444-444444444444";
const upstream = { id: "55555555-5555-4555-8555-555555555555", normalizedIssuer: "https://identity.example.test", canonicalAudience: "planloop-upstream", jwksUri: "https://identity.example.test/jwks", authorizationEndpoint: "https://identity.example.test/authorize", tokenEndpoint: "https://identity.example.test/token", oauthClientId: "legacy-unused-client", oauthScopes: ["openid"] } as const;
const statusUpdates: string[] = [];

function summary(userId: string, membershipId: string): CloudAdminUserSummary {
  return { userId, email: "it@foodiebro.tech", userActive: true, membershipId, membershipStatus: "ACTIVE", role: "workspace_member", workspaceId, organizationId, passwordConfigured: false, activationStatus: "INVITED", latestInvitationId: "66666666-6666-4666-8666-666666666666", latestInvitationExpiresAt: null };
}
function adminRuntime(): CloudAdminAccessRuntime {
  statusUpdates.length = 0;
  const actor: CloudAdminActor = { userId: adminUserId, membershipId: adminMembershipId, workspaceId, organizationId, role: "workspace_owner" };
  const user = summary("77777777-7777-4777-8777-777777777777", "88888888-8888-4888-8888-888888888888");
  return {
    authorizeActor: async (identity, requestedWorkspaceId) => { expect(identity.authorityKind).toBe("PLANLOOP_NATIVE"); expect(requestedWorkspaceId).toBe(workspaceId); return actor; },
    listWorkspaces: async () => [{ workspaceId, organizationId, role: "workspace_owner" }],
    listUsers: async () => [user], getUser: async () => user,
    inviteUser: async () => ({ user, invitationId: user.latestInvitationId!, activationChallengeId: "99999999-9999-4999-8999-999999999999" }),
    changeRole: async () => user, changeMembershipStatus: async (_actor, _membershipId, status) => { statusUpdates.push(status); return user; },
    resendActivation: async () => ({ invitationId: user.latestInvitationId!, activationChallengeId: "99999999-9999-4999-8999-999999999999" }),
    requestPasswordRecovery: async () => ({ challengeId: "99999999-9999-4999-8999-999999999999" }),
  };
}
async function makeApp() {
  const persistence = new InMemoryHumanAuthPersistence();
  persistence.nativePrincipals.push({ userId: adminUserId, membershipId: adminMembershipId, organizationId, emailNormalized: "admin@foodiebro.tech", subject: `planloop-native-user:${adminUserId}`, userActive: true, membershipActive: true });
  const config = { enabled: true as const, issuer: "https://planloop.foodiebro.tech", audience: "planloop-desktop", organizationId, organizationSlug: "foodiebro", signingSecret: "cloud-admin-test-signing-secret-with-at-least-256-bits-123456", ttlSeconds: 300, upstream, emailOtp: { enabled: true as const, fromAddress: "no-reply@planloop.foodiebro.tech", providerEndpoint: "https://mail.example.test/send", providerToken: "test-only-token", challengeTtlSeconds: 600, authorizationCodeTtlSeconds: 120, maxAttempts: 3, resendCooldownSeconds: 30 } };
  const emailOtpRuntime: EmailOtpRuntime = { config, persistence, sender: new MemoryEmailOtpSender(), now: () => 1_700_000_000_000 };
  const firstParty: FirstPartyHumanAuthRuntime = { config, upstreamStore: new InMemoryProviderCandidateStore([]), emailOtpRuntime, now: emailOtpRuntime.now };
  const token = await issuePlanLoopNativeHumanBearer(firstParty, persistence.nativePrincipals[0]!).then(result => result.access_token);
  const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), firstPartyHumanAuth: firstParty, cloudAdminAccess: adminRuntime(), resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }) });
  return { app, token };
}
describe("Cloud Admin user-access HTTP surface", () => {
  it("requires a bearer and scopes list-users to an active native admin actor", async () => { const { app, token } = await makeApp(); try { expect((await app.inject({ method: "GET", url: `/v1/admin/workspaces/${workspaceId}/users` })).statusCode).toBe(401); const response = await app.inject({ method: "GET", url: `/v1/admin/workspaces/${workspaceId}/users`, headers: { authorization: `Bearer ${token}` } }); expect(response.statusCode).toBe(200); expect(response.json()).toMatchObject({ users: [{ email: "it@foodiebro.tech", activationStatus: "INVITED" }] }); } finally { await app.close(); } });
  it("keeps password and credential material out of invite payloads", async () => { const { app, token } = await makeApp(); try { const response = await app.inject({ method: "POST", url: `/v1/admin/workspaces/${workspaceId}/users/invite`, headers: { authorization: `Bearer ${token}` }, payload: { email: "new-user@foodiebro.tech", role: "workspace_member", password: "must-not-be-accepted" } }); expect(response.statusCode).toBe(400); } finally { await app.close(); } });
  it("requires a native bearer for membership status mutation and supports explicit revoke", async () => { const { app, token } = await makeApp(); try { const denied = await app.inject({ method: "PATCH", url: `/v1/admin/workspaces/${workspaceId}/memberships/${adminMembershipId}/status`, payload: { status: "REVOKED" } }); expect(denied.statusCode).toBe(401); const response = await app.inject({ method: "PATCH", url: `/v1/admin/workspaces/${workspaceId}/memberships/${adminMembershipId}/status`, headers: { authorization: `Bearer ${token}` }, payload: { status: "REVOKED" } }); expect(response.statusCode).toBe(200); expect(statusUpdates).toEqual(["REVOKED"]); } finally { await app.close(); } });
  it("serves first-party admin and activation pages without exposing credentials", async () => { const { app } = await makeApp(); try { const login = await app.inject({ method: "GET", url: "/admin/login" }); expect(login.statusCode).toBe(200); expect(login.body).toContain("planloop-cloud-admin"); expect(login.body).toContain("/admin/callback"); const page = (await app.inject({ method: "GET", url: "/activate?challenge=99999999-9999-4999-8999-999999999999" })).body; expect(page).toContain("new_password"); expect(page).not.toContain("providerBinding"); const callback = renderCloudAdminCallbackPage("https://planloop.foodiebro.tech"); expect(callback).toContain('data-action="revoke"'); expect(callback).toContain("esc(user.email"); expect(callback).not.toContain("${user.email}"); } finally { await app.close(); } });
  it("keeps native activation fail-closed without a valid challenge", async () => { const { app } = await makeApp(); try { const response = await app.inject({ method: "POST", url: "/v1/auth/human/native/activation/complete", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "challenge_id=99999999-9999-4999-8999-999999999999&otp=000000&new_password=not-a-real-password&confirm_password=not-a-real-password" }); expect([400, 401, 503]).toContain(response.statusCode); } finally { await app.close(); } });
  it("rejects an active password identity that would become ambiguous across workspaces", async () => {
    const actor: CloudAdminActor = { userId: adminUserId, membershipId: adminMembershipId, workspaceId, organizationId, role: "workspace_owner" };
    const tx = {
      workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true, organization: { active: true } }) },
      humanIdentityBinding: { findFirst: async () => null },
      user: { findUnique: async () => ({ id: "99999999-9999-4999-8999-999999999999", emailNormalized: "member@foodiebro.tech", active: true, passwordCredential: { active: true }, memberships: [{ id: "other-membership", status: "ACTIVE", workspace: { id: "other-workspace", organizationId } }] }) },
      membership: { create: async () => { throw new Error("must reject before creating membership"); } },
      auditEvent: { create: async () => undefined },
    };
    const prisma: any = { $transaction: async (fn: (value: any) => unknown) => fn(tx), membership: { findMany: async () => [] } };
    const runtime = new PrismaCloudAdminAccessRuntime({ prisma, nativeIssuer: "https://planloop.foodiebro.tech", subjectHashSecret: "test-subject-hash-secret", emailOtpRuntime: {} as EmailOtpRuntime });
    await expect(runtime.inviteUser(actor, { email: "member@foodiebro.tech", role: "workspace_member" })).rejects.toMatchObject({ code: "ADMIN_NATIVE_IDENTITY_AMBIGUOUS" });
  });
  it("protects the last active workspace owner from role demotion", async () => {
    const actor: CloudAdminActor = { userId: adminUserId, membershipId: adminMembershipId, workspaceId, organizationId, role: "workspace_owner" };
    const targetMembershipId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const prisma: any = {
      membership: { findUnique: async () => ({ id: targetMembershipId, userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", workspaceId, role: "workspace_owner", status: "ACTIVE", workspace: { organizationId, active: true, organization: { active: true } }, user: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", emailNormalized: "owner@foodiebro.tech", active: true, passwordCredential: { active: true } } }) },
      $transaction: async (fn: (value: any) => unknown) => fn({ membership: { count: async () => 1, update: async () => undefined }, auditEvent: { create: async () => undefined } }),
    };
    const runtime = new PrismaCloudAdminAccessRuntime({ prisma, nativeIssuer: "https://planloop.foodiebro.tech", subjectHashSecret: "test-subject-hash-secret" });
    await expect(runtime.changeRole(actor, targetMembershipId, "workspace_member")).rejects.toMatchObject({ code: "ADMIN_LAST_OWNER_PROTECTED" });
  });
});
