import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { executeOwnerSubjectReadback, executeOwnerSubjectRebind, type OwnerSubjectReadbackConfig, type OwnerSubjectRebindConfig } from "../src/ownerSubjectRebindService.js";

const operationId = "00000000-0000-4000-8000-000000000001";
const operatorKey = "one-time-operator-key";

function config(): OwnerSubjectRebindConfig {
  return {
    operationId,
    operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    targetUserId: "00000000-0000-4000-8000-000000000002",
    targetWorkspaceId: "00000000-0000-4000-8000-000000000003",
    expectedHashDigest: "a".repeat(64),
  };
}

function readbackConfig(): OwnerSubjectReadbackConfig {
  return {
    operationId,
    operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    targetUserId: "00000000-0000-4000-8000-000000000002",
    targetWorkspaceId: "00000000-0000-4000-8000-000000000003",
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
  it("rejects an invalid operation or key before persistence", async () => {
    const persistence = { rebindOwnerSubjectHash: vi.fn() };
    const runtime = { config: config(), persistence };

    await expect(executeOwnerSubjectRebind(runtime, { operationId: "00000000-0000-4000-8000-000000000099", operatorKey, identity })).rejects.toMatchObject({ code: "OPERATOR_OPERATION_ID_INVALID", httpStatus: 403 });
    await expect(executeOwnerSubjectRebind(runtime, { operationId, operatorKey: "wrong-key", identity })).rejects.toMatchObject({ code: "OPERATOR_KEY_INVALID", httpStatus: 403 });
    expect(persistence.rebindOwnerSubjectHash).not.toHaveBeenCalled();
  });

  it("passes only the fixed target and verified identity to persistence", async () => {
    const persistence = { rebindOwnerSubjectHash: vi.fn().mockResolvedValue({ updated: 1 as const }) };
    const runtime = { config: config(), persistence };

    await expect(executeOwnerSubjectRebind(runtime, { operationId, operatorKey, identity })).resolves.toEqual({ updated: 1 });
    expect(persistence.rebindOwnerSubjectHash).toHaveBeenCalledWith({
      operationId,
      targetUserId: config().targetUserId,
      targetWorkspaceId: config().targetWorkspaceId,
      expectedHashDigest: config().expectedHashDigest,
      identity,
    });
  });

  it("passes no caller-selected target to the readback persistence", async () => {
    const result = {
      targetUserId: "00000000-0000-4000-8000-000000000002",
      currentSubjectHashDigest: "b".repeat(64),
      currentIdentityMatchesStoredSubjectHash: false,
      currentIdentityHashAssignedToDifferentUser: false,
    };
    const persistence = { readOwnerSubjectRebindTarget: vi.fn().mockResolvedValue(result) };
    const runtime = { config: readbackConfig(), persistence };

    await expect(executeOwnerSubjectReadback(runtime, { operationId, operatorKey, identity })).resolves.toEqual(result);
    expect(persistence.readOwnerSubjectRebindTarget).toHaveBeenCalledWith({
      targetUserId: readbackConfig().targetUserId,
      targetWorkspaceId: readbackConfig().targetWorkspaceId,
      identity,
    });
  });

  it("rejects an invalid readback operation or key before persistence", async () => {
    const persistence = { readOwnerSubjectRebindTarget: vi.fn() };
    const runtime = { config: readbackConfig(), persistence };

    await expect(executeOwnerSubjectReadback(runtime, { operationId: "00000000-0000-4000-8000-000000000099", operatorKey, identity })).rejects.toMatchObject({ code: "OPERATOR_OPERATION_ID_INVALID", httpStatus: 403 });
    await expect(executeOwnerSubjectReadback(runtime, { operationId, operatorKey: "wrong-key", identity })).rejects.toMatchObject({ code: "OPERATOR_KEY_INVALID", httpStatus: 403 });
    expect(persistence.readOwnerSubjectRebindTarget).not.toHaveBeenCalled();
  });
});
