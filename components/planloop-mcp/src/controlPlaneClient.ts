import {
  parseControlAccessExchangeResponse,
  parseControlAuthoritySnapshotV2,
  parseAuthoritativeGoalRepoBindingReadbackV2,
  parseEngineeringIntentBootstrap,
  parseAcc2ShadowAttemptHistoryReadbackV1,
  type ControlAccessExchangeResponse,
  type ControlAuthoritySnapshot,
  type ControlAuthoritySnapshotV2,
  type AuthoritativeGoalRepoBindingReadback,
  type EngineeringIntentBootstrapContext,
  type Acc2ShadowAttemptHistoryReadbackV1,
  parseFreshSessionWorkContextReadback,
  type FreshSessionWorkContextReadback,
} from "@planloop/shared-contracts";
import { parseEngineeringWorkStatusReadback } from "./engineeringWorkStatusContract.js";
import { parseDiscoveryExchange, type WorkspaceRepoDiscoveryExchange } from "./workspaceRepoDiscoveryVerifier.js";
import {
  ControlledAuthorityError,
  type McpTraceChannel,
  parseAuthorityResponse,
  sanitizeTraceErrorCode,
} from "./controlledAuthority.js";

export type McpTraceContext = {
  requestId: string;
  channel: McpTraceChannel;
  /** Bounded request correlation for authority events; never contains secrets. */
  callId?: string;
  toolName?: string;
};

/**
 * Request-scoped facts accepted by the Cloud engineering-work-status
 * capability route.  Repository facts and the optional device attestation
 * are forwarded unchanged so Cloud can distinguish a fresh readback from a
 * partial or stale observation; credentials never enter this value.
 */
export interface EngineeringWorkStatusClientQuery {
  workspaceId: string;
  sessionId: string;
  intentId: string;
  deviceId?: string;
  /** Explicit signed-observation discriminator; omitted preserves V1. */
  proofVersion?: "V1" | "V2";
  /** V2 exact Goal/repository binding identities. */
  repositoryId?: string;
  goalId?: string;
  goalVersionId?: string;
  goalRepoBindingId?: string;
  currentBranch?: string;
  currentHead?: string;
  currentStatusDigest?: string;
  /** V2 signed worktree identity projection. */
  worktreePathDigest?: string;
  worktreeDevice?: string;
  worktreeInode?: string;
  worktreeLocationRevision?: number;
  currentWorktreePathDigest?: string;
  currentWorktreeDevice?: string;
  currentWorktreeInode?: string;
  currentWorktreeLocationRevision?: number;
  observationRequestId?: string;
  observationNonce?: string;
  observationIssuedAt?: string;
  observationDeviceKeySignature?: string;
}

export interface ControlPlaneClient {
  exchangeAccessAssertion(assertion: string, endpointIdentity: string, repositoryAlias?: string, traceContext?: McpTraceContext): Promise<ControlAccessExchangeResponse>;
  /** Exchange an approved external OIDC bearer for a short-lived capability. */
  exchangePluginHumanBearer?(bearer: string, endpointIdentity: string, repositoryAlias?: string, traceContext?: McpTraceContext, includeCapabilityPolicyV2?: boolean): Promise<ControlAccessExchangeResponse>;
  exchangeDiscoveryAssertion(assertion: string, endpointIdentity: string, traceContext?: McpTraceContext): Promise<WorkspaceRepoDiscoveryExchange>;
  introspectCapability(token: string, traceContext?: McpTraceContext): Promise<ControlAuthoritySnapshot>;
  introspectManagedEndpointCapability?(token: string, endpointIdentity: string, traceContext?: McpTraceContext): Promise<{
    snapshot: ControlAuthoritySnapshot;
    capabilityPolicyV2: ControlAuthoritySnapshotV2;
  }>;
  getAuthoritativeGoalRepoBindingReadback(token: string, sessionId: string, traceContext?: McpTraceContext): Promise<AuthoritativeGoalRepoBindingReadback>;
  resolveFreshSessionWorkContext?(token: string, query: { workspaceId: string; sessionId: string; deviceId?: string }, traceContext?: McpTraceContext): Promise<FreshSessionWorkContextReadback>;
  getAcc2ShadowAttemptHistory?(token: string, query: { workspaceId: string; sessionId: string; deviceId: string; goalId: string; limit?: number; beforeSequence?: number }, traceContext?: McpTraceContext): Promise<Acc2ShadowAttemptHistoryReadbackV1>;
  getEngineeringWorkStatus?(token: string, query: EngineeringWorkStatusClientQuery, traceContext?: McpTraceContext): Promise<Record<string, unknown>>;
  getPmBootstrap?(token: string, intentId: string, workspaceId: string, traceContext?: McpTraceContext): Promise<EngineeringIntentBootstrapContext>;
  getPmBootstrapFromAccessAssertion?(assertion: string, intentId: string, workspaceId: string, traceContext?: McpTraceContext): Promise<EngineeringIntentBootstrapContext>;
}

