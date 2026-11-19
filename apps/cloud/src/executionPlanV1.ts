import { CloudDomainError } from "./errors.js";
import { parseGoalContinuationSuccessorAuthorizationV1, type GoalContinuationSuccessorAuthorizationV1 } from "@planloop/shared-contracts";

export const EXECUTION_PLAN_V1_SCHEMA = "planloop.execution-plan" as const;
export const EXECUTION_PLAN_V1_VERSION = 1 as const;

const EXECUTION_PLAN_V1_KEYS = new Set(["schema", "version", "action", "successorExecutionV1"]);
const ACTION_CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;
const MAX_ACTION_LENGTH = 512;

export interface ExecutionPlanV1 {
  schema: typeof EXECUTION_PLAN_V1_SCHEMA;
  version: typeof EXECUTION_PLAN_V1_VERSION;
  action: string;
  successorExecutionV1?: GoalContinuationSuccessorAuthorizationV1;
}

function invalidPlan(): never {
  throw new CloudDomainError("EXECUTION_PLAN_V1_INVALID", "approved execution plan does not match the V1 semantic profile", 409);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Recognizes only an explicitly versioned, action-bearing approved plan.
 * Legacy objective/steps JSON is deliberately not interpreted as an action.
 */
export function parseExecutionPlanV1(value: unknown): ExecutionPlanV1 {
  if (!isRecord(value)) return invalidPlan();
  if ([...Object.keys(value)].some((key) => !EXECUTION_PLAN_V1_KEYS.has(key))) return invalidPlan();
  if (value.schema !== EXECUTION_PLAN_V1_SCHEMA || value.version !== EXECUTION_PLAN_V1_VERSION) return invalidPlan();
  if (typeof value.action !== "string" || value.action.length === 0 || value.action.length > MAX_ACTION_LENGTH) return invalidPlan();
  if (value.action !== value.action.trim() || ACTION_CONTROL_CHARS.test(value.action)) return invalidPlan();

  let successorExecutionV1: GoalContinuationSuccessorAuthorizationV1 | undefined;
  if (Object.prototype.hasOwnProperty.call(value, "successorExecutionV1")) {
    try { successorExecutionV1 = parseGoalContinuationSuccessorAuthorizationV1(value.successorExecutionV1); }
    catch { return invalidPlan(); }
  }

  return {
    schema: EXECUTION_PLAN_V1_SCHEMA,
    version: EXECUTION_PLAN_V1_VERSION,
    action: value.action,
    ...(successorExecutionV1 ? { successorExecutionV1 } : {}),
  };
}
