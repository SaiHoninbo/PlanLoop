import {
  EXECUTION_REQUEST_ADMISSION_CONTRACT_VERSION,
  parseExecutionRequestAdmissionInput,
  type ExecutionRequestAdmissionResult,
  type ExecutionRequestAuthorityKind,
  type ExecutionRequestMaterialGate,
  type ExecutionRequestSource,
} from "./executionRequestAdmission.js";
import type { EngineeringIntentPayload } from "./engineeringIntent.js";
import { parseGoalContractV2Payload } from "./goalContractV2.js";

export const TYPED_EXECUTION_BOUNDARY_V1 = 1 as const;
export const TYPED_EXECUTION_CLASSES = ["READONLY", "VERIFIER", "WRITER", "REPAIR"] as const;
export type TypedExecutionClass = typeof TYPED_EXECUTION_CLASSES[number];
export const TYPED_EXECUTION_REVIEW_DEPTHS = ["LIGHT", "STANDARD", "DEEP"] as const;
export type TypedExecutionReviewDepth = typeof TYPED_EXECUTION_REVIEW_DEPTHS[number];
export const TYPED_SOURCE_OF_TRUTH_POLICIES = ["LIVE_REPOSITORY_WITH_BOUND_GOAL", "EXACT_BOUND_SNAPSHOT"] as const;
export type TypedSourceOfTruthPolicy = typeof TYPED_SOURCE_OF_TRUTH_POLICIES[number];

export interface TypedExecutionBoundaryV1 {
  contractVersion: typeof TYPED_EXECUTION_BOUNDARY_V1;
  goal: {
    goalId: string;
    goalVersionId: string;
    goalVersionDigest: string;
    contractSchemaVersion: 2;
  };
  intent: {
    intentId: string;
    revisionId: string;
    revisionNumber: number;
    state: "INTENT_READY";
  };
  request: {
    action: string;
    source: ExecutionRequestSource;
    authorityKind: ExecutionRequestAuthorityKind;
    authorityRef: string;
    admissionDecision: "ADMITTED_TO_EXECUTION_LANE";
    materialGate: ExecutionRequestMaterialGate;
  };
  executionClass: TypedExecutionClass;
  reviewDepth: TypedExecutionReviewDepth;
  deliverable: string;
  sourceOfTruthPolicy: TypedSourceOfTruthPolicy;
  scope: readonly string[];
  mutationAllowed: boolean;
  materialActionAllowed: boolean;
  stopConditions: readonly string[];
  /** Request planning never grants Runtime, Writer, or material authority. */
  executionAuthorized: false;
}

export interface CreateTypedExecutionBoundaryV1Input {
  goal: {
    goalId: string;
    goalVersionId: string;
    goalVersionDigest: string;
    contractSchemaVersion: number;
    contractPayload: unknown;
  };
  intent: EngineeringIntentPayload;
  admissionInput: unknown;
  admission: ExecutionRequestAdmissionResult;
  execution: {
    executionClass: TypedExecutionClass;
    reviewDepth: TypedExecutionReviewDepth;
    deliverable: string;
    sourceOfTruthPolicy: TypedSourceOfTruthPolicy;
    mutationAllowed: boolean;
    materialActionAllowed: boolean;
  };
}

const SHA256 = /^[a-f0-9]{64}$/i;
const boundedText = (value: unknown, name: string, max = 2048): string => {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  const normalized = value.trim();
  if (!normalized || normalized.length > max || /[\u0000-\u001f\u007f]/u.test(normalized)) throw new Error(`${name} must be bounded and non-empty`);
  return normalized;
};

/**
 * Compile a request description into a typed, non-authoritative boundary.
 * The returned flags constrain planning; `executionAuthorized` is always false.
 */
export function createTypedExecutionBoundaryV1(input: CreateTypedExecutionBoundaryV1Input): TypedExecutionBoundaryV1 {
  const goalId = boundedText(input.goal.goalId, "goalId", 256);
  const goalVersionId = boundedText(input.goal.goalVersionId, "goalVersionId", 256);
  if (input.goal.contractSchemaVersion !== 2 || !SHA256.test(input.goal.goalVersionDigest)) throw new Error("an exact GoalContractV2 identity is required");
  const contract = parseGoalContractV2Payload(input.goal.contractPayload);

  if (input.intent.state !== "INTENT_READY"
    || !boundedText(input.intent.intentId, "intentId", 256)
    || !boundedText(input.intent.revisionIdentity.revisionId, "intentRevisionId", 256)
    || !Number.isSafeInteger(input.intent.revisionIdentity.revisionNumber)
    || input.intent.revisionIdentity.revisionNumber < 1) {
    throw new Error("an INTENT_READY revision is required");
  }

  const request = parseExecutionRequestAdmissionInput(input.admissionInput);
  if (request.goal !== goalId) throw new Error("execution request Goal does not match the bound Goal");
  if (!input.admission?.signals || !(TYPED_EXECUTION_CLASSES as readonly string[]).includes(input.execution.executionClass)
    || !(TYPED_EXECUTION_REVIEW_DEPTHS as readonly string[]).includes(input.execution.reviewDepth)
    || !(TYPED_SOURCE_OF_TRUTH_POLICIES as readonly string[]).includes(input.execution.sourceOfTruthPolicy)) {
    throw new Error("execution boundary contains an unsupported typed value");
  }
  if (input.admission.contractVersion !== EXECUTION_REQUEST_ADMISSION_CONTRACT_VERSION
    || input.admission.executionRequest !== "YES"
    || input.admission.decision !== "ADMITTED_TO_EXECUTION_LANE"
    || input.admission.executionAuthorized !== false
    || input.admission.signals.authorityVerified !== true) {
    throw new Error("execution request has no valid non-authoritative admission result");
  }

  const mutationClass = input.execution.executionClass === "WRITER" || input.execution.executionClass === "REPAIR";
  if (input.execution.mutationAllowed !== mutationClass) throw new Error("mutation boundary does not match execution class");
  if (input.execution.materialActionAllowed && (!input.execution.mutationAllowed || request.materialGate === "BLOCKED" || input.admission.materialGate === "BLOCKED")) {
    throw new Error("material action is outside the admitted request boundary");
  }
  const deliverable = boundedText(input.execution.deliverable, "deliverable");

  return {
    contractVersion: TYPED_EXECUTION_BOUNDARY_V1,
    goal: { goalId, goalVersionId, goalVersionDigest: input.goal.goalVersionDigest.toLowerCase(), contractSchemaVersion: 2 },
    intent: {
      intentId: input.intent.intentId,
      revisionId: input.intent.revisionIdentity.revisionId,
      revisionNumber: input.intent.revisionIdentity.revisionNumber,
      state: "INTENT_READY",
    },
    request: {
      action: request.action,
      source: request.source,
      authorityKind: request.authority.kind,
      authorityRef: request.authority.authorityRef,
      admissionDecision: "ADMITTED_TO_EXECUTION_LANE",
      materialGate: request.materialGate ?? "NONE",
    },
    executionClass: input.execution.executionClass,
    reviewDepth: input.execution.reviewDepth,
    deliverable,
    sourceOfTruthPolicy: input.execution.sourceOfTruthPolicy,
    scope: [...request.scope],
    mutationAllowed: input.execution.mutationAllowed,
    materialActionAllowed: input.execution.materialActionAllowed,
    stopConditions: [...contract.stopConditions],
    executionAuthorized: false,
  };
}
