import { createHash } from "node:crypto";
import { canonicalJson, parseGoalContractPayload, type GoalAcceptanceCriterion, type GoalContractPayload } from "./goalBinding.js";
import {
  GOAL_SEMANTIC_CLASSES_V2,
  parseGoalUiSemanticIdentitiesV2,
  parseGoalContractV2Payload,
  type GoalAcceptanceClaim,
  type GoalContractPayloadV2,
  type GoalProofObligation,
  type GoalSemanticClassV2,
  type GoalUiSemanticIdentityV2,
} from "./goalContractV2.js";
import {
  admitCandidateIntegrityObligationV1,
  CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1,
  CANDIDATE_INTEGRITY_SCOPE_V1,
} from "./candidateIntegrityEvidenceV1.js";
import { GOAL_EXECUTABLE_VERIFIER_BINDINGS_V1_KEY } from "./goalExecutableVerifierBindingV1.js";
import {
  assertUiSourceSemanticBindingReferences,
  parseUiSourceSemanticBindingV1,
  type UiSourceSemanticBindingV1,
} from "./uiSourceSemanticBindingV1.js";
import {
  goalContinuationSuccessorAuthorizationDigestV1,
  parseGoalContinuationSuccessorAuthorizationV1,
  parseGoalContinuationSuccessorLineageV1,
  type GoalContinuationSuccessorAuthorizationV1,
  type GoalContinuationSuccessorLineageV1,
} from "./goalContinuationSuccessorV1.js";
import { parseOrphanGoalContinuationLineageV2, type OrphanGoalContinuationLineageV2 } from "./orphanGoalContinuationV2.js";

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
export const ENGINEERING_INTENT_VERSION_V2 = 2 as const;
export const ENGINEERING_INTENT_VERSION_V3 = 3 as const;

export const ENGINEERING_INTENT_SEMANTIC_CLASSES_V2 = GOAL_SEMANTIC_CLASSES_V2;
export type EngineeringIntentSemanticClassV2 = GoalSemanticClassV2;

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

/** A stable, typed semantic statement that can be materialized into GoalContractV2. */
export interface EngineeringIntentSemanticRequirementV2 {
  readonly semanticId: string;
  readonly statement: string;
  readonly semanticClass: EngineeringIntentSemanticClassV2;
  readonly closureBlocking: boolean;
}

/** UI identity is only a reference to an existing V2 semantic requirement. */
export type EngineeringIntentUiSemanticIdentityV2 = GoalUiSemanticIdentityV2;

/** Additive V2 payload. The V1 interface and exact parser remain unchanged. */
export interface EngineeringIntentV2 extends Omit<EngineeringIntent, "version"> {
  readonly version: typeof ENGINEERING_INTENT_VERSION_V2;
  readonly semanticRequirements: readonly EngineeringIntentSemanticRequirementV2[];
  readonly uiSemanticIdentities?: readonly EngineeringIntentUiSemanticIdentityV2[];
  readonly uiSourceSemanticBinding?: UiSourceSemanticBindingV1;
  /** An explicit criterion for the approved candidate integrity verifier. */
  readonly candidateIntegrityCriterionId?: string;
}

/** Cloud-authored, versioned child Intent bound to one exact predecessor terminal. */
export interface EngineeringIntentV3 extends Omit<EngineeringIntentV2, "version"> {
  readonly version: typeof ENGINEERING_INTENT_VERSION_V3;
  readonly successorExecutionV1: GoalContinuationSuccessorAuthorizationV1;
  readonly successorV1?: GoalContinuationSuccessorLineageV1;
  /** Separate, fail-closed lineage for a Supervisor-verified orphan disposition. */
  readonly orphanSuccessorV2?: OrphanGoalContinuationLineageV2;
}

