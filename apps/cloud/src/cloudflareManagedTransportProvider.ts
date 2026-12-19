import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import {
  isManagedTransportBootstrapHostname,
  isManagedTransportBootstrapToken,
  MANAGED_TRANSPORT_PROVIDER_TOKEN_LIFETIME_SEMANTICS,
  sanitizeManagedTransportCorrelationId,
  type ManagedTransportBootstrapBinding,
  type ManagedTransportBootstrapIssueContext,
  type ManagedTransportBootstrapProvider,
  type ManagedTransportBootstrapProviderIssueResult,
} from "./managedTransportBootstrapService.js";

const CLOUDFLARE_API_DEFAULT = "https://api.cloudflare.com/client/v4";
const CLOUDFLARE_PROVIDER_BINDING_ACTION = "MANAGED_TRANSPORT_PROVIDER_BINDING" as const;
const CLOUDFLARE_PROVIDER_BINDING_RESOURCE = "MANAGED_TRANSPORT_PROVIDER_BINDING" as const;
const CLOUDFLARE_PROVIDER_TYPE = "cloudflare" as const;
const MAX_ENDPOINT_IDENTITY_LENGTH = 512;
const CLOUDFLARE_READ_RETRY_DELAY_MS = 500;
const CLOUDFLARE_API_REQUEST_TIMEOUT_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type CloudflareManagedTransportBindingState = "PROVISIONING" | "ACTIVE" | "RETIRED";

export interface CloudflareManagedTransportBinding {
  organizationId: string;
  deviceId: string;
  endpointIdentity: string;
  tunnelId: string;
  publicHostname: string;
  providerType: typeof CLOUDFLARE_PROVIDER_TYPE;
  state: CloudflareManagedTransportBindingState;
  updatedAt: string;
}

export interface CloudflareManagedTransportRoute {
  tunnelName: string;
  publicHostname: string;
  target: "http://127.0.0.1:8888";
  bindingKey: string;
}

