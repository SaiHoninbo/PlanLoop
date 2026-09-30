import { createHash } from "node:crypto";
import { canonicalJson, parseGoalContractPayload, type GoalAcceptanceCriterion, type GoalContractPayload } from "./goalBinding.js";
import { parseGoalContractV2Payload, type GoalContractPayloadV2 } from "./goalContractV2.js";

/**
 * The PM/Codex boundary is deliberately a data contract, not an execution
 * engine.  An EngineeringIntent may become input to the existing GoalVersion
 * flow only after it reaches INTENT_READY; this module never creates or
 * mutates a Goal.
 */
export const PM_OPERATING_CONTRACT_KIND = "planloop.pm-operating-contract" as const;
export const PM_OPERATING_CONTRACT_VERSION = 1 as const;
export const PM_OPERATING_CONTRACT_ID = "ENGINEERING_INTENT_AND_PM_OPERATING_CONTRACT_V1" as const;

export const ENGINEERING_INTENT_KIND = "planloop.engineering-intent" as const;
export const ENGINEERING_INTENT_VERSION = 1 as const;

export const ENGINEERING_INTENT_STATES = [
  "INTENT_DRAFT",
  "NEEDS_ENGINEERING_READBACK",
  "NEEDS_HUMAN_DECISION",
  "INTENT_READY",
] as const;
export type EngineeringIntentState = typeof ENGINEERING_INTENT_STATES[number];

export const ENGINEERING_INTENT_REVISION_REASONS = [
  "HUMAN_REQUIREMENT_CHANGED",
  "PM_INTENT_RESOLUTION_ERROR",
  "EXECUTION_IMPLEMENTATION_DEFECT",
  "VERIFICATION_GAP",
] as const;
export type EngineeringIntentRevisionReason = typeof ENGINEERING_INTENT_REVISION_REASONS[number];

export const ENGINEERING_READONLY_CONSULT_KIND = "planloop.engineering-readonly-consult" as const;
export const ENGINEERING_READONLY_CONSULT_VERSION = 1 as const;
export const ENGINEERING_READONLY_CONSULT_STATES = ["AVAILABLE", "UNAVAILABLE"] as const;
export type EngineeringReadonlyConsultState = typeof ENGINEERING_READONLY_CONSULT_STATES[number];
export const ENGINEERING_READONLY_CONSULT_TOOLS = [
  "planloop_context_get",
  "planloop_source_change_summary_get",
  "search_text",
  "read_file",
  "read_files",
] as const;

