import { describe, expect, it, vi } from "vitest";
import { readCloudAdministrationOverview, setCloudRepositoryMembershipAuthority, updateCloudWorkspaceMembership } from "../src/cloudAdministrationService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const ownerUserId = "33333333-3333-4333-8333-333333333333";
const ownerMembershipId = "44444444-4444-4444-8444-444444444444";
const memberUserId = "55555555-5555-4555-8555-555555555555";
const memberMembershipId = "66666666-6666-4666-8666-666666666666";
const repositoryId = "77777777-7777-4777-8777-777777777777";

function membership(overrides: Record<string, unknown> = {}) {
  return {
    id: memberMembershipId,
    userId: memberUserId,
    role: "workspace_member",
    status: "ACTIVE",
    user: { active: true },
    ...overrides,
  };
}

function membershipDb(options: { actorRole?: string; target?: any; activeOwners?: number } = {}) {
  const target = options.target ?? membership();
  const auditEvents: any[] = [];
  const tx: any = {
    workspace: { findFirst: vi.fn(async () => ({ id: workspaceId })) },
    membership: {
      findFirst: vi.fn(async ({ where }: any) => where.id === ownerMembershipId
        ? { id: ownerMembershipId, role: options.actorRole ?? "workspace_owner" }
        : target),
      count: vi.fn(async () => options.activeOwners ?? 1),
      update: vi.fn(async ({ where, data }: any) => {
        Object.assign(target, data);
        return { id: where.id, role: target.role, status: target.status };
      }),
    },
    logicalRepository: { findFirst: vi.fn(async () => ({ id: repositoryId })) },
    membershipRepositoryAssignment: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => ({ id: "assignment-1", ...data })),
      delete: vi.fn(async () => undefined),
    },
    auditEvent: { create: vi.fn(async ({ data }: any) => { auditEvents.push(data); return data; }) },
  };
  const prisma: any = {
    $transaction: vi.fn(async (callback: (tx: any) => unknown) => callback(tx)),
  };
  return { prisma, tx, auditEvents, target };
}

const ownerActor = { organizationId, workspaceId, userId: ownerUserId, membershipId: ownerMembershipId, role: "workspace_owner" };