export interface CloudflareManagedTransportBindingStore {
  find(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">): Promise<CloudflareManagedTransportBinding | null>;
  save(binding: CloudflareManagedTransportBinding): Promise<void>;
}

export interface CloudflareTunnelSummary {
  id: string;
  name?: string | null;
  configSrc?: "local" | "cloudflare" | string | null;
  status?: string | null;
  [key: string]: unknown;
}

export interface CloudflareDnsRecord {
  id: string;
  type: "CNAME" | string;
  name: string;
  content: string;
  proxied?: boolean | null;
  [key: string]: unknown;
}

export interface CloudflareConnector {
  id: string;
  [key: string]: unknown;
}

export interface CloudflareApiDiagnosticContext {
  appRequestId?: string;
  /** Untrusted Railway edge correlation hint; never an authority or identity input. */
  railwayRequestIdHeader?: string;
}

export interface CloudflareTunnelApi {
  listTunnelsByName(name: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<readonly CloudflareTunnelSummary[]>;
  createTunnel(input: { name: string; configSrc: "cloudflare" }, diagnostics?: CloudflareApiDiagnosticContext): Promise<CloudflareTunnelSummary>;
  getTunnel(tunnelId: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<CloudflareTunnelSummary>;
  getTunnelConfiguration(tunnelId: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<unknown>;
  updateTunnelConfiguration(tunnelId: string, input: { ingress: readonly [{ hostname: string; service: "http://127.0.0.1:8888" }] }, diagnostics?: CloudflareApiDiagnosticContext): Promise<void>;
  getTunnelToken(tunnelId: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<string>;
  listDnsRecords(hostname: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<readonly CloudflareDnsRecord[]>;
  createDnsCnameRecord(input: { hostname: string; target: string; proxied: boolean }, diagnostics?: CloudflareApiDiagnosticContext): Promise<CloudflareDnsRecord>;
  updateDnsCnameRecord(recordId: string, input: { hostname: string; target: string; proxied: boolean }, diagnostics?: CloudflareApiDiagnosticContext): Promise<CloudflareDnsRecord>;
  listConnections(tunnelId: string): Promise<readonly CloudflareConnector[]>;
  getConnector(tunnelId: string, connectorId: string): Promise<CloudflareConnector>;
  /**
   * Tunnel token rotation is a provider-owned operation. The deployment owns
   * the API credential and may replace this implementation without putting
   * credential logic in PlanLoop Cloud core.
   */
  rotateTunnelToken(tunnelId: string): Promise<string>;
  deleteConnections(tunnelId: string, clientId?: string): Promise<void>;
}

export interface CloudflareManagedTransportProviderOptions {
  accountId: string;
  zoneId: string;
  apiToken: string;
  managedBaseDomain: string;
  apiBaseUrl?: string;
  fetch?: CloudflareFetch;
  api?: CloudflareTunnelApi;
  bindingStore?: CloudflareManagedTransportBindingStore;
}

export type CloudflareFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

type CloudflareApiOperation =
  | "tunnel.list_by_name"
  | "tunnel.create"
  | "tunnel.read"
  | "tunnel.configuration.read"
  | "tunnel.configuration.update"
  | "tunnel.token.read"
  | "tunnel.connections.list"
  | "tunnel.connector.read"
  | "tunnel.secret.rotate"
  | "tunnel.connections.delete"
  | "dns.records.list"
  | "dns.cname.create"
  | "dns.cname.update";

function logCloudflareApiUnavailable(
  diagnostic: {
    operation: CloudflareApiOperation;
    failureKind: "network_request" | "request_timeout" | "upstream_http_5xx";
    attempt: number;
    retrying: boolean;
    upstreamStatus?: number;
    cfRay?: string;
    appRequestId?: string;
    railwayRequestIdHeader?: string;
  },
): void {
  // Keep the public Cloud error generic. These fixed, redacted fields let the
  // deployment owner correlate an upstream failure without recording the URL,
  // account/resource identifiers, request body, exception text, or API token.
  try {
    console.warn(JSON.stringify({ event: "cloudflare.api_attempt_unavailable", ...diagnostic }));
  } catch {
    // Diagnostic logging must never alter transport issuance behavior.
  }
}

function safeCloudflareRayId(response: Response): string | undefined {
  const value = response.headers.get("cf-ray")?.trim();
  return value && /^[A-Za-z0-9-]{1,64}$/u.test(value) ? value : undefined;
}

function safeCloudflareApiErrorCodes(payload: unknown): number[] {
  if (!isRecord(payload) || !Array.isArray(payload.errors)) return [];
  return [...new Set(payload.errors
    .slice(0, 5)
    .map(error => isRecord(error) ? error.code : undefined)
    .filter((code): code is number => Number.isSafeInteger(code) && (code as number) >= 0))];
}

function isCloudflareRequestTimeout(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error
    && (error as { name?: unknown }).name === "TimeoutError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isValidEndpointIdentity(value: string): boolean {
  return value.length > 0 && value.length <= MAX_ENDPOINT_IDENTITY_LENGTH && !/[\u0000-\u001f\u007f]/.test(value);
}

function assertUuid(value: string, field: string): void {
  if (!UUID.test(value)) throw new CloudDomainError("CLOUDFLARE_PROVIDER_BINDING_INVALID", `${field} is invalid`, 503);
}

function assertBinding(input: ManagedTransportBootstrapBinding): void {
  assertUuid(input.organizationId, "organizationId");
  assertUuid(input.deviceId, "deviceId");
  assertUuid(input.workspaceId, "workspaceId");
  assertUuid(input.membershipId, "membershipId");
  assertUuid(input.sessionId, "sessionId");
  if (!isValidEndpointIdentity(input.endpointIdentity)) {
    throw new CloudDomainError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "endpoint identity is invalid", 503);
  }
}

function bindingKey(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">): string {
  return createHash("sha256")
    .update(`${input.organizationId}\0${input.deviceId}\0${input.endpointIdentity}`, "utf8")
    .digest("hex");
}

export function deriveCloudflareManagedTransportRoute(
  input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">,
  managedBaseDomain: string,
): CloudflareManagedTransportRoute {
  if (!isManagedTransportBootstrapHostname(managedBaseDomain)) {
    throw new CloudDomainError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "managed base domain is invalid", 503);
  }
  if (!isValidEndpointIdentity(input.endpointIdentity)) {
    throw new CloudDomainError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "endpoint identity is invalid", 503);
  }
  const key = bindingKey(input);
  const routeLabel = `pl-${key.slice(0, 40)}`;
  const publicHostname = `${routeLabel}.${managedBaseDomain}`;
  if (!isManagedTransportBootstrapHostname(publicHostname)) {
    throw new CloudDomainError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "derived public hostname is invalid", 503);
  }
  return {
    tunnelName: `planloop-${key.slice(0, 32)}`,
    publicHostname,
    target: "http://127.0.0.1:8888",
    bindingKey: key,
  };
}

function providerError(code: string, message: string, httpStatus = 503): CloudDomainError {
  return new CloudDomainError(code, message, httpStatus);
}

function tunnelIdFrom(value: unknown): string {
  if (!isRecord(value) || typeof value.id !== "string" || !UUID.test(value.id)) {
    throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned an invalid tunnel identity");
  }
  return value.id;
}

function parseTunnelSummary(value: unknown): CloudflareTunnelSummary {
  if (!isRecord(value)) throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned an invalid tunnel response");
  const id = tunnelIdFrom(value);
  const configSrc = value.config_src;
  if (configSrc !== undefined && configSrc !== null && typeof configSrc !== "string") {
    throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned an invalid tunnel mode");
  }
  return {
    id,
    name: typeof value.name === "string" ? value.name : null,
    configSrc: configSrc as CloudflareTunnelSummary["configSrc"],
    status: typeof value.status === "string" ? value.status : null,
  };
}

function parseDnsRecord(value: unknown): CloudflareDnsRecord {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string" || typeof value.content !== "string" || typeof value.type !== "string") {
    throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned an invalid DNS record");
  }
  return {
    id: value.id,
    type: value.type,
    name: value.name,
    content: value.content,
    proxied: typeof value.proxied === "boolean" ? value.proxied : null,
  };
}

function parseApiError(status: number): CloudDomainError {
  if (status === 401 || status === 403) return providerError("CLOUDFLARE_AUTHORIZATION_FAILED", "Cloudflare API authorization failed");
  if (status === 404) return providerError("CLOUDFLARE_RESOURCE_NOT_FOUND", "Cloudflare resource was not found");
  if (status === 429) return providerError("CLOUDFLARE_RATE_LIMITED", "Cloudflare API rate limit reached");
  if (status >= 500) return providerError("CLOUDFLARE_API_UNAVAILABLE", "Cloudflare API is unavailable");
  return providerError("CLOUDFLARE_API_REJECTED", "Cloudflare API rejected the request");
}

/** Native-fetch Cloudflare API adapter. It never logs or returns the API token. */
export class CloudflareApiClient implements CloudflareTunnelApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: CloudflareFetch;
  // Keep the credential in a native private slot rather than an enumerable
  // options object. This prevents accidental object inspection/JSON logging
  // from exposing the deployment secret.
  #accountId: string;
  #zoneId: string;
  #apiToken: string;

