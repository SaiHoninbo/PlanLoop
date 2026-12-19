import { createHash } from "node:crypto";

export interface CodexExecutionBindingInput {
  goalVersionId: string;
  repositoryBindingId: string;
  executionRunId: string;
  expectedHead: string;
  leaseId: string;
  epoch: number;
  fencingToken: number;
}

export interface CodexExecutionBinding extends CodexExecutionBindingInput {
  threadId?: string;
  activeTurnId?: string;
  bindingDigest: string;
}

export interface AuthorityLeaseSnapshot {
  status: "ACTIVE" | "RELEASED" | "FENCED" | "SUPERSEDED" | "UNPROVEN";
  leaseId: string;
  epoch: number;
  fencingToken: number;
  leaseDigest?: string;
  /** Exact Cloud lease expiry, used only to fence an already-running local turn. */
  expiresAt?: string;
}

export interface RepositoryReadback {
  head: string;
  /** Optional post-turn observation used for lease-scope containment. */
  changedPaths?: readonly string[];
}

function assertNonEmpty(name: string, value: string): void {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${name} must be non-empty.`);
}

function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer.`);
}

function canonicalPayload(input: CodexExecutionBindingInput): string {
  return JSON.stringify([
    ["goalVersionId", input.goalVersionId],
    ["repositoryBindingId", input.repositoryBindingId],
    ["executionRunId", input.executionRunId],
    ["expectedHead", input.expectedHead],
    ["leaseId", input.leaseId],
    ["epoch", input.epoch],
    ["fencingToken", input.fencingToken],
  ]);
}

export function bindingDigest(input: CodexExecutionBindingInput): string {
  return createHash("sha256").update(canonicalPayload(input), "utf8").digest("hex");
}

export function createExecutionBinding(input: CodexExecutionBindingInput): CodexExecutionBinding {
  assertBindingInput(input);
  return { ...input, bindingDigest: bindingDigest(input) };
}

export function assertBindingInput(input: CodexExecutionBindingInput): void {
  assertNonEmpty("goalVersionId", input.goalVersionId);
  assertNonEmpty("repositoryBindingId", input.repositoryBindingId);
  assertNonEmpty("executionRunId", input.executionRunId);
  assertNonEmpty("expectedHead", input.expectedHead);
  assertNonEmpty("leaseId", input.leaseId);
  assertNonNegativeInteger("epoch", input.epoch);
  assertNonNegativeInteger("fencingToken", input.fencingToken);
}

export function assertBindingIntegrity(binding: CodexExecutionBinding): void {
  assertBindingInput(binding);
  assertNonEmpty("bindingDigest", binding.bindingDigest);
  if (binding.bindingDigest !== bindingDigest(binding)) throw new Error("bindingDigest does not match the immutable execution binding.");
  if (binding.threadId !== undefined) assertNonEmpty("threadId", binding.threadId);
  if (binding.activeTurnId !== undefined) assertNonEmpty("activeTurnId", binding.activeTurnId);
}

export function bindThread(binding: CodexExecutionBinding, threadId: string): CodexExecutionBinding {
  assertBindingIntegrity(binding);
  assertNonEmpty("threadId", threadId);
  return { ...binding, threadId };
}

export function bindTurn(binding: CodexExecutionBinding, activeTurnId: string): CodexExecutionBinding {
  assertBindingIntegrity(binding);
  assertNonEmpty("activeTurnId", activeTurnId);
  if (!binding.threadId) throw new Error("Cannot bind a turn before a PlanLoop-owned thread exists.");
  return { ...binding, activeTurnId };
}

export function clearTurn(binding: CodexExecutionBinding): CodexExecutionBinding {
  assertBindingIntegrity(binding);
  return { ...binding, activeTurnId: undefined };
}
