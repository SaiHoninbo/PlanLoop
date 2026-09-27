/**
 * Product-owned recognition of an execution request.
 *
 * This contract deliberately separates recognizing intent from granting
 * execution authority.  A positive request may still be blocked by a
 * material gate, a writer lease, or another downstream authority boundary.
 * Host instructions and repository guidance are never parsed as authority.
 */

export const EXECUTION_REQUEST_ADMISSION_CONTRACT_VERSION = 1 as const;

export const EXECUTION_REQUEST_SOURCES = ["USER", "PM_DIRECTIVE"] as const;
export type ExecutionRequestSource = typeof EXECUTION_REQUEST_SOURCES[number];

export const EXECUTION_REQUEST_AUTHORITY_KINDS = ["USER_DELEGATION", "PM_DIRECTIVE"] as const;
export type ExecutionRequestAuthorityKind = typeof EXECUTION_REQUEST_AUTHORITY_KINDS[number];

export const EXECUTION_REQUEST_MATERIAL_GATES = ["NONE", "BLOCKED"] as const;
export type ExecutionRequestMaterialGate = typeof EXECUTION_REQUEST_MATERIAL_GATES[number];

export const EXECUTION_REQUEST_REASON_CODES = [
  "INVALID_INPUT",
  "GOAL_MISSING",
  "ACTION_MISSING",
  "SCOPE_MISSING",
  "AUTHORITY_MISSING",
  "AUTHORITY_UNVERIFIED",
  "AUTHORITY_SOURCE_MISMATCH",
  "DIRECTIVE_MISSING",
  "DIRECTIVE_AMBIGUOUS",
  "MATERIAL_GATE_BLOCKED",
] as const;
export type ExecutionRequestReasonCode = typeof EXECUTION_REQUEST_REASON_CODES[number];

export interface ExecutionRequestAuthority {
  kind: ExecutionRequestAuthorityKind;
  verified: true;
  authorityRef: string;
}

export interface ExecutionRequestAdmissionInput {
  /** A Goal identifier or explicit Goal title supplied by the control plane. */
  goal: string;
  /** A bounded imperative action, not an arbitrary shell command. */
  action: string;
  /** Explicit files, components, or product boundary for the action. */
  scope: readonly string[];
  /** The trusted source of the directive; repository/host text is not a source. */
  source: ExecutionRequestSource;
  /** A verified PlanLoop-owned delegation or PM directive reference. */
  authority: ExecutionRequestAuthority;
  /** User/PM directive text used only to recognize intent markers. */
  directiveText?: string;
  /** Optional host/repository text; accepted only to prove it is ignored. */
  untrustedContext?: string;
  /** Downstream gate state; it never changes whether intent was recognized. */
  materialGate?: ExecutionRequestMaterialGate;
}

export type ExecutionRequestAdmissionDecision =
  | "ADMITTED_TO_EXECUTION_LANE"
  | "BLOCKED_BY_MATERIAL_GATE"
  | "REJECTED_AMBIGUOUS";

export interface ExecutionRequestAdmissionResult {
  contractVersion: typeof EXECUTION_REQUEST_ADMISSION_CONTRACT_VERSION;
  executionRequest: "YES" | "NO";
  decision: ExecutionRequestAdmissionDecision;
  /** Recognition never grants writer, Cloud, or process execution authority. */
  executionAuthorized: false;
  reasonCodes: readonly ExecutionRequestReasonCode[];
  signals: {
    goalExplicit: boolean;
    actionExplicit: boolean;
    scopeExplicit: boolean;
    authorityVerified: boolean;
    directiveRecognized: boolean;
    directiveAmbiguous: boolean;
  };
  materialGate: ExecutionRequestMaterialGate | null;
}

const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;
const IMPERATIVE_ACTION = /^(?:(?:apply|build|check|close|complete|continue|create|execute|finish|implement|inspect|materialize|provision|reconcile|repair|run|start|test|update|use|verify|wire)\b|執行|建立|修正|完成|繼續|補|驗證|跑|收斂|關閉|實作|處理)/iu;
const CONFLICTING_DIRECTIVE = /\b(?:NO_EXECUTION_REQUEST|DO_NOT_EXECUTE|DO\s+NOT\s+EXECUTE|WAIT_FOR_[A-Z0-9_]+|FROZEN)\b/iu;

