import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  BRIDGE_FEATURES,
  computePayloadDigest,
  isRelativePathWithinAllowedPath,
  parseExecutionAdmissionBinding,
  parseCompanionOwnerBinding,
  parseCapabilityHello,
  type CapabilityHello,
  type ExecutionAdmissionBinding,
  type ExecutionOwnerV2TrustedIntentProjection,
  type InformationGainAttemptV1,
  type InformationGainObservationV1,
  type CompanionOwnerBinding,
  parseControlAuthoritySnapshotV2,
} from "@planloop/shared-contracts";
import type { CompanionBridgeAuthorityIdentity, CompanionDirectiveExecutor } from "./stdioCompanionTransport.js";
import { createCompanionStdioSession } from "./stdioCompanionTransport.js";
import {
  createProductionManagedSourceMutationRuntime,
  type ManagedCompanionRuntime,
  type ManagedSourceMutationRuntime,
  type ManagedSourceMutationRuntimeInput,
  type ProductionManagedSourceMutationRuntimeInput,
} from "./managedCompanionRuntime.js";
import {
  ExecutionOwnerV2SocketClient,
  OwnerCapabilitySocketClient,
  OWNER_CAPABILITY_SOCKET_DEFAULT_TIMEOUT_MS,
} from "./ownerCapabilitySocketClient.js";
import { CloudWriterAuthorityAdapter, type CloudWriterLeaseReadback, type ManagedExecutionAuthority } from "./cloudAuthority.js";
import type { AuthoritativeWorkContextReader } from "./authoritativeWorkContext.js";
import type { CodexExecutionBinding } from "./executionBinding.js";
import type { DirectiveRequestEnvelopeV2 } from "@planloop/shared-contracts";
import type { AuthenticatedCloudMaterialAuthorizationTransport } from "./authenticatedCloudRuntimeChannels.js";
import type { TrustedDirectiveExecutionV2OwnerContext } from "./trustedDirectiveExecutionV2.js";
import type { ManagedExecutionRecoverySafetyVerifier } from "./managedExecutionWorkspace.js";
import { executionRunRecoveryRequestedPathsDigestV1 } from "./executionRunRecoveryStore.js";
import { CandidateBytesEscrowSinkV1 } from "./candidateBytesEscrowSinkV1.js";
import { FileExecutionRunRecoveryStoreV1 } from "./executionRunRecoveryStore.js";
import { verifyLocalWriterProcessGroupStoppedV1 } from "./localProcessRecoverySafety.js";
import { runCodexGoalAdoptionCommand } from "./codexGoalAdoption.js";
import { managedRunWorktreeBranch } from "./isolatedWorkspace.js";
import { runUnstartedRunObservationCommand } from "./unstartedRunObservation.js";
import { runDispatchedRunObservationCommand } from "./dispatchedRunObservation.js";

const MAX_CONSTRUCTION_BOOTSTRAP_FRAME_BYTES = 256 * 1024;

function safeProtocolDiagnostic(error: Error): string {
  const candidate = error.message.split(":", 1)[0] ?? "";
  return /^(?:CODEX|COMPANION|EXECUTION_OWNER_V2|TRUSTED_DIRECTIVE|SOURCE_MUTATION|OWNER|CAPABILITY|LEASE|MANAGED|AUTHORITY|INVALID|REQUEST|INTERNAL|UNAUTHORIZED|BINDING)_[A-Z0-9_]{1,96}$/u.test(candidate)
    ? candidate
    : "COMPANION_PROTOCOL_REJECTED";
}

export interface CompanionProcessRuntimeOwnerInput {
  /** Desktop callback channel; no bearer or Cloud credential crosses this seam. */
  readonly materialAuthorization: AuthenticatedCloudMaterialAuthorizationTransport;
}

/** Read-only ACC-2 sidecar exchanged over the existing Desktop-owned stdio pipe. */
export interface CompanionSemanticProgressReadRequestV1 {
  readonly contractVersion: 1;
  readonly messageType: "semantic.progress.read.request";
  readonly requestId: string;
  readonly scope: {
    readonly organizationId: string;
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly deviceId: string;
    readonly goalId: string;
    readonly goalVersionId: string;
    readonly goalVersionDigest: string;
    readonly repositoryId: string;
    readonly repositoryBindingId: string;
    readonly jobId: string;
    readonly executionRunId: string;
    readonly authorityRevision: number;
  };
  readonly baselineSemanticRevision: number;
  readonly attempt: InformationGainAttemptV1;
}

export interface CompanionSemanticProgressReadResponseV1 {
  readonly contractVersion: 1;
  readonly messageType: "semantic.progress.read.response";
  readonly requestId: string;
  readonly scope: CompanionSemanticProgressReadRequestV1["scope"];
  readonly attempt: InformationGainAttemptV1;
  readonly observedThrough: string;
  readonly gains: InformationGainObservationV1["gains"];
  readonly sharedGoalProgressV1?: InformationGainObservationV1["sharedGoalProgressV1"];
}