export type EngineeringIntentPayload = EngineeringIntent | EngineeringIntentV2 | EngineeringIntentV3;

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
  readonly semanticRequirements?: readonly EngineeringIntentSemanticRequirementV2[];
  readonly uiSemanticIdentities?: readonly EngineeringIntentUiSemanticIdentityV2[];
  readonly uiSourceSemanticBinding?: UiSourceSemanticBindingV1;
  readonly candidateIntegrityCriterionId?: string;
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
  readonly semanticRequirements?: readonly EngineeringIntentSemanticRequirementV2[];
  readonly uiSemanticIdentities?: readonly EngineeringIntentUiSemanticIdentityV2[];
  readonly uiSourceSemanticBinding?: UiSourceSemanticBindingV1;
  readonly candidateIntegrityCriterionId?: string;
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
const INTENT_V2_KEYS = [...INTENT_KEYS, "semanticRequirements"] as const;
const INTENT_V2_OPTIONAL_KEYS = [...INTENT_OPTIONAL_KEYS, "uiSemanticIdentities", "uiSourceSemanticBinding", "candidateIntegrityCriterionId"] as const;
const INTENT_V3_KEYS = [...INTENT_V2_KEYS, "successorExecutionV1"] as const;
const INTENT_V3_OPTIONAL_KEYS = [...INTENT_V2_OPTIONAL_KEYS, "successorV1", "orphanSuccessorV2"] as const;
const SEMANTIC_REQUIREMENT_V2_KEYS = ["semanticId", "statement", "semanticClass", "closureBlocking"] as const;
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

function parseEngineeringIntentSemanticRequirementV2(value: unknown, index: number): EngineeringIntentSemanticRequirementV2 {
  const root = record(value, `semanticRequirements[${index}]`);
  exact(root, SEMANTIC_REQUIREMENT_V2_KEYS, `semanticRequirements[${index}]`);
  if (typeof root.semanticClass !== "string" || !(ENGINEERING_INTENT_SEMANTIC_CLASSES_V2 as readonly string[]).includes(root.semanticClass)) {
    throw new Error(`semanticRequirements[${index}].semanticClass is invalid`);
  }
  if (typeof root.closureBlocking !== "boolean") throw new Error(`semanticRequirements[${index}].closureBlocking must be boolean`);
  return {
    semanticId: id(root.semanticId, `semanticRequirements[${index}].semanticId`),
    statement: text(root.statement, `semanticRequirements[${index}].statement`),
    semanticClass: root.semanticClass as EngineeringIntentSemanticClassV2,
    closureBlocking: root.closureBlocking,
  };
}

function candidateIntegrityProjection(acceptance: readonly GoalAcceptanceCriterion[], criterionId: string) {
  const criterion = acceptance.find(value => value.criterionId === criterionId);
  if (!criterion?.required) throw new Error("candidateIntegrityCriterionId must select a required acceptance criterion");
  const claim: GoalAcceptanceClaim = {
    claimId: criterionId,
    proposition: criterion.description,
    scope: { kind: CANDIDATE_INTEGRITY_SCOPE_V1 },
    required: true,
    criticality: "REQUIRED",
    applicability: "APPLICABLE",
  };
  const obligation: GoalProofObligation = {
    obligationId: `${criterionId}:proof`,
    claimId: criterionId,
    acceptableEvidenceClasses: [CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1],
    freshnessRequirement: { required: true },
    independenceRequirement: { required: false },
    completenessRequirement: { required: true, kind: CANDIDATE_INTEGRITY_SCOPE_V1 },
  };
  admitCandidateIntegrityObligationV1(claim, obligation, criterion.verification);
  return { claim, obligation, binding: { obligationId: obligation.obligationId, verification: criterion.verification } };
}

