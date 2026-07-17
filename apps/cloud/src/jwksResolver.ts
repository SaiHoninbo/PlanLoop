import type { JWK } from "jose";

interface JwksResolverOptions {
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
  refreshCooldownMs?: number;
  now?: () => number;
}

interface CacheEntry {
  fetchedAt: number;
  keys: readonly JWK[];
  lastForcedRefreshAt: number | null;
}

const DEFAULT_CACHE_TTL_MS = 300_000;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;
const DEFAULT_REFRESH_COOLDOWN_MS = 30_000;

function assertHttpsUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:") {
    throw new Error("JWKS URL must use HTTPS");
  }
  return url;
}

function isJwk(value: unknown): value is JWK {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const key = value as Record<string, unknown>;
  return typeof key.kty === "string" && (key.kid === undefined || typeof key.kid === "string");
}

async function readBoundedBody(response: Response, maxResponseBytes: number): Promise<string> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && Number.isFinite(Number(declaredLength)) && Number(declaredLength) > maxResponseBytes) {
    throw new Error("JWKS response exceeds configured size limit");
  }

  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxResponseBytes) {
      throw new Error("JWKS response exceeds configured size limit");
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > maxResponseBytes) {
        throw new Error("JWKS response exceeds configured size limit");
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

function parseKeys(payload: unknown): readonly JWK[] {
  if (!payload || typeof payload !== "object" || !Array.isArray((payload as { keys?: unknown }).keys)) {
    throw new Error("JWKS response must contain a keys array");
  }
  const keys = (payload as { keys: unknown[] }).keys;
  if (!keys.every(isJwk)) throw new Error("JWKS response contains an invalid key");

  const kids = new Set<string>();
  for (const key of keys) {
    if (typeof key.kid === "string") {
      if (kids.has(key.kid)) throw new Error("JWKS response contains duplicate key ids");
      kids.add(key.kid);
    }
  }
  return keys;
}

export class JwksResolver {
  private readonly fetchImpl: typeof fetch;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly refreshCooldownMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: JwksResolverOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.refreshCooldownMs = options.refreshCooldownMs ?? DEFAULT_REFRESH_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
  }

  async resolve(jwksUri: string, kid?: string): Promise<readonly JWK[]> {
    const url = assertHttpsUrl(jwksUri);
    const cacheKey = url.toString();
    const currentTime = this.now();
    const cached = this.cache.get(cacheKey);
    const cachedFresh = cached !== undefined && currentTime - cached.fetchedAt < this.cacheTtlMs;
    const cachedMatches = cached?.keys.filter((key) => kid === undefined || key.kid === kid) ?? [];
    if (cachedFresh && cachedMatches.length > 0) return cachedMatches;

    const shouldForceRefresh = cachedFresh && kid !== undefined && cachedMatches.length === 0;
    if (shouldForceRefresh && cached?.lastForcedRefreshAt !== null && currentTime - cached.lastForcedRefreshAt < this.refreshCooldownMs) {
      throw new Error("JWKS key id is not available during refresh cooldown");
    }

    try {
      const keys = await this.fetchKeys(url);
      const next: CacheEntry = {
        fetchedAt: currentTime,
        keys,
        lastForcedRefreshAt: shouldForceRefresh ? currentTime : cached?.lastForcedRefreshAt ?? null,
      };
      this.cache.set(cacheKey, next);
      let matches = keys.filter((key) => kid === undefined || key.kid === kid);
      if (kid !== undefined && matches.length === 0 && !shouldForceRefresh) {
        const refreshedKeys = await this.fetchKeys(url);
        this.cache.set(cacheKey, { fetchedAt: currentTime, keys: refreshedKeys, lastForcedRefreshAt: currentTime });
        matches = refreshedKeys.filter((key) => key.kid === kid);
      }
      if (kid !== undefined && matches.length === 0) {
        throw new Error("JWKS key id is not available");
      }
      return matches;
    } catch (error) {
      if (cachedFresh && cachedMatches.length > 0) return cachedMatches;
      throw error;
    }
  }

  private async fetchKeys(url: URL): Promise<readonly JWK[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, { method: "GET", redirect: "manual", signal: controller.signal });
      if (!response.ok || response.status >= 300 && response.status < 400) {
        throw new Error(`JWKS request failed with status ${response.status}`);
      }
      const text = await readBoundedBody(response, this.maxResponseBytes);
      return parseKeys(JSON.parse(text));
    } finally {
      clearTimeout(timer);
    }
  }
}