/** One-way, non-authorizing request for Desktop to persist a device-signed Shadow attempt report. */
export interface CompanionSemanticProgressAttemptReportRequestV1 {
  readonly contractVersion: 1;
  readonly messageType: "semantic.progress.attempt.report.request";
  readonly requestId: string;
  readonly nonce: string;
  readonly issuedAt: string;
  readonly scope: CompanionSemanticProgressReadRequestV1["scope"];
  readonly baselineSemanticRevision: number;
  readonly attempt: InformationGainAttemptV1;
}

/**
 * Desktop-owned Companion process entrypoint.  The owner supplies the
 * already-authenticated runtime factory and exact Cloud readback; this module
 * never discovers credentials or manufactures authority from argv/env.
 */
export interface CompanionProcessOwnerInput {
  /** Material/legacy runtime factory. It is needed only by the V1/material surface. */
  readonly createRuntime?: (owner: CompanionProcessRuntimeOwnerInput) => ManagedCompanionRuntime | Promise<ManagedCompanionRuntime>;
  /** Source-mutation factory; it receives no credential or MaterialAuthorization capability. */
  readonly createSourceMutationRuntime?: (ownerContext?: TrustedDirectiveExecutionV2OwnerContext) => ManagedSourceMutationRuntime | Promise<ManagedSourceMutationRuntime>;
  /** Per-run evidence capture using the existing checkpoint; missing means explicit NOT_PROVEN compatibility mode. */
  readonly createExecutorEvidenceCapture?: ManagedSourceMutationRuntimeInput["createExecutorEvidenceCapture"];
  /** Trusted OS/Supervisor process identity reader; missing evidence cannot qualify for orphan disposition. */
  readonly executorProcessIdentityReader?: NonNullable<ProductionManagedSourceMutationRuntimeInput["executorProcessIdentityReader"]>;
  /** Trusted OS/Supervisor process-tree verifier; absent keeps recovery fail-closed. */
  readonly recoverySafetyVerifier?: ManagedExecutionRecoverySafetyVerifier;
  /** Exact Cloud-backed owner binding; no credentials or callback bodies cross the child boundary. */
  readonly ownerBinding: CompanionOwnerBinding;
  /** Per-run Cloud admission result. When present it is the source of execution identity and lease fields. */
  readonly executionAdmissionBinding?: ExecutionAdmissionBinding;
  /** Legacy construction seam; ignored when a per-run admission binding is supplied. */
  readonly authority?: CompanionBridgeAuthorityIdentity;
  /** Local endpoint location only; the Desktop service remains the authority owner. */
  readonly ownerCapabilitySocketPath?: string;
  readonly ownerCapabilityRequestTimeoutMs?: number;
  /** Exactly one of input or inputLines may be supplied. Bootstrap passes its existing iterator here. */
  readonly input: Readable;
  readonly inputLines?: AsyncIterable<string>;
  readonly output: Writable;
  readonly localCapabilities?: CapabilityHello;
  /** Validated capability.hello already consumed by the bootstrap reader. */
  readonly initialPeerCapabilities?: CapabilityHello;
  readonly executeDirective?: CompanionDirectiveExecutor;
  /** Owner-held Cloud/runtime context for V2. Missing context keeps V2 fail-closed. */
  readonly trustedDirectiveV2OwnerContext?: (request: DirectiveRequestEnvelopeV2) => Promise<TrustedDirectiveExecutionV2OwnerContext>;
  /** Packaged Desktop launch requires its private durable checkpoint store for V2 closeout. */
  readonly requireDurableV2ContinuationCheckpoint?: boolean;
  readonly now?: () => number;
  readonly onProtocolError?: (error: Error) => void;
}

