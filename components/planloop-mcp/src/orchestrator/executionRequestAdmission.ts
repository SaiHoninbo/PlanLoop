import {
  admitExecutionRequestPayload,
  type ExecutionRequestAdmissionResult,
} from "@planloop/shared-contracts";

/**
 * PlanLoop's runtime adapter for execution-request recognition.
 *
 * The adapter is intentionally small: the shared contract owns the
 * fail-closed semantics, while this package exposes the capability from the
 * existing PlanLoop orchestrator runtime. It recognizes intent only; lease,
 * capability, Cloud, and writer authorization remain downstream gates.
 */
export function admitPlanLoopExecutionRequest(value: unknown): ExecutionRequestAdmissionResult {
  return admitExecutionRequestPayload(value);
}