export function parseEngineeringIntentV2(input: unknown): EngineeringIntentV2 {
  const root = record(input, "EngineeringIntentV2");
  exactWithOptional(root, INTENT_V2_KEYS, INTENT_V2_OPTIONAL_KEYS, "EngineeringIntentV2");
  if (root.kind !== ENGINEERING_INTENT_KIND || root.version !== ENGINEERING_INTENT_VERSION_V2) throw new Error("unsupported EngineeringIntent V2 version or kind");
  const rawRequirements = list(root.semanticRequirements, "semanticRequirements", 256);
  if (rawRequirements.length === 0) throw new Error("semanticRequirements must not be empty for EngineeringIntent V2");
  const semanticRequirements = rawRequirements.map(parseEngineeringIntentSemanticRequirementV2);
  assertUnique(semanticRequirements.map(item => item.semanticId), "semanticRequirements.semanticId");
  const uiSemanticIdentities = Object.prototype.hasOwnProperty.call(root, "uiSemanticIdentities")
    ? parseGoalUiSemanticIdentitiesV2(root.uiSemanticIdentities)
    : undefined;
  const uiSourceSemanticBinding = Object.prototype.hasOwnProperty.call(root, "uiSourceSemanticBinding")
    ? parseUiSourceSemanticBindingV1(root.uiSourceSemanticBinding)
    : undefined;
  if (uiSemanticIdentities) {
    const semanticIds = new Set(semanticRequirements.map(item => item.semanticId));
    for (const identity of uiSemanticIdentities) {
      if (!semanticIds.has(identity.semanticId)) throw new Error(`uiSemanticIdentities references unknown semanticId ${identity.semanticId}`);
    }
  }
  assertUiSourceSemanticBindingReferences(uiSourceSemanticBinding, uiSemanticIdentities);

  // Reuse the exact V1 common-field validation while leaving its public parser
  // and accepted V1 key set untouched.
  const common: Record<string, unknown> = { ...root, version: ENGINEERING_INTENT_VERSION };
  delete common.semanticRequirements;
  delete common.uiSemanticIdentities;
  delete common.uiSourceSemanticBinding;
  delete common.candidateIntegrityCriterionId;
  const base = parseEngineeringIntent(common);
  const candidateIntegrityCriterionId = Object.prototype.hasOwnProperty.call(root, "candidateIntegrityCriterionId")
    ? id(root.candidateIntegrityCriterionId, "candidateIntegrityCriterionId")
    : undefined;
  if (candidateIntegrityCriterionId !== undefined) candidateIntegrityProjection(base.acceptance, candidateIntegrityCriterionId);
  return {
    ...base,
    version: ENGINEERING_INTENT_VERSION_V2,
    semanticRequirements: semanticRequirements.sort((left, right) => left.semanticId < right.semanticId ? -1 : left.semanticId > right.semanticId ? 1 : 0),
    ...(uiSemanticIdentities === undefined ? {} : { uiSemanticIdentities }),
    ...(uiSourceSemanticBinding === undefined ? {} : { uiSourceSemanticBinding }),
    ...(candidateIntegrityCriterionId === undefined ? {} : { candidateIntegrityCriterionId }),
  };
}

/** V3 is reserved for Cloud-authored successor Intents and keeps V1/V2 exact. */
export function parseEngineeringIntentV3(input: unknown): EngineeringIntentV3 {
  const root = record(input, "EngineeringIntentV3");
  exactWithOptional(root, INTENT_V3_KEYS, INTENT_V3_OPTIONAL_KEYS, "EngineeringIntentV3");
  if (root.kind !== ENGINEERING_INTENT_KIND || root.version !== ENGINEERING_INTENT_VERSION_V3) throw new Error("unsupported EngineeringIntent V3 version or kind");
  const successorExecutionV1 = parseGoalContinuationSuccessorAuthorizationV1(root.successorExecutionV1);
  const hasSuccessorV1 = Object.prototype.hasOwnProperty.call(root, "successorV1");
  const hasOrphanSuccessorV2 = Object.prototype.hasOwnProperty.call(root, "orphanSuccessorV2");
  if (hasSuccessorV1 && hasOrphanSuccessorV2) throw new Error("an Engineering Intent cannot carry both V1 and orphan V2 successor lineage");
  const successorV1 = Object.prototype.hasOwnProperty.call(root, "successorV1")
    ? parseGoalContinuationSuccessorLineageV1(root.successorV1)
    : undefined;
  const orphanSuccessorV2 = Object.prototype.hasOwnProperty.call(root, "orphanSuccessorV2")
    ? parseOrphanGoalContinuationLineageV2(root.orphanSuccessorV2)
    : undefined;
  const common: Record<string, unknown> = { ...root, version: ENGINEERING_INTENT_VERSION_V2 };
  delete common.successorExecutionV1;
  delete common.successorV1;
  delete common.orphanSuccessorV2;
  const base = parseEngineeringIntentV2(common);
  if (successorV1) {
    if (successorV1.successorIntentId !== base.intentId) throw new Error("successor lineage does not bind this Engineering Intent");
    if (successorExecutionV1.mode !== "SAME_GOAL_BOUNDED"
      || goalContinuationSuccessorAuthorizationDigestV1(successorExecutionV1) !== successorV1.authorizationDigest) {
      throw new Error("successor lineage does not bind an enabled GoalVersion authorization");
    }
  }
  if (orphanSuccessorV2 && orphanSuccessorV2.successorIntentId !== base.intentId) {
    throw new Error("orphan successor lineage does not bind this Engineering Intent");
  }
  return {
    ...base,
    version: ENGINEERING_INTENT_VERSION_V3,
    successorExecutionV1,
    ...(successorV1 ? { successorV1 } : {}),
    ...(orphanSuccessorV2 ? { orphanSuccessorV2 } : {}),
  };
}

