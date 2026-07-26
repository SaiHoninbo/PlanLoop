import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { executeOwnerSubjectRebindCommit, executeOwnerSubjectRebindPrepare, type OwnerSubjectRebindConfig } from "../src/ownerSubjectRebindService.js";

const operationId = "00000000-0000-4000-8000-000000000001";
const operatorKey = "one-time-operator-key";

function config(): OwnerSubjectRebindConfig {
  return {
    operationId,
    operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    targetOrganizationSlug: "foodiebro",
    targetWorkspaceSlug: "planloop-internal-beta",
    reservationTtlSeconds: 300,
  };
}

const identity = {
  subject: "operator-subject",
  normalizedIssuer: "https://idp.example",
  organizationId: "00000000-0000-4000-8000-000000000004",
  providerBindingId: "provider-1",
  tenantClaimValue: null,
  claims: {},
};

describe("owner subject rebind operator action", () => {
  it("rejects an invalid operation or key before either phase reaches persistence", async () => {
    const persistence = {
      prepareOwnerSubjectRebind: vi.fn(),
      commitOwnerSubjectRebind: vi.fn(),
    };
    const runtime = { config: config(), persistence };

    await expect(executeOwnerSubjectRebindPrepare(runtime, { operationId: "00000000-0000-4000-8000-000000000099", operatorKey, identity })).rejects.toMatchObject({ code: "OPERATOR_OPERATION_ID_INVALID", httpStatus: 403 });
    await expect(executeOwnerSubjectRebindCommit(runtime, { operationId, operatorKey: "wrong-key", identity })).rejects.toMatchObject({ code: "OPERATOR_KEY_INVALID", httpStatus: 403 });
    expect(persistence.prepareOwnerSubjectRebind).not.toHaveBeenCalled();
    expect(persistence.commitOwnerSubjectRebind).not.toHaveBeenCalled();
  });

  it("passes only fixed target slugs and verified identity to prepare and commit", async () => {
    const persistence = {
      prepareOwnerSubjectRebind: vi.fn().mockResolvedValue({ prepared: 1 as const }),
      commitOwnerSubjectRebind: vi.fn().mockResolvedValue({ updated: 1 as const }),
    };
    const runtime = { config: config(), persistence };

    await expect(executeOwnerSubjectRebindPrepare(runtime, { operationId, operatorKey, identity })).resolves.toEqual({ prepared: 1 });
    await expect(executeOwnerSubjectRebindCommit(runtime, { operationId, operatorKey, identity })).resolves.toEqual({ updated: 1 });
    expect(persistence.prepareOwnerSubjectRebind).toHaveBeenCalledWith({
      operationId,
      targetOrganizationSlug: "foodiebro",
      targetWorkspaceSlug: "planloop-internal-beta",
      reservationTtlSeconds: 300,
      identity,
    });
    expect(persistence.commitOwnerSubjectRebind).toHaveBeenCalledWith({
      operationId,
      targetOrganizationSlug: "foodiebro",
      targetWorkspaceSlug: "planloop-internal-beta",
      identity,
    });
  });
});
