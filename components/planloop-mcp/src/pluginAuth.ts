import type { ControlAccessExchangeResponse } from "@planloop/shared-contracts";
import { ControlledAuthorityError } from "./controlledAuthority.js";
import type { ControlPlaneClient, McpTraceContext } from "./controlPlaneClient.js";

/**
 * Authentication mode for the Plugin-facing MCP resource.
 *
 * This is deliberately separate from the Cloudflare Access transport mode:
 * Cloudflare may attest transport provenance, but it is never an OAuth login
 * authority for the Plugin resource.
 */
export const PLUGIN_HUMAN_BEARER_MODE = "human_bearer" as const;
export const PLUGIN_AUTH_MODE_ENV = "MCP_PLUGIN_AUTH_MODE";
export const PLUGIN_OAUTH_ISSUER_ENV = "MCP_PLUGIN_OAUTH_ISSUER";
export const PLUGIN_OAUTH_SCOPES_ENV = "MCP_PLUGIN_OAUTH_SCOPES";
export const PLUGIN_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const DEFAULT_OAUTH_SCOPES = ["openid", "profile"];
const MAX_OAUTH_SCOPES_BYTES = 4 * 1024;
const MAX_OAUTH_SCOPES_COUNT = 32;
const MAX_OAUTH_SCOPE_LENGTH = 128;
const MAX_BEARER_BYTES = 8 * 1024;

export interface PluginMcpOAuthConfig {
  publicOrigin: string;
  oauthIssuer: string;
  oauthScopes: string[];
}
export type PluginAuthMode = typeof PLUGIN_HUMAN_BEARER_MODE;

function parsePublicOrigin(raw: string, field: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${field} must be an absolute HTTPS origin (or loopback HTTP origin).`);
  }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (
    (url.protocol !== "https:" && !loopbackHttp) ||
    url.username || url.password || url.search || url.hash ||
    (url.pathname !== "" && url.pathname !== "/")
  ) {
    throw new Error(`${field} must be a credential-free HTTPS origin (or loopback HTTP origin).`);
  }
  return url.origin;
}

function parseIssuer(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${PLUGIN_OAUTH_ISSUER_ENV} must be an absolute HTTPS URL.`);
  }
  if (
    url.protocol !== "https:" || url.username || url.password ||
    url.search || url.hash
  ) {
    throw new Error(`${PLUGIN_OAUTH_ISSUER_ENV} must be a credential-free HTTPS URL without query or fragment.`);
  }
  // Cloudflare Access is edge/transport infrastructure in this contract, not
  // the Plugin's authentication broker. Reject its issuer explicitly so a
  // configuration mistake cannot publish it as the login authority.
  const hostname = url.hostname.toLowerCase();
  if (hostname === "cloudflareaccess.com" || hostname.endsWith(".cloudflareaccess.com")) {
    throw new Error(`${PLUGIN_OAUTH_ISSUER_ENV} must identify an approved external OIDC provider, not Cloudflare Access.`);
  }
  // Keep path/trailing-slash identity exact; issuer comparison is exact.
  return raw;
}

function parseScopes(raw: string | undefined): string[] {
  const input = raw?.trim() || DEFAULT_OAUTH_SCOPES.join(" ");
  if (Buffer.byteLength(input, "utf8") > MAX_OAUTH_SCOPES_BYTES) {
    throw new Error(`${PLUGIN_OAUTH_SCOPES_ENV} exceeds ${MAX_OAUTH_SCOPES_BYTES} bytes.`);
  }
  const scopes = input
    .split(/\s+/u)
    .map(scope => scope.trim())
    .filter(Boolean);
  if (
    scopes.length === 0 || scopes.length > MAX_OAUTH_SCOPES_COUNT ||
    scopes.some(scope => scope.length > MAX_OAUTH_SCOPE_LENGTH || !/^[A-Za-z0-9._:-]+$/u.test(scope))
  ) {
    throw new Error(`${PLUGIN_OAUTH_SCOPES_ENV} must contain OAuth scope tokens separated by spaces.`);
  }
  return [...new Set(scopes)];
}

