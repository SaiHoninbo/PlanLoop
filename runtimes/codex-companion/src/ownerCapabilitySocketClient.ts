import { randomUUID } from "node:crypto";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  OWNER_CAPABILITY_FALLBACK_OPERATION,
  OWNER_CAPABILITY_FALLBACK_REQUEST_ID,
  OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE,
  OWNER_CAPABILITY_PROTOCOL_VERSION,
  OwnerCapabilityProtocolV1Error,
  assertLeaseUsable,
  parseCompanionOwnerBinding,
  parseOwnerCapabilityRequest,
  parseOwnerCapabilityResponse,
  type CompanionOwnerBinding,
  type OwnerCapabilityRequest,
  type OwnerCapabilityResponse,
  type OwnerCapabilityRejectionCode,
  type ExecutionOwnerV2Rejection,
  computePayloadDigest,
  computeWriterLeaseDigest,
  parseCandidateIntegrityRunEvidenceReadbackV1,
  parseCandidateVerifierGoalDagReevaluationReadbackV1,
  parseExecutionAdmissionBinding,
  parseExecutionOwnerV2Response,
  parseExecutionOwnerV2CompanionInventoryEvidence,
  parseWriterLease,
  type ExecutionAdmissionBinding,
  type WriterLease,
  type ExecutionOwnerV2Request,
  type ExecutionOwnerV2Response,
  type ExecutionOwnerV2CandidateIntegrityReadbackV1,
  type ExecutionOwnerV2PmAcceptanceReadbackV1,
  type MaterialOperationProposal,
  type PendingMaterialOperationEvent,
} from "@planloop/shared-contracts";
import type {
  AuthenticatedCloudMaterialAuthorizationContext,
  AuthenticatedCloudMaterialAuthorizationChannel,
} from "./authenticatedCloudMaterialAuthorizationAdapter.js";
import type { AuthenticatedCloudMaterialAuthorizationTransport } from "./authenticatedCloudRuntimeChannels.js";
import type { CompanionBridgeAuthorityIdentity } from "./stdioCompanionTransport.js";

export const OWNER_CAPABILITY_SOCKET_MAX_FRAME_BYTES = 64 * 1024;
export const OWNER_CAPABILITY_SOCKET_DEFAULT_TIMEOUT_MS = 10_000;
const MAX_REQUEST_TIMEOUT_MS = 30_000;
const CANDIDATE_VERIFY_REQUEST_WINDOW_MS = 28_000;
const MAX_UNIX_SOCKET_PATH_BYTES = 103;

export type OwnerCapabilitySocketClientErrorCode = OwnerCapabilityRejectionCode | ExecutionOwnerV2Rejection
  | "ADMISSION_MISMATCH"
  | "AUTHORITY_STALE"
  | "LEASE_NOT_ACTIVE"
  | "RELEASE_REJECTED"
  | "TRANSPORT_UNAVAILABLE"
  | "REQUEST_TIMEOUT"
  | "INVALID_RESPONSE"
  | "BINDING_MISMATCH"
  | "LOCAL_CONFIGURATION_INVALID";

/** Bounded, credential-free Companion client error. The socket path and frame are never included. */
export class OwnerCapabilitySocketClientError extends Error {
  constructor(readonly code: OwnerCapabilitySocketClientErrorCode) {
    super(code);
    this.name = "OwnerCapabilitySocketClientError";
  }
}

export interface OwnerCapabilitySocketClientOptions {
  /** Identity-only owner envelope delivered by Desktop. It carries no bearer or callback body. */
  readonly ownerBinding: CompanionOwnerBinding;
  /** Exact run correlation supplied by the same runtime owner as the binding. */
  readonly authority: CompanionBridgeAuthorityIdentity;
  /** Endpoint location only; it is not a credential or process-identity proof. */
  readonly socketPath?: string;
  readonly now?: () => number;
  readonly requestTimeoutMs?: number;
}

/**
 * Resolve the same per-user endpoint used by Desktop's OwnerCapabilitySocketAdapter.
 * The path locates the service; Desktop still validates every authority field,
 * and POSIX socket permissions do not authenticate another process at this UID.
 */
export function defaultOwnerCapabilitySocketPath(): string {
  return join(homedir(), "Library", "Application Support", "PlanLoop Desktop", "runtime", "owner-capability.sock");
}

