import { describe, expect, it } from "vitest";
import { computeWriterLeaseDigest } from "@planloop/shared-contracts";
import type { ManagedExecutionAuthority as CompanionManagedExecutionAuthority } from "../../../runtimes/codex-companion/src/cloudAuthority.js";
import { createManagedExecutionAuthority } from "../src/managedExecutionAuthority.js";
import { InMemoryWriterLeaseCustodyStore } from "../src/writerLeaseRecoveryService.js";

describe("managed execution Cloud authority port", () => {
  it("reads the authoritative lease and records immutable terminal facts without releasing it", async () => {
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
    const companionContract: CompanionManagedExecutionAuthority = authority;
    const binding = {
      repositoryBindingId,
      executionRunId: lease.executionRunId,
      expectedHead: lease.expectedHead,
      leaseId: lease.leaseId,
      epoch: lease.epoch,
      fencingToken: lease.fencingToken,
      threadId: "thread-managed-authority",
      activeTurnId: "turn-managed-authority",
    };
    const fresh = await authority.read(binding);
    expect(fresh.custody.writerAuthority).toBe("ACTIVE");
    expect(fresh.custody.lease?.leaseId).toBe(lease.leaseId);
    const candidateContentDigest = "b".repeat(64);
    await authority.recordTerminal(binding, {
      threadId: "thread-managed-authority",
      turnId: "turn-managed-authority",
      status: "completed",
      testSummary: "Controlled verifier: 1 passed, 0 failed.",
      buildSummary: "Controlled fixture build: passed.",
      candidateContentDigest,
      terminalEvidence: {
        canonicalHead: lease.expectedHead,
        changedPaths: ["src/feature.ts"],
        workspaceObservation: {
          currentHead: lease.expectedHead,
        },
      },
    });
    const after = await authority.read(binding);
    expect(after.custody.writerAuthority).toBe("ACTIVE");
    expect(after.custody.resolutionStatus).toBe("ACTIVE");
    const events = await store.listEvents({ organizationId, workspaceId, repositoryBindingId });
    expect(events.find(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED")).toMatchObject({
      terminal: {
        executionStatus: "completed",
        candidateContentDigest,
        canonicalHead: lease.expectedHead,
        changedPathsDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      },
    });
    expect(events.some(event => event.action === "WRITER_LEASE_RELEASED")).toBe(false);
    expect(computeWriterLeaseDigest(lease)).toHaveLength(64);
    expect(companionContract).toBe(authority);
  });
});