/** Resolve Plugin OIDC configuration without introducing a second authority. */
export function resolvePluginMcpOAuth(
  config: { host: string; port: number },
  environment: Readonly<Record<string, string | undefined>> = process.env,
): PluginMcpOAuthConfig | undefined {
  const mode = environment[PLUGIN_AUTH_MODE_ENV]?.trim();
  const configuredOrigin = environment.MCP_PUBLIC_ORIGIN?.trim();
  const configuredIssuer = environment[PLUGIN_OAUTH_ISSUER_ENV]?.trim();
  const configuredScopes = environment[PLUGIN_OAUTH_SCOPES_ENV];
  const hasAny = Boolean(mode || configuredOrigin || configuredIssuer || configuredScopes);

  if (!hasAny && LOOPBACK_HOSTS.has(config.host)) return undefined;
  if (mode !== PLUGIN_HUMAN_BEARER_MODE) {
    if (mode) throw new Error(`${PLUGIN_AUTH_MODE_ENV} must be ${PLUGIN_HUMAN_BEARER_MODE}.`);
    // Do not claim Plugin auth is configured merely because unrelated
    // Cloudflare settings are present. The existing access-exchange mode
    // remains the owner of those settings.
    return undefined;
  }
  if (!configuredOrigin || !configuredIssuer) {
    throw new Error(`${PLUGIN_AUTH_MODE_ENV} requires MCP_PUBLIC_ORIGIN and ${PLUGIN_OAUTH_ISSUER_ENV}.`);
  }
  // `port` is intentionally accepted for parity with other OAuth resolvers;
  // this adapter does not silently relax the managed-runtime bind guard.
  void config.port;
  return {
    publicOrigin: parsePublicOrigin(configuredOrigin, "MCP_PUBLIC_ORIGIN"),
    oauthIssuer: parseIssuer(configuredIssuer),
    oauthScopes: parseScopes(configuredScopes),
  };
}
/**
 * Parse only the standard Authorization bearer header. Cloudflare's
 * `cf-access-jwt-assertion` header is intentionally ignored and can never be
 * substituted for the external OIDC human bearer.
 */
export function parsePluginHumanBearer(headers: { authorization?: unknown }): string {
  const raw = headers.authorization;
  if (
    Array.isArray(raw) || typeof raw !== "string" ||
    Buffer.byteLength(raw, "utf8") > MAX_BEARER_BYTES ||
    !/^Bearer\s+[^\s]+$/u.test(raw)
  ) {
    throw new ControlledAuthorityError("PLUGIN_HUMAN_BEARER_REQUIRED", "An approved external OIDC bearer is required.", 401);
  }
  return raw;
}

function assertNonCloudflareIssuer(issuer: string): void {
  let url: URL;
  try { url = new URL(issuer); } catch { throw new Error("Plugin OAuth issuer is invalid."); }
  const hostname = url.hostname.toLowerCase();
  if (hostname === "cloudflareaccess.com" || hostname.endsWith(".cloudflareaccess.com")) {
    throw new Error("Cloudflare Access cannot be the Plugin OAuth authorization server.");
  }
}

export function buildPluginResourceMetadata(config: PluginMcpOAuthConfig, mcpPath = "/mcp"): {
  resource: string;
  authorization_servers: [string];
  scopes_supported: string[];
  bearer_methods_supported: ["header"];
} {
  assertNonCloudflareIssuer(config.oauthIssuer);
  return {
    resource: `${config.publicOrigin}${mcpPath}`,
    authorization_servers: [config.oauthIssuer],
    scopes_supported: [...config.oauthScopes],
    bearer_methods_supported: ["header"],
  };
}

export function buildPluginResourceMetadataUri(config: PluginMcpOAuthConfig, mcpPath = "/mcp"): string {
  return `${config.publicOrigin}${PLUGIN_RESOURCE_METADATA_PATH}`;
}

export function buildPluginWwwAuthenticate(config: PluginMcpOAuthConfig, mcpPath = "/mcp"): string {
  return `Bearer realm="planloop-plugin", resource_metadata="${buildPluginResourceMetadataUri(config, mcpPath)}"`;
}

/** Request-scoped adapter; Cloud remains the sole source of ALLOW/DENY. */
export function createPluginHumanBearerAdapter(controlPlaneClient: ControlPlaneClient): {
  exchangeHumanBearer(
    bearer: string,
    endpointIdentity: string,
    repositoryAlias?: string,
    traceContext?: McpTraceContext,
  ): Promise<ControlAccessExchangeResponse>;
} {
  return {
    exchangeHumanBearer: (bearer, endpointIdentity, repositoryAlias, traceContext) => {
      if (typeof controlPlaneClient.exchangePluginHumanBearer !== "function") {
        throw new ControlledAuthorityError("PLUGIN_AUTH_EXCHANGE_UNAVAILABLE", "Plugin human-bearer exchange is unavailable.", 503);
      }
      return controlPlaneClient.exchangePluginHumanBearer(bearer, endpointIdentity, repositoryAlias, traceContext);
    },
  };
}
