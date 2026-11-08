import { describe, expect, it } from "vitest";
import { candidateContentIdentityV1Digest, computePayloadDigest, computeWriterLeaseDigest } from "@planloop/shared-contracts";
import { createManagedExecutionAuthority } from "../src/managedExecutionAuthority.js";
import { InMemoryWriterLeaseCustodyStore, recordWriterLeaseTerminal, type WriterLeaseIntegrationProofRequest } from "../src/writerLeaseRecoveryService.js";

describe("managed execution Cloud authority port", () => {
  it("reads and releases the authoritative lease only with exact candidate and integration proof", async () => {
    const now = Date.now();
    const organizationId = "11111111-1111-4111-8111-111111111111";
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const repositoryBindingId = "binding-managed-authority";
    const lease = {
      contractVersion: 1 as const,
      messageType: "writer.lease" as const,
      leaseId: "lease-managed-authority",
      ownerId: "owner-managed-authority",
      repositoryBindingId,
      executionRunId: "99999999-9999-4999-8999-999999999999",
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

    const threadId = "thread-managed-authority";
    const turnId = "turn-managed-authority";
    const status = "completed" as const;
    const candidateBytes = Buffer.from("export const fixture = true;\n");
    const candidatePatch = Buffer.from([
      "diff --git a/src/feature.ts b/src/feature.ts",
      "--- a/src/feature.ts",
      "+++ b/src/feature.ts",
      "@@ -1 +1 @@",
      "-export const fixture = false;",
      "+export const fixture = true;",
      "",
    ].join("\n"));
    const candidateContentDigest = candidateContentIdentityV1Digest({
      baselineCommit: lease.expectedHead,
      binaryPatch: candidatePatch,
      files: [{ path: "src/feature.ts", bytes: candidateBytes }],
    });
    const terminalProofDigest = computePayloadDigest({ threadId, turnId, status });
    const changedPathsDigest = computePayloadDigest({ changedPaths: ["src/feature.ts"] });
    const integrationProofRequest: WriterLeaseIntegrationProofRequest = {
      organizationId,
      workspaceId,
      repositoryBindingId,
      goalId: "33333333-3333-4333-8333-333333333333",
      jobId: "44444444-4444-4444-8444-444444444444",
      executionRunId: lease.executionRunId,
      leaseId: lease.leaseId,
      expectedEpoch: lease.epoch,
      expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      terminalProofDigest,
      candidateContentDigest,
      integrationCustodyRevision: 1,
    };
    await recordWriterLeaseTerminal(store, {
      organizationId,
      workspaceId,
      repositoryBindingId,
      leaseId: lease.leaseId,
      expectedEpoch: lease.epoch,
      expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      terminalProofDigest,
      canonicalHead: lease.expectedHead,
      changedPathsDigest,
      occurredAt: new Date(now).toISOString(),
      terminalAt: new Date(now).toISOString(),
      executionStatus: status,
      candidateContentDigest,
      now,
    });
    const integrationObservedAt = new Date().toISOString();
    store.setIntegrationProofForTests({
      organizationId,
      workspaceId,
      repositoryBindingId,
      goalId: integrationProofRequest.goalId,
      jobId: integrationProofRequest.jobId,
      executionRunId: lease.executionRunId,
      writerLeaseId: lease.leaseId,
      writerEpoch: lease.epoch,
      writerFencingToken: lease.fencingToken,
      terminalProofDigest,
      candidateContentDigest,
      custodyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      revision: integrationProofRequest.integrationCustodyRevision,
      decisionDigest: "b".repeat(64),
      observedAt: integrationObservedAt,
    });

    await authority.release(binding, {
      threadId,
      turnId,
      status,
      candidateContentDigest,
      integrationProofRequest,
    });
    const after = await authority.read(binding);
    expect(after.custody.writerAuthority).toBe("RELEASED");
    expect(after.custody.resolutionStatus).toBe("FENCED");
    expect(computeWriterLeaseDigest(lease)).toHaveLength(64);
  });
});