export async function runCompanionProcess(input: CompanionProcessOwnerInput): Promise<void> {
  if (!input || (typeof input.createRuntime !== "function"
      && typeof input.createSourceMutationRuntime !== "function"
      && input.executionAdmissionBinding === undefined)) {
    throw new Error("COMPANION_PROCESS_OWNER_REQUIRED: Desktop must provide an owner runtime factory");
  }
  const now = input.now?.() ?? Date.now();
  const ownerBinding = parseCompanionOwnerBinding(input.ownerBinding, now);
  const admissionBinding = input.executionAdmissionBinding
    ? parseExecutionAdmissionBinding(input.executionAdmissionBinding, now)
    : null;
  let currentWriterLease = admissionBinding?.writerLease ?? null;
  let authority: CompanionBridgeAuthorityIdentity;
  if (admissionBinding) {
    if (admissionBinding.ownerBindingId !== ownerBinding.bindingId
      || admissionBinding.organizationId !== ownerBinding.organizationId
      || admissionBinding.workspaceId !== ownerBinding.workspaceId
      || admissionBinding.sessionId !== ownerBinding.sessionId
      || admissionBinding.deviceId !== ownerBinding.deviceId
      || admissionBinding.repositoryId !== ownerBinding.repositoryId
      || admissionBinding.goalId !== ownerBinding.goalId
      || admissionBinding.goalVersionId !== ownerBinding.goalVersionId
      || admissionBinding.repositoryBindingId !== ownerBinding.goalRepoBindingId
      || admissionBinding.authorityRevision !== ownerBinding.authorityRevision) {
      throw new Error("COMPANION_PROCESS_ADMISSION_BINDING_MISMATCH: execution admission does not match the active owner binding");
    }
    const lease = admissionBinding.writerLease;
    authority = {
      goalVersionId: admissionBinding.goalVersionId,
      repositoryBindingId: admissionBinding.repositoryBindingId,
      executionRunId: lease.executionRunId,
      expectedHead: lease.expectedHead,
      authorityRevision: admissionBinding.authorityRevision,
      leaseId: lease.leaseId,
      epoch: lease.epoch,
      fencingToken: lease.fencingToken,
    };
  } else {
    if (!input.authority) {
      throw new Error("COMPANION_PROCESS_ADMISSION_BINDING_REQUIRED: execution identity must come from Cloud admission");
    }
    if (ownerBinding.goalVersionId !== input.authority.goalVersionId
      || ownerBinding.goalRepoBindingId !== input.authority.repositoryBindingId
      || ownerBinding.expectedHead !== input.authority.expectedHead
      || ownerBinding.authorityRevision !== input.authority.authorityRevision
      || ownerBinding.writerLeaseId !== input.authority.leaseId
      || ownerBinding.writerEpoch !== input.authority.epoch
      || ownerBinding.writerFencingToken !== input.authority.fencingToken) {
      throw new Error("COMPANION_PROCESS_OWNER_BINDING_MISMATCH: owner binding does not match Cloud authority");
    }
    authority = input.authority;
  }
  // This client only captures the Desktop-owned endpoint; it opens no socket
  // until material authorization is requested. Runtime construction itself is
  // deferred until a validated, explicit directive reaches the session.
  const ownerCapabilityClient = new OwnerCapabilitySocketClient({
    ownerBinding,
    authority,
    socketPath: input.ownerCapabilitySocketPath,
    requestTimeoutMs: input.ownerCapabilityRequestTimeoutMs ?? OWNER_CAPABILITY_SOCKET_DEFAULT_TIMEOUT_MS,
    now: input.now,
  });
  const executionOwnerClient = admissionBinding
    ? new ExecutionOwnerV2SocketClient({
      framing: ownerCapabilityClient,
      ownerBinding,
      executionAdmissionBinding: admissionBinding,
      now: input.now,
      requestTimeoutMs: input.ownerCapabilityRequestTimeoutMs ?? OWNER_CAPABILITY_SOCKET_DEFAULT_TIMEOUT_MS,
    })
    : null;
  let authorizedRecoveryRecordDigest: string | undefined;
  let runtimePromise: Promise<ManagedCompanionRuntime> | null = null;
  const createRuntime = (): Promise<ManagedCompanionRuntime> => {
    if (!input.createRuntime) throw new Error("COMPANION_MATERIAL_RUNTIME_UNAVAILABLE");
    if (!runtimePromise) {
      runtimePromise = Promise.resolve().then(() => input.createRuntime!({ materialAuthorization: ownerCapabilityClient.asTransport() }));
    }
    return runtimePromise;
  };
  const baseTrustedDirectiveV2OwnerContext = input.trustedDirectiveV2OwnerContext ?? (executionOwnerClient && admissionBinding
    ? async (request: DirectiveRequestEnvelopeV2): Promise<TrustedDirectiveExecutionV2OwnerContext> => {
      const payload = await executionOwnerClient.readRuntimeContext({
        planVersionId: request.identity.planVersionId,
        requestedPaths: request.allowedRelativePaths,
      });
      const branchRef = payload.branchRef;
      if (typeof branchRef !== "string") throw new Error("EXECUTION_OWNER_V2_BRANCH_READBACK_INVALID");
      const trustedIntent = payload.trustedIntent as ExecutionOwnerV2TrustedIntentProjection;
      const lease = admissionBinding.writerLease;
      const isolatedBranch = managedRunWorktreeBranch(lease.executionRunId);
      const recoveryRequestedPaths = [...trustedIntent.requestedPaths].sort();
      if (admissionBinding.recoveryRequired
        && (authorizedRecoveryRecordDigest === undefined
          || JSON.stringify(recoveryRequestedPaths) !== JSON.stringify(admissionBinding.recoveryRequestedPaths))) {
        throw new Error("COMPANION_RECOVERY_RECORD_NOT_APPROVED");
      }
      const recoveryIdentity = admissionBinding.engineeringExecutionJobId ? {
        goalId: admissionBinding.goalId,
        goalVersionId: admissionBinding.goalVersionId,
        jobId: admissionBinding.engineeringExecutionJobId,
        executionRunId: lease.executionRunId,
        repositoryId: admissionBinding.repositoryId,
        repositoryBindingId: admissionBinding.repositoryBindingId,
        deviceId: admissionBinding.deviceId,
        sessionId: admissionBinding.sessionId,
        authorityRevision: admissionBinding.authorityRevision,
        leaseId: lease.leaseId,
        leaseEpoch: lease.epoch,
        fencingToken: lease.fencingToken,
        expectedHead: lease.expectedHead,
        scopeDigest: lease.scopeDigest,
        allowedPathsDigest: computePayloadDigest([...lease.allowedRelativePaths].sort()),
        requestedPaths: recoveryRequestedPaths,
        requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(recoveryRequestedPaths),
      } : undefined;
      const candidateBytesRoot = process.env.PLANLOOP_CANDIDATE_BYTES_ROOT;
      if (!candidateBytesRoot) throw new Error("COMPANION_CANDIDATE_BYTES_ROOT_REQUIRED");
      const candidateBytesSink = new CandidateBytesEscrowSinkV1(candidateBytesRoot);
      return {
        // The V2 callback sends the verified intent projection without
        // duplicating the potentially larger approved path list. Recover that
        // immutable scope from the exact owner-accepted admission envelope.
        intent: {
          ...trustedIntent,
          approvedRelativePaths: [...admissionBinding.writerLease.allowedRelativePaths],
        } as TrustedDirectiveExecutionV2OwnerContext["intent"],
        ownerBinding,
        admissionBinding,
        readCandidateIntegrityRunEvidenceReadback: () => executionOwnerClient.readCandidateIntegrityRunEvidenceReadback(),
        verifyCandidateIntegrity: () => executionOwnerClient.verifyCandidateIntegrity(),
        readPmAcceptanceReadback: () => executionOwnerClient.readPmAcceptanceReadback(),
        capabilitySnapshot: parseControlAuthoritySnapshotV2(payload.capabilityPolicyV2),
        runBinding: {
          ...(admissionBinding.engineeringExecutionJobId
            ? { engineeringExecutionJobId: admissionBinding.engineeringExecutionJobId }
            : {}),
          goalId: admissionBinding.goalId,
          goalVersionId: admissionBinding.goalVersionId,
          repositoryBindingId: admissionBinding.repositoryBindingId,
          expectedBranch: branchRef,
          branchRef: isolatedBranch,
          ...(recoveryIdentity ? { recoveryIdentity } : {}),
          ...(admissionBinding.recoveryRequired
            ? { expectedRecoveryRecordDigest: authorizedRecoveryRecordDigest }
            : {}),
          execution: {
            goalVersionId: admissionBinding.goalVersionId,
            repositoryBindingId: admissionBinding.repositoryBindingId,
            executionRunId: lease.executionRunId,
            expectedHead: lease.expectedHead,
            leaseId: lease.leaseId,
            epoch: lease.epoch,
            fencingToken: lease.fencingToken,
          },
        },
        onCandidateBytesSnapshot: snapshot => candidateBytesSink.persist(snapshot),
      };
    }
    : undefined);
  const trustedDirectiveV2OwnerContext = baseTrustedDirectiveV2OwnerContext
    ? async (request: DirectiveRequestEnvelopeV2): Promise<TrustedDirectiveExecutionV2OwnerContext> => {
      const context = await baseTrustedDirectiveV2OwnerContext(request);
      if (!admissionBinding?.recoveryRequired) return context;
      const lease = admissionBinding.writerLease;
      const recoveryIdentity = context.runBinding.recoveryIdentity;
      const paths = admissionBinding.recoveryRequestedPaths;
      if (!authorizedRecoveryRecordDigest || !paths
        || JSON.stringify(request.allowedRelativePaths) !== JSON.stringify(paths)
        || !recoveryIdentity
        || recoveryIdentity.goalId !== admissionBinding.goalId
        || recoveryIdentity.goalVersionId !== admissionBinding.goalVersionId
        || recoveryIdentity.jobId !== admissionBinding.engineeringExecutionJobId
        || recoveryIdentity.executionRunId !== lease.executionRunId
        || recoveryIdentity.repositoryId !== admissionBinding.repositoryId
        || recoveryIdentity.repositoryBindingId !== admissionBinding.repositoryBindingId
        || recoveryIdentity.deviceId !== admissionBinding.deviceId
        || recoveryIdentity.sessionId !== admissionBinding.sessionId
        || recoveryIdentity.authorityRevision !== admissionBinding.authorityRevision
        || recoveryIdentity.leaseId !== lease.leaseId
        || recoveryIdentity.leaseEpoch !== lease.epoch
        || recoveryIdentity.fencingToken !== lease.fencingToken
        || recoveryIdentity.expectedHead !== lease.expectedHead
        || recoveryIdentity.scopeDigest !== lease.scopeDigest
        || recoveryIdentity.allowedPathsDigest !== computePayloadDigest([...lease.allowedRelativePaths].sort())
        || recoveryIdentity.requestedPathsDigest !== executionRunRecoveryRequestedPathsDigestV1(paths)
        || JSON.stringify(recoveryIdentity.requestedPaths) !== JSON.stringify(paths)) {
        throw new Error("COMPANION_RECOVERY_ADMISSION_BINDING_MISMATCH");
      }
      return { ...context, runBinding: { ...context.runBinding, expectedRecoveryRecordDigest: authorizedRecoveryRecordDigest } };
    }
    : undefined;
  const createSourceMutationRuntime = input.createSourceMutationRuntime ?? (executionOwnerClient && admissionBinding
    ? async (_ownerContext?: TrustedDirectiveExecutionV2OwnerContext): Promise<ManagedSourceMutationRuntime> => {
      const canonicalRepositoryPath = process.env.PLANLOOP_CANONICAL_REPOSITORY_PATH;
      const isolatedWorkspaceRoot = process.env.PLANLOOP_ISOLATED_WORKSPACE_ROOT;
      // Desktop already supplies this PlanLoop-managed, isolated location as
      // CODEX_HOME for the child process. Do not add a second path authority.
      const codexHomePath = process.env.CODEX_HOME;
      const runtimeDirectory = process.env.PLANLOOP_RUNTIME_DIRECTORY;
      if (!canonicalRepositoryPath || !isolatedWorkspaceRoot || !codexHomePath || !runtimeDirectory) {
        throw new Error("COMPANION_OWNER_RUNTIME_LOCATOR_NOT_READY");
      }
      const reader: AuthoritativeWorkContextReader = {
        read: async (_binding: CodexExecutionBinding): Promise<unknown> => {
          const payload = await executionOwnerClient.readAuthority();
          if (typeof payload.workContextBodyBase64 !== "string") throw new Error("EXECUTION_OWNER_V2_WORK_CONTEXT_INVALID");
          const raw = Buffer.from(payload.workContextBodyBase64, "base64");
          if (raw.length === 0 || raw.length > 512 * 1024 || raw.toString("base64") !== payload.workContextBodyBase64) {
            throw new Error("EXECUTION_OWNER_V2_WORK_CONTEXT_INVALID");
          }
          return JSON.parse(raw.toString("utf8")) as unknown;
        },
      };
      const authority: ManagedExecutionAuthority = {
        read: async (_binding: CodexExecutionBinding) => {
          const payload = await executionOwnerClient.readAuthority();
          const currentLease = currentWriterLease;
          if (!currentLease || !admissionBinding
            || currentLease.leaseId !== admissionBinding.writerLease.leaseId
            || currentLease.executionRunId !== admissionBinding.writerLease.executionRunId
            || currentLease.repositoryBindingId !== admissionBinding.writerLease.repositoryBindingId
            || currentLease.expectedHead !== admissionBinding.writerLease.expectedHead
            || currentLease.scopeDigest !== admissionBinding.writerLease.scopeDigest
            || currentLease.epoch !== admissionBinding.writerLease.epoch
            || currentLease.fencingToken !== admissionBinding.writerLease.fencingToken) {
            throw new Error("COMPANION_CURRENT_WRITER_LEASE_BINDING_MISMATCH");
          }
          return {
            repository: payload.repository as { head: string; changedPaths: readonly string[] },
            custody: {
              ...(payload.custody as Omit<CloudWriterLeaseReadback, "lease">),
              // Desktop verified the complete current Cloud custody record
              // against this immutable admission before returning its bounded
              // current-status projection. Preserve the complete admitted
              // lease scope locally without retransmitting it over the socket.
              lease: { ...currentLease, status: "ACTIVE" },
            } as CloudWriterLeaseReadback,
          };
        },
        recordTerminal: async (_binding, proof) => {
          const evidence = proof.terminalEvidence;
          if (!evidence) throw new Error("EXECUTION_OWNER_V2_TERMINAL_SCOPE_EVIDENCE_REQUIRED");
          await executionOwnerClient.recordTerminalAfterTurn({
            threadId: proof.threadId,
            turnId: proof.turnId,
            status: proof.status as "completed" | "interrupted" | "failed" | "cancelled",
            canonicalHead: evidence.canonicalHead,
            changedPaths: evidence.changedPaths,
            workspaceObservation: evidence.workspaceObservation,
            ...(evidence.companionInventory ? { companionInventory: evidence.companionInventory } : {}),
            ...(evidence.companionInventoryStatus ? { companionInventoryStatus: evidence.companionInventoryStatus } : {}),
            testSummary: proof.testSummary,
            buildSummary: proof.buildSummary,
            candidateContentDigest: proof.candidateContentDigest,
          });
        },
      };
      return createProductionManagedSourceMutationRuntime({
        canonicalRepositoryPath,
        isolatedWorkspaceRoot,
        codexHomePath,
        runtimeDirectory,
        reader,
        delegate: new CloudWriterAuthorityAdapter(authority),
        ...(input.createExecutorEvidenceCapture ? { createExecutorEvidenceCapture: input.createExecutorEvidenceCapture } : {}),
        ...(input.executorProcessIdentityReader ? { executorProcessIdentityReader: input.executorProcessIdentityReader } : {}),
        ...(input.recoverySafetyVerifier ? { recoverySafetyVerifier: input.recoverySafetyVerifier } : {}),
      });
    }
    : undefined);
  const session = createCompanionStdioSession({
    ...(input.createRuntime ? { createRuntime } : {}),
    ...(createSourceMutationRuntime ? { createSourceMutationRuntime } : {}),
    authority,
    ...(admissionBinding ? { initialWriterLease: admissionBinding.writerLease } : {}),
    ...(admissionBinding ? { onWriterLeaseUpdated: (lease: ExecutionAdmissionBinding["writerLease"]) => {
      const previous = currentWriterLease;
      if (!previous || lease.leaseId !== previous.leaseId || lease.executionRunId !== previous.executionRunId
        || lease.repositoryBindingId !== previous.repositoryBindingId || lease.ownerId !== previous.ownerId
        || lease.scopeDigest !== previous.scopeDigest || lease.expectedHead !== previous.expectedHead
        || JSON.stringify([...lease.allowedRelativePaths].sort()) !== JSON.stringify([...previous.allowedRelativePaths].sort())
        || lease.issuedAt !== previous.issuedAt || lease.epoch !== previous.epoch || lease.fencingToken !== previous.fencingToken
        || Date.parse(lease.expiresAt) <= Date.parse(previous.expiresAt)
        || Date.parse(lease.renewBy) <= Date.parse(previous.renewBy)) {
        throw new Error("COMPANION_CURRENT_WRITER_LEASE_RENEWAL_MISMATCH");
      }
      executionOwnerClient?.updateWriterLease(lease);
      currentWriterLease = lease;
    } } : {}),
    output: input.output,
    localCapabilities: input.localCapabilities,
    initialPeerCapabilities: input.initialPeerCapabilities,
    executeDirective: input.executeDirective,
    trustedDirectiveV2OwnerContext,
    requireDurableV2ContinuationCheckpoint: input.requireDurableV2ContinuationCheckpoint,
    now: input.now,
    onProtocolError: input.onProtocolError,
  });
  if (admissionBinding?.engineeringExecutionJobId) {
    const writeRecoveryObservation = (messageType: "execution.recovery.available" | "execution.recovery.blocked", fields: {
      jobId: string; executionRunId: string; leaseId: string; scopeDigest: string; expectedHead: string;
      requestedPaths: readonly string[]; phase: string; recoveryRecordDigest?: string; reason?: string;
    }): void => {
      input.output.write(`${JSON.stringify({ contractVersion: 1, messageType, ...fields })}\n`);
    };
    const codexHome = process.env.CODEX_HOME;
    const lease = admissionBinding.writerLease;
    const recoveryBlockedBase = {
      jobId: admissionBinding.engineeringExecutionJobId,
      executionRunId: lease.executionRunId,
      leaseId: lease.leaseId,
      scopeDigest: lease.scopeDigest,
      expectedHead: lease.expectedHead,
      requestedPaths: admissionBinding.recoveryRequestedPaths ?? [],
      phase: "NOT_FOUND",
    };
    if (codexHome && pathToFileURL(codexHome).protocol === "file:") {
      try {
        const store = new FileExecutionRunRecoveryStoreV1(join(codexHome, "planloop-execution-recovery-v1"));
        const record = await store.read(admissionBinding.writerLease.executionRunId);
        const exactRecord = record
          && record.identity.goalId === ownerBinding.goalId
          && record.identity.goalVersionId === admissionBinding.goalVersionId
          && record.identity.jobId === admissionBinding.engineeringExecutionJobId
          && record.identity.executionRunId === lease.executionRunId
          && record.identity.repositoryId === ownerBinding.repositoryId
          && record.identity.repositoryBindingId === admissionBinding.repositoryBindingId
          && record.identity.deviceId === ownerBinding.deviceId
          && record.identity.sessionId === ownerBinding.sessionId
          && record.identity.authorityRevision === ownerBinding.authorityRevision
          && record.identity.leaseId === lease.leaseId
          && record.identity.leaseEpoch === lease.epoch
          && record.identity.fencingToken === lease.fencingToken
          && record.identity.expectedHead.toLowerCase() === lease.expectedHead.toLowerCase()
          && record.identity.scopeDigest === lease.scopeDigest
          && record.identity.allowedPathsDigest === computePayloadDigest([...lease.allowedRelativePaths].sort())
          && record.identity.requestedPaths.every(requested => lease.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(requested, allowed)))
          && (!admissionBinding.recoveryRequired
            || JSON.stringify(record.identity.requestedPaths) === JSON.stringify(admissionBinding.recoveryRequestedPaths));
        if (exactRecord) {
          const processState = record.phase === "WORKSPACE_READY" && record.threadId === null && record.process === null && record.localProcess === null
            ? "SAFE_TO_RESUME"
            : record.phase === "PROCESS_STARTING" && record.localProcess === null
              ? "NOT_PROVEN"
            : await verifyLocalWriterProcessGroupStoppedV1(record);
          const reason = record.phase === "TERMINAL"
            ? "RUN_ALREADY_TERMINAL"
            : (record.threadId !== null || record.phase === "PROCESS_STARTING") && record.localProcess === null
              ? "PROCESS_IDENTITY_NOT_PROVEN"
              : processState === "WRITER_STILL_ACTIVE"
                ? "WRITER_PROCESS_GROUP_STILL_ACTIVE"
                : processState !== "SAFE_TO_RESUME"
                  ? "WRITER_PROCESS_GROUP_NOT_PROVEN"
                  : null;
          const messageType = reason ? "execution.recovery.blocked" : "execution.recovery.available";
          if (admissionBinding.recoveryRequired && !reason) authorizedRecoveryRecordDigest = record.recordDigest;
          writeRecoveryObservation(messageType, {
            jobId: record.identity.jobId,
            executionRunId: record.identity.executionRunId,
            leaseId: record.identity.leaseId,
            scopeDigest: record.identity.scopeDigest,
            expectedHead: record.identity.expectedHead,
            requestedPaths: record.identity.requestedPaths,
            phase: record.phase,
            ...(reason ? { reason } : { recoveryRecordDigest: record.recordDigest }),
          });
        } else if (admissionBinding.recoveryRequired) {
          writeRecoveryObservation("execution.recovery.blocked", {
            ...recoveryBlockedBase,
            reason: record ? "RECOVERY_RECORD_SCOPE_MISMATCH" : "RECOVERY_RECORD_UNAVAILABLE",
          });
        }
      } catch {
        // A corrupt, stale, or OS-unobservable recovery record never becomes a
        // resume hint. Cloud admission and the ordinary control path remain
        // independently fail-closed.
        if (admissionBinding.recoveryRequired) {
          writeRecoveryObservation("execution.recovery.blocked", { ...recoveryBlockedBase, reason: "RECOVERY_RECORD_UNREADABLE" });
        }
      }
    } else if (admissionBinding.recoveryRequired) {
      writeRecoveryObservation("execution.recovery.blocked", { ...recoveryBlockedBase, reason: "RECOVERY_STORE_UNAVAILABLE" });
    }
  }
  if (input.inputLines) await session.consumeLines(input.inputLines);
  else await session.consume(input.input);
}