  constructor(options: Pick<CloudflareManagedTransportProviderOptions, "accountId" | "zoneId" | "apiToken" | "apiBaseUrl" | "fetch">) {
    if (!options.accountId || /\s/.test(options.accountId) || options.accountId.length > 32) throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "Cloudflare account id is invalid");
    if (!options.zoneId || /\s/.test(options.zoneId) || options.zoneId.length > 64) throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "Cloudflare zone id is invalid");
    if (!options.apiToken || /[\u0000-\u001f\u007f]/.test(options.apiToken)) throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "Cloudflare API token is unavailable");
    this.#accountId = options.accountId;
    this.#zoneId = options.zoneId;
    this.#apiToken = options.apiToken;
    const base = options.apiBaseUrl ?? CLOUDFLARE_API_DEFAULT;
    try {
      const url = new URL(base);
      if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) throw new Error("unsafe API URL");
      this.baseUrl = url.toString().replace(/\/$/, "");
    } catch {
      throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "Cloudflare API URL is invalid");
    }
    this.fetchImpl = options.fetch ?? fetch;
  }

  private accountPath(path: string): string {
    return `/accounts/${encodeURIComponent(this.#accountId)}${path}`;
  }

  private async request<T>(
    operation: CloudflareApiOperation,
    method: string,
    path: string,
    body?: unknown,
    uniqueLookup = false,
    diagnostics?: CloudflareApiDiagnosticContext,
  ): Promise<T> {
    const retryableRead = method === "GET" && body === undefined;
    const maxAttempts = retryableRead ? 2 : 1;
    const appRequestId = sanitizeManagedTransportCorrelationId(diagnostics?.appRequestId);
    const appRequestIdField = appRequestId ? { appRequestId } : {};
    const railwayRequestIdHeader = sanitizeManagedTransportCorrelationId(diagnostics?.railwayRequestIdHeader);
    const railwayRequestIdHeaderField = railwayRequestIdHeader ? { railwayRequestIdHeader } : {};
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const timeoutSignal = AbortSignal.timeout(CLOUDFLARE_API_REQUEST_TIMEOUT_MS);
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.#apiToken}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          redirect: "error",
          signal: timeoutSignal,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        const retrying = attempt < maxAttempts;
        logCloudflareApiUnavailable({
          operation,
          failureKind: timeoutSignal.aborted || isCloudflareRequestTimeout(error) ? "request_timeout" : "network_request",
          attempt,
          retrying,
          ...appRequestIdField,
          ...railwayRequestIdHeaderField,
        });
        if (retrying) {
          await new Promise(resolve => setTimeout(resolve, CLOUDFLARE_READ_RETRY_DELAY_MS));
          continue;
        }
        throw providerError("CLOUDFLARE_API_UNAVAILABLE", "Cloudflare API request failed");
      }
      let finalUnavailableAttempt: { attempt: number; upstreamStatus: number; cfRay?: string } | undefined;
      if (!response.ok && response.status >= 500) {
        const retrying = attempt < maxAttempts;
        const cfRay = safeCloudflareRayId(response);
        logCloudflareApiUnavailable({
          operation,
          failureKind: "upstream_http_5xx",
          attempt,
          retrying,
          upstreamStatus: response.status,
          ...(cfRay ? { cfRay } : {}),
          ...appRequestIdField,
          ...railwayRequestIdHeaderField,
        });
        if (retrying) {
          try { await response.body?.cancel(); } catch { /* discard the failed response before the read-only retry */ }
          await new Promise(resolve => setTimeout(resolve, CLOUDFLARE_READ_RETRY_DELAY_MS));
          continue;
        }
        finalUnavailableAttempt = {
          attempt,
          upstreamStatus: response.status,
          ...(cfRay ? { cfRay } : {}),
          ...appRequestIdField,
          ...railwayRequestIdHeaderField,
        };
      }

      if (response.status === 204) return undefined as T;
      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch (error) {
        if (!response.ok) throw parseApiError(response.status);
        if (error instanceof SyntaxError) {
          throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned invalid JSON");
        }
        const retrying = retryableRead && attempt < maxAttempts;
        logCloudflareApiUnavailable({
          operation,
          failureKind: timeoutSignal.aborted || isCloudflareRequestTimeout(error) ? "request_timeout" : "network_request",
          attempt,
          retrying,
          ...appRequestIdField,
          ...railwayRequestIdHeaderField,
        });
        if (retrying) {
          try { await response.body?.cancel(); } catch { /* discard an interrupted read before the GET retry */ }
          await new Promise(resolve => setTimeout(resolve, CLOUDFLARE_READ_RETRY_DELAY_MS));
          continue;
        }
        throw providerError("CLOUDFLARE_API_UNAVAILABLE", "Cloudflare API response could not be read");
      }
      if (!response.ok && finalUnavailableAttempt) {
        const errorCodes = safeCloudflareApiErrorCodes(payload);
        if (errorCodes.length > 0) {
          try {
            console.warn(JSON.stringify({
              event: "cloudflare.api_error_codes",
              operation,
              ...finalUnavailableAttempt,
              errorCodes,
              ...railwayRequestIdHeaderField,
            }));
          } catch {
            // Diagnostic logging must never alter transport issuance behavior.
          }
        }
      }
      if (!response.ok) throw parseApiError(response.status);
      if (!isRecord(payload) || payload.success !== true || !("result" in payload)) {
        throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned an unsuccessful response");
      }
      if (uniqueLookup && isRecord(payload.result_info) && payload.result_info.total_count !== undefined) {
        const count = payload.result_info.total_count;
        if (!Number.isSafeInteger(count) || (count as number) < 0 || !Array.isArray(payload.result) || count !== payload.result.length) {
          throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare lookup scope is incomplete");
        }
      }
      return payload.result as T;
    }
    throw providerError("CLOUDFLARE_API_UNAVAILABLE", "Cloudflare API request failed");
  }

  async listTunnelsByName(name: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<readonly CloudflareTunnelSummary[]> {
    if (!/^planloop-[0-9a-f]{32}$/.test(name)) throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "tunnel name is invalid");
    const query = new URLSearchParams({ name, is_deleted: "false", per_page: "2", page: "1" });
    const result = await this.request<unknown>("tunnel.list_by_name", "GET", this.accountPath(`/cfd_tunnel?${query.toString()}`), undefined, true, diagnostics);
    if (!Array.isArray(result)) throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned invalid tunnel candidates");
    return result.map(parseTunnelSummary);
  }

  async createTunnel(input: { name: string; configSrc: "cloudflare" }, diagnostics?: CloudflareApiDiagnosticContext): Promise<CloudflareTunnelSummary> {
    const result = await this.request<unknown>("tunnel.create", "POST", this.accountPath("/cfd_tunnel"), { name: input.name, config_src: input.configSrc }, false, diagnostics);
    const summary = parseTunnelSummary(result);
    if (summary.configSrc !== "cloudflare") throw providerError("CLOUDFLARE_TUNNEL_MODE_MISMATCH", "Cloudflare returned a tunnel without remote management enabled");
    return summary;
  }

  async getTunnel(tunnelId: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<CloudflareTunnelSummary> {
    if (!UUID.test(tunnelId)) throw providerError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "tunnel id is invalid");
    return parseTunnelSummary(await this.request<unknown>("tunnel.read", "GET", this.accountPath(`/cfd_tunnel/${encodeURIComponent(tunnelId)}`), undefined, false, diagnostics));
  }

  async getTunnelConfiguration(tunnelId: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<unknown> {
    if (!UUID.test(tunnelId)) throw providerError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "tunnel id is invalid");
    const result = await this.request<unknown>("tunnel.configuration.read", "GET", this.accountPath(`/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`), undefined, false, diagnostics);
    if (!isRecord(result) || !isRecord(result.config) || (result.tunnel_id !== undefined && result.tunnel_id !== tunnelId)) {
      throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned invalid tunnel configuration");
    }
    return result.config;
  }

  async updateTunnelConfiguration(tunnelId: string, input: { ingress: readonly [{ hostname: string; service: "http://127.0.0.1:8888" }] }, diagnostics?: CloudflareApiDiagnosticContext): Promise<void> {
    if (!UUID.test(tunnelId) || input.ingress.length !== 1 || !isManagedTransportBootstrapHostname(input.ingress[0].hostname)) throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "tunnel ingress is invalid");
    await this.request("tunnel.configuration.update", "PUT", this.accountPath(`/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`), { config: { ingress: [...input.ingress, { service: "http_status:404" }] } }, false, diagnostics);
  }

  async getTunnelToken(tunnelId: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<string> {
    if (!UUID.test(tunnelId)) throw providerError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "tunnel id is invalid");
    const token = await this.request<unknown>("tunnel.token.read", "GET", this.accountPath(`/cfd_tunnel/${encodeURIComponent(tunnelId)}/token`), undefined, false, diagnostics);
    if (!isManagedTransportBootstrapToken(token)) throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned an invalid tunnel token");
    return token;
  }

  async listDnsRecords(hostname: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<readonly CloudflareDnsRecord[]> {
    if (!isManagedTransportBootstrapHostname(hostname)) throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "DNS hostname is invalid");
    // Read every record type at the exact hostname, including conflicting A/AAAA records.
    const query = new URLSearchParams({ "name.exact": hostname, per_page: "2", page: "1" });
    const result = await this.request<unknown>("dns.records.list", "GET", `/zones/${encodeURIComponent(this.#zoneId)}/dns_records?${query.toString()}`, undefined, true, diagnostics);
    if (!Array.isArray(result)) throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned invalid DNS records");
    return result.map(parseDnsRecord);
  }

  async createDnsCnameRecord(input: { hostname: string; target: string; proxied: boolean }, diagnostics?: CloudflareApiDiagnosticContext): Promise<CloudflareDnsRecord> {
    if (!isManagedTransportBootstrapHostname(input.hostname) || !isManagedTransportBootstrapHostname(input.target)) throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "DNS record is invalid");
    const result = await this.request<unknown>("dns.cname.create", "POST", `/zones/${encodeURIComponent(this.#zoneId)}/dns_records`, { type: "CNAME", name: input.hostname, content: input.target, ttl: 1, proxied: input.proxied }, false, diagnostics);
    return parseDnsRecord(result);
  }

  async updateDnsCnameRecord(recordId: string, input: { hostname: string; target: string; proxied: boolean }, diagnostics?: CloudflareApiDiagnosticContext): Promise<CloudflareDnsRecord> {
    if (!recordId || !isManagedTransportBootstrapHostname(input.hostname) || !isManagedTransportBootstrapHostname(input.target)) throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "DNS record is invalid");
    const result = await this.request<unknown>("dns.cname.update", "PUT", `/zones/${encodeURIComponent(this.#zoneId)}/dns_records/${encodeURIComponent(recordId)}`, { type: "CNAME", name: input.hostname, content: input.target, ttl: 1, proxied: input.proxied }, false, diagnostics);
    return parseDnsRecord(result);
  }

  async listConnections(tunnelId: string): Promise<readonly CloudflareConnector[]> {
    if (!UUID.test(tunnelId)) throw providerError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "tunnel id is invalid");
    const result = await this.request<unknown>("tunnel.connections.list", "GET", this.accountPath(`/cfd_tunnel/${encodeURIComponent(tunnelId)}/connections`));
    // The current Cloudflared API model calls this field `conns`; retain the
    // older `connections` spelling for compatible providers and fixtures.
    const connections = Array.isArray(result)
      ? result
      : isRecord(result) && Array.isArray(result.conns)
        ? result.conns
        : isRecord(result) && Array.isArray(result.connections)
          ? result.connections
          : null;
    if (!connections || connections.some((connection) => !isRecord(connection))) throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned invalid connector state");
    return connections.map((connector) => {
      if (typeof connector.id !== "string") throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned an invalid connector identity");
      return { ...connector, id: connector.id };
    });
  }

  async getConnector(tunnelId: string, connectorId: string): Promise<CloudflareConnector> {
    if (!UUID.test(tunnelId) || !UUID.test(connectorId)) throw providerError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "connector identity is invalid");
    const result = await this.request<unknown>("tunnel.connector.read", "GET", this.accountPath(`/cfd_tunnel/${encodeURIComponent(tunnelId)}/connectors/${encodeURIComponent(connectorId)}`));
    if (!isRecord(result) || typeof result.id !== "string") throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned an invalid connector");
    return { ...result, id: result.id };
  }

  async rotateTunnelToken(_tunnelId: string): Promise<string> {
    if (!UUID.test(_tunnelId)) throw providerError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "tunnel id is invalid");
    // Cloudflare's tunnel-secret update endpoint is the provider rotation
    // primitive. The generated secret is request-scoped and is never logged,
    // persisted, or returned; cloudflared receives only the refreshed token.
    const tunnelSecret = randomBytes(32).toString("base64");
    const updated = parseTunnelSummary(await this.request<unknown>("tunnel.secret.rotate", "PATCH", this.accountPath(`/cfd_tunnel/${encodeURIComponent(_tunnelId)}`), { tunnel_secret: tunnelSecret }));
    if (updated.id !== _tunnelId || updated.configSrc !== "cloudflare") throw providerError("CLOUDFLARE_TUNNEL_MODE_MISMATCH", "rotated tunnel is not remotely managed");
    return this.getTunnelToken(_tunnelId);
  }

  async deleteConnections(tunnelId: string, clientId?: string): Promise<void> {
    if (!UUID.test(tunnelId) || (clientId !== undefined && !UUID.test(clientId))) throw providerError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "connector identity is invalid");
    const query = clientId ? `?client_id=${encodeURIComponent(clientId)}` : "";
    await this.request("tunnel.connections.delete", "DELETE", this.accountPath(`/cfd_tunnel/${encodeURIComponent(tunnelId)}/connections${query}`));
  }
}

