import {
  ENGINEERING_INTENT_KIND,
  ENGINEERING_INTENT_STATES,
  PM_OPERATING_CONTRACT_ID,
  PM_OPERATING_CONTRACT_VERSION,
  engineeringIntentDigest,
  parseEngineeringIntentByVersion,
  parsePmOperatingContract,
  pmOperatingContractDigest,
  type EngineeringIntentPayload,
  type EngineeringIntentMaterialDecision,
  type EngineeringIntentQuestion,
  type EngineeringIntentState,
  type PmOperatingContract,
} from "./engineeringIntent.js";

export const ENGINEERING_INTENT_BOOTSTRAP_KIND = "planloop.engineering-intent-pm-bootstrap" as const;
export const ENGINEERING_INTENT_BOOTSTRAP_VERSION = 1 as const;

export type EngineeringIntentBootstrapBaton = "WEB_GPT_PM" | "CODEX_READONLY" | "HUMAN";
export type EngineeringIntentBootstrapNextAction = "CONTINUE_DRAFT" | "REQUEST_ENGINEERING_READBACK" | "REQUEST_HUMAN_DECISION" | "ADMIT_GOAL" | "READ_GOAL_CONTEXT";

export interface EngineeringIntentBootstrapGoal {
  readonly id: string | null;
  readonly authority: "CLOUD_AUTHORITATIVE" | "NOT_PROVEN";
  readonly relationship: "NONE" | "LINKED_FROM_INTENT_REVISION";
}

export interface EngineeringIntentBootstrapContext {
  readonly kind: typeof ENGINEERING_INTENT_BOOTSTRAP_KIND;
  readonly version: typeof ENGINEERING_INTENT_BOOTSTRAP_VERSION;
  readonly operatingContract: {
    readonly id: typeof PM_OPERATING_CONTRACT_ID;
    readonly version: typeof PM_OPERATING_CONTRACT_VERSION;
    readonly digest: string;
    readonly contract: PmOperatingContract;
  };
  readonly identity: { readonly role: "WEB_GPT_PM" };
  readonly intent: {
    readonly id: string;
    readonly revision: number;
    readonly revisionId: string;
    readonly state: EngineeringIntentState;
    readonly payloadDigest: string;
    readonly payload: EngineeringIntentPayload;
  };
  readonly goal: EngineeringIntentBootstrapGoal;
  readonly baton: { readonly owner: EngineeringIntentBootstrapBaton; readonly state: EngineeringIntentState };
  readonly nextAction: EngineeringIntentBootstrapNextAction;
  readonly responsibility: PmOperatingContract["responsibilities"];
  readonly unresolved: {
    readonly engineeringQuestions: readonly EngineeringIntentQuestion[];
    readonly materialDecisions: readonly EngineeringIntentMaterialDecision[];
  };
  readonly provenance: {
    readonly intent: "CLOUD_AUTHORITATIVE";
    readonly goal: "CLOUD_AUTHORITATIVE" | "NOT_PROVEN";
  };
  readonly authority: { readonly executionAuthorized: false };
}

const STATES = new Set<string>(ENGINEERING_INTENT_STATES);
const NEXT_ACTIONS = new Set<string>(["CONTINUE_DRAFT", "REQUEST_ENGINEERING_READBACK", "REQUEST_HUMAN_DECISION", "ADMIT_GOAL", "READ_GOAL_CONTEXT"]);
const BATONS = new Set<string>(["WEB_GPT_PM", "CODEX_READONLY", "HUMAN"]);
const DIGEST = /^[a-f0-9]{64}$/u;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}

function text(value: unknown, name: string, max = 256): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`${name} is invalid`);
  return value.trim();
}

function sameStringList(value: unknown, expected: readonly string[], name: string): boolean {
  if (!Array.isArray(value) || value.length !== expected.length) throw new Error(`${name} is invalid`);
  return value.every((item, index) => typeof item === "string" && item === expected[index]);
}

function sameProjectionList(value: unknown, expected: readonly Record<string, string>[], keys: readonly string[], name: string): boolean {
  if (!Array.isArray(value) || value.length !== expected.length) throw new Error(`${name} is invalid`);
  return value.every((item, index) => {
    const candidate = object(item, `${name}[${index}]`);
    exact(candidate, keys, `${name}[${index}]`);
    return keys.every(key => candidate[key] === expected[index]?.[key]);
  });
}