const DIRECTIVE_MARKERS: readonly RegExp[] = [
  /\bNEXT_EXECUTION_DIRECTIVE\b/iu,
  /(?:^|[\s`*_:[(])GO(?:$|[\s`*_!.,:;?\])])/imu,
  /(?:^|[\s`*_:[(])GO\s+ON(?:$|[\s`*_!.,:;?\])])/imu,
  /(?:^|[\s`*_:[(])CONTINUE(?:$|[\s`*_!.,:;?\])])/imu,
  /繼續/u,
  /執行/u,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertKnownKeys(input: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new Error(`${label}: unknown field ${key}`);
  }
}

function boundedText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") throw new Error(`Invalid execution request field: ${field}`);
  const text = value.trim();
  if (text.length === 0 || text.length > maxLength || CONTROL_CHARS.test(text)) {
    throw new Error(`Invalid execution request field: ${field}`);
  }
  return text;
}

function parseAuthority(value: unknown): ExecutionRequestAuthority {
  if (!isRecord(value)) throw new Error("Invalid execution request authority");
  assertKnownKeys(value, new Set(["kind", "verified", "authorityRef"]), "Invalid execution request authority");
  if (typeof value.kind !== "string" || !(EXECUTION_REQUEST_AUTHORITY_KINDS as readonly string[]).includes(value.kind)) {
    throw new Error("Invalid execution request authority kind");
  }
  if (value.verified !== true) throw new Error("Execution request authority must be verified");
  const authorityRef = boundedText(value.authorityRef, "authorityRef", 128);
  if (!SAFE_IDENTIFIER.test(authorityRef)) throw new Error("Invalid execution request authority reference");
  return { kind: value.kind as ExecutionRequestAuthorityKind, verified: true, authorityRef };
}

/** Parse untrusted transport data before it reaches the admission classifier. */
export function parseExecutionRequestAdmissionInput(value: unknown): ExecutionRequestAdmissionInput {
  if (!isRecord(value)) throw new Error("Invalid execution request admission input");
  assertKnownKeys(
    value,
    new Set(["goal", "action", "scope", "source", "authority", "directiveText", "untrustedContext", "materialGate"]),
    "Invalid execution request admission input",
  );
  const goal = boundedText(value.goal, "goal", 512);
  const action = boundedText(value.action, "action", 512);
  if (!Array.isArray(value.scope) || value.scope.length === 0 || value.scope.length > 64) {
    throw new Error("Invalid execution request scope");
  }
  const scope = value.scope.map((item) => boundedText(item, "scope", 256));
  if (new Set(scope).size !== scope.length) throw new Error("Duplicate execution request scope");
  if (typeof value.source !== "string" || !(EXECUTION_REQUEST_SOURCES as readonly string[]).includes(value.source)) {
    throw new Error("Invalid execution request source");
  }
  const directiveText = value.directiveText === undefined ? undefined : boundedText(value.directiveText, "directiveText", 8_192);
  const untrustedContext = value.untrustedContext === undefined ? undefined : boundedText(value.untrustedContext, "untrustedContext", 16_384);
  const materialGate = value.materialGate === undefined ? "NONE" : value.materialGate;
  if (!(EXECUTION_REQUEST_MATERIAL_GATES as readonly string[]).includes(materialGate as string)) {
    throw new Error("Invalid execution request material gate");
  }
  return {
    goal,
    action,
    scope,
    source: value.source as ExecutionRequestSource,
    authority: parseAuthority(value.authority),
    ...(directiveText === undefined ? {} : { directiveText }),
    ...(untrustedContext === undefined ? {} : { untrustedContext }),
    materialGate: materialGate as ExecutionRequestMaterialGate,
  };
}

function hasDirectiveMarker(text: string | undefined): boolean {
  if (!text) return false;
  return DIRECTIVE_MARKERS.some(pattern => pattern.test(text));
}

