import { createPublicKey, verify as verifySignature } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

const MAX_ASSERTION_BYTES = 16 * 1024;
const CLOCK_SKEW_SECONDS = 60;
const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;

export const CLOUDFLARE_ACCESS_MODE = "cloudflare_access" as const;
export const CLOUDFLARE_ACCESS_TEAM_DOMAIN_ENV = "MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN";
export const CLOUDFLARE_ACCESS_AUDIENCE_ENV = "MCP_CLOUDFLARE_ACCESS_AUDIENCE";
export const MCP_PUBLIC_ORIGIN_ENV = "MCP_PUBLIC_ORIGIN";
export const MCP_OAUTH_SCOPES_ENV = "MCP_OAUTH_SCOPES";

export interface CloudflareAccessAuthConfig {
  teamDomain: string;
  audience: string;
  publicOrigin: string;
  oauthScopes: string[];
}

type JsonWebKey = {
  kid?: unknown;
  kty?: unknown;
  alg?: unknown;
  use?: unknown;
  n?: unknown;
  e?: unknown;
};

type JwksResponse = { keys?: unknown };
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

type CachedJwks = {
  expiresAt: number;
  keys: Map<string, JsonWebKey>;
};

const jwksCache = new Map<string, CachedJwks>();

function decodeBase64Url(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error("Invalid base64url segment.");
  return Buffer.from(value, "base64url");
}

function parseJsonSegment<T>(value: string): T {
  const decoded = decodeBase64Url(value).toString("utf8");
  return JSON.parse(decoded) as T;
}

function getAssertion(headers: IncomingHttpHeaders): string | undefined {
  const raw = headers["cf-access-jwt-assertion"];
  const value = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : undefined) : raw;
  if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value, "utf8") > MAX_ASSERTION_BYTES) {
    return undefined;
  }
  return value;
}

function audienceMatches(value: unknown, expected: string): boolean {
  if (typeof value === "string") return value === expected;
  return Array.isArray(value) && value.every(item => typeof item === "string") && value.includes(expected);
}

function parseJwks(input: unknown): Map<string, JsonWebKey> {
  const keys = (input as JwksResponse | null)?.keys;
  if (!Array.isArray(keys)) throw new Error("Cloudflare Access JWKS is invalid.");
  const output = new Map<string, JsonWebKey>();
  for (const candidate of keys) {
    if (!candidate || typeof candidate !== "object") continue;
    const key = candidate as JsonWebKey;
    if (
      typeof key.kid === "string" &&
      key.kty === "RSA" &&
      key.alg === "RS256" &&
      typeof key.n === "string" &&
      typeof key.e === "string"
    ) {
      output.set(key.kid, key);
    }
  }
  if (output.size === 0) throw new Error("Cloudflare Access JWKS has no supported RS256 keys.");
  return output;
}

async function fetchJwks(config: CloudflareAccessAuthConfig, fetcher: FetchLike): Promise<Map<string, JsonWebKey>> {
  const cached = jwksCache.get(config.teamDomain);
  if (cached && cached.expiresAt > Date.now()) return cached.keys;

  const response = await fetcher(`${config.teamDomain}/cdn-cgi/access/certs`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Cloudflare Access JWKS request failed with ${response.status}.`);
  const keys = parseJwks(await response.json());
  jwksCache.set(config.teamDomain, { expiresAt: Date.now() + JWKS_CACHE_TTL_MS, keys });
  return keys;
}

function claimSeconds(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Verify the signed assertion Cloudflare Access injects before proxying to an
 * origin. The origin never trusts a user-supplied identity header without
 * checking the Access signing key, issuer, audience, and time bounds.
 */
export async function cloudflareAccessAssertionMatches(
  headers: IncomingHttpHeaders,
  config: CloudflareAccessAuthConfig,
  fetcher: FetchLike = fetch,
): Promise<boolean> {
  const token = getAssertion(headers);
  if (!token) return false;

  const segments = token.split(".");
  if (segments.length !== 3 || segments.some(segment => segment.length === 0 || segment.length > MAX_ASSERTION_BYTES)) {
    return false;
  }

  try {
    const header = parseJsonSegment<{ alg?: unknown; kid?: unknown }>(segments[0]);
    const payload = parseJsonSegment<{ iss?: unknown; aud?: unknown; exp?: unknown; nbf?: unknown }>(segments[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string") return false;
    if (payload.iss !== config.teamDomain || !audienceMatches(payload.aud, config.audience)) return false;

    const now = Math.floor(Date.now() / 1000);
    const exp = claimSeconds(payload.exp);
    if (exp === undefined || now > exp + CLOCK_SKEW_SECONDS) return false;
    const nbf = claimSeconds(payload.nbf);
    if (nbf !== undefined && now + CLOCK_SKEW_SECONDS < nbf) return false;

    let keys = await fetchJwks(config, fetcher);
    let key = keys.get(header.kid);
    if (!key) {
      // A signing-key rotation may race the cache window. Refresh once before
      // rejecting the assertion, without allowing arbitrary key URLs.
      jwksCache.delete(config.teamDomain);
      keys = await fetchJwks(config, fetcher);
      key = keys.get(header.kid);
    }
    if (!key || typeof key.n !== "string" || typeof key.e !== "string") return false;

    const publicKey = createPublicKey({ key: { kty: "RSA", n: key.n, e: key.e }, format: "jwk" });
    const signedBytes = Buffer.from(`${segments[0]}.${segments[1]}`, "ascii");
    const signature = decodeBase64Url(segments[2]);
    return verifySignature("RSA-SHA256", signedBytes, publicKey, signature);
  } catch {
    return false;
  }
}

export function buildCloudflareResourceMetadata(config: CloudflareAccessAuthConfig, mcpPath = "/mcp"): {
  resource: string;
  authorization_servers: [string];
  scopes_supported: string[];
  bearer_methods_supported: ["header"];
} {
  return {
    resource: `${config.publicOrigin}${mcpPath}`,
    // Cloudflare Managed OAuth publishes its RFC 8414 metadata on the
    // protected application origin, so the issuer is the public app origin.
    authorization_servers: [config.publicOrigin],
    scopes_supported: [...config.oauthScopes],
    bearer_methods_supported: ["header"],
  };
}

export function buildCloudflareResourceMetadataUri(config: CloudflareAccessAuthConfig, mcpPath = "/mcp"): string {
  return `${config.publicOrigin}/.well-known/oauth-protected-resource${mcpPath === "/mcp" ? "/mcp" : ""}`;
}

export function buildCloudflareWwwAuthenticate(config: CloudflareAccessAuthConfig, mcpPath = "/mcp"): string {
  const metadataUri = buildCloudflareResourceMetadataUri(config, mcpPath);
  return `Bearer resource_metadata="${metadataUri}"`;
}
