import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const ownerUserId = "33333333-3333-4333-8333-333333333333";
const ownerMembershipId = "44444444-4444-4444-8444-444444444444";
const inviteeEmail = "new.member@example.test";

function invitationPersistence() {
  const invitations: any[] = [];
  const users: any[] = [];
  const memberships: any[] = [];
  const auditEvents: any[] = [];
  const tx: any = {
    workspace: { findFirst: vi.fn(async () => ({ id: workspaceId, displayName: "Main", active: true, organization: { displayName: "PlanLoop", active: true } })) },
    membership: {
      findFirst: vi.fn(async ({ where }: any) => where.userId === ownerUserId ? { id: ownerMembershipId, role: "workspace_owner" } : null),
      findUnique: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }: any) => { memberships.push(data); return data; }),
      update: vi.fn(async ({ where, data }: any) => { const row = memberships.find((item) => item.id === where.id); if (row) Object.assign(row, data); return row; }),
    },
    user: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => { users.push(data); return data; }),
    },
    humanIdentityBinding: { findUnique: vi.fn(async () => null) },
    invitation: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        const row = invitations.find((item) => item.id === where.id && (!where.acceptanceTokenHash || item.acceptanceTokenHash === where.acceptanceTokenHash));
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => invitations[0] ? { ...invitations[0], workspace: { displayName: "Main", active: true, organization: { displayName: "PlanLoop", active: true } } } : null),
      create: vi.fn(async ({ data }: any) => { invitations.push({ ...data }); return invitations[invitations.length - 1]; }),
    },
    auditEvent: { create: vi.fn(async ({ data }: any) => { auditEvents.push(data); return data; }) },
  };
  const prisma = { $transaction: vi.fn(async (callback: (client: any) => unknown) => callback(tx)) };
  return { prisma, tx, invitations, users, memberships, auditEvents };
}

describe("workspace invitation API", () => {
  it("creates no membership until the email invitation is accepted", async () => {
    const persistence = invitationPersistence();
    const native = createNativeApiTestRuntime(organizationId, { userId: ownerUserId, membershipId: ownerMembershipId, email: "owner@example.test" });
    const deliveries: any[] = [];
    native.delivery = {
      sendVerificationCode: async () => undefined,
      sendWorkspaceInvitation: async (message) => { deliveries.push(message); },
    };
    const resolveMembership = vi.fn(async () => ({ membershipActive: true, role: "workspace_owner", membershipId: ownerMembershipId, userId: ownerUserId }));
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      cloudAdministrationPrisma: persistence.prisma as any,
      resolveMembership,
    });
    const bearer = await issueNativeApiTestBearer(organizationId, ownerUserId, { membershipId: ownerMembershipId, email: "owner@example.test" });
    try {
      const created = await app.inject({
        method: "POST",
        url: `/v1/admin/workspaces/${workspaceId}/invitations`,
        headers: { authorization: `Bearer ${bearer}` },
        payload: { email: inviteeEmail, role: "workspace_admin" },
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ status: "PENDING", role: "workspace_admin", emailHint: "n•••@example.test" });
      expect(persistence.memberships).toHaveLength(0);
      expect(deliveries).toHaveLength(1);

      const invitationUrl = new URL(deliveries[0].invitationUrl);
      const fragment = new URLSearchParams(invitationUrl.hash.slice(1));
      const invitationId = fragment.get("invitationId")!;
      const token = fragment.get("token")!;
      const accepted = await app.inject({
        method: "POST",
        url: `/v1/invitations/${invitationId}/accept`,
        payload: { email: inviteeEmail, token },
      });
      expect(accepted.statusCode).toBe(200);
      expect(accepted.json()).toMatchObject({ accepted: true, workspaceName: "PlanLoop / Main" });
      expect(persistence.users).toHaveLength(1);
      expect(persistence.memberships).toMatchObject([{ userId: persistence.users[0].id, workspaceId, role: "workspace_admin", status: "ACTIVE" }]);
      expect(persistence.invitations[0]).toMatchObject({ status: "ACCEPTED", acceptanceTokenHash: null, invitedUserId: persistence.users[0].id });
      expect(persistence.auditEvents.map((event) => event.action)).toEqual(["WORKSPACE_INVITATION_CREATED", "WORKSPACE_INVITATION_ACCEPTED"]);
    } finally {
      await app.close();
    }
  });
});