/**
 * Typed Companion client for the three V1 material-authorization operations.
 * It performs one bounded newline-framed exchange per call and never retries a
 * consume. requestId is fresh per IPC exchange; consumptionRef remains the
 * stable Cloud idempotency identity supplied by the existing runtime adapter.
 */
export class OwnerCapabilitySocketClient implements AuthenticatedCloudMaterialAuthorizationTransport {
  private readonly ownerBinding: CompanionOwnerBinding;
  private readonly authority: CompanionBridgeAuthorityIdentity;
  private readonly socketPath: string;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;

  constructor(options: OwnerCapabilitySocketClientOptions) {
    this.now = options?.now ?? Date.now;
    const now = this.now();
    if (!Number.isFinite(now)) throw new OwnerCapabilitySocketClientError("LOCAL_CONFIGURATION_INVALID");
    try {
      this.ownerBinding = parseCompanionOwnerBinding(options?.ownerBinding, now);
    } catch {
      throw new OwnerCapabilitySocketClientError("OWNER_NOT_READY");
    }
    this.authority = options.authority;
    this.assertAuthorityBinding();

    const socketPath = options.socketPath ?? defaultOwnerCapabilitySocketPath();
    if (typeof socketPath !== "string"
      || !isAbsolute(socketPath)
      || socketPath.trim() !== socketPath
      || socketPath.includes("\u0000")
      || Buffer.byteLength(socketPath, "utf8") > MAX_UNIX_SOCKET_PATH_BYTES) {
      throw new OwnerCapabilitySocketClientError("LOCAL_CONFIGURATION_INVALID");
    }
    this.socketPath = socketPath;

    const requestTimeoutMs = options.requestTimeoutMs ?? OWNER_CAPABILITY_SOCKET_DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 100 || requestTimeoutMs > MAX_REQUEST_TIMEOUT_MS) {
      throw new OwnerCapabilitySocketClientError("LOCAL_CONFIGURATION_INVALID");
    }
    this.requestTimeoutMs = requestTimeoutMs;
  }

  /** A capability-only view without the client's binding, authority, or endpoint fields. */
  asTransport(): AuthenticatedCloudMaterialAuthorizationTransport {
    return Object.freeze({
      readContext: () => this.readContext(),
      request: (input: Parameters<AuthenticatedCloudMaterialAuthorizationChannel["request"]>[0]) => this.request(input),
      read: (input: Parameters<AuthenticatedCloudMaterialAuthorizationChannel["read"]>[0]) => this.read(input),
      consume: (input: Parameters<AuthenticatedCloudMaterialAuthorizationChannel["consume"]>[0]) => this.consume(input),
    });
  }

  async readContext(): Promise<AuthenticatedCloudMaterialAuthorizationContext> {
    const request = this.buildRequest("material.authorization.context.read");
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== "material.authorization.context.read") {
      throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    }
    const context = response.context;
    const authenticatedContext: AuthenticatedCloudMaterialAuthorizationContext = {
      authenticated: true,
      organizationId: context.organizationId,
      workspaceId: context.workspaceId,
      sessionId: context.sessionId,
      deviceId: context.deviceId,
      repositoryId: context.repositoryId,
      goalId: context.goalId,
      authorityRevision: context.authorityRevision,
      expiresAt: context.contextExpiresAt,
      capabilityReference: context.capabilityReference,
    };
    this.assertCurrentContext(authenticatedContext);
    return authenticatedContext;
  }

  async read(input: Parameters<AuthenticatedCloudMaterialAuthorizationChannel["read"]>[0]): Promise<unknown> {
    this.assertCurrentContext(input.context);
    const request = this.buildRequest("material.authorization.read", { grant: input.grant });
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== "material.authorization.read") {
      throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    }
    return response.grant;
  }

  async requestMaterialOperation(proposal: MaterialOperationProposal): Promise<PendingMaterialOperationEvent> {
    const request = this.buildRequest("material.authorization.request", { materialOperation: proposal });
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== "material.authorization.request") {
      throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    }
    const event = response.event;
    const binding = this.currentBinding(this.now());
    const createdAt = Date.parse(event.createdAt);
    const expiresAt = Date.parse(event.expiresAt);
    if (event.source !== "CLOUD_AUTHORITATIVE"
      || event.organizationId !== binding.organizationId
      || event.workspaceId !== binding.workspaceId
      || event.sessionId !== binding.sessionId
      || event.deviceId !== binding.deviceId
      || event.repositoryId !== binding.repositoryId
      || event.goalId !== binding.goalId
      || event.authorityRevision !== binding.authorityRevision
      || event.operation !== proposal.operation
      || event.targetDescription !== proposal.targetDescription
      || event.scopeDescription !== proposal.scopeDescription
      || event.planDescription !== proposal.planDescription
      || !Number.isFinite(createdAt) || !Number.isFinite(expiresAt)
      || createdAt > this.now() + 5_000 || expiresAt <= this.now() || expiresAt - createdAt > 5 * 60_000) {
      throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    }
    return event;
  }

  async request(
    input: Parameters<AuthenticatedCloudMaterialAuthorizationChannel["request"]>[0],
  ): Promise<PendingMaterialOperationEvent> {
    this.assertCurrentContext(input.context);
    return this.requestMaterialOperation(input.proposal);
  }

  async consume(input: Parameters<AuthenticatedCloudMaterialAuthorizationChannel["consume"]>[0]): Promise<unknown> {
    this.assertCurrentContext(input.context);
    const request = this.buildRequest("material.authorization.consume", {
      grant: input.grant,
      consumptionRef: input.consumptionRef,
      consumedBy: input.consumedBy,
      consumedAt: input.consumedAt,
    });
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== "material.authorization.consume") {
      throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    }
    return response.grant;
  }

  private buildRequest(
    operation: OwnerCapabilityRequest["operation"],
    operationFields: Record<string, unknown> = {},
  ): OwnerCapabilityRequest {
    const now = this.now();
    if (!Number.isFinite(now)) throw new OwnerCapabilitySocketClientError("LOCAL_CONFIGURATION_INVALID");
    const binding = this.currentBinding(now);
    const requestedAt = new Date(now);
    const requestExpiresAt = new Date(now + this.requestTimeoutMs);
    if (!Number.isFinite(requestedAt.getTime()) || !Number.isFinite(requestExpiresAt.getTime())) {
      throw new OwnerCapabilitySocketClientError("LOCAL_CONFIGURATION_INVALID");
    }
    const envelope = {
      protocolVersion: OWNER_CAPABILITY_PROTOCOL_VERSION,
      requestId: randomUUID(),
      runId: this.authority.executionRunId,
      bindingId: binding.bindingId,
      sessionId: binding.sessionId,
      repositoryId: binding.repositoryId,
      goalId: binding.goalId,
      authorityRevision: binding.authorityRevision,
      capabilityReference: OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE,
      requestedAt: requestedAt.toISOString(),
      requestExpiresAt: requestExpiresAt.toISOString(),
      operation,
      ...operationFields,
    };
    try {
      return parseOwnerCapabilityRequest(envelope, new Date(now));
    } catch (error) {
      if (error instanceof OwnerCapabilityProtocolV1Error) {
        throw new OwnerCapabilitySocketClientError(error.code);
      }
      throw new OwnerCapabilitySocketClientError("INVALID_REQUEST");
    }
  }

  private currentBinding(now: number): CompanionOwnerBinding {
    try {
      const binding = parseCompanionOwnerBinding(this.ownerBinding, now);
      this.assertAuthorityBinding(binding);
      if (binding.capabilityReferences.materialAuthorization !== OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE) {
        throw new Error("capability reference mismatch");
      }
      return binding;
    } catch {
      throw new OwnerCapabilitySocketClientError("OWNER_NOT_READY");
    }
  }

  private assertAuthorityBinding(binding: CompanionOwnerBinding = this.ownerBinding): void {
    if (!this.authority
      || binding.goalVersionId !== this.authority.goalVersionId
      || binding.goalRepoBindingId !== this.authority.repositoryBindingId
      || binding.expectedHead !== this.authority.expectedHead
      || binding.authorityRevision !== this.authority.authorityRevision
      || binding.writerLeaseId !== this.authority.leaseId
      || binding.writerEpoch !== this.authority.epoch
      || binding.writerFencingToken !== this.authority.fencingToken) {
      throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    }
  }

  private assertCurrentContext(context: AuthenticatedCloudMaterialAuthorizationContext): void {
    const now = this.now();
    const binding = this.currentBinding(now);
    const expiresAt = typeof context?.expiresAt === "string" ? Date.parse(context.expiresAt) : Number.NaN;
    if (!Number.isFinite(now)
      || context?.authenticated !== true
      || context.organizationId !== binding.organizationId
      || context.workspaceId !== binding.workspaceId
      || context.sessionId !== binding.sessionId
      || context.deviceId !== binding.deviceId
      || context.repositoryId !== binding.repositoryId
      || context.goalId !== binding.goalId
      || context.authorityRevision !== binding.authorityRevision
      || context.capabilityReference !== OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE
      || !Number.isFinite(expiresAt)
      || expiresAt <= now) {
      throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    }
  }

  private async exchange(request: OwnerCapabilityRequest): Promise<OwnerCapabilityResponse> {
    const frame = Buffer.from(`${JSON.stringify(request)}\n`, "utf8");
    // The Desktop server reads at most 64 KiB before the newline.
    if (frame.byteLength - 1 >= OWNER_CAPABILITY_SOCKET_MAX_FRAME_BYTES) {
      throw new OwnerCapabilitySocketClientError("INVALID_REQUEST");
    }

    const response = await this.exchangeFrame(frame, parseOwnerCapabilityResponse);
    const isUncorrelatedTransportRejection = response.result === "REJECTED"
      && response.requestId === OWNER_CAPABILITY_FALLBACK_REQUEST_ID
      && response.operation === OWNER_CAPABILITY_FALLBACK_OPERATION;
    if (!isUncorrelatedTransportRejection
      && (response.requestId !== request.requestId || response.operation !== request.operation)) {
      throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    }
    if (response.result === "REJECTED") {
      throw new OwnerCapabilitySocketClientError(response.errorCode);
    }
    return response;
  }

  /** Shared bounded newline framing for the V1 material protocol and the
   * separate V2 execution-owner callback protocol. The supplied parser owns
   * protocol semantics; this helper owns only socket lifecycle and framing. */
  exchangeProtocolRequest<T>(request: unknown, parseResponse: (value: unknown) => T, timeoutMs?: number): Promise<T> {
    const effectiveTimeoutMs = timeoutMs ?? this.requestTimeoutMs;
    if (!Number.isSafeInteger(effectiveTimeoutMs) || effectiveTimeoutMs < 100 || effectiveTimeoutMs > MAX_REQUEST_TIMEOUT_MS) {
      return Promise.reject(new OwnerCapabilitySocketClientError("INVALID_REQUEST"));
    }
    const frame = Buffer.from(`${JSON.stringify(request)}\n`, "utf8");
    if (frame.byteLength - 1 >= OWNER_CAPABILITY_SOCKET_MAX_FRAME_BYTES) {
      return Promise.reject(new OwnerCapabilitySocketClientError("INVALID_REQUEST"));
    }
    return this.exchangeFrame(frame, parseResponse, effectiveTimeoutMs, timeoutMs);
  }

  private exchangeFrame<T>(frame: Buffer, parseResponse: (value: unknown) => T, timeoutMs = this.requestTimeoutMs, absoluteTimeoutMs?: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const socket: Socket = connect(this.socketPath);
      let settled = false;
      let responseBytes = Buffer.alloc(0);
      let deadline: ReturnType<typeof setTimeout> | undefined;

      const finishWithError = (code: OwnerCapabilitySocketClientErrorCode): void => {
        if (settled) return;
        settled = true;
        if (deadline !== undefined) clearTimeout(deadline);
        socket.destroy();
        reject(new OwnerCapabilitySocketClientError(code));
      };

      if (absoluteTimeoutMs !== undefined) deadline = setTimeout(() => finishWithError("REQUEST_TIMEOUT"), absoluteTimeoutMs);
      socket.setTimeout(timeoutMs, () => finishWithError("REQUEST_TIMEOUT"));
      socket.once("connect", () => socket.end(frame));
      socket.on("error", () => finishWithError("TRANSPORT_UNAVAILABLE"));
      socket.on("end", () => {
        if (!settled) finishWithError("INVALID_RESPONSE");
      });
      socket.on("close", () => {
        if (!settled) finishWithError("TRANSPORT_UNAVAILABLE");
      });
      socket.on("data", (chunk: Buffer) => {
        if (settled) return;
        responseBytes = Buffer.concat([responseBytes, chunk]);
        const newline = responseBytes.indexOf(0x0a);
        if (newline < 0) {
          if (responseBytes.byteLength >= OWNER_CAPABILITY_SOCKET_MAX_FRAME_BYTES) {
            finishWithError("INVALID_RESPONSE");
          }
          return;
        }
        if (newline >= OWNER_CAPABILITY_SOCKET_MAX_FRAME_BYTES || newline + 1 !== responseBytes.byteLength) {
          finishWithError("INVALID_RESPONSE");
          return;
        }

        try {
          const decoded: unknown = JSON.parse(responseBytes.subarray(0, newline).toString("utf8"));
          const response = parseResponse(decoded);
          settled = true;
          if (deadline !== undefined) clearTimeout(deadline);
          socket.destroy();
          resolve(response);
        } catch (error) {
          if (error instanceof OwnerCapabilityProtocolV1Error) {
            finishWithError("INVALID_RESPONSE");
            return;
          }
          finishWithError("INVALID_RESPONSE");
        }
      });
    });
  }
}

