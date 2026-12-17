import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { acceptWorkspaceInvitation, createWorkspaceInvitation, revokeWorkspaceInvitation } from "../src/workspaceInvitationService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const ownerUserId = "33333333-3333-4333-8333-333333333333";
const ownerMembershipId = "44444444-4444-4444-8444-444444444444";
const secret = "workspace-invitation-test-secret-with-more-than-256-bits";
const issuer = "https://cloud.example.test/v1/auth/human";
const email = "new.member@example.test";
const actor = { organizationId, userId: ownerUserId, membershipId: ownerMembershipId, role: "workspace_owner" };
const hash = (domain: string, value: string) => createHmac("sha256", secret).update(`${domain}\u0000${value}`, "utf8").digest("hex");

function database(options: { existingUser?: any; activeNativeMemberships?: number; identityBinding?: any } = {}) {
  const invitations: any[] = [];
  const users: any[] = [];
  const memberships: any[] = [];
  const auditEvents: any[] = [];
  const tx: any = {
    workspace: { findFirst: vi.fn(async () => ({ id: workspaceId, displayName: "Main", organization: { displayName: "PlanLoop" } })) },
    membership: {
      findFirst: vi.fn(async () => ({ id: ownerMembershipId, role: "workspace_owner" })),
      findUnique: vi.fn(async () => null),
      count: vi.fn(async () => options.activeNativeMemberships ?? 0),
      create: vi.fn(async ({ data }: any) => { memberships.push(data); return data; }),
      update: vi.fn(async ({ where, data }: any) => { const row = memberships.find((item) => item.id === where.id); if (row) Object.assign(row, data); return row; }),
    },
    user: {
      findUnique: vi.fn(async () => options.existingUser ?? null),
      create: vi.fn(async ({ data }: any) => { users.push(data); return data; }),
    },
    humanIdentityBinding: { findUnique: vi.fn(async () => options.identityBinding ?? null) },
    invitation: {
      findFirst: vi.fn(async ({ where }: any) => invitations.find((item) => item.id === where.id && (!where.status || item.status === where.status)) ?? null),
      findUnique: vi.fn(async () => invitations[0] ? { ...invitations[0], workspace: { displayName: "Main", active: true, organization: { displayName: "PlanLoop", active: true } } } : null),
      create: vi.fn(async ({ data }: any) => { invitations.push({ ...data }); return invitations[invitations.length - 1]; }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const row = invitations.find((item) => item.id === where.id && (!where.acceptanceTokenHash || item.acceptanceTokenHash === where.acceptanceTokenHash));
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
    auditEvent: { create: vi.fn(async ({ data }: any) => { auditEvents.push(data); return data; }) },
  };
  const prisma = { $transaction: vi.fn(async (callback: (client: any) => unknown, _options?: { isolationLevel: string }) => callback(tx)) };
  return { prisma, tx, invitations, users, memberships, auditEvents };
}

describe("workspace invitation lifecycle", () => {
  it("sends a bounded one-time link without creating membership before acceptance", async () => {
    const db = database();
    const messages: any[] = [];
    const result = await createWorkspaceInvitation(db.prisma as any, {
      actor,
      workspaceId,
      email,
      role: "workspace_member",
      issuer,
      nativeOrganizationId: organizationId,
      subjectHashSecret: secret,
      now: new Date("2026-12-01T00:00:00.000Z"),
      delivery: { sendVerificationCode: async () => undefined, sendWorkspaceInvitation: async (message) => { messages.push(message); } },
    });
    expect(result).toMatchObject({ emailHint: "n•••@example.test", role: "workspace_member", status: "PENDING", expiresAt: "2026-12-08T00:00:00.000Z" });
    expect(result.invitationId).toMatch(/^[0-9a-f-]{36}$/iu);
    expect(db.memberships).toHaveLength(0);
    expect(db.invitations[0]).toMatchObject({ status: "PENDING", role: "workspace_member", invitedByUserId: ownerUserId });
    expect(db.invitations[0].acceptanceTokenHash).not.toBeNull();
    expect(messages).toHaveLength(1);
    const sentUrl = new URL(messages[0].invitationUrl);
    expect(sentUrl.origin).toBe("https://cloud.example.test");
    expect(sentUrl.pathname).toBe("/invitation");
    expect(sentUrl.hash).toContain("token=");
    expect(JSON.stringify(result)).not.toContain(new URLSearchParams(sentUrl.hash.slice(1)).get("token"));
    expect(db.auditEvents[0]).toMatchObject({ action: "WORKSPACE_INVITATION_CREATED", actorUserId: ownerUserId });
    expect(db.prisma.$transaction.mock.calls[0]?.[1]).toMatchObject({ isolationLevel: "Serializable" });
  });

  it("creates the user and active membership atomically after the invitation email proof is presented", async () => {
    const db = database();
    let sentUrl = "";
    const created = await createWorkspaceInvitation(db.prisma as any, {
      actor,
      workspaceId,
      email,
      role: "workspace_admin",
      issuer,
      nativeOrganizationId: organizationId,
      subjectHashSecret: secret,
      delivery: { sendVerificationCode: async () => undefined, sendWorkspaceInvitation: async (message) => { sentUrl = message.invitationUrl; } },
    });
    const parameters = new URLSearchParams(new URL(sentUrl).hash.slice(1));
    const token = parameters.get("token")!;
    expect(db.invitations[0].inviteeEmailHash).toBe(hash("workspace-invitation-email-v1", email));
    expect(db.invitations[0].acceptanceTokenHash).toBe(hash("workspace-invitation-token-v1", token));

    const accepted = await acceptWorkspaceInvitation(db.prisma as any, { invitationId: created.invitationId, email, token, issuer, nativeOrganizationId: organizationId, subjectHashSecret: secret });
    expect(accepted).toMatchObject({ accepted: true, workspaceName: "PlanLoop / Main", email });
    expect(db.users).toHaveLength(1);
    expect(db.users[0]).toMatchObject({ emailNormalized: email, active: true });
    expect(db.memberships).toHaveLength(1);
    expect(db.memberships[0]).toMatchObject({ userId: db.users[0].id, workspaceId, role: "workspace_admin", status: "ACTIVE" });
    expect(db.invitations[0]).toMatchObject({ status: "ACCEPTED", invitedUserId: db.users[0].id, acceptanceTokenHash: null });
    expect(db.auditEvents.map((event) => event.action)).toEqual(["WORKSPACE_INVITATION_CREATED", "WORKSPACE_INVITATION_ACCEPTED"]);
  });

  it("does not create an account or membership for a mismatched email or token", async () => {
    const db = database();
    let sentUrl = "";
    const created = await createWorkspaceInvitation(db.prisma as any, {
      actor,
      workspaceId,
      email,
      role: "workspace_member",
      issuer,
      nativeOrganizationId: organizationId,
      subjectHashSecret: secret,
      delivery: { sendVerificationCode: async () => undefined, sendWorkspaceInvitation: async (message) => { sentUrl = message.invitationUrl; } },
    });
    const token = new URLSearchParams(new URL(sentUrl).hash.slice(1)).get("token")!;
    await expect(acceptWorkspaceInvitation(db.prisma as any, { invitationId: created.invitationId, email: "other@example.test", token, issuer, nativeOrganizationId: organizationId, subjectHashSecret: secret })).rejects.toMatchObject({ code: "INVITATION_INVALID" });
    await expect(acceptWorkspaceInvitation(db.prisma as any, { invitationId: created.invitationId, email, token: "a".repeat(43), issuer, nativeOrganizationId: organizationId, subjectHashSecret: secret })).rejects.toMatchObject({ code: "INVITATION_INVALID" });
    expect(db.users).toHaveLength(0);
    expect(db.memberships).toHaveLength(0);
  });

  it("does not allow an administrator to invite an owner", async () => {
    const db = database();
    await expect(createWorkspaceInvitation(db.prisma as any, {
      actor: { ...actor, role: "workspace_admin" }, workspaceId, email, role: "workspace_owner", issuer, nativeOrganizationId: organizationId,
      subjectHashSecret: secret, delivery: { sendVerificationCode: async () => undefined },
    })).rejects.toMatchObject({ code: "OWNER_ROLE_REQUIRES_OWNER" });
    expect(db.tx.invitation.create).not.toHaveBeenCalled();
  });

  it("preserves the single active native principal and refuses an unapproved email identity merge", async () => {
    const activeMembershipDb = database({ existingUser: { id: "77777777-7777-4777-8777-777777777777", active: true }, activeNativeMemberships: 1 });
    await expect(createWorkspaceInvitation(activeMembershipDb.prisma as any, {
      actor, workspaceId, email, role: "workspace_member", issuer, nativeOrganizationId: organizationId, subjectHashSecret: secret,
      delivery: { sendVerificationCode: async () => undefined, sendWorkspaceInvitation: async () => undefined },
    })).rejects.toMatchObject({ code: "NATIVE_MEMBERSHIP_ALREADY_BOUND" });
    expect(activeMembershipDb.tx.invitation.create).not.toHaveBeenCalled();

    const providerBoundDb = database({ identityBinding: { userId: "88888888-8888-4888-8888-888888888888", status: "ACTIVE" } });
    await expect(createWorkspaceInvitation(providerBoundDb.prisma as any, {
      actor, workspaceId, email, role: "workspace_member", issuer, nativeOrganizationId: organizationId, subjectHashSecret: secret,
      delivery: { sendVerificationCode: async () => undefined, sendWorkspaceInvitation: async () => undefined },
    })).rejects.toMatchObject({ code: "HUMAN_IDENTITY_EMAIL_CONFLICT" });
    expect(providerBoundDb.tx.invitation.create).not.toHaveBeenCalled();
  });

  it("revokes an outstanding invitation and erases its one-time token digest", async () => {
    const db = database();
    let invitationUrl = "";
    const created = await createWorkspaceInvitation(db.prisma as any, {
      actor, workspaceId, email, role: "workspace_member", issuer, nativeOrganizationId: organizationId, subjectHashSecret: secret,
      delivery: { sendVerificationCode: async () => undefined, sendWorkspaceInvitation: async (message) => { invitationUrl = message.invitationUrl; } },
    });
    const tokenHash = db.invitations[0].acceptanceTokenHash;
    const revoked = await revokeWorkspaceInvitation(db.prisma as any, { actor, workspaceId, invitationId: created.invitationId });
    expect(revoked).toEqual({ invitationId: created.invitationId, status: "REVOKED" });
    expect(db.invitations[0]).toMatchObject({ status: "REVOKED", acceptanceTokenHash: null });
    expect(db.invitations[0].acceptanceTokenHash).not.toBe(tokenHash);
    const token = new URLSearchParams(new URL(invitationUrl).hash.slice(1)).get("token")!;
    await expect(acceptWorkspaceInvitation(db.prisma as any, { invitationId: created.invitationId, email, token, issuer, nativeOrganizationId: organizationId, subjectHashSecret: secret })).rejects.toMatchObject({ code: "INVITATION_INVALID" });
    expect(db.memberships).toHaveLength(0);
  });
});