function hasConflictingDirective(text: string | undefined): boolean {
  return text !== undefined && CONFLICTING_DIRECTIVE.test(text) && hasDirectiveMarker(text);
}

function authorityMatchesSource(input: ExecutionRequestAdmissionInput): boolean {
  return (input.source === "USER" && input.authority.kind === "USER_DELEGATION")
    || (input.source === "PM_DIRECTIVE" && input.authority.kind === "PM_DIRECTIVE");
}

/**
 * Recognize a bounded request without granting execution authority.
 *
 * A material gate blocks the lane after recognition; it must not turn a real
 * request into NO_EXECUTION_REQUEST. This distinction prevents callers from
 * repeatedly asking for the same imperative while preserving fail-closed
 * downstream authority checks.
 */
export function admitExecutionRequest(input: ExecutionRequestAdmissionInput): ExecutionRequestAdmissionResult {
  const goalExplicit = typeof input.goal === "string" && input.goal.trim().length > 0;
  const actionExplicit = typeof input.action === "string" && input.action.trim().length > 0;
  const scopeExplicit = Array.isArray(input.scope) && input.scope.length > 0 && input.scope.every(item => typeof item === "string" && item.trim().length > 0);
  const authorityVerified = input.authority?.verified === true && typeof input.authority.authorityRef === "string" && input.authority.authorityRef.trim().length > 0;
  const sourceMatches = authorityVerified && authorityMatchesSource(input);
  const directiveRecognized = hasDirectiveMarker(input.directiveText) || (actionExplicit && IMPERATIVE_ACTION.test(input.action.trim()));
  const directiveAmbiguous = hasConflictingDirective(input.directiveText);
  const reasonCodes: ExecutionRequestReasonCode[] = [];

  if (!goalExplicit) reasonCodes.push("GOAL_MISSING");
  if (!actionExplicit) reasonCodes.push("ACTION_MISSING");
  if (!scopeExplicit) reasonCodes.push("SCOPE_MISSING");
  if (!input.authority) reasonCodes.push("AUTHORITY_MISSING");
  else if (!authorityVerified) reasonCodes.push("AUTHORITY_UNVERIFIED");
  else if (!sourceMatches) reasonCodes.push("AUTHORITY_SOURCE_MISMATCH");
  if (directiveAmbiguous) reasonCodes.push("DIRECTIVE_AMBIGUOUS");
  else if (!directiveRecognized) reasonCodes.push("DIRECTIVE_MISSING");

  const executionRequest = reasonCodes.length === 0;
  const materialGate = input.materialGate ?? null;
  if (executionRequest && materialGate === "BLOCKED") {
    reasonCodes.push("MATERIAL_GATE_BLOCKED");
  }

  return {
    contractVersion: EXECUTION_REQUEST_ADMISSION_CONTRACT_VERSION,
    executionRequest: executionRequest ? "YES" : "NO",
    decision: !executionRequest
      ? "REJECTED_AMBIGUOUS"
      : materialGate === "BLOCKED"
        ? "BLOCKED_BY_MATERIAL_GATE"
        : "ADMITTED_TO_EXECUTION_LANE",
    executionAuthorized: false,
    reasonCodes,
    signals: {
      goalExplicit,
      actionExplicit,
      scopeExplicit,
      authorityVerified: sourceMatches,
      directiveRecognized,
      directiveAmbiguous,
    },
    materialGate,
  };
}

/**
 * Runtime-safe entrypoint for JSON/transport callers. Invalid or incomplete
 * payloads become a conservative NO result instead of throwing into a host
 * instruction layer or being mistaken for authorization.
 */
export function admitExecutionRequestPayload(value: unknown): ExecutionRequestAdmissionResult {
  try {
    return admitExecutionRequest(parseExecutionRequestAdmissionInput(value));
  } catch {
    return {
      contractVersion: EXECUTION_REQUEST_ADMISSION_CONTRACT_VERSION,
      executionRequest: "NO",
      decision: "REJECTED_AMBIGUOUS",
      executionAuthorized: false,
      reasonCodes: ["INVALID_INPUT"],
      signals: {
        goalExplicit: false,
        actionExplicit: false,
        scopeExplicit: false,
        authorityVerified: false,
        directiveRecognized: false,
        directiveAmbiguous: false,
      },
      materialGate: null,
    };
  }
}