function bindingMatchesInput(binding: CloudflareManagedTransportBinding, input: ManagedTransportBootstrapBinding): boolean {
  return binding.organizationId === input.organizationId && binding.deviceId === input.deviceId && binding.endpointIdentity === input.endpointIdentity;
}

function bindingRecordFromMetadata(metadata: unknown): CloudflareManagedTransportBinding | null {
  if (!isRecord(metadata) || metadata.schemaVersion !== 1 || metadata.providerType !== CLOUDFLARE_PROVIDER_TYPE || typeof metadata.organizationId !== "string" || typeof metadata.deviceId !== "string" || typeof metadata.endpointIdentity !== "string" || typeof metadata.tunnelId !== "string" || typeof metadata.publicHostname !== "string" || typeof metadata.state !== "string" || typeof metadata.updatedAt !== "string") return null;
  if (!UUID.test(metadata.organizationId) || !UUID.test(metadata.deviceId) || !UUID.test(metadata.tunnelId) || !isValidEndpointIdentity(metadata.endpointIdentity) || !isManagedTransportBootstrapHostname(metadata.publicHostname) || !["PROVISIONING", "ACTIVE", "RETIRED"].includes(metadata.state) || !Number.isFinite(Date.parse(metadata.updatedAt))) return null;
  return {
    organizationId: metadata.organizationId,
    deviceId: metadata.deviceId,
    endpointIdentity: metadata.endpointIdentity,
    tunnelId: metadata.tunnelId,
    publicHostname: metadata.publicHostname,
    providerType: CLOUDFLARE_PROVIDER_TYPE,
    state: metadata.state as CloudflareManagedTransportBindingState,
    updatedAt: metadata.updatedAt,
  };
}

