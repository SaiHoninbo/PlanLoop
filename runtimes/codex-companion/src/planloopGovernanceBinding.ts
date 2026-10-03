import {
  comparePlanLoopGovernanceBindings,
  createPlanLoopGovernanceBinding,
  isTrustedPlanLoopGovernanceSource,
  parsePlanLoopGovernanceBinding,
  type EngineeringRealityGovernance,
  type PlanLoopGovernanceBinding as PlanLoopGovernanceContract,
  type PlanLoopGovernanceBindingInput,
  type PlanLoopGovernanceComparison,
  type PlanLoopGovernanceFreshness,
  type PlanLoopGovernanceSemanticIdentity,
} from "@planloop/shared-contracts";
import {
  projectAuthoritativeWorkContext,
  type AuthoritativeWorkContextOperation,
  type AuthoritativeWorkContextProjection,
} from "./authoritativeWorkContext.js";
import {
  type AuthorityEnvelopeRequest,
  type AuthoritySatisfactionRecord,
  ContinuationCoordinator,
  type ContinuationCheckpoint,
  type ContinuationRunResult,
  validateAuthorityEnvelope,
  type LaneRunResult,
  type ContinuationLane,
} from "./continuationEngine.js";
import type {
  CodexExecutionAdmission,
  ExecutionRequestAdmission,
  InterruptAdmissionRequest,
  ReplacementAdmissionRequest,
  TerminalReleaseProof,
  TurnAdmissionRequest,
} from "./admission.js";
import type { CodexExecutionBinding } from "./executionBinding.js";
import { createExecutionBinding } from "./executionBinding.js";

/** The only outcomes this binding can surface before an existing delegate runs. */
export type PlanLoopGovernanceOutcome =
  | "PROVEN"
  | "STALE_GOVERNANCE_BINDING"
  | "SUPERSEDED_EXECUTION_SEMANTICS"
  | "CURRENT_HUMAN_STOP"
  | "HUMAN_MATERIAL_GATE"
  | "GOAL_MISMATCH"
  | "UNTRUSTED_GOVERNANCE_SOURCE"
  | "INVALID_GOVERNANCE_BINDING"
  | "NOT_PROVEN"
  | "UNAVAILABLE";

export type PlanLoopGovernanceOperation = AuthoritativeWorkContextOperation | "CHECKPOINT" | "RESUME" | "REBIND" | "READBACK";

export interface PlanLoopGovernanceDirective {
  readonly binding: PlanLoopGovernanceContract;
  readonly goalId?: string;
}

export interface PlanLoopGovernanceReader {
  /** Existing Cloud EngineeringWorkStatus/AuthoritativeWorkContext capability. */
  read(binding: CodexExecutionBinding): Promise<unknown>;
}

export interface PlanLoopGovernanceReadback {
  readonly status: PlanLoopGovernanceOutcome;
  readonly operation: PlanLoopGovernanceOperation;
  readonly binding: PlanLoopGovernanceContract | null;
  readonly comparison: PlanLoopGovernanceComparison | null;
  readonly goalId: string | null;
  readonly authorityRevision: number | null;
  readonly observedAt: string | null;
  readonly freshness: PlanLoopGovernanceFreshness | null;
  readonly sourceAuthority: string | null;
  readonly reboundFromDigest: string | null;
  /** Governance/readback is observational and can never grant execution. */
  readonly executionAuthorized: false;
  readonly automaticContinuation: false;
  readonly workContext: AuthoritativeWorkContextProjection | null;
  readonly reason: string;
}

export interface PlanLoopGovernanceCheckpoint {
  readonly contractVersion: 1;
  readonly continuation: ContinuationCheckpoint;
  readonly governanceBinding: PlanLoopGovernanceContract;
}

export interface PlanLoopGovernanceRebindResult {
  readonly status: "REBOUND";
  readonly sameGoal: true;
  readonly from: PlanLoopGovernanceContract;
  readonly to: PlanLoopGovernanceContract;
  readonly comparison: PlanLoopGovernanceComparison;
}

