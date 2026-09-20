import { describe, expect, it, vi } from "vitest";
import {
  createBoundOperatorFixtureRuntimeAdapter,
  createBoundDisposableFixtureServiceAdapter,
  createOperatorFixtureRuntimeAdapter,
  missingOperatorFixtureRuntimeAdapter,
  type ExistingCloudFixtureProvisioningDelegates,
} from "../src/operatorDisposableFixtureRuntimeAdapter.js";
import type {
  AuthenticatedOperatorPrincipal,
  ExistingCloudFixtureServiceAdapter,
  FixtureProvisionRequest,
} from "../src/operatorDisposableFixtureService.js";

const principal: AuthenticatedOperatorPrincipal = {
  authenticated: true,
  source: "CLOUD_OPERATOR_CHANNEL",
  subject: "operator-subject-1",
  organizationId: "org-disposable-1",
  userId: "user-operator-1",
  role: "platform_operator",
};

function adapter(): ExistingCloudFixtureServiceAdapter {
  return {
    provision: vi.fn(),
    inspect: vi.fn(),
    revokeReadonlyCapability: vi.fn(),
    revokeDevice: vi.fn(),
    closeSession: vi.fn(),
  };
}

const provisionRequest: FixtureProvisionRequest = {
  namespace: "e2e-runtime-adapter-1",
  expiresAt: "2026-09-17T01:00:00.000Z",
  disposable: true,
  targetScope: "DISPOSABLE",
  principal,
};

function delegates(overrides: Partial<ExistingCloudFixtureProvisioningDelegates> = {}): ExistingCloudFixtureProvisioningDelegates {
  const calls: string[] = [];
  return {
    provisionWorkspace: vi.fn(async (input) => {
      calls.push("workspace");
      expect(input.principal).toBe(principal);
      expect(input.namespace).toBe(provisionRequest.namespace);
      return {
        organizationId: principal.organizationId,
        workspaceId: "workspace-disposable-1",
        membershipId: "membership-disposable-1",
        createdAt: "2026-09-17T00:00:00.000Z",
      };
    }),
    provisionDevice: vi.fn(async (input) => {
      calls.push("device");
      expect(input.workspace.workspaceId).toBe("workspace-disposable-1");
      return {
        deviceId: "device-disposable-1",
        deviceSigningCapability: "AVAILABLE" as const,
        deviceSigningReference: "signing-device-disposable-1",
      };
    }),
    provisionWorktree: vi.fn(async (input) => {
      calls.push("worktree");
      expect(input.device.deviceId).toBe("device-disposable-1");
      return {
        worktreeReference: "worktree-disposable-1",
        pathDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        device: "16777234",
        inode: "inode-disposable-1",
        locationRevision: 1,
      };
    }),
    provisionRepository: vi.fn(async (input) => {
      calls.push("repository");
      expect(input.worktree.worktreeReference).toBe("worktree-disposable-1");
      return { repositoryId: "repository-disposable-1", repositoryAlias: "e2e-runtime-adapter-1" };
    }),
    provisionSession: vi.fn(async (input) => {
      calls.push("session");
      expect(input.repository.repositoryId).toBe("repository-disposable-1");
      return { sessionId: "session-disposable-1" };
    }),
    provisionGoalBinding: vi.fn(async (input) => {
      calls.push("goalBinding");
      expect(input.session.sessionId).toBe("session-disposable-1");
      expect(input.repository.repositoryId).toBe("repository-disposable-1");
      return {
        intentId: "intent-disposable-1",
        goalId: "goal-disposable-1",
        goalVersionId: "goal-version-disposable-1",
        goalRepoBindingId: "binding-disposable-1",
        authorityRevision: 7,
      };
    }),
    provisionReadonlyCapability: vi.fn(async (input) => {
      calls.push("capability");
      expect(input.goalBinding.goalRepoBindingId).toBe("binding-disposable-1");
      return { readonlyCapabilityId: "capability-disposable-1", readonlyCapability: "AVAILABLE" as const };
    }),
    inspect: vi.fn(),
    revokeReadonlyCapability: vi.fn(),
    revokeDevice: vi.fn(),
    closeSession: vi.fn(),
    ...overrides,
    __calls: calls,
  } as ExistingCloudFixtureProvisioningDelegates & { __calls: string[] };
}

