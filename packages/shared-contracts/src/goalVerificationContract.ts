import type { GoalVerificationContract } from "./goalBinding.js";

/** Shared parser for the existing verifier model. This validates a reference;
 * it does not approve an implementation or infer a command. */
export function parseGoalVerificationContract(input: unknown): GoalVerificationContract {
  const value = object(input, "verification");
  const keys = ["verifierId", "verifierVersion", "verifierPolicyVersion", "typedParameters", "expectedResult", "freeFormCommand"];
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error("verification has unknown fields");
  if (value.freeFormCommand !== false) throw new Error("freeFormCommand must be false");
  return {
    verifierId: text(value.verifierId, "verifierId"),
    verifierVersion: text(value.verifierVersion, "verifierVersion"),
    verifierPolicyVersion: text(value.verifierPolicyVersion, "verifierPolicyVersion"),
    typedParameters: object(value.typedParameters, "typedParameters"),
    expectedResult: object(value.expectedResult, "expectedResult"),
    freeFormCommand: false,
  };
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${name} must be a non-empty string`);
  return value.trim();
}
