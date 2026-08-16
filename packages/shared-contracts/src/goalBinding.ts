export const GOAL_VERSION_STATUSES = ["DRAFT", "ACTIVE", "SUPERSEDED", "ARCHIVED"] as const;
export type GoalVersionStatus = typeof GOAL_VERSION_STATUSES[number];

export interface GoalVerificationContract {
  verifierId: string;
  verifierVersion: string;
  verifierPolicyVersion: string;
  typedParameters: Record<string, unknown>;
  expectedResult: Record<string, unknown>;
  freeFormCommand: false;
}

export interface GoalAcceptanceCriterion {
  criterionId: string;
  description: string;
  required: boolean;
  verification: GoalVerificationContract;
}

export interface GoalContractPayload {
  objective: string;
  acceptanceCriteria: GoalAcceptanceCriterion[];
  constraints: string[];
  nonGoals: string[];
  stopConditions: string[];
  verificationPolicy: Record<string, unknown>;
}

export interface GoalVersionBindingRequest {
  workspaceId: string;
  sessionId: string;
  goalId: string;
  goalVersionId: string;
  expectedAuthorityRevision: number;
  repositoryId: string;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
}

export interface GoalRepoBindingReadback {
  bindingId: string;
  workspaceId: string;
  sessionId: string;
  goalId: string;
  goalVersionId: string;
  goalVersion: number;
  legacyActiveGoalRef: string;
  repositoryId: string;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
  authorityRevision: number;
  boundAt: string;
  boundByUserId: string;
}

const object = (value: unknown, name: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
};
const exact = (value: Record<string, unknown>, allowed: readonly string[], name: string): void => {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`${name} contains unknown field ${key}`);
};
const stringField = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${name} must be a non-empty string`);
  return value;
};

export function parseGoalContractPayload(input: unknown): GoalContractPayload {
  const root = object(input, "contractPayload");
  exact(root, ["objective", "acceptanceCriteria", "constraints", "nonGoals", "stopConditions", "verificationPolicy"], "contractPayload");
  const acceptance = root.acceptanceCriteria;
  if (!Array.isArray(acceptance)) throw new Error("acceptanceCriteria must be an array");
  const criteria = acceptance.map((raw, index) => {
    const item = object(raw, `acceptanceCriteria[${index}]`);
    exact(item, ["criterionId", "description", "required", "verification"], `acceptanceCriteria[${index}]`);
    if (typeof item.required !== "boolean") throw new Error(`acceptanceCriteria[${index}].required must be boolean`);
    const verification = object(item.verification, `acceptanceCriteria[${index}].verification`);
    exact(verification, ["verifierId", "verifierVersion", "verifierPolicyVersion", "typedParameters", "expectedResult", "freeFormCommand"], "verification");
    if (verification.freeFormCommand !== false) throw new Error("freeFormCommand must be false");
    return {
      criterionId: stringField(item.criterionId, "criterionId"),
      description: stringField(item.description, "description"),
      required: item.required,
      verification: {
        verifierId: stringField(verification.verifierId, "verifierId"),
        verifierVersion: stringField(verification.verifierVersion, "verifierVersion"),
        verifierPolicyVersion: stringField(verification.verifierPolicyVersion, "verifierPolicyVersion"),
        typedParameters: object(verification.typedParameters, "typedParameters"),
        expectedResult: object(verification.expectedResult, "expectedResult"),
        freeFormCommand: false as const,
      },
    };
  });
  const list = (value: unknown, name: string): string[] => {
    if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
    return value.map((entry, index) => stringField(entry, `${name}[${index}]`));
  };
  return {
    objective: stringField(root.objective, "objective"),
    acceptanceCriteria: criteria,
    constraints: list(root.constraints, "constraints"),
    nonGoals: list(root.nonGoals, "nonGoals"),
    stopConditions: list(root.stopConditions, "stopConditions"),
    verificationPolicy: object(root.verificationPolicy, "verificationPolicy"),
  };
}

export function canonicalGoalContractBytes(payload: GoalContractPayload): Uint8Array {
  return new TextEncoder().encode(canonicalJson({ contractPayload: payload, contractSchemaVersion: 1 }));
}

function compareUtf8Bytes(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

function canonicalJsonValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical JSON does not support non-finite numbers");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJsonValue).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareUtf8Bytes);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(record[key])}`).join(",")}}`;
  }
  throw new Error("canonical JSON does not support undefined, bigint, function, or symbol values");
}

export function canonicalJson(value: unknown): string {
  return canonicalJsonValue(value);
}

export function canonicalGoalVersionBytes(payload: GoalContractPayload, contractSchemaVersion: number): Uint8Array {
  if (!Number.isInteger(contractSchemaVersion) || contractSchemaVersion < 1) throw new Error("contractSchemaVersion must be a positive integer");
  return new TextEncoder().encode(canonicalJson({ contractPayload: payload, contractSchemaVersion }));
}

export function parseGoalVersionStatus(value: unknown): GoalVersionStatus {
  if (typeof value !== "string" || !(GOAL_VERSION_STATUSES as readonly string[]).includes(value)) throw new Error("invalid GoalVersion status");
  return value as GoalVersionStatus;
}

export function parseGoalVersionBindingRequest(input: unknown): GoalVersionBindingRequest {
  const value = object(input, "bindingRequest");
  const keys = ["workspaceId", "sessionId", "goalId", "goalVersionId", "expectedAuthorityRevision", "repositoryId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest"] as const;
  exact(value, keys, "bindingRequest");
  if (!Number.isInteger(value.expectedAuthorityRevision) || (value.expectedAuthorityRevision as number) < 1) throw new Error("expectedAuthorityRevision must be a positive integer");
  return { workspaceId: stringField(value.workspaceId, "workspaceId"), sessionId: stringField(value.sessionId, "sessionId"), goalId: stringField(value.goalId, "goalId"), goalVersionId: stringField(value.goalVersionId, "goalVersionId"), expectedAuthorityRevision: value.expectedAuthorityRevision as number, repositoryId: stringField(value.repositoryId, "repositoryId"), canonicalRemoteIdentity: stringField(value.canonicalRemoteIdentity, "canonicalRemoteIdentity"), branch: stringField(value.branch, "branch"), inheritedHead: stringField(value.inheritedHead, "inheritedHead"), inheritedStatusDigest: stringField(value.inheritedStatusDigest, "inheritedStatusDigest") };
}