export interface PlanLoopGovernanceBindingOptions {
  readonly now?: () => Date;
  /** Optional current-human intent is always higher precedence than stale chat. */
  readonly currentHumanIntent?: "GO" | "STOP" | "CANCEL" | "NONE";
}

export interface PlanLoopGovernanceAdmissionRequest {
  readonly governanceBinding?: PlanLoopGovernanceContract;
  readonly directive?: PlanLoopGovernanceDirective | PlanLoopGovernanceContract;
  /** Optional existing AuthorityEnvelopeRequest revision carried at the admission boundary. */
  readonly authorityRevision?: number;
  readonly authorityRequest?: Pick<AuthorityEnvelopeRequest, "goalId" | "authorityRevision">;
}

const BOUND_CHECKPOINT_VERSION = 1 as const;
const FULL_WORK_CONTEXT_KEYS = ["authority", "source", "goal", "repository", "writer"] as const;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function mapSourceAuthority(value: unknown): string | null {
  if (isTrustedPlanLoopGovernanceSource(value)) return String(value);
  if (value === "CLOUD_AUTHORITATIVE" || value === "CLOUD_CONTROL_PLANE") return "CLOUD_CONTROL_PLANE";
  if (value === "HUMAN") return "CURRENT_HUMAN";
  return typeof value === "string" ? value : null;
}

function nestedBindingCandidate(root: Record<string, unknown>): unknown {
  return root.planLoopGovernanceBinding
    ?? root.governanceBinding
    ?? record(root.governance)?.binding
    ?? root.engineeringRealityGovernance
    ?? root.governance
    ?? root.engineeringReality;
}

function workStatusToInput(root: Record<string, unknown>): PlanLoopGovernanceBindingInput | null {
  // A bare EngineeringWorkStatus projection is accepted only from the exact
  // existing Cloud authority/source pair. Repository/host/chat text cannot
  // self-label as a governance source and become executable authority.
  if (root.authority !== "CLOUD_AUTHORITATIVE" || root.source !== "CLOUD_CONTROL_PLANE") return null;
  const identity = record(root.identity);
  const goal = record(root.goal);
  const repository = record(root.repository);
  const writer = record(root.writer);
  const runtime = record(root.runtime);
  const evidence = record(root.evidence);
  const reconciliation = record(root.reconciliation);
  const goalId = nonEmpty(goal?.goalId) ?? nonEmpty(root.goalId);
  const authorityRevision = integer(identity?.authorityRevision) ?? integer(root.authorityRevision);
  if (!goalId || authorityRevision === null) return null;
  const sourceAuthority = mapSourceAuthority(root.sourceAuthority ?? root.authority ?? root.source);
  if (!sourceAuthority) return null;
  const semanticIdentity: PlanLoopGovernanceSemanticIdentity = {
    goalId,
    goalVersionId: nonEmpty(goal?.goalVersionId),
    repositoryId: nonEmpty(repository?.repositoryId),
    repositoryBindingId: nonEmpty(repository?.repositoryBindingId),
    worktreeIdentity: nonEmpty(record(root.worktree)?.identityStatus) ?? nonEmpty(record(root.localObservation)?.worktreeIdentity),
    writerCustody: nonEmpty(writer?.writerAuthority) ?? nonEmpty(writer?.status),
    capabilityScope: Array.isArray(root.capabilityScope) ? root.capabilityScope.filter((value): value is string => typeof value === "string") : undefined,
    runtimeIdentity: nonEmpty(runtime?.runtimeId) ?? nonEmpty(runtime?.status),
    evidenceFreshness: nonEmpty(evidence?.freshness) ?? nonEmpty(root.freshness),
    verifierState: nonEmpty(record(root.verifier)?.status) ?? nonEmpty(root.verificationStatus),
    lifecyclePhase: nonEmpty(root.lifecyclePhase) ?? nonEmpty(root.phase),
    checkpoint: nonEmpty(root.checkpointId),
    nextExecutableLane: nonEmpty(root.nextExecutableLane) ?? nonEmpty(record(root.continuation)?.nextExecutableLane),
    materialGate: root.materialGate === true || root.materialGate === "HUMAN_MATERIAL_GATE" ? root.materialGate : null,
    humanIntent: ["GO", "STOP", "CANCEL", "NONE"].includes(String(root.humanIntent)) ? root.humanIntent as "GO" | "STOP" | "CANCEL" | "NONE" : null,
    reconciliation: reconciliation ? JSON.stringify(reconciliation) : undefined,
  };
  return {
    goalId,
    goalVersionId: semanticIdentity.goalVersionId ?? null,
    authorityRevision,
    observedAt: nonEmpty(root.observedAt) ?? new Date().toISOString(),
    freshness: (nonEmpty(root.freshness) ?? "NOT_PROVEN") as PlanLoopGovernanceFreshness,
    sourceAuthority: sourceAuthority as PlanLoopGovernanceInputSource,
    semanticIdentity: semanticIdentity as EngineeringRealityGovernance,
  };
}

