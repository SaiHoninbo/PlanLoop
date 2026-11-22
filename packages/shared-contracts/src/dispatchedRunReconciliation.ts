/** Cloud custody facts for a read-only review of an already-dispatched Run. */
export interface DispatchedRunReconciliationReadbackV1 {
  readonly contractVersion: 1;
  readonly messageType: "execution.run.dispatched-reconciliation.readback";
  readonly observedAt: string;
  readonly jobId: string;
  readonly executionRunId: string;
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly repositoryId: string;
  readonly repositoryBindingId: string;
  readonly deviceId: string;
  readonly sessionId: string;
  readonly authorityRevision: number;
  readonly leaseId: string;
  readonly leaseEpoch: number;
  readonly leaseFencingToken: number;
  readonly approvedRelativePath: string;
  readonly expectedHead: string;
  readonly scopeDigest: string;
  readonly custody: {
    readonly status: "FENCE_REQUIRED" | "FENCED";
    readonly currentEpoch: number;
    readonly currentFencingToken: number;
    readonly recoveryId: string | null;
  };
  readonly executionAuthority: false;
}