/**
 * The bundled child bootstraps identity and per-run admission, then remains
 * idle until an explicit directive arrives. The one stdin iterator is handed
 * to the production process session after those bindings are accepted; runtime
 * construction stays lazy and startup never becomes execution.
 */
export function companionProcessCapabilityHello(now = Date.now()): CapabilityHello {
  const issuedAt = new Date(now).toISOString();
  return {
    contractVersion: 1,
    messageType: "capability.hello",
    nodeId: "planloop-companion",
    role: "EXECUTION_COMPANION",
    supportedVersions: [1, 2],
    features: [...BRIDGE_FEATURES],
    requiredFeatures: [],
    issuedAt,
    expiresAt: new Date(now + 300_000).toISOString(),
  };
}

function isDirectEntrypoint(): boolean {
  return process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
}

async function runBundledCompanionEntrypoint(): Promise<void> {
  process.stdout.write(`${JSON.stringify(companionProcessCapabilityHello())}\n`);
  // Keep exactly one readline/iterator for the lifetime of the child. Once
  // owner and admission are retained, the same iterator is handed to the
  // production stdio session so already-buffered frames remain ordered.
  const input = createBufferedLineIterator(process.stdin);
  const iterator = input.iterator;
  let activeOwnerBinding: CompanionOwnerBinding | null = null;
  let activeExecutionAdmissionBinding: ExecutionAdmissionBinding | null = null;
  let peerCapabilities: CapabilityHello | null = null;
  try {
    while (true) {
      const next = await iterator.next();
      if (next.done) break;
      const line = next.value;
      if (!line.trim()) continue;
      try {
      if (Buffer.byteLength(line, "utf8") > MAX_CONSTRUCTION_BOOTSTRAP_FRAME_BYTES) {
        throw new Error("COMPANION_BOOTSTRAP_FRAME_TOO_LARGE");
      }
      const value: unknown = JSON.parse(line);
      if (value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>).messageType === "capability.hello") {
        const parsed = parseCapabilityHello(value);
        if (parsed.role !== "PLANLOOP_CONTROL_PLANE") {
          throw new Error("COMPANION_BOOTSTRAP_PEER_ROLE_MISMATCH");
        }
        peerCapabilities = parsed;
      } else if (value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>).messageType === "owner.binding") {
        const binding = parseCompanionOwnerBinding(value);
        const previousOwnerBinding = activeOwnerBinding;
        const sameExecutionOwner = previousOwnerBinding !== null
          && previousOwnerBinding.bindingId === binding.bindingId
          && previousOwnerBinding.organizationId === binding.organizationId
          && previousOwnerBinding.workspaceId === binding.workspaceId
          && previousOwnerBinding.sessionId === binding.sessionId
          && previousOwnerBinding.deviceId === binding.deviceId
          && previousOwnerBinding.repositoryId === binding.repositoryId
          && previousOwnerBinding.goalId === binding.goalId
          && previousOwnerBinding.goalVersionId === binding.goalVersionId
          && previousOwnerBinding.goalRepoBindingId === binding.goalRepoBindingId
          && previousOwnerBinding.authorityRevision === binding.authorityRevision;
        activeOwnerBinding = binding;
        if (!sameExecutionOwner) activeExecutionAdmissionBinding = null;
        // The bundled child acknowledges only the validated identity envelope.
        // A real owner still constructs the runtime through runCompanionProcess;
        // no lease, grant, runtime, or execution is created here.
        process.stdout.write(`${JSON.stringify({
          contractVersion: 1,
          messageType: "owner.binding.accepted",
          bindingId: binding.bindingId,
          authorityRevision: binding.authorityRevision,
          expiresAt: binding.expiresAt,
        })}\n`);
        // Stay idle until the explicit Desktop admission arrives. Startup and
        // admission acknowledgement never construct a runtime or execute.
      } else if (value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>).messageType === "execution.admission.binding") {
        const admission = parseExecutionAdmissionBinding(value);
        const owner = activeOwnerBinding ? parseCompanionOwnerBinding(activeOwnerBinding) : null;
        if (!owner || admission.ownerBindingId !== owner.bindingId
          || admission.organizationId !== owner.organizationId
          || admission.workspaceId !== owner.workspaceId
          || admission.sessionId !== owner.sessionId
          || admission.deviceId !== owner.deviceId
          || admission.repositoryId !== owner.repositoryId
          || admission.goalId !== owner.goalId
          || admission.goalVersionId !== owner.goalVersionId
          || admission.repositoryBindingId !== owner.goalRepoBindingId
          || admission.authorityRevision !== owner.authorityRevision) {
          throw new Error("COMPANION_ADMISSION_BINDING_OWNER_MISMATCH");
        }
        activeExecutionAdmissionBinding = admission;
        const retainedAdmission = activeExecutionAdmissionBinding;
        if (!retainedAdmission) throw new Error("COMPANION_ADMISSION_BINDING_NOT_RETAINED");
        process.stdout.write(`${JSON.stringify({
          contractVersion: 1,
          messageType: "execution.admission.binding.accepted",
          requestId: retainedAdmission.requestId,
          executionRunId: retainedAdmission.writerLease.executionRunId,
          leaseId: retainedAdmission.writerLease.leaseId,
          scopeDigest: retainedAdmission.writerLease.scopeDigest,
          expectedHead: retainedAdmission.writerLease.expectedHead,
          expiresAt: retainedAdmission.writerLease.expiresAt,
        })}\n`);
        if (peerCapabilities) {
          await runCompanionProcess({
            ownerBinding: owner,
            executionAdmissionBinding: retainedAdmission,
            ownerCapabilitySocketPath: process.env.PLANLOOP_OWNER_CAPABILITY_SOCKET,
            input: process.stdin,
            inputLines: remainingLines(iterator),
            initialPeerCapabilities: peerCapabilities,
            localCapabilities: companionProcessCapabilityHello(),
            output: process.stdout,
            requireDurableV2ContinuationCheckpoint: true,
            onProtocolError: error => process.stderr.write(`${safeProtocolDiagnostic(error)}\n`),
          });
          return;
        }
      } else {
        throw new Error("COMPANION_BOOTSTRAP_MESSAGE_REJECTED");
      }
      } catch (error) {
        // Keep diagnostics bounded and secret-free; never turn malformed input
        // into a runtime, lease, grant, or execution attempt.
        const message = error instanceof Error ? error.message : "invalid companion bootstrap frame";
        process.stderr.write(`${message.slice(0, 512)}\n`);
      }
    }
  } finally {
    input.close();
  }
  // The construction-only bootstrap records validated authority only in
  // process memory. Runtime construction still requires the owner-supplied
  // callback composition consumed by runCompanionProcess.
}