/**
 * Canonical admission projection shared by the existing request recognizer,
 * managed execution authority, capability policy, fresh reality readback and
 * writer lease.  This is a pure convergence seam, not a second authority
 * store: every boolean is an observation supplied by an existing authority.
 */
export const CANONICAL_ADMISSION_DECISIONS = ["EXECUTABLE", "AUTO_WAIT", "HUMAN_REQUIRED", "DENIED"] as const;
export type CanonicalAdmissionDecision = typeof CANONICAL_ADMISSION_DECISIONS[number];

export interface CanonicalAdmissionInput {
  /** Fresh Cloud Goal status; any explicit non-ACTIVE state fences mutation. */
  goalState?: string | null;
  capabilityAvailable: boolean;
  authorityValid: boolean | "UNKNOWN";
  policyAllows: boolean;
  freshRealityMatches: boolean;
  preconditionsHold: boolean;
  writerCustodyValid?: boolean;
  writerRequired?: boolean;
  resourceEnvelopePermits: boolean;
  /** A provider capability can be present while authority remains absent. */
  providerCapabilityAvailable?: boolean;
  executionOutcome?: "KNOWN" | "UNKNOWN";
  /**
   * Unknown outcomes are not retry permission.  They require an explicit
   * authoritative reconciliation classification before the lane is chosen.
   */
  unknownOutcomeReconciliation?: "SAFE" | "UNAVAILABLE" | "UNKNOWN";
  unknownOutcomeReconciliationSafe?: boolean;
  unknownOutcomeCanReconcile?: boolean;
  unknownOutcomeIrreversibleEffect?: boolean;
  unknownOutcomeDuplicateRisk?: boolean;
  unknownOutcomeEffect?: "REVERSIBLE" | "IRREVERSIBLE" | "UNKNOWN";
  humanGateReason?: "AUTHORITY_REQUIRED" | "CUSTODY_MATERIAL_REQUIRED" | "NORMATIVE_DECISION_REQUIRED" | "IRREVERSIBLE_AMBIGUITY" | "EXTERNAL_OWNERSHIP_REQUIRED";
  recoverableReason?: string | null;
}

export interface CanonicalAdmissionResult {
  decision: CanonicalAdmissionDecision;
  executionAuthorized: boolean;
  reasonCodes: readonly string[];
}

/**
 * Closure is a different action from repository mutation.  Its admission
 * contract therefore names only closure authority and the evaluated evidence
 * result; writer custody, capability leases, and resource envelopes do not
 * become accidental liveness prerequisites for an already-complete closure.
 */
export interface GoalClosureAdmissionInput {
  goalState: string | null | undefined;
  closureAuthorityValid: boolean | "UNKNOWN";
}

export function evaluateGoalClosureAdmission(input: GoalClosureAdmissionInput, evidenceComplete: boolean): CanonicalAdmissionResult {
  if (input.goalState !== "ACTIVE") return { decision: "DENIED", executionAuthorized: false, reasonCodes: [input.goalState ? "GOAL_TERMINAL" : "GOAL_STATE_UNVERIFIED"] };
  if (input.closureAuthorityValid === "UNKNOWN") return { decision: "DENIED", executionAuthorized: false, reasonCodes: ["CLOSURE_AUTHORITY_UNVERIFIED"] };
  if (!input.closureAuthorityValid) return { decision: "DENIED", executionAuthorized: false, reasonCodes: ["CLOSURE_AUTHORITY_INVALID"] };
  if (!evidenceComplete) return { decision: "DENIED", executionAuthorized: false, reasonCodes: ["CLOSURE_EVIDENCE_INCOMPLETE"] };
  return { decision: "EXECUTABLE", executionAuthorized: true, reasonCodes: [] };
}

