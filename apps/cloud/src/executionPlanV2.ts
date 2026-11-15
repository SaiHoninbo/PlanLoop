import { CloudDomainError } from "./errors.js";
import { parseGoalContinuationSuccessorAuthorizationV1, type GoalContinuationSuccessorAuthorizationV1 } from "@planloop/shared-contracts";

export const EXECUTION_PLAN_V2_SCHEMA = "planloop.execution-plan" as const;
export const EXECUTION_PLAN_V2_VERSION = 2 as const;
export const EXECUTION_PLAN_V2_OPERATION_CLASSES = [
  "CHECK",
  "TEST",
  "BUILD",
  "RUNTIME_PROBE",
  "EVIDENCE_COLLECTION",
  "SOURCE_MUTATION",
] as const;
export type ExecutionPlanOperationClassV2 = typeof EXECUTION_PLAN_V2_OPERATION_CLASSES[number];

const PLAN_KEYS = new Set(["schema", "version", "action", "operationClass", "successorExecutionV1"]);
const ACTION_CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;
const MAX_ACTION_LENGTH = 512;

export interface ExecutionPlanV2 {
  schema: typeof EXECUTION_PLAN_V2_SCHEMA;
  version: typeof EXECUTION_PLAN_V2_VERSION;
  action: string;
  operationClass: ExecutionPlanOperationClassV2;
  successorExecutionV1?: GoalContinuationSuccessorAuthorizationV1;
}

function invalidPlan(): never {
  throw new CloudDomainError("EXECUTION_PLAN_V2_INVALID", "approved execution plan does not match the V2 semantic profile", 409);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** V2 is explicit and strict; V1 and legacy plans are never upgraded implicitly. */
export function parseExecutionPlanV2(value: unknown): ExecutionPlanV2 {
  if (!isRecord(value)) return invalidPlan();
  if ([...Object.keys(value)].some((key) => !PLAN_KEYS.has(key))) return invalidPlan();
  if (value.schema !== EXECUTION_PLAN_V2_SCHEMA || value.version !== EXECUTION_PLAN_V2_VERSION) return invalidPlan();
  if (typeof value.action !== "string" || value.action.length === 0 || value.action.length > MAX_ACTION_LENGTH) return invalidPlan();
  if (value.action !== value.action.trim() || ACTION_CONTROL_CHARS.test(value.action)) return invalidPlan();
  if (typeof value.operationClass !== "string" || !(EXECUTION_PLAN_V2_OPERATION_CLASSES as readonly string[]).includes(value.operationClass)) return invalidPlan();

  let successorExecutionV1: GoalContinuationSuccessorAuthorizationV1 | undefined;
  if (Object.prototype.hasOwnProperty.call(value, "successorExecutionV1")) {
    try { successorExecutionV1 = parseGoalContinuationSuccessorAuthorizationV1(value.successorExecutionV1); }
    catch { return invalidPlan(); }
  }

  return {
    schema: EXECUTION_PLAN_V2_SCHEMA,
    version: EXECUTION_PLAN_V2_VERSION,
    action: value.action,
    operationClass: value.operationClass as ExecutionPlanOperationClassV2,
    ...(successorExecutionV1 ? { successorExecutionV1 } : {}),
  };
}