function metadataOf(row: unknown): Record<string, unknown> {
  if (!isRecord(row) || !isRecord(row.metadata)) return {};
  return row.metadata;
}

type ProviderBindingDb = PrismaClient & Record<string, any>;

async function serializable<T>(prisma: ProviderBindingDb, callback: (tx: Record<string, any>) => Promise<T>): Promise<T> {
  if (typeof prisma.$transaction !== "function") throw new Error("Cloudflare provider binding persistence is unavailable");
  return prisma.$transaction(callback, { isolationLevel: "Serializable" });
}

async function lockBinding(tx: Record<string, any>, key: string): Promise<void> {
  if (typeof tx.$executeRaw === "function") {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${CLOUDFLARE_PROVIDER_BINDING_RESOURCE}:${key}`}, 0))`;
  }
}

/** Durable provider binding projection using the existing AuditEvent ledger. */
export class PrismaCloudflareManagedTransportBindingStore implements CloudflareManagedTransportBindingStore {
  constructor(private readonly prisma: ProviderBindingDb) {}

  async find(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">): Promise<CloudflareManagedTransportBinding | null> {
    const key = bindingKey(input);
    const row = await this.prisma.auditEvent.findFirst({ where: { organizationId: input.organizationId, action: CLOUDFLARE_PROVIDER_BINDING_ACTION, resourceId: key }, orderBy: { createdAt: "desc" } });
    if (!row) return null;
    const binding = bindingRecordFromMetadata(metadataOf(row));
    if (!binding || binding.organizationId !== input.organizationId || binding.deviceId !== input.deviceId || binding.endpointIdentity !== input.endpointIdentity) throw providerError("CLOUDFLARE_PROVIDER_BINDING_CORRUPT", "Cloudflare provider binding is corrupt", 503);
    return binding;
  }

