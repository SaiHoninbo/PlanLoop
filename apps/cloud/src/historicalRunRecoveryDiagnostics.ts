import type { Prisma } from "@prisma/client";
import { computeWriterLeaseDigest, engineeringIntentDigest, parseEngineeringIntentByVersion } from "@planloop/shared-contracts";
import { canonicalizeApprovedRelativePaths, canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest } from "./executionScopeApprovalService.js";
import { createWriterLeaseLedgerReaderInTransaction, readWriterLeaseCustody } from "./writerLeaseRecoveryService.js";

/** Internal read-only observation for an already authenticated, workspace-scoped
 * administrator's stale Binding snapshot. NOT a recovery admission receipt. */
export async function readHistoricalRunRecoveryDiagnostics(tx: Prisma.TransactionClient, input: {
  organizationId: string; workspaceId: string; sessionId: string;
  membershipId: string; observerMembershipId: string; deviceId: string;
  repositoryId: string; bindingIds: readonly string[]; observedAt: Date;
}) {
  const { organizationId, workspaceId, sessionId, membershipId, observerMembershipId, deviceId, repositoryId, observedAt } = input;
  const scope = { organizationId, workspaceId };
  const nonAuthority = { authority: "NOT_PROVEN" as const, executionAuthority: false, automaticContinuation: false, processTermination: "NOT_PROVEN" as const, disposition: "NOT_EVALUATED" as const };
  const [member, assignment, jobs] = await Promise.all([
    tx.membership.findFirst({ where: { id: membershipId, workspaceId, workspace: { organizationId } }, select: { id: true, status: true, role: true, userId: true, user: { select: { active: true } } } }),
    tx.membershipRepositoryAssignment.findFirst({ where: { ...scope, membershipId, repositoryId }, select: { id: true } }),
    // Query RUNNING records directly: terminal history must not hide an orphan.
    tx.engineeringExecutionJob.findMany({
      where: { ...scope, repositoryId, targetDeviceId: deviceId, repositoryBindingId: { in: [...input.bindingIds] }, status: "RUNNING", repositoryBinding: { sessionId } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 5,
      select: { id: true, intentId: true, intentRevisionId: true, goalId: true, goalVersionId: true, repositoryBindingId: true, executionRunId: true, writerLeaseId: true, status: true, repositoryObservationId: true, repositoryObservationDigest: true, repositoryObservationHead: true, repositoryObservationBranch: true, startedAt: true, terminalAt: true, terminalResult: true },
    }),
  ]);
  const originalMembership = { membershipId, recordPresent: member !== null, status: member?.status ?? null, role: member?.role ?? null, userActive: member?.user.active ?? null, sameAsObserver: membershipId === observerMembershipId, repositoryAssignmentPresent: assignment !== null };
  const reader = createWriterLeaseLedgerReaderInTransaction(tx);
  const runs = [];
  for (const row of jobs.slice(0, 4)) {
    const { terminalResult, ...job } = row;
    const runScope = { ...scope, repositoryBindingId: job.repositoryBindingId };
    const goalScope = { ...scope, goalId: job.goalId };
    const jobScope = { ...goalScope, goalVersionId: job.goalVersionId, repositoryBindingId: job.repositoryBindingId };
    const base = { ...nonAuthority, job, terminalResultPresent: terminalResult !== null };
    try {
      const events = await reader.listEvents(runScope);
      // Replay the exact same ledger bytes before trusting even historical facts.
      const custody = await readWriterLeaseCustody({ listEvents: async () => events }, runScope, observedAt.getTime());
      const issueMatches = events.filter(event => event.action === "WRITER_LEASE_ISSUED" && job.repositoryObservationId !== null && event.admission?.requestId === job.repositoryObservationId);
      const issue = issueMatches.length === 1 ? issueMatches[0] : null;
      const receipt = issue?.admission;
      const [binding, intent, revision, goal, version, approval, activeApprovals, evidence, competingJob] = await Promise.all([
        tx.goalRepoBinding.findFirst({ where: { ...scope, id: job.repositoryBindingId, sessionId, repositoryId, goalId: job.goalId, goalVersionId: job.goalVersionId }, select: { id: true, authorityRevision: true, branch: true, inheritedHead: true, inheritedStatusDigest: true } }),
        tx.engineeringIntent.findFirst({ where: { ...scope, id: job.intentId, goalId: job.goalId }, select: { id: true, currentRevision: true, currentState: true } }),
        tx.engineeringIntentRevision.findFirst({ where: { ...scope, id: job.intentRevisionId, intentId: job.intentId }, select: { id: true, revisionNumber: true, payloadDigest: true, payload: true } }),
        tx.goal.findFirst({ where: { ...scope, id: job.goalId }, select: { id: true, status: true } }),
        tx.goalVersion.findFirst({ where: { ...goalScope, id: job.goalVersionId }, select: { id: true, version: true, status: true, contractDigest: true } }),
        receipt ? tx.executionScopeApprovalVersion.findFirst({ where: { ...jobScope, id: receipt.scopeApprovalId } }) : Promise.resolve(null),
        tx.executionScopeApprovalVersion.findMany({ where: { ...jobScope, status: "ACTIVE" }, select: { id: true }, take: 2 }),
        job.executionRunId ? tx.evidenceItem.findFirst({ where: { ...goalScope, OR: [{ scope: { path: ["jobId"], equals: job.id } }, { scope: { path: ["executionRunId"], equals: job.executionRunId } }] }, select: { id: true } }) : Promise.resolve(null),
        tx.engineeringExecutionJob.findFirst({ where: { ...scope, repositoryId, id: { not: job.id }, status: "RUNNING" }, select: { id: true } }),
      ]);
      let intentDigestVerified = false;
      if (revision) try { intentDigestVerified = engineeringIntentDigest(parseEngineeringIntentByVersion(revision.payload)) === revision.payloadDigest; } catch { /* historical bytes not verified */ }
      let scopeDigestVerified = false;
      if (approval) try {
        const plan = canonicalizeExecutionPlanPayload(approval.planPayload);
        const planDigest = executionPlanDigest(plan.bytes);
        const paths = canonicalizeApprovedRelativePaths(approval.allowedRelativePaths);
        scopeDigestVerified = planDigest === approval.planDigest && JSON.stringify(paths) === JSON.stringify(approval.allowedRelativePaths)
          && executionScopeDigest({ ...scope, goalId: job.goalId, goalVersionId: job.goalVersionId, repositoryBindingId: job.repositoryBindingId, planVersionId: approval.planVersionId, planDigest, scopeVersion: approval.scopeVersion, allowedRelativePaths: paths }) === approval.scopeDigest;
      } catch { /* historical bytes not verified */ }
      const lease = custody.lease;
      const admissionMatches = Boolean(issue && receipt && member && approval && binding && job.executionRunId && job.writerLeaseId
        && issue.actorUserId === member.userId && receipt.sessionId === sessionId && receipt.requestDigest === job.repositoryObservationDigest
        && receipt.scopeApprovalId === approval.id && receipt.scopeDigest === approval.scopeDigest
        && issue.lease.leaseId === job.writerLeaseId && issue.lease.executionRunId === job.executionRunId && issue.lease.ownerId === deviceId
        && issue.lease.repositoryBindingId === binding.id && issue.lease.scopeDigest === approval.scopeDigest
        && issue.lease.expectedHead.toLowerCase() === job.repositoryObservationHead?.toLowerCase()
        && binding.branch === job.repositoryObservationBranch && JSON.stringify(issue.lease.allowedRelativePaths) === JSON.stringify(approval.allowedRelativePaths));
      const custodyMatchesJob = Boolean(lease && job.executionRunId && lease.leaseId === job.writerLeaseId && lease.executionRunId === job.executionRunId && lease.ownerId === deviceId && lease.repositoryBindingId === job.repositoryBindingId);
      const custodyMatchesOriginalAdmission = Boolean(custodyMatchesJob && issue && lease
        && lease.epoch === issue.lease.epoch && lease.fencingToken === issue.lease.fencingToken
        && lease.expectedHead === issue.lease.expectedHead && lease.scopeDigest === issue.lease.scopeDigest
        && JSON.stringify(lease.allowedRelativePaths) === JSON.stringify(issue.lease.allowedRelativePaths));
      const terminals = events.filter(event => job.executionRunId !== null && event.lease.executionRunId === job.executionRunId && event.terminal != null);
      // Same narrowly scoped absence predicate as the normal recovery readback.
      // This is NOT proof that the process never ran or that the Run is recoverable.
      const dispatchedRunEvidenceClear = job.executionRunId !== null && job.terminalAt === null && terminalResult === null && evidence === null && competingJob === null && terminals.length === 0;
      runs.push({ ...base, binding, goal, goalVersion: version, intent, intentRevision: revision ? { id: revision.id, revisionNumber: revision.revisionNumber, payloadDigest: revision.payloadDigest, digestVerified: intentDigestVerified, currentRevisionMatches: intent?.currentRevision === revision.revisionNumber } : null,
        admission: { matchingRequestCount: issueMatches.length, recordMatchesOriginalJob: admissionMatches, requestId: receipt?.requestId ?? null, requestDigest: receipt?.requestDigest ?? null, sessionId: receipt?.sessionId ?? null, scopeApprovalId: receipt?.scopeApprovalId ?? null, scopeDigest: receipt?.scopeDigest ?? null, originalActorMatchesMembership: Boolean(issue && member && issue.actorUserId === member.userId), issuedLeaseDigest: issue ? computeWriterLeaseDigest(issue.lease) : null },
        activeScopeIds: activeApprovals.map(item => item.id),
        scopeApproval: approval ? { id: approval.id, status: approval.status, scopeVersion: approval.scopeVersion, planVersionId: approval.planVersionId, planDigest: approval.planDigest, scopeDigest: approval.scopeDigest, digestVerified: scopeDigestVerified, uniqueActiveScopeMatches: activeApprovals.length === 1 && activeApprovals[0].id === approval.id, allowedRelativePaths: approval.allowedRelativePaths.slice(0, 64), pathCount: approval.allowedRelativePaths.length, pathsTruncated: approval.allowedRelativePaths.length > 64 } : null,
        custody: { resolutionStatus: custody.resolutionStatus, writerAuthority: custody.writerAuthority, reason: custody.reason, currentEpoch: custody.currentEpoch, currentFencingToken: custody.currentFencingToken, renewalAfterRenewByObserved: custody.renewalAfterRenewByObserved, matchesJob: custodyMatchesJob, matchesOriginalAdmission: custodyMatchesOriginalAdmission, recoveryId: custody.recovery?.recoveryId ?? null, lease: custodyMatchesJob && lease ? { leaseId: lease.leaseId, executionRunId: lease.executionRunId, epoch: lease.epoch, fencingToken: lease.fencingToken, digest: computeWriterLeaseDigest(lease), expectedHead: lease.expectedHead, scopeDigest: lease.scopeDigest, issuedAt: lease.issuedAt, renewBy: lease.renewBy, expiresAt: lease.expiresAt } : null },
        evidence: { dispatchedRunEvidenceClear, evidenceItemId: evidence?.id ?? null, competingRunningJobId: competingJob?.id ?? null, terminalLedgerEventCount: terminals.length, terminalLedgerEvents: terminals.slice(0, 16).map(event => ({ action: event.action, leaseId: event.lease.leaseId, terminalProofDigest: event.terminal?.terminalProofDigest ?? null, executionStatus: event.terminal?.executionStatus ?? null, terminalAt: event.terminal?.terminalAt ?? null })), terminalEventsTruncated: terminals.length > 16 },
      });
    } catch {
      runs.push({ ...base, reason: "HISTORICAL_RUN_OBSERVATION_UNAVAILABLE" as const, evidence: { dispatchedRunEvidenceClear: null } });
    }
  }
  return { ...nonAuthority, originalMembership, runs, coverage: { runningJobsTruncated: jobs.length > 4, bindingScope: "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY" as const } };
}