export interface PmOperatingContract {
  readonly kind: typeof PM_OPERATING_CONTRACT_KIND;
  readonly version: typeof PM_OPERATING_CONTRACT_VERSION;
  readonly contractId: typeof PM_OPERATING_CONTRACT_ID;
  readonly responsibilities: {
    readonly webGptPm: readonly string[];
    readonly codex: readonly string[];
    readonly independentVerifier: readonly string[];
    readonly cloud: readonly string[];
    readonly human: readonly string[];
  };
  readonly routing: {
    readonly materialProductAmbiguity: "NEEDS_HUMAN_DECISION";
    readonly engineeringFactMissing: "NEEDS_ENGINEERING_READBACK";
    readonly lowRiskReversibleAmbiguity: "BOUNDED_ASSUMPTION";
    readonly executionEntry: "INTENT_READY";
  };
  readonly authority: {
    readonly webGptPm: "PM_RESOLUTION_AND_ACCEPTANCE_ONLY";
    readonly codex: "READONLY_CONSULT_OR_AUTHORIZED_EXECUTION_PROVIDER";
    readonly independentVerifier: "INDEPENDENT_VERIFICATION_ONLY";
    readonly cloud: "AUTHORITATIVE_STATE_AND_CONTRACT_STORAGE";
    readonly human: "MATERIAL_PRODUCT_AND_RISK_DECISIONS";
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Frozen responsibility/routing copy available to every PM projection. */
export const PM_OPERATING_CONTRACT: PmOperatingContract = deepFreeze({
  kind: PM_OPERATING_CONTRACT_KIND,
  version: PM_OPERATING_CONTRACT_VERSION,
  contractId: PM_OPERATING_CONTRACT_ID,
  responsibilities: {
    webGptPm: [
      "PROBLEM",
      "CAPABILITY",
      "INTENT_RESOLUTION",
      "ACCEPTANCE",
      "PM_DISPOSITION",
      "NEXT_GOAL",
    ],
    codex: [
      "FRESH_REPO_INSPECTION",
      "TECHNICAL_EXECUTION",
      "TEST_BUILD",
      "AUTO_REPAIR",
      "EXECUTION_EVIDENCE",
    ],
    independentVerifier: ["INDEPENDENT_VERIFICATION"],
    cloud: ["AUTHORITATIVE_STATE_AND_CONTRACT_STORAGE"],
    human: ["MATERIAL_PRODUCT_AND_RISK_DECISIONS"],
  },
  routing: {
    materialProductAmbiguity: "NEEDS_HUMAN_DECISION",
    engineeringFactMissing: "NEEDS_ENGINEERING_READBACK",
    lowRiskReversibleAmbiguity: "BOUNDED_ASSUMPTION",
    executionEntry: "INTENT_READY",
  },
  authority: {
    webGptPm: "PM_RESOLUTION_AND_ACCEPTANCE_ONLY",
    codex: "READONLY_CONSULT_OR_AUTHORIZED_EXECUTION_PROVIDER",
    independentVerifier: "INDEPENDENT_VERIFICATION_ONLY",
    cloud: "AUTHORITATIVE_STATE_AND_CONTRACT_STORAGE",
    human: "MATERIAL_PRODUCT_AND_RISK_DECISIONS",
  },
});

export function getPmOperatingContract(): PmOperatingContract {
  return PM_OPERATING_CONTRACT;
}

export interface EngineeringIntentRevisionIdentity {
  readonly revisionId: string;
  readonly revisionNumber: number;
  readonly reason: EngineeringIntentRevisionReason;
}

export interface EngineeringIntentMaterialDecision {
  readonly decisionId: string;
  readonly question: string;
  readonly impact: string;
}

export interface EngineeringIntentQuestion {
  readonly questionId: string;
  readonly question: string;
}

export interface EngineeringIntent {
  readonly kind: typeof ENGINEERING_INTENT_KIND;
  readonly version: typeof ENGINEERING_INTENT_VERSION;
  readonly intentId: string;
  readonly state: EngineeringIntentState;
  /** Opaque pointer/digest to one human request; never a complete chat log. */
  readonly originalHumanIntentReference: string;
  readonly problem: string;
  readonly desiredOutcome: string;
  readonly currentReality: string;
  readonly targetCapability: string;
  readonly engineeringDelta: string;
  /** User/PM-specified per-run file scope for a device-addressable execution Job. */
  readonly requestedPaths?: readonly string[];
  readonly nonGoals: readonly string[];
  readonly acceptance: readonly GoalAcceptanceCriterion[];
  readonly assumptions: readonly string[];
  readonly unresolvedMaterialDecisions: readonly EngineeringIntentMaterialDecision[];
  readonly engineeringQuestions: readonly EngineeringIntentQuestion[];
  readonly revisionIdentity: EngineeringIntentRevisionIdentity;
}

export interface PmEngineeringIntentProjection {
  readonly role: "WEB_GPT_PM";
  readonly source: "DERIVED_FROM_ENGINEERING_INTENT";
  readonly authority: "NOT_PROVEN";
  readonly intentDigest: string;
  readonly intentId: string;
  readonly state: EngineeringIntentState;
  readonly revisionIdentity: EngineeringIntentRevisionIdentity;
  readonly originalHumanIntentReference: string;
  readonly problem: string;
  readonly desiredOutcome: string;
  readonly currentReality: string;
  readonly targetCapability: string;
  readonly engineeringDelta: string;
  readonly nonGoals: readonly string[];
  readonly acceptance: readonly GoalAcceptanceCriterion[];
  readonly assumptions: readonly string[];
  readonly unresolvedMaterialDecisions: readonly EngineeringIntentMaterialDecision[];
  readonly engineeringQuestions: readonly EngineeringIntentQuestion[];
  readonly operatingContract: PmOperatingContract;
  readonly nextAction: "CONTINUE_DRAFT" | "REQUEST_ENGINEERING_READBACK" | "REQUEST_HUMAN_DECISION" | "ADMIT_GOAL";
}

export interface CodexEngineeringIntentProjection {
  readonly role: "EXECUTION_PROVIDER";
  readonly source: "DERIVED_FROM_ENGINEERING_INTENT";
  readonly authority: "NOT_PROVEN";
  readonly intentDigest: string;
  readonly intentId: string;
  readonly state: EngineeringIntentState;
  readonly revisionIdentity: EngineeringIntentRevisionIdentity;
  readonly currentReality: string;
  readonly targetCapability: string;
  readonly engineeringDelta: string;
  readonly nonGoals: readonly string[];
  readonly acceptance: readonly GoalAcceptanceCriterion[];
  readonly assumptions: readonly string[];
  readonly engineeringQuestions: readonly EngineeringIntentQuestion[];
  readonly unresolvedMaterialDecisions: readonly EngineeringIntentMaterialDecision[];
  /** Whether Codex must remain in the readonly engineering-fact consult path. */
  readonly readonlyConsultRequired: boolean;
  /** Intent readiness permits Goal admission, but does not authorize execution. */
  readonly goalAdmissionEligible: boolean;
  /** Execution authority is owned by the existing Goal/Authority/Custody lifecycle. */
  readonly executionAuthority: "NOT_PROVEN";
  /** This projection never grants execution; authorization is resolved after Goal admission. */
  readonly executionAuthorized: false;
  readonly consultMode: "NONE" | "READ_ONLY" | "GOAL_ADMISSION";
  readonly operatingContract: PmOperatingContract;
}

export interface EngineeringReadonlyConsultRequest {
  readonly kind: typeof ENGINEERING_READONLY_CONSULT_KIND;
  readonly version: typeof ENGINEERING_READONLY_CONSULT_VERSION;
  readonly requestId: string;
  readonly intentId: string;
  readonly intentRevisionId: string;
  readonly repositoryAlias: string;
  readonly questions: readonly EngineeringIntentQuestion[];
  readonly requestedBy: "WEB_GPT_PM";
  readonly authority: "READ_ONLY";
}

export interface EngineeringReadonlyConsultAnswer {
  readonly questionId: string;
  readonly answer: string;
  readonly evidenceReference: string | null;
}

export interface EngineeringReadonlyConsultReadback {
  readonly kind: typeof ENGINEERING_READONLY_CONSULT_KIND;
  readonly version: typeof ENGINEERING_READONLY_CONSULT_VERSION;
  readonly requestId: string;
  readonly intentId: string;
  readonly intentRevisionId: string;
  readonly state: EngineeringReadonlyConsultState;
  readonly source: "LOCAL_READONLY_MCP";
  readonly authority: "NOT_PROVEN";
  readonly observedAt: string | null;
  readonly answers: readonly EngineeringReadonlyConsultAnswer[];
  readonly limitations: readonly string[];
}

const INTENT_KEYS = [
  "kind", "version", "intentId", "state", "originalHumanIntentReference", "problem", "desiredOutcome",
  "currentReality", "targetCapability", "engineeringDelta", "nonGoals", "acceptance", "assumptions",
  "unresolvedMaterialDecisions", "engineeringQuestions", "revisionIdentity",
] as const;
const INTENT_OPTIONAL_KEYS = ["requestedPaths"] as const;
const REVISION_KEYS = ["revisionId", "revisionNumber", "reason"] as const;
const DECISION_KEYS = ["decisionId", "question", "impact"] as const;
const QUESTION_KEYS = ["questionId", "question"] as const;
const PM_CONTRACT_KEYS = ["kind", "version", "contractId", "responsibilities", "routing", "authority"] as const;
const RESPONSIBILITY_KEYS = ["webGptPm", "codex", "independentVerifier", "cloud", "human"] as const;
const ROUTING_KEYS = ["materialProductAmbiguity", "engineeringFactMissing", "lowRiskReversibleAmbiguity", "executionEntry"] as const;
const AUTHORITY_KEYS = ["webGptPm", "codex", "independentVerifier", "cloud", "human"] as const;
const CONSULT_REQUEST_KEYS = ["kind", "version", "requestId", "intentId", "intentRevisionId", "repositoryAlias", "questions", "requestedBy", "authority"] as const;
const CONSULT_READBACK_KEYS = ["kind", "version", "requestId", "intentId", "intentRevisionId", "state", "source", "authority", "observedAt", "answers", "limitations"] as const;
const ANSWER_KEYS = ["questionId", "answer", "evidenceReference"] as const;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const REPOSITORY_ALIAS_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const OFFSET_TIMESTAMP_PATTERN = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/u;

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}

function exactWithOptional(
  value: Record<string, unknown>,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
  name: string,
): void {
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of requiredKeys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}

function parseRequestedPaths(value: unknown): string[] {
  const paths = list(value, "requestedPaths", 64).map((item, index) => {
    if (typeof item !== "string" || item.length === 0 || item !== item.trim()
      || item !== item.normalize("NFC") || item.includes("\\") || item.startsWith("/")
      || /[\u0000-\u001f\u007f]/u.test(item) || Buffer.byteLength(item, "utf8") > 4_096) {
      throw new Error(`requestedPaths[${index}] is invalid`);
    }
    const segments = item.split("/");
    if (segments.some(segment => segment.length === 0 || segment === "." || segment === "..")) {
      throw new Error(`requestedPaths[${index}] is not a canonical repository-relative path`);
    }
    return item;
  });
  if (paths.length === 0) throw new Error("requestedPaths must be a non-empty list");
  assertUnique(paths, "requestedPaths");
  return paths.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

function text(value: unknown, name: string, max = 8_192): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${name} is invalid`);
  }
  return value.trim();
}

function id(value: unknown, name: string): string {
  const result = text(value, name, 128);
  if (!ID_PATTERN.test(result)) throw new Error(`${name} is invalid`);
  return result;
}

function positiveInteger(value: unknown, name: string): number {
  if (!Number.isInteger(value) || (value as number) < 1) throw new Error(`${name} must be a positive integer`);
  return value as number;
}

function list(value: unknown, name: string, maxItems = 64): unknown[] {
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`${name} must be a bounded array`);
  return value;
}

function assertUnique(values: readonly string[], name: string): void {
  if (new Set(values).size !== values.length) throw new Error(`${name} contains duplicate identifiers`);
}

function assertFixedList(actual: readonly string[], expected: readonly string[], name: string): void {
  if (actual.length !== expected.length || actual.some((value, index) => value !== expected[index])) throw new Error(`${name} does not match the versioned responsibility contract`);
}

function parseDecision(value: unknown, index: number): EngineeringIntentMaterialDecision {
  const root = record(value, `unresolvedMaterialDecisions[${index}]`);
  exact(root, DECISION_KEYS, `unresolvedMaterialDecisions[${index}]`);
  return { decisionId: id(root.decisionId, "decisionId"), question: text(root.question, "question"), impact: text(root.impact, "impact") };
}

function parseQuestion(value: unknown, index: number): EngineeringIntentQuestion {
  const root = record(value, `engineeringQuestions[${index}]`);
  exact(root, QUESTION_KEYS, `engineeringQuestions[${index}]`);
  return { questionId: id(root.questionId, "questionId"), question: text(root.question, "question") };
}

function parseRevision(value: unknown): EngineeringIntentRevisionIdentity {
  const root = record(value, "revisionIdentity");
  exact(root, REVISION_KEYS, "revisionIdentity");
  if (!ENGINEERING_INTENT_REVISION_REASONS.includes(root.reason as EngineeringIntentRevisionReason)) throw new Error("revisionIdentity.reason is invalid");
  return { revisionId: id(root.revisionId, "revisionIdentity.revisionId"), revisionNumber: positiveInteger(root.revisionNumber, "revisionIdentity.revisionNumber"), reason: root.reason as EngineeringIntentRevisionReason };
}

function parseAcceptance(value: unknown): GoalAcceptanceCriterion[] {
  const criteria = list(value, "acceptance", 128);
  const parsed = parseGoalContractPayload({
    objective: "engineering-intent-acceptance",
    acceptanceCriteria: criteria,
    constraints: [],
    nonGoals: [],
    stopConditions: [],
    verificationPolicy: {},
  });
  return parsed.acceptanceCriteria;
}

export function parseEngineeringIntent(input: unknown): EngineeringIntent {
  const root = record(input, "EngineeringIntent");
  exactWithOptional(root, INTENT_KEYS, INTENT_OPTIONAL_KEYS, "EngineeringIntent");
  if (root.kind !== ENGINEERING_INTENT_KIND || root.version !== ENGINEERING_INTENT_VERSION) throw new Error("unsupported EngineeringIntent version or kind");
  const state = root.state;
  if (!ENGINEERING_INTENT_STATES.includes(state as EngineeringIntentState)) throw new Error("EngineeringIntent.state is invalid");
  const nonGoals = list(root.nonGoals, "nonGoals").map((value, index) => text(value, `nonGoals[${index}]`));
  const assumptions = list(root.assumptions, "assumptions").map((value, index) => text(value, `assumptions[${index}]`));
  const unresolvedMaterialDecisions = list(root.unresolvedMaterialDecisions, "unresolvedMaterialDecisions").map(parseDecision);
  const engineeringQuestions = list(root.engineeringQuestions, "engineeringQuestions").map(parseQuestion);
  const acceptance = parseAcceptance(root.acceptance);
  assertUnique(acceptance.map(item => item.criterionId), "acceptance");
  assertUnique(unresolvedMaterialDecisions.map(item => item.decisionId), "unresolvedMaterialDecisions");
  assertUnique(engineeringQuestions.map(item => item.questionId), "engineeringQuestions");
  const result: EngineeringIntent = {
    kind: ENGINEERING_INTENT_KIND,
    version: ENGINEERING_INTENT_VERSION,
    intentId: id(root.intentId, "intentId"),
    state: state as EngineeringIntentState,
    originalHumanIntentReference: text(root.originalHumanIntentReference, "originalHumanIntentReference", 512),
    problem: text(root.problem, "problem"),
    desiredOutcome: text(root.desiredOutcome, "desiredOutcome"),
    currentReality: text(root.currentReality, "currentReality"),
    targetCapability: text(root.targetCapability, "targetCapability"),
    engineeringDelta: text(root.engineeringDelta, "engineeringDelta"),
    ...(Object.prototype.hasOwnProperty.call(root, "requestedPaths")
      ? { requestedPaths: parseRequestedPaths(root.requestedPaths) }
      : {}),
    nonGoals,
    acceptance,
    assumptions,
    unresolvedMaterialDecisions,
    engineeringQuestions,
    revisionIdentity: parseRevision(root.revisionIdentity),
  };
  if (result.state === "NEEDS_ENGINEERING_READBACK" && (result.engineeringQuestions.length === 0 || result.unresolvedMaterialDecisions.length > 0)) throw new Error("NEEDS_ENGINEERING_READBACK requires engineeringQuestions and no material product decisions");
  if (result.state === "NEEDS_HUMAN_DECISION" && result.unresolvedMaterialDecisions.length === 0) throw new Error("NEEDS_HUMAN_DECISION requires unresolvedMaterialDecisions");
  if (result.state === "INTENT_READY") {
    if (result.engineeringQuestions.length > 0 || result.unresolvedMaterialDecisions.length > 0) throw new Error("INTENT_READY requires all questions and material decisions to be resolved");
    if (result.acceptance.length === 0 || !result.acceptance.some(criterion => criterion.required)) throw new Error("INTENT_READY requires at least one required acceptance criterion");
  }
  return result;
}

export function parsePmOperatingContract(input: unknown): PmOperatingContract {
  const root = record(input, "PmOperatingContract");
  exact(root, PM_CONTRACT_KEYS, "PmOperatingContract");
  if (root.kind !== PM_OPERATING_CONTRACT_KIND || root.version !== PM_OPERATING_CONTRACT_VERSION || root.contractId !== PM_OPERATING_CONTRACT_ID) throw new Error("unsupported PM operating contract");
  const responsibilities = record(root.responsibilities, "responsibilities");
  exact(responsibilities, RESPONSIBILITY_KEYS, "responsibilities");
  const authority = record(root.authority, "authority");
  exact(authority, AUTHORITY_KEYS, "authority");
  const routing = record(root.routing, "routing");
  exact(routing, ROUTING_KEYS, "routing");
  const parseStringList = (value: unknown, name: string): string[] => list(value, name, 32).map((item, index) => text(item, `${name}[${index}]`, 128));
  if (routing.materialProductAmbiguity !== "NEEDS_HUMAN_DECISION" || routing.engineeringFactMissing !== "NEEDS_ENGINEERING_READBACK" || routing.lowRiskReversibleAmbiguity !== "BOUNDED_ASSUMPTION" || routing.executionEntry !== "INTENT_READY") throw new Error("routing rules are invalid");
  if (authority.webGptPm !== "PM_RESOLUTION_AND_ACCEPTANCE_ONLY" || authority.codex !== "READONLY_CONSULT_OR_AUTHORIZED_EXECUTION_PROVIDER" || authority.independentVerifier !== "INDEPENDENT_VERIFICATION_ONLY" || authority.cloud !== "AUTHORITATIVE_STATE_AND_CONTRACT_STORAGE" || authority.human !== "MATERIAL_PRODUCT_AND_RISK_DECISIONS") throw new Error("authority rules are invalid");
  const parsedResponsibilities = {
    webGptPm: parseStringList(responsibilities.webGptPm, "responsibilities.webGptPm"),
    codex: parseStringList(responsibilities.codex, "responsibilities.codex"),
    independentVerifier: parseStringList(responsibilities.independentVerifier, "responsibilities.independentVerifier"),
    cloud: parseStringList(responsibilities.cloud, "responsibilities.cloud"),
    human: parseStringList(responsibilities.human, "responsibilities.human"),
  };
  assertFixedList(parsedResponsibilities.webGptPm, PM_OPERATING_CONTRACT.responsibilities.webGptPm, "responsibilities.webGptPm");
  assertFixedList(parsedResponsibilities.codex, PM_OPERATING_CONTRACT.responsibilities.codex, "responsibilities.codex");
  assertFixedList(parsedResponsibilities.independentVerifier, PM_OPERATING_CONTRACT.responsibilities.independentVerifier, "responsibilities.independentVerifier");
  assertFixedList(parsedResponsibilities.cloud, PM_OPERATING_CONTRACT.responsibilities.cloud, "responsibilities.cloud");
  assertFixedList(parsedResponsibilities.human, PM_OPERATING_CONTRACT.responsibilities.human, "responsibilities.human");
  return {
    kind: PM_OPERATING_CONTRACT_KIND,
    version: PM_OPERATING_CONTRACT_VERSION,
    contractId: PM_OPERATING_CONTRACT_ID,
    responsibilities: parsedResponsibilities,
    routing: {
      materialProductAmbiguity: "NEEDS_HUMAN_DECISION",
      engineeringFactMissing: "NEEDS_ENGINEERING_READBACK",
      lowRiskReversibleAmbiguity: "BOUNDED_ASSUMPTION",
      executionEntry: "INTENT_READY",
    },
    authority: {
      webGptPm: "PM_RESOLUTION_AND_ACCEPTANCE_ONLY",
      codex: "READONLY_CONSULT_OR_AUTHORIZED_EXECUTION_PROVIDER",
      independentVerifier: "INDEPENDENT_VERIFICATION_ONLY",
      cloud: "AUTHORITATIVE_STATE_AND_CONTRACT_STORAGE",
      human: "MATERIAL_PRODUCT_AND_RISK_DECISIONS",
    },
  };
}

export function canonicalPmOperatingContract(value: PmOperatingContract = PM_OPERATING_CONTRACT): string {
  return canonicalJson(value);
}

export function pmOperatingContractDigest(value: PmOperatingContract = PM_OPERATING_CONTRACT): string {
  return createHash("sha256").update(canonicalPmOperatingContract(value), "utf8").digest("hex");
}

export function canonicalEngineeringIntent(value: EngineeringIntent): string {
  return canonicalJson(value);
}

export function engineeringIntentDigest(value: EngineeringIntent): string {
  return createHash("sha256").update(canonicalEngineeringIntent(value), "utf8").digest("hex");
}

export function isEngineeringIntentReady(value: EngineeringIntent): boolean {
  return value.state === "INTENT_READY"
    && value.unresolvedMaterialDecisions.length === 0
    && value.engineeringQuestions.length === 0
    && value.acceptance.length > 0
    && value.acceptance.some(criterion => criterion.required);
}

export function validateEngineeringIntentRevision(previous: EngineeringIntent, next: EngineeringIntent): void {
  if (previous.intentId !== next.intentId) throw new Error("EngineeringIntent revisions must retain intentId");
  if (next.revisionIdentity.revisionNumber !== previous.revisionIdentity.revisionNumber + 1) throw new Error("EngineeringIntent revisionNumber must increment by one");
  const originalChanged = previous.originalHumanIntentReference !== next.originalHumanIntentReference;
  if (originalChanged && next.revisionIdentity.reason !== "HUMAN_REQUIREMENT_CHANGED") throw new Error("changed human intent requires HUMAN_REQUIREMENT_CHANGED");
  if (!originalChanged && next.revisionIdentity.reason === "HUMAN_REQUIREMENT_CHANGED") throw new Error("HUMAN_REQUIREMENT_CHANGED requires a changed originalHumanIntentReference");
  if ((next.revisionIdentity.reason === "PM_INTENT_RESOLUTION_ERROR" || next.revisionIdentity.reason === "EXECUTION_IMPLEMENTATION_DEFECT" || next.revisionIdentity.reason === "VERIFICATION_GAP") && originalChanged) throw new Error(`${next.revisionIdentity.reason} cannot replace the original human intent`);
}

function nextAction(state: EngineeringIntentState): PmEngineeringIntentProjection["nextAction"] {
  if (state === "NEEDS_ENGINEERING_READBACK") return "REQUEST_ENGINEERING_READBACK";
  if (state === "NEEDS_HUMAN_DECISION") return "REQUEST_HUMAN_DECISION";
  if (state === "INTENT_READY") return "ADMIT_GOAL";
  return "CONTINUE_DRAFT";
}

export function projectEngineeringIntentForPm(intent: EngineeringIntent): PmEngineeringIntentProjection {
  return {
    role: "WEB_GPT_PM",
    source: "DERIVED_FROM_ENGINEERING_INTENT",
    authority: "NOT_PROVEN",
    intentDigest: engineeringIntentDigest(intent),
    intentId: intent.intentId,
    state: intent.state,
    revisionIdentity: intent.revisionIdentity,
    originalHumanIntentReference: intent.originalHumanIntentReference,
    problem: intent.problem,
    desiredOutcome: intent.desiredOutcome,
    currentReality: intent.currentReality,
    targetCapability: intent.targetCapability,
    engineeringDelta: intent.engineeringDelta,
    nonGoals: intent.nonGoals,
    acceptance: intent.acceptance,
    assumptions: intent.assumptions,
    unresolvedMaterialDecisions: intent.unresolvedMaterialDecisions,
    engineeringQuestions: intent.engineeringQuestions,
    operatingContract: PM_OPERATING_CONTRACT,
    nextAction: nextAction(intent.state),
  };
}

export function projectEngineeringIntentForCodex(intent: EngineeringIntent): CodexEngineeringIntentProjection {
  const needsEngineeringReadback = intent.state === "NEEDS_ENGINEERING_READBACK";
  const goalAdmissionEligible = isEngineeringIntentReady(intent);
  return {
    role: "EXECUTION_PROVIDER",
    source: "DERIVED_FROM_ENGINEERING_INTENT",
    authority: "NOT_PROVEN",
    intentDigest: engineeringIntentDigest(intent),
    intentId: intent.intentId,
    state: intent.state,
    revisionIdentity: intent.revisionIdentity,
    currentReality: intent.currentReality,
    targetCapability: intent.targetCapability,
    engineeringDelta: intent.engineeringDelta,
    nonGoals: intent.nonGoals,
    acceptance: intent.acceptance,
    assumptions: intent.assumptions,
    engineeringQuestions: intent.engineeringQuestions,
    unresolvedMaterialDecisions: intent.unresolvedMaterialDecisions,
    readonlyConsultRequired: needsEngineeringReadback,
    goalAdmissionEligible,
    executionAuthority: "NOT_PROVEN",
    executionAuthorized: false,
    consultMode: needsEngineeringReadback ? "READ_ONLY" : goalAdmissionEligible ? "GOAL_ADMISSION" : "NONE",
    operatingContract: PM_OPERATING_CONTRACT,
  };
}

/** Convert only a ready intent into the existing Goal contract shape. */
export function engineeringIntentToGoalContractPayload(intent: EngineeringIntent): GoalContractPayload {
  if (!isEngineeringIntentReady(intent)) throw new Error("INTENT_READY is required before Goal conversion");
  return parseGoalContractPayload({
    objective: intent.desiredOutcome,
    acceptanceCriteria: intent.acceptance,
    constraints: [],
    nonGoals: intent.nonGoals,
    stopConditions: [],
    verificationPolicy: {
      source: ENGINEERING_INTENT_KIND,
      intentId: intent.intentId,
      intentRevisionId: intent.revisionIdentity.revisionId,
      problem: intent.problem,
      currentReality: intent.currentReality,
      targetCapability: intent.targetCapability,
      engineeringDelta: intent.engineeringDelta,
      assumptions: intent.assumptions,
    },
  });
}

/**
 * Incremental V2 compilation projection.  The existing V1 compiler remains
 * the compatibility path; callers opt into this function together with
 * `contractSchemaVersion: 2` and the existing GoalVersion writer.
 */
export function engineeringIntentToGoalContractPayloadV2(intent: EngineeringIntent): GoalContractPayloadV2 {
  if (!isEngineeringIntentReady(intent)) throw new Error("INTENT_READY is required before Goal conversion");
  return parseGoalContractV2Payload({
    objective: intent.desiredOutcome,
    acceptanceClaims: intent.acceptance.map((criterion) => ({
      claimId: criterion.criterionId,
      proposition: criterion.description,
      scope: { criterionId: criterion.criterionId },
      required: criterion.required,
      criticality: criterion.required ? "REQUIRED" : "OPTIONAL",
      applicability: "APPLICABLE",
    })),
    proofObligations: intent.acceptance.map((criterion) => ({
      obligationId: `${criterion.criterionId}:proof`,
      claimId: criterion.criterionId,
      acceptableEvidenceClasses: ["VERIFICATION", "TEST", "ARTIFACT"],
      freshnessRequirement: "REQUIRED",
      independenceRequirement: criterion.required ? "REQUIRED" : "OPTIONAL",
      completenessRequirement: criterion.required ? "REQUIRED" : "OPTIONAL",
    })),
    constraints: [],
    nonGoals: intent.nonGoals,
    stopConditions: [],
    verificationPolicy: {
      source: ENGINEERING_INTENT_KIND,
      intentId: intent.intentId,
      intentRevisionId: intent.revisionIdentity.revisionId,
    },
    invariants: [],
    forbiddenEffects: [],
    realityRequirements: [intent.currentReality],
    capabilityRequirements: [intent.targetCapability],
    authorityRequirements: ["CLOUD_AUTHORITATIVE_GOAL_VERSION"],
    assumptions: intent.assumptions,
    uncertainties: [
      ...intent.engineeringQuestions.map((question) => question.question),
      ...intent.unresolvedMaterialDecisions.map((decision) => decision.question),
    ],
  });
}

export function buildEngineeringReadonlyConsultRequest(
  intent: EngineeringIntent,
  input: { requestId: string; repositoryAlias: string },
): EngineeringReadonlyConsultRequest {
  if (intent.state !== "NEEDS_ENGINEERING_READBACK" || intent.engineeringQuestions.length === 0) throw new Error("engineering readonly consult requires NEEDS_ENGINEERING_READBACK");
  const requestId = id(input.requestId, "requestId");
  const repositoryAlias = text(input.repositoryAlias, "repositoryAlias", 64).toLowerCase();
  if (!REPOSITORY_ALIAS_PATTERN.test(repositoryAlias)) throw new Error("repositoryAlias is invalid");
  return {
    kind: ENGINEERING_READONLY_CONSULT_KIND,
    version: ENGINEERING_READONLY_CONSULT_VERSION,
    requestId,
    intentId: intent.intentId,
    intentRevisionId: intent.revisionIdentity.revisionId,
    repositoryAlias,
    questions: intent.engineeringQuestions,
    requestedBy: "WEB_GPT_PM",
    authority: "READ_ONLY",
  };
}

function parseTimestampOrNull(value: unknown): string | null {
  if (value === null) return null;
  const result = text(value, "observedAt", 64);
  if (!OFFSET_TIMESTAMP_PATTERN.test(result) || !Number.isFinite(Date.parse(result))) throw new Error("observedAt must be an offset timestamp or null");
  return new Date(result).toISOString();
}

export function parseEngineeringReadonlyConsultRequest(input: unknown): EngineeringReadonlyConsultRequest {
  const root = record(input, "EngineeringReadonlyConsultRequest");
  exact(root, CONSULT_REQUEST_KEYS, "EngineeringReadonlyConsultRequest");
  if (root.kind !== ENGINEERING_READONLY_CONSULT_KIND || root.version !== ENGINEERING_READONLY_CONSULT_VERSION || root.requestedBy !== "WEB_GPT_PM" || root.authority !== "READ_ONLY") throw new Error("invalid engineering readonly consult request");
  const questions = list(root.questions, "questions").map(parseQuestion);
  if (questions.length === 0) throw new Error("questions must not be empty");
  const repositoryAlias = text(root.repositoryAlias, "repositoryAlias", 64).toLowerCase();
  if (!REPOSITORY_ALIAS_PATTERN.test(repositoryAlias)) throw new Error("repositoryAlias is invalid");
  return {
    kind: ENGINEERING_READONLY_CONSULT_KIND,
    version: ENGINEERING_READONLY_CONSULT_VERSION,
    requestId: id(root.requestId, "requestId"),
    intentId: id(root.intentId, "intentId"),
    intentRevisionId: id(root.intentRevisionId, "intentRevisionId"),
    repositoryAlias,
    questions,
    requestedBy: "WEB_GPT_PM",
    authority: "READ_ONLY",
  };
}

export function parseEngineeringReadonlyConsultReadback(input: unknown): EngineeringReadonlyConsultReadback {
  const root = record(input, "EngineeringReadonlyConsultReadback");
  exact(root, CONSULT_READBACK_KEYS, "EngineeringReadonlyConsultReadback");
  if (root.kind !== ENGINEERING_READONLY_CONSULT_KIND || root.version !== ENGINEERING_READONLY_CONSULT_VERSION || root.source !== "LOCAL_READONLY_MCP" || root.authority !== "NOT_PROVEN") throw new Error("invalid engineering readonly consult readback");
  if (!ENGINEERING_READONLY_CONSULT_STATES.includes(root.state as EngineeringReadonlyConsultState)) throw new Error("consult state is invalid");
  const answers = list(root.answers, "answers").map((value, index) => {
    const answer = record(value, `answers[${index}]`);
    exact(answer, ANSWER_KEYS, `answers[${index}]`);
    const evidenceReference = answer.evidenceReference === null ? null : text(answer.evidenceReference, "evidenceReference", 512);
    if (evidenceReference && /(?:\/Users\/|\/private\/|Bearer\s+|(?:token|password|secret|api[_-]?key)\s*[:=])/iu.test(evidenceReference)) throw new Error("evidenceReference is unsafe");
    return { questionId: id(answer.questionId, "questionId"), answer: text(answer.answer, "answer"), evidenceReference };
  });
  assertUnique(answers.map(answer => answer.questionId), "answers");
  const limitations = list(root.limitations, "limitations").map((value, index) => text(value, `limitations[${index}]`, 1_024));
  if (root.state === "UNAVAILABLE" && limitations.length === 0) throw new Error("UNAVAILABLE consult requires limitations");
  if (root.state === "AVAILABLE" && (root.observedAt === null || answers.length === 0)) throw new Error("AVAILABLE consult requires observedAt and answers");
  return {
    kind: ENGINEERING_READONLY_CONSULT_KIND,
    version: ENGINEERING_READONLY_CONSULT_VERSION,
    requestId: id(root.requestId, "requestId"),
    intentId: id(root.intentId, "intentId"),
    intentRevisionId: id(root.intentRevisionId, "intentRevisionId"),
    state: root.state as EngineeringReadonlyConsultState,
    source: "LOCAL_READONLY_MCP",
    authority: "NOT_PROVEN",
    observedAt: parseTimestampOrNull(root.observedAt),
    answers,
    limitations,
  };
}

export function canonicalEngineeringReadonlyConsult(value: EngineeringReadonlyConsultRequest | EngineeringReadonlyConsultReadback): string {
  return canonicalJson(value);
}

export function engineeringReadonlyConsultDigest(value: EngineeringReadonlyConsultRequest | EngineeringReadonlyConsultReadback): string {
  return createHash("sha256").update(canonicalEngineeringReadonlyConsult(value), "utf8").digest("hex");
}
