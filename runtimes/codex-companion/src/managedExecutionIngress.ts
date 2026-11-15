import type { CodexAppServerTransport } from "./codexAppServerProcess.js";
import { CodexExecutionHost } from "./codexExecutionHost.js";
import type { CodexExecutionAdmission } from "./admission.js";
import {
  admitExecutionRequestPayload,
  parseExecutionRequestAdmissionInput,
  type ExecutionRequestAdmissionInput,
  type ExecutionRequestAdmissionResult,
} from "@planloop/shared-contracts";
import {
  ManagedExecutionWorkspaceLifecycle,
  type ManagedExecutionRunBinding,
  type ManagedExecutionWorkspaceContext,
  type VerifiedWriterLeaseTerminalEvidence,
} from "./managedExecutionWorkspace.js";
import type { CandidateBytesSnapshotV1 } from "./candidateBytesSnapshotV1.js";
import type { ExecutorEvidenceCapturePort, ExecutorEvidencePolicyV1 } from "./orphanDispositionEvidence.js";

export interface ManagedCodexExecutionIngressOptions {
  lifecycle: ManagedExecutionWorkspaceLifecycle;
  /** Construct the app-server transport only after lifecycle admission. */
  createTransport: (context: ManagedExecutionWorkspaceContext) => CodexAppServerTransport | Promise<CodexAppServerTransport>;
  /** Construct the existing admission adapter for the exact admitted binding. */
  createAdmission: (context: ManagedExecutionWorkspaceContext) => CodexExecutionAdmission | Promise<CodexExecutionAdmission>;
  /** Per-run checkpoint evidence capture supplied by the trusted runtime owner. */
  createExecutorEvidenceCapture?: (context: ManagedExecutionWorkspaceContext) => ExecutorEvidenceCapturePort;
}

export interface ManagedCodexExecutionContext {
  readonly workspace: ManagedExecutionWorkspaceContext;
  readonly host: CodexExecutionHost;
  readonly executionRequest: ManagedCodexExecutionRequest;
}

export interface ManagedCodexExecutionRequest {
  /** PM/user directive and explicit Goal/action/scope are admitted together. */
  readonly admission: ExecutionRequestAdmissionInput;
  /** The classifier result is exposed for evidence, never as execution authority. */
  readonly decision: ExecutionRequestAdmissionResult;
}

/**
 * Single write-capable Codex ingress. The lifecycle owns workspace creation,
 * Goal/worktree binding, custody readback, and canonical overlap checks. A
 * host is constructed only inside the admitted callback and is always pinned
 * to the isolated workspace with `requireIsolatedWorkspace: true`.
 */
export class ManagedCodexExecutionIngress {
  constructor(private readonly options: ManagedCodexExecutionIngressOptions) {}

  async run<T>(
    binding: ManagedExecutionRunBinding & { branchRef: string },
    executionRequest: unknown,
    callback: (context: ManagedCodexExecutionContext) => Promise<T>,
    onWriterLeaseScopeVerified?: (evidence: VerifiedWriterLeaseTerminalEvidence) => void | Promise<void>,
    onCandidateBytesSnapshot?: (snapshot: CandidateBytesSnapshotV1) => unknown | Promise<unknown>,
  ): Promise<T> {
    if (typeof callback !== "function") throw new Error("MANAGED_INGRESS_CALLBACK_REQUIRED: a managed execution callback is required.");

    const decision = admitExecutionRequestPayload(executionRequest);
    if (decision.executionRequest !== "YES") {
      throw new Error(`EXECUTION_REQUEST_NOT_ADMITTED: ${decision.reasonCodes.join(",")}`);
    }
    if (decision.decision === "BLOCKED_BY_MATERIAL_GATE") {
      throw new Error("EXECUTION_REQUEST_BLOCKED_BY_MATERIAL_GATE: the request is recognized but a material gate remains active.");
    }
    // Re-parse only after the result is positive. This gives the callback a
    // typed, sanitized request without making the classifier an authority.
    const requestAdmission = parseExecutionRequestAdmissionInput(executionRequest);
    if (typeof binding?.branchRef !== "string" || binding.branchRef.trim() === "") {
      throw new Error("GOAL_BRANCH_REQUIRED: managed write ingress requires a named Goal branch.");
    }

    return this.options.lifecycle.run(binding, async workspace => {
      const transport = await this.options.createTransport(workspace);
      const admission = await this.options.createAdmission(workspace);
      const executorEvidenceCapture = this.options.createExecutorEvidenceCapture?.(workspace);
      const executorEvidencePolicy: ExecutorEvidencePolicyV1 = executorEvidenceCapture
        ? { mode: "CAPTURE_REQUIRED", capture: executorEvidenceCapture }
        : { mode: "UNAVAILABLE", reasonCode: "SUPERVISOR_ADAPTER_NOT_CONNECTED" };
      if (!transport || typeof transport.request !== "function") throw new Error("MANAGED_INGRESS_TRANSPORT_REQUIRED: a Codex app-server transport is required.");
      if (!admission || typeof admission.admitTurnStart !== "function") throw new Error("MANAGED_INGRESS_ADMISSION_REQUIRED: an execution admission adapter is required.");

      const host = new CodexExecutionHost({
        binding: workspace.binding,
        ...(workspace.recoveryRecord?.threadId ? { resumeThreadId: workspace.recoveryRecord.threadId } : {}),
        ...(workspace.recoveryStore && workspace.recoveryRecord
          ? { executionRecovery: { store: workspace.recoveryStore, record: workspace.recoveryRecord } }
          : {}),
        repository: workspace.repository,
        lease: workspace.lease,
        transport,
        admission,
        repositoryPath: workspace.repositoryPath,
        isolatedWorkspace: workspace,
        requireIsolatedWorkspace: true,
        executorEvidencePolicy,
      });
      try {
        return await callback({ workspace, host, executionRequest: { admission: requestAdmission, decision } });
      } finally {
        await host.close();
      }
    }, onWriterLeaseScopeVerified, onCandidateBytesSnapshot);
  }
}
