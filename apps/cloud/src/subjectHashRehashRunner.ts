import { createHash } from "node:crypto";
import type {
  SubjectHashRehashRequest,
  SubjectHashRehashResult,
  SubjectHashRehashTargetBinding,
} from "./stores/prismaMembershipStore.js";

export const DEFAULT_SUBJECT_HASH_REHASH_MAX_TARGETS = 100;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST = /^[0-9a-f]{64}$/i;
const MAX_REF = 256;

export type SubjectHashRehashRunMode = "DRY_RUN" | "EXECUTE";
export type SubjectHashRehashPreviewStatus = "OLD_ONLY_PENDING" | "NEW_ONLY" | "NO_MATCH" | "AMBIGUOUS" | "SAME_USER_DUAL_MATCH" | "COLLISION" | "AUTHORITY_UNRESOLVED";

export interface SubjectHashRehashPreviewResult {
  status: SubjectHashRehashPreviewStatus;
  targetFingerprint?: string;
  targetUserId?: string;
  expectedOldHashFingerprint?: string;
  nextHashFingerprint?: string;
}

export interface SubjectHashRehashRunnerTarget {
  targetRef: string;
  targetFingerprint: string;
  request: SubjectHashRehashRequest;
  targetUserId?: string;
  expectedOldHashFingerprint?: string;
}

export interface SubjectHashRehashRunnerContext {
  operationId: string;
  organizationId: string;
  workspaceId: string;
  actorRef: string;
  configRevision: string;
  maxTargets?: number;
  mode?: SubjectHashRehashRunMode;
  /** Strong production gates; legacy unit fixtures may leave these unset. */
  requireStableBindings?: boolean;
  requireVerification?: boolean;
  requireDurableState?: boolean;
  requireCapabilityBinding?: boolean;
  expectedApprovalRef?: string;
  expectedCapabilityRef?: string;
  expectedScopeDigest?: string;
  expectedTargetSetDigest?: string;
}

export interface SubjectHashRehashExecutionApproval {
  approvalRef: string;
  operationId: string;
  planDigest: string;
  approvedAt: string;
  expiresAt: string;
}

export interface SubjectHashRehashPreviewPlan {
  readonly mode: "DRY_RUN";
  readonly operationId: string;
  readonly scopeDigest: string;
  readonly targetDigests: readonly string[];
  readonly targetSetDigest: string;
  readonly targetBindingDigests: readonly string[];
  readonly statuses: readonly SubjectHashRehashPreviewStatus[];
  readonly eligibleCount: number;
  readonly skippedCount: number;
  readonly planDigest: string;
  readonly createdAt: string;
}

export interface SubjectHashRehashRunnerReport {
  readonly mode: SubjectHashRehashRunMode;
  readonly operationId: string;
  readonly scopeDigest: string;
  readonly planDigest: string;
  readonly eligibleCount: number;
  readonly updatedCount: number;
  readonly skippedCount: number;
  readonly collisionCount: number;
  readonly casFailureCount: number;
  readonly authorityFailureCount: number;
  readonly snapshotRef?: string;
  readonly rollbackProcedureRef?: string;
  readonly approvalRef?: string;
  readonly capabilityRef?: string;
}

export interface SubjectHashRehashAuthorizationRequest {
  operationId: string;
  mode: SubjectHashRehashRunMode;
  actorRef: string;
  organizationId: string;
  workspaceId: string;
  configRevision: string;
  targetDigests: readonly string[];
  targetSetDigest: string;
  planDigest: string;
  approvalRef?: string;
}

export interface SubjectHashRehashExecutionCapability {
  capabilityRef: string;
  expiresAt: string;
  operationId?: string;
  planDigest?: string;
  targetSetDigest?: string;
  actorRef?: string;
  organizationId?: string;
  workspaceId?: string;
  configRevision?: string;
}

export interface SubjectHashRehashIdempotencyStore {
  claim(input: { operationId: string; planDigest: string; actorRef: string; organizationId: string; workspaceId: string; configRevision?: string; targetSetDigest?: string; capabilityRef?: string }): Promise<"CLAIMED" | "REPLAY" | "CONFLICT">;
  markCompleted?(input: { operationId: string; planDigest: string; organizationId: string; workspaceId: string; updatedCount: number }): Promise<void>;
  markFailed?(input: { operationId: string; planDigest: string; organizationId: string; workspaceId: string; updatedCount: number }): Promise<void>;
}

