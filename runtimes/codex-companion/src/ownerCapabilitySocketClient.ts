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
  parseCompanionOwnerBinding,
  parseOwnerCapabilityRequest,
  parseOwnerCapabilityResponse,
  type CompanionOwnerBinding,
  type OwnerCapabilityRequest,
  type OwnerCapabilityResponse,
  type OwnerCapabilityRejectionCode,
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
const MAX_UNIX_SOCKET_PATH_BYTES = 103;

export type OwnerCapabilitySocketClientErrorCode = OwnerCapabilityRejectionCode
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
      read: (input: Parameters<AuthenticatedCloudMaterialAuthorizationChannel["read"]>[0]) => this.read(input),
      consume: (input: Parameters<AuthenticatedCloudMaterialAuthorizationChannel["consume"]>[0]) => this.consume(input),
    });
  }

  async readContext(): Promise<AuthenticatedCloudMaterialAuthorizationContext> {
    const request = this.request("material.authorization.context.read");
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
    const request = this.request("material.authorization.read", { grant: input.grant });
    const response = await this.exchange(request);
    if (response.result !== "OK" || response.operation !== "material.authorization.read") {
      throw new OwnerCapabilitySocketClientError("INVALID_RESPONSE");
    }
    return response.grant;
  }

  async consume(input: Parameters<AuthenticatedCloudMaterialAuthorizationChannel["consume"]>[0]): Promise<unknown> {
    this.assertCurrentContext(input.context);
    const request = this.request("material.authorization.consume", {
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

  private request(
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

    const response = await this.exchangeFrame(frame);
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

  private exchangeFrame(frame: Buffer): Promise<OwnerCapabilityResponse> {
    return new Promise((resolve, reject) => {
      const socket: Socket = connect(this.socketPath);
      let settled = false;
      let responseBytes = Buffer.alloc(0);

      const finishWithError = (code: OwnerCapabilitySocketClientErrorCode): void => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(new OwnerCapabilitySocketClientError(code));
      };

      socket.setTimeout(this.requestTimeoutMs, () => finishWithError("REQUEST_TIMEOUT"));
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
          const response = parseOwnerCapabilityResponse(decoded);
          settled = true;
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
