import { createHash } from "node:crypto";
import { SubjectHashRehashRunner, type SubjectHashRehashExecutionApproval, type SubjectHashRehashPreviewPlan, type SubjectHashRehashRunnerContext, type SubjectHashRehashRunnerReport, type SubjectHashRehashRunnerTarget, type SubjectHashRehashRunMode } from "./subjectHashRehashRunner.js";

const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST = /^[0-9a-f]{64}$/i;
const REF = /^[^\s]{1,256}$/;

export type SubjectHashSecretRotationState = "PLANNED" | "REHASHED" | "CUTOVER_COMPLETED" | "RETIREMENT_PROVEN" | "COMPLETED";

export interface SubjectHashSecretRotationContext {
  operationId: string;
  organizationId: string;
  workspaceId: string;
  actorRef: string;
  configRevision: string;
  currentSecretVersion: string;
  nextSecretVersion: string;
  currentSecretFingerprint: string;
  nextSecretFingerprint: string;
  targetInventoryRef: string;
  targetInventoryDigest: string;
  maxTargets?: number;
  mode?: SubjectHashRehashRunMode;
}

export interface SubjectHashSecretRotationPlan {
  readonly version: 1;
  readonly operationId: string;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly actorRef: string;
  readonly configRevision: string;
  readonly scopeDigest: string;
  readonly planDigest: string;
  readonly rehashPlanDigest: string;
  readonly targetSetDigest: string;
  readonly targetInventoryRef: string;
  readonly targetInventoryDigest: string;
  readonly currentSecretVersion: string;
  readonly nextSecretVersion: string;
  readonly currentSecretFingerprint: string;
  readonly nextSecretFingerprint: string;
  readonly createdAt: string;
  readonly eligibleCount: number;
  readonly skippedCount: number;
}

export interface SubjectHashSecretRotationAdmission {
  mode: SubjectHashRehashRunMode;
  admissionRef: string;
  approvalRef: string;
  capabilityRef: string;
  operationId: string;
  /** Outer rotation plan digest, used for cutover/retirement evidence. */
  planDigest: string;
  /** Inner rehash execution plan digest, used by the runner capability. */
  rehashPlanDigest: string;
  configRevision: string;
  expiresAt: string;
}

export interface SubjectHashSecretRotationCutoverResult {
  cutoverRef: string;
  activeSecretVersion: string;
  previousSecretVersion: string;
  rollbackRef: string;
}

export interface SubjectHashSecretRetirementProof {
  proofRef: string;
  operationId: string;
  planDigest: string;
  targetInventoryRef: string;
  targetInventoryDigest: string;
  oldOnlyRemaining: number;
  unresolvedCount: number;
  observationWindowClosedAt: string;
  safeToRetire: true;
}

export interface SubjectHashSecretRotationControl {
  admit(input: {
    mode: SubjectHashRehashRunMode;
    operationId: string;
    organizationId: string;
    workspaceId: string;
    actorRef: string;
    configRevision: string;
    planDigest: string;
    rehashPlanDigest: string;
    targetInventoryRef: string;
    targetInventoryDigest: string;
    currentSecretVersion: string;
    nextSecretVersion: string;
  }): Promise<SubjectHashSecretRotationAdmission>;
  verifyRehash(input: { operationId: string; plan: SubjectHashSecretRotationPlan; report: SubjectHashRehashRunnerReport; preview: SubjectHashRehashPreviewPlan }): Promise<void>;
  cutover(input: { operationId: string; plan: SubjectHashSecretRotationPlan; admission: SubjectHashSecretRotationAdmission; rollbackRef: string }): Promise<SubjectHashSecretRotationCutoverResult>;
  proveRetirement(input: { operationId: string; plan: SubjectHashSecretRotationPlan; cutover: SubjectHashSecretRotationCutoverResult }): Promise<SubjectHashSecretRetirementProof>;
  retirePrevious(input: { operationId: string; plan: SubjectHashSecretRotationPlan; cutover: SubjectHashSecretRotationCutoverResult; proof: SubjectHashSecretRetirementProof }): Promise<{ retirementRef: string }>;
}

