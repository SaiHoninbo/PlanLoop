import { describe, expect, it } from "vitest";
import { createManagedExecutionAuthority } from "../src/managedExecutionAuthority.js";
import { InMemoryWriterLeaseCustodyStore } from "../src/writerLeaseRecoveryService.js";

describe("managed execution Cloud authority port", () => {
  it("keeps the lease active when terminal release lacks authoritative candidate integration evidence", async () => {
    const now = Date.now();
    const organizationId = "org-managed-authority";
    const workspaceId = "workspace-managed-authority";
    const repositoryBindingId = "binding-managed-authority";
    const lease = {
      contractVersion: 1 as const,
      messageType: "writer.lease" as const,
      leaseId: "lease-managed-authority",
      ownerId: "owner-managed-authority",
      repositoryBindingId,
      executionRunId: "run-managed-authority",
      scopeDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      expectedHead: "596d4c567197159cf66e525292a3c659f05e0871",
      allowedRelativePaths: ["src"],
      issuedAt: new Date(now - 1000).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      renewBy: new Date(now + 50_000).toISOString(),
      epoch: 1,
      fencingToken: 1,
    };
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const authority = createManagedExecutionAuthority({
      scope: { organizationId, workspaceId, repositoryBindingId },
      store,
      readRepository: async () => ({ head: lease.expectedHead, changedPaths: ["src/feature.ts"] }),
    });
    const binding = { repositoryBindingId, executionRunId: lease.executionRunId, expectedHead: lease.expectedHead, leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken };
    const fresh = await authority.read(binding);
    expect(fresh.custody.writerAuthority).toBe("ACTIVE");
    expect(fresh.custody.lease?.leaseId).toBe(lease.leaseId);
    await expect(authority.release(binding, { threadId: "thread-managed-authority", turnId: "turn-managed-authority", status: "completed" }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CANDIDATE_REQUIRED" });
    const after = await authority.read(binding);
    expect(after.custody.writerAuthority).toBe("ACTIVE");
    expect(after.custody.lease?.leaseId).toBe(lease.leaseId);
    expect(after.custody.currentFencingToken).toBe(lease.fencingToken);
  });
});

