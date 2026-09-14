import { createHash } from "node:crypto";
import {
  type CodexExecutionAdmission,
  type InterruptAdmissionRequest,
  type ReplacementAdmissionRequest,
  type TurnAdmissionRequest,
} from "./admission.js";
import { assertBindingIntegrity, type CodexExecutionBinding } from "./executionBinding.js";

export type AuthoritativeWorkContextOperation = "TURN_START" | "INTERRUPT" | "REPLACEMENT" | "RELEASE";
export type AuthoritativeWorkContextStatus = "PROVEN" | "NOT_PROVEN" | "MISMATCH" | "UNAVAILABLE";

/** The reader is an injected capability; it owns authentication and Cloud transport. */
export interface AuthoritativeWorkContextReader {
  read(binding: CodexExecutionBinding): Promise<unknown>;
}

export interface AuthoritativeWorkContextProjection {
  status: AuthoritativeWorkContextStatus;
  operation: AuthoritativeWorkContextOperation;
  goalVersionId: string | null;
  repositoryBindingId: string | null;
  currentHead: string | null;
  freshness: string | null;
  writerStatus: string | null;
  leaseId: string | null;
  epoch: number | null;
  fencingToken: number | null;
  /** The Cloud readback is observational and can never grant execution. */
  executionAuthorized: false;
  automaticContinuation: false;
  reason: string;
  readback: Readonly<Record<string, unknown>> | null;
}

const SHA256 = /^[a-f0-9]{64}$/iu;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const TERMINAL_WRITER_STATES = new Set(["ACTIVE", "FENCED", "RELEASED"]);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function digestOf(value: Record<string, unknown>): string {
  const { contentDigest: _ignored, ...withoutDigest } = value;
  return createHash("sha256").update(JSON.stringify(withoutDigest), "utf8").digest("hex");
}

function baseProjection(operation: AuthoritativeWorkContextOperation, status: AuthoritativeWorkContextStatus, reason: string, readback: Record<string, unknown> | null = null): AuthoritativeWorkContextProjection {
  return {
    status,
    operation,
    goalVersionId: null,
    repositoryBindingId: null,
    currentHead: null,
    freshness: null,
    writerStatus: null,
    leaseId: null,
    epoch: null,
    fencingToken: null,
    executionAuthorized: false,
    automaticContinuation: false,
    reason,
    readback,
  };
}

/**
 * Project the existing Cloud engineering-work-status readback into the
 * Companion's admission boundary. This is deliberately observational: even
 * a matching projection does not grant authority and must still be paired
 * with the existing admission delegate.
 */