export interface SubjectHashSecretRotationResult {
  state: SubjectHashSecretRotationState;
  mode: SubjectHashRehashRunMode;
  plan: SubjectHashSecretRotationPlan;
  admission?: SubjectHashSecretRotationAdmission;
  rehash?: { report: SubjectHashRehashRunnerReport; preview: SubjectHashRehashPreviewPlan };
  cutover?: SubjectHashSecretRotationCutoverResult;
  retirementProof?: SubjectHashSecretRetirementProof;
  retirementRef?: string;
}

export class SubjectHashSecretRotationError extends Error {
  constructor(readonly code: "ROTATION_INVALID_SCOPE" | "ROTATION_PLAN_REQUIRED" | "ROTATION_PLAN_MISMATCH" | "ROTATION_ADMISSION_REQUIRED" | "ROTATION_REHASH_NOT_VERIFIED" | "ROTATION_RETIREMENT_UNSAFE" | "ROTATION_STATE_UNCERTAIN") {
    super(code);
    this.name = "SubjectHashSecretRotationError";
  }
}

function digest(value: unknown): string { return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex"); }
function ref(value: string): string { if (typeof value !== "string" || !REF.test(value)) throw new SubjectHashSecretRotationError("ROTATION_INVALID_SCOPE"); return value; }
function fingerprint(value: string): string { if (typeof value !== "string" || !DIGEST.test(value)) throw new SubjectHashSecretRotationError("ROTATION_INVALID_SCOPE"); return value.toLowerCase(); }
function rotationPlanDigest(input: Pick<SubjectHashSecretRotationPlan, "operationId" | "organizationId" | "workspaceId" | "actorRef" | "configRevision" | "scopeDigest" | "rehashPlanDigest" | "targetSetDigest" | "targetInventoryRef" | "targetInventoryDigest" | "currentSecretVersion" | "nextSecretVersion" | "currentSecretFingerprint" | "nextSecretFingerprint">): string {
  return digest({ version: 1, operationId: input.operationId, organizationId: input.organizationId, workspaceId: input.workspaceId, actorRef: input.actorRef, configRevision: input.configRevision, scopeDigest: input.scopeDigest, rehashPlanDigest: input.rehashPlanDigest, targetSetDigest: input.targetSetDigest, targetInventoryRef: input.targetInventoryRef, targetInventoryDigest: input.targetInventoryDigest, currentSecretVersion: input.currentSecretVersion, nextSecretVersion: input.nextSecretVersion, currentSecretFingerprint: input.currentSecretFingerprint, nextSecretFingerprint: input.nextSecretFingerprint });
}
function validateContext(input: SubjectHashSecretRotationContext): Required<SubjectHashSecretRotationContext> {
  if (!OPERATION_ID.test(input.operationId)) throw new SubjectHashSecretRotationError("ROTATION_INVALID_SCOPE");
  const context = { ...input, organizationId: ref(input.organizationId), workspaceId: ref(input.workspaceId), actorRef: ref(input.actorRef), configRevision: ref(input.configRevision), currentSecretVersion: ref(input.currentSecretVersion), nextSecretVersion: ref(input.nextSecretVersion), targetInventoryRef: ref(input.targetInventoryRef), currentSecretFingerprint: fingerprint(input.currentSecretFingerprint), nextSecretFingerprint: fingerprint(input.nextSecretFingerprint), targetInventoryDigest: fingerprint(input.targetInventoryDigest), mode: input.mode ?? "DRY_RUN", maxTargets: input.maxTargets ?? 100 };
  if (context.currentSecretVersion === context.nextSecretVersion || context.currentSecretFingerprint === context.nextSecretFingerprint || !Number.isInteger(context.maxTargets) || context.maxTargets < 1 || context.maxTargets > 100) throw new SubjectHashSecretRotationError("ROTATION_INVALID_SCOPE");
  return context;
}
function runnerContext(context: Required<SubjectHashSecretRotationContext>): SubjectHashRehashRunnerContext {
  return { operationId: context.operationId, organizationId: context.organizationId, workspaceId: context.workspaceId, actorRef: context.actorRef, configRevision: context.configRevision, maxTargets: context.maxTargets, mode: context.mode, requireStableBindings: context.mode === "EXECUTE", requireVerification: context.mode === "EXECUTE", requireDurableState: context.mode === "EXECUTE", requireCapabilityBinding: context.mode === "EXECUTE" };
}

export class SubjectHashSecretRotationCoordinator {
  constructor(private readonly runner: SubjectHashRehashRunner, private readonly control: SubjectHashSecretRotationControl, private readonly clock: () => string = () => new Date().toISOString()) {}

  async run(input: SubjectHashSecretRotationContext, targets: readonly SubjectHashRehashRunnerTarget[], frozenPlan?: SubjectHashSecretRotationPlan, approval?: SubjectHashRehashExecutionApproval): Promise<SubjectHashSecretRotationResult> {
    const context = validateContext(input), mode = context.mode;
    if (mode === "DRY_RUN") {
      if (frozenPlan && (frozenPlan.operationId !== context.operationId || frozenPlan.organizationId !== context.organizationId || frozenPlan.workspaceId !== context.workspaceId || frozenPlan.actorRef !== context.actorRef || frozenPlan.configRevision !== context.configRevision || frozenPlan.targetInventoryDigest !== context.targetInventoryDigest || frozenPlan.currentSecretVersion !== context.currentSecretVersion || frozenPlan.nextSecretVersion !== context.nextSecretVersion || frozenPlan.currentSecretFingerprint !== context.currentSecretFingerprint || frozenPlan.nextSecretFingerprint !== context.nextSecretFingerprint || rotationPlanDigest(frozenPlan) !== frozenPlan.planDigest)) {
        throw new SubjectHashSecretRotationError("ROTATION_PLAN_MISMATCH");
      }
      const rehash = await this.runner.run(runnerContext(context), targets);
      const planWithoutDigest = { version: 1 as const, operationId: context.operationId, organizationId: context.organizationId, workspaceId: context.workspaceId, actorRef: context.actorRef, configRevision: context.configRevision, scopeDigest: rehash.preview.scopeDigest, rehashPlanDigest: rehash.preview.planDigest, targetSetDigest: rehash.preview.targetSetDigest, targetInventoryRef: context.targetInventoryRef, targetInventoryDigest: context.targetInventoryDigest, currentSecretVersion: context.currentSecretVersion, nextSecretVersion: context.nextSecretVersion, currentSecretFingerprint: context.currentSecretFingerprint, nextSecretFingerprint: context.nextSecretFingerprint };
      const plan: SubjectHashSecretRotationPlan = { ...planWithoutDigest, planDigest: rotationPlanDigest(planWithoutDigest), createdAt: this.clock(), eligibleCount: rehash.report.eligibleCount, skippedCount: rehash.report.skippedCount };
      return { state: "PLANNED", mode, plan, rehash };
    }
    if (!frozenPlan || !approval) throw new SubjectHashSecretRotationError("ROTATION_PLAN_REQUIRED");
    if (frozenPlan.operationId !== context.operationId || frozenPlan.organizationId !== context.organizationId || frozenPlan.workspaceId !== context.workspaceId || frozenPlan.actorRef !== context.actorRef || frozenPlan.configRevision !== context.configRevision || frozenPlan.targetInventoryDigest !== context.targetInventoryDigest || frozenPlan.currentSecretVersion !== context.currentSecretVersion || frozenPlan.nextSecretVersion !== context.nextSecretVersion || frozenPlan.currentSecretFingerprint !== context.currentSecretFingerprint || frozenPlan.nextSecretFingerprint !== context.nextSecretFingerprint) throw new SubjectHashSecretRotationError("ROTATION_PLAN_MISMATCH");
    if (rotationPlanDigest(frozenPlan) !== frozenPlan.planDigest) throw new SubjectHashSecretRotationError("ROTATION_PLAN_MISMATCH");
    if (approval.planDigest !== frozenPlan.rehashPlanDigest) throw new SubjectHashSecretRotationError("ROTATION_PLAN_MISMATCH");
    const admission = await this.control.admit({ mode, operationId: context.operationId, organizationId: context.organizationId, workspaceId: context.workspaceId, actorRef: context.actorRef, configRevision: context.configRevision, planDigest: frozenPlan.planDigest, rehashPlanDigest: frozenPlan.rehashPlanDigest, targetInventoryRef: context.targetInventoryRef, targetInventoryDigest: context.targetInventoryDigest, currentSecretVersion: context.currentSecretVersion, nextSecretVersion: context.nextSecretVersion });
    if (admission.mode !== mode || admission.operationId !== context.operationId || admission.planDigest !== frozenPlan.planDigest || admission.rehashPlanDigest !== frozenPlan.rehashPlanDigest || admission.configRevision !== context.configRevision || approval.approvalRef !== admission.approvalRef || Date.parse(approval.expiresAt) > Date.parse(admission.expiresAt)) throw new SubjectHashSecretRotationError("ROTATION_ADMISSION_REQUIRED");
    ref(admission.admissionRef); ref(admission.approvalRef); ref(admission.capabilityRef); const rotationNow = Date.parse(this.clock()); if (!Number.isFinite(rotationNow) || !Number.isFinite(Date.parse(admission.expiresAt)) || Date.parse(admission.expiresAt) <= rotationNow) throw new SubjectHashSecretRotationError("ROTATION_ADMISSION_REQUIRED");
    const rehash = await this.runner.run({ ...runnerContext(context), expectedApprovalRef: admission.approvalRef, expectedCapabilityRef: admission.capabilityRef, expectedScopeDigest: frozenPlan.scopeDigest, expectedTargetSetDigest: frozenPlan.targetSetDigest }, targets, approval);
    if (rehash.preview.scopeDigest !== frozenPlan.scopeDigest || rehash.preview.planDigest !== frozenPlan.rehashPlanDigest || rehash.preview.targetSetDigest !== frozenPlan.targetSetDigest || rehash.report.updatedCount !== frozenPlan.eligibleCount || rehash.report.skippedCount !== frozenPlan.skippedCount || rehash.report.approvalRef !== admission.approvalRef || rehash.report.capabilityRef !== admission.capabilityRef) throw new SubjectHashSecretRotationError("ROTATION_PLAN_MISMATCH");
    try { await this.control.verifyRehash({ operationId: context.operationId, plan: frozenPlan, report: rehash.report, preview: rehash.preview }); }
    catch { throw new SubjectHashSecretRotationError("ROTATION_REHASH_NOT_VERIFIED"); }
    if (!rehash.report.rollbackProcedureRef) throw new SubjectHashSecretRotationError("ROTATION_REHASH_NOT_VERIFIED");
    let cutover: SubjectHashSecretRotationCutoverResult;
    try { cutover = await this.control.cutover({ operationId: context.operationId, plan: frozenPlan, admission, rollbackRef: rehash.report.rollbackProcedureRef }); }
    catch { throw new SubjectHashSecretRotationError("ROTATION_STATE_UNCERTAIN"); }
    if (!cutover.rollbackRef || cutover.activeSecretVersion !== context.nextSecretVersion || cutover.previousSecretVersion !== context.currentSecretVersion) throw new SubjectHashSecretRotationError("ROTATION_STATE_UNCERTAIN");
    ref(cutover.cutoverRef); ref(cutover.rollbackRef);
    let proof: SubjectHashSecretRetirementProof;
    try { proof = await this.control.proveRetirement({ operationId: context.operationId, plan: frozenPlan, cutover }); }
    catch { throw new SubjectHashSecretRotationError("ROTATION_STATE_UNCERTAIN"); }
    const retirementNow = Date.parse(this.clock());
    if (!proof.safeToRetire || proof.operationId !== context.operationId || proof.planDigest !== frozenPlan.planDigest || proof.targetInventoryRef !== frozenPlan.targetInventoryRef || proof.targetInventoryDigest !== frozenPlan.targetInventoryDigest || !proof.proofRef || !proof.observationWindowClosedAt || !Number.isFinite(retirementNow) || !Number.isFinite(Date.parse(proof.observationWindowClosedAt)) || Date.parse(proof.observationWindowClosedAt) > retirementNow || proof.oldOnlyRemaining !== 0 || proof.unresolvedCount !== 0) throw new SubjectHashSecretRotationError("ROTATION_RETIREMENT_UNSAFE");
    ref(proof.proofRef);
    let retired: { retirementRef: string };
    try { retired = await this.control.retirePrevious({ operationId: context.operationId, plan: frozenPlan, cutover, proof }); }
    catch { throw new SubjectHashSecretRotationError("ROTATION_STATE_UNCERTAIN"); }
    if (!retired.retirementRef) throw new SubjectHashSecretRotationError("ROTATION_STATE_UNCERTAIN");
    ref(retired.retirementRef);
    return { state: "COMPLETED", mode, plan: frozenPlan, admission, rehash, cutover, retirementProof: proof, retirementRef: retired.retirementRef };
  }
}