describe("Cloud administration service", () => {
  it("returns bounded workspace authority readback without credential material", async () => {
    const prisma: any = {
      workspace: { findFirst: vi.fn(async () => ({ id: workspaceId, organizationId, slug: "main", displayName: "Main", organization: { slug: "planloop", displayName: "PlanLoop" } })) },
      membership: {
        findFirst: vi.fn(async () => ({ id: ownerMembershipId, role: "workspace_owner", status: "ACTIVE", user: { id: ownerUserId, active: true, emailNormalized: "owner@example.test", passwordHash: "do-not-return" } })),
        findMany: vi.fn(async () => [{ id: memberMembershipId, userId: memberUserId, role: "workspace_member", status: "ACTIVE", createdAt: new Date("2026-01-01T00:00:00.000Z"), user: { active: true, emailNormalized: "member@example.test", passwordHash: "do-not-return" } }]),
      },
      logicalRepository: { findMany: vi.fn(async () => [{ id: repositoryId, displayName: "Repo", logicalKey: "repo", status: "ACTIVE", normalizedRemoteIdentity: "github:repo", defaultBranch: "main", privateKey: "do-not-return", membershipAssignments: [{ membershipId: memberMembershipId }] }]) },
      device: { findMany: vi.fn(async () => [{ id: "device-1", status: "ACTIVE", membershipId: memberMembershipId, lastHeartbeatAt: null, desktopLeaseExpiresAt: null, revokedAt: null, bearerToken: "do-not-return", membership: { user: { emailNormalized: "member@example.test" } } }]) },
      controlSession: { findMany: vi.fn(async () => [{ id: "session-1", status: "ACTIVE", deviceId: "device-1", membershipId: memberMembershipId, repositoryId, activeGoalRef: null, authorityRevision: 3, createdAt: new Date("2026-01-02T00:00:00.000Z"), closedAt: null, capabilityToken: "do-not-return", repository: { displayName: "Repo" } }]) },
    };

    const overview = await readCloudAdministrationOverview(prisma, { actor: ownerActor, workspaceId, identityEmail: "owner@example.test" });

    expect(overview).toMatchObject({
      account: { userId: ownerUserId, email: "owner@example.test", active: true },
      workspace: { id: workspaceId, organizationName: "PlanLoop", name: "Main" },
      actor: { membershipId: ownerMembershipId, role: "workspace_owner", status: "ACTIVE" },
      members: [{ membershipId: memberMembershipId, email: "member@example.test", status: "ACTIVE", role: "workspace_member" }],
      repositories: [{ id: repositoryId, assignedMembershipIds: [memberMembershipId] }],
      devices: [{ id: "device-1", memberEmail: "member@example.test" }],
      sessions: [{ id: "session-1", repositoryName: "Repo", authorityRevision: 3 }],
      truncated: { members: false, repositories: false, devices: false, sessions: false },
    });
    expect(JSON.stringify(overview)).not.toContain("do-not-return");
  });

  it("allows an owner to update an existing membership and records an audit event", async () => {
    const db = membershipDb();
    await expect(updateCloudWorkspaceMembership(db.prisma, {
      ...ownerActor,
      targetMembershipId: memberMembershipId,
      requestedRole: "workspace_admin",
      status: "ACTIVE",
    })).resolves.toEqual({ membershipId: memberMembershipId, role: "workspace_admin", status: "ACTIVE" });

    expect(db.tx.membership.update).toHaveBeenCalledWith({ where: { id: memberMembershipId }, data: { role: "workspace_admin", status: "ACTIVE" }, select: { id: true, role: true, status: true } });
    expect(db.auditEvents).toHaveLength(1);
    expect(db.auditEvents[0]).toMatchObject({ actorUserId: ownerUserId, resourceType: "MEMBERSHIP", resourceId: memberMembershipId });
    expect(db.prisma.$transaction.mock.calls[0]?.[1]).toEqual({ isolationLevel: "Serializable" });
  });

  it("prevents an administrator from granting owner authority", async () => {
    const db = membershipDb({ actorRole: "workspace_admin" });
    await expect(updateCloudWorkspaceMembership(db.prisma, {
      ...ownerActor,
      role: "workspace_admin",
      targetMembershipId: memberMembershipId,
      requestedRole: "workspace_owner",
      status: "ACTIVE",
    })).rejects.toMatchObject({ code: "OWNER_ROLE_REQUIRES_OWNER" });
    expect(db.tx.membership.update).not.toHaveBeenCalled();
  });

  it("does not reactivate revoked memberships", async () => {
    const revokedDb = membershipDb({ target: membership({ status: "REVOKED" }) });
    await expect(updateCloudWorkspaceMembership(revokedDb.prisma, {
      ...ownerActor,
      targetMembershipId: memberMembershipId,
      requestedRole: "workspace_member",
      status: "ACTIVE",
    })).rejects.toMatchObject({ code: "REVOKED_MEMBERSHIP_REACTIVATION_FORBIDDEN" });
    expect(revokedDb.tx.membership.update).not.toHaveBeenCalled();
  });

  it("assigns repository authority idempotently using the existing assignment model", async () => {
    const db = membershipDb();
    await expect(setCloudRepositoryMembershipAuthority(db.prisma, {
      ...ownerActor,
      targetMembershipId: memberMembershipId,
      repositoryId,
      assigned: true,
    })).resolves.toEqual({ membershipId: memberMembershipId, repositoryId, assigned: true });
    expect(db.tx.membershipRepositoryAssignment.create).toHaveBeenCalledWith({ data: { organizationId, workspaceId, membershipId: memberMembershipId, repositoryId } });
    expect(db.auditEvents).toHaveLength(1);
    expect(db.auditEvents[0]).toMatchObject({ action: "WORKSPACE_REPOSITORY_AUTHORITY_ASSIGNED", actorUserId: ownerUserId });
  });
});
