import { CloudDomainError } from "./errors.js";

export const CHATGPT_PM_CLIENT_ID = "https://chatgpt.com/oauth/client.json";
export const CHATGPT_PM_REDIRECT_URI = "https://chatgpt.com/connector_platform_oauth_redirect";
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

export function nativePmAuthorizationCallback(issuer: string, state: string, result: { code: string } | { error: string }): string {
  const url = new URL(CHATGPT_PM_REDIRECT_URI);
  url.searchParams.set("iss", issuer);
  url.searchParams.set("state", state);
  for (const [key, value] of Object.entries(result)) url.searchParams.set(key, value);
  return url.toString();
}

/** The deployment accepts only the pinned ChatGPT document. A request cannot select a fetch target. */
export async function verifyChatGptPmClientMetadata(fetchClient: typeof fetch = fetch): Promise<void> {
  try {
    const response = await fetchClient(CHATGPT_PM_CLIENT_ID, {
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
    if (client?.client_id !== CHATGPT_PM_CLIENT_ID || !includes(client.redirect_uris, CHATGPT_PM_REDIRECT_URI)
        || !includes(client.grant_types, "authorization_code") || !includes(client.response_types, "code")
        || !includes(client.token_endpoint_auth_methods_supported, "none")) {
      throw new Error("client metadata incompatible");
    }
  } catch {
    throw new CloudDomainError("PM_OAUTH_CLIENT_METADATA_UNAVAILABLE", "ChatGPT client metadata could not be verified", 503);
  }
}
