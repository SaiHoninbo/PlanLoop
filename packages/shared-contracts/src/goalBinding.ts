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

export interface AuthoritativeGoalRepoBindingReadback {
  authority: "CLOUD_AUTHORITATIVE";
  source: "cloud_control_plane";
  goal: {
    goalId: string;
    workspaceId: string;
    organizationId: string;
    codexGoalId: string;
    planloopDisposition: "BLOCKED_MATERIAL" | null;
    providerState: "ACTIVE" | "BLOCKED" | "COMPLETE" | null;
  };
  goalVersion: {
    goalVersionId: string;
    goalVersion: number;
    contractDigest: string;
    contractSchemaVersion: number;
  };
  binding: Omit<GoalRepoBindingReadback, "boundByUserId">;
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
const uuidField = (value: unknown, name: string): string => {
  const result = stringField(value, name);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(result)) throw new Error(`${name} must be a UUID`);
  return result.toLowerCase();
};
const sha256Field = (value: unknown, name: string): string => {
  const result = stringField(value, name);
  if (!/^[a-f0-9]{64}$/i.test(result)) throw new Error(`${name} must be a SHA-256 digest`);
  return result.toLowerCase();
};
const timestampField = (value: unknown, name: string): string => {
  const result = stringField(value, name);
  if (!/(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(result) || !Number.isFinite(Date.parse(result))) throw new Error(`${name} must be an offset timestamp`);
  return new Date(result).toISOString();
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

const GOAL_REPO_BINDING_READBACK_KEYS = ["bindingId", "workspaceId", "sessionId", "goalId", "goalVersionId", "goalVersion", "legacyActiveGoalRef", "repositoryId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest", "authorityRevision", "boundAt", "boundByUserId"] as const;
const AUTHORITATIVE_BINDING_READBACK_KEYS = ["bindingId", "workspaceId", "sessionId", "goalId", "goalVersionId", "goalVersion", "legacyActiveGoalRef", "repositoryId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest", "authorityRevision", "boundAt"] as const;

export function parseGoalRepoBindingReadback(input: unknown): GoalRepoBindingReadback {
  const value = object(input, "goalRepoBindingReadback");
  exact(value, GOAL_REPO_BINDING_READBACK_KEYS, "goalRepoBindingReadback");
  if (!Number.isInteger(value.goalVersion) || (value.goalVersion as number) < 1) throw new Error("goalVersion must be a positive integer");
  if (!Number.isInteger(value.authorityRevision) || (value.authorityRevision as number) < 1) throw new Error("authorityRevision must be a positive integer");
  const boundAt = stringField(value.boundAt, "boundAt");
  if (!Number.isFinite(Date.parse(boundAt))) throw new Error("boundAt must be an ISO date");
  return { bindingId: stringField(value.bindingId, "bindingId"), workspaceId: stringField(value.workspaceId, "workspaceId"), sessionId: stringField(value.sessionId, "sessionId"), goalId: stringField(value.goalId, "goalId"), goalVersionId: stringField(value.goalVersionId, "goalVersionId"), goalVersion: value.goalVersion as number, legacyActiveGoalRef: stringField(value.legacyActiveGoalRef, "legacyActiveGoalRef"), repositoryId: stringField(value.repositoryId, "repositoryId"), canonicalRemoteIdentity: stringField(value.canonicalRemoteIdentity, "canonicalRemoteIdentity"), branch: stringField(value.branch, "branch"), inheritedHead: stringField(value.inheritedHead, "inheritedHead"), inheritedStatusDigest: stringField(value.inheritedStatusDigest, "inheritedStatusDigest"), authorityRevision: value.authorityRevision as number, boundAt, boundByUserId: stringField(value.boundByUserId, "boundByUserId") };
}

export function parseAuthoritativeGoalRepoBindingReadback(input: unknown): AuthoritativeGoalRepoBindingReadback {
  const value = object(input, "authoritativeGoalRepoBindingReadback");
  exact(value, ["authority", "source", "goal", "goalVersion", "binding"], "authoritativeGoalRepoBindingReadback");
  if (value.authority !== "CLOUD_AUTHORITATIVE" || value.source !== "cloud_control_plane") throw new Error("invalid authoritative readback authority");
  const goal = object(value.goal, "goal");
  exact(goal, ["goalId", "workspaceId", "organizationId", "codexGoalId", "planloopDisposition", "providerState"], "goal");
  if (goal.planloopDisposition !== null && goal.planloopDisposition !== "BLOCKED_MATERIAL") throw new Error("goal.planloopDisposition is invalid");
  if (goal.providerState !== null && !["ACTIVE", "BLOCKED", "COMPLETE"].includes(goal.providerState as string)) throw new Error("goal.providerState is invalid");
  const goalVersion = object(value.goalVersion, "goalVersion");
  exact(goalVersion, ["goalVersionId", "goalVersion", "contractDigest", "contractSchemaVersion"], "goalVersion");
  if (!Number.isInteger(goalVersion.goalVersion) || (goalVersion.goalVersion as number) < 1) throw new Error("goalVersion.goalVersion must be positive");
  const contractDigest = sha256Field(goalVersion.contractDigest, "goalVersion.contractDigest");
  if (!Number.isInteger(goalVersion.contractSchemaVersion) || (goalVersion.contractSchemaVersion as number) < 1) throw new Error("goalVersion.contractSchemaVersion must be positive");
  const rawBinding = object(value.binding, "binding");
  exact(rawBinding, AUTHORITATIVE_BINDING_READBACK_KEYS, "binding");
  const binding = { bindingId: uuidField(rawBinding.bindingId, "binding.bindingId"), workspaceId: uuidField(rawBinding.workspaceId, "binding.workspaceId"), sessionId: uuidField(rawBinding.sessionId, "binding.sessionId"), goalId: uuidField(rawBinding.goalId, "binding.goalId"), goalVersionId: uuidField(rawBinding.goalVersionId, "binding.goalVersionId"), goalVersion: rawBinding.goalVersion, legacyActiveGoalRef: stringField(rawBinding.legacyActiveGoalRef, "binding.legacyActiveGoalRef"), repositoryId: uuidField(rawBinding.repositoryId, "binding.repositoryId"), canonicalRemoteIdentity: stringField(rawBinding.canonicalRemoteIdentity, "binding.canonicalRemoteIdentity"), branch: stringField(rawBinding.branch, "binding.branch"), inheritedHead: stringField(rawBinding.inheritedHead, "binding.inheritedHead"), inheritedStatusDigest: sha256Field(rawBinding.inheritedStatusDigest, "binding.inheritedStatusDigest"), authorityRevision: rawBinding.authorityRevision, boundAt: timestampField(rawBinding.boundAt, "binding.boundAt") };
  if (!Number.isInteger(binding.goalVersion) || (binding.goalVersion as number) < 1 || !Number.isInteger(binding.authorityRevision) || (binding.authorityRevision as number) < 1) throw new Error("binding numeric fields are invalid");
  const goalId = uuidField(goal.goalId, "goal.goalId");
  const workspaceId = uuidField(goal.workspaceId, "goal.workspaceId");
  const organizationId = uuidField(goal.organizationId, "goal.organizationId");
  const goalVersionId = uuidField(goalVersion.goalVersionId, "goalVersion.goalVersionId");
  if (binding.goalId !== goalId || binding.workspaceId !== workspaceId || binding.goalVersionId !== goalVersionId || binding.goalVersion !== goalVersion.goalVersion || binding.legacyActiveGoalRef !== goal.codexGoalId) throw new Error("authoritative Goal and binding identities do not match");
  return { authority: "CLOUD_AUTHORITATIVE", source: "cloud_control_plane", goal: { goalId, workspaceId, organizationId, codexGoalId: stringField(goal.codexGoalId, "goal.codexGoalId"), planloopDisposition: goal.planloopDisposition as "BLOCKED_MATERIAL" | null, providerState: goal.providerState as "ACTIVE" | "BLOCKED" | "COMPLETE" | null }, goalVersion: { goalVersionId, goalVersion: goalVersion.goalVersion as number, contractDigest, contractSchemaVersion: goalVersion.contractSchemaVersion as number }, binding: binding as Omit<GoalRepoBindingReadback, "boundByUserId"> };
}
