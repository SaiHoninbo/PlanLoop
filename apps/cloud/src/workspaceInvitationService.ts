import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import { normalizeCanonicalHumanEmail, type NativeHumanAuthVerificationDelivery } from "./nativeHumanAuthService.js";
import { deriveSubjectHash } from "./subjectIdentity.js";

type Db = PrismaClient & Record<string, any>;
const ADMIN_ROLES = new Set(["workspace_owner", "workspace_admin"]);
const INVITABLE_ROLES = new Set(["workspace_owner", "workspace_admin", "workspace_member"]);
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
const READ_LIMIT = 101;

export interface WorkspaceInvitationActor {
  organizationId: string;
  userId: string;
  membershipId: string;
  role: string;
}

function assertAdminActor(actor: WorkspaceInvitationActor): void {
  if (!actor.organizationId || !actor.userId || !actor.membershipId || !ADMIN_ROLES.has(actor.role)) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
  }
}

function assertSecret(secret: string): void {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new CloudDomainError("RUNTIME_NOT_READY", "workspace invitation signing is not configured", 503);
  }
}

function digest(secret: string, domain: string, value: string): string {
  return createHmac("sha256", secret).update(`${domain}\u0000${value}`, "utf8").digest("hex");
}

function digestMatches(expected: unknown, actual: string): boolean {
  if (typeof expected !== "string" || !/^[0-9a-f]{64}$/u.test(expected)) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(actual, "hex"));
}

function emailHint(email: string): string {
  const at = email.lastIndexOf("@");
  const local = email.slice(0, at);
  return `${Array.from(local)[0] ?? "*"}•••@${email.slice(at + 1)}`;
}

function issuerOrigin(issuer: string): string {
  let parsed: URL;
  try { parsed = new URL(issuer); } catch { throw new CloudDomainError("RUNTIME_NOT_READY", "native human authentication issuer is invalid", 503); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new CloudDomainError("RUNTIME_NOT_READY", "native human authentication issuer is invalid", 503);
  }
  return parsed.origin;
}

function invitationSummary(row: any, now: Date) {
  const expired = row.status === "PENDING" && row.expiresAt instanceof Date && row.expiresAt.getTime() <= now.getTime();
  return {
    invitationId: row.id,
    emailHint: row.inviteeEmailHint,
    role: row.role,
    status: expired ? "EXPIRED" : row.status,
    expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : "",
    acceptedAt: row.acceptedAt instanceof Date ? row.acceptedAt.toISOString() : null,
    revokedAt: row.revokedAt instanceof Date ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : "",
  };
}