export interface ExecutionOwnerV2SocketClientOptions {
  readonly framing: OwnerCapabilitySocketClient;
  readonly ownerBinding: CompanionOwnerBinding;
  readonly executionAdmissionBinding: ExecutionAdmissionBinding;
  readonly now?: () => number;
  readonly requestTimeoutMs?: number;
}

/**
 * V2 runtime-owner operations share the same secure socket framing as the
 * material-only V1 client, but retain their own exact wire contract. All
 * identity and proof material here is secret-free; HTTP credentials never
 * enter the Companion.
 */
export class ExecutionOwnerV2SocketClient {
  private readonly ownerBinding: CompanionOwnerBinding;
  private readonly admission: ExecutionAdmissionBinding;
  private writerLease: WriterLease;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private planVersionId: string | null = null;

  constructor(private readonly options: ExecutionOwnerV2SocketClientOptions) {
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.requestTimeoutMs ?? OWNER_CAPABILITY_SOCKET_DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > MAX_REQUEST_TIMEOUT_MS) {
      throw new OwnerCapabilitySocketClientError("LOCAL_CONFIGURATION_INVALID");
    }
    try {
      this.ownerBinding = parseCompanionOwnerBinding(options.ownerBinding, this.now());
      this.admission = parseExecutionAdmissionBinding(options.executionAdmissionBinding, this.now());
    } catch {
      throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    }
    const a = this.admission;
    const o = this.ownerBinding;
    this.writerLease = a.writerLease;
    if (a.ownerBindingId !== o.bindingId || a.workspaceId !== o.workspaceId || a.sessionId !== o.sessionId
      || a.organizationId !== o.organizationId || a.deviceId !== o.deviceId
      || a.repositoryId !== o.repositoryId || a.goalId !== o.goalId || a.goalVersionId !== o.goalVersionId
      || a.repositoryBindingId !== o.goalRepoBindingId || a.authorityRevision !== o.authorityRevision
      || a.writerLease.leaseId !== o.writerLeaseId
      || a.writerLease.epoch !== o.writerEpoch
      || a.writerLease.fencingToken !== o.writerFencingToken
      || a.writerLease.expectedHead.toLowerCase() !== o.expectedHead.toLowerCase()) {
      throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    }
  }

  /** Updates the lease digest sent with terminal proofs after the active host
   * accepts a renewal of this exact admission. */
  updateWriterLease(input: WriterLease): void {
    const previous = this.writerLease;
    let lease: WriterLease;
    try {
      lease = parseWriterLease(input);
      const now = this.now();
      assertLeaseUsable(previous, now, previous.fencingToken);
      assertLeaseUsable(lease, now, previous.fencingToken);
      const withPreviousWindow = { ...lease, expiresAt: previous.expiresAt, renewBy: previous.renewBy };
      if (computeWriterLeaseDigest(withPreviousWindow) !== computeWriterLeaseDigest(previous)
        || Date.parse(lease.expiresAt) <= Date.parse(previous.expiresAt)
        || Date.parse(lease.renewBy) <= Date.parse(previous.renewBy)) {
        throw new Error("writer lease renewal does not match the current admission");
      }
    } catch {
      throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    }
    this.writerLease = lease;
  }

  async readRuntimeContext(input: { readonly planVersionId: string; readonly requestedPaths: readonly string[] }): Promise<Record<string, unknown>> {
    if (typeof input.planVersionId !== "string" || input.planVersionId.length === 0) throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    const request = this.request("execution.runtime-context.read", input.planVersionId, { requestedPaths: [...input.requestedPaths] });
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== request.operation) throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    return response.payload;
  }

  async readAuthority(): Promise<Record<string, unknown>> {
    const planVersionId = this.requirePlanVersionId();
    const request = this.request("execution.authority.read", planVersionId);
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== request.operation) throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    return response.payload;
  }

  async readCandidateIntegrityRunEvidenceReadback(): Promise<ExecutionOwnerV2CandidateIntegrityReadbackV1> {
    return this.candidateIntegrity("execution.candidate-integrity.readback");
  }

  /** Ask the owner to verify the exact admitted candidate, then validate its readback. */
  async verifyCandidateIntegrity(): Promise<ExecutionOwnerV2CandidateIntegrityReadbackV1> {
    return this.candidateIntegrity("execution.candidate-integrity.verify");
  }

  private async candidateIntegrity(
    operation: "execution.candidate-integrity.readback" | "execution.candidate-integrity.verify",
  ): Promise<ExecutionOwnerV2CandidateIntegrityReadbackV1> {
    const planVersionId = this.requirePlanVersionId();
    const jobId = this.admission.engineeringExecutionJobId;
    if (!jobId) throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    const request = this.request(operation, planVersionId, { jobId });
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== request.operation) throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    const envelope = response.payload as unknown as ExecutionOwnerV2CandidateIntegrityReadbackV1;
    if (envelope.state === "ABSENT") return Object.freeze(envelope);
    const readback = parseCandidateIntegrityRunEvidenceReadbackV1(envelope.candidateIntegrityRunEvidenceReadbackV1);
    const scope = readback.scope;
    if (scope.organizationId !== this.ownerBinding.organizationId
      || scope.workspaceId !== this.ownerBinding.workspaceId
      || scope.sessionId !== this.ownerBinding.sessionId
      || scope.goalId !== this.ownerBinding.goalId
      || scope.goalVersionId !== this.ownerBinding.goalVersionId
      || scope.repositoryId !== this.ownerBinding.repositoryId
      || scope.repositoryBindingId !== this.ownerBinding.goalRepoBindingId
      || scope.authorityRevision !== this.ownerBinding.authorityRevision
      || scope.jobId !== jobId
      || scope.executionRunId !== this.admission.writerLease.executionRunId) {
      throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    }
    const goalDagReadback = response.payload.postWriteGoalDagReevaluationV1 === undefined
      ? null
      : parseCandidateVerifierGoalDagReevaluationReadbackV1(response.payload.postWriteGoalDagReevaluationV1);
    if (goalDagReadback) {
      const dagScope = goalDagReadback.scope;
      if (dagScope.organizationId !== this.ownerBinding.organizationId
        || dagScope.workspaceId !== this.ownerBinding.workspaceId
        || dagScope.sessionId !== this.ownerBinding.sessionId
        || dagScope.deviceId !== this.ownerBinding.deviceId
        || dagScope.goalId !== this.ownerBinding.goalId
        || dagScope.goalVersionId !== this.ownerBinding.goalVersionId
        || dagScope.repositoryId !== this.ownerBinding.repositoryId
        || dagScope.repositoryBindingId !== this.ownerBinding.goalRepoBindingId
        || dagScope.authorityRevision !== this.ownerBinding.authorityRevision
        || dagScope.jobId !== jobId
        || dagScope.executionRunId !== this.admission.writerLease.executionRunId
        || dagScope.writerLeaseId !== this.admission.writerLease.leaseId
        || dagScope.writerEpoch !== this.admission.writerLease.epoch
        || dagScope.writerFencingToken !== this.admission.writerLease.fencingToken) {
        throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
      }
    }
    return Object.freeze({
      state: "RECORDED",
      candidateIntegrityRunEvidenceReadbackV1: readback,
      postWriteGoalDagReevaluationV1: goalDagReadback,
    });
  }

  /** Read only the PM decision for this exact admitted Job/Run. This does not accept or close the Goal. */
  async readPmAcceptanceReadback(): Promise<ExecutionOwnerV2PmAcceptanceReadbackV1> {
    const planVersionId = this.requirePlanVersionId();
    const jobId = this.admission.engineeringExecutionJobId;
    if (!jobId) throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    const request = this.request("execution.pm-acceptance.readback", planVersionId, { jobId });
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== request.operation) throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    const readback = response.payload.pmAcceptanceReadbackV1 as ExecutionOwnerV2PmAcceptanceReadbackV1;
    if (readback.state === "RECORDED" && readback.acceptance.organizationId !== this.ownerBinding.organizationId) {
      throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    }
    return readback;
  }

  async recordTerminalAfterTurn(proof: { readonly threadId: string; readonly turnId: string; readonly status: "completed" | "interrupted" | "failed" | "cancelled"; readonly canonicalHead: string; readonly changedPaths: readonly string[]; readonly testSummary?: string; readonly buildSummary?: string; readonly candidateContentDigest?: string; readonly workspaceObservation?: { readonly branchRef: string | null; readonly worktreeStatusDigest: string | null; readonly worktreeState: "CLEAN" | "DIRTY"; readonly indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN"; readonly currentHead: string; readonly workspaceIdentity: { readonly pathDigest: string; readonly device: string; readonly inode: string } | null }; readonly companionInventory?: import("@planloop/shared-contracts").GoalGitCustodyObservationV2CompanionInventory; readonly companionInventoryStatus?: "PASS" | "PARTIAL" | "FAIL_CLOSED" }): Promise<void> {
    const planVersionId = this.requirePlanVersionId();
    const testSummary = proof.testSummary ?? null;
    const buildSummary = proof.buildSummary ?? null;
    if (proof.candidateContentDigest !== undefined && !/^[a-f0-9]{64}$/u.test(proof.candidateContentDigest)) {
      throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    }
    if (proof.workspaceObservation !== undefined) {
      const observation = proof.workspaceObservation;
      const workspaceIdentity = observation.workspaceIdentity;
      if (observation.currentHead.toLowerCase() !== proof.canonicalHead.toLowerCase()
        || (observation.branchRef !== null && !/^[A-Za-z0-9._/-]{1,255}$/u.test(observation.branchRef))
        || (observation.worktreeStatusDigest !== null && !/^[a-f0-9]{64}$/u.test(observation.worktreeStatusDigest))
        || !["CLEAN", "DIRTY"].includes(observation.worktreeState)
        || !["EMPTY", "CONTAMINATED", "UNKNOWN"].includes(observation.indexState)
        || (workspaceIdentity !== null && (!/^[a-f0-9]{64}$/u.test(workspaceIdentity.pathDigest)
          || !/^\d{1,32}$/u.test(workspaceIdentity.device) || !/^\d{1,32}$/u.test(workspaceIdentity.inode)))) {
        throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
      }
    }
    let companionInventory = proof.companionInventory === undefined
      ? undefined
      : parseExecutionOwnerV2CompanionInventoryEvidence(proof.companionInventory);
    let companionInventoryStatus = proof.companionInventoryStatus;
    if (companionInventory && !companionInventoryStatus) throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    if (!companionInventory && companionInventoryStatus === "PASS") throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    if (companionInventory && companionInventory.status !== companionInventoryStatus) throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    const terminalProofPayload = {
      threadId: proof.threadId,
      turnId: proof.turnId,
      status: proof.status,
      testSummary,
      buildSummary,
      ...(proof.candidateContentDigest !== undefined ? { candidateContentDigest: proof.candidateContentDigest } : {}),
      ...(proof.workspaceObservation !== undefined ? { workspaceObservation: proof.workspaceObservation } : {}),
    };
    const terminalProofDigest = computePayloadDigest(terminalProofPayload);
    const buildRequest = (): ExecutionOwnerV2Request => {
      const terminalProof = {
        threadId: proof.threadId,
        turnId: proof.turnId,
        status: proof.status,
        expectedLeaseDigest: computeWriterLeaseDigest(this.writerLease),
        terminalProofDigest,
        canonicalHead: proof.canonicalHead,
        changedPathsDigest: computePayloadDigest({ changedPaths: [...proof.changedPaths].sort() }),
        testSummary,
        buildSummary,
        ...(proof.candidateContentDigest !== undefined ? { candidateContentDigest: proof.candidateContentDigest } : {}),
        ...(proof.workspaceObservation !== undefined ? { workspaceObservation: proof.workspaceObservation } : {}),
        ...(companionInventoryStatus ? { companionInventoryStatus } : {}),
        ...(companionInventory ? { companionInventory } : {}),
      };
      return this.request("execution.authority.terminal", planVersionId, { terminalProof });
    };
    let request = buildRequest();
    if (Buffer.byteLength(`${JSON.stringify(request)}\n`, "utf8") > OWNER_CAPABILITY_SOCKET_MAX_FRAME_BYTES
      && (companionInventory || companionInventoryStatus)) {
      // Preserve the full legacy terminal proof, omit the whole V2 inventory,
      // and make the V2 evidence boundary explicitly incomplete. Nothing is
      // truncated and the V1 terminalProofDigest remains byte-for-byte based
      // on its original payload fields.
      companionInventory = undefined;
      companionInventoryStatus = "PARTIAL";
      request = buildRequest();
    }
    if (Buffer.byteLength(`${JSON.stringify(request)}\n`, "utf8") > OWNER_CAPABILITY_SOCKET_MAX_FRAME_BYTES) {
      throw new OwnerCapabilitySocketClientError("INVALID_REQUEST");
    }
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== request.operation) throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
  }

  private requirePlanVersionId(): string {
    if (!this.planVersionId) throw new OwnerCapabilitySocketClientError("BINDING_MISMATCH");
    return this.planVersionId;
  }

  private request(
    operation: ExecutionOwnerV2Request["operation"],
    planVersionId: string,
    operationFields: Record<string, unknown> = {},
  ): ExecutionOwnerV2Request {
    const now = this.now();
    if (!Number.isFinite(now)) throw new OwnerCapabilitySocketClientError("LOCAL_CONFIGURATION_INVALID");
    const owner = this.ownerBinding;
    const admission = this.admission;
    const lease = admission.writerLease;
    const requestWindowMs = operation === "execution.candidate-integrity.verify" ? CANDIDATE_VERIFY_REQUEST_WINDOW_MS : this.timeoutMs;
    const value = {
      protocolVersion: 2,
      requestId: randomUUID(),
      operation,
      requestedAt: new Date(now).toISOString(),
      requestExpiresAt: new Date(now + requestWindowMs).toISOString(),
      identity: {
        bindingId: owner.bindingId,
        admissionRequestId: admission.requestId,
        workspaceId: owner.workspaceId,
        sessionId: owner.sessionId,
        deviceId: owner.deviceId,
        repositoryId: owner.repositoryId,
        goalId: owner.goalId,
        authorityRevision: owner.authorityRevision,
        executionRunId: lease.executionRunId,
        goalVersionId: admission.goalVersionId,
        planVersionId,
        repositoryBindingId: admission.repositoryBindingId,
        leaseId: lease.leaseId,
        scopeDigest: lease.scopeDigest,
        expectedHead: lease.expectedHead,
        epoch: lease.epoch,
        fencingToken: lease.fencingToken,
      },
      ...operationFields,
    };
    this.planVersionId = planVersionId;
    return value as ExecutionOwnerV2Request;
  }

  private async exchange(request: ExecutionOwnerV2Request): Promise<ExecutionOwnerV2Response> {
    const response = await this.options.framing.exchangeProtocolRequest(
      request,
      value => parseExecutionOwnerV2Response(value, request),
      request.operation === "execution.candidate-integrity.verify" ? MAX_REQUEST_TIMEOUT_MS : undefined,
    );
    if (response.result === "REJECTED") {
      throw new OwnerCapabilitySocketClientError(response.errorCode as OwnerCapabilitySocketClientErrorCode);
    }
    return response;
  }
}