  async save(binding: CloudflareManagedTransportBinding): Promise<void> {
    assertUuid(binding.organizationId, "organizationId");
    assertUuid(binding.deviceId, "deviceId");
    assertUuid(binding.tunnelId, "tunnelId");
    if (binding.providerType !== CLOUDFLARE_PROVIDER_TYPE || !["PROVISIONING", "ACTIVE", "RETIRED"].includes(binding.state) || !isValidEndpointIdentity(binding.endpointIdentity) || !isManagedTransportBootstrapHostname(binding.publicHostname) || !Number.isFinite(Date.parse(binding.updatedAt))) throw providerError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "Cloudflare provider binding is invalid");
    const key = bindingKey(binding);
    await serializable(this.prisma, async (tx) => {
      await lockBinding(tx, key);
      const existing = await tx.auditEvent.findFirst({ where: { organizationId: binding.organizationId, action: CLOUDFLARE_PROVIDER_BINDING_ACTION, resourceId: key }, orderBy: { createdAt: "desc" } });
      const previous = existing ? bindingRecordFromMetadata(metadataOf(existing)) : null;
      if (existing && !previous) throw providerError("CLOUDFLARE_PROVIDER_BINDING_CORRUPT", "Cloudflare provider binding is corrupt");
      if (previous && previous.state !== "RETIRED" && (previous.tunnelId !== binding.tunnelId || previous.publicHostname !== binding.publicHostname)) throw providerError("CLOUDFLARE_PROVIDER_BINDING_CONFLICT", "Cloudflare provider binding conflicts with an active endpoint route");
      if (previous && previous.tunnelId === binding.tunnelId && previous.publicHostname === binding.publicHostname && previous.state === binding.state) return;
      await tx.auditEvent.create({ data: { organizationId: binding.organizationId, actorUserId: null, action: CLOUDFLARE_PROVIDER_BINDING_ACTION, resourceType: CLOUDFLARE_PROVIDER_BINDING_RESOURCE, resourceId: key, metadata: { schemaVersion: 1, providerType: binding.providerType, organizationId: binding.organizationId, deviceId: binding.deviceId, endpointIdentity: binding.endpointIdentity, tunnelId: binding.tunnelId, publicHostname: binding.publicHostname, state: binding.state, updatedAt: binding.updatedAt } } });
    });
  }
}

/** Disposable binding storage for fake-provider tests; never used by production wiring. */
export class InMemoryCloudflareManagedTransportBindingStore implements CloudflareManagedTransportBindingStore {
  private readonly bindings = new Map<string, CloudflareManagedTransportBinding>();
  async find(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">): Promise<CloudflareManagedTransportBinding | null> {
    return this.bindings.get(bindingKey(input)) ?? null;
  }
  async save(binding: CloudflareManagedTransportBinding): Promise<void> {
    assertUuid(binding.organizationId, "organizationId");
    assertUuid(binding.deviceId, "deviceId");
    assertUuid(binding.tunnelId, "tunnelId");
    if (binding.providerType !== CLOUDFLARE_PROVIDER_TYPE || !["PROVISIONING", "ACTIVE", "RETIRED"].includes(binding.state) || !isValidEndpointIdentity(binding.endpointIdentity) || !isManagedTransportBootstrapHostname(binding.publicHostname) || !Number.isFinite(Date.parse(binding.updatedAt))) throw providerError("CLOUDFLARE_PROVIDER_BINDING_INVALID", "Cloudflare provider binding is invalid");
    const key = bindingKey(binding);
    const existing = this.bindings.get(key);
    if (existing && existing.state !== "RETIRED" && (existing.tunnelId !== binding.tunnelId || existing.publicHostname !== binding.publicHostname)) throw providerError("CLOUDFLARE_PROVIDER_BINDING_CONFLICT", "Cloudflare provider binding conflicts with an active endpoint route");
    this.bindings.set(key, { ...binding });
  }
}

export interface CloudflareManagedTransportTokenRotationResult {
  tunnelId: string;
  publicHostname: string;
  token: string;
  providerTokenLifetime: typeof MANAGED_TRANSPORT_PROVIDER_TOKEN_LIFETIME_SEMANTICS;
  reason: "ENDPOINT_REBIND" | "DEVICE_REVOKED" | "CREDENTIAL_COMPROMISE" | "TRANSPORT_RETIREMENT";
}

/**
 * Production provider adapter. It derives a dedicated endpoint route from the
 * authoritative binding, provisions/reconciles the tunnel and DNS record, and
 * returns the provider token ephemerally. The token never enters the binding
 * ledger or Cloud core configuration.
 */
