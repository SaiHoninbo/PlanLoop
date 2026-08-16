export const GOAL_RUNTIME_DISPOSITIONS = ["BLOCKED_MATERIAL"] as const;
export type GoalRuntimeDisposition = typeof GOAL_RUNTIME_DISPOSITIONS[number];

export const PROVIDER_GOAL_STATES = ["ACTIVE", "BLOCKED", "COMPLETE"] as const;
export type ProviderGoalState = typeof PROVIDER_GOAL_STATES[number];

export interface TerminalizeBlockedGoalRequest {
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  membershipId: string;
  repositoryId: string;
  expectedAuthorityRevision: number;
  expectedHead: string;
  providerGoalId: string;
  providerThreadId: string;
  providerState: "BLOCKED";
  reason: string;
  idempotencyKey: string;
}

export interface GoalSuccessorRequest {
  workspaceId: string;
  predecessorProviderGoalId: string;
  predecessorProviderThreadId: string;
  successorProviderGoalId: string;
  successorProviderThreadId: string;
  successorProviderState: "ACTIVE";
  reason: string;
  idempotencyKey: string;
}

export interface GoalLifecycleReadback {
  goalId: string;
  workspaceId: string;
  organizationId: string;
  codexGoalId: string;
  planloopDisposition: GoalRuntimeDisposition | null;
  providerState: ProviderGoalState | null;
  providerGoalId: string | null;
  providerThreadId: string | null;
  providerThreadReusable: boolean | null;
  terminalActorUserId: string | null;
  terminalReason: string | null;
  terminalIdempotencyKey: string | null;
  terminalAt: string | null;
  successorGoalId: string | null;
  successorProviderGoalId: string | null;
  successorProviderThreadId: string | null;
  successorProviderState: "ACTIVE" | null;
}

export function parseGoalRuntimeDisposition(value: unknown): GoalRuntimeDisposition {
  if (value !== "BLOCKED_MATERIAL") throw new Error("unsupported Goal runtime disposition");
  return value;
}

export function parseProviderGoalState(value: unknown): ProviderGoalState {
  if (value !== "ACTIVE" && value !== "BLOCKED" && value !== "COMPLETE") throw new Error("unsupported provider Goal state");
  return value;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`${name} contains unknown field ${key}`);
}

function nonEmpty(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${name} must be a non-empty string`);
  return value.trim();
}

function uuid(value: unknown, name: string): string {
  const parsed = nonEmpty(value, name);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed)) throw new Error(`${name} must be a UUID`);
  return parsed;
}

function positiveInt(value: unknown, name: string): number {
  if (!Number.isInteger(value) || (value as number) < 1) throw new Error(`${name} must be a positive integer`);
  return value as number;
}

export function parseTerminalizeBlockedGoalRequest(input: unknown): TerminalizeBlockedGoalRequest {
  const root = record(input, "terminalizeBlockedGoalRequest");
  exact(root, ["workspaceId", "sessionId", "deviceId", "membershipId", "repositoryId", "expectedAuthorityRevision", "expectedHead", "providerGoalId", "providerThreadId", "providerState", "reason", "idempotencyKey"], "terminalizeBlockedGoalRequest");
  if (root.providerState !== "BLOCKED") throw new Error("providerState must be BLOCKED");
  return {
    workspaceId: uuid(root.workspaceId, "workspaceId"),
    sessionId: uuid(root.sessionId, "sessionId"),
    deviceId: uuid(root.deviceId, "deviceId"),
    membershipId: uuid(root.membershipId, "membershipId"),
    repositoryId: uuid(root.repositoryId, "repositoryId"),
    expectedAuthorityRevision: positiveInt(root.expectedAuthorityRevision, "expectedAuthorityRevision"),
    expectedHead: nonEmpty(root.expectedHead, "expectedHead"),
    providerGoalId: nonEmpty(root.providerGoalId, "providerGoalId"),
    providerThreadId: nonEmpty(root.providerThreadId, "providerThreadId"),
    providerState: "BLOCKED",
    reason: nonEmpty(root.reason, "reason"),
    idempotencyKey: nonEmpty(root.idempotencyKey, "idempotencyKey"),
  };
}

export function parseGoalSuccessorRequest(input: unknown): GoalSuccessorRequest {
  const root = record(input, "goalSuccessorRequest");
  exact(root, ["workspaceId", "predecessorProviderGoalId", "predecessorProviderThreadId", "successorProviderGoalId", "successorProviderThreadId", "successorProviderState", "reason", "idempotencyKey"], "goalSuccessorRequest");
  if (root.successorProviderState !== "ACTIVE") throw new Error("successorProviderState must be ACTIVE");
  if (root.predecessorProviderGoalId === root.successorProviderGoalId || root.predecessorProviderThreadId === root.successorProviderThreadId) throw new Error("successor provider identities must be distinct");
  return {
    workspaceId: uuid(root.workspaceId, "workspaceId"),
    predecessorProviderGoalId: nonEmpty(root.predecessorProviderGoalId, "predecessorProviderGoalId"),
    predecessorProviderThreadId: nonEmpty(root.predecessorProviderThreadId, "predecessorProviderThreadId"),
    successorProviderGoalId: nonEmpty(root.successorProviderGoalId, "successorProviderGoalId"),
    successorProviderThreadId: nonEmpty(root.successorProviderThreadId, "successorProviderThreadId"),
    successorProviderState: "ACTIVE",
    reason: nonEmpty(root.reason, "reason"),
    idempotencyKey: nonEmpty(root.idempotencyKey, "idempotencyKey"),
  };
}
