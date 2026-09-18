import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import { deriveSubjectHash } from "./subjectIdentity.js";
import { normalizeEmail, requestNativePasswordActivationOtp, requestNativePasswordRecoveryOtp, type EmailOtpRuntime } from "./emailOtpHumanAuthService.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

type Db = PrismaClient & Record<string, any>;
const ADMIN_ROLES = new Set(["workspace_owner", "workspace_admin"]);
const ASSIGNABLE_ROLES = new Set(["workspace_owner", "workspace_admin", "workspace_member", "member"]);
const MAX_ADMIN_WORKSPACES = 64;
const MAX_ADMIN_USERS = 500;

export interface CloudAdminActor { userId: string; membershipId: string; workspaceId: string; organizationId: string; role: string; }
export interface CloudAdminUserSummary {
  userId: string; email: string | null; userActive: boolean; membershipId: string; membershipStatus: string;
  role: string; workspaceId: string; organizationId: string; passwordConfigured: boolean;
  activationStatus: "INVITED" | "ACTIVATION_PENDING" | "ACTIVE" | "DISABLED";
  latestInvitationId: string | null; latestInvitationExpiresAt: string | null;
}

export interface CloudAdminAccessRuntime {
  authorizeActor(identity: ValidatedCloudIdentity, workspaceId: string): Promise<CloudAdminActor>;
  listWorkspaces(identity: ValidatedCloudIdentity): Promise<readonly { workspaceId: string; organizationId: string; role: string }[]>;
  listUsers(actor: CloudAdminActor): Promise<readonly CloudAdminUserSummary[]>;
  getUser(actor: CloudAdminActor, userId: string): Promise<CloudAdminUserSummary>;
  inviteUser(actor: CloudAdminActor, input: { email: string; role: string }): Promise<{ user: CloudAdminUserSummary; invitationId: string | null; activationChallengeId: string | null }>;
  changeRole(actor: CloudAdminActor, membershipId: string, role: string): Promise<CloudAdminUserSummary>;
  changeMembershipStatus(actor: CloudAdminActor, membershipId: string, status: "ACTIVE" | "SUSPENDED" | "REVOKED"): Promise<CloudAdminUserSummary>;
  resendActivation(actor: CloudAdminActor, membershipId: string): Promise<{ invitationId: string; activationChallengeId: string }>;
  requestPasswordRecovery(actor: CloudAdminActor, membershipId: string): Promise<{ challengeId: string }>;
}

interface Options { prisma: PrismaClient; nativeIssuer: string; subjectHashSecret: string; emailOtpRuntime?: EmailOtpRuntime; }
const summaryStatus = (row: any): CloudAdminUserSummary["activationStatus"] => {
  if (!row.userActive || row.membershipStatus !== "ACTIVE") return "DISABLED";
  if (row.passwordConfigured) return "ACTIVE";
  if (row.latestInvitationStatus === "INVITED") return "INVITED";
  return "ACTIVATION_PENDING";
};
function toSummary(row: any): CloudAdminUserSummary {
  return {
    userId: row.userId, email: row.emailNormalized ?? null, userActive: row.userActive === true,
    membershipId: row.membershipId, membershipStatus: row.membershipStatus, role: row.role,
    workspaceId: row.workspaceId, organizationId: row.organizationId, passwordConfigured: row.passwordConfigured === true,
    activationStatus: summaryStatus(row), latestInvitationId: row.latestInvitationId ?? null,
    latestInvitationExpiresAt: row.latestInvitationExpiresAt instanceof Date ? row.latestInvitationExpiresAt.toISOString() : row.latestInvitationExpiresAt ?? null,
  };
}
function audit(actor: CloudAdminActor, resourceId: string | null, action: string, metadata: Record<string, unknown> = {}) {
  return { organizationId: actor.organizationId, actorUserId: actor.userId, action, resourceType: "User", resourceId, metadata: { ...metadata, actorUserId: actor.userId, actorMembershipId: actor.membershipId, workspaceId: actor.workspaceId } };
}
function assertRole(role: string): string {
  if (!ASSIGNABLE_ROLES.has(role)) throw new CloudDomainError("ADMIN_ROLE_INVALID", "the requested role is not part of the existing role contract", 400);
  return role;
}
function assertCanAssignRole(actor: CloudAdminActor, role: string): string {
  const normalized = assertRole(role);
  if (actor.role === "workspace_admin" && ADMIN_ROLES.has(normalized)) throw new CloudDomainError("ADMIN_ROLE_ESCALATION", "workspace admins cannot assign owner/admin roles", 403);
  return normalized;
}

