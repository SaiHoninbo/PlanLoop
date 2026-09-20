import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createPrismaOperatorFixtureRuntime,
  provisionBoundedDisposableWorktree,
} from "../src/operatorDisposableFixtureProvisioner.js";

describe("bounded disposable fixture provisioner", () => {
  it("fails closed unless authenticated identity and provider readback seams are supplied", () => {
    expect(() => createPrismaOperatorFixtureRuntime({
      prisma: {} as never,
      authenticateOperator: async () => { throw new Error("not configured"); },
      resolveValidatedIdentity: async () => { throw new Error("not configured"); },
      createDeviceSigner: undefined as never,
      retainReadonlyCapabilityToken: undefined as never,
      readProviderGoal: undefined as never,
      worktreeRoot: "/tmp/planloop-fixtures",
    })).toThrow("authenticated identity, durable device signer, readonly secret channel, Prisma, and provider readback seams are required");
  });

  it("projects filesystem stat.dev independently of an enrolled signing device", async () => {
    const root = await mkdtemp(join(tmpdir(), "planloop-fixture-root-"));
    try {
      const worktree = await provisionBoundedDisposableWorktree(root, "fixture-device-semantics");
      expect(worktree.worktreeReference).toBe("disposable-worktree/fixture-device-semantics");
      expect(worktree.pathDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(worktree.device).toMatch(/^\d+$/u);
      expect(worktree.inode).toMatch(/^\d+$/u);
      expect(worktree.locationRevision).toBe(1);
      expect(worktree.device).not.toBe("device-disposable-1");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
