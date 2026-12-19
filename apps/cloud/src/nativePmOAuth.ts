import { CloudDomainError } from "./errors.js";

export const CHATGPT_PM_CLIENT_ID = "https://chatgpt.com/oauth/client.json";
export const CHATGPT_PM_REDIRECT_URI = "https://chatgpt.com/connector_platform_oauth_redirect";
export const CODEX_PM_CLIENT_ID = "https://chatgpt.com/oauth/codex/client.json";
export const CODEX_PM_REGISTERED_REDIRECT_URI = "http://127.0.0.1/callback";
export const NATIVE_PM_CLIENT_IDS = [CHATGPT_PM_CLIENT_ID, CODEX_PM_CLIENT_ID] as const;
export type NativePmClientId = typeof NATIVE_PM_CLIENT_IDS[number];
export const NATIVE_PM_OAUTH_SCOPE = "planloop.pm";
export const WORKSPACE_MCP_OAUTH_SCOPE = "planloop.workspace";
export const NATIVE_PM_OFFLINE_SCOPE = "offline_access";
export const NATIVE_PM_RENEWABLE_SCOPE = `${NATIVE_PM_OAUTH_SCOPE} ${NATIVE_PM_OFFLINE_SCOPE}` as const;
export type NativeMcpScope = typeof NATIVE_PM_OAUTH_SCOPE | typeof WORKSPACE_MCP_OAUTH_SCOPE;
export type NativeMcpGrant = NativeMcpScope | `${NativeMcpScope} ${typeof NATIVE_PM_OFFLINE_SCOPE}`;
export const NATIVE_PM_REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
export const NATIVE_PM_CONSENT_PATH = "/v1/auth/pm/consent";

export function requestsPmOfflineAccess(scope: string): boolean {
  return scope.split(" ").includes(NATIVE_PM_OFFLINE_SCOPE);
}

export function isNativePmScope(scope: string, base: NativeMcpScope = NATIVE_PM_OAUTH_SCOPE): boolean {
  return scope === base || scope === `${base} ${NATIVE_PM_OFFLINE_SCOPE}` || scope === `${NATIVE_PM_OFFLINE_SCOPE} ${base}`;
}

export function isNativeMcpGrant(scope: string): boolean {
  return isNativePmScope(scope) || isNativePmScope(scope, WORKSPACE_MCP_OAUTH_SCOPE);
}

export function parseNativePmResource(value: string): string {
  const resource = new URL(value);
  if (resource.protocol !== "https:" || resource.username || resource.password || resource.search || resource.hash
      || resource.pathname !== "/pm/mcp" || resource.href !== value) {
    throw new Error("PLANLOOP_PM_OAUTH_RESOURCE must be the exact public HTTPS /pm/mcp URL");
  }
  return resource.href;
}

export function parseWorkspaceMcpResource(value: string): string {
  const resource = new URL(value);
  if (resource.protocol !== "https:" || resource.username || resource.password || resource.search || resource.hash
      || resource.pathname !== "/mcp" || resource.href !== value) {
    throw new Error("PLANLOOP_WORKSPACE_MCP_OAUTH_RESOURCE must be the exact public HTTPS /mcp URL");
  }
  return resource.href;
}

export function nativePmAuthorizationServerMetadata(issuer: string, scopes: readonly NativeMcpScope[] = [NATIVE_PM_OAUTH_SCOPE]) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/v1/auth/pm/authorize`,
    token_endpoint: `${issuer}/v1/auth/pm/token`,
    revocation_endpoint: `${issuer}/v1/auth/pm/revoke`,
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
    code_challenge_methods_supported: ["S256"],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...scopes, NATIVE_PM_OFFLINE_SCOPE],
  };
}

export function isNativePmClientId(value: unknown): value is NativePmClientId {
  return typeof value === "string" && (NATIVE_PM_CLIENT_IDS as readonly string[]).includes(value);
}

/** Codex uses the stable CIMD /callback with a port selected for this authorization. */
export function isNativePmClientRedirect(clientId: string, redirectUri: string): boolean {
  if (clientId === CHATGPT_PM_CLIENT_ID) return redirectUri === CHATGPT_PM_REDIRECT_URI;
  if (clientId !== CODEX_PM_CLIENT_ID) return false;
  const match = /^http:\/\/127\.0\.0\.1:([0-9]{1,5})\/callback$/u.exec(redirectUri);
  if (!match) return false;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return false;
  try {
    const url = new URL(redirectUri);
    return url.protocol === "http:" && url.hostname === "127.0.0.1" && url.pathname === "/callback"
      && !url.username && !url.password && !url.search && !url.hash && url.href === redirectUri;
  } catch {
    return false;
  }
}

export function nativePmAuthorizationCallback(issuer: string, redirectUri: string, state: string, result: { code: string } | { error: string }): string {
  if (!isNativePmClientRedirect(CHATGPT_PM_CLIENT_ID, redirectUri)
      && !isNativePmClientRedirect(CODEX_PM_CLIENT_ID, redirectUri)) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the PM OAuth redirect is not registered", 400);
  }
  const url = new URL(redirectUri);
  url.searchParams.set("iss", issuer);
  url.searchParams.set("state", state);
  for (const [key, value] of Object.entries(result)) url.searchParams.set(key, value);
  return url.toString();
}

/** Fetches only a pinned first-party metadata document; a request never selects a fetch target. */
export async function verifyNativePmClientMetadata(
  clientId: string,
  redirectUri: string,
  fetchClient: typeof fetch = fetch,
): Promise<void> {
  if (!isNativePmClientId(clientId) || !isNativePmClientRedirect(clientId, redirectUri)) {
    throw new CloudDomainError("PM_OAUTH_CLIENT_METADATA_UNAVAILABLE", "the MCP OAuth client is not registered", 400);
  }
  try {
    const response = await fetchClient(clientId, {
      headers: { accept: "application/json" },
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok || !response.body) throw new Error("client metadata unavailable");
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let body = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 16_384) throw new Error("client metadata too large");
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
    }
    const client = JSON.parse(body);
    const includes = (values: unknown, value: string) => Array.isArray(values) && values.includes(value);
    const registeredRedirect = clientId === CHATGPT_PM_CLIENT_ID ? CHATGPT_PM_REDIRECT_URI : CODEX_PM_REGISTERED_REDIRECT_URI;
    if (client?.client_id !== clientId || !includes(client.redirect_uris, registeredRedirect)
        || !includes(client.grant_types, "authorization_code") || !includes(client.response_types, "code")
        || !includes(client.token_endpoint_auth_methods_supported, "none")
        || (clientId === CODEX_PM_CLIENT_ID && (!includes(client.grant_types, "refresh_token") || client.application_type !== "native"))) {
      throw new Error("client metadata incompatible");
    }
  } catch {
    throw new CloudDomainError("PM_OAUTH_CLIENT_METADATA_UNAVAILABLE", "MCP OAuth client metadata could not be verified", 503);
  }
}

/** Backward-compatible helper for callers that only validate the ChatGPT connector. */
export function verifyChatGptPmClientMetadata(fetchClient: typeof fetch = fetch): Promise<void> {
  return verifyNativePmClientMetadata(CHATGPT_PM_CLIENT_ID, CHATGPT_PM_REDIRECT_URI, fetchClient);
}
