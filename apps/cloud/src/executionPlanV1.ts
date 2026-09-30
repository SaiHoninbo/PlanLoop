import { CloudDomainError } from "./errors.js";

export const EXECUTION_PLAN_V1_SCHEMA = "planloop.execution-plan" as const;
export const EXECUTION_PLAN_V1_VERSION = 1 as const;

const EXECUTION_PLAN_V1_KEYS = new Set(["schema", "version", "action"]);
const ACTION_CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;
const MAX_ACTION_LENGTH = 512;

export interface ExecutionPlanV1 {
  schema: typeof EXECUTION_PLAN_V1_SCHEMA;
  version: typeof EXECUTION_PLAN_V1_VERSION;
  action: string;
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
  if (!isRecord(value) || Object.keys(value).length !== EXECUTION_PLAN_V1_KEYS.size) return invalidPlan();
  if ([...Object.keys(value)].some((key) => !EXECUTION_PLAN_V1_KEYS.has(key))) return invalidPlan();
  if (value.schema !== EXECUTION_PLAN_V1_SCHEMA || value.version !== EXECUTION_PLAN_V1_VERSION) return invalidPlan();
  if (typeof value.action !== "string" || value.action.length === 0 || value.action.length > MAX_ACTION_LENGTH) return invalidPlan();
  if (value.action !== value.action.trim() || ACTION_CONTROL_CHARS.test(value.action)) return invalidPlan();

  return {
    schema: EXECUTION_PLAN_V1_SCHEMA,
    version: EXECUTION_PLAN_V1_VERSION,
    action: value.action,
  };
}
