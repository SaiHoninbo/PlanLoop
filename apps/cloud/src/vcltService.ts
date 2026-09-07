import type { PrismaClient } from "@prisma/client";
import {
  deriveVerifiedCapabilityLeadTime,
  type VcltAuditFact,
  type VcltDerivationInput,
  type VcltEvidenceFact,
  type VcltObservation,
  type VcltStage,
  type VerifiedCapabilityLeadTime,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

type Tx = any;

export interface GoalVcltReadback {
  contractVersion: "VCLT_PM_READBACK_V1";
  authority: "CLOUD_AUTHORITATIVE";
  source: "cloud_control_plane";
  goalId: string;
  workspaceId: string;
  organizationId: string;
  vclt: VerifiedCapabilityLeadTime;
  /** This endpoint is a projection only; PM acceptance remains elsewhere. */
  acceptanceAuthority: "PM_ONLY_OUTSIDE_READBACK";
}

function timestamp(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(Date.parse(value)).toISOString();
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function evidenceFromMetadata(value: unknown): VcltEvidenceFact | null {
  const item = record(value);
  if (!item || typeof item.evidenceId !== "string") return null;
  const fact: VcltEvidenceFact = {
    evidenceId: item.evidenceId,
    producedAt: timestamp(item.producedAt),
    capturedAt: timestamp(item.capturedAt),
    receivedAt: timestamp(item.receivedAt),
    verifiedAt: timestamp(item.verifiedAt),
    verificationStatus: item.verificationStatus === "VERIFIED" || item.verificationStatus === "REJECTED" || item.verificationStatus === "UNVERIFIED" ? item.verificationStatus : undefined,
    verifierIds: Array.isArray(item.verifierIds) && item.verifierIds.every(candidate => typeof candidate === "string") ? item.verifierIds as string[] : [],
    expiresAt: timestamp(item.expiresAt),
    stale: item.stale === true,
    provenance: item.provenance === "PROVEN" ? "PROVEN" : "DERIVED",
    kind: typeof item.kind === "string" ? item.kind : undefined,
  };
  return fact;
}

function rowAuditFact(row: any): VcltAuditFact | null {
  const createdAt = timestamp(row?.createdAt);
  if (!createdAt || typeof row?.id !== "string" || typeof row?.action !== "string") return null;
  const metadata = record(row.metadata);
  const idempotencyKey = metadata && typeof metadata.idempotencyKey === "string" ? metadata.idempotencyKey : null;
  return { eventId: row.id, action: row.action, createdAt, metadata: row.metadata, idempotencyKey };
}

function collectBridgeFacts(rows: readonly any[]): Pick<VcltDerivationInput, "executionEvents" | "evidence"> {
  const executionEvents: NonNullable<VcltDerivationInput["executionEvents"]>[number][] = [];
  const evidence: VcltEvidenceFact[] = [];
  for (const row of rows) {
    const metadata = record(row?.metadata);
    if (!metadata) continue;
    const execution = record(metadata.executionEvent) ?? (typeof metadata.eventType === "string" ? metadata : null);
    if (execution && typeof execution.eventId === "string" && typeof execution.idempotencyKey === "string" && typeof execution.issuedAt === "string" && typeof execution.eventType === "string" && typeof execution.sequence === "number") {
      executionEvents.push({ eventId: execution.eventId, idempotencyKey: execution.idempotencyKey, issuedAt: execution.issuedAt, eventType: execution.eventType as NonNullable<VcltDerivationInput["executionEvents"]>[number]["eventType"], sequence: execution.sequence });
    }
    const evidenceValue = metadata.evidence ?? metadata.evidenceEnvelope;
    const evidenceFact = evidenceFromMetadata(evidenceValue);
    if (evidenceFact) evidence.push(evidenceFact);
  }
  return { executionEvents, evidence };
}

function observationsFromCustodyRevisions(rows: readonly any[]): VcltObservation[] {
  const latest = new Map<VcltStage, VcltObservation>();
  const ordered = [...rows].sort((left, right) => {
    const leftAt = Date.parse(timestamp(left?.observedAt) ?? timestamp(left?.createdAt) ?? "");
    const rightAt = Date.parse(timestamp(right?.observedAt) ?? timestamp(right?.createdAt) ?? "");
    return leftAt - rightAt || String(left?.id ?? "").localeCompare(String(right?.id ?? ""));
  });
  const remember = (observation: VcltObservation): void => {
    const prior = latest.get(observation.stage);
    if (!prior || Date.parse(observation.at) > Date.parse(prior.at) || (observation.at === prior.at && observation.observationId.localeCompare(prior.observationId) > 0)) latest.set(observation.stage, observation);
  };
  for (const row of ordered) {
    const at = timestamp(row?.observedAt) ?? timestamp(row?.createdAt);
    if (!at || typeof row?.id !== "string") continue;
    const evaluation = record(row.evaluation);
    const proofs = evaluation ? record(evaluation.proofs) : null;
    if (!proofs) continue;
    if (proofs.verifier === "PASS") {
      remember({ observationId: `goal-git-custody:${row.id}:verifier`, idempotencyKey: `goal-git-custody:${row.id}:verifier`, stage: "INDEPENDENT_VERIFICATION", phase: "END", at, source: "GOAL_GIT_CUSTODY", provenance: "PROVEN", outcome: "PASS" });
    }
    if (proofs.pmAcceptance === "VALID") {
      remember({ observationId: `goal-git-custody:${row.id}:pm`, idempotencyKey: `goal-git-custody:${row.id}:pm`, stage: "PM_ACCEPTANCE", phase: "END", at, source: "GOAL_GIT_CUSTODY", provenance: "PROVEN" });
    }
  }
  return [...latest.values()];
}

/**
 * Read and derive VCLT using only existing Goal, GoalRepoBinding, AuditEvent,
 * GoalGitCustodyRevision, and lifecycle-closeout facts. No rows are written
 * and the caller cannot supply a replacement timestamp or acceptance verdict.
 */
export async function getGoalVclt(prisma: PrismaClient, goalId: string, workspaceId: string, options: { now?: number; evidenceMaxAgeMs?: number } = {}): Promise<GoalVcltReadback> {
  return (prisma as any).$transaction(async (tx: Tx) => {
    const goal = await tx.goal.findUnique({ where: { id: goalId } });
    if (!goal || goal.workspaceId !== workspaceId) throw new CloudDomainError("GOAL_NOT_FOUND", "goal was not found", 404);

    const [bindings, auditRows, closeout, disposition, custodyRevisions] = await Promise.all([
      tx.goalRepoBinding?.findMany ? tx.goalRepoBinding.findMany({ where: { goalId: goal.id, organizationId: goal.organizationId, workspaceId: goal.workspaceId }, orderBy: [{ boundAt: "asc" }, { id: "asc" }] }) : [],
      tx.auditEvent?.findMany ? tx.auditEvent.findMany({ where: { organizationId: goal.organizationId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }) : [],
      tx.goalLifecycleCloseout?.findFirst ? tx.goalLifecycleCloseout.findFirst({ where: { goalId: goal.id, organizationId: goal.organizationId, workspaceId: goal.workspaceId } }) : null,
      tx.goalLifecycleDisposition?.findFirst ? tx.goalLifecycleDisposition.findFirst({ where: { goalId: goal.id, organizationId: goal.organizationId, workspaceId: goal.workspaceId } }) : null,
      tx.goalGitCustodyRevision?.findMany ? tx.goalGitCustodyRevision.findMany({ where: { goalId: goal.id, organizationId: goal.organizationId, workspaceId: goal.workspaceId }, orderBy: [{ observedAt: "asc" }, { id: "asc" }] }) : [],
    ]);

    const observations: VcltObservation[] = [];
    for (const binding of bindings ?? []) {
      const boundAt = timestamp(binding?.boundAt);
      if (!boundAt || typeof binding?.id !== "string") continue;
      observations.push({ observationId: `goal-repo-binding:${binding.id}`, idempotencyKey: `goal-repo-binding:${binding.id}`, stage: "ADMISSION_CONTEXT", phase: "END", at: boundAt, source: "GOAL_REPO_BINDING", provenance: "PROVEN" });
    }
    if (disposition) {
      const terminalAt = timestamp(disposition.terminalAt);
      if (terminalAt) observations.push({ observationId: `goal-disposition:${disposition.id}:start`, idempotencyKey: `goal-disposition:${disposition.id}:start`, stage: "CLOSEOUT_TRANSITION", phase: "START", at: terminalAt, source: "LIFECYCLE", provenance: "PROVEN" });
    }
    if (closeout) {
      const closedAt = timestamp(closeout.createdAt);
      if (closedAt) observations.push({ observationId: `goal-closeout:${closeout.id}`, idempotencyKey: `goal-closeout:${closeout.id}`, stage: "CLOSEOUT_TRANSITION", phase: "END", at: closedAt, source: "LIFECYCLE", provenance: "PROVEN" });
    }
    const scopedAuditRows = (auditRows ?? []).filter((row: any) => row.resourceId === goal.id || record(row.metadata)?.goalId === goal.id);
    const auditFacts = scopedAuditRows.map((row: any) => rowAuditFact(row)).filter((item: VcltAuditFact | null): item is VcltAuditFact => item !== null);
    const bridgeFacts = collectBridgeFacts(scopedAuditRows);
    observations.push(...observationsFromCustodyRevisions(custodyRevisions ?? []));
    const derivation = deriveVerifiedCapabilityLeadTime({
      goalStartedAt: timestamp(goal.createdAt),
      observations,
      auditEvents: auditFacts,
      executionEvents: bridgeFacts.executionEvents,
      evidence: bridgeFacts.evidence,
      now: options.now,
      evidenceMaxAgeMs: options.evidenceMaxAgeMs,
    });
    return {
      contractVersion: "VCLT_PM_READBACK_V1",
      authority: "CLOUD_AUTHORITATIVE",
      source: "cloud_control_plane",
      goalId: goal.id,
      workspaceId: goal.workspaceId,
      organizationId: goal.organizationId,
      vclt: derivation,
      acceptanceAuthority: "PM_ONLY_OUTSIDE_READBACK",
    };
  });
}
