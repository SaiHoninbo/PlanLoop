import { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import type { SubjectHashRehashActorContext, SubjectHashRehashAuthorizer, SubjectHashRehashExecutionBinding, SubjectHashRehashRequest } from "./stores/prismaMembershipStore.js";
import type { SubjectHashRehashProductionActorAuthority } from "./subjectHashRehashProductionAdapter.js";
import type { SubjectHashRehashAuthorizationRequest, SubjectHashRehashExecutionCapability, SubjectHashRehashPreviewPlan, SubjectHashRehashRunnerReport } from "./subjectHashRehashRunner.js";
import type { SubjectHashSecretRotationAdmission, SubjectHashSecretRotationControl, SubjectHashSecretRotationCutoverResult, SubjectHashSecretRotationPlan, SubjectHashSecretRetirementProof } from "./subjectHashSecretRotation.js";

type Db = PrismaClient & Record<string, any>;
const ACTOR_ACTION = "SUBJECT_HASH_REHASH_ACTOR_AUTHORIZED";
const ADMISSION_ACTION = "SUBJECT_HASH_ROTATION_ADMITTED";
const CLAIM_ACTION = "SUBJECT_HASH_REHASH_EXECUTION_CLAIM";
const REHASH_COMPLETED_ACTION = "SUBJECT_HASH_REHASH_EXECUTION_COMPLETED";
const CUTOVER_ACTION = "SUBJECT_HASH_SECRET_CUTOVER";
const RETIREMENT_PROOF_ACTION = "SUBJECT_HASH_SECRET_RETIREMENT_PROOF";
const RETIREMENT_ACTION = "SUBJECT_HASH_SECRET_RETIRED";
const RESOURCE_TYPE = "SUBJECT_HASH_REHASH";
const REF = /^[^\s]{1,256}$/;
function metadataOf(row: any): Record<string, unknown> { return row?.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata as Record<string, unknown> : {}; }
function unresolved(message = "subject hash authority is unresolved"): CloudDomainError { return new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED", message, 409); }
function ref(value: unknown, field: string): string { if (typeof value !== "string" || !REF.test(value)) throw unresolved(`${field} is invalid`); return value; }
function latest(prisma: Db, where: Record<string, unknown>) { return prisma.auditEvent.findFirst({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }); }
function future(value: unknown, now: number): string { const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN; if (!Number.isFinite(now) || !Number.isFinite(parsed) || parsed <= now) throw unresolved("subject hash authority is expired"); return new Date(parsed).toISOString(); }

/** Read-only actor/admission adapter. Authority must already be rehydrated in AuditEvent. */
export class PrismaSubjectHashRehashActorAuthority implements SubjectHashRehashProductionActorAuthority {
  constructor(private readonly prisma: Db, private readonly clock: () => string = () => new Date().toISOString()) {}
  async resolveActor(input: Pick<SubjectHashRehashAuthorizationRequest, "actorRef" | "operationId" | "organizationId" | "workspaceId" | "configRevision">): Promise<SubjectHashRehashActorContext | null> {
    const row = await latest(this.prisma, { organizationId: input.organizationId, action: ACTOR_ACTION, resourceId: input.actorRef }); if (!row || row.resourceType !== RESOURCE_TYPE) return null;
    const m = metadataOf(row); if (m.status !== "ACTIVE" || m.actorRef !== input.actorRef || m.organizationId !== input.organizationId || m.workspaceId !== input.workspaceId || m.operationId !== input.operationId || m.configRevision !== input.configRevision) return null;
    // Actor grants are short-lived authority. Missing or malformed expiry is
    // indistinguishable from stale evidence and must fail closed.
    if (typeof m.expiresAt !== "string") return null;
    try { future(m.expiresAt, Date.parse(this.clock())); } catch { return null; }
    if (typeof m.actorUserId !== "string" || typeof m.actorMembershipId !== "string") return null;
    return { actorUserId: m.actorUserId, actorMembershipId: m.actorMembershipId, actorRef: input.actorRef, organizationId: input.organizationId, workspaceId: input.workspaceId };
  }
  async authorizePreview(input: SubjectHashRehashAuthorizationRequest, actor: SubjectHashRehashActorContext): Promise<void> { const resolved = await this.resolveActor(input); if (!resolved || resolved.actorUserId !== actor.actorUserId || resolved.actorMembershipId !== actor.actorMembershipId) throw unresolved(); }
  async authorizeExecute(input: SubjectHashRehashAuthorizationRequest, actor: SubjectHashRehashActorContext): Promise<SubjectHashRehashExecutionCapability> {
    await this.authorizePreview(input, actor); const row = await latest(this.prisma, { organizationId: input.organizationId, action: ADMISSION_ACTION, resourceId: input.operationId }); if (!row) throw unresolved("subject hash execution admission is unresolved");
    const m = metadataOf(row);
    if (row.resourceType !== RESOURCE_TYPE || typeof m.rehashPlanDigest !== "string") throw unresolved("subject hash execution admission does not match the frozen plan");
    if (m.status !== "ACTIVE" || m.mode !== input.mode || m.operationId !== input.operationId || m.actorRef !== input.actorRef || m.organizationId !== input.organizationId || m.workspaceId !== input.workspaceId || m.configRevision !== input.configRevision || m.rehashPlanDigest !== input.planDigest || m.targetSetDigest !== input.targetSetDigest || m.approvalRef !== input.approvalRef) throw unresolved("subject hash execution admission does not match the frozen plan");
    return { capabilityRef: ref(m.capabilityRef, "capabilityRef"), expiresAt: future(m.expiresAt, Date.parse(this.clock())), operationId: input.operationId, planDigest: input.planDigest, targetSetDigest: input.targetSetDigest, actorRef: input.actorRef, organizationId: input.organizationId, workspaceId: input.workspaceId, configRevision: input.configRevision };
  }
}

/** Claim gate rejects legacy/unbound writes and validates the frozen execution scope. */
export class PrismaSubjectHashRehashClaimAuthorizer implements SubjectHashRehashAuthorizer {
  constructor(private readonly prisma: Db) {}
  async authorize(request: SubjectHashRehashRequest, binding?: SubjectHashRehashExecutionBinding): Promise<void> {
    if (!binding) throw unresolved("subject hash execution binding is required");
    const row = await latest(this.prisma, { organizationId: request.identity.organizationId, action: CLAIM_ACTION, resourceId: request.operationId }); const m = metadataOf(row);
    if (!row || row.resourceType !== RESOURCE_TYPE || (m.status !== "CLAIMED" && m.status !== "COMPLETED") || m.organizationId !== request.identity.organizationId || m.organizationId !== binding.organizationId || m.workspaceId !== request.workspaceId || m.workspaceId !== binding.workspaceId || m.operationId !== binding.operationId || m.actorRef !== binding.actorRef || m.configRevision !== binding.configRevision || m.planDigest !== binding.planDigest || m.targetSetDigest !== binding.targetSetDigest || m.capabilityRef !== binding.capabilityRef) throw unresolved("subject hash execution claim is unresolved");
  }
}

/** Rehydrates cutover/retirement evidence without mutating secret custody. */
export class PrismaSubjectHashSecretRotationControl implements SubjectHashSecretRotationControl {
  constructor(private readonly prisma: Db, private readonly clock: () => string = () => new Date().toISOString()) {}
  async admit(input: Parameters<SubjectHashSecretRotationControl["admit"]>[0]): Promise<SubjectHashSecretRotationAdmission> {
    const row = await latest(this.prisma, { organizationId: input.organizationId, action: ADMISSION_ACTION, resourceId: input.operationId });
    if (!row || row.resourceType !== RESOURCE_TYPE) throw unresolved("subject hash rotation admission is unresolved");
    const m = metadataOf(row);
    if (m.status !== "ACTIVE" || m.mode !== input.mode || m.operationId !== input.operationId || m.actorRef !== input.actorRef || m.organizationId !== input.organizationId || m.workspaceId !== input.workspaceId || m.configRevision !== input.configRevision || m.planDigest !== input.planDigest || m.rehashPlanDigest !== input.rehashPlanDigest || m.targetInventoryRef !== input.targetInventoryRef || m.targetInventoryDigest !== input.targetInventoryDigest || m.currentSecretVersion !== input.currentSecretVersion || m.nextSecretVersion !== input.nextSecretVersion) {
      throw unresolved("subject hash rotation admission does not match the frozen plan");
    }
    return {
      mode: input.mode,
      admissionRef: ref(m.admissionRef, "admissionRef"),
      approvalRef: ref(m.approvalRef, "approvalRef"),
      capabilityRef: ref(m.capabilityRef, "capabilityRef"),
      operationId: input.operationId,
      planDigest: input.planDigest,
      rehashPlanDigest: input.rehashPlanDigest,
      configRevision: input.configRevision,
      expiresAt: future(m.expiresAt, Date.parse(this.clock())),
    };
  }
  async verifyRehash(input: { operationId: string; plan: SubjectHashSecretRotationPlan; report: SubjectHashRehashRunnerReport; preview: SubjectHashRehashPreviewPlan }): Promise<void> {
    const row = await latest(this.prisma, { organizationId: input.plan.organizationId, action: REHASH_COMPLETED_ACTION, resourceId: input.operationId });
    const m = metadataOf(row);
    if (!row || row.resourceType !== RESOURCE_TYPE || m.mode !== "EXECUTE" || m.outcome !== "COMPLETED" || m.operationId !== input.operationId || m.organizationId !== input.plan.organizationId || m.workspaceId !== input.plan.workspaceId || m.actorRef !== input.plan.actorRef || m.configRevision !== input.plan.configRevision || m.planDigest !== input.plan.rehashPlanDigest || m.scopeDigest !== input.preview.scopeDigest || m.updatedCount !== input.report.updatedCount || m.eligibleCount !== input.report.eligibleCount || m.skippedCount !== input.report.skippedCount || m.rollbackProcedureRef !== input.report.rollbackProcedureRef) throw unresolved("subject hash rehash verification evidence is unresolved");
  }
  async cutover(input: { operationId: string; plan: SubjectHashSecretRotationPlan; admission: SubjectHashSecretRotationAdmission; rollbackRef: string }): Promise<SubjectHashSecretRotationCutoverResult> { const row = await latest(this.prisma, { organizationId: input.plan.organizationId, action: CUTOVER_ACTION, resourceId: input.operationId }); const m = metadataOf(row); if (!row || row.resourceType !== RESOURCE_TYPE || m.status !== "COMPLETED" || m.operationId !== input.operationId || m.organizationId !== input.plan.organizationId || m.workspaceId !== input.plan.workspaceId || m.actorRef !== input.plan.actorRef || m.configRevision !== input.plan.configRevision || m.planDigest !== input.plan.planDigest || m.admissionRef !== input.admission.admissionRef || m.rollbackRef !== input.rollbackRef) throw unresolved("subject hash cutover evidence is unresolved"); return { cutoverRef: ref(m.cutoverRef, "cutoverRef"), activeSecretVersion: ref(m.activeSecretVersion, "activeSecretVersion"), previousSecretVersion: ref(m.previousSecretVersion, "previousSecretVersion"), rollbackRef: input.rollbackRef }; }
  async proveRetirement(input: { operationId: string; plan: SubjectHashSecretRotationPlan; cutover: SubjectHashSecretRotationCutoverResult }): Promise<SubjectHashSecretRetirementProof> { const row = await latest(this.prisma, { organizationId: input.plan.organizationId, action: RETIREMENT_PROOF_ACTION, resourceId: input.operationId }); const m = metadataOf(row); if (!row || row.resourceType !== RESOURCE_TYPE || m.status !== "COMPLETED" || m.operationId !== input.operationId || m.organizationId !== input.plan.organizationId || m.workspaceId !== input.plan.workspaceId || m.actorRef !== input.plan.actorRef || m.configRevision !== input.plan.configRevision || m.planDigest !== input.plan.planDigest || m.cutoverRef !== input.cutover.cutoverRef || m.safeToRetire !== true) throw unresolved("subject hash retirement proof is unresolved"); return { proofRef: ref(m.proofRef, "proofRef"), operationId: input.operationId, planDigest: input.plan.planDigest, targetInventoryRef: input.plan.targetInventoryRef, targetInventoryDigest: input.plan.targetInventoryDigest, oldOnlyRemaining: Number(m.oldOnlyRemaining), unresolvedCount: Number(m.unresolvedCount), observationWindowClosedAt: ref(m.observationWindowClosedAt, "observationWindowClosedAt"), safeToRetire: true }; }
  async retirePrevious(input: { operationId: string; plan: SubjectHashSecretRotationPlan; cutover: SubjectHashSecretRotationCutoverResult; proof: SubjectHashSecretRetirementProof }): Promise<{ retirementRef: string }> { const row = await latest(this.prisma, { organizationId: input.plan.organizationId, action: RETIREMENT_ACTION, resourceId: input.operationId }); const m = metadataOf(row); if (!row || row.resourceType !== RESOURCE_TYPE || m.status !== "COMPLETED" || m.operationId !== input.operationId || m.organizationId !== input.plan.organizationId || m.workspaceId !== input.plan.workspaceId || m.actorRef !== input.plan.actorRef || m.configRevision !== input.plan.configRevision || m.planDigest !== input.plan.planDigest || m.cutoverRef !== input.cutover.cutoverRef || m.proofRef !== input.proof.proofRef) throw unresolved("subject hash retirement evidence is unresolved"); return { retirementRef: ref(m.retirementRef, "retirementRef") }; }
}
