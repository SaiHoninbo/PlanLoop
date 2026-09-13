import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, parseAuthoritativeGoalRepoBindingReadback, parseGoalContractPayload, parseGoalVersionBindingRequest, projectGoalWorktreeBinding, type GoalContractPayload } from "../src/goalBinding.js";
import { createHash } from "node:crypto";

const payload: GoalContractPayload = { objective: "bind", acceptanceCriteria: [{ criterionId: "c1", description: "works", required: true, verification: { verifierId: "tests", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { passed: true }, freeFormCommand: false } }], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };

describe("Goal binding contracts", () => {
  it("parses strict G2 payloads and rejects unknown nested fields", () => {
    expect(parseGoalContractPayload(payload).objective).toBe("bind");
    expect(() => parseGoalContractPayload({ ...payload, extra: true })).toThrow();
    expect(() => parseGoalContractPayload({ ...payload, acceptanceCriteria: [{ ...payload.acceptanceCriteria[0], verification: { ...payload.acceptanceCriteria[0].verification, freeFormCommand: true } }] })).toThrow();
  });
  it("requires explicit goalVersionId and expected revision", () => {
    expect(parseGoalVersionBindingRequest({ workspaceId: "w", sessionId: "s", goalId: "g", goalVersionId: "v", expectedAuthorityRevision: 1, repositoryId: "r", canonicalRemoteIdentity: "https://example", branch: "main", inheritedHead: "h", inheritedStatusDigest: "d" }).goalVersionId).toBe("v");
    expect(() => parseGoalVersionBindingRequest({ goalId: "g" })).toThrow();
  });
  it("canonicalizes nested object keys while preserving array order and schema version", () => {
    const ordered = { ...payload, verificationPolicy: { a: true, z: { a: 1, b: 2 } }, acceptanceCriteria: [{ ...payload.acceptanceCriteria[0], verification: { ...payload.acceptanceCriteria[0].verification, typedParameters: { a: 1, z: 2 }, expectedResult: { a: 1, z: 2 } } }] };
    const reordered = { ...payload, verificationPolicy: { z: { b: 2, a: 1 }, a: true }, acceptanceCriteria: [{ ...payload.acceptanceCriteria[0], verification: { ...payload.acceptanceCriteria[0].verification, typedParameters: { z: 2, a: 1 }, expectedResult: { z: 2, a: 1 } } }] };
    const digest = (value: unknown, schema: number) => createHash("sha256").update(canonicalGoalVersionBytes(value as typeof payload, schema)).digest("hex");
    expect(digest(ordered, 1)).toBe(digest(reordered, 1));
    const orderedV2 = { ...ordered, architectureInvariants: [] };
    expect(digest(ordered, 1)).not.toBe(digest(orderedV2, 2));
    expect(digest({ ...ordered, constraints: ["b", "a"] }, 1)).not.toBe(digest({ ...ordered, constraints: ["a", "b"] }, 1));
    expect(() => canonicalGoalVersionBytes({ ...payload, verificationPolicy: { bad: Number.NaN } }, 1)).toThrow();
  });
  it("parses the redacted authoritative projection strictly and checks identity consistency", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const digest = "a".repeat(64);
    const readback = { authority: "CLOUD_AUTHORITATIVE", source: "cloud_control_plane", goal: { goalId: id, workspaceId: id, organizationId: id, codexGoalId: "provider-goal", planloopDisposition: null, providerState: null }, goalVersion: { goalVersionId: id, goalVersion: 1, contractDigest: digest, contractSchemaVersion: 1 }, providerThread: { providerGoalId: "provider-goal", providerThreadId: "provider-thread-1", reusable: true, executionState: "BOUND_NOT_PROVEN", objective: null, observedAt: null, expiresAt: null, terminalDisposition: null, terminalAt: null }, binding: { bindingId: id, workspaceId: id, sessionId: id, goalId: id, goalVersionId: id, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: id, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: digest, authorityRevision: 2, boundAt: "2026-09-03T08:00:00.000Z" } };
    expect(parseAuthoritativeGoalRepoBindingReadback(readback).binding.boundAt).toBe("2026-09-03T08:00:00.000Z");
    expect(parseAuthoritativeGoalRepoBindingReadback(readback).providerThread?.providerThreadId).toBe("provider-thread-1");
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, binding: { ...readback.binding, boundByUserId: id } })).toThrow();
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, goal: { ...readback.goal, codexGoalId: "different" } })).toThrow();
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, providerThread: { ...readback.providerThread, providerGoalId: "foreign-goal" } })).toThrow();
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, providerThread: { ...readback.providerThread, terminalDisposition: "DONE" } })).toThrow();
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, providerThread: { ...readback.providerThread, executionState: "ACTIVE_ATTESTED", observedAt: null, expiresAt: null } })).toThrow();
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, providerThread: { ...readback.providerThread, executionState: "TERMINAL", terminalDisposition: null, terminalAt: null } })).toThrow();
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, providerThread: { ...readback.providerThread, executionState: "BOUND_NOT_PROVEN", observedAt: "2026-09-03T08:00:00.000Z", expiresAt: "2026-09-03T09:00:00.000Z" } })).toThrow();
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, providerThread: { ...readback.providerThread, unexpected: true } })).toThrow();
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, repositoryExecutions: [] })).toThrow();
  });
  it("resolves Goal A and Goal B to distinct proven worktrees without pathname guessing", () => {
    const worktreeA = { status: "PROVEN" as const, pathDigest: "a".repeat(64), device: "1", inode: "101" };
    const worktreeB = { status: "PROVEN" as const, pathDigest: "b".repeat(64), device: "1", inode: "102" };
    const goalA = projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a", boundGoalId: "goal-a", boundRepositoryId: "repo-1", boundWorktreeIdentity: worktreeA, observedWorktreeIdentity: worktreeA, freshness: "FRESH", provenance: "COMPOSED" });
    const goalB = projectGoalWorktreeBinding({ goalId: "goal-b", repositoryId: "repo-1", bindingId: "binding-b", boundGoalId: "goal-b", boundRepositoryId: "repo-1", boundWorktreeIdentity: worktreeB, observedWorktreeIdentity: worktreeB, freshness: "FRESH", provenance: "COMPOSED" });
    expect(goalA.status).toBe("PROVEN");
    expect(goalB.status).toBe("PROVEN");
    expect(goalA.worktreeIdentity.inode).not.toBe(goalB.worktreeIdentity.inode);
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a", boundGoalId: "goal-a", boundRepositoryId: "repo-1", boundWorktreeIdentity: worktreeA, observedWorktreeIdentity: worktreeB, freshness: "FRESH" }).status).toBe("MISMATCH");
  });
  it("fails closed for missing, stale, and disappeared worktree evidence", () => {
    const identity = { status: "PROVEN" as const, pathDigest: "c".repeat(64), device: "1", inode: "103" };
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", observedWorktreeIdentity: identity }).status).toBe("NOT_PROVEN");
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a", boundGoalId: "goal-a", boundRepositoryId: "repo-1", boundWorktreeIdentity: identity, observedWorktreeIdentity: identity, freshness: "STALE" }).status).toBe("STALE");
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a", boundGoalId: "goal-a", boundRepositoryId: "repo-1", boundWorktreeIdentity: identity, observedWorktreeIdentity: { status: "NOT_PROVEN", pathDigest: null, device: null, inode: null }, freshness: "FRESH" }).status).toBe("NOT_PROVEN");
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-2", bindingId: "binding-a", boundGoalId: "goal-a", boundRepositoryId: "repo-1", boundWorktreeIdentity: identity, observedWorktreeIdentity: identity, freshness: "FRESH" }).status).toBe("MISMATCH");
  });

  it("proves exact Goal/repository/worktree identity without pathname or display-name guessing", () => {
    const worktreeA = { status: "PROVEN" as const, pathDigest: "a".repeat(64), device: "1", inode: "101", locationRevision: 2 };
    const worktreeB = { status: "PROVEN" as const, pathDigest: "b".repeat(64), device: "1", inode: "102", locationRevision: 3 };
    const proven = projectGoalWorktreeBinding({
      goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a",
      boundGoalId: "goal-a", boundRepositoryId: "repo-1",
      boundWorktreeIdentity: worktreeA, observedWorktreeIdentity: worktreeA,
      freshness: "FRESH", provenance: "COMPOSED",
    });
    expect(proven.status).toBe("PROVEN");
    expect(projectGoalWorktreeBinding({
      goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a",
      boundGoalId: "goal-a", boundRepositoryId: "repo-1",
      boundWorktreeIdentity: worktreeA, observedWorktreeIdentity: worktreeB,
      freshness: "FRESH",
    }).status).toBe("MISMATCH");
    expect(projectGoalWorktreeBinding({
      goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a",
      boundGoalId: "goal-a", boundRepositoryId: "repo-1",
      boundWorktreeIdentity: worktreeA,
      observedWorktreeIdentity: { ...worktreeA, locationRevision: 3 },
      freshness: "FRESH",
    }).status).toBe("MISMATCH");
  });

  it("fails closed for missing, stale, and incomplete worktree evidence", () => {
    const identity = { status: "PROVEN" as const, pathDigest: "c".repeat(64), device: "1", inode: "103" };
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", observedWorktreeIdentity: identity }).status).toBe("NOT_PROVEN");
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a", boundGoalId: "goal-a", boundRepositoryId: "repo-1", boundWorktreeIdentity: identity, observedWorktreeIdentity: identity, freshness: "STALE" }).status).toBe("STALE");
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a", boundGoalId: "goal-a", boundRepositoryId: "repo-1", boundWorktreeIdentity: identity, observedWorktreeIdentity: { status: "NOT_PROVEN", pathDigest: null, device: null, inode: null }, freshness: "FRESH" }).status).toBe("NOT_PROVEN");
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a", boundGoalId: "goal-a", boundRepositoryId: "repo-1", boundWorktreeIdentity: identity, observedWorktreeIdentity: { status: "PARTIAL", pathDigest: null, device: null, inode: null }, freshness: "FRESH" }).status).toBe("PARTIAL");
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a", boundGoalId: "goal-b", boundRepositoryId: "repo-1", boundWorktreeIdentity: identity, observedWorktreeIdentity: identity, freshness: "FRESH" }).status).toBe("MISMATCH");
    expect(projectGoalWorktreeBinding({ goalId: "goal-a", repositoryId: "repo-1", bindingId: "binding-a", boundGoalId: "goal-a", boundRepositoryId: "repo-2", boundWorktreeIdentity: identity, observedWorktreeIdentity: identity, freshness: "FRESH" }).status).toBe("MISMATCH");
  });
});