/**
 * Read only the bounded error code emitted by a Cloud route.  Response
 * details are deliberately ignored; unknown values remain UNPARSEABLE so a
 * remote service can never inject arbitrary text into traces or tool output.
 */
async function readSafeResponseErrorCode(response: Response, fallback: string): Promise<string> {
  try {
    const body = await response.json() as { error?: unknown };
    return typeof body.error === "string" ? sanitizeTraceErrorCode(body.error) : fallback;
  } catch {
    return fallback;
  }
}

export class HttpControlPlaneClient implements ControlPlaneClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 5_000,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async exchangeAccessAssertion(assertion: string, endpointIdentity: string, repositoryAlias?: string, traceContext?: McpTraceContext): Promise<ControlAccessExchangeResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();
    let resultTraced = false;
    traceContext?.channel.write({
      request_id: traceContext.requestId,
      stage: "authority.exchange.attempted",
      attempted: true,
    });
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/control-access/exchange`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": assertion, "content-type": "application/json" },
        body: JSON.stringify({ exchangeVersion: 1, endpointIdentity, ...(repositoryAlias ? { repositoryAlias } : {}) }),
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) {
        let code = "AUTHORITY_EXCHANGE_REJECTED";
        try {
          const body = await response.json() as { error?: unknown };
          if (typeof body.error === "string") code = sanitizeTraceErrorCode(body.error);
        } catch {
          // Do not expose response content or the assertion on failure.
        }
        traceContext?.channel.write({
          request_id: traceContext.requestId,
          stage: "authority.exchange.result",
          http_status: response.status,
          error_code: code,
          elapsed_ms: Date.now() - startedAt,
        });
        resultTraced = true;
        throw new ControlledAuthorityError(code, "Control authority exchange rejected the assertion.", response.status >= 500 ? 503 : 401);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Control authority response is invalid.", 503);
      }
      try {
        const parsed = parseControlAccessExchangeResponse(payload);
        traceContext?.channel.write({
          request_id: traceContext.requestId,
          stage: "authority.exchange.result",
          http_status: response.status,
          error_code: null,
          elapsed_ms: Date.now() - startedAt,
        });
        resultTraced = true;
        return parsed;
      } catch {
        throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Control authority response is invalid.", 503);
      }
    } catch (error) {
      if (error instanceof ControlledAuthorityError) {
        if (!resultTraced) {
          traceContext?.channel.write({
            request_id: traceContext.requestId,
            stage: "authority.exchange.result",
            http_status: null,
            error_code: error.code,
            elapsed_ms: Date.now() - startedAt,
          });
        }
        throw error;
      }
      if (controller.signal.aborted) {
        const timeoutError = new ControlledAuthorityError("CONTROL_PLANE_TIMEOUT", "Control authority request timed out.", 503);
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "authority.exchange.result", http_status: null, error_code: timeoutError.code, elapsed_ms: Date.now() - startedAt });
        throw timeoutError;
      }
      const unavailableError = new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
      traceContext?.channel.write({ request_id: traceContext.requestId, stage: "authority.exchange.result", http_status: null, error_code: unavailableError.code, elapsed_ms: Date.now() - startedAt });
      throw unavailableError;
    } finally {
      clearTimeout(timeout);
    }
  }

  async exchangePluginHumanBearer(bearer: string, endpointIdentity: string, repositoryAlias?: string, traceContext?: McpTraceContext, includeCapabilityPolicyV2 = false): Promise<ControlAccessExchangeResponse> {
    // Keep the adapter strict even when called without parsePluginHumanBearer;
    // an arbitrary value must never be forwarded as an Authorization header.
    if (
      typeof bearer !== "string" || Buffer.byteLength(bearer, "utf8") > 8 * 1024 ||
      !/^Bearer\s+[^\s]+$/u.test(bearer)
    ) {
      throw new ControlledAuthorityError("PLUGIN_HUMAN_BEARER_REQUIRED", "An approved external OIDC bearer is required.", 401);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();
    let resultTraced = false;
    traceContext?.channel.write({
      request_id: traceContext.requestId,
      stage: "authority.exchange.attempted",
      attempted: true,
    });
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/plugin-access/exchange`, {
        method: "POST",
        // The value is request-scoped and intentionally not copied to any
        // trace payload. Cloud performs all identity, membership, device,
        // session, repository, and Goal authorization checks.
        headers: { authorization: bearer, "content-type": "application/json" },
        body: JSON.stringify({
          exchangeVersion: 1, endpointIdentity,
          ...(repositoryAlias ? { repositoryAlias } : {}),
          ...(includeCapabilityPolicyV2 ? { includeCapabilityPolicyV2: true } : {}),
        }),
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) {
        const code = await readSafeResponseErrorCode(response, "PLUGIN_AUTH_EXCHANGE_REJECTED");
        traceContext?.channel.write({
          request_id: traceContext.requestId,
          stage: "authority.exchange.result",
          http_status: response.status,
          error_code: code,
          elapsed_ms: Date.now() - startedAt,
        });
        resultTraced = true;
        const status = response.status >= 500 ? 503 : response.status === 401 ? 401 : response.status === 403 ? 403 : 400;
        throw new ControlledAuthorityError(code, "Plugin human-bearer exchange was rejected by PlanLoop Cloud.", status);
      }
      let payload: unknown;
      try { payload = await response.json(); }
      catch { throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Plugin human-bearer exchange response is invalid.", 503); }
      try {
        const parsed = parseControlAccessExchangeResponse(payload);
        traceContext?.channel.write({
          request_id: traceContext.requestId,
          stage: "authority.exchange.result",
          http_status: response.status,
          error_code: null,
          elapsed_ms: Date.now() - startedAt,
        });
        resultTraced = true;
        return parsed;
      } catch {
        throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Plugin human-bearer exchange response is invalid.", 503);
      }
    } catch (error) {
      if (error instanceof ControlledAuthorityError) {
        if (!resultTraced) {
          traceContext?.channel.write({
            request_id: traceContext.requestId,
            stage: "authority.exchange.result",
            http_status: null,
            error_code: error.code,
            elapsed_ms: Date.now() - startedAt,
          });
        }
        throw error;
      }
      const unavailable = controller.signal.aborted
        ? new ControlledAuthorityError("CONTROL_PLANE_TIMEOUT", "Plugin human-bearer exchange timed out.", 503)
        : new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
      traceContext?.channel.write({
        request_id: traceContext.requestId,
        stage: "authority.exchange.result",
        http_status: null,
        error_code: unavailable.code,
        elapsed_ms: Date.now() - startedAt,
      });
      throw unavailable;
    } finally {
      clearTimeout(timeout);
    }
  }

  async exchangeDiscoveryAssertion(assertion: string, endpointIdentity: string, traceContext?: McpTraceContext): Promise<WorkspaceRepoDiscoveryExchange> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();
    let resultTraced = false;
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/workspace-repo-discovery/exchange`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": assertion, "content-type": "application/json" },
        body: JSON.stringify({ endpointIdentity }),
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) {
        let code = "REPOSITORY_DISCOVERY_REJECTED";
        try {
          const body = await response.json() as { error?: unknown };
          if (typeof body.error === "string") code = sanitizeTraceErrorCode(body.error);
        } catch {
          // Do not expose response content or the assertion on failure.
        }
        traceContext?.channel.write({
          request_id: traceContext.requestId,
          stage: "discovery.exchange.result",
          http_status: response.status,
          error_code: code,
          elapsed_ms: Date.now() - startedAt,
        });
        resultTraced = true;
        throw new ControlledAuthorityError(code, "Repository discovery authority was rejected.", response.status >= 500 ? 503 : 403);
      }
      try {
        const exchange = parseDiscoveryExchange(await response.json());
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "discovery.exchange.result", http_status: response.status, error_code: null, elapsed_ms: Date.now() - startedAt });
        resultTraced = true;
        return exchange;
      } catch {
        throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Repository discovery authority is invalid.", 503);
      }
    } catch (error) {
      if (error instanceof ControlledAuthorityError) {
        if (!resultTraced) {
          traceContext?.channel.write({ request_id: traceContext.requestId, stage: "discovery.exchange.result", http_status: null, error_code: error.code, elapsed_ms: Date.now() - startedAt });
        }
        throw error;
      }
      if (controller.signal.aborted) {
        const timeoutError = new ControlledAuthorityError("CONTROL_PLANE_TIMEOUT", "Repository discovery authority timed out.", 503);
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "discovery.exchange.result", http_status: null, error_code: timeoutError.code, elapsed_ms: Date.now() - startedAt });
        throw timeoutError;
      }
      const unavailableError = new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Repository discovery authority is unavailable.", 503);
      traceContext?.channel.write({ request_id: traceContext.requestId, stage: "discovery.exchange.result", http_status: null, error_code: unavailableError.code, elapsed_ms: Date.now() - startedAt });
      throw unavailableError;
    } finally {
      clearTimeout(timeout);
    }
  }

  async introspectCapability(token: string, traceContext?: McpTraceContext): Promise<ControlAuthoritySnapshot> {
    return this.readCapability(token, {}, parseAuthorityResponse, traceContext);
  }

  async introspectManagedEndpointCapability(token: string, endpointIdentity: string, traceContext?: McpTraceContext) {
    return this.readCapability(token, { managedEndpointIdentity: endpointIdentity }, payload => {
      try {
        const value = payload as Record<string, unknown>;
        return { snapshot: parseAuthorityResponse(value.snapshot), capabilityPolicyV2: parseControlAuthoritySnapshotV2(value.capabilityPolicyV2) };
      } catch {
        throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Managed Desktop authority response is invalid.", 503);
      }
    }, traceContext);
  }

  private async readCapability<Result>(token: string, body: Record<string, string>, parse: (value: unknown) => Result, traceContext?: McpTraceContext): Promise<Result> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();
    let resultTraced = false;
    traceContext?.channel.write({
      request_id: traceContext.requestId,
      stage: "authority.introspection.attempted",
      attempted: true,
    });
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/control-capabilities/introspect`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) {
        let code = "AUTHORITY_REJECTED";
        try {
          const body = await response.json() as { error?: unknown };
          if (typeof body.error === "string") code = sanitizeTraceErrorCode(body.error);
        } catch {
          // Do not expose response content or the capability on failure.
        }
        traceContext?.channel.write({
          request_id: traceContext.requestId,
          stage: "authority.introspection.result",
          http_status: response.status,
          error_code: code,
          elapsed_ms: Date.now() - startedAt,
        });
        resultTraced = true;
        throw new ControlledAuthorityError(code, "Control authority rejected the capability.", response.status >= 500 ? 503 : 401);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Control authority response is invalid.", 503);
      }
      const result = parse(payload);
      traceContext?.channel.write({
        request_id: traceContext.requestId,
        stage: "authority.introspection.result",
        http_status: response.status,
        error_code: null,
        elapsed_ms: Date.now() - startedAt,
      });
      resultTraced = true;
      return result;
    } catch (error) {
      if (error instanceof ControlledAuthorityError) {
        if (!resultTraced) {
          traceContext?.channel.write({ request_id: traceContext.requestId, stage: "authority.introspection.result", http_status: null, error_code: error.code, elapsed_ms: Date.now() - startedAt });
        }
        throw error;
      }
      if (controller.signal.aborted) {
        const timeoutError = new ControlledAuthorityError("CONTROL_PLANE_TIMEOUT", "Control authority request timed out.", 503);
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "authority.introspection.result", http_status: null, error_code: timeoutError.code, elapsed_ms: Date.now() - startedAt });
        throw timeoutError;
      }
      const unavailableError = new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
      traceContext?.channel.write({ request_id: traceContext.requestId, stage: "authority.introspection.result", http_status: null, error_code: unavailableError.code, elapsed_ms: Date.now() - startedAt });
      throw unavailableError;
    } finally {
      clearTimeout(timeout);
    }
  }

  async getAuthoritativeGoalRepoBindingReadback(token: string, sessionId: string, traceContext?: McpTraceContext): Promise<AuthoritativeGoalRepoBindingReadback> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();
    let resultTraced = false;
    traceContext?.channel.write({
      request_id: traceContext.requestId,
      stage: "goal.readback.attempted",
      attempted: true,
    });
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/control-capabilities/goal-repo-bindings/current/${encodeURIComponent(sessionId)}?readbackVersion=2`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) {
        let code = "GOAL_REPO_BINDING_READ_REJECTED";
        try {
          const body = await response.json() as { error?: unknown };
          if (typeof body.error === "string") code = sanitizeTraceErrorCode(body.error);
        } catch {
          // Do not expose response content or the capability on failure.
        }
        traceContext?.channel.write({
          request_id: traceContext.requestId,
          stage: "goal.readback.result",
          http_status: response.status,
          error_code: code,
          elapsed_ms: Date.now() - startedAt,
        });
        resultTraced = true;
        throw new ControlledAuthorityError(code, "Authoritative Goal readback was rejected.", response.status >= 500 ? 503 : response.status === 404 ? 404 : 401);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Authoritative Goal readback is invalid.", 503);
      }
      try {
        const parsed = parseAuthoritativeGoalRepoBindingReadbackV2(payload);
        traceContext?.channel.write({
          request_id: traceContext.requestId,
          stage: "goal.readback.result",
          http_status: response.status,
          error_code: null,
          elapsed_ms: Date.now() - startedAt,
        });
        resultTraced = true;
        return parsed;
      } catch {
        throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Authoritative Goal readback is invalid.", 503);
      }
    } catch (error) {
      if (error instanceof ControlledAuthorityError) {
        if (!resultTraced) {
          traceContext?.channel.write({ request_id: traceContext.requestId, stage: "goal.readback.result", http_status: null, error_code: error.code, elapsed_ms: Date.now() - startedAt });
        }
        throw error;
      }
      if (controller.signal.aborted) {
        const timeoutError = new ControlledAuthorityError("CONTROL_PLANE_TIMEOUT", "Control authority request timed out.", 503);
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "goal.readback.result", http_status: null, error_code: timeoutError.code, elapsed_ms: Date.now() - startedAt });
        throw timeoutError;
      }
      const unavailableError = new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
      traceContext?.channel.write({ request_id: traceContext.requestId, stage: "goal.readback.result", http_status: null, error_code: unavailableError.code, elapsed_ms: Date.now() - startedAt });
      throw unavailableError;
    } finally {
      clearTimeout(timeout);
    }
  }

  async getEngineeringWorkStatus(token: string, query: EngineeringWorkStatusClientQuery, traceContext?: McpTraceContext): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();
    let resultTraced = false;
    traceContext?.channel.write({ request_id: traceContext.requestId, stage: "engineering.work-status.attempted", attempted: true, workspace_id_present: Boolean(query.workspaceId), repository_id_present: false });
    try {
      const params = new URLSearchParams({
        workspaceId: query.workspaceId,
        sessionId: query.sessionId,
        intentId: query.intentId,
        ...(query.deviceId ? { deviceId: query.deviceId } : {}),
        ...(query.proofVersion ? { proofVersion: query.proofVersion } : {}),
        ...(query.repositoryId ? { repositoryId: query.repositoryId } : {}),
        ...(query.goalId ? { goalId: query.goalId } : {}),
        ...(query.goalVersionId ? { goalVersionId: query.goalVersionId } : {}),
        ...(query.goalRepoBindingId ? { goalRepoBindingId: query.goalRepoBindingId } : {}),
        ...(query.currentBranch ? { currentBranch: query.currentBranch } : {}),
        ...(query.currentHead ? { currentHead: query.currentHead } : {}),
        ...(query.currentStatusDigest ? { currentStatusDigest: query.currentStatusDigest } : {}),
        ...(query.worktreePathDigest ? { worktreePathDigest: query.worktreePathDigest } : {}),
        ...(query.worktreeDevice ? { worktreeDevice: query.worktreeDevice } : {}),
        ...(query.worktreeInode ? { worktreeInode: query.worktreeInode } : {}),
        ...(query.worktreeLocationRevision !== undefined ? { worktreeLocationRevision: String(query.worktreeLocationRevision) } : {}),
        ...(query.currentWorktreePathDigest ? { currentWorktreePathDigest: query.currentWorktreePathDigest } : {}),
        ...(query.currentWorktreeDevice ? { currentWorktreeDevice: query.currentWorktreeDevice } : {}),
        ...(query.currentWorktreeInode ? { currentWorktreeInode: query.currentWorktreeInode } : {}),
        ...(query.currentWorktreeLocationRevision !== undefined ? { currentWorktreeLocationRevision: String(query.currentWorktreeLocationRevision) } : {}),
        ...(query.observationRequestId ? { observationRequestId: query.observationRequestId } : {}),
        ...(query.observationNonce ? { observationNonce: query.observationNonce } : {}),
        ...(query.observationIssuedAt ? { observationIssuedAt: query.observationIssuedAt } : {}),
        ...(query.observationDeviceKeySignature ? { observationDeviceKeySignature: query.observationDeviceKeySignature } : {}),
      });
      const response = await this.fetchImpl(`${this.baseUrl}/v1/control-capabilities/engineering-work-status?${params.toString()}`, { method: "GET", headers: { authorization: `Bearer ${token}` }, signal: controller.signal, redirect: "error" });
      if (!response.ok) {
        const code = await readSafeResponseErrorCode(response, "ENGINEERING_WORK_STATUS_REJECTED");
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "engineering.work-status.result", http_status: response.status, error_code: code, elapsed_ms: Date.now() - startedAt, readback_valid: false });
        resultTraced = true;
        throw new ControlledAuthorityError(code, "Engineering work status readback was rejected.", response.status >= 500 ? 503 : 401);
      }
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new ControlledAuthorityError("ENGINEERING_WORK_STATUS_RESPONSE_INVALID", "Engineering work status readback is invalid.", 503); }
      try {
        const parsed = parseEngineeringWorkStatusReadback(payload);
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "engineering.work-status.result", http_status: response.status, error_code: null, elapsed_ms: Date.now() - startedAt, readback_valid: true });
        resultTraced = true;
        return parsed;
      } catch {
        throw new ControlledAuthorityError("ENGINEERING_WORK_STATUS_RESPONSE_INVALID", "Engineering work status readback is invalid.", 503);
      }
    } catch (error) {
      if (error instanceof ControlledAuthorityError) {
        if (!resultTraced) traceContext?.channel.write({ request_id: traceContext.requestId, stage: "engineering.work-status.result", http_status: null, error_code: error.code, elapsed_ms: Date.now() - startedAt, readback_valid: false });
        throw error;
      }
      const unavailable = controller.signal.aborted
        ? new ControlledAuthorityError("CONTROL_PLANE_TIMEOUT", "Engineering work status request timed out.", 503)
        : new ControlledAuthorityError("ENGINEERING_WORK_STATUS_TRANSPORT_UNAVAILABLE", "The Cloud work-status request could not reach a response.", 503);
      traceContext?.channel.write({ request_id: traceContext.requestId, stage: "engineering.work-status.result", http_status: null, error_code: unavailable.code, elapsed_ms: Date.now() - startedAt, readback_valid: false });
      throw unavailable;
    } finally { clearTimeout(timeout); }
  }

  async resolveFreshSessionWorkContext(token: string, query: { workspaceId: string; sessionId: string; deviceId?: string }, traceContext?: McpTraceContext): Promise<FreshSessionWorkContextReadback> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();
    let resultTraced = false;
    traceContext?.channel.write({ request_id: traceContext.requestId, stage: "work-context.resolution.attempted", attempted: true, workspace_id_present: Boolean(query.workspaceId), repository_id_present: false });
    try {
      const params = new URLSearchParams({ workspaceId: query.workspaceId, sessionId: query.sessionId, ...(query.deviceId ? { deviceId: query.deviceId } : {}) });
      const response = await this.fetchImpl(`${this.baseUrl}/v1/control-capabilities/fresh-session-work-context?${params.toString()}`, { method: "GET", headers: { authorization: `Bearer ${token}` }, signal: controller.signal, redirect: "error" });
      if (!response.ok) {
        const code = await readSafeResponseErrorCode(response, "FRESH_SESSION_WORK_CONTEXT_REJECTED");
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "work-context.resolution.result", http_status: response.status, error_code: code, elapsed_ms: Date.now() - startedAt, readback_valid: false });
        resultTraced = true;
        throw new ControlledAuthorityError(code, "Fresh-session work-context readback was rejected.", response.status >= 500 ? 503 : 401);
      }
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new ControlledAuthorityError("FRESH_SESSION_WORK_CONTEXT_RESPONSE_INVALID", "Fresh-session work-context response is invalid.", 503); }
      try {
        const parsed = parseFreshSessionWorkContextReadback(payload);
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "work-context.resolution.result", http_status: response.status, error_code: null, elapsed_ms: Date.now() - startedAt, readback_valid: true, candidate_count: parsed.workspaces.reduce((count, workspace) => count + workspace.candidates.length, 0), resolution: parsed.resolution });
        resultTraced = true;
        return parsed;
      } catch {
        throw new ControlledAuthorityError("FRESH_SESSION_WORK_CONTEXT_RESPONSE_INVALID", "Fresh-session work-context response is invalid.", 503);
      }
    } catch (error) {
      if (error instanceof ControlledAuthorityError) {
        if (!resultTraced) traceContext?.channel.write({ request_id: traceContext.requestId, stage: "work-context.resolution.result", http_status: null, error_code: error.code, elapsed_ms: Date.now() - startedAt, readback_valid: false });
        throw error;
      }
      const unavailable = controller.signal.aborted
        ? new ControlledAuthorityError("CONTROL_PLANE_TIMEOUT", "Fresh-session work-context request timed out.", 503)
        : new ControlledAuthorityError("FRESH_SESSION_WORK_CONTEXT_UNAVAILABLE", "Fresh-session work-context is unavailable.", 503);
      traceContext?.channel.write({ request_id: traceContext.requestId, stage: "work-context.resolution.result", http_status: null, error_code: unavailable.code, elapsed_ms: Date.now() - startedAt, readback_valid: false });
      throw unavailable;
    } finally { clearTimeout(timeout); }
  }

  async getAcc2ShadowAttemptHistory(
    token: string,
    query: { workspaceId: string; sessionId: string; deviceId: string; goalId: string; limit?: number; beforeSequence?: number },
    traceContext?: McpTraceContext,
  ): Promise<Acc2ShadowAttemptHistoryReadbackV1> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();
    let resultTraced = false;
    traceContext?.channel.write({ request_id: traceContext.requestId, stage: "acc2.shadow-history.attempted", attempted: true });
    try {
      const params = new URLSearchParams({
        workspaceId: query.workspaceId,
        sessionId: query.sessionId,
        deviceId: query.deviceId,
        goalId: query.goalId,
        limit: String(query.limit ?? 64),
        ...(query.beforeSequence === undefined ? {} : { beforeSequence: String(query.beforeSequence) }),
      });
      const response = await this.fetchImpl(`${this.baseUrl}/v1/control-capabilities/acc2-shadow-attempt-history?${params.toString()}`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        signal: controller.signal,
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) {
        const code = await readSafeResponseErrorCode(response, "ACC2_SHADOW_ATTEMPT_HISTORY_REJECTED");
        traceContext?.channel.write({ request_id: traceContext.requestId, stage: "acc2.shadow-history.result", http_status: response.status, error_code: code, elapsed_ms: Date.now() - startedAt, readback_valid: false });
        resultTraced = true;
        throw new ControlledAuthorityError(code, "ACC-2 shadow attempt history is unavailable.", response.status >= 500 ? 503 : 401);
      }
      let payload: unknown;
      try { payload = await response.json(); }
      catch { throw new ControlledAuthorityError("ACC2_SHADOW_HISTORY_RESPONSE_INVALID", "ACC-2 shadow attempt history is invalid.", 503); }
      let parsed: Acc2ShadowAttemptHistoryReadbackV1;
      try { parsed = parseAcc2ShadowAttemptHistoryReadbackV1(payload); }
      catch { throw new ControlledAuthorityError("ACC2_SHADOW_HISTORY_RESPONSE_INVALID", "ACC-2 shadow attempt history is invalid.", 503); }
      if (parsed.scope.workspaceId !== query.workspaceId || parsed.scope.sessionId !== query.sessionId
        || parsed.scope.deviceId !== query.deviceId || parsed.scope.goalId !== query.goalId) {
        throw new ControlledAuthorityError("ACC2_SHADOW_HISTORY_SCOPE_MISMATCH", "ACC-2 shadow attempt history is outside the requested session.", 503);
      }
      traceContext?.channel.write({ request_id: traceContext.requestId, stage: "acc2.shadow-history.result", http_status: response.status, error_code: null, elapsed_ms: Date.now() - startedAt, readback_valid: true });
      resultTraced = true;
      return parsed;
    } catch (error) {
      if (error instanceof ControlledAuthorityError) {
        if (!resultTraced) traceContext?.channel.write({ request_id: traceContext.requestId, stage: "acc2.shadow-history.result", http_status: null, error_code: error.code, elapsed_ms: Date.now() - startedAt, readback_valid: false });
        throw error;
      }
      const unavailable = controller.signal.aborted
        ? new ControlledAuthorityError("CONTROL_PLANE_TIMEOUT", "ACC-2 shadow attempt history request timed out.", 503)
        : new ControlledAuthorityError("ACC2_SHADOW_HISTORY_UNAVAILABLE", "ACC-2 shadow attempt history is unavailable.", 503);
      traceContext?.channel.write({ request_id: traceContext.requestId, stage: "acc2.shadow-history.result", http_status: null, error_code: unavailable.code, elapsed_ms: Date.now() - startedAt, readback_valid: false });
      throw unavailable;
    } finally { clearTimeout(timeout); }
  }

  async getPmBootstrap(token: string, intentId: string, workspaceId: string, traceContext?: McpTraceContext): Promise<EngineeringIntentBootstrapContext> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const query = new URLSearchParams({ intentId, workspaceId });
      const response = await this.fetchImpl(`${this.baseUrl}/v1/control-capabilities/pm/bootstrap?${query.toString()}`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) throw new ControlledAuthorityError("PM_BOOTSTRAP_REJECTED", "Cloud PM bootstrap readback was rejected.", response.status >= 500 ? 503 : 401);
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new ControlledAuthorityError("PM_BOOTSTRAP_RESPONSE_INVALID", "Cloud PM bootstrap response is invalid.", 503); }
      try { return parseEngineeringIntentBootstrap(payload); } catch { throw new ControlledAuthorityError("PM_BOOTSTRAP_RESPONSE_INVALID", "Cloud PM bootstrap response is invalid.", 503); }
    } catch (error) {
      if (error instanceof ControlledAuthorityError) throw error;
      throw new ControlledAuthorityError("PM_BOOTSTRAP_UNAVAILABLE", "Cloud PM bootstrap is unavailable.", 503);
    } finally {
      clearTimeout(timeout);
    }
  }

  async getPmBootstrapFromAccessAssertion(assertion: string, intentId: string, workspaceId: string, traceContext?: McpTraceContext): Promise<EngineeringIntentBootstrapContext> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const query = new URLSearchParams({ intentId, workspaceId });
      const response = await this.fetchImpl(`${this.baseUrl}/v1/pm/bootstrap?${query.toString()}`, {
        method: "GET",
        headers: { "cf-access-jwt-assertion": assertion },
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) throw new ControlledAuthorityError("PM_BOOTSTRAP_REJECTED", "Cloud PM bootstrap readback was rejected.", response.status >= 500 ? 503 : 401);
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new ControlledAuthorityError("PM_BOOTSTRAP_RESPONSE_INVALID", "Cloud PM bootstrap response is invalid.", 503); }
      try { return parseEngineeringIntentBootstrap(payload); } catch { throw new ControlledAuthorityError("PM_BOOTSTRAP_RESPONSE_INVALID", "Cloud PM bootstrap response is invalid.", 503); }
    } catch (error) {
      if (error instanceof ControlledAuthorityError) throw error;
      throw new ControlledAuthorityError("PM_BOOTSTRAP_UNAVAILABLE", "Cloud PM bootstrap is unavailable.", 503);
    } finally {
      clearTimeout(timeout);
    }
  }
}