type PlanLoopGovernanceInputSource = PlanLoopGovernanceBindingInput["sourceAuthority"];

/**
 * Parse the existing EngineeringRealityGovernance/EngineeringWorkStatus
 * readback into the single governance binding contract.  Raw source text,
 * historical chat, AGENTS.md, and repository comments intentionally cannot
 * satisfy this adapter because they do not provide an allow-listed source
 * authority and a verified semantic digest.
 */
export function projectPlanLoopGovernanceBinding(input: unknown): PlanLoopGovernanceContract | null {
  const root = record(input);
  if (!root) return null;
  if (root.kind === "planloop.governance-binding") {
    try { return parsePlanLoopGovernanceBinding(root); } catch { return null; }
  }
  const candidate = nestedBindingCandidate(root);
  try {
    if (candidate) {
      const parsed = record(candidate);
      if (!parsed) return null;
      if (parsed.kind === "planloop.governance-binding") return parsePlanLoopGovernanceBinding(parsed);
      const candidateSource = mapSourceAuthority(parsed.sourceAuthority ?? root.sourceAuthority ?? root.authority ?? root.source);
      if (!candidateSource || !isTrustedPlanLoopGovernanceSource(candidateSource)) return null;
      const goalId = nonEmpty(parsed.goalId) ?? nonEmpty(record(parsed.semanticIdentity)?.goalId);
      const authorityRevision = integer(parsed.authorityRevision);
      if (!goalId || authorityRevision === null) return null;
      return createPlanLoopGovernanceBinding({
        goalId,
        goalVersionId: nonEmpty(parsed.goalVersionId) ?? nonEmpty(record(parsed.semanticIdentity)?.goalVersionId),
        authorityRevision,
        observedAt: nonEmpty(parsed.observedAt) ?? nonEmpty(root.observedAt) ?? new Date().toISOString(),
        freshness: (nonEmpty(parsed.freshness) ?? nonEmpty(root.freshness) ?? "NOT_PROVEN") as PlanLoopGovernanceFreshness,
        sourceAuthority: candidateSource as PlanLoopGovernanceInputSource,
        semanticIdentity: (record(parsed.semanticIdentity) ?? parsed) as EngineeringRealityGovernance,
        contentDigest: typeof parsed.contentDigest === "string" ? parsed.contentDigest : undefined,
      });
    }
    const derived = workStatusToInput(root);
    return derived ? createPlanLoopGovernanceBinding(derived) : null;
  } catch {
    return null;
  }
}

function operationName(operation: PlanLoopGovernanceOperation): AuthoritativeWorkContextOperation | null {
  return operation === "TURN_START" || operation === "INTERRUPT" || operation === "REPLACEMENT" || operation === "TERMINAL_RESULT" || operation === "RELEASE" ? operation : null;
}

function baseReadback(operation: PlanLoopGovernanceOperation, status: PlanLoopGovernanceOutcome, reason: string, binding: PlanLoopGovernanceContract | null = null, comparison: PlanLoopGovernanceComparison | null = null, workContext: AuthoritativeWorkContextProjection | null = null): PlanLoopGovernanceReadback {
  return {
    status,
    operation,
    binding,
    comparison,
    goalId: binding?.goalId ?? null,
    authorityRevision: binding?.authorityRevision ?? null,
    observedAt: binding?.observedAt ?? null,
    freshness: binding?.freshness ?? null,
    sourceAuthority: binding?.sourceAuthority ?? null,
    reboundFromDigest: null,
    executionAuthorized: false,
    automaticContinuation: false,
    workContext,
    reason,
  };
}