export class CloudflareManagedTransportBootstrapProvider implements ManagedTransportBootstrapProvider {
  readonly api: CloudflareTunnelApi;
  readonly bindingStore: CloudflareManagedTransportBindingStore;
  private readonly managedBaseDomain: string;

  constructor(options: CloudflareManagedTransportProviderOptions) {
    if (!options.bindingStore) throw providerError("CLOUDFLARE_PROVIDER_BINDING_STORE_REQUIRED", "a durable Cloudflare provider binding store is required");
    this.managedBaseDomain = options.managedBaseDomain;
    this.api = options.api ?? new CloudflareApiClient(options);
    this.bindingStore = options.bindingStore;
    if (!isManagedTransportBootstrapHostname(this.managedBaseDomain)) throw providerError("CLOUDFLARE_PROVIDER_CONFIGURATION_INVALID", "managed base domain is invalid");
  }

  private assertDnsScope(records: readonly CloudflareDnsRecord[], route: CloudflareManagedTransportRoute, tunnelId?: string): void {
    if (records.length > 1) throw providerError("CLOUDFLARE_DNS_AMBIGUOUS", "managed transport hostname has multiple DNS records");
    if (records.length === 1) {
      const record = records[0];
      if (!tunnelId || record.type !== "CNAME" || record.name !== route.publicHostname || record.content !== `${tunnelId}.cfargotunnel.com` || record.proxied !== true) {
        throw providerError("CLOUDFLARE_DNS_MISMATCH", "managed transport hostname is bound to a different DNS target");
      }
    }
  }

  private assertConfigurationScope(configuration: unknown, route: CloudflareManagedTransportRoute): void {
    if (!isRecord(configuration) || Object.entries(configuration).some(([key, value]) => {
      if (key === "ingress") return false;
      if (!isRecord(value)) return true;
      const fields = Object.keys(value);
      // Cloudflare adds this disabled default to the readback of our own ingress.
      if (key === "warp-routing" && fields.length === 1 && fields[0] === "enabled") {
        return value.enabled !== false;
      }
      return fields.length !== 0;
    })) {
      throw providerError("CLOUDFLARE_TUNNEL_CONFIGURATION_MISMATCH", "tunnel has configuration outside this endpoint scope");
    }
    const ingress = configuration.ingress ?? [];
    if (!Array.isArray(ingress) || ingress.length > 2) throw providerError("CLOUDFLARE_TUNNEL_CONFIGURATION_MISMATCH", "tunnel has unrelated ingress rules");
    let routed = false;
    let catchAll = false;
    for (const [index, rule] of ingress.entries()) {
      if (!isRecord(rule) || Object.entries(rule).some(([key, value]) => !["hostname", "service"].includes(key) && (key !== "originRequest" || !isRecord(value) || Object.keys(value).length !== 0))) {
        throw providerError("CLOUDFLARE_TUNNEL_CONFIGURATION_MISMATCH", "tunnel ingress has unrelated policy");
      }
      if (!routed && !catchAll && rule.hostname === route.publicHostname && rule.service === route.target) routed = true;
      else if (!catchAll && index === ingress.length - 1 && rule.hostname === undefined && rule.service === "http_status:404") catchAll = true;
      else throw providerError("CLOUDFLARE_TUNNEL_CONFIGURATION_MISMATCH", "tunnel ingress does not match this endpoint");
    }
  }

  private async ensureDns(route: CloudflareManagedTransportRoute, tunnelId: string, diagnostics?: CloudflareApiDiagnosticContext): Promise<void> {
    const target = `${tunnelId}.cfargotunnel.com`;
    const records = await this.api.listDnsRecords(route.publicHostname, diagnostics);
    // Recheck immediately before DNS creation to reject a race; never overwrite.
    this.assertDnsScope(records, route, tunnelId);
    if (records.length === 1) return;
    const created = await this.api.createDnsCnameRecord({ hostname: route.publicHostname, target, proxied: true }, diagnostics);
    if (created.type !== "CNAME" || created.name !== route.publicHostname || created.content !== target || created.proxied !== true) throw providerError("CLOUDFLARE_DNS_MISMATCH", "Cloudflare returned a mismatched DNS record");
  }