function createBufferedLineIterator(readable: Readable): { iterator: AsyncIterator<string>; close(): void } {
  const reader = createInterface({ input: readable, crlfDelay: Infinity });
  const queued: string[] = [];
  const waiters: Array<(result: IteratorResult<string>) => void> = [];
  let closed = false;
  reader.on("line", line => {
    const waiter = waiters.shift();
    if (waiter) waiter({ done: false, value: line });
    else queued.push(line);
  });
  reader.on("close", () => {
    closed = true;
    while (waiters.length > 0) waiters.shift()!({ done: true, value: undefined });
  });
  return {
    iterator: {
      next: async () => {
        if (queued.length > 0) return { done: false, value: queued.shift()! };
        if (closed) return { done: true, value: undefined };
        return new Promise<IteratorResult<string>>(resolveNext => waiters.push(resolveNext));
      },
      return: async () => {
        reader.close();
        return { done: true, value: undefined };
      },
    },
    close: () => reader.close(),
  };
}

async function* remainingLines(iterator: AsyncIterator<string>): AsyncGenerator<string> {
  while (true) {
    const next = await iterator.next();
    if (next.done) return;
    yield next.value;
  }
}

if (isDirectEntrypoint()) {
  const mode = process.argv[2];
  const adoption = mode === "--prepare-provider-goal" || mode === "--observe-provider-goal" || mode === "--read-active-provider-goal";
  const observation = mode === "--observe-unstarted-run" ? runUnstartedRunObservationCommand
    : mode === "--observe-dispatched-run" ? runDispatchedRunObservationCommand : undefined;
  const launch = adoption ? runCodexGoalAdoptionCommand(mode) : (observation ?? runBundledCompanionEntrypoint)();
  launch.catch(error => {
    const message = error instanceof Error
      ? adoption || observation ? safeProtocolDiagnostic(error) : error.message
      : "companion bootstrap failed";
    process.stderr.write(`${message.slice(0, 512)}\n`);
    process.exitCode = 1;
  });
}
