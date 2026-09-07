import {
  parseControlAccessExchangeResponse,
  parseAuthoritativeGoalRepoBindingReadback,
  parseEngineeringIntentBootstrap,
  type ControlAccessExchangeResponse,
  type ControlAuthoritySnapshot,
  type AuthoritativeGoalRepoBindingReadback,
  type EngineeringIntentBootstrapContext,
} from "@planloop/shared-contracts";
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

export interface ControlPlaneClient {
  exchangeAccessAssertion(assertion: string, endpointIdentity: string, repositoryAlias?: string, traceContext?: McpTraceContext): Promise<ControlAccessExchangeResponse>;
  exchangeDiscoveryAssertion(assertion: string, endpointIdentity: string, traceContext?: McpTraceContext): Promise<WorkspaceRepoDiscoveryExchange>;
  introspectCapability(token: string, traceContext?: McpTraceContext): Promise<ControlAuthoritySnapshot>;
  getAuthoritativeGoalRepoBindingReadback(token: string, sessionId: string, traceContext?: McpTraceContext): Promise<AuthoritativeGoalRepoBindingReadback>;
  getPmBootstrap?(token: string, intentId: string, workspaceId: string, traceContext?: McpTraceContext): Promise<EngineeringIntentBootstrapContext>;
  getPmBootstrapFromAccessAssertion?(assertion: string, intentId: string, workspaceId: string, traceContext?: McpTraceContext): Promise<EngineeringIntentBootstrapContext>;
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
        body: "{}",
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
      const parsed = parseAuthorityResponse(payload);
      traceContext?.channel.write({
        request_id: traceContext.requestId,
        stage: "authority.introspection.result",
        http_status: response.status,
        error_code: null,
        elapsed_ms: Date.now() - startedAt,
      });
      resultTraced = true;
      return parsed;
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
      const response = await this.fetchImpl(`${this.baseUrl}/v1/control-capabilities/goal-repo-bindings/current/${encodeURIComponent(sessionId)}`, {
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
        const parsed = parseAuthoritativeGoalRepoBindingReadback(payload);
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