  async issue(input: ManagedTransportBootstrapBinding, context: ManagedTransportBootstrapIssueContext): Promise<ManagedTransportBootstrapProviderIssueResult> {
    assertBinding(input);
    const route = deriveCloudflareManagedTransportRoute(input, this.managedBaseDomain);
    const appRequestId = sanitizeManagedTransportCorrelationId(context.appRequestId);
    const railwayRequestIdHeader = sanitizeManagedTransportCorrelationId(context.railwayRequestIdHeader);
    const diagnostics = appRequestId || railwayRequestIdHeader
      ? {
        ...(appRequestId ? { appRequestId } : {}),
        ...(railwayRequestIdHeader ? { railwayRequestIdHeader } : {}),
      }
      : undefined;
    let binding = await this.bindingStore.find(input);
    if (binding && (!bindingMatchesInput(binding, input) || binding.providerType !== CLOUDFLARE_PROVIDER_TYPE)) throw providerError("CLOUDFLARE_PROVIDER_BINDING_CORRUPT", "Cloudflare provider binding does not match the endpoint authority");
    if (binding?.state === "RETIRED") binding = null;

    // Complete readonly conflict checks before the first provider or binding write.
    this.assertDnsScope(await this.api.listDnsRecords(route.publicHostname, diagnostics), route, binding?.tunnelId);
    const namedTunnels = await this.api.listTunnelsByName(route.tunnelName, diagnostics);
    if (namedTunnels.length > 1) throw providerError("CLOUDFLARE_TUNNEL_AMBIGUOUS", "managed tunnel name has multiple identities");
    if (namedTunnels.some(candidate => !UUID.test(candidate.id) || candidate.name !== route.tunnelName || candidate.configSrc !== "cloudflare")) {
      throw providerError("CLOUDFLARE_TUNNEL_BINDING_MISMATCH", "named tunnel identity does not match the endpoint route");
    }
    let tunnel: CloudflareTunnelSummary;
    if (binding) {
      if (binding.publicHostname !== route.publicHostname) throw providerError("CLOUDFLARE_PROVIDER_BINDING_CONFLICT", "endpoint route changed unexpectedly");
      if (namedTunnels.length !== 1 || namedTunnels[0].id !== binding.tunnelId) throw providerError("CLOUDFLARE_TUNNEL_BINDING_MISMATCH", "bound tunnel is not the unique endpoint tunnel");
      tunnel = await this.api.getTunnel(binding.tunnelId, diagnostics);
      if (tunnel.id !== binding.tunnelId) throw providerError("CLOUDFLARE_TUNNEL_BINDING_MISMATCH", "Cloudflare returned a different tunnel identity");
      if (tunnel.configSrc !== "cloudflare") throw providerError("CLOUDFLARE_TUNNEL_MODE_MISMATCH", "endpoint route is attached to a tunnel without remote management");
      if (tunnel.name !== route.tunnelName) throw providerError("CLOUDFLARE_TUNNEL_BINDING_MISMATCH", "bound tunnel name differs from the endpoint route");
      this.assertConfigurationScope(await this.api.getTunnelConfiguration(tunnel.id, diagnostics), route);
    } else {
      if (namedTunnels.length !== 0) throw providerError("CLOUDFLARE_PROVIDER_BINDING_CONFLICT", "an unbound tunnel already owns the endpoint name");
      tunnel = await this.api.createTunnel({ name: route.tunnelName, configSrc: "cloudflare" }, diagnostics);
      if (!UUID.test(tunnel.id) || tunnel.name !== route.tunnelName || tunnel.configSrc !== "cloudflare") throw providerError("CLOUDFLARE_TUNNEL_BINDING_MISMATCH", "created tunnel differs from the verified endpoint route");
      await this.bindingStore.save({ organizationId: input.organizationId, deviceId: input.deviceId, endpointIdentity: input.endpointIdentity, tunnelId: tunnel.id, publicHostname: route.publicHostname, providerType: CLOUDFLARE_PROVIDER_TYPE, state: "PROVISIONING", updatedAt: new Date(context.now).toISOString() });
    }
    await this.api.updateTunnelConfiguration(tunnel.id, { ingress: [{ hostname: route.publicHostname, service: route.target }] }, diagnostics);
    await this.ensureDns(route, tunnel.id, diagnostics);
    const token = await this.api.getTunnelToken(tunnel.id, diagnostics);
    await this.bindingStore.save({ organizationId: input.organizationId, deviceId: input.deviceId, endpointIdentity: input.endpointIdentity, tunnelId: tunnel.id, publicHostname: route.publicHostname, providerType: CLOUDFLARE_PROVIDER_TYPE, state: "ACTIVE", updatedAt: new Date(context.now).toISOString() });
    return { token, tunnelHostname: route.publicHostname, providerTokenLifetime: MANAGED_TRANSPORT_PROVIDER_TOKEN_LIFETIME_SEMANTICS };
  }

  async rotateToken(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">, reason: CloudflareManagedTransportTokenRotationResult["reason"]): Promise<CloudflareManagedTransportTokenRotationResult> {
    const binding = await this.bindingStore.find(input);
    if (!binding || binding.state !== "ACTIVE") throw providerError("CLOUDFLARE_PROVIDER_BINDING_NOT_FOUND", "active Cloudflare provider binding is required");
    const token = await this.api.rotateTunnelToken(binding.tunnelId);
    if (!isManagedTransportBootstrapToken(token)) throw providerError("CLOUDFLARE_RESPONSE_INVALID", "Cloudflare returned an invalid rotated token");
    return { tunnelId: binding.tunnelId, publicHostname: binding.publicHostname, token, providerTokenLifetime: MANAGED_TRANSPORT_PROVIDER_TOKEN_LIFETIME_SEMANTICS, reason };
  }

  async retire(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">): Promise<void> {
    const binding = await this.bindingStore.find(input);
    if (!binding || binding.state === "RETIRED") return;
    await this.api.deleteConnections(binding.tunnelId);
    await this.bindingStore.save({ ...binding, state: "RETIRED", updatedAt: new Date().toISOString() });
  }

  onEndpointRebind(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">): Promise<CloudflareManagedTransportTokenRotationResult> {
    return this.rotateToken(input, "ENDPOINT_REBIND");
  }
  async onDeviceRevoked(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">): Promise<void> {
    const binding = await this.bindingStore.find(input);
    if (!binding || binding.state === "RETIRED") return;
    await this.rotateToken(input, "DEVICE_REVOKED");
    await this.retire(input);
  }
  onCredentialCompromise(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">): Promise<CloudflareManagedTransportTokenRotationResult> {
    return this.rotateToken(input, "CREDENTIAL_COMPROMISE");
  }
  async onTransportRetirement(input: Pick<ManagedTransportBootstrapBinding, "organizationId" | "deviceId" | "endpointIdentity">): Promise<void> {
    const binding = await this.bindingStore.find(input);
    if (!binding || binding.state === "RETIRED") return;
    await this.rotateToken(input, "TRANSPORT_RETIREMENT");
    await this.retire(input);
  }
}