function extension(value: unknown): PlanLoopGovernanceAdmissionRequest {
  const root = record(value);
  if (!root) return {};
  const directive = root.directive;
  return {
    governanceBinding: root.governanceBinding as PlanLoopGovernanceContract | undefined,
    directive: directive as PlanLoopGovernanceDirective | PlanLoopGovernanceContract | undefined,
  };
}

function bindingFromExtension(value: unknown): PlanLoopGovernanceContract | null {
  const extra = extension(value);
  const direct = extra.governanceBinding;
  if (direct) return direct;
  if (extra.directive) {
    const directive = extra.directive as PlanLoopGovernanceDirective | PlanLoopGovernanceContract;
    return "binding" in directive ? directive.binding : directive;
  }
  return null;
}

function assertBoundCheckpoint(value: PlanLoopGovernanceCheckpoint): void {
  if (!value || typeof value !== "object" || value.contractVersion !== BOUND_CHECKPOINT_VERSION || !value.continuation || !value.governanceBinding) {
    throw new Error("PLANLOOP_GOVERNANCE_CHECKPOINT_INVALID");
  }
  parsePlanLoopGovernanceBinding(value.governanceBinding);
}

/**
 * Binds current governance to the existing continuation checkpoint without
 * changing ContinuationEngine's durable schema or inventing a second cursor.
 */
export function bindPlanLoopGovernanceCheckpoint(checkpoint: ContinuationCheckpoint, governanceBinding: PlanLoopGovernanceContract): PlanLoopGovernanceCheckpoint {
  parsePlanLoopGovernanceBinding(governanceBinding);
  return Object.freeze({ contractVersion: BOUND_CHECKPOINT_VERSION, continuation: checkpoint, governanceBinding });
}

export class PlanLoopGovernanceBinding implements CodexExecutionAdmission {
  private lastReadback?: PlanLoopGovernanceReadback;
  private readonly reboundDirectives = new Map<string, string>();
  private readonly now: () => Date;

