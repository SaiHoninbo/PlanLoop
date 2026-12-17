import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { acceptWorkspaceInvitation, createWorkspaceInvitation, revokeWorkspaceInvitation } from "../src/workspaceInvitationService.js";
import { freshPrismaTestDatabase } from "./helpers/freshPrismaTestDatabase.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const subjectHashSecret = "workspace-invitation-postgres-test-secret-with-256-bits";
const issuer = "https://cloud.example.test/v1/auth/human";
let prisma: PrismaClient | null = null;
let organizationId: string;
let workspaceId: string;
let ownerUserId: string;
let ownerMembershipId: string;

describe.skipIf(!databaseUrl)("PostgreSQL workspace invitation lifecycle", () => {
  beforeAll(async () => {
    prisma = await freshPrismaTestDatabase(databaseUrl!);
    organizationId = randomUUID();
    workspaceId = randomUUID();
    ownerUserId = randomUUID();
    ownerMembershipId = randomUUID();
    await prisma.organization.create({ data: { id: organizationId, slug: `invite-${organizationId}`, displayName: "Invitation integration" } });
    await prisma.workspace.create({ data: { id: workspaceId, organizationId, slug: `invite-${workspaceId}`, displayName: "Main workspace" } });
    await prisma.user.create({ data: { id: ownerUserId, subjectHash: randomUUID(), emailNormalized: "owner@example.test", active: true } });
    await prisma.membership.create({ data: { id: ownerMembershipId, userId: ownerUserId, workspaceId, role: "workspace_owner", status: "ACTIVE" } });
  }, 25_000);

  afterAll(async () => { await prisma?.$disconnect(); });

  it("applies migration 0041 and creates Membership only after one-time invitation acceptance", async () => {
    const email = "member@example.test";
    const messages: Array<{ recipientEmail: string; invitationUrl: string; expiresAt: string }> = [];
    const invitation = await createWorkspaceInvitation(prisma!, {
      actor: { organizationId, userId: ownerUserId, membershipId: ownerMembershipId, role: "workspace_owner" },
      workspaceId,
      email,
      role: "workspace_admin",
      issuer,
      nativeOrganizationId: organizationId,
      subjectHashSecret,
      delivery: { sendVerificationCode: async () => undefined, sendWorkspaceInvitation: async (message) => { messages.push(message); } },
    });

    expect(invitation.status).toBe("PENDING");
    expect(await prisma!.user.findUnique({ where: { emailNormalized: email } })).toBeNull();
    expect(await prisma!.membership.count({ where: { workspaceId, status: "ACTIVE" } })).toBe(1);
    expect(messages).toHaveLength(1);

    const fragment = new URLSearchParams(new URL(messages[0]!.invitationUrl).hash.slice(1));
    const token = fragment.get("token")!;
    const accepted = await acceptWorkspaceInvitation(prisma!, {
      invitationId: invitation.invitationId,
      email,
      token,
      issuer,
      nativeOrganizationId: organizationId,
      subjectHashSecret,
    });
    expect(accepted).toMatchObject({ accepted: true, workspaceName: "Invitation integration / Main workspace" });
    const user = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: email } });
    expect(await prisma!.membership.findUnique({ where: { userId_workspaceId: { userId: user.id, workspaceId } } })).toMatchObject({ role: "workspace_admin", status: "ACTIVE" });
    expect(await prisma!.invitation.findUnique({ where: { id: invitation.invitationId } })).toMatchObject({ status: "ACCEPTED", acceptedAt: expect.any(Date), invitedUserId: user.id, acceptanceTokenHash: null });
    await expect(acceptWorkspaceInvitation(prisma!, { invitationId: invitation.invitationId, email, token, issuer, nativeOrganizationId: organizationId, subjectHashSecret })).rejects.toMatchObject({ code: "INVITATION_INVALID" });
  }, 25_000);

  it("persists revocation and expiry as non-accepting states", async () => {
    const actor = { organizationId, userId: ownerUserId, membershipId: ownerMembershipId, role: "workspace_owner" };
    let revokeUrl = "";
    const revoked = await createWorkspaceInvitation(prisma!, {
      actor, workspaceId, email: "revoked@example.test", role: "workspace_member", issuer,
      nativeOrganizationId: organizationId, subjectHashSecret,
      delivery: { sendVerificationCode: async () => undefined, sendWorkspaceInvitation: async (message) => { revokeUrl = message.invitationUrl; } },
    });
    await expect(revokeWorkspaceInvitation(prisma!, { actor, workspaceId, invitationId: revoked.invitationId })).resolves.toMatchObject({ status: "REVOKED" });
    const revokeToken = new URLSearchParams(new URL(revokeUrl).hash.slice(1)).get("token")!;
    await expect(acceptWorkspaceInvitation(prisma!, { invitationId: revoked.invitationId, email: "revoked@example.test", token: revokeToken, issuer, nativeOrganizationId: organizationId, subjectHashSecret })).rejects.toMatchObject({ code: "INVITATION_INVALID" });
    expect(await prisma!.invitation.findUnique({ where: { id: revoked.invitationId } })).toMatchObject({ status: "REVOKED", revokedAt: expect.any(Date), acceptanceTokenHash: null });

    const now = Date.now();
    const expired = await createWorkspaceInvitation(prisma!, {
      actor, workspaceId, email: "expired@example.test", role: "workspace_member", issuer,
      nativeOrganizationId: organizationId, subjectHashSecret, now: new Date(now - 8 * 24 * 60 * 60 * 1_000),
      delivery: { sendVerificationCode: async () => undefined, sendWorkspaceInvitation: async () => undefined },
    });
    const expiredRow = await prisma!.invitation.findUnique({ where: { id: expired.invitationId } });
    expect(expiredRow).toMatchObject({ status: "PENDING" });
    expect(expiredRow!.expiresAt.getTime()).toBeLessThan(now);
    const expiredToken = expiredRow!.acceptanceTokenHash;
    expect(typeof expiredToken).toBe("string");
    await expect(acceptWorkspaceInvitation(prisma!, { invitationId: expired.invitationId, email: "expired@example.test", token: "A".repeat(43), issuer, nativeOrganizationId: organizationId, subjectHashSecret })).rejects.toMatchObject({ code: "INVITATION_INVALID" });
    expect(await prisma!.membership.count({ where: { workspaceId, status: "ACTIVE" } })).toBe(2);
  }, 25_000);
});
