import { describe, expect, it } from "vitest";
import { CANONICAL_NATIVE_ACCOUNT_EMAIL } from "../src/nativeAccountActivationService.js";
import { PrismaNativeIdentityStateReader } from "../src/nativeIdentityStateService.js";

const organizationId = "00000000-0000-4000-8000-000000000601";
const operationId = "00000000-0000-4000-8000-000000000602";

function fakePrisma(input: {
  canonicalUsers?: Array<{ id: string; active: boolean; passwordCredential: { active: boolean } | null; memberships: Array<{ id: string; workspaceId: string }> }>;
  unboundUsers?: Array<{ id: string }>;
  deviceCount?: number;
  activationAudit?: boolean;
}) {
  const canonicalUsers = input.canonicalUsers ?? [];
  const unboundUsers = input.unboundUsers ?? [];
  return {
    organization: {
      findUnique: async () => ({ id: organizationId, slug: "foodiebro", active: true }),
    },
    workspace: {
      findMany: async () => [{ id: "00000000-0000-4000-8000-000000000603" }],
    },
    user: {
      findMany: async ({ where }: { where: { emailNormalized: string | null } }) => where.emailNormalized === CANONICAL_NATIVE_ACCOUNT_EMAIL ? canonicalUsers : unboundUsers,
    },
    auditEvent: {
      findFirst: async () => input.activationAudit ? { id: "redacted-audit" } : null,
    },
    device: {
      count: async () => input.deviceCount ?? 0,
    },
  };
}

function reader(db: unknown): PrismaNativeIdentityStateReader {
  return new PrismaNativeIdentityStateReader(db as never, { organizationId, operationId });
}

describe("Prisma native identity state reader", () => {
  it("reads only the fixed canonical target and classifies first-run state", async () => {
    const result = await reader(fakePrisma({})).read();
    expect(result).toMatchObject({
      classification: "FIRST_RUN_BOOTSTRAP_REQUIRED",
      userRecord: "ABSENT",
      planLoopNativeEmailBinding: "ABSENT",
      activeOrganization: "PRESENT",
      activeWorkspace: "PRESENT",
      successfulLoginEvidence: "NOT_PROVEN",
    });
  });

  it("classifies an existing principal without a password as enrollment-required", async () => {
    const result = await reader(fakePrisma({ canonicalUsers: [{ id: "user-1", active: true, passwordCredential: null, memberships: [{ id: "membership-1", workspaceId: "workspace-1" }] }] })).read();
    expect(result).toMatchObject({
      classification: "CREDENTIAL_ENROLLMENT_REQUIRED",
      userRecord: "PRESENT",
      planLoopNativeEmailBinding: "PRESENT",
      activeMembership: "PRESENT",
      passwordCredentialPresent: "ABSENT",
      passwordCredentialActive: "ABSENT",
    });
  });

  it("classifies an active credential and device without exposing identifiers", async () => {
    const result = await reader(fakePrisma({
      canonicalUsers: [{ id: "user-1", active: true, passwordCredential: { active: true }, memberships: [{ id: "membership-1", workspaceId: "workspace-1" }] }],
      deviceCount: 1,
      activationAudit: true,
    })).read();
    expect(result).toMatchObject({
      classification: "EXISTING_ACCOUNT_LOGIN_VALID",
      passwordCredentialPresent: "PRESENT",
      passwordCredentialActive: "PRESENT",
      activationAuditPresent: "PRESENT",
      deviceBinding: "PRESENT",
    });
    expect(JSON.stringify(result)).not.toContain("user-1");
    expect(JSON.stringify(result)).not.toContain("membership-1");
  });
});
