import { createHash } from "node:crypto";

/** G2's immutable vocabulary.  These values are part of the remote contract. */
export const GOAL_VERSION_STATUSES = ["DRAFT", "ACTIVE", "SUPERSEDED", "ARCHIVED"] as const;
export const EXECUTION_RUN_STATUSES = ["CREATED", "RUNNING", "CLOSED", "BLOCKED", "STALE"] as const;
export const COMPLETION_DECISION_STATUSES = ["COMPLETE", "CRITERIA_UNSATISFIED", "RETRYABLE", "PLAN_INVALIDATED", "BLOCKED"] as const;
export const COMPLETION_ATTEMPT_RESULTS = [...COMPLETION_DECISION_STATUSES, "STALE_EVALUATION"] as const;
export const EVIDENCE_VERIFICATION_STATUSES = ["UNVERIFIED", "VERIFIED", "REJECTED"] as const;

export type GoalVersionStatus = (typeof GOAL_VERSION_STATUSES)[number];
export type ExecutionRunStatus = (typeof EXECUTION_RUN_STATUSES)[number];
export type CompletionDecisionStatus = (typeof COMPLETION_DECISION_STATUSES)[number];
export type CompletionAttemptResult = (typeof COMPLETION_ATTEMPT_RESULTS)[number];
export type EvidenceVerificationStatus = (typeof EVIDENCE_VERIFICATION_STATUSES)[number];
export type PrincipalKind = "HUMAN_PRINCIPAL" | "WEB_GPT" | "UI_EXECUTOR" | "DELEGATED_AGENT";
export type AuditChannel = "WEB_UI" | "CODEX" | "MCP" | "EVENT_BRIDGE" | "LOCAL_RUNTIME";

