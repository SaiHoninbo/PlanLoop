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
