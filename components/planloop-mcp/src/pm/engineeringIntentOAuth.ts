import type { AppConfig } from "../config.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const DEFAULT_SCOPES = ["openid", "profile"];
export const PM_OAUTH_SCOPES_MAX_BYTES = 4 * 1024;
export const PM_OAUTH_SCOPES_MAX_COUNT = 32;
export const PM_OAUTH_SCOPE_MAX_LENGTH = 128;

/** The path-specific RFC 9728 metadata document for the PM MCP resource. */
export const PM_INTENT_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/pm/mcp";
export const PM_INTENT_OAUTH_SCOPE = "planloop.pm";
export const WORKSPACE_MCP_OAUTH_SCOPE = "planloop.workspace";

export interface EngineeringIntentMcpOAuthConfig {
  publicOrigin: string;
  oauthIssuer: string;
  oauthScopes: string[];
}

function parseOrigin(raw: string, field: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`${field} must be an absolute HTTPS origin (or loopback HTTP origin).`); }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if ((url.protocol !== "https:" && !loopbackHttp) || url.username || url.password || url.search || url.hash || (url.pathname !== "" && url.pathname !== "/")) {
    throw new Error(`${field} must be a credential-free HTTPS origin (or loopback HTTP origin).`);
  }
  return url.origin;
}

function parseIssuer(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("MCP_PM_OAUTH_ISSUER must be an absolute HTTPS origin."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("MCP_PM_OAUTH_ISSUER must be a credential-free HTTPS URL without query or fragment.");
  }
  // Preserve the configured issuer identifier exactly. OAuth issuer matching
  // is exact and may include a tenant/path, a non-default port, or a trailing
  // slash; URL.origin would silently discard that identity material.
  return raw;
}

function parseScopes(raw: string | undefined): string[] {
  const input = raw ?? DEFAULT_SCOPES.join(" ");
  if (Buffer.byteLength(input, "utf8") > PM_OAUTH_SCOPES_MAX_BYTES) {
    throw new Error(`MCP_PM_OAUTH_SCOPES exceeds ${PM_OAUTH_SCOPES_MAX_BYTES} bytes.`);
  }
  const scopes = input.split(/\s+/u).map(scope => scope.trim()).filter(Boolean);
  if (
    scopes.length === 0 ||
    scopes.length > PM_OAUTH_SCOPES_MAX_COUNT ||
    scopes.some(scope => scope.length > PM_OAUTH_SCOPE_MAX_LENGTH || !/^[A-Za-z0-9._:-]+$/u.test(scope))
  ) {
    throw new Error("MCP_PM_OAUTH_SCOPES must contain OAuth scope tokens separated by spaces.");
  }
  return [...new Set(scopes)];
}

/** Resolve PM OAuth discovery configuration without changing the readonly MCP config contract. */
export function resolveEngineeringIntentMcpOAuth(
  config: Pick<AppConfig, "host" | "port">,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): EngineeringIntentMcpOAuthConfig | undefined {
  const configuredOrigin = environment.MCP_PM_PUBLIC_ORIGIN?.trim();
  const configuredIssuer = environment.MCP_PM_OAUTH_ISSUER?.trim();
  if (!configuredOrigin && !configuredIssuer && LOOPBACK_HOSTS.has(config.host)) return undefined;
  if (!configuredOrigin || !configuredIssuer) {
    throw new Error("MCP_PM_PUBLIC_ORIGIN and MCP_PM_OAUTH_ISSUER are required for PM OAuth discovery.");
  }
  return {
    publicOrigin: parseOrigin(configuredOrigin, "MCP_PM_PUBLIC_ORIGIN"),
    oauthIssuer: parseIssuer(configuredIssuer),
    oauthScopes: parseScopes(environment.MCP_PM_OAUTH_SCOPES),
  };
}

export function buildPmIntentResourceUri(config: EngineeringIntentMcpOAuthConfig): string {
  return `${config.publicOrigin}/pm/mcp`;
}

export function buildPmIntentResourceMetadataUri(config: EngineeringIntentMcpOAuthConfig): string {
  return `${config.publicOrigin}${PM_INTENT_RESOURCE_METADATA_PATH}`;
}

export function buildPmIntentResourceMetadata(config: EngineeringIntentMcpOAuthConfig): {
  resource: string;
  authorization_servers: [string];
  scopes_supported: string[];
  bearer_methods_supported: ["header"];
} {
  return {
    resource: buildPmIntentResourceUri(config),
    authorization_servers: [config.oauthIssuer],
    scopes_supported: [...config.oauthScopes],
    bearer_methods_supported: ["header"],
  };
}

export function buildPmIntentWwwAuthenticate(resourceMetadataUri: string): string {
  return `Bearer resource_metadata="${resourceMetadataUri}", error="invalid_token", error_description="Authentication is required"`;
}

export function buildPmIntentHttpWwwAuthenticate(resourceMetadataUri: string): string {
  return `Bearer realm="planloop-engineering-intent", resource_metadata="${resourceMetadataUri}"`;
}