export function parseEngineeringIntentBootstrap(input: unknown): EngineeringIntentBootstrapContext {
  const root = object(input, "EngineeringIntentBootstrapContext");
  exact(root, ["kind", "version", "operatingContract", "identity", "intent", "goal", "baton", "nextAction", "responsibility", "unresolved", "provenance", "authority"], "EngineeringIntentBootstrapContext");
  if (root.kind !== ENGINEERING_INTENT_BOOTSTRAP_KIND || root.version !== ENGINEERING_INTENT_BOOTSTRAP_VERSION) throw new Error("unsupported PM bootstrap version");
  const contract = object(root.operatingContract, "operatingContract");
  exact(contract, ["id", "version", "digest", "contract"], "operatingContract");
  if (contract.id !== PM_OPERATING_CONTRACT_ID || contract.version !== PM_OPERATING_CONTRACT_VERSION || typeof contract.digest !== "string" || !DIGEST.test(contract.digest)) throw new Error("invalid PM operating contract identity");
  const parsedContract = parsePmOperatingContract(contract.contract);
  if (pmOperatingContractDigest(parsedContract) !== contract.digest) throw new Error("PM operating contract digest mismatch");
  const responsibility = object(root.responsibility, "responsibility");
  exact(responsibility, ["webGptPm", "codex", "independentVerifier", "cloud", "human"], "responsibility");
  if (
    !sameStringList(responsibility.webGptPm, parsedContract.responsibilities.webGptPm, "responsibility.webGptPm") ||
    !sameStringList(responsibility.codex, parsedContract.responsibilities.codex, "responsibility.codex") ||
    !sameStringList(responsibility.independentVerifier, parsedContract.responsibilities.independentVerifier, "responsibility.independentVerifier") ||
    !sameStringList(responsibility.cloud, parsedContract.responsibilities.cloud, "responsibility.cloud") ||
    !sameStringList(responsibility.human, parsedContract.responsibilities.human, "responsibility.human")
  ) throw new Error("PM bootstrap responsibility does not match the operating contract");
  const identity = object(root.identity, "identity");
  exact(identity, ["role"], "identity");
  if (identity.role !== "WEB_GPT_PM") throw new Error("invalid PM bootstrap role");
  const intent = object(root.intent, "intent");
  exact(intent, ["id", "revision", "revisionId", "state", "payloadDigest", "payload"], "intent");
  const intentId = text(intent.id, "intent.id");
  const revisionId = text(intent.revisionId, "intent.revisionId");
  if (!ID.test(intentId) || !ID.test(revisionId) || !Number.isInteger(intent.revision) || (intent.revision as number) < 1 || typeof intent.payloadDigest !== "string" || !DIGEST.test(intent.payloadDigest) || !STATES.has(intent.state as string)) throw new Error("invalid PM bootstrap intent");
  const parsedIntent = parseEngineeringIntentByVersion(intent.payload);
  if (parsedIntent.intentId !== intentId || parsedIntent.revisionIdentity.revisionId !== revisionId || parsedIntent.revisionIdentity.revisionNumber !== intent.revision || parsedIntent.state !== intent.state || engineeringIntentDigest(parsedIntent) !== intent.payloadDigest) throw new Error("PM bootstrap Intent payload integrity mismatch");
  const goal = object(root.goal, "goal");
  exact(goal, ["id", "authority", "relationship"], "goal");
  if (goal.id !== null && (typeof goal.id !== "string" || !ID.test(goal.id)) || !["CLOUD_AUTHORITATIVE", "NOT_PROVEN"].includes(goal.authority as string) || !["NONE", "LINKED_FROM_INTENT_REVISION"].includes(goal.relationship as string)) throw new Error("invalid PM bootstrap Goal");
  if (goal.relationship === "NONE" && (goal.id !== null || goal.authority !== "NOT_PROVEN")) throw new Error("unlinked PM bootstrap Goal must remain NOT_PROVEN");
  if (goal.relationship === "LINKED_FROM_INTENT_REVISION" && (goal.id === null || goal.authority !== "CLOUD_AUTHORITATIVE")) throw new Error("linked PM bootstrap Goal must be Cloud authoritative");
  const baton = object(root.baton, "baton");
  exact(baton, ["owner", "state"], "baton");
  const intentState = intent.state as EngineeringIntentState;
  if (!BATONS.has(baton.owner as string) || baton.state !== intent.state || baton.owner !== pmBootstrapBatonForState(intentState)) throw new Error("invalid PM bootstrap baton");
  if (!NEXT_ACTIONS.has(root.nextAction as string) || root.nextAction !== pmBootstrapNextActionForState(intentState, goal.relationship === "LINKED_FROM_INTENT_REVISION")) throw new Error("invalid PM bootstrap nextAction");
  const unresolved = object(root.unresolved, "unresolved");
  exact(unresolved, ["engineeringQuestions", "materialDecisions"], "unresolved");
  if (!sameProjectionList(unresolved.engineeringQuestions, parsedIntent.engineeringQuestions.map(item => ({ questionId: item.questionId, question: item.question })), ["questionId", "question"], "unresolved.engineeringQuestions")) throw new Error("PM bootstrap engineering questions do not match the Intent payload");
  if (!sameProjectionList(unresolved.materialDecisions, parsedIntent.unresolvedMaterialDecisions.map(item => ({ decisionId: item.decisionId, question: item.question, impact: item.impact })), ["decisionId", "question", "impact"], "unresolved.materialDecisions")) throw new Error("PM bootstrap material decisions do not match the Intent payload");
  const provenance = object(root.provenance, "provenance");
  exact(provenance, ["intent", "goal"], "provenance");
  if (provenance.intent !== "CLOUD_AUTHORITATIVE" || !["CLOUD_AUTHORITATIVE", "NOT_PROVEN"].includes(provenance.goal as string) || provenance.goal !== goal.authority) throw new Error("invalid PM bootstrap provenance");
  const authority = object(root.authority, "authority");
  exact(authority, ["executionAuthorized"], "authority");
  if (authority.executionAuthorized !== false) throw new Error("PM bootstrap cannot authorize execution");
  return input as EngineeringIntentBootstrapContext;
}

export function pmBootstrapBatonForState(state: EngineeringIntentState): EngineeringIntentBootstrapBaton {
  if (state === "NEEDS_ENGINEERING_READBACK") return "CODEX_READONLY";
  if (state === "NEEDS_HUMAN_DECISION") return "HUMAN";
  return "WEB_GPT_PM";
}

export function pmBootstrapNextActionForState(state: EngineeringIntentState, goalLinked = false): EngineeringIntentBootstrapNextAction {
  if (state === "NEEDS_ENGINEERING_READBACK") return "REQUEST_ENGINEERING_READBACK";
  if (state === "NEEDS_HUMAN_DECISION") return "REQUEST_HUMAN_DECISION";
  if (state === "INTENT_READY" && goalLinked) return "READ_GOAL_CONTEXT";
  if (state === "INTENT_READY") return "ADMIT_GOAL";
  return "CONTINUE_DRAFT";
}
