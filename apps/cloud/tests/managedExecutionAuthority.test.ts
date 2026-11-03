import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { computeWriterLeaseDigest } from "@planloop/shared-contracts";
import type { ManagedExecutionAuthority as CompanionManagedExecutionAuthority } from "../../../runtimes/codex-companion/src/cloudAuthority.js";
import { createManagedExecutionAuthority } from "../src/managedExecutionAuthority.js";
import { InMemoryWriterLeaseCustodyStore } from "../src/writerLeaseRecoveryService.js";

describe("managed execution Cloud authority port", () => {
  it("reads the authoritative lease and records immutable terminal facts without releasing it", async () => {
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
    const candidateContentDigest = createHash("sha256").update("controlled candidate bytes").digest("hex");
    const terminalProof = {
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
    };
    await Promise.all([
      authority.recordTerminal(binding, terminalProof),
      authority.recordTerminal(binding, terminalProof),
    ]);
    await new Promise(resolve => setTimeout(resolve, 5));
    await authority.recordTerminal(binding, terminalProof);
    await expect(authority.recordTerminal(binding, {
      ...terminalProof,
      candidateContentDigest: createHash("sha256").update("different candidate bytes").digest("hex"),
    })).rejects.toMatchObject({ code: "WRITER_LEASE_TERMINAL_CONFLICT" });
    const after = await authority.read(binding);
    expect(after.custody.writerAuthority).toBe("ACTIVE");
    expect(after.custody.resolutionStatus).toBe("ACTIVE");
    const events = await store.listEvents({ organizationId, workspaceId, repositoryBindingId });
    expect(events.filter(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED")).toHaveLength(1);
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

    await expect(authority.release(binding, terminalProof))
      .rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CUSTODY_REQUIRED" });
    const terminal = events.find(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED")?.terminal;
    expect(terminal).toBeDefined();
    const integrationProofRequest = {
      organizationId, workspaceId, repositoryBindingId,
      goalId: "33333333-3333-4333-8333-333333333333",
      jobId: "44444444-4444-4444-8444-444444444444",
      executionRunId: lease.executionRunId, leaseId: lease.leaseId,
      expectedEpoch: lease.epoch, expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      terminalProofDigest: terminal!.terminalProofDigest,
      candidateContentDigest, integrationCustodyRevision: 1,
    };
    await expect(authority.release(binding, {
      ...terminalProof,
      integrationProofRequest: { ...integrationProofRequest, candidateContentDigest: "0".repeat(64) },
    })).rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" });
    expect((await authority.read(binding)).custody.writerAuthority).toBe("ACTIVE");
    store.setIntegrationProofForTests({
      organizationId, workspaceId, repositoryBindingId,
      goalId: integrationProofRequest.goalId, jobId: integrationProofRequest.jobId,
      executionRunId: lease.executionRunId, writerLeaseId: lease.leaseId,
      writerEpoch: lease.epoch, writerFencingToken: lease.fencingToken,
      terminalProofDigest: terminal!.terminalProofDigest, candidateContentDigest,
      custodyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", revision: 1,
      decisionDigest: "d".repeat(64), observedAt: new Date().toISOString(),
    });
    await authority.release(binding, { ...terminalProof, integrationProofRequest });
    expect((await authority.read(binding)).custody).toMatchObject({ writerAuthority: "RELEASED", resolutionStatus: "FENCED" });
  });

  it("rejects mismatched terminal identity, digest and repository scope without recording facts", async () => {
    const now = Date.now();
    const organizationId = "11111111-1111-4111-8111-111111111111";
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const repositoryBindingId = "binding-managed-rejection";
    const lease = {
      contractVersion: 1 as const, messageType: "writer.lease" as const,
      leaseId: "lease-managed-rejection", ownerId: "owner-managed-rejection",
      repositoryBindingId, executionRunId: "99999999-9999-4999-8999-999999999999",
      scopeDigest: "a".repeat(64), expectedHead: "596d4c567197159cf66e525292a3c659f05e0871",
      allowedRelativePaths: ["src"], issuedAt: new Date(now - 1_000).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(), renewBy: new Date(now + 50_000).toISOString(),
      epoch: 1, fencingToken: 1,
    };
    const binding = { repositoryBindingId, executionRunId: lease.executionRunId, expectedHead: lease.expectedHead,
      leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken,
      threadId: "thread", activeTurnId: "turn" };
    const candidateContentDigest = createHash("sha256").update("controlled candidate bytes").digest("hex");
    const cases = [
      { name: "thread", binding: {}, paths: ["src/feature.ts"], proof: { threadId: "other" }, error: "thread and turn" },
      { name: "fence", binding: { fencingToken: 2 }, paths: ["src/feature.ts"], proof: {}, error: "exact active Cloud lease" },
      { name: "invalid digest", binding: {}, paths: ["src/feature.ts"], proof: { candidateContentDigest: "invalid" }, error: "digest is invalid" },
      { name: "parent traversal", binding: {}, paths: ["src/../other"], proof: {}, error: "invalid or duplicated" },
      { name: "backslash", binding: {}, paths: ["src/feature\\other"], proof: {}, error: "invalid or duplicated" },
      { name: "outside scope", binding: {}, paths: ["other/file.ts"], proof: {}, error: "outside the authoritative lease scope" },
      { name: "duplicate", binding: {}, paths: ["src/feature.ts", "src/feature.ts"], proof: {}, error: "invalid or duplicated" },
    ];
    for (const testCase of cases) {
      const store = new InMemoryWriterLeaseCustodyStore();
      store.seedLease({ organizationId, workspaceId, lease });
      const authority = createManagedExecutionAuthority({
        scope: { organizationId, workspaceId, repositoryBindingId }, store,
        readRepository: async () => ({ head: lease.expectedHead, changedPaths: testCase.paths }),
      });
      const proof = {
        threadId: "thread", turnId: "turn", status: "completed", candidateContentDigest,
        terminalEvidence: { canonicalHead: lease.expectedHead, changedPaths: testCase.paths, workspaceObservation: { currentHead: lease.expectedHead } },
        ...testCase.proof,
      };
      await expect(authority.recordTerminal({ ...binding, ...testCase.binding }, proof), testCase.name).rejects.toThrow(testCase.error);
      const events = await store.listEvents({ organizationId, workspaceId, repositoryBindingId });
      expect(events.some(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED"), testCase.name).toBe(false);
      expect((await authority.read(binding)).custody.writerAuthority, testCase.name).toBe("ACTIVE");
    }
  });

  it("records a completed terminal without a candidate but cannot release it", async () => {
    const now = Date.now();
    const organizationId = "11111111-1111-4111-8111-111111111111";
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const repositoryBindingId = "binding-managed-pending-candidate";
    const lease = {
      contractVersion: 1 as const, messageType: "writer.lease" as const,
      leaseId: "lease-managed-pending-candidate", ownerId: "owner-managed-pending-candidate",
      repositoryBindingId, executionRunId: "99999999-9999-4999-8999-999999999999",
      scopeDigest: "a".repeat(64), expectedHead: "596d4c567197159cf66e525292a3c659f05e0871",
      allowedRelativePaths: ["src"], issuedAt: new Date(now - 1_000).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(), renewBy: new Date(now + 50_000).toISOString(),
      epoch: 1, fencingToken: 1,
    };
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const authority = createManagedExecutionAuthority({
      scope: { organizationId, workspaceId, repositoryBindingId }, store,
      readRepository: async () => ({ head: lease.expectedHead, changedPaths: ["src/feature.ts"] }),
    });
    const binding = { repositoryBindingId, executionRunId: lease.executionRunId, expectedHead: lease.expectedHead,
      leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken,
      threadId: "thread", activeTurnId: "turn" };
    const proof = { threadId: "thread", turnId: "turn", status: "completed",
      terminalEvidence: { canonicalHead: lease.expectedHead, changedPaths: ["src/feature.ts"], workspaceObservation: { currentHead: lease.expectedHead } } };
    await authority.recordTerminal(binding, proof);
    const events = await store.listEvents({ organizationId, workspaceId, repositoryBindingId });
    const terminalEvent = events.find(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED");
    expect(terminalEvent?.terminal).not.toHaveProperty("candidateContentDigest");
    expect((await authority.read(binding)).custody.writerAuthority).toBe("ACTIVE");
    await expect(authority.release(binding, proof)).rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CANDIDATE_REQUIRED" });
  });

  it("records a completed no-change terminal without inventing candidate identity or releasing the lease", async () => {
    const now = Date.now();
    const organizationId = "org-managed-no-change";
    const workspaceId = "workspace-managed-no-change";
    const repositoryBindingId = "binding-managed-no-change";
    const lease = {
      contractVersion: 1 as const, messageType: "writer.lease" as const,
      leaseId: "lease-managed-no-change", ownerId: "owner-managed-no-change",
      repositoryBindingId, executionRunId: "run-managed-no-change",
      scopeDigest: "a".repeat(64), expectedHead: "596d4c567197159cf66e525292a3c659f05e0871",
      allowedRelativePaths: ["src"], issuedAt: new Date(now - 1_000).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(), renewBy: new Date(now + 50_000).toISOString(),
      epoch: 1, fencingToken: 1,
    };
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const authority = createManagedExecutionAuthority({
      scope: { organizationId, workspaceId, repositoryBindingId },
      store,
      readRepository: async () => ({ head: lease.expectedHead, changedPaths: [] }),
    });
    const binding = { repositoryBindingId, executionRunId: lease.executionRunId, expectedHead: lease.expectedHead,
      leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken,
      threadId: "thread-no-change", activeTurnId: "turn-no-change" };
    const proof = { threadId: "thread-no-change", turnId: "turn-no-change", status: "completed",
      terminalEvidence: { canonicalHead: lease.expectedHead, changedPaths: [], workspaceObservation: { currentHead: lease.expectedHead } } };
    await expect(authority.recordTerminal(binding, { ...proof, candidateContentDigest: "not-a-digest" }))
      .rejects.toThrow("candidate content digest is invalid");
    await authority.recordTerminal(binding, proof);
    const events = await store.listEvents({ organizationId, workspaceId, repositoryBindingId });
    const terminalEvent = events.find(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED");
    expect(terminalEvent?.terminal).toMatchObject({ executionStatus: "completed" });
    expect(terminalEvent?.terminal).not.toHaveProperty("candidateContentDigest");
    expect(events.some(event => event.action === "WRITER_LEASE_RELEASED")).toBe(false);
    expect((await authority.read(binding)).custody.writerAuthority).toBe("ACTIVE");
    await expect(authority.release(binding, { threadId: proof.threadId, turnId: proof.turnId, status: proof.status }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CANDIDATE_REQUIRED" });
  });
});
