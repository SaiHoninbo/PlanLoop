import { describe, expect, it, vi } from "vitest";
import { getWorkspaceAdminStaleBindingDiagnostics } from "../src/goalBindingService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const sessionId = "44444444-4444-4444-8444-444444444444";
const bindingId = "55555555-5555-4555-8555-555555555555";
const deviceId = "66666666-6666-4666-8666-666666666666";
const membershipId = "77777777-7777-4777-8777-777777777777";
const repositoryId = "88888888-8888-4888-8888-888888888888";
const locationId = "99999999-9999-4999-8999-999999999999";
const now = new Date("2026-12-04T02:00:00.000Z");

function fixture() {
  const session = { id: sessionId, deviceId, membershipId, repositoryId, status: "ACTIVE", authorityRevision: 5, currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, activeGoalRef: "provider-goal" };
  const current = { id: bindingId, goalId: "goal", goalVersionId: "version", goalVersion: 1, authorityRevision: 4, boundAt: now, inheritedHead: "a".repeat(40), inheritedStatusDigest: "b".repeat(64) };
  const location = { id: locationId, locationRevision: 2, canonicalRepoPathHash: "c".repeat(64), observedAt: now };
  const locationHistory = [
    { locationRevision: 2, canonicalRepoPathHash: location.canonicalRepoPathHash, observedAt: now, createdAt: now },
    { locationRevision: 1, canonicalRepoPathHash: "d".repeat(64), observedAt: now, createdAt: now },
  ];
  const tx = {
    membership: { findFirst: vi.fn(async (_query: any) => ({ id: membershipId, status: "ACTIVE", role: "workspace_owner", userId: actorUserId, user: { active: true } }) as { id: string; status: string; role: string; userId: string; user: { active: boolean } } | null) },
    membershipRepositoryAssignment: { findFirst: vi.fn(async () => ({ id: "assignment" })) },
    controlSession: { findFirst: vi.fn(async (_query: any) => session as typeof session | null) },
    goalRepoBinding: { findFirst: vi.fn(async (_query: any) => current as typeof current | null), findMany: vi.fn(async (_query: any) => [] as typeof current[]) },
    device: { findFirst: vi.fn(async (_query: any) => ({ id: deviceId, status: "ACTIVE", lastHeartbeatAt: now, desktopLeaseExpiresAt: now })) },
    deviceRepositoryLocation: { findFirst: vi.fn(async (_query: any) => location as typeof location | null) },
    deviceRepositoryLocationRevision: { findMany: vi.fn(async (_query: any) => locationHistory) },
    auditEvent: { findMany: vi.fn(async (query: any) => query.where.resourceType === "WRITER_LEASE" ? [] : [{ id: "event", resourceType: "CONTROL_SESSION", resourceId: sessionId, action: "CONTROL_SESSION_REPOSITORY_BOUND", createdAt: now, metadata: { authorityRevisionBefore: 4, authorityRevisionAfter: 5, secret: "DO_NOT_RETURN" } }]) },
    engineeringExecutionJob: { findMany: vi.fn(async (_query: any) => []) },
  };
  const prisma = { $transaction: vi.fn(async (callback: (value: typeof tx) => unknown, _options: unknown) => callback(tx)) };
  const run = () => getWorkspaceAdminStaleBindingDiagnostics(prisma as any, sessionId, organizationId, workspaceId, actorUserId, 5, bindingId);
  return { session, location, locationHistory, tx, prisma, run };
}

describe("workspace-admin stale Binding diagnostics", () => {
  it("returns scoped evidence and ledger observations without granting authority", async () => {
    const { tx, prisma, run } = fixture();
    const result = await run();
    expect(result).toMatchObject({ authority: "NOT_PROVEN", executionAuthority: false, adjacentLocationChange: "DIFFERENT_PATH", locationCurrentMatchesHistory: true, session: { authorityRevision: 5 }, currentBinding: { authorityRevision: 4 }, writerCustody: [{ repositoryBindingId: bindingId, resolutionStatus: "NOT_FOUND", writerAuthority: "UNPROVEN" }], coverage: { causeAndRepairEligibility: "NOT_EVALUATED", writerScope: "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY" } });
    expect(JSON.stringify(result)).not.toContain("DO_NOT_RETURN");
    expect(result).toMatchObject({ audit: [{ revisions: { authorityRevisionBefore: 4, authorityRevisionAfter: 5 } }] });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
    expect(tx.controlSession.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: sessionId, organizationId, workspaceId } }));
    expect(tx.deviceRepositoryLocationRevision.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId, workspaceId, deviceId, membershipId, repositoryId, deviceRepositoryLocationId: locationId } }));
    expect(tx.auditEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId, resourceType: "WRITER_LEASE", resourceId: bindingId }) }));
  });

  it("rejects missing administrator or foreign Session before reading any diagnostic evidence", async () => {
    const denied = fixture();
    denied.tx.membership.findFirst.mockResolvedValue(null);
    await expect(denied.run()).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
    expect(denied.tx.controlSession.findFirst).not.toHaveBeenCalled();
    const foreign = fixture();
    foreign.tx.controlSession.findFirst.mockResolvedValue(null);
    await expect(foreign.run()).rejects.toMatchObject({ code: "GOAL_REPO_BINDING_NOT_FOUND" });
    expect(foreign.tx.goalRepoBinding.findFirst).not.toHaveBeenCalled();
    expect(foreign.tx.auditEvent.findMany).not.toHaveBeenCalled();
  });

  it("stops on changed Session revision before reading a replacement Binding", async () => {
    const { session, tx, run } = fixture();
    session.authorityRevision = 6;
    await expect(run()).resolves.toMatchObject({ authority: "NOT_PROVEN", executionAuthority: false, reason: "DIAGNOSTIC_SCOPE_CHANGED_OR_INCOMPLETE" });
    expect(tx.goalRepoBinding.findFirst).not.toHaveBeenCalled();
  });

  it("distinguishes the same path from missing historical evidence", async () => {
    const { location, locationHistory, tx, run } = fixture();
    locationHistory[1].canonicalRepoPathHash = location.canonicalRepoPathHash;
    await expect(run()).resolves.toMatchObject({ adjacentLocationChange: "SAME_PATH" });
    tx.deviceRepositoryLocationRevision.findMany.mockResolvedValue([locationHistory[0]]);
    await expect(run()).resolves.toMatchObject({ adjacentLocationChange: "NOT_PROVEN" });
  });

  it("keeps custody uncertainty explicit rather than interpreting a read failure as no Writer", async () => {
    const { tx, run } = fixture();
    tx.auditEvent.findMany.mockImplementation(async (query: any) => {
      if (query.where.resourceType === "WRITER_LEASE") throw new Error("ledger unavailable");
      return [];
    });
    await expect(run()).resolves.toMatchObject({ executionAuthority: false, writerCustody: [{ resolutionStatus: "NOT_PROVEN", writerAuthority: "UNPROVEN", reason: "CUSTODY_READ_UNAVAILABLE" }] });
  });
});