  constructor(
    private readonly reader: PlanLoopGovernanceReader,
    private readonly delegate: ExecutionRequestAdmission,
    private readonly options: PlanLoopGovernanceBindingOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  get currentReadback(): PlanLoopGovernanceReadback | undefined { return this.lastReadback; }
  get currentBinding(): PlanLoopGovernanceContract | null { return this.lastReadback?.binding ?? null; }

  async read(binding: CodexExecutionBinding, operation: PlanLoopGovernanceOperation = "READBACK", directive?: PlanLoopGovernanceContract | null): Promise<PlanLoopGovernanceReadback> {
    let raw: unknown;
    try {
      raw = await this.reader.read(binding);
    } catch (error) {
      this.lastReadback = baseReadback(operation, "UNAVAILABLE", `governance readback failed: ${error instanceof Error ? error.message : String(error)}`);
      return this.lastReadback;
    }
    const current = projectPlanLoopGovernanceBinding(raw);
    if (!current) {
      this.lastReadback = baseReadback(operation, "NOT_PROVEN", "current PlanLoop governance binding is missing, invalid, or not authoritative.");
      return this.lastReadback;
    }
    const sourceTrusted = isTrustedPlanLoopGovernanceSource(current.sourceAuthority);
    if (!sourceTrusted) {
      this.lastReadback = baseReadback(operation, "UNTRUSTED_GOVERNANCE_SOURCE", "governance source is not a current PlanLoop or human authority.", current, "UNTRUSTED_GOVERNANCE_SOURCE");
      return this.lastReadback;
    }
    const context = operationName(operation) && raw && typeof raw === "object" && FULL_WORK_CONTEXT_KEYS.some(key => Object.prototype.hasOwnProperty.call(raw as Record<string, unknown>, key))
      ? await this.readWorkContext(binding, raw, operationName(operation)!)
      : null;
    if (context && context.status !== "PROVEN") {
      this.lastReadback = baseReadback(operation, "NOT_PROVEN", `authoritative work-context is not proven: ${context.reason}`, current, null, context);
      return this.lastReadback;
    }
    const comparison = directive ? comparePlanLoopGovernanceBindings(directive, current) : null;
    let status: PlanLoopGovernanceOutcome = "PROVEN";
    let reason = "current PlanLoop governance is fresh and authoritative.";
    const currentHumanStop = current.semanticIdentity.humanIntent === "STOP"
      || current.semanticIdentity.humanIntent === "CANCEL"
      || this.options.currentHumanIntent === "STOP"
      || this.options.currentHumanIntent === "CANCEL";
    const currentMaterialGate = current.semanticIdentity.materialGate === true
      || current.semanticIdentity.materialGate === "HUMAN_MATERIAL_GATE";
    if (currentHumanStop) {
      status = "CURRENT_HUMAN_STOP";
      reason = "current human STOP/CANCEL remains effective over historical or stale directives.";
    } else if (currentMaterialGate) {
      status = "HUMAN_MATERIAL_GATE";
      reason = "current governance preserves a true material gate.";
    } else if (comparison === "GOAL_MISMATCH") {
      status = "GOAL_MISMATCH";
      reason = "governance directive and current readback refer to different Goals.";
    } else if (comparison === "UNTRUSTED_GOVERNANCE_SOURCE") {
      status = "UNTRUSTED_GOVERNANCE_SOURCE";
      reason = "governance directive or current readback is not an allow-listed authority.";
    } else if (comparison === "SUPERSEDED_EXECUTION_SEMANTICS") {
      status = "SUPERSEDED_EXECUTION_SEMANTICS";
      reason = "current governance supersedes the directive's executable semantics.";
    } else if (comparison === "STALE_GOVERNANCE_BINDING") {
      status = "STALE_GOVERNANCE_BINDING";
      reason = "directive governance digest or authority revision is stale; same-Goal rebind is required.";
    } else if (current.freshness !== "FRESH") {
      status = "STALE_GOVERNANCE_BINDING";
      reason = `current governance freshness is ${current.freshness}.`;
    }
    this.lastReadback = { ...baseReadback(operation, status, reason, current, comparison, context), reboundFromDigest: comparison === "STALE_GOVERNANCE_BINDING" ? directive?.contentDigest ?? null : null };
    return this.lastReadback;
  }

  async readback(binding: CodexExecutionBinding, directive?: PlanLoopGovernanceContract | null): Promise<PlanLoopGovernanceReadback> {
    return this.read(binding, "READBACK", directive);
  }

  async rebind(stale: PlanLoopGovernanceContract, current: PlanLoopGovernanceContract): Promise<PlanLoopGovernanceRebindResult> {
    parsePlanLoopGovernanceBinding(stale);
    parsePlanLoopGovernanceBinding(current);
    const comparison = comparePlanLoopGovernanceBindings(stale, current);
    if (stale.goalId !== current.goalId || comparison === "GOAL_MISMATCH") throw new Error("PLANLOOP_GOVERNANCE_REBIND_GOAL_MISMATCH");
    if (comparison === "UNTRUSTED_GOVERNANCE_SOURCE") throw new Error("PLANLOOP_GOVERNANCE_REBIND_UNTRUSTED_SOURCE");
    if (comparison === "SUPERSEDED_EXECUTION_SEMANTICS") throw new Error("SUPERSEDED_EXECUTION_SEMANTICS");
    if (current.freshness !== "FRESH") throw new Error("PLANLOOP_GOVERNANCE_REBIND_NOT_FRESH");
    this.reboundDirectives.set(stale.contentDigest, current.contentDigest);
    return { status: "REBOUND", sameGoal: true, from: stale, to: current, comparison };
  }

  async rebindSameGoal(stale: PlanLoopGovernanceContract, binding: CodexExecutionBinding): Promise<PlanLoopGovernanceRebindResult> {
    const readback = await this.read(binding, "REBIND", stale);
    if (!readback.binding || readback.status === "UNAVAILABLE" || readback.status === "NOT_PROVEN" || readback.status === "GOAL_MISMATCH" || readback.status === "SUPERSEDED_EXECUTION_SEMANTICS" || readback.status === "UNTRUSTED_GOVERNANCE_SOURCE") {
      throw new Error(`PLANLOOP_GOVERNANCE_REBIND_FAILED:${readback.status}`);
    }
    return this.rebind(stale, readback.binding);
  }

  bindCheckpoint(checkpoint: ContinuationCheckpoint): PlanLoopGovernanceCheckpoint {
    const binding = this.currentBinding;
    if (!binding || this.lastReadback?.status !== "PROVEN") throw new Error("PLANLOOP_GOVERNANCE_CHECKPOINT_REQUIRES_PROVEN_READBACK");
    return bindPlanLoopGovernanceCheckpoint(checkpoint, binding);
  }

  async resumeFromCheckpoint(
    checkpoint: PlanLoopGovernanceCheckpoint,
    authority: AuthoritySatisfactionRecord | null,
    request: AuthorityEnvelopeRequest,
    runner: (lane: ContinuationLane) => Promise<LaneRunResult>,
  ): Promise<ContinuationRunResult> {
    assertBoundCheckpoint(checkpoint);
    const readback = await this.readFromCheckpoint(checkpoint, request);
    if (!readback.binding) throw new Error(`PLANLOOP_GOVERNANCE_RESUME_BLOCKED:${readback.status}`);
    if (readback.status === "CURRENT_HUMAN_STOP" || readback.status === "HUMAN_MATERIAL_GATE" || readback.status === "SUPERSEDED_EXECUTION_SEMANTICS" || readback.status === "GOAL_MISMATCH" || readback.status === "UNTRUSTED_GOVERNANCE_SOURCE") {
      throw new Error(`PLANLOOP_GOVERNANCE_RESUME_BLOCKED:${readback.status}`);
    }
    const reboundRequest = request.authorityRevision === readback.binding.authorityRevision
      ? request
      : { ...request, authorityRevision: readback.binding.authorityRevision };
    const authorityValidation = validateAuthorityEnvelope(authority, reboundRequest, this.now());
    if (!authorityValidation.valid) throw new Error(`PLANLOOP_GOVERNANCE_AUTHORITY_REBIND_BLOCKED:${authorityValidation.reason}`);
    const continuation = readback.status === "STALE_GOVERNANCE_BINDING"
      ? { ...checkpoint.continuation, authorityRecordId: authority?.recordId ?? checkpoint.continuation.authorityRecordId, updatedAt: this.now().toISOString() }
      : checkpoint.continuation;
    const coordinator = new ContinuationCoordinator();
    return coordinator.resumeFromCheckpoint(continuation, authority, reboundRequest, runner, this.now());
  }

  async readFromCheckpoint(checkpoint: PlanLoopGovernanceCheckpoint, request: Pick<AuthorityEnvelopeRequest, "goalId">): Promise<PlanLoopGovernanceReadback> {
    assertBoundCheckpoint(checkpoint);
    const binding = checkpoint.governanceBinding;
    if (binding.goalId !== request.goalId) return baseReadback("CHECKPOINT", "GOAL_MISMATCH", "checkpoint governance is bound to a different Goal.", binding, "GOAL_MISMATCH");
    const raw = await this.reader.read(createExecutionBinding({
      goalVersionId: binding.goalVersionId ?? binding.goalId,
      repositoryBindingId: checkpoint.continuation.repositoryId,
      executionRunId: `checkpoint:${checkpoint.continuation.goalId}`,
      expectedHead: "checkpoint-readback",
      leaseId: "checkpoint-readback",
      epoch: 1,
      fencingToken: 1,
    }));
    const current = projectPlanLoopGovernanceBinding(raw);
    if (!current) return baseReadback("CHECKPOINT", "NOT_PROVEN", "current governance could not be read for checkpoint resume.");
    const comparison = comparePlanLoopGovernanceBindings(binding, current);
    const currentHumanStop = current.semanticIdentity.humanIntent === "STOP"
      || current.semanticIdentity.humanIntent === "CANCEL"
      || this.options.currentHumanIntent === "STOP"
      || this.options.currentHumanIntent === "CANCEL";
    const currentMaterialGate = current.semanticIdentity.materialGate === true
      || current.semanticIdentity.materialGate === "HUMAN_MATERIAL_GATE";
    const status: PlanLoopGovernanceOutcome = currentHumanStop
      ? "CURRENT_HUMAN_STOP"
      : currentMaterialGate
        ? "HUMAN_MATERIAL_GATE"
        : comparison === "CURRENT"
          ? "PROVEN"
          : comparison === "STALE_GOVERNANCE_BINDING"
            ? "STALE_GOVERNANCE_BINDING"
            : comparison;
    return baseReadback("CHECKPOINT", status, status === "PROVEN" ? "checkpoint governance matches current readback." : `checkpoint governance requires ${status}.`, current, comparison);
  }

  async admitTurnStart(request: TurnAdmissionRequest & PlanLoopGovernanceAdmissionRequest): Promise<void> {
    await this.require(request.binding, "TURN_START", bindingFromExtension(request), request);
    await this.delegate.admitTurnStart(request);
  }

  async admitInterrupt(request: InterruptAdmissionRequest & PlanLoopGovernanceAdmissionRequest): Promise<void> {
    await this.require(request.binding, "INTERRUPT", bindingFromExtension(request), request);
    await this.delegate.admitInterrupt(request);
  }

  async admitReplacement(request: ReplacementAdmissionRequest & PlanLoopGovernanceAdmissionRequest): Promise<void> {
    await this.require(request.replacement, "REPLACEMENT", bindingFromExtension(request), request);
    await this.delegate.admitReplacement(request);
  }

  async recordTerminalAfterTurn(binding: CodexExecutionBinding, proof: TerminalReleaseProof): Promise<void> {
    await this.require(binding, "TERMINAL_RESULT", null, undefined);
    await this.delegate.recordTerminalAfterTurn?.(binding, proof);
  }

  fence(): void { (this.delegate as unknown as { fence?: () => void }).fence?.(); }
  isFenced(): boolean { return (this.delegate as unknown as { isFenced?: () => boolean }).isFenced?.() ?? false; }

  private async readWorkContext(binding: CodexExecutionBinding, raw: unknown, operation: AuthoritativeWorkContextOperation): Promise<AuthoritativeWorkContextProjection> {
    // The reader has already provided this exact raw value. Constructing the
    // existing admission projection here preserves all current work-status
    // validation without making it a new authority path.
    return projectAuthoritativeWorkContext(raw, binding, operation);
  }

  private async require(binding: CodexExecutionBinding, operation: AuthoritativeWorkContextOperation, directive: PlanLoopGovernanceContract | null, request: unknown): Promise<void> {
    const readback = await this.read(binding, operation, directive);
    const requestedRevision = extension(request).authorityRevision ?? extension(request).authorityRequest?.authorityRevision;
    if (requestedRevision !== undefined && (!Number.isSafeInteger(requestedRevision) || readback.authorityRevision !== requestedRevision)) {
      throw new Error("STALE_GOVERNANCE_BINDING_REQUIRES_SAME_GOAL_REBIND");
    }
    if (readback.status === "STALE_GOVERNANCE_BINDING") {
      // A stale directive is never executed. The current readback is the
      // same-Goal replacement; only the current binding is admitted below.
      if (!readback.binding || readback.binding.goalId !== directive?.goalId) throw new Error("STALE_GOVERNANCE_BINDING_REQUIRES_SAME_GOAL_REBIND");
      if (directive && this.reboundDirectives.get(directive.contentDigest) === readback.binding.contentDigest) return;
      throw new Error("STALE_GOVERNANCE_BINDING_REQUIRES_SAME_GOAL_REBIND");
    }
    if (readback.status !== "PROVEN") throw new Error(`PLANLOOP_GOVERNANCE_NOT_PROVEN:${readback.status}`);
  }
}

/** Explicit factory name for callers that describe this as an admission bind. */
export function bindPlanLoopGovernanceAdmission(
  reader: PlanLoopGovernanceReader,
  delegate: CodexExecutionAdmission,
  options?: PlanLoopGovernanceBindingOptions,
): PlanLoopGovernanceBinding {
  return new PlanLoopGovernanceBinding(reader, delegate, options);
}