/** Explicit version dispatch; the V1 parser itself remains exact. */
export function parseEngineeringIntentByVersion(input: unknown): EngineeringIntentPayload {
  const root = record(input, "EngineeringIntent");
  if (root.version === ENGINEERING_INTENT_VERSION) return parseEngineeringIntent(input);
  if (root.version === ENGINEERING_INTENT_VERSION_V2) return parseEngineeringIntentV2(input);
  if (root.version === ENGINEERING_INTENT_VERSION_V3) return parseEngineeringIntentV3(input);
  throw new Error("unsupported EngineeringIntent version or kind");
}

/** Construct the deterministic child Intent shape from a Cloud-authored
 * lineage. This helper does not establish or grant the lineage authority. */
export function createGoalContinuationSuccessorIntentV3(
  rootIntentValue: EngineeringIntentPayload,
  lineageValue: unknown,
): EngineeringIntentV3 {
  if (rootIntentValue.version !== ENGINEERING_INTENT_VERSION_V3) throw new Error("successor creation requires a V3 root Intent");
  const rootIntent = parseEngineeringIntentV3(rootIntentValue);
  if (rootIntent.successorV1 || rootIntent.orphanSuccessorV2 || rootIntent.successorExecutionV1.mode !== "SAME_GOAL_BOUNDED") {
    throw new Error("root Intent has no eligible same-Goal continuation authorization");
  }
  const lineage = parseGoalContinuationSuccessorLineageV1(lineageValue);
  if (lineage.rootIntentId !== rootIntent.intentId
    || lineage.rootIntentRevisionId !== rootIntent.revisionIdentity.revisionId
    || lineage.rootIntentPayloadDigest !== engineeringIntentDigest(rootIntent)
    || lineage.authorizationDigest !== goalContinuationSuccessorAuthorizationDigestV1(rootIntent.successorExecutionV1)) {
    throw new Error("successor lineage does not match the approved root Intent");
  }
  const requestedPaths = [...new Set(lineage.dispatchPlan.flatMap(lane => lane.scope))].sort();
  if (requestedPaths.length === 0) throw new Error("successor dispatch plan has no authorized repository paths");
  return parseEngineeringIntentV3({
    ...rootIntent,
    intentId: lineage.successorIntentId,
    requestedPaths,
    revisionIdentity: {
      revisionId: `successor-revision-v1-${lineage.dispatchDigest}`,
      revisionNumber: 1,
      reason: "VERIFICATION_GAP",
    },
    successorV1: lineage,
  });
}