export interface SubjectHashRehashSnapshotBinding {
  targetRef: string;
  bindingDigest: string;
  targetFingerprint: string;
  targetUserId?: string;
  expectedOldHashFingerprint?: string;
  nextHashFingerprint?: string;
}

export interface SubjectHashRehashSnapshotSink {
  create(input: {
    operationId: string;
    planDigest: string;
    scopeDigest: string;
    organizationId: string;
    workspaceId: string;
    targetCount: number;
    targetDigests: readonly string[];
    /** Requests are redacted; targetBindings carry only opaque recovery data. */
    targetRequests: readonly SubjectHashRehashRequest[];
    targetBindings?: readonly SubjectHashRehashSnapshotBinding[];
    recoverableMappingRequired: true;
  }): Promise<{ snapshotRef: string; recoverable: boolean; rollbackProcedureRef: string; preparedTargetDigests: readonly string[]; preparedTargetBindingDigests?: readonly string[]; recoveryMappingRef?: string }>;
}

export interface SubjectHashRehashAuditSink {
  record(event: {
    operationId: string;
    organizationId: string;
    workspaceId: string;
    mode: "EXECUTE";
    outcome: "COMPLETED" | "FAILED";
    scopeDigest: string;
    planDigest: string;
    eligibleCount: number;
    updatedCount: number;
    skippedCount: number;
    collisionCount: number;
    casFailureCount: number;
    authorityFailureCount: number;
    snapshotRef?: string;
    rollbackProcedureRef?: string;
  }): Promise<void>;
}

export interface SubjectHashRehashRunnerDependencies {
  /** Production adapters set this true; lower-level legacy fixtures leave it unset. */
  secureProfile?: boolean;
  previewTarget(request: SubjectHashRehashRequest, targetFingerprint: string): Promise<SubjectHashRehashPreviewResult>;
  previewTargetBinding?(request: SubjectHashRehashRequest, targetFingerprint: string): Promise<SubjectHashRehashTargetBinding>;
  executeTarget(
    request: SubjectHashRehashRequest,
    actor: Pick<SubjectHashRehashAuthorizationRequest, "operationId" | "actorRef" | "organizationId" | "workspaceId" | "configRevision"> & {
      capabilityRef: string;
      targetFingerprint: string;
      targetUserId?: string;
      expectedOldHashFingerprint?: string;
      targetRef: string;
      targetBindingDigest: string;
      planDigest: string;
      targetSetDigest: string;
    },
  ): Promise<SubjectHashRehashResult>;
  verifyTarget?(request: SubjectHashRehashRequest, input: { targetFingerprint: string; targetUserId?: string; expectedOldHashFingerprint?: string }): Promise<SubjectHashRehashPreviewResult>;
  authorizePreview(request: SubjectHashRehashAuthorizationRequest): Promise<void> | void;
  authorizeExecute(request: SubjectHashRehashAuthorizationRequest): Promise<SubjectHashRehashExecutionCapability> | SubjectHashRehashExecutionCapability;
  idempotency: SubjectHashRehashIdempotencyStore;
  snapshot: SubjectHashRehashSnapshotSink;
  audit: SubjectHashRehashAuditSink;
  clock?: () => string;
}

export class SubjectHashRehashRunnerError extends Error {
  constructor(
    readonly code: "RUNNER_INVALID_OPERATION_ID" | "RUNNER_INVALID_SCOPE" | "RUNNER_INVALID_BATCH" | "RUNNER_DUPLICATE_TARGET" | "RUNNER_TARGET_SCOPE_MISMATCH" | "RUNNER_TARGET_FAIL_CLOSED" | "RUNNER_PREVIEW_REQUIRED" | "RUNNER_PREVIEW_STALE" | "RUNNER_EXECUTION_REPLAY" | "RUNNER_SNAPSHOT_REQUIRED" | "RUNNER_COLLISION" | "RUNNER_CAS_FAILURE" | "RUNNER_AUTHORITY_FAILURE" | "RUNNER_CONCURRENT_STATE" | "RUNNER_AUDIT_FAILURE" | "RUNNER_UNEXPECTED_STATE",
    readonly partialReport?: SubjectHashRehashRunnerReport,
  ) {
    super(code);
    this.name = "SubjectHashRehashRunnerError";
  }
}

