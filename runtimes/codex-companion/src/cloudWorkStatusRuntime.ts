import {
  AuthoritativeWorkContextAdmission,
  type AuthoritativeWorkContextReader,
} from "./authoritativeWorkContext.js";
import {
  assertBindingIntegrity,
  type CodexExecutionBinding,
} from "./executionBinding.js";
import type { CodexExecutionAdmission } from "./admission.js";

/** The query shape accepted by the existing Cloud engineering-work-status path. */
export interface EngineeringWorkStatusQuery {
  workspaceId: string;
  sessionId: string;
  intentId: string;
  deviceId?: string;
  /** Explicit signed-observation discriminator; omitted preserves V1. */
  proofVersion?: "V1" | "V2";
  /** V2 exact Goal/repository binding identities. */
  repositoryId?: string;
  goalId?: string;
  goalVersionId?: string;
  goalRepoBindingId?: string;
  /** Read-only repository facts used by Cloud to establish FRESH status. */
  currentBranch?: string;
  currentHead?: string;
  currentStatusDigest?: string;
  /** V2 signed worktree identity projection. */
  worktreePathDigest?: string;
  worktreeDevice?: string;
  worktreeInode?: string;
  worktreeLocationRevision?: number;
  currentWorktreePathDigest?: string;
  currentWorktreeDevice?: string;
  currentWorktreeInode?: string;
  currentWorktreeLocationRevision?: number;
  /** Optional device-attestation envelope; credentials remain outside Companion. */
  observationRequestId?: string;
  observationNonce?: string;
  observationIssuedAt?: string;
  observationDeviceKeySignature?: string;
}

/**
 * Capability-only bridge to the existing Cloud client. The owning runtime
 * supplies this callback after it has acquired authority; Companion never
 * receives or stores a bearer credential.
 */
export type EngineeringWorkStatusAcquirer = (query: EngineeringWorkStatusQuery) => Promise<unknown>;

function required(name: string, value: string): void {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${name} must be non-empty.`);
}

function copyQuery(query: EngineeringWorkStatusQuery): EngineeringWorkStatusQuery {
  required("workspaceId", query.workspaceId);
  required("sessionId", query.sessionId);
  required("intentId", query.intentId);
  if (query.deviceId !== undefined) required("deviceId", query.deviceId);
  if (query.proofVersion !== undefined) required("proofVersion", query.proofVersion);
  if (query.repositoryId !== undefined) required("repositoryId", query.repositoryId);
  if (query.goalId !== undefined) required("goalId", query.goalId);
  if (query.goalVersionId !== undefined) required("goalVersionId", query.goalVersionId);
  if (query.goalRepoBindingId !== undefined) required("goalRepoBindingId", query.goalRepoBindingId);
  if (query.currentBranch !== undefined) required("currentBranch", query.currentBranch);
  if (query.currentHead !== undefined) required("currentHead", query.currentHead);
  if (query.currentStatusDigest !== undefined) required("currentStatusDigest", query.currentStatusDigest);
  if (query.worktreePathDigest !== undefined) required("worktreePathDigest", query.worktreePathDigest);
  if (query.worktreeDevice !== undefined) required("worktreeDevice", query.worktreeDevice);
  if (query.worktreeInode !== undefined) required("worktreeInode", query.worktreeInode);
  if (query.currentWorktreePathDigest !== undefined) required("currentWorktreePathDigest", query.currentWorktreePathDigest);
  if (query.currentWorktreeDevice !== undefined) required("currentWorktreeDevice", query.currentWorktreeDevice);
  if (query.currentWorktreeInode !== undefined) required("currentWorktreeInode", query.currentWorktreeInode);
  if (query.observationRequestId !== undefined) required("observationRequestId", query.observationRequestId);
  if (query.observationNonce !== undefined) required("observationNonce", query.observationNonce);
  if (query.observationIssuedAt !== undefined) required("observationIssuedAt", query.observationIssuedAt);
  if (query.observationDeviceKeySignature !== undefined) required("observationDeviceKeySignature", query.observationDeviceKeySignature);
  return { ...query };
}

/**
 * Reads a fresh work-status projection through the existing acquisition
 * callback. Query identity is immutable for the lifetime of this reader;
 * binding identity is still checked by the projection before admission.
 */
export class CloudEngineeringWorkStatusReader implements AuthoritativeWorkContextReader {
  private readonly query: EngineeringWorkStatusQuery;

  constructor(private readonly acquire: EngineeringWorkStatusAcquirer, query: EngineeringWorkStatusQuery) {
    this.query = copyQuery(query);
  }

  async read(binding: CodexExecutionBinding): Promise<unknown> {
    assertBindingIntegrity(binding);
    return this.acquire({ ...this.query });
  }
}

export interface CloudEngineeringWorkContextAdmissionOptions {
  acquire: EngineeringWorkStatusAcquirer;
  query: EngineeringWorkStatusQuery;
  delegate: CodexExecutionAdmission;
}

/**
 * Wires the existing Cloud engineering-work-status acquisition into the
 * existing authoritative-context admission guard. No local custody or
 * execution authority is created here.
 */
export function createCloudEngineeringWorkContextAdmission(
  options: CloudEngineeringWorkContextAdmissionOptions,
): AuthoritativeWorkContextAdmission {
  return new AuthoritativeWorkContextAdmission(
    new CloudEngineeringWorkStatusReader(options.acquire, options.query),
    options.delegate,
  );
}