export interface AuditPrincipal {
  kind: PrincipalKind;
  principalId: string;
  executorId?: string | null;
  delegatedByUserId?: string | null;
  channel: AuditChannel;
}
export interface ProviderIdentity {
  providerIdentityId: string;
  providerId: string;
  subject: string;
  issuer: string;
  audience: string;
  workspaceId: string;
  principalKind: PrincipalKind;
  status: "ACTIVE" | "REVOKED";
}
export interface AcceptanceCriterionVerification {
  verifierId: string;
  verifierVersion: string;
  verifierPolicyVersion: string;
  typedParameters: Record<string, unknown>;
  expectedResult: unknown;
}
export interface AcceptanceCriterion {
  criterionId: string;
  description: string;
  required: boolean;
  verification: AcceptanceCriterionVerification;
}
export interface GoalVersion {
  goalVersionId: string;
  goalId: string;
  goalVersion: number;
  objective: string;
  acceptanceCriteria: readonly AcceptanceCriterion[];
  constraints: readonly string[];
  nonGoals: readonly string[];
  stopConditions: readonly string[];
  verificationPolicy: Record<string, unknown>;
  status: GoalVersionStatus;
  contentDigest: string;
  createdByUserId: string;
  createdAt: string;
}
export interface GoalBinding {
  bindingId: string;
  workspaceId: string;
  sessionId: string;
  goalId: string;
  goalVersionId: string;
  goalVersion: number;
  legacyActiveGoalRef: string;
  authorityRevision: number;
  boundAt: string;
  boundByUserId: string;
}
export interface RepositoryBinding { repositoryBindingId: string; repoId: string; }
export interface PlanVersion {
  planId: string;
  goalId: string;
  goalVersionId: string;
  goalVersion: number;
  planVersion: number;
  repositoryBindings: readonly RepositoryBinding[];
  tracks: readonly unknown[];
  slices: readonly unknown[];
  dependencyGraph: readonly unknown[];
  verificationMap: Record<string, unknown>;
}
export interface ExecutionRun {
  executionRunId: string;
  sessionId: string;
  goalVersionId: string;
  planVersionId: string;
  repositoryBindingId: string;
  authorityRevision: number;
  status: ExecutionRunStatus;
  createdAt: string;
  startedAt: string | null;
  closedAt: string | null;
  parentExecutionRunId: string | null;
  repairReason: string | null;
}
export interface EvidenceArtifactRef { artifactId: string; artifactType: string; artifactDigest: string; }
export interface EvidenceEnvelope {
  schemaVersion: 1;
  evidenceId: string;
  workspaceId: string;
  sessionId: string;
  goalVersionId: string;
  planVersionId: string;
  executionRunId: string;
  repositoryBindingId: string;
  criterionId: string;
  subjectDigest: string;
  producedAt: string;
  receivedAt: string;
  verifiedAt: string | null;
  expiresAt: string;
  verifierId: string;
  verifierVersion: string;
  verifierPolicyVersion: string;
  evidenceType: string;
  payloadDigest: string;
  artifactRefs: readonly EvidenceArtifactRef[];
  authorityRevision: number;
  idempotencyKey: string;
  verificationStatus: EvidenceVerificationStatus;
}
export interface VerifierRegistryEntry {
  verifierId: string;
  verifierVersion: string;
  verifierDigest: string;
  runnerIdentity: string;
  parameterSchema: Record<string, unknown>;
  workingDirectoryPolicy: string;
  filesystemScope: readonly string[];
  networkScope: readonly string[];
  timeoutMs: number;
  acceptedExitCodes: readonly number[];
  outputJsonSchema: Record<string, unknown>;
  status: "ACTIVE" | "RETIRED";
  freshnessMs: number;
  verifierPolicyVersion?: string;
}
export interface CriterionEvaluation {
  criterionEvaluationId: string;
  goalVersionId: string;
  planVersionId: string;
  criterionId: string;
  state: "NOT_EVALUATED" | "PASS" | "FAIL" | "BLOCKED" | "NOT_APPLICABLE";
  evidenceIds: readonly string[];
  evaluationInputDigest: string;
  evaluatedAt: string;
}
export interface GoalRuntimeProjection {
  goalId: string;
  revision: number;
  currentDecision: CompletionDecisionStatus | null;
  lastEvaluatedAt: string | null;
  activePlanVersionId: string | null;
  terminal: boolean;
}
export interface PlanRuntimeProjection {
  planVersionId: string;
  revision: number;
  status: "DRAFT" | "ACTIVE" | "COMPLETED" | "INVALIDATED" | "SUPERSEDED" | "ARCHIVED";
  currentSliceId: string | null;
  lastDecisionId: string | null;
  lastEvaluatedAt: string | null;
}
export interface GoalCompletionDecision {
  decisionId: string;
  goalId: string;
  goalVersionId: string;
  planVersionId: string;
  status: CompletionDecisionStatus;
  createdAt: string;
  terminal: boolean;
  completionAttemptId: string;
}
export interface CompletionAttempt {
  attemptId: string;
  workspaceId: string;
  completionRequestId: string;
  goalVersionId?: string;
  planVersionId?: string;
  evaluationInputDigest: string;
  result: CompletionAttemptResult;
  decisionId: string | null;
  createdAt: string;
}
export interface PMDecisionCommand {
  command: "REQUEST_COMPLETION_EVALUATION";
  completionRequestId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  planVersionId: string;
  goalBindingId: string;
  expectedGoalProjectionRevision: number;
  expectedPlanProjectionRevision: number;
  expectedAuthorityRevision: number;
  evaluationInputDigest: string;
  actor: AuditPrincipal;
}
export interface DeltaEvidenceHandoff {
  handoffId: string;
  goalVersionId: string;
  fromExecutionRunId: string;
  toExecutionRunId: string;
  addedEvidenceIds: readonly string[];
  supersededEvidenceIds: readonly string[];
  digest: string;
  createdAt: string;
}
export interface LegacyEvidenceCandidate {
  classification: "LEGACY_EVIDENCE_CANDIDATE";
  sourceId: string;
  automaticCriterionPass: false;
  manualLinkRequired: true;
  strictAdapterRequired: true;
  freshVerificationRequired: true;
}