export class PrismaCloudAdminAccessRuntime implements CloudAdminAccessRuntime {
  private readonly prisma: Db;
  constructor(private readonly options: Options) { this.prisma = options.prisma as Db; }

  async authorizeActor(identity: ValidatedCloudIdentity, workspaceId: string): Promise<CloudAdminActor> {
    if (identity.authorityKind !== "PLANLOOP_NATIVE" || !identity.nativeUserId || !identity.nativeMembershipId) throw new CloudDomainError("ADMIN_NATIVE_AUTH_REQUIRED", "Cloud Admin requires a PlanLoop-native human bearer", 403);
    const row = await this.prisma.membership.findFirst({ where: { id: identity.nativeMembershipId, userId: identity.nativeUserId, workspaceId, status: "ACTIVE", role: { in: [...ADMIN_ROLES] }, workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } } }, select: { id: true, userId: true, workspaceId: true, role: true, workspace: { select: { organizationId: true } } } });
    if (!row) throw new CloudDomainError("ADMIN_MEMBERSHIP_NOT_AUTHORIZED", "an active owner/admin membership is required", 403);
    return { userId: row.userId, membershipId: row.id, workspaceId: row.workspaceId, organizationId: row.workspace.organizationId, role: row.role };
  }

  async listWorkspaces(identity: ValidatedCloudIdentity): Promise<readonly { workspaceId: string; organizationId: string; role: string }[]> {
    if (identity.authorityKind !== "PLANLOOP_NATIVE" || !identity.nativeUserId) throw new CloudDomainError("ADMIN_NATIVE_AUTH_REQUIRED", "Cloud Admin requires a PlanLoop-native human bearer", 403);
    const rows = await this.prisma.membership.findMany({ where: { userId: identity.nativeUserId, status: "ACTIVE", role: { in: [...ADMIN_ROLES] }, workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } } }, select: { workspaceId: true, role: true, workspace: { select: { organizationId: true } } }, orderBy: { workspaceId: "asc" }, take: MAX_ADMIN_WORKSPACES + 1 });
    if (rows.length > MAX_ADMIN_WORKSPACES) throw new CloudDomainError("ADMIN_SCOPE_TOO_BROAD", "too many admin workspaces are available for one bounded session", 409);
    return rows.map((row: any) => ({ workspaceId: row.workspaceId, organizationId: row.workspace.organizationId, role: row.role }));
  }

  private async rows(actor: CloudAdminActor, userId?: string): Promise<any[]> {
    const rows = await this.prisma.membership.findMany({ where: { workspaceId: actor.workspaceId, ...(userId ? { userId } : {}), workspace: { active: true, organizationId: actor.organizationId, organization: { active: true } } }, orderBy: { id: "asc" }, take: MAX_ADMIN_USERS + 1, select: { id: true, userId: true, workspaceId: true, role: true, status: true, workspace: { select: { organizationId: true } }, user: { select: { id: true, emailNormalized: true, active: true, passwordCredential: { select: { active: true } }, invitations: { where: { organizationId: actor.organizationId, workspaceId: actor.workspaceId }, orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true, expiresAt: true } } } } } });
    if (rows.length > MAX_ADMIN_USERS) throw new CloudDomainError("ADMIN_SCOPE_TOO_BROAD", "too many users are available for one bounded admin read", 409);
    return rows.map((membership: any) => { const invitation = membership.user.invitations[0] ?? null; return { userId: membership.user.id, emailNormalized: membership.user.emailNormalized, userActive: membership.user.active, membershipId: membership.id, membershipStatus: membership.status, role: membership.role, workspaceId: membership.workspaceId, organizationId: membership.workspace.organizationId, passwordConfigured: membership.user.passwordCredential?.active === true, latestInvitationId: invitation?.id ?? null, latestInvitationStatus: invitation?.status ?? null, latestInvitationExpiresAt: invitation?.expiresAt ?? null }; });
  }
  async listUsers(actor: CloudAdminActor): Promise<readonly CloudAdminUserSummary[]> { return (await this.rows(actor)).map(toSummary); }
  async getUser(actor: CloudAdminActor, userId: string): Promise<CloudAdminUserSummary> { const row = (await this.rows(actor, userId))[0]; if (!row) throw new CloudDomainError("ADMIN_USER_NOT_FOUND", "user is outside the managed workspace", 404); return toSummary(row); }

  async inviteUser(actor: CloudAdminActor, input: { email: string; role: string }): Promise<{ user: CloudAdminUserSummary; invitationId: string | null; activationChallengeId: string | null }> {
    const email = normalizeEmail(input.email); assertCanAssignRole(actor, input.role);
    if (!this.options.emailOtpRuntime) throw new CloudDomainError("ADMIN_ACTIVATION_DELIVERY_UNAVAILABLE", "native activation email delivery is not configured", 503);
    const result = await this.prisma.$transaction(async (tx: any) => {
      const workspace = await tx.workspace.findUnique({ where: { id: actor.workspaceId }, select: { id: true, organizationId: true, active: true, organization: { select: { active: true } } } });
      if (!workspace?.active || !workspace.organization.active || workspace.organizationId !== actor.organizationId) throw new CloudDomainError("ADMIN_SCOPE_INVALID", "workspace is outside the active organization", 403);
      if (await tx.humanIdentityBinding.findFirst({ where: { emailNormalized: email, status: "ACTIVE" }, select: { id: true } })) throw new CloudDomainError("ADMIN_EXTERNAL_IDENTITY_CONFLICT", "email is already bound to an external identity", 409);
      let user = await tx.user.findUnique({ where: { emailNormalized: email }, select: { id: true, emailNormalized: true, active: true, passwordCredential: { select: { active: true } }, memberships: { select: { id: true, status: true, workspace: { select: { id: true, organizationId: true } } } } } });
      if (user && !user.active) throw new CloudDomainError("ADMIN_USER_DISABLED", "the existing user is disabled", 409);
      if (user && user.memberships.some((m: any) => m.workspace.organizationId !== actor.organizationId)) throw new CloudDomainError("ADMIN_CROSS_ORGANIZATION_CONFLICT", "the email is already used in another organization", 409);
      if (user?.passwordCredential?.active && user.memberships.some((m: any) => m.status === "ACTIVE" && m.workspace.id !== actor.workspaceId)) throw new CloudDomainError("ADMIN_NATIVE_IDENTITY_AMBIGUOUS", "the active native user already has another workspace membership; choose an explicit workspace identity before adding access", 409);
      if (!user) {
        const id = randomUUID();
        user = await tx.user.create({ data: { id, subjectHash: deriveSubjectHash(this.options.nativeIssuer, `planloop-native-user:${id}`, this.options.subjectHashSecret), emailNormalized: email, active: true }, select: { id: true, emailNormalized: true, active: true, passwordCredential: { select: { active: true } }, memberships: { select: { id: true, status: true, workspace: { select: { id: true, organizationId: true } } } } } });
      }
      const existing = user.memberships.find((m: any) => m.workspace.id === actor.workspaceId && m.workspace.organizationId === actor.organizationId);
      if (existing?.status === "SUSPENDED") throw new CloudDomainError("ADMIN_MEMBERSHIP_SUSPENDED", "the existing membership is suspended", 409);
      if (existing?.status === "ACTIVE" && user.passwordCredential?.active) throw new CloudDomainError("ADMIN_USER_ALREADY_ACTIVE", "the user already has an active membership and password", 409);
      const membership = existing ? await tx.membership.update({ where: { id: existing.id }, data: { status: "ACTIVE", role: input.role }, select: { id: true } }) : await tx.membership.create({ data: { id: randomUUID(), userId: user.id, workspaceId: actor.workspaceId, role: input.role, status: "ACTIVE" }, select: { id: true } });
      if (user.passwordCredential?.active) {
        await tx.auditEvent.create({ data: audit(actor, user.id, "USER_ADDED_TO_WORKSPACE", { membershipId: membership.id, role: input.role }) });
        return { userId: user.id, membershipId: membership.id, invitationId: null };
      }
      const existingInvitation = await tx.invitation.findFirst({ where: { organizationId: actor.organizationId, workspaceId: actor.workspaceId, invitedUserId: user.id, status: "INVITED", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, select: { id: true } });
      const invitation = existingInvitation ?? await tx.invitation.create({ data: { id: randomUUID(), organizationId: actor.organizationId, workspaceId: actor.workspaceId, invitedUserId: user.id, inviteeEmailHash: deriveSubjectHash(this.options.nativeIssuer, email, this.options.subjectHashSecret), status: "INVITED", expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000) }, select: { id: true } });
      if (!existingInvitation) await tx.auditEvent.create({ data: audit(actor, user.id, "USER_INVITED", { invitationId: invitation.id, emailHash: deriveSubjectHash(this.options.nativeIssuer, email, this.options.subjectHashSecret), role: input.role }) });
      return { userId: user.id, membershipId: membership.id, invitationId: invitation.id };
    });
    if (!result.invitationId) return { user: await this.getUser(actor, result.userId), invitationId: null, activationChallengeId: null };
    try {
      const challenge = await requestNativePasswordActivationOtp(this.options.emailOtpRuntime, { email, membershipId: result.membershipId });
      return { user: await this.getUser(actor, result.userId), invitationId: result.invitationId, activationChallengeId: challenge.challengeId };
    } catch (error) {
      await this.prisma.auditEvent.create({ data: audit(actor, result.userId, "ACTIVATION_DELIVERY_FAILED", { invitationId: result.invitationId, errorCode: error instanceof CloudDomainError ? error.code : "DELIVERY_FAILED" }) });
      throw error;
    }
  }

  private async target(actor: CloudAdminActor, membershipId: string): Promise<any> {
    const row = await this.prisma.membership.findUnique({ where: { id: membershipId }, select: { id: true, userId: true, workspaceId: true, role: true, status: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } }, user: { select: { id: true, emailNormalized: true, active: true, passwordCredential: { select: { active: true } } } } } });
    if (!row || row.workspaceId !== actor.workspaceId || row.workspace.organizationId !== actor.organizationId || !row.workspace.active || !row.workspace.organization.active) throw new CloudDomainError("ADMIN_MEMBERSHIP_NOT_FOUND", "membership is outside the managed workspace", 404);
    if (row.userId === actor.userId) throw new CloudDomainError("ADMIN_SELF_MUTATION_FORBIDDEN", "an administrator cannot mutate its own membership through this route", 403);
    return row;
  }
  async changeRole(actor: CloudAdminActor, membershipId: string, role: string): Promise<CloudAdminUserSummary> { assertCanAssignRole(actor, role); const target = await this.target(actor, membershipId); if (actor.role === "workspace_admin" && ADMIN_ROLES.has(target.role)) throw new CloudDomainError("ADMIN_ROLE_ESCALATION", "workspace admins cannot mutate an owner/admin membership", 403); await this.prisma.$transaction(async (tx: any) => { if (target.role === "workspace_owner" && role !== "workspace_owner") { const owners = await tx.membership.count({ where: { workspaceId: actor.workspaceId, role: "workspace_owner", status: "ACTIVE" } }); if (owners <= 1) throw new CloudDomainError("ADMIN_LAST_OWNER_PROTECTED", "the last active workspace owner cannot be demoted", 409); } await tx.membership.update({ where: { id: membershipId }, data: { role } }); await tx.auditEvent.create({ data: audit(actor, membershipId, "MEMBERSHIP_ROLE_CHANGED", { targetUserId: target.userId, previousRole: target.role, role }) }); }); return this.getUser(actor, target.userId); }
  async changeMembershipStatus(actor: CloudAdminActor, membershipId: string, status: "ACTIVE" | "SUSPENDED" | "REVOKED"): Promise<CloudAdminUserSummary> { const target = await this.target(actor, membershipId); if (actor.role === "workspace_admin" && ADMIN_ROLES.has(target.role)) throw new CloudDomainError("ADMIN_MEMBERSHIP_MUTATION_FORBIDDEN", "workspace admins cannot mutate an owner/admin membership", 403); await this.prisma.$transaction(async (tx: any) => { if (target.role === "workspace_owner" && status !== "ACTIVE") { const owners = await tx.membership.count({ where: { workspaceId: actor.workspaceId, role: "workspace_owner", status: "ACTIVE" } }); if (owners <= 1) throw new CloudDomainError("ADMIN_LAST_OWNER_PROTECTED", "the last active workspace owner cannot be disabled", 409); } await tx.membership.update({ where: { id: membershipId }, data: { status } }); const auditAction = status === "ACTIVE" ? "MEMBERSHIP_ENABLED" : status === "REVOKED" ? "MEMBERSHIP_REVOKED" : "MEMBERSHIP_DISABLED"; await tx.auditEvent.create({ data: audit(actor, membershipId, auditAction, { targetUserId: target.userId, status }) }); }); return this.getUser(actor, target.userId); }
  async resendActivation(actor: CloudAdminActor, membershipId: string): Promise<{ invitationId: string; activationChallengeId: string }> { const target = await this.target(actor, membershipId); if (target.user.passwordCredential?.active) throw new CloudDomainError("ADMIN_ACTIVATION_NOT_REQUIRED", "the user already has an active password credential", 409); const invitation = await this.prisma.invitation.findFirst({ where: { invitedUserId: target.userId, organizationId: actor.organizationId, workspaceId: actor.workspaceId, status: "INVITED", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, select: { id: true } }); if (!invitation || typeof target.user.emailNormalized !== "string") throw new CloudDomainError("LEGACY_INVITATION_EMAIL_UNAVAILABLE", "the invitation has no resolvable native user email", 409); if (!this.options.emailOtpRuntime) throw new CloudDomainError("ADMIN_ACTIVATION_DELIVERY_UNAVAILABLE", "native activation email delivery is not configured", 503); const challenge = await requestNativePasswordActivationOtp(this.options.emailOtpRuntime, { email: target.user.emailNormalized, membershipId: target.id }); await this.prisma.auditEvent.create({ data: audit(actor, membershipId, "ACTIVATION_RESENT", { targetUserId: target.userId, invitationId: invitation.id }) }); return { invitationId: invitation.id, activationChallengeId: challenge.challengeId }; }
  async requestPasswordRecovery(actor: CloudAdminActor, membershipId: string): Promise<{ challengeId: string }> { const target = await this.target(actor, membershipId); if (!target.user.active || target.status !== "ACTIVE" || !target.user.passwordCredential?.active || typeof target.user.emailNormalized !== "string") throw new CloudDomainError("ADMIN_RECOVERY_TARGET_INVALID", "the target user is not active, has no active password credential, or has no native email", 409); if (!this.options.emailOtpRuntime) throw new CloudDomainError("ADMIN_RECOVERY_DELIVERY_UNAVAILABLE", "native recovery email delivery is not configured", 503); const challenge = await requestNativePasswordRecoveryOtp(this.options.emailOtpRuntime, { email: target.user.emailNormalized, membershipId: target.id }); await this.prisma.auditEvent.create({ data: audit(actor, membershipId, "PASSWORD_RECOVERY_REQUESTED", { targetUserId: target.userId }) }); return { challengeId: challenge.challengeId }; }
}