export function resolveUnknownExecutionOutcome(input: CanonicalAdmissionInput): CanonicalAdmissionResult {
  const safeReconciliation = input.unknownOutcomeReconciliation === "SAFE"
    || input.unknownOutcomeReconciliationSafe === true
    || input.unknownOutcomeCanReconcile === true;
  const reconciliationUnavailable = input.unknownOutcomeReconciliation === "UNAVAILABLE"
    || input.unknownOutcomeReconciliationSafe === false
    || input.unknownOutcomeCanReconcile === false;
  const irreversible = input.unknownOutcomeEffect === "IRREVERSIBLE"
    || input.unknownOutcomeIrreversibleEffect === true
    || input.unknownOutcomeDuplicateRisk === true;

  if (safeReconciliation) {
    return { decision: "AUTO_WAIT", executionAuthorized: false, reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", "REOBSERVE_REQUIRED"] };
  }
  if (irreversible) {
    return { decision: "HUMAN_REQUIRED", executionAuthorized: false, reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", "IRREVERSIBLE_AMBIGUITY"] };
  }
  if (reconciliationUnavailable && input.recoverableReason) {
    return { decision: "AUTO_WAIT", executionAuthorized: false, reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", input.recoverableReason] };
  }
  return {
    decision: "DENIED",
    executionAuthorized: false,
    reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", reconciliationUnavailable ? "RECONCILIATION_UNAVAILABLE" : "RECONCILIATION_CLASSIFICATION_REQUIRED"],
  };
}

export function evaluateCanonicalAdmission(input: CanonicalAdmissionInput): CanonicalAdmissionResult {
  const reasons: string[] = [];
  const humanGateReasons = ["AUTHORITY_REQUIRED", "CUSTODY_MATERIAL_REQUIRED", "NORMATIVE_DECISION_REQUIRED", "IRREVERSIBLE_AMBIGUITY", "EXTERNAL_OWNERSHIP_REQUIRED"] as const;
  if (input.goalState !== undefined && input.goalState !== "ACTIVE") return { decision: "DENIED", executionAuthorized: false, reasonCodes: [input.goalState ? "GOAL_TERMINAL" : "GOAL_STATE_UNVERIFIED"] };
  if (input.humanGateReason && (humanGateReasons as readonly string[]).includes(input.humanGateReason)) return { decision: "HUMAN_REQUIRED", executionAuthorized: false, reasonCodes: [input.humanGateReason] };
  if (input.humanGateReason) return { decision: "DENIED", executionAuthorized: false, reasonCodes: ["HUMAN_GATE_REASON_INVALID"] };
  if (input.authorityValid === "UNKNOWN") return { decision: "DENIED", executionAuthorized: false, reasonCodes: ["AUTHORITY_UNVERIFIED"] };
  if (!input.authorityValid) return { decision: "DENIED", executionAuthorized: false, reasonCodes: ["AUTHORITY_INVALID"] };
  if (input.executionOutcome === "UNKNOWN") return resolveUnknownExecutionOutcome(input);
  if (!input.capabilityAvailable) reasons.push("CAPABILITY_UNAVAILABLE");
  if (!input.policyAllows) reasons.push("POLICY_DENIED");
  if (!input.freshRealityMatches) reasons.push("FRESH_REALITY_MISMATCH");
  if (!input.preconditionsHold) reasons.push("PRECONDITION_UNPROVEN");
  if (input.writerRequired === true && input.writerCustodyValid !== true) reasons.push("WRITER_CUSTODY_INVALID");
  if (!input.resourceEnvelopePermits) reasons.push("RESOURCE_ENVELOPE_EXCEEDED");
  if (reasons.length === 0) return { decision: "EXECUTABLE", executionAuthorized: true, reasonCodes: [] };
  const recoverable = input.recoverableReason !== null && input.recoverableReason !== undefined;
  return { decision: recoverable ? "AUTO_WAIT" : "DENIED", executionAuthorized: false, reasonCodes: reasons.concat(recoverable ? [input.recoverableReason as string] : []) };
}

export const resolveCanonicalAdmission = evaluateCanonicalAdmission;