function opaque(value: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_REF || /\s/.test(value)) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_SCOPE");
  return value;
}
function digest(value: unknown): string { return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex"); }
function requiredDigest(value: string): string { if (typeof value !== "string" || !DIGEST.test(value)) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_SCOPE"); return value.toLowerCase(); }
function targetDigest(target: SubjectHashRehashRunnerTarget): string { return digest({ targetRef: target.targetRef, targetFingerprint: target.targetFingerprint, targetUserId: target.targetUserId, expectedOldHashFingerprint: target.expectedOldHashFingerprint }); }
function bindingDigest(binding: SubjectHashRehashPreviewResult | undefined, target: SubjectHashRehashRunnerTarget): string {
  return digest({ status: binding?.status ?? "UNBOUND", targetRef: target.targetRef, targetFingerprint: target.targetFingerprint, targetUserId: binding?.targetUserId ?? target.targetUserId, expectedOldHashFingerprint: binding?.expectedOldHashFingerprint ?? target.expectedOldHashFingerprint, nextHashFingerprint: binding?.nextHashFingerprint });
}
// Execution gates are deliberately excluded from the scope/plan digest. A
// frozen DRY_RUN plan must remain the same plan when the separately admitted
// EXECUTE phase enables the stronger gates.
function scopeDigest(context: Required<SubjectHashRehashRunnerContext>): string { return digest({ version: 2, operationId: context.operationId, organizationId: context.organizationId, workspaceId: context.workspaceId, actorRef: context.actorRef, configRevision: context.configRevision, maxTargets: context.maxTargets }); }
function targetSetDigest(values: readonly string[]): string { return digest([...values].sort()); }
function planDigest(context: Required<SubjectHashRehashRunnerContext>, targets: readonly string[], bindingDigests: readonly string[], statuses: readonly SubjectHashRehashPreviewStatus[]): string { return digest({ version: 2, scope: scopeDigest(context), configRevision: context.configRevision, targetDigests: targets, targetSetDigest: targetSetDigest(targets), targetBindingDigests: bindingDigests, statuses }); }
function contextOf(input: SubjectHashRehashRunnerContext): Required<SubjectHashRehashRunnerContext> {
  if (!OPERATION_ID.test(input.operationId)) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_OPERATION_ID");
  const organizationId = opaque(input.organizationId), workspaceId = opaque(input.workspaceId), actorRef = opaque(input.actorRef), configRevision = opaque(input.configRevision);
  const maxTargets = input.maxTargets ?? DEFAULT_SUBJECT_HASH_REHASH_MAX_TARGETS;
  if (!Number.isInteger(maxTargets) || maxTargets < 1 || maxTargets > DEFAULT_SUBJECT_HASH_REHASH_MAX_TARGETS) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_BATCH");
  if (input.mode !== undefined && input.mode !== "DRY_RUN" && input.mode !== "EXECUTE") throw new SubjectHashRehashRunnerError("RUNNER_INVALID_SCOPE");
  const expectedApprovalRef = input.expectedApprovalRef === undefined ? undefined : opaque(input.expectedApprovalRef);
  const expectedCapabilityRef = input.expectedCapabilityRef === undefined ? undefined : opaque(input.expectedCapabilityRef);
  const expectedScopeDigest = input.expectedScopeDigest === undefined ? undefined : requiredDigest(input.expectedScopeDigest);
  const expectedTargetSetDigest = input.expectedTargetSetDigest === undefined ? undefined : requiredDigest(input.expectedTargetSetDigest);
  return { operationId: input.operationId, organizationId, workspaceId, actorRef, configRevision, maxTargets, mode: input.mode ?? "DRY_RUN", requireStableBindings: input.requireStableBindings ?? false, requireVerification: input.requireVerification ?? false, requireDurableState: input.requireDurableState ?? false, requireCapabilityBinding: input.requireCapabilityBinding ?? false, expectedApprovalRef, expectedCapabilityRef, expectedScopeDigest, expectedTargetSetDigest } as Required<SubjectHashRehashRunnerContext>;
}
function validateTargets(context: Required<SubjectHashRehashRunnerContext>, targets: readonly SubjectHashRehashRunnerTarget[]): string[] {
  if (targets.length < 1 || targets.length > context.maxTargets) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_BATCH");
  const refs = targets.map((target) => opaque(target.targetRef));
  if (new Set(refs).size !== refs.length) throw new SubjectHashRehashRunnerError("RUNNER_DUPLICATE_TARGET");
  const fingerprints: string[] = [], digests: string[] = [];
  for (const target of targets) {
    fingerprints.push(requiredDigest(target.targetFingerprint));
    if (target.targetUserId !== undefined) opaque(target.targetUserId);
    if (target.expectedOldHashFingerprint !== undefined) requiredDigest(target.expectedOldHashFingerprint);
    if (target.request.operationId !== context.operationId || target.request.workspaceId !== context.workspaceId || target.request.identity.organizationId !== context.organizationId || !target.request.identity.normalizedIssuer || !target.request.identity.subject) throw new SubjectHashRehashRunnerError("RUNNER_TARGET_SCOPE_MISMATCH");
    digests.push(targetDigest(target));
  }
  if (new Set(fingerprints).size !== fingerprints.length || new Set(digests).size !== digests.length) throw new SubjectHashRehashRunnerError("RUNNER_DUPLICATE_TARGET");
  return digests;
}
const knownStatus = (value: unknown): value is SubjectHashRehashPreviewStatus => value === "OLD_ONLY_PENDING" || value === "NEW_ONLY" || value === "NO_MATCH" || value === "AMBIGUOUS" || value === "SAME_USER_DUAL_MATCH" || value === "COLLISION" || value === "AUTHORITY_UNRESOLVED";
function failClosed(status: SubjectHashRehashPreviewStatus): boolean { return status === "AMBIGUOUS" || status === "SAME_USER_DUAL_MATCH" || status === "COLLISION" || status === "AUTHORITY_UNRESOLVED"; }
function summary(statuses: readonly SubjectHashRehashPreviewStatus[]): { eligibleCount: number; skippedCount: number; collisionCount: number; casFailureCount: number; authorityFailureCount: number } {
  let eligibleCount = 0, skippedCount = 0, collisionCount = 0, authorityFailureCount = 0;
  for (const status of statuses) { if (status === "OLD_ONLY_PENDING") eligibleCount += 1; else skippedCount += 1; if (status === "COLLISION") authorityFailureCount += 0; if (status === "AUTHORITY_UNRESOLVED") authorityFailureCount += 1; }
  return { eligibleCount, skippedCount, collisionCount: statuses.filter((status) => status === "COLLISION").length, casFailureCount: 0, authorityFailureCount };
}
function executionError(error: unknown): SubjectHashRehashRunnerError["code"] {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
  if (code.includes("COLLISION") || code === "P2002") return "RUNNER_COLLISION";
  if (code.includes("CAS")) return "RUNNER_CAS_FAILURE";
  if (code.includes("AUTHORITY")) return "RUNNER_AUTHORITY_FAILURE";
  if (code.includes("AMBIGUOUS") || code.includes("DUAL")) return "RUNNER_TARGET_FAIL_CLOSED";
  return "RUNNER_UNEXPECTED_STATE";
}
function future(value: string, now: number, code: SubjectHashRehashRunnerError["code"]): void { const parsed = Date.parse(value); if (!Number.isFinite(parsed) || parsed <= now) throw new SubjectHashRehashRunnerError(code); }
function redactedRequest(request: SubjectHashRehashRequest): SubjectHashRehashRequest { return { ...request, identity: { ...request.identity, normalizedIssuer: "[redacted]", subject: "[redacted]", claims: {} } }; }
function capabilityMatches(capability: SubjectHashRehashExecutionCapability, auth: SubjectHashRehashAuthorizationRequest, required: boolean): boolean {
  if (required && [capability.operationId, capability.planDigest, capability.targetSetDigest, capability.actorRef, capability.organizationId, capability.workspaceId, capability.configRevision].some((value) => value === undefined)) return false;
  return (capability.operationId === undefined || capability.operationId === auth.operationId) && (capability.planDigest === undefined || capability.planDigest === auth.planDigest) && (capability.targetSetDigest === undefined || capability.targetSetDigest === auth.targetSetDigest) && (capability.actorRef === undefined || capability.actorRef === auth.actorRef) && (capability.organizationId === undefined || capability.organizationId === auth.organizationId) && (capability.workspaceId === undefined || capability.workspaceId === auth.workspaceId) && (capability.configRevision === undefined || capability.configRevision === auth.configRevision);
}

interface PreviewState { plan: SubjectHashRehashPreviewPlan; bindings: readonly SubjectHashRehashPreviewResult[]; }

export class SubjectHashRehashRunner {
  constructor(private readonly dependencies: SubjectHashRehashRunnerDependencies) {}
  async run(input: SubjectHashRehashRunnerContext, targets: readonly SubjectHashRehashRunnerTarget[], approval?: SubjectHashRehashExecutionApproval): Promise<{ report: SubjectHashRehashRunnerReport; preview: SubjectHashRehashPreviewPlan }> {
    const context = contextOf(input), targetDigests = validateTargets(context, targets), preview = await this.preview(context, targets, targetDigests);
    if (context.mode === "EXECUTE" && this.dependencies.secureProfile && (!context.requireStableBindings || !context.requireVerification || !context.requireDurableState || !context.requireCapabilityBinding)) {
      throw new SubjectHashRehashRunnerError("RUNNER_AUTHORITY_FAILURE");
    }
    const auth: SubjectHashRehashAuthorizationRequest = { operationId: context.operationId, mode: context.mode, actorRef: context.actorRef, organizationId: context.organizationId, workspaceId: context.workspaceId, configRevision: context.configRevision, targetDigests: preview.plan.targetDigests, targetSetDigest: preview.plan.targetSetDigest, planDigest: preview.plan.planDigest };
    if (context.mode === "DRY_RUN") { await this.dependencies.authorizePreview(auth); return { report: this.previewReport(preview.plan), preview: preview.plan }; }
    const now = Date.parse(this.dependencies.clock?.() ?? new Date().toISOString());
    if (!Number.isFinite(now) || !approval || approval.operationId !== context.operationId || (context.expectedApprovalRef !== undefined && approval.approvalRef !== context.expectedApprovalRef) || !DIGEST.test(approval.planDigest) || approval.planDigest !== preview.plan.planDigest || (context.expectedScopeDigest !== undefined && context.expectedScopeDigest !== preview.plan.scopeDigest) || (context.expectedTargetSetDigest !== undefined && context.expectedTargetSetDigest !== preview.plan.targetSetDigest)) throw new SubjectHashRehashRunnerError("RUNNER_PREVIEW_REQUIRED");
    opaque(approval.approvalRef);
    const approvedAt = Date.parse(approval.approvedAt), expiresAt = Date.parse(approval.expiresAt);
    if (!Number.isFinite(approvedAt) || !Number.isFinite(expiresAt) || approvedAt > now || approvedAt >= expiresAt) throw new SubjectHashRehashRunnerError("RUNNER_PREVIEW_REQUIRED");
    future(approval.expiresAt, now, "RUNNER_PREVIEW_REQUIRED");
    const capability = await this.dependencies.authorizeExecute({ ...auth, approvalRef: approval.approvalRef });
    if (!capability || typeof capability.capabilityRef !== "string" || (context.expectedCapabilityRef !== undefined && capability.capabilityRef !== context.expectedCapabilityRef) || !capabilityMatches(capability, auth, context.requireCapabilityBinding)) throw new SubjectHashRehashRunnerError("RUNNER_AUTHORITY_FAILURE");
    if (context.requireVerification && !this.dependencies.verifyTarget) throw new SubjectHashRehashRunnerError("RUNNER_AUTHORITY_FAILURE");
    if (context.requireDurableState && (!this.dependencies.idempotency.markCompleted || !this.dependencies.idempotency.markFailed)) throw new SubjectHashRehashRunnerError("RUNNER_AUTHORITY_FAILURE");
    opaque(capability.capabilityRef); future(capability.expiresAt, now, "RUNNER_AUTHORITY_FAILURE");
    if (Date.parse(capability.expiresAt) > expiresAt) throw new SubjectHashRehashRunnerError("RUNNER_AUTHORITY_FAILURE");
    const counts = summary(preview.plan.statuses), scope = preview.plan.scopeDigest;
    const indexes = preview.plan.statuses.map((status, index) => status === "OLD_ONLY_PENDING" ? index : -1).filter((index) => index >= 0);
    const eligibleDigests = indexes.map((index) => preview.plan.targetDigests[index]);
    const snapshot = await this.dependencies.snapshot.create({
      operationId: context.operationId, planDigest: preview.plan.planDigest, scopeDigest: scope, organizationId: context.organizationId, workspaceId: context.workspaceId,
      targetCount: counts.eligibleCount, targetDigests: eligibleDigests, targetRequests: indexes.map((index) => redactedRequest(targets[index].request)),
      targetBindings: indexes.map((index) => {
        const binding = preview.bindings[index];
        return { targetRef: targets[index].targetRef, bindingDigest: preview.plan.targetBindingDigests[index], targetFingerprint: targets[index].targetFingerprint, ...(binding?.targetUserId || targets[index].targetUserId ? { targetUserId: binding?.targetUserId ?? targets[index].targetUserId } : {}), ...(binding?.expectedOldHashFingerprint || targets[index].expectedOldHashFingerprint ? { expectedOldHashFingerprint: binding?.expectedOldHashFingerprint ?? targets[index].expectedOldHashFingerprint } : {}), ...(binding?.nextHashFingerprint ? { nextHashFingerprint: binding.nextHashFingerprint } : {}) };
      }), recoverableMappingRequired: true,
    });
    const prepared = Array.isArray(snapshot.preparedTargetDigests) ? [...snapshot.preparedTargetDigests].sort() : [], expected = [...eligibleDigests].sort();
    const preparedBindings = Array.isArray(snapshot.preparedTargetBindingDigests) ? [...snapshot.preparedTargetBindingDigests].sort() : [];
    const expectedBindings = indexes.map((index) => preview.plan.targetBindingDigests[index]).sort();
    if (!snapshot.recoverable || typeof snapshot.snapshotRef !== "string" || !snapshot.snapshotRef || /\s/.test(snapshot.snapshotRef) || snapshot.snapshotRef.length > MAX_REF || typeof snapshot.rollbackProcedureRef !== "string" || !snapshot.rollbackProcedureRef || /\s/.test(snapshot.rollbackProcedureRef) || snapshot.rollbackProcedureRef.length > MAX_REF || prepared.length !== expected.length || prepared.some((value, index) => value !== expected[index]) || (context.requireStableBindings && (preparedBindings.length !== expectedBindings.length || preparedBindings.some((value, index) => value !== expectedBindings[index]) || typeof snapshot.recoveryMappingRef !== "string" || !snapshot.recoveryMappingRef || /\s/.test(snapshot.recoveryMappingRef) || snapshot.recoveryMappingRef.length > MAX_REF))) throw new SubjectHashRehashRunnerError("RUNNER_SNAPSHOT_REQUIRED");
    const snapshotRef = snapshot.snapshotRef, rollbackProcedureRef = snapshot.rollbackProcedureRef;
    const claim = await this.dependencies.idempotency.claim({ operationId: context.operationId, planDigest: preview.plan.planDigest, actorRef: context.actorRef, organizationId: context.organizationId, workspaceId: context.workspaceId, configRevision: context.configRevision, targetSetDigest: preview.plan.targetSetDigest, capabilityRef: capability.capabilityRef });
    if (claim !== "CLAIMED") throw new SubjectHashRehashRunnerError("RUNNER_EXECUTION_REPLAY");
    let updatedCount = 0, skippedCount = counts.skippedCount, collisionCount = counts.collisionCount, casFailureCount = counts.casFailureCount, authorityFailureCount = counts.authorityFailureCount;
    const partial = () => this.partial(context, scope, preview.plan.planDigest, counts.eligibleCount, updatedCount, skippedCount, collisionCount, casFailureCount, authorityFailureCount, snapshotRef, rollbackProcedureRef);
    try {
      for (const index of indexes) {
        const executionNow = Date.parse(this.dependencies.clock?.() ?? new Date().toISOString());
        if (!Number.isFinite(executionNow) || executionNow >= Date.parse(capability.expiresAt)) throw new SubjectHashRehashRunnerError("RUNNER_AUTHORITY_FAILURE", partial());
        const target = targets[index], binding = preview.bindings[index];
        let result: SubjectHashRehashResult;
        try {
          result = await this.dependencies.executeTarget(target.request, { operationId: context.operationId, actorRef: context.actorRef, organizationId: context.organizationId, workspaceId: context.workspaceId, configRevision: context.configRevision, capabilityRef: capability.capabilityRef, targetFingerprint: target.targetFingerprint, targetRef: target.targetRef, targetBindingDigest: preview.plan.targetBindingDigests[index], planDigest: preview.plan.planDigest, targetSetDigest: preview.plan.targetSetDigest, ...(binding?.targetUserId || target.targetUserId ? { targetUserId: binding?.targetUserId ?? target.targetUserId } : {}), ...(binding?.expectedOldHashFingerprint || target.expectedOldHashFingerprint ? { expectedOldHashFingerprint: binding?.expectedOldHashFingerprint ?? target.expectedOldHashFingerprint } : {}) });
        } catch (error) {
          const code = executionError(error); if (code === "RUNNER_COLLISION") collisionCount += 1; if (code === "RUNNER_CAS_FAILURE") casFailureCount += 1; if (code === "RUNNER_AUTHORITY_FAILURE") authorityFailureCount += 1; throw new SubjectHashRehashRunnerError(code, partial());
        }
        if (result.status === "OLD_ONLY_REHASHED") updatedCount += 1; else if (result.status === "NEW_ONLY") throw new SubjectHashRehashRunnerError("RUNNER_CONCURRENT_STATE", partial()); else throw new SubjectHashRehashRunnerError("RUNNER_UNEXPECTED_STATE", partial());
        if (this.dependencies.verifyTarget) {
          const verified = await this.dependencies.verifyTarget(target.request, { targetFingerprint: target.targetFingerprint, ...(binding?.targetUserId || target.targetUserId ? { targetUserId: binding?.targetUserId ?? target.targetUserId } : {}), ...(binding?.expectedOldHashFingerprint || target.expectedOldHashFingerprint ? { expectedOldHashFingerprint: binding?.expectedOldHashFingerprint ?? target.expectedOldHashFingerprint } : {}) });
          if (verified.status !== "NEW_ONLY" || (context.requireStableBindings && (!verified.targetUserId || verified.targetUserId !== (binding?.targetUserId ?? target.targetUserId))) || (context.requireStableBindings && verified.nextHashFingerprint !== target.targetFingerprint)) throw new SubjectHashRehashRunnerError("RUNNER_CONCURRENT_STATE", partial());
        }
      }
    } catch (error) {
      const failure = error instanceof SubjectHashRehashRunnerError ? error : new SubjectHashRehashRunnerError("RUNNER_UNEXPECTED_STATE", partial());
      try { await this.dependencies.audit.record({ operationId: context.operationId, organizationId: context.organizationId, workspaceId: context.workspaceId, mode: "EXECUTE", outcome: "FAILED", scopeDigest: scope, planDigest: preview.plan.planDigest, eligibleCount: counts.eligibleCount, updatedCount: failure.partialReport?.updatedCount ?? updatedCount, skippedCount: failure.partialReport?.skippedCount ?? skippedCount, collisionCount: failure.partialReport?.collisionCount ?? collisionCount, casFailureCount: failure.partialReport?.casFailureCount ?? casFailureCount, authorityFailureCount: failure.partialReport?.authorityFailureCount ?? authorityFailureCount, snapshotRef, rollbackProcedureRef }); } catch { throw new SubjectHashRehashRunnerError("RUNNER_AUDIT_FAILURE", failure.partialReport ?? partial()); }
      await this.dependencies.idempotency.markFailed?.({ operationId: context.operationId, planDigest: preview.plan.planDigest, organizationId: context.organizationId, workspaceId: context.workspaceId, updatedCount });
      throw failure;
    }
    const report: SubjectHashRehashRunnerReport = { mode: "EXECUTE", operationId: context.operationId, scopeDigest: scope, planDigest: preview.plan.planDigest, eligibleCount: counts.eligibleCount, updatedCount, skippedCount, collisionCount, casFailureCount, authorityFailureCount, snapshotRef, rollbackProcedureRef, approvalRef: approval.approvalRef, capabilityRef: capability.capabilityRef };
    try { await this.dependencies.audit.record({ ...report, organizationId: context.organizationId, workspaceId: context.workspaceId, mode: "EXECUTE", outcome: "COMPLETED" }); }
    catch {
      try { await this.dependencies.idempotency.markFailed?.({ operationId: context.operationId, planDigest: preview.plan.planDigest, organizationId: context.organizationId, workspaceId: context.workspaceId, updatedCount }); }
      finally { throw new SubjectHashRehashRunnerError("RUNNER_AUDIT_FAILURE", report); }
    }
    try { await this.dependencies.idempotency.markCompleted?.({ operationId: context.operationId, planDigest: preview.plan.planDigest, organizationId: context.organizationId, workspaceId: context.workspaceId, updatedCount }); }
    catch { throw new SubjectHashRehashRunnerError("RUNNER_AUDIT_FAILURE", report); }
    return { report, preview: preview.plan };
  }
  private async preview(context: Required<SubjectHashRehashRunnerContext>, targets: readonly SubjectHashRehashRunnerTarget[], targetDigests: readonly string[]): Promise<PreviewState> {
    const statuses: SubjectHashRehashPreviewStatus[] = [], bindings: SubjectHashRehashPreviewResult[] = [];
    for (const target of targets) {
      const result = this.dependencies.previewTargetBinding ? await this.dependencies.previewTargetBinding(target.request, target.targetFingerprint) : await this.dependencies.previewTarget(target.request, target.targetFingerprint);
      if (!knownStatus(result.status) || failClosed(result.status)) throw new SubjectHashRehashRunnerError("RUNNER_TARGET_FAIL_CLOSED");
      if (this.dependencies.previewTargetBinding && result.targetFingerprint !== target.targetFingerprint) throw new SubjectHashRehashRunnerError("RUNNER_TARGET_FAIL_CLOSED");
      if (result.targetUserId !== undefined) opaque(result.targetUserId);
      if (result.expectedOldHashFingerprint !== undefined) requiredDigest(result.expectedOldHashFingerprint);
      if (result.nextHashFingerprint !== undefined) requiredDigest(result.nextHashFingerprint);
      if (context.requireStableBindings && result.status === "OLD_ONLY_PENDING" && (!result.targetUserId || !result.expectedOldHashFingerprint || result.nextHashFingerprint !== target.targetFingerprint)) throw new SubjectHashRehashRunnerError("RUNNER_TARGET_FAIL_CLOSED");
      if (result.targetUserId && target.targetUserId && result.targetUserId !== target.targetUserId) throw new SubjectHashRehashRunnerError("RUNNER_TARGET_FAIL_CLOSED");
      if (result.expectedOldHashFingerprint && target.expectedOldHashFingerprint && result.expectedOldHashFingerprint !== target.expectedOldHashFingerprint) throw new SubjectHashRehashRunnerError("RUNNER_TARGET_FAIL_CLOSED");
      statuses.push(result.status); bindings.push(result);
    }
    const counts = summary(statuses), scope = scopeDigest(context), bindingDigests = targets.map((target, index) => bindingDigest(bindings[index], target));
    const plan: SubjectHashRehashPreviewPlan = { mode: "DRY_RUN", operationId: context.operationId, scopeDigest: scope, targetDigests: [...targetDigests], targetSetDigest: targetSetDigest(targetDigests), targetBindingDigests: bindingDigests, statuses, eligibleCount: counts.eligibleCount, skippedCount: counts.skippedCount, planDigest: planDigest(context, targetDigests, bindingDigests, statuses), createdAt: this.dependencies.clock?.() ?? new Date().toISOString() };
    return { plan, bindings };
  }
  private previewReport(preview: SubjectHashRehashPreviewPlan): SubjectHashRehashRunnerReport { const counts = summary(preview.statuses); return { mode: "DRY_RUN", operationId: preview.operationId, scopeDigest: preview.scopeDigest, planDigest: preview.planDigest, eligibleCount: counts.eligibleCount, updatedCount: 0, skippedCount: counts.skippedCount, collisionCount: counts.collisionCount, casFailureCount: counts.casFailureCount, authorityFailureCount: counts.authorityFailureCount }; }
  private partial(context: Required<SubjectHashRehashRunnerContext>, scopeDigestValue: string, plan: string, eligibleCount: number, updatedCount: number, skippedCount: number, collisionCount: number, casFailureCount: number, authorityFailureCount: number, snapshotRef?: string, rollbackProcedureRef?: string): SubjectHashRehashRunnerReport { return { mode: "EXECUTE", operationId: context.operationId, scopeDigest: scopeDigestValue, planDigest: plan, eligibleCount, updatedCount, skippedCount, collisionCount, casFailureCount, authorityFailureCount, snapshotRef, rollbackProcedureRef }; }
}