export function projectAuthoritativeWorkContext(
  input: unknown,
  binding: CodexExecutionBinding,
  operation: AuthoritativeWorkContextOperation = "TURN_START",
): AuthoritativeWorkContextProjection {
  try { assertBindingIntegrity(binding); } catch (error) {
    return baseProjection(operation, "NOT_PROVEN", `execution binding is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  const root = record(input);
  if (!root) return baseProjection(operation, "NOT_PROVEN", "authoritative work-context readback is unavailable or not an object.");
  const common = baseProjection(operation, "NOT_PROVEN", "authoritative work-context readback is incomplete.", root);
  const freshness = nonEmpty(root.freshness);
  common.freshness = freshness;
  const goal = record(root.goal);
  const repository = record(root.repository);
  const writer = record(root.writer);
  common.goalVersionId = nonEmpty(goal?.goalVersionId);
  common.repositoryBindingId = nonEmpty(repository?.repositoryBindingId);
  common.currentHead = nonEmpty(repository?.currentHead);
  common.writerStatus = nonEmpty(writer?.status);
  common.leaseId = nonEmpty(writer?.leaseId);
  common.epoch = integer(writer?.epoch);
  common.fencingToken = integer(writer?.fencingToken);

  if (root.authority !== "CLOUD_AUTHORITATIVE" || root.source !== "CLOUD_CONTROL_PLANE") {
    common.status = "NOT_PROVEN";
    common.reason = "authoritative work-context source is not the Cloud control plane.";
    return common;
  }
  if (root.executionAuthority !== false || root.automaticContinuation !== false) {
    common.status = "MISMATCH";
    common.reason = "work-context readback has an unsafe execution or continuation flag.";
    return common;
  }
  const contentDigest = nonEmpty(root.contentDigest);
  if (!contentDigest || !SHA256.test(contentDigest) || digestOf(root) !== contentDigest.toLowerCase()) {
    common.status = "NOT_PROVEN";
    common.reason = "authoritative work-context content digest is missing or invalid.";
    return common;
  }
  if (freshness !== "FRESH") {
    common.status = freshness === "STALE" || freshness === "AMBIGUOUS" ? "MISMATCH" : "NOT_PROVEN";
    common.reason = `authoritative work-context freshness is ${freshness ?? "NOT_PROVEN"}.`;
    return common;
  }
  if (!common.goalVersionId || common.goalVersionId !== binding.goalVersionId) {
    common.status = "MISMATCH";
    common.reason = "authoritative GoalVersion does not match the execution binding.";
    return common;
  }
  if (!common.repositoryBindingId || common.repositoryBindingId !== binding.repositoryBindingId) {
    common.status = "MISMATCH";
    common.reason = "authoritative repository binding does not match the execution binding.";
    return common;
  }
  if (!common.currentHead || !HEAD.test(common.currentHead) || common.currentHead.toLowerCase() !== binding.expectedHead.toLowerCase()) {
    common.status = "MISMATCH";
    common.reason = "authoritative current repository HEAD does not match the execution binding.";
    return common;
  }
  if (!writer || !TERMINAL_WRITER_STATES.has(String(writer.status)) || writer.writerAuthority !== "ACTIVE") {
    common.status = "NOT_PROVEN";
    common.reason = "authoritative writer custody is not ACTIVE.";
    return common;
  }
  if (common.leaseId !== binding.leaseId || common.epoch !== binding.epoch || common.fencingToken !== binding.fencingToken) {
    common.status = "MISMATCH";
    common.reason = "authoritative writer lease identity does not match the execution binding.";
    return common;
  }
  if (operation === "TURN_START" && writer.status !== "ACTIVE") {
    common.status = "NOT_PROVEN";
    common.reason = "turn start requires ACTIVE writer custody.";
    return common;
  }
  common.status = "PROVEN";
  common.reason = "Goal, repository binding, fresh HEAD, and writer lease match; execution authority remains false.";
  return common;
}

export class AuthoritativeWorkContextAdmission implements CodexExecutionAdmission {
  private lastProjection?: AuthoritativeWorkContextProjection;

  constructor(private readonly reader: AuthoritativeWorkContextReader, private readonly delegate: CodexExecutionAdmission) {}

  get currentProjection(): AuthoritativeWorkContextProjection | undefined { return this.lastProjection; }

  async admitTurnStart(request: TurnAdmissionRequest): Promise<void> {
    await this.require(request.binding, "TURN_START");
    await this.delegate.admitTurnStart(request);
  }

  async admitInterrupt(request: InterruptAdmissionRequest): Promise<void> {
    await this.require(request.binding, "INTERRUPT");
    await this.delegate.admitInterrupt(request);
  }

  async admitReplacement(request: ReplacementAdmissionRequest): Promise<void> {
    await this.require(request.replacement, "REPLACEMENT");
    await this.delegate.admitReplacement(request);
  }

  async releaseAfterTerminal(binding: CodexExecutionBinding, proof: { threadId: string; turnId: string; status: string }): Promise<void> {
    await this.require(binding, "RELEASE");
    await this.delegate.releaseAfterTerminal?.(binding, proof);
  }

  fence(): void { (this.delegate as unknown as { fence?: () => void }).fence?.(); }
  isFenced(): boolean { return (this.delegate as unknown as { isFenced?: () => boolean }).isFenced?.() ?? false; }

  private async require(binding: CodexExecutionBinding, operation: AuthoritativeWorkContextOperation): Promise<void> {
    let raw: unknown;
    try { raw = await this.reader.read(binding); } catch (error) {
      this.lastProjection = baseProjection(operation, "UNAVAILABLE", `authoritative work-context readback failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new Error(`AUTHORITATIVE_WORK_CONTEXT_NOT_PROVEN: ${this.lastProjection.reason}`);
    }
    this.lastProjection = projectAuthoritativeWorkContext(raw, binding, operation);
    if (this.lastProjection.status !== "PROVEN") throw new Error(`AUTHORITATIVE_WORK_CONTEXT_NOT_PROVEN: ${this.lastProjection.reason}`);
  }
}