export async function listWorkspaceInvitations(
  prisma: PrismaClient,
  input: { actor: WorkspaceInvitationActor; workspaceId: string },
): Promise<{ invitations: readonly ReturnType<typeof invitationSummary>[]; truncated: boolean }> {
  assertAdminActor(input.actor);
  const db = prisma as Db;
  const [workspace, actor] = await Promise.all([
    db.workspace.findFirst({ where: { id: input.workspaceId, organizationId: input.actor.organizationId, active: true, organization: { active: true } }, select: { id: true } }),
    db.membership.findFirst({ where: { id: input.actor.membershipId, userId: input.actor.userId, workspaceId: input.workspaceId, status: "ACTIVE", user: { active: true } }, select: { id: true, role: true } }),
  ]);
  if (!workspace) throw new CloudDomainError("WORKSPACE_NOT_FOUND", "workspace was not found", 404);
  if (!actor || !ADMIN_ROLES.has(actor.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
  const rows = await db.invitation.findMany({
    where: { organizationId: input.actor.organizationId, workspaceId: input.workspaceId },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: READ_LIMIT,
    select: { id: true, inviteeEmailHint: true, role: true, status: true, expiresAt: true, acceptedAt: true, revokedAt: true, createdAt: true },
  });
  const now = new Date();
  return { invitations: rows.slice(0, READ_LIMIT - 1).map((row: any) => invitationSummary(row, now)), truncated: rows.length === READ_LIMIT };
}

export async function createWorkspaceInvitation(
  prisma: PrismaClient,
  input: {
    actor: WorkspaceInvitationActor;
    workspaceId: string;
    email: string;
    role: string;
    issuer: string;
    nativeOrganizationId: string;
    subjectHashSecret: string;
    delivery: NativeHumanAuthVerificationDelivery;
    now?: Date;
  },
): Promise<{ invitationId: string; emailHint: string; role: string; status: "PENDING"; expiresAt: string }> {
  assertAdminActor(input.actor);
  assertSecret(input.subjectHashSecret);
  if (input.actor.organizationId !== input.nativeOrganizationId) {
    throw new CloudDomainError("NATIVE_AUTH_ORGANIZATION_MISMATCH", "workspace invitations must use the configured native identity organization", 409);
  }
  if (!INVITABLE_ROLES.has(input.role)) throw new CloudDomainError("INVITATION_ROLE_INVALID", "invitation role is invalid", 400);
  if (input.role === "workspace_owner" && input.actor.role !== "workspace_owner") {
    throw new CloudDomainError("OWNER_ROLE_REQUIRES_OWNER", "only a workspace owner can invite another owner", 403);
  }
  if (typeof input.delivery.sendWorkspaceInvitation !== "function") {
    throw new CloudDomainError("RUNTIME_NOT_READY", "workspace invitation delivery is not configured", 503);
  }
  const email = normalizeCanonicalHumanEmail(input.email);
  const origin = issuerOrigin(input.issuer);
  const emailHash = digest(input.subjectHashSecret, "workspace-invitation-email-v1", email);
  const token = randomBytes(32).toString("base64url");
  const tokenHash = digest(input.subjectHashSecret, "workspace-invitation-token-v1", token);
  const invitationId = randomUUID();
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);
  const db = prisma as Db;

  let invitation: any;
  try {
    invitation = await db.$transaction(async (tx: any) => {
      const [workspace, actor] = await Promise.all([
        tx.workspace.findFirst({ where: { id: input.workspaceId, organizationId: input.actor.organizationId, active: true, organization: { active: true } }, select: { id: true, displayName: true, organization: { select: { displayName: true } } } }),
        tx.membership.findFirst({ where: { id: input.actor.membershipId, userId: input.actor.userId, workspaceId: input.workspaceId, status: "ACTIVE", user: { active: true } }, select: { id: true, role: true } }),
      ]);
      if (!workspace) throw new CloudDomainError("WORKSPACE_NOT_FOUND", "workspace was not found", 404);
      if (!actor || !ADMIN_ROLES.has(actor.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      if (input.role === "workspace_owner" && actor.role !== "workspace_owner") {
        throw new CloudDomainError("OWNER_ROLE_REQUIRES_OWNER", "only a workspace owner can invite another owner", 403);
      }

      await tx.invitation.updateMany({
        where: { organizationId: input.actor.organizationId, workspaceId: input.workspaceId, inviteeEmailHash: emailHash, status: "PENDING", expiresAt: { lte: now } },
        data: { status: "EXPIRED", acceptanceTokenHash: null, updatedAt: now },
      });
      const duplicate = await tx.invitation.findFirst({
        where: { organizationId: input.actor.organizationId, workspaceId: input.workspaceId, inviteeEmailHash: emailHash, status: "PENDING", expiresAt: { gt: now } },
        select: { id: true },
      });
      if (duplicate) throw new CloudDomainError("INVITATION_ALREADY_PENDING", "an invitation for this email is already pending", 409);

      const existingUser = await tx.user.findUnique({ where: { emailNormalized: email }, select: { id: true, active: true } });
      if (existingUser && !existingUser.active) throw new CloudDomainError("USER_INACTIVE", "an inactive Cloud user cannot accept a workspace invitation", 409);
      if (existingUser) {
        const existingMembership = await tx.membership.findUnique({ where: { userId_workspaceId: { userId: existingUser.id, workspaceId: input.workspaceId } }, select: { id: true, status: true } });
        if (existingMembership && existingMembership.status !== "INVITED") {
          throw new CloudDomainError("MEMBERSHIP_ALREADY_EXISTS", "this account already has a membership in the workspace", 409);
        }
        const activeNativeMemberships = await tx.membership.count({
          where: { userId: existingUser.id, status: "ACTIVE", workspace: { organizationId: input.actor.organizationId, active: true, organization: { active: true } } },
        });
        if (activeNativeMemberships > 0) {
          throw new CloudDomainError("NATIVE_MEMBERSHIP_ALREADY_BOUND", "this account already has an active native workspace sign-in binding", 409);
        }
      }
      const existingIdentityBinding = await tx.humanIdentityBinding.findUnique({ where: { emailNormalized: email }, select: { userId: true, status: true } });
      if (existingIdentityBinding && (!existingUser || existingIdentityBinding.userId !== existingUser.id || existingIdentityBinding.status !== "ACTIVE")) {
        throw new CloudDomainError("HUMAN_IDENTITY_EMAIL_CONFLICT", "this email is bound to a different identity; use the existing approved identity flow", 409);
      }

      const row = await tx.invitation.create({ data: {
        id: invitationId,
        organizationId: input.actor.organizationId,
        workspaceId: input.workspaceId,
        inviteeEmailHash: emailHash,
        inviteeEmailHint: emailHint(email),
        invitedUserId: existingUser?.id ?? null,
        invitedByUserId: input.actor.userId,
        role: input.role,
        acceptanceTokenHash: tokenHash,
        status: "PENDING",
        expiresAt,
        createdAt: now,
        updatedAt: now,
      } });
      await tx.auditEvent.create({ data: {
        organizationId: input.actor.organizationId,
        actorUserId: input.actor.userId,
        action: "WORKSPACE_INVITATION_CREATED",
        resourceType: "INVITATION",
        resourceId: invitationId,
        metadata: { workspaceId: input.workspaceId, inviteeEmailHash: emailHash, role: input.role, expiresAt: expiresAt.toISOString() },
      } });
      return { row, workspaceName: `${workspace.organization.displayName} / ${workspace.displayName}` };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (typeof error === "object" && error !== null && ["P2002", "P2034"].includes((error as any).code)) {
      throw new CloudDomainError("INVITATION_CONFLICT", "workspace invitation changed concurrently; refresh and retry", 409);
    }
    throw error;
  }

  const invitationUrl = new URL("/invitation", origin);
  invitationUrl.hash = new URLSearchParams({ invitationId, token }).toString();
  try {
    await input.delivery.sendWorkspaceInvitation({
      recipientEmail: email,
      workspaceName: invitation.workspaceName,
      role: input.role,
      invitationUrl: invitationUrl.toString(),
      expiresAt: expiresAt.toISOString(),
    });
  } catch {
    try {
      await db.$transaction(async (tx: any) => {
        const revoked = await tx.invitation.updateMany({
          where: { id: invitationId, status: "PENDING", acceptanceTokenHash: tokenHash },
          data: { status: "REVOKED", revokedAt: new Date(), acceptanceTokenHash: null, updatedAt: new Date() },
        });
        if (revoked.count) await tx.auditEvent.create({ data: {
          organizationId: input.actor.organizationId,
          actorUserId: input.actor.userId,
          action: "WORKSPACE_INVITATION_DELIVERY_FAILED",
          resourceType: "INVITATION",
          resourceId: invitationId,
          metadata: { workspaceId: input.workspaceId, role: input.role },
        } });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch { /* the invitation token remains usable only if delivery actually succeeded */ }
    throw new CloudDomainError("INVITATION_DELIVERY_FAILED", "workspace invitation could not be delivered", 503);
  }

  return { invitationId, emailHint: invitation.row.inviteeEmailHint, role: input.role, status: "PENDING", expiresAt: expiresAt.toISOString() };
}

export async function revokeWorkspaceInvitation(
  prisma: PrismaClient,
  input: { actor: WorkspaceInvitationActor; workspaceId: string; invitationId: string; now?: Date },
): Promise<{ invitationId: string; status: "REVOKED" | "ACCEPTED" | "EXPIRED" }> {
  assertAdminActor(input.actor);
  const db = prisma as Db;
  const now = input.now ?? new Date();
  try {
    return await db.$transaction(async (tx: any): Promise<{ invitationId: string; status: "REVOKED" | "ACCEPTED" | "EXPIRED" }> => {
    const [workspace, actor, invitation] = await Promise.all([
      tx.workspace.findFirst({ where: { id: input.workspaceId, organizationId: input.actor.organizationId, active: true, organization: { active: true } }, select: { id: true } }),
      tx.membership.findFirst({ where: { id: input.actor.membershipId, userId: input.actor.userId, workspaceId: input.workspaceId, status: "ACTIVE", user: { active: true } }, select: { id: true, role: true } }),
      tx.invitation.findFirst({ where: { id: input.invitationId, organizationId: input.actor.organizationId, workspaceId: input.workspaceId }, select: { id: true, role: true, status: true, expiresAt: true } }),
    ]);
    if (!workspace) throw new CloudDomainError("WORKSPACE_NOT_FOUND", "workspace was not found", 404);
    if (!actor || !ADMIN_ROLES.has(actor.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
    if (!invitation) throw new CloudDomainError("INVITATION_NOT_FOUND", "invitation was not found", 404);
    if (invitation.role === "workspace_owner" && actor.role !== "workspace_owner") {
      throw new CloudDomainError("OWNER_ROLE_REQUIRES_OWNER", "only a workspace owner can revoke an owner invitation", 403);
    }
    if (invitation.status === "ACCEPTED") return { invitationId: invitation.id, status: "ACCEPTED" };
    if (invitation.status === "EXPIRED" || (invitation.status === "PENDING" && invitation.expiresAt.getTime() <= now.getTime())) {
      if (invitation.status === "PENDING") await tx.invitation.updateMany({ where: { id: invitation.id, status: "PENDING" }, data: { status: "EXPIRED", acceptanceTokenHash: null, updatedAt: now } });
      return { invitationId: invitation.id, status: "EXPIRED" };
    }
    if (invitation.status === "REVOKED") return { invitationId: invitation.id, status: "REVOKED" };
    const result = await tx.invitation.updateMany({
      where: { id: invitation.id, status: "PENDING", revokedAt: null, acceptedAt: null, expiresAt: { gt: now } },
      data: { status: "REVOKED", revokedAt: now, acceptanceTokenHash: null, updatedAt: now },
    });
    if (!result.count) throw new CloudDomainError("INVITATION_CONFLICT", "invitation changed concurrently; refresh and retry", 409);
    await tx.auditEvent.create({ data: {
      organizationId: input.actor.organizationId,
      actorUserId: input.actor.userId,
      action: "WORKSPACE_INVITATION_REVOKED",
      resourceType: "INVITATION",
      resourceId: invitation.id,
      metadata: { workspaceId: input.workspaceId, role: invitation.role },
    } });
    return { invitationId: invitation.id, status: "REVOKED" };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (typeof error === "object" && error !== null && (error as any).code === "P2034") {
      throw new CloudDomainError("INVITATION_CONFLICT", "invitation changed concurrently; refresh and retry", 409);
    }
    throw error;
  }
}

export async function acceptWorkspaceInvitation(
  prisma: PrismaClient,
  input: { invitationId: string; email: string; token: string; issuer: string; nativeOrganizationId: string; subjectHashSecret: string; now?: Date },
): Promise<{ accepted: true; workspaceName: string; email: string }> {
  assertSecret(input.subjectHashSecret);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(input.invitationId) || !/^[A-Za-z0-9_-]{43}$/u.test(input.token)) {
    throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 400);
  }
  const email = normalizeCanonicalHumanEmail(input.email);
  const emailHash = digest(input.subjectHashSecret, "workspace-invitation-email-v1", email);
  const tokenHash = digest(input.subjectHashSecret, "workspace-invitation-token-v1", input.token);
  const now = input.now ?? new Date();
  const db = prisma as Db;
  try {
    return await db.$transaction(async (tx: any) => {
      const invitation = await tx.invitation.findUnique({
        where: { id: input.invitationId },
        select: { id: true, organizationId: true, workspaceId: true, inviteeEmailHash: true, invitedUserId: true, invitedByUserId: true, role: true, acceptanceTokenHash: true, status: true, expiresAt: true, acceptedAt: true, revokedAt: true, workspace: { select: { displayName: true, active: true, organization: { select: { displayName: true, active: true } } } } },
      });
      if (!invitation || invitation.status !== "PENDING" || invitation.acceptedAt || invitation.revokedAt
        || !(invitation.expiresAt instanceof Date) || invitation.expiresAt.getTime() <= now.getTime()
        || invitation.organizationId !== input.nativeOrganizationId
        || !digestMatches(invitation.inviteeEmailHash, emailHash) || !digestMatches(invitation.acceptanceTokenHash, tokenHash)
        || !invitation.workspace.active || !invitation.workspace.organization.active || !invitation.invitedByUserId) {
        throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 400);
      }
      const inviterMembership = await tx.membership.findFirst({
        where: { userId: invitation.invitedByUserId, workspaceId: invitation.workspaceId, status: "ACTIVE", user: { active: true } },
        select: { role: true },
      });
      if (!inviterMembership || !ADMIN_ROLES.has(inviterMembership.role)
        || (invitation.role === "workspace_owner" && inviterMembership.role !== "workspace_owner")) {
        throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 400);
      }
      const existingUser = await tx.user.findUnique({ where: { emailNormalized: email }, select: { id: true, active: true } });
      if (invitation.invitedUserId && (!existingUser || invitation.invitedUserId !== existingUser.id)) {
        throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 400);
      }
      if (existingUser && !existingUser.active) throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 400);
      const existingIdentityBinding = await tx.humanIdentityBinding.findUnique({ where: { emailNormalized: email }, select: { userId: true, status: true } });
      if (existingIdentityBinding && (!existingUser || existingIdentityBinding.userId !== existingUser.id || existingIdentityBinding.status !== "ACTIVE")) {
        throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 400);
      }
      let userId = existingUser?.id as string | undefined;
      let membershipId: string;
      if (userId) {
        const activeNativeMemberships = await tx.membership.count({
          where: { userId, status: "ACTIVE", workspace: { organizationId: invitation.organizationId, active: true, organization: { active: true } } },
        });
        if (activeNativeMemberships > 0) throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 400);
        const existingMembership = await tx.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId: invitation.workspaceId } }, select: { id: true, status: true } });
        if (existingMembership) {
          if (existingMembership.status !== "INVITED") throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 400);
          membershipId = existingMembership.id;
          await tx.membership.update({ where: { id: membershipId }, data: { role: invitation.role, status: "ACTIVE", updatedAt: now } });
        } else {
          membershipId = randomUUID();
          await tx.membership.create({ data: {
            id: membershipId,
            userId,
            workspaceId: invitation.workspaceId,
            role: invitation.role,
            status: "ACTIVE",
            createdAt: now,
            updatedAt: now,
          } });
        }
      } else {
        userId = randomUUID();
        await tx.user.create({ data: {
          id: userId,
          subjectHash: deriveSubjectHash(input.issuer, `planloop-native-user:${userId}`, input.subjectHashSecret),
          emailNormalized: email,
          active: true,
          createdAt: now,
          updatedAt: now,
        } });
        membershipId = randomUUID();
        await tx.membership.create({ data: {
          id: membershipId,
          userId,
          workspaceId: invitation.workspaceId,
          role: invitation.role,
          status: "ACTIVE",
          createdAt: now,
          updatedAt: now,
        } });
      }
      const accepted = await tx.invitation.updateMany({
        where: { id: invitation.id, status: "PENDING", acceptanceTokenHash: tokenHash, expiresAt: { gt: now }, acceptedAt: null, revokedAt: null },
        data: { status: "ACCEPTED", acceptedAt: now, invitedUserId: userId, acceptanceTokenHash: null, updatedAt: now },
      });
      if (!accepted.count) throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 400);
      await tx.auditEvent.create({ data: {
        organizationId: invitation.organizationId,
        actorUserId: userId,
        action: "WORKSPACE_INVITATION_ACCEPTED",
        resourceType: "INVITATION",
        resourceId: invitation.id,
        metadata: { workspaceId: invitation.workspaceId, membershipId, role: invitation.role },
      } });
      return { accepted: true as const, workspaceName: `${invitation.workspace.organization.displayName} / ${invitation.workspace.displayName}`, email };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (typeof error === "object" && error !== null && ["P2002", "P2034"].includes((error as any).code)) {
      throw new CloudDomainError("INVITATION_INVALID", "invitation could not be accepted", 409);
    }
    throw error;
  }
}