/** Creates a distinct tagged child; it never reinterprets V1 terminal lineage. */
export function createGoalContinuationOrphanSuccessorIntentV3(
  rootIntentValue: EngineeringIntentPayload,
  lineageValue: unknown,
): EngineeringIntentV3 {
  if (rootIntentValue.version !== ENGINEERING_INTENT_VERSION_V3) throw new Error("orphan successor creation requires a V3 root Intent");
  const rootIntent = parseEngineeringIntentV3(rootIntentValue);
  if (rootIntent.successorV1 || rootIntent.orphanSuccessorV2) throw new Error("orphan successor source must be an unbranched root Intent");
  const lineage = parseOrphanGoalContinuationLineageV2(lineageValue);
  if (lineage.rootIntentId !== rootIntent.intentId
    || lineage.rootIntentRevisionId !== rootIntent.revisionIdentity.revisionId
    || lineage.rootIntentPayloadDigest !== engineeringIntentDigest(rootIntent)) {
    throw new Error("orphan successor lineage does not match the exact root Intent revision");
  }
  const requestedPaths = [...new Set(lineage.dispatchPlan.flatMap(lane => lane.scope))].sort();
  if (requestedPaths.length === 0) throw new Error("orphan successor dispatch plan has no repository paths");
  return parseEngineeringIntentV3({
    ...rootIntent,
    intentId: lineage.successorIntentId,
    requestedPaths,
    revisionIdentity: {
      revisionId: `orphan-successor-revision-v2-${lineage.dispatchDigest}`,
      revisionNumber: 1,
      reason: "VERIFICATION_GAP",
    },
    orphanSuccessorV2: lineage,
  });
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

export function canonicalEngineeringIntent(value: EngineeringIntentPayload): string {
  if (value.version === ENGINEERING_INTENT_VERSION_V2) return canonicalJson(parseEngineeringIntentV2(value));
  if (value.version === ENGINEERING_INTENT_VERSION_V3) return canonicalJson(parseEngineeringIntentV3(value));
  return canonicalJson(value);
}

export function engineeringIntentDigest(value: EngineeringIntentPayload): string {
  return createHash("sha256").update(canonicalEngineeringIntent(value), "utf8").digest("hex");
}

export function isEngineeringIntentReady(value: EngineeringIntentPayload): boolean {
  return value.state === "INTENT_READY"
    && value.unresolvedMaterialDecisions.length === 0
    && value.engineeringQuestions.length === 0
    && value.acceptance.length > 0
    && value.acceptance.some(criterion => criterion.required);
}

export function validateEngineeringIntentRevision(previous: EngineeringIntentPayload, next: EngineeringIntentPayload): void {
  if (previous.intentId !== next.intentId) throw new Error("EngineeringIntent revisions must retain intentId");
  if (previous.version === ENGINEERING_INTENT_VERSION_V2 && next.version === ENGINEERING_INTENT_VERSION) {
    throw new Error("EngineeringIntent revisions cannot downgrade from V2 to V1");
  }
  if (previous.version === ENGINEERING_INTENT_VERSION_V3 && next.version !== ENGINEERING_INTENT_VERSION_V3) {
    throw new Error("EngineeringIntent revisions cannot downgrade from V3");
  }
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

export function projectEngineeringIntentForPm(intent: EngineeringIntentPayload): PmEngineeringIntentProjection {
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
    ...("semanticRequirements" in intent ? { semanticRequirements: intent.semanticRequirements } : {}),
    ...("uiSemanticIdentities" in intent ? { uiSemanticIdentities: intent.uiSemanticIdentities } : {}),
    ...("uiSourceSemanticBinding" in intent ? { uiSourceSemanticBinding: intent.uiSourceSemanticBinding } : {}),
    ...("candidateIntegrityCriterionId" in intent ? { candidateIntegrityCriterionId: intent.candidateIntegrityCriterionId } : {}),
    operatingContract: PM_OPERATING_CONTRACT,
    nextAction: nextAction(intent.state),
  };
}

export function projectEngineeringIntentForCodex(intent: EngineeringIntentPayload): CodexEngineeringIntentProjection {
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
    ...("semanticRequirements" in intent ? { semanticRequirements: intent.semanticRequirements } : {}),
    ...("uiSemanticIdentities" in intent ? { uiSemanticIdentities: intent.uiSemanticIdentities } : {}),
    ...("uiSourceSemanticBinding" in intent ? { uiSourceSemanticBinding: intent.uiSourceSemanticBinding } : {}),
    ...("candidateIntegrityCriterionId" in intent ? { candidateIntegrityCriterionId: intent.candidateIntegrityCriterionId } : {}),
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
export function engineeringIntentToGoalContractPayloadV2(intent: EngineeringIntentPayload): GoalContractPayloadV2 {
  if (!isEngineeringIntentReady(intent)) throw new Error("INTENT_READY is required before Goal conversion");
  const successorLineage = intent.version === ENGINEERING_INTENT_VERSION_V3 ? intent.successorV1 ?? intent.orphanSuccessorV2 : undefined;
  const contractIntentId = successorLineage?.rootIntentId ?? intent.intentId;
  const contractIntentRevisionId = successorLineage?.rootIntentRevisionId ?? intent.revisionIdentity.revisionId;
  const integrity = intent.version !== ENGINEERING_INTENT_VERSION && intent.candidateIntegrityCriterionId !== undefined
    ? candidateIntegrityProjection(intent.acceptance, intent.candidateIntegrityCriterionId)
    : undefined;
  const base = {
    objective: intent.desiredOutcome,
    acceptanceClaims: intent.acceptance.map((criterion) => integrity?.claim.claimId === criterion.criterionId ? integrity.claim : ({
      claimId: criterion.criterionId,
      proposition: criterion.description,
      scope: { criterionId: criterion.criterionId },
      required: criterion.required,
      criticality: criterion.required ? "REQUIRED" : "OPTIONAL",
      applicability: "APPLICABLE",
    })),
    proofObligations: intent.acceptance.map((criterion) => integrity?.obligation.claimId === criterion.criterionId ? integrity.obligation : ({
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
      intentId: contractIntentId,
      intentRevisionId: contractIntentRevisionId,
      ...(integrity ? { [GOAL_EXECUTABLE_VERIFIER_BINDINGS_V1_KEY]: { schemaVersion: 1, bindings: [integrity.binding] } } : {}),
      ...(intent.version === ENGINEERING_INTENT_VERSION_V3 ? { successorExecutionV1: intent.successorExecutionV1 } : {}),
    },
    realityRequirements: [intent.currentReality],
    capabilityRequirements: [intent.targetCapability],
    authorityRequirements: ["CLOUD_AUTHORITATIVE_GOAL_VERSION"],
    assumptions: intent.assumptions,
    uncertainties: [
      ...intent.engineeringQuestions.map((question) => question.question),
      ...intent.unresolvedMaterialDecisions.map((decision) => decision.question),
    ],
  };
  if (intent.version === ENGINEERING_INTENT_VERSION) {
    return parseGoalContractV2Payload({ ...base, invariants: [], forbiddenEffects: [] });
  }

  const semanticRequirements = intent.semanticRequirements;
  const semanticClaims = semanticRequirements.filter((item) => item.closureBlocking).map((item) => ({
    claimId: `semantic:${item.semanticId}`,
    proposition: item.statement,
    scope: { semanticId: item.semanticId, semanticClass: item.semanticClass },
    required: true,
    criticality: "REQUIRED",
    applicability: "APPLICABLE",
  }));
  const semanticObligations = semanticRequirements.filter((item) => item.closureBlocking).map((item) => ({
    obligationId: `semantic:${item.semanticId}:proof`,
    claimId: `semantic:${item.semanticId}`,
    acceptableEvidenceClasses: ["VERIFICATION", "TEST", "ARTIFACT"],
    freshnessRequirement: "REQUIRED",
    independenceRequirement: "REQUIRED",
    completenessRequirement: "REQUIRED",
  }));
  const semanticsByClass = (semanticClass: EngineeringIntentSemanticClassV2): string[] =>
    semanticRequirements.filter((item) => item.semanticClass === semanticClass).map((item) => item.statement);

  return parseGoalContractV2Payload({
    ...base,
    acceptanceClaims: [...base.acceptanceClaims, ...semanticClaims],
    proofObligations: [...base.proofObligations, ...semanticObligations],
    verificationPolicy: { ...base.verificationPolicy, engineeringIntentVersion: ENGINEERING_INTENT_VERSION_V2 },
    invariants: semanticsByClass("INVARIANT"),
    forbiddenEffects: semanticsByClass("FORBIDDEN_EFFECT"),
    realityRequirements: [...base.realityRequirements, ...semanticsByClass("REALITY_REQUIREMENT")],
    capabilityRequirements: [...base.capabilityRequirements, ...semanticsByClass("CAPABILITY_REQUIREMENT")],
    authorityRequirements: [...base.authorityRequirements, ...semanticsByClass("AUTHORITY_REQUIREMENT")],
    assumptions: [...(base.assumptions ?? []), ...semanticsByClass("ASSUMPTION")],
    uncertainties: [...(base.uncertainties ?? []), ...semanticsByClass("UNCERTAINTY")],
    semanticDeclarations: semanticRequirements.map((item) => ({ ...item })),
    ...(intent.uiSemanticIdentities === undefined ? {} : { uiSemanticIdentities: intent.uiSemanticIdentities }),
    ...(intent.uiSourceSemanticBinding === undefined ? {} : { uiSourceSemanticBinding: intent.uiSourceSemanticBinding }),
  });
}

export function buildEngineeringReadonlyConsultRequest(
  intent: EngineeringIntentPayload,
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