describe("operator disposable fixture runtime adapter", () => {
  it("wraps an authenticated principal callback and complete existing-service adapter without mutation", async () => {
    const services = adapter();
    const authenticateOperator = vi.fn(async () => principal);
    const runtime = createOperatorFixtureRuntimeAdapter({ authenticateOperator, existingCloudServices: services });

    expect(runtime.services).toBe(services);
    await expect(runtime.authenticateOperator()).resolves.toBe(principal);
    expect(authenticateOperator).toHaveBeenCalledOnce();
    expect(Object.isFrozen(runtime)).toBe(true);
  });

  it("fails closed when the authenticated operator channel is absent", () => {
    expect(() => createOperatorFixtureRuntimeAdapter({ authenticateOperator: null as never, existingCloudServices: adapter() })).toThrowError(expect.objectContaining({ code: "AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING" }));
  });

  it("fails closed when the safe disposable workspace/service adapter is absent or incomplete", () => {
    expect(() => createOperatorFixtureRuntimeAdapter({ authenticateOperator: async () => principal, existingCloudServices: null })).toThrowError(expect.objectContaining({ code: "SAFE_DISPOSABLE_WORKSPACE_PROVISIONER_MISSING" }));
    expect(() => createBoundOperatorFixtureRuntimeAdapter({ authenticateOperator: async () => principal, provisioningDelegates: null })).toThrowError(expect.objectContaining({ code: "SAFE_DISPOSABLE_WORKSPACE_PROVISIONER_MISSING" }));
    const incomplete = adapter() as Partial<ExistingCloudFixtureServiceAdapter>;
    delete incomplete.provision;
    expect(() => createOperatorFixtureRuntimeAdapter({ authenticateOperator: async () => principal, existingCloudServices: incomplete as ExistingCloudFixtureServiceAdapter })).toThrowError(expect.objectContaining({ code: "FIXTURE_REQUIRED_SERVICE_MISSING" }));
    expect(() => missingOperatorFixtureRuntimeAdapter()).toThrowError(expect.objectContaining({ code: "SAFE_DISPOSABLE_WORKSPACE_PROVISIONER_MISSING" }));
  });

  it("composes the existing service delegates in a bounded identity-preserving order", async () => {
    const serviceDelegates = delegates();
    const result = await createBoundDisposableFixtureServiceAdapter(serviceDelegates).provision(provisionRequest);

    expect((serviceDelegates as ExistingCloudFixtureProvisioningDelegates & { __calls: string[] }).__calls).toEqual([
      "workspace", "device", "worktree", "repository", "session", "goalBinding", "capability",
    ]);
    expect(result).toEqual({
      organizationId: principal.organizationId,
      workspaceId: "workspace-disposable-1",
      sessionId: "session-disposable-1",
      deviceId: "device-disposable-1",
      repositoryId: "repository-disposable-1",
      intentId: "intent-disposable-1",
      goalId: "goal-disposable-1",
      goalVersionId: "goal-version-disposable-1",
      goalRepoBindingId: "binding-disposable-1",
      repositoryAlias: "e2e-runtime-adapter-1",
      worktreeReference: "worktree-disposable-1",
      authorityRevision: 7,
      createdAt: "2026-09-17T00:00:00.000Z",
      expiresAt: provisionRequest.expiresAt,
      readonlyCapabilityId: "capability-disposable-1",
      readonlyCapability: "AVAILABLE",
      deviceSigningCapability: "AVAILABLE",
      deviceSigningReference: "signing-device-disposable-1",
      executionAuthority: false,
      automaticContinuation: false,
    });
    // The enrolled PlanLoop signing device and filesystem stat.dev are
    // intentionally distinct identities in the V2 worktree projection.
    expect(result.deviceId).toBe("device-disposable-1");
    expect(result.deviceId).not.toBe("16777234");
  });

  it("builds the CLI runtime seam without manufacturing an operator principal", async () => {
    const serviceDelegates = delegates();
    const authenticateOperator = vi.fn(async () => principal);
    const runtime = createBoundOperatorFixtureRuntimeAdapter({ authenticateOperator, provisioningDelegates: serviceDelegates });
    expect(await runtime.authenticateOperator()).toBe(principal);
    expect(runtime.services).toBeDefined();
    expect(authenticateOperator).toHaveBeenCalledOnce();
  });

  it("keeps an absent optional intent identifier absent without inventing one", async () => {
    const serviceDelegates = delegates({
      provisionGoalBinding: vi.fn(async () => ({
        goalId: "goal-disposable-1",
        goalVersionId: "goal-version-disposable-1",
        goalRepoBindingId: "binding-disposable-1",
        authorityRevision: 7,
      })),
    });
    const result = await createBoundDisposableFixtureServiceAdapter(serviceDelegates).provision(provisionRequest);
    expect(result.intentId).toBeNull();
  });

  it("fails closed when a required delegate is missing", () => {
    const incomplete = delegates();
    delete (incomplete as Partial<ExistingCloudFixtureProvisioningDelegates>).provisionWorktree;
    expect(() => createBoundDisposableFixtureServiceAdapter(incomplete)).toThrowError(expect.objectContaining({ code: "FIXTURE_REQUIRED_SERVICE_MISSING" }));
  });

  it("rejects non-disposable targets before invoking any existing service", async () => {
    const serviceDelegates = delegates();
    await expect(createBoundDisposableFixtureServiceAdapter(serviceDelegates).provision({ ...provisionRequest, targetScope: "PRODUCTION" } as never)).rejects.toThrowError(expect.objectContaining({ code: "NON_DISPOSABLE_FIXTURE_TARGET" }));
    expect(serviceDelegates.provisionWorkspace).not.toHaveBeenCalled();
  });

  it("rejects an incomplete workspace membership projection before device provisioning", async () => {
    const provisionDevice = vi.fn(async () => ({
      deviceId: "device-disposable-1",
      deviceSigningCapability: "AVAILABLE" as const,
      deviceSigningReference: "signing-device-disposable-1",
    }));
    const serviceDelegates = delegates({
      provisionWorkspace: vi.fn(async () => ({
        organizationId: principal.organizationId,
        workspaceId: "workspace-disposable-1",
        membershipId: " ",
        createdAt: "2026-09-17T00:00:00.000Z",
      })),
      provisionDevice,
    });
    await expect(createBoundDisposableFixtureServiceAdapter(serviceDelegates).provision(provisionRequest)).rejects.toThrowError(expect.objectContaining({ code: "FIXTURE_IDENTITY_INCOMPLETE" }));
    expect(provisionDevice).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated principal before invoking an existing service", async () => {
    const serviceDelegates = delegates();
    const unauthenticatedRequest = { ...provisionRequest, principal: { ...principal, authenticated: false } } as never;
    await expect(createBoundDisposableFixtureServiceAdapter(serviceDelegates).provision(unauthenticatedRequest)).rejects.toThrowError(expect.objectContaining({ code: "AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING" }));
    expect(serviceDelegates.provisionWorkspace).not.toHaveBeenCalled();
  });

  it("accepts independent filesystem identity while rejecting secret-shaped delegate output", async () => {
    const filesystemDevice = "16777235";
    const independent = delegates({
      provisionWorktree: vi.fn(async (input) => {
        expect(input.device.deviceId).toBe("device-disposable-1");
        return {
          worktreeReference: "worktree-disposable-1",
          pathDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          device: filesystemDevice,
          inode: "inode-disposable-1",
          locationRevision: 1,
        };
      }),
    });
    await expect(createBoundDisposableFixtureServiceAdapter(independent).provision(provisionRequest)).resolves.toMatchObject({
      deviceId: "device-disposable-1",
    });

    const secret = delegates({
      provisionDevice: vi.fn(async () => ({
        deviceId: "device-disposable-1",
        deviceSigningCapability: "AVAILABLE" as const,
        deviceSigningReference: "signing-device-disposable-1",
        privateKey: "must-not-cross-boundary",
      } as never)),
    });
    await expect(createBoundDisposableFixtureServiceAdapter(secret).provision(provisionRequest)).rejects.toThrowError(expect.objectContaining({ code: "FIXTURE_SECRET_MATERIAL_REJECTED" }));

    const invalidDigest = delegates({
      provisionWorktree: vi.fn(async () => ({
        worktreeReference: "worktree-disposable-1",
        pathDigest: "not-a-sha256-digest",
        device: "16777234",
        inode: "inode-disposable-1",
        locationRevision: 1,
      })),
    });
    await expect(createBoundDisposableFixtureServiceAdapter(invalidDigest).provision(provisionRequest)).rejects.toThrowError(expect.objectContaining({ code: "FIXTURE_IDENTITY_INCOMPLETE" }));

    const invalidAlias = delegates({
      provisionRepository: vi.fn(async () => ({ repositoryId: "repository-disposable-1", repositoryAlias: "NotAllowed" })),
    });
    await expect(createBoundDisposableFixtureServiceAdapter(invalidAlias).provision(provisionRequest)).rejects.toThrowError(expect.objectContaining({ code: "INVALID_REPOSITORY_ALIAS" }));
  });
});