type RecordValue = Record<string, unknown>;
const isRecord = (value: unknown): value is RecordValue => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const requiredString = (value: unknown, field: string): string => { if (typeof value !== "string" || value.trim() === "") throw new Error(`Invalid ${field}`); return value; };
const requiredInteger = (value: unknown, field: string, minimum = 1): number => { if (typeof value !== "number" || !Number.isInteger(value) || value < minimum) throw new Error(`Invalid ${field}`); return value; };
const iso = (value: unknown, field: string): string => { const text = requiredString(value, field); if (!Number.isFinite(Date.parse(text))) throw new Error(`Invalid ${field}`); return text; };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const strictKeys = (value: RecordValue, keys: readonly string[], label: string): void => { if (Object.keys(value).some((key) => !keys.includes(key))) throw new Error(`Invalid ${label} shape`); };

function canonicalize(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (!isRecord(value)) throw new Error("Cannot canonicalize value");
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(",")}}`;
}
export function canonicalJson(value: unknown): string { return canonicalize(value); }
export function sha256Digest(value: unknown): string { return createHash("sha256").update(canonicalize(value), "utf8").digest("hex"); }
export function computeGoalVersionContentDigest(value: Omit<GoalVersion, "contentDigest">): string {
  return sha256Digest({ goalId: value.goalId, goalVersion: value.goalVersion, objective: value.objective, acceptanceCriteria: value.acceptanceCriteria, constraints: value.constraints, nonGoals: value.nonGoals, stopConditions: value.stopConditions, verificationPolicy: value.verificationPolicy });
}
export function computeEvidencePayloadDigest(payload: unknown, artifactRefs: readonly EvidenceArtifactRef[] = []): string { return sha256Digest({ payload, artifactRefs }); }
export function computeEvaluationInputDigest(input: { goalVersionId: string; planVersionId: string; goalBindingId: string; criterionEvaluations: readonly CriterionEvaluation[]; evidence: readonly Pick<EvidenceEnvelope, "evidenceId" | "payloadDigest">[]; constraintResults: readonly unknown[]; verifierPolicyVersions: readonly string[]; }): string {
  return sha256Digest({ ...input, criterionEvaluations: [...input.criterionEvaluations].sort((a, b) => a.criterionEvaluationId.localeCompare(b.criterionEvaluationId)), evidence: [...input.evidence].sort((a, b) => a.evidenceId.localeCompare(b.evidenceId)), verifierPolicyVersions: [...input.verifierPolicyVersions].sort() });
}

export function parseGoalVersion(input: unknown): GoalVersion {
  if (!isRecord(input)) throw new Error("Invalid GoalVersion");
  strictKeys(input, ["goalVersionId", "goalId", "goalVersion", "objective", "acceptanceCriteria", "constraints", "nonGoals", "stopConditions", "verificationPolicy", "status", "contentDigest", "createdByUserId", "createdAt"], "GoalVersion");
  if (!Array.isArray(input.acceptanceCriteria)) throw new Error("Invalid acceptanceCriteria");
  const acceptanceCriteria = input.acceptanceCriteria.map((raw) => {
    if (!isRecord(raw)) throw new Error("Invalid acceptance criterion");
    strictKeys(raw, ["criterionId", "description", "required", "verification"], "acceptance criterion");
    if (typeof raw.required !== "boolean" || !isRecord(raw.verification)) throw new Error("Invalid acceptance criterion");
    strictKeys(raw.verification, ["verifierId", "verifierVersion", "verifierPolicyVersion", "typedParameters", "expectedResult"], "criterion verification");
    if (raw.verification.expectedResult === undefined || !isRecord(raw.verification.typedParameters)) throw new Error("Invalid criterion verification");
    return { criterionId: requiredString(raw.criterionId, "criterionId"), description: requiredString(raw.description, "description"), required: raw.required, verification: { verifierId: requiredString(raw.verification.verifierId, "verifierId"), verifierVersion: requiredString(raw.verification.verifierVersion, "verifierVersion"), verifierPolicyVersion: requiredString(raw.verification.verifierPolicyVersion, "verifierPolicyVersion"), typedParameters: clone(raw.verification.typedParameters), expectedResult: clone(raw.verification.expectedResult) } };
  });
  if (new Set(acceptanceCriteria.map((criterion) => criterion.criterionId)).size !== acceptanceCriteria.length) throw new Error("Duplicate acceptance criterion");
  const strings = (field: string): string[] => Array.isArray(input[field]) && input[field].every((v) => typeof v === "string") ? [...input[field] as string[]] : (() => { throw new Error(`Invalid ${field}`); })();
  const status = GOAL_VERSION_STATUSES.includes(input.status as GoalVersionStatus) ? input.status as GoalVersionStatus : (() => { throw new Error("Invalid GoalVersion status"); })();
  const result: GoalVersion = { goalVersionId: requiredString(input.goalVersionId, "goalVersionId"), goalId: requiredString(input.goalId, "goalId"), goalVersion: requiredInteger(input.goalVersion, "goalVersion"), objective: requiredString(input.objective, "objective"), acceptanceCriteria, constraints: strings("constraints"), nonGoals: strings("nonGoals"), stopConditions: strings("stopConditions"), verificationPolicy: isRecord(input.verificationPolicy) ? clone(input.verificationPolicy) : (() => { throw new Error("Invalid verificationPolicy"); })(), status, contentDigest: requiredString(input.contentDigest, "contentDigest"), createdByUserId: requiredString(input.createdByUserId, "createdByUserId"), createdAt: iso(input.createdAt, "createdAt") };
  const { contentDigest, ...semantic } = result;
  if (computeGoalVersionContentDigest(semantic) !== contentDigest) throw new Error("GoalVersion contentDigest mismatch");
  return result;
}
export function parseGoalBinding(input: unknown): GoalBinding {
  if (!isRecord(input)) throw new Error("Invalid GoalBinding");
  strictKeys(input, ["bindingId", "workspaceId", "sessionId", "goalId", "goalVersionId", "goalVersion", "legacyActiveGoalRef", "authorityRevision", "boundAt", "boundByUserId"], "GoalBinding");
  return { bindingId: requiredString(input.bindingId, "bindingId"), workspaceId: requiredString(input.workspaceId, "workspaceId"), sessionId: requiredString(input.sessionId, "sessionId"), goalId: requiredString(input.goalId, "goalId"), goalVersionId: requiredString(input.goalVersionId, "goalVersionId"), goalVersion: requiredInteger(input.goalVersion, "goalVersion"), legacyActiveGoalRef: requiredString(input.legacyActiveGoalRef, "legacyActiveGoalRef"), authorityRevision: requiredInteger(input.authorityRevision, "authorityRevision"), boundAt: iso(input.boundAt, "boundAt"), boundByUserId: requiredString(input.boundByUserId, "boundByUserId") };
}
export function parseExecutionRun(input: unknown): ExecutionRun {
  if (!isRecord(input)) throw new Error("Invalid ExecutionRun");
  strictKeys(input, ["executionRunId", "sessionId", "goalVersionId", "planVersionId", "repositoryBindingId", "authorityRevision", "status", "createdAt", "startedAt", "closedAt", "parentExecutionRunId", "repairReason"], "ExecutionRun");
  const status = EXECUTION_RUN_STATUSES.includes(input.status as ExecutionRunStatus) ? input.status as ExecutionRunStatus : "CREATED";
  const optionalIso = (value: unknown): string | null => value === null || value === undefined ? null : iso(value, "ExecutionRun timestamp");
  return { executionRunId: requiredString(input.executionRunId, "executionRunId"), sessionId: requiredString(input.sessionId, "sessionId"), goalVersionId: requiredString(input.goalVersionId, "goalVersionId"), planVersionId: requiredString(input.planVersionId, "planVersionId"), repositoryBindingId: requiredString(input.repositoryBindingId, "repositoryBindingId"), authorityRevision: requiredInteger(input.authorityRevision, "authorityRevision"), status, createdAt: iso(input.createdAt ?? new Date(0).toISOString(), "createdAt"), startedAt: optionalIso(input.startedAt), closedAt: optionalIso(input.closedAt), parentExecutionRunId: input.parentExecutionRunId == null ? null : requiredString(input.parentExecutionRunId, "parentExecutionRunId"), repairReason: input.repairReason == null ? null : requiredString(input.repairReason, "repairReason") };
}
export function parseEvidenceEnvelope(input: unknown): EvidenceEnvelope {
  if (!isRecord(input)) throw new Error("Invalid EvidenceEnvelope");
  strictKeys(input, ["schemaVersion", "evidenceId", "workspaceId", "sessionId", "goalVersionId", "planVersionId", "executionRunId", "repositoryBindingId", "criterionId", "subjectDigest", "producedAt", "receivedAt", "verifiedAt", "expiresAt", "verifierId", "verifierVersion", "verifierPolicyVersion", "evidenceType", "payloadDigest", "artifactRefs", "authorityRevision", "idempotencyKey", "verificationStatus"], "EvidenceEnvelope");
  if (input.schemaVersion !== 1 || !Array.isArray(input.artifactRefs)) throw new Error("Invalid EvidenceEnvelope schema");
  const artifactRefs = input.artifactRefs.map((raw) => { if (!isRecord(raw)) throw new Error("Invalid evidence artifact reference"); strictKeys(raw, ["artifactId", "artifactType", "artifactDigest"], "evidence artifact reference"); return { artifactId: requiredString(raw.artifactId, "artifactId"), artifactType: requiredString(raw.artifactType, "artifactType"), artifactDigest: requiredString(raw.artifactDigest, "artifactDigest") }; });
  const verificationStatus = input.verificationStatus === undefined ? "UNVERIFIED" : EVIDENCE_VERIFICATION_STATUSES.includes(input.verificationStatus as EvidenceVerificationStatus) ? input.verificationStatus as EvidenceVerificationStatus : (() => { throw new Error("Invalid evidence verification status"); })();
  return { schemaVersion: 1, evidenceId: requiredString(input.evidenceId, "evidenceId"), workspaceId: requiredString(input.workspaceId, "workspaceId"), sessionId: requiredString(input.sessionId, "sessionId"), goalVersionId: requiredString(input.goalVersionId, "goalVersionId"), planVersionId: requiredString(input.planVersionId, "planVersionId"), executionRunId: requiredString(input.executionRunId, "executionRunId"), repositoryBindingId: requiredString(input.repositoryBindingId, "repositoryBindingId"), criterionId: requiredString(input.criterionId, "criterionId"), subjectDigest: requiredString(input.subjectDigest, "subjectDigest"), producedAt: iso(input.producedAt, "producedAt"), receivedAt: iso(input.receivedAt, "receivedAt"), verifiedAt: input.verifiedAt == null ? null : iso(input.verifiedAt, "verifiedAt"), expiresAt: iso(input.expiresAt, "expiresAt"), verifierId: requiredString(input.verifierId, "verifierId"), verifierVersion: requiredString(input.verifierVersion, "verifierVersion"), verifierPolicyVersion: requiredString(input.verifierPolicyVersion, "verifierPolicyVersion"), evidenceType: requiredString(input.evidenceType, "evidenceType"), payloadDigest: requiredString(input.payloadDigest, "payloadDigest"), artifactRefs, authorityRevision: requiredInteger(input.authorityRevision, "authorityRevision"), idempotencyKey: requiredString(input.idempotencyKey, "idempotencyKey"), verificationStatus };
}
export function parseVerifierRegistryEntry(input: unknown): VerifierRegistryEntry {
  if (!isRecord(input)) throw new Error("Invalid VerifierRegistryEntry");
  strictKeys(input, ["verifierId", "verifierVersion", "verifierDigest", "runnerIdentity", "parameterSchema", "workingDirectoryPolicy", "filesystemScope", "networkScope", "timeoutMs", "acceptedExitCodes", "outputJsonSchema", "status", "freshnessMs", "verifierPolicyVersion"], "VerifierRegistryEntry");
  const strings = (value: unknown, field: string): string[] => Array.isArray(value) && value.every((item) => typeof item === "string") ? [...value] as string[] : (() => { throw new Error(`Invalid ${field}`); })();
  const numbers = (value: unknown, field: string): number[] => Array.isArray(value) && value.every((item) => typeof item === "number" && Number.isInteger(item)) ? [...value] as number[] : (() => { throw new Error(`Invalid ${field}`); })();
  return { verifierId: requiredString(input.verifierId, "verifierId"), verifierVersion: requiredString(input.verifierVersion, "verifierVersion"), verifierDigest: requiredString(input.verifierDigest, "verifierDigest"), runnerIdentity: requiredString(input.runnerIdentity, "runnerIdentity"), parameterSchema: isRecord(input.parameterSchema) ? clone(input.parameterSchema) : (() => { throw new Error("Invalid parameterSchema"); })(), workingDirectoryPolicy: requiredString(input.workingDirectoryPolicy, "workingDirectoryPolicy"), filesystemScope: strings(input.filesystemScope, "filesystemScope"), networkScope: strings(input.networkScope, "networkScope"), timeoutMs: requiredInteger(input.timeoutMs, "timeoutMs"), acceptedExitCodes: numbers(input.acceptedExitCodes, "acceptedExitCodes"), outputJsonSchema: isRecord(input.outputJsonSchema) ? clone(input.outputJsonSchema) : (() => { throw new Error("Invalid outputJsonSchema"); })(), status: input.status === "ACTIVE" || input.status === "RETIRED" ? input.status : (() => { throw new Error("Invalid verifier status"); })(), freshnessMs: requiredInteger(input.freshnessMs ?? 300_000, "freshnessMs"), verifierPolicyVersion: input.verifierPolicyVersion === undefined ? undefined : requiredString(input.verifierPolicyVersion, "verifierPolicyVersion") };
}
export function parsePlanVersion(input: unknown): PlanVersion {
  if (!isRecord(input)) throw new Error("Invalid PlanVersion");
  strictKeys(input, ["planId", "goalId", "goalVersionId", "goalVersion", "planVersion", "repositoryBindings", "tracks", "slices", "dependencyGraph", "verificationMap"], "PlanVersion");
  if (!Array.isArray(input.repositoryBindings) || input.repositoryBindings.length === 0 || !Array.isArray(input.tracks) || !Array.isArray(input.slices) || !Array.isArray(input.dependencyGraph) || !isRecord(input.verificationMap)) throw new Error("Invalid PlanVersion collections");
  const bindings = input.repositoryBindings.map((raw) => { if (!isRecord(raw)) throw new Error("Invalid repository binding"); strictKeys(raw, ["repositoryBindingId", "repoId"], "repository binding"); return { repositoryBindingId: requiredString(raw.repositoryBindingId, "repositoryBindingId"), repoId: requiredString(raw.repoId, "repoId") }; });
  if (new Set(bindings.map((binding) => binding.repositoryBindingId)).size !== bindings.length) throw new Error("Duplicate repository binding");
  const ids = new Set(bindings.map((binding) => binding.repositoryBindingId));
  for (const slice of input.slices) {
    if (!isRecord(slice)) continue;
    if ("repositoryBindingId" in slice && (typeof slice.repositoryBindingId !== "string" || !ids.has(slice.repositoryBindingId))) throw new Error("Plan slice repository binding is invalid");
    if ("repositoryBindingIds" in slice && (!Array.isArray(slice.repositoryBindingIds) || slice.repositoryBindingIds.length !== 1 || typeof slice.repositoryBindingIds[0] !== "string" || !ids.has(slice.repositoryBindingIds[0]))) throw new Error("Plan slice must bind exactly one repository");
    if ("authorityBoundaryIds" in slice && (!Array.isArray(slice.authorityBoundaryIds) || slice.authorityBoundaryIds.length !== 1)) throw new Error("Plan slice must bind exactly one authority boundary");
  }
  return { planId: requiredString(input.planId, "planId"), goalId: requiredString(input.goalId, "goalId"), goalVersionId: requiredString(input.goalVersionId, "goalVersionId"), goalVersion: requiredInteger(input.goalVersion, "goalVersion"), planVersion: requiredInteger(input.planVersion, "planVersion"), repositoryBindings: bindings, tracks: clone(input.tracks), slices: clone(input.slices), dependencyGraph: clone(input.dependencyGraph), verificationMap: clone(input.verificationMap) };
}
export function parseCriterionEvaluation(input: unknown): CriterionEvaluation {
  if (!isRecord(input)) throw new Error("Invalid CriterionEvaluation");
  strictKeys(input, ["criterionEvaluationId", "goalVersionId", "planVersionId", "criterionId", "state", "evidenceIds", "evaluationInputDigest", "evaluatedAt"], "CriterionEvaluation");
  const states = ["NOT_EVALUATED", "PASS", "FAIL", "BLOCKED", "NOT_APPLICABLE"] as const;
  if (!states.includes(input.state as (typeof states)[number]) || !Array.isArray(input.evidenceIds) || !input.evidenceIds.every((value) => typeof value === "string")) throw new Error("Invalid CriterionEvaluation state/evidence");
  return { criterionEvaluationId: requiredString(input.criterionEvaluationId, "criterionEvaluationId"), goalVersionId: requiredString(input.goalVersionId, "goalVersionId"), planVersionId: requiredString(input.planVersionId, "planVersionId"), criterionId: requiredString(input.criterionId, "criterionId"), state: input.state as CriterionEvaluation["state"], evidenceIds: [...input.evidenceIds] as string[], evaluationInputDigest: requiredString(input.evaluationInputDigest, "evaluationInputDigest"), evaluatedAt: iso(input.evaluatedAt, "evaluatedAt") };
}
export function parseCompletionAttempt(input: unknown): CompletionAttempt {
  if (!isRecord(input)) throw new Error("Invalid CompletionAttempt");
  strictKeys(input, ["attemptId", "workspaceId", "completionRequestId", "goalVersionId", "planVersionId", "evaluationInputDigest", "result", "decisionId", "createdAt"], "CompletionAttempt");
  if (!COMPLETION_ATTEMPT_RESULTS.includes(input.result as CompletionAttemptResult)) throw new Error("Invalid CompletionAttempt result");
  return { attemptId: requiredString(input.attemptId, "attemptId"), workspaceId: requiredString(input.workspaceId, "workspaceId"), completionRequestId: requiredString(input.completionRequestId, "completionRequestId"), ...(input.goalVersionId === undefined ? {} : { goalVersionId: requiredString(input.goalVersionId, "goalVersionId") }), ...(input.planVersionId === undefined ? {} : { planVersionId: requiredString(input.planVersionId, "planVersionId") }), evaluationInputDigest: requiredString(input.evaluationInputDigest, "evaluationInputDigest"), result: input.result as CompletionAttemptResult, decisionId: input.decisionId == null ? null : requiredString(input.decisionId, "decisionId"), createdAt: iso(input.createdAt, "createdAt") };
}
export function parseProviderIdentity(input: unknown): ProviderIdentity {
  if (!isRecord(input)) throw new Error("Invalid ProviderIdentity");
  strictKeys(input, ["providerIdentityId", "providerId", "subject", "issuer", "audience", "workspaceId", "principalKind", "status"], "ProviderIdentity");
  const kinds: PrincipalKind[] = ["HUMAN_PRINCIPAL", "WEB_GPT", "UI_EXECUTOR", "DELEGATED_AGENT"];
  if (!kinds.includes(input.principalKind as PrincipalKind) || (input.status !== "ACTIVE" && input.status !== "REVOKED")) throw new Error("Invalid ProviderIdentity status/principal");
  return { providerIdentityId: requiredString(input.providerIdentityId, "providerIdentityId"), providerId: requiredString(input.providerId, "providerId"), subject: requiredString(input.subject, "subject"), issuer: requiredString(input.issuer, "issuer"), audience: requiredString(input.audience, "audience"), workspaceId: requiredString(input.workspaceId, "workspaceId"), principalKind: input.principalKind as PrincipalKind, status: input.status };
}
export function parsePMDecisionCommand(input: unknown): PMDecisionCommand {
  if (!isRecord(input) || !isRecord(input.actor)) throw new Error("Invalid PMDecisionCommand");
  strictKeys(input, ["command", "completionRequestId", "workspaceId", "goalId", "goalVersionId", "planVersionId", "goalBindingId", "expectedGoalProjectionRevision", "expectedPlanProjectionRevision", "expectedAuthorityRevision", "evaluationInputDigest", "actor"], "PMDecisionCommand");
  strictKeys(input.actor, ["kind", "principalId", "executorId", "delegatedByUserId", "channel"], "PM actor");
  if (input.command !== "REQUEST_COMPLETION_EVALUATION" || input.actor.kind !== "HUMAN_PRINCIPAL" || input.actor.channel !== "WEB_UI") throw new Error("PM command requires a human WEB_UI actor");
  return { command: "REQUEST_COMPLETION_EVALUATION", completionRequestId: requiredString(input.completionRequestId, "completionRequestId"), workspaceId: requiredString(input.workspaceId, "workspaceId"), goalId: requiredString(input.goalId, "goalId"), goalVersionId: requiredString(input.goalVersionId, "goalVersionId"), planVersionId: requiredString(input.planVersionId, "planVersionId"), goalBindingId: requiredString(input.goalBindingId, "goalBindingId"), expectedGoalProjectionRevision: requiredInteger(input.expectedGoalProjectionRevision, "expectedGoalProjectionRevision"), expectedPlanProjectionRevision: requiredInteger(input.expectedPlanProjectionRevision, "expectedPlanProjectionRevision"), expectedAuthorityRevision: requiredInteger(input.expectedAuthorityRevision, "expectedAuthorityRevision"), evaluationInputDigest: requiredString(input.evaluationInputDigest, "evaluationInputDigest"), actor: { kind: "HUMAN_PRINCIPAL", principalId: requiredString(input.actor.principalId, "principalId"), executorId: input.actor.executorId == null ? null : requiredString(input.actor.executorId, "executorId"), delegatedByUserId: input.actor.delegatedByUserId == null ? null : requiredString(input.actor.delegatedByUserId, "delegatedByUserId"), channel: "WEB_UI" } };
}
export function classifyLegacyEvidence(sourceId: string): LegacyEvidenceCandidate { return { classification: "LEGACY_EVIDENCE_CANDIDATE", sourceId: requiredString(sourceId, "sourceId"), automaticCriterionPass: false, manualLinkRequired: true, strictAdapterRequired: true, freshVerificationRequired: true }; }
