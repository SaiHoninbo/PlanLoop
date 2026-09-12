import { decodeJwt, decodeProtectedHeader, jwtVerify, type CryptoKey, type JWK, type JWTPayload, type KeyObject } from "jose";
import {
  assertProviderBindingShape,
  normalizeIssuer,
  type ProviderBindingDescriptor,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

export type VerificationKey = CryptoKey | KeyObject | JWK | Uint8Array;

export interface ProviderCandidate extends ProviderBindingDescriptor {
  verificationKey: VerificationKey;
  /** Persisted OAuth client metadata used only for explicit human-token strategy dispatch. */
  oauthClientId?: string;
}

export interface HumanProviderBinding extends ProviderBindingDescriptor {
  oauthClientId: string;
}

export interface PublicProviderMetadata {
  providerBindingId: string;
  authorizationIssuer: string;
  canonicalAudience: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  scopes: readonly string[];
  pkceMethod: "S256";
  redirectUri: string;
}

export interface PublicProviderDiscovery {
  organizationId: string;
  organizationSlug: string;
  providers: readonly PublicProviderMetadata[];
}

/**
 * The provider binding/store is the single owner of upstream OIDC metadata
 * consumed by PlanLoop Account Auth.  This is intentionally richer than the
 * public discovery projection while remaining free of credentials or tokens.
 */
export interface AccountAuthProviderMetadata {
  providerBindingId: string;
  organizationId: string;
  organizationSlug: string;
  normalizedIssuer: string;
  canonicalAudience: string;
  jwksUri: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  scopes: readonly string[];
  pkceMethod: "S256";
  redirectUri: string;
}

/**
 * A deliberately value-free view of the provider predicates used to bound
 * access-token validation.  This is suitable for a sanitized diagnostic sink:
 * it contains no token material, claim values, provider identifiers, or
 * cryptographic errors.
 */
export interface ProviderTokenPredicateDiagnostic {
  issuerMatchesAnyEnabledBinding: boolean;
  audienceMatchesAnyEnabledBinding: boolean;
  issuerAudienceCandidateMatch: boolean;
  candidateCount: number;
}

export interface ProviderCandidateStore {
  findCandidates(input: {
    unverifiedIssuer: string;
    unverifiedAudiences: readonly string[];
    unverifiedKeyId?: string;
  }): Promise<readonly ProviderCandidate[]>;
  /**
   * Reads only the enabled binding predicates.  Implementations must not
   * resolve JWKS or return binding identities from this diagnostic path.
   */
  findEnabledPredicateMatches?(input: {
    normalizedIssuer: string;
    unverifiedAudiences: readonly string[];
  }): Promise<ProviderTokenPredicateDiagnostic>;
  /** Reads enabled binding metadata needed to select a human-token trust strategy. */
  findEnabledHumanProviderBindings?(input: {
    normalizedIssuer: string;
  }): Promise<readonly HumanProviderBinding[]>;
  findPublicProviders?(organizationSlug: string): Promise<PublicProviderDiscovery | null>;
  /**
   * Resolves one enabled provider binding for the Cloud-owned Account Auth
   * flow.  Implementations must fail closed when a selector is ambiguous.
   */
  findAccountAuthProvider?(input: {
    organizationSlug: string;
    providerBindingId?: string;
  }): Promise<AccountAuthProviderMetadata | null>;
}

export type ProviderTokenPredicateDiagnosticSink = (
  diagnostic: ProviderTokenPredicateDiagnostic,
) => void | Promise<void>;

export interface ValidateCloudAccessTokenOptions {
  /**
   * Optional, failure-only, sanitized observation.  Sink failures are
   * intentionally ignored so diagnostics can never alter authorization.
   */
  onPredicateDiagnostic?: ProviderTokenPredicateDiagnosticSink;
}

export interface ValidateCloudHumanAccessTokenOptions extends ValidateCloudAccessTokenOptions {
  /** Injectable transport for deterministic tests; production uses the global fetch. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Optional exact audience required by a caller that owns the binding view. */
  expectedAudience?: string;
}

const MAX_DIAGNOSTIC_CANDIDATE_COUNT = 1_000;
const MAX_DIAGNOSTIC_AUDIENCES = 64;
const MAX_DIAGNOSTIC_AUDIENCE_LENGTH = 512;
const MAX_DIAGNOSTIC_ISSUER_LENGTH = 2_048;
const MAX_DIAGNOSTIC_WAIT_MS = 50;
const MAX_SUBJECT_LENGTH = 512;
const DEFAULT_HUMAN_OIDC_TIMEOUT_MS = 2_000;
const DEFAULT_HUMAN_OIDC_MAX_RESPONSE_BYTES = 64 * 1024;
const CLOUDFLARE_OIDC_PATH_PREFIX = "/cdn-cgi/access/sso/oidc/";

function sanitizePredicateDiagnostic(value: unknown): ProviderTokenPredicateDiagnostic | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  const issuerMatchesAnyEnabledBinding = candidate.issuerMatchesAnyEnabledBinding;
  const audienceMatchesAnyEnabledBinding = candidate.audienceMatchesAnyEnabledBinding;
  const issuerAudienceCandidateMatch = candidate.issuerAudienceCandidateMatch;
  const candidateCount = candidate.candidateCount;
  if (
    typeof issuerMatchesAnyEnabledBinding !== "boolean" ||
    typeof audienceMatchesAnyEnabledBinding !== "boolean" ||
    typeof issuerAudienceCandidateMatch !== "boolean" ||
    typeof candidateCount !== "number" ||
    !Number.isSafeInteger(candidateCount) ||
    candidateCount < 0 ||
    candidateCount > MAX_DIAGNOSTIC_CANDIDATE_COUNT
  ) {
    return null;
  }
  if (
    (candidateCount === 0 && issuerAudienceCandidateMatch) ||
    (candidateCount > 0 && !issuerAudienceCandidateMatch) ||
    (issuerAudienceCandidateMatch && (!issuerMatchesAnyEnabledBinding || !audienceMatchesAnyEnabledBinding))
  ) {
    return null;
  }
  return {
    issuerMatchesAnyEnabledBinding,
    audienceMatchesAnyEnabledBinding,
    issuerAudienceCandidateMatch,
    candidateCount,
  };
}

export interface ValidatedCloudIdentity {
  subject: string;
  normalizedIssuer: string;
  organizationId: string;
  providerBindingId: string;
  tenantClaimValue: string | null;
  claims: JWTPayload;
}

export function assertProviderBindingSet(bindings: readonly ProviderBindingDescriptor[]): void {
  const issuerAudience = new Set<string>();
  const tenantBindings = new Set<string>();
  for (const binding of bindings) {
    assertProviderBindingShape(binding);
    if (binding.resolutionMode === "ISSUER_AUDIENCE_UNIQUE") {
      const key = `${binding.normalizedIssuer}\u0000${binding.canonicalAudience}`;
      if (issuerAudience.has(key)) throw new CloudDomainError("DUPLICATE_PROVIDER_BINDING", "unique provider binding already exists", 409);
      issuerAudience.add(key);
    } else {
      const key = `${binding.normalizedIssuer}\u0000${binding.canonicalAudience}\u0000${binding.tenantClaimName}\u0000${binding.canonicalTenantClaimValue}`;
      if (tenantBindings.has(key)) throw new CloudDomainError("DUPLICATE_PROVIDER_BINDING", "tenant provider binding already exists", 409);
      tenantBindings.add(key);
    }
  }
}

function asAudiences(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && Array.from(value).every((item) => typeof item === "string")) return value;
  return [];
}

/**
 * Decode only the unverified authority hints and ask the configured store for
 * a value-free predicate split.  A missing diagnostic capability or malformed
 * token yields no observation rather than weakening the normal validator.
 */
export async function inspectCloudAccessTokenPredicates(
  token: string,
  store: ProviderCandidateStore,
): Promise<ProviderTokenPredicateDiagnostic | null> {
  if (!store.findEnabledPredicateMatches) return null;
  let unverifiedClaims: JWTPayload;
  let unverifiedHeader: ReturnType<typeof decodeProtectedHeader>;
  try {
    unverifiedClaims = decodeJwt(token);
    unverifiedHeader = decodeProtectedHeader(token);
  } catch {
    return null;
  }
  const unverifiedIssuer = typeof unverifiedClaims.iss === "string" ? unverifiedClaims.iss : "";
  const unverifiedAudiences = asAudiences(unverifiedClaims.aud);
  if (
    !unverifiedIssuer ||
    unverifiedIssuer.length > MAX_DIAGNOSTIC_ISSUER_LENGTH ||
    !unverifiedAudiences.length ||
    unverifiedAudiences.length > MAX_DIAGNOSTIC_AUDIENCES ||
    unverifiedAudiences.some((audience) => !audience.trim() || audience.length > MAX_DIAGNOSTIC_AUDIENCE_LENGTH) ||
    typeof unverifiedHeader.alg !== "string"
  ) return null;
  let normalizedIssuer: string;
  try {
    normalizedIssuer = normalizeIssuer(unverifiedIssuer);
  } catch {
    return null;
  }
  try {
    return sanitizePredicateDiagnostic(await store.findEnabledPredicateMatches({
      normalizedIssuer,
      unverifiedAudiences,
    }));
  } catch {
    return null;
  }
}

export async function validateCloudAccessToken(
  token: string,
  store: ProviderCandidateStore,
  now = Date.now(),
  options: ValidateCloudAccessTokenOptions = {},
): Promise<ValidatedCloudIdentity> {
  let unverifiedClaims: JWTPayload;
  let unverifiedHeader: ReturnType<typeof decodeProtectedHeader>;
  try {
    unverifiedClaims = decodeJwt(token);
    unverifiedHeader = decodeProtectedHeader(token);
  } catch {
    throw new CloudDomainError("INVALID_ACCESS_TOKEN", "access token cannot be decoded", 401);
  }

  const unverifiedIssuer = typeof unverifiedClaims.iss === "string" ? unverifiedClaims.iss : "";
  const unverifiedAudiences = asAudiences(unverifiedClaims.aud);
  if (!unverifiedIssuer || !unverifiedAudiences.length || typeof unverifiedHeader.alg !== "string") {
    throw new CloudDomainError("INVALID_ACCESS_TOKEN", "access token lacks candidate claims", 401);
  }

  // iss/aud are used only to bound the candidate lookup. No organization or
  // membership context is obtained until a candidate passes full validation.
  const unverifiedKeyId = typeof unverifiedHeader.kid === "string" ? unverifiedHeader.kid : undefined;
  const candidates = await store.findCandidates({ unverifiedIssuer, unverifiedAudiences, unverifiedKeyId });
  const validated: ValidatedCloudIdentity[] = [];

  for (const candidate of candidates) {
    try {
      assertProviderBindingShape(candidate);
      if (!candidate.enabled || !candidate.allowedAlgorithms.includes(unverifiedHeader.alg)) continue;
      const result = await jwtVerify(token, candidate.verificationKey, {
        algorithms: [...candidate.allowedAlgorithms],
        audience: candidate.canonicalAudience,
        currentDate: new Date(now),
      });
      if (typeof result.payload.iss !== "string" || !result.payload.iss.trim()) continue;
      if (normalizeIssuer(result.payload.iss) !== candidate.normalizedIssuer) continue;
      if (
        typeof result.payload.sub !== "string" ||
        !result.payload.sub.trim() ||
        result.payload.sub.length > MAX_SUBJECT_LENGTH ||
        typeof result.payload.exp !== "number"
      ) continue;
      if (result.payload.nbf !== undefined && typeof result.payload.nbf !== "number") continue;
      let verifiedIssuer: string;
      try {
        if (typeof result.payload.iss !== "string") continue;
        verifiedIssuer = normalizeIssuer(result.payload.iss);
      } catch {
        continue;
      }
      if (verifiedIssuer !== candidate.normalizedIssuer) continue;

      let tenantClaimValue: string | null = null;
      if (candidate.resolutionMode === "ISSUER_AUDIENCE_TENANT_CLAIM") {
        const value = result.payload[candidate.tenantClaimName!];
        if (value !== candidate.canonicalTenantClaimValue) continue;
        tenantClaimValue = candidate.canonicalTenantClaimValue;
      }

      validated.push({
        subject: result.payload.sub,
        normalizedIssuer: candidate.normalizedIssuer,
        organizationId: candidate.organizationId,
        providerBindingId: candidate.id,
        tenantClaimValue,
        claims: result.payload,
      });
    } catch {
      // A candidate that fails signature, issuer, audience, time, or shape
      // validation is not an authority candidate.
    }
  }

  if (validated.length === 0) {
    if (options.onPredicateDiagnostic) {
      // Keep the observational lookup bounded: a slow or failing diagnostic
      // implementation must not change denial semantics or hold the request
      // open indefinitely.  The sink itself is still fire-and-forget.
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((resolve) => {
        timeoutHandle = setTimeout(() => resolve(null), MAX_DIAGNOSTIC_WAIT_MS);
      });
      try {
        const diagnostic = await Promise.race([inspectCloudAccessTokenPredicates(token, store), timeout]);
        if (diagnostic) {
          // Defer invocation itself so a synchronous sink implementation cannot
          // delay the authorization denial path. Promise chaining also catches
          // both synchronous throws and rejected sink promises.
          void Promise.resolve()
            .then(() => options.onPredicateDiagnostic!(diagnostic))
            .catch(() => undefined);
        }
      } catch {
        // Diagnostics are strictly observational and must never alter the
        // authorization result or leak storage/cryptographic failures.
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
      }
    }
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "no provider binding validated the token", 401);
  }
  if (validated.length !== 1) {
    throw new CloudDomainError("AMBIGUOUS_PROVIDER_BINDING", "more than one provider binding validated the token", 401);
  }
  return validated[0];
}

export async function validateCloudflareAccessAssertion(
  assertion: string,
  store: ProviderCandidateStore,
  now = Date.now(),
  options: ValidateCloudAccessTokenOptions = {},
): Promise<ValidatedCloudIdentity> {
  const identity = await validateCloudAccessToken(assertion, store, now, options);
  if (identity.claims.type !== "app") {
    throw new CloudDomainError("ACCESS_ASSERTION_TOKEN_TYPE_INVALID", "Cloudflare Access application token is required", 401);
  }
  let issuer: URL;
  try {
    issuer = new URL(identity.normalizedIssuer);
  } catch {
    throw new CloudDomainError("ACCESS_ASSERTION_ISSUER_INVALID", "Cloudflare Access issuer is invalid", 401);
  }
  if (issuer.protocol !== "https:" || !issuer.hostname.endsWith(".cloudflareaccess.com")) {
    throw new CloudDomainError("ACCESS_ASSERTION_ISSUER_INVALID", "Cloudflare Access issuer is not authorized", 401);
  }
  return identity;
}

function isExactCloudflareGenericOidcBinding(binding: HumanProviderBinding): boolean {
  if (!binding.oauthClientId || binding.resolutionMode !== "ISSUER_AUDIENCE_UNIQUE") return false;
  try {
    assertProviderBindingShape(binding);
  } catch {
    return false;
  }
  try {
    const issuer = new URL(binding.normalizedIssuer);
    if (issuer.protocol !== "https:" || !issuer.hostname.endsWith(".cloudflareaccess.com")) return false;
    if (issuer.search || issuer.hash || issuer.username || issuer.password) return false;
    return issuer.pathname === `${CLOUDFLARE_OIDC_PATH_PREFIX}${binding.oauthClientId}`;
  } catch {
    return false;
  }
}

function assertExactCloudflareUserInfoEndpoint(value: string, issuer: URL): URL {
  const endpoint = new URL(value);
  if (endpoint.protocol !== "https:" || endpoint.origin !== issuer.origin || endpoint.search || endpoint.hash || endpoint.username || endpoint.password) {
    throw new Error("userinfo endpoint is not trusted");
  }
  if (endpoint.pathname !== `${issuer.pathname}/userinfo`) throw new Error("userinfo endpoint is not bound to the provider application");
  return endpoint;
}

function jsonContentType(response: Response): boolean {
  const contentType = response.headers.get("content-type");
  return typeof contentType === "string" && contentType.split(";", 1)[0].trim().toLowerCase() === "application/json";
}

async function readBoundedResponseText(response: Response, maxResponseBytes: number): Promise<string> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && Number.isFinite(Number(declaredLength)) && Number(declaredLength) > maxResponseBytes) {
    throw new Error("response exceeds configured size limit");
  }
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxResponseBytes) throw new Error("response exceeds configured size limit");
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
      if (total > maxResponseBytes) throw new Error("response exceeds configured size limit");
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

async function fetchBoundedJson(
  url: URL,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxResponseBytes: number,
  authorization?: string,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers: {
        accept: "application/json",
        ...(authorization ? { authorization } : {}),
      },
      signal: controller.signal,
    });
    if (response.url && response.url !== url.toString()) throw new Error("redirected response is not trusted");
    if (response.status !== 200 || !jsonContentType(response)) throw new Error("bounded JSON request was not accepted");
    const parsed: unknown = JSON.parse(await readBoundedResponseText(response, maxResponseBytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("JSON object required");
    return parsed as Record<string, unknown>;
  } finally {
    clearTimeout(timeout);
  }
}

async function validateCloudflareGenericOidcUserInfo(
  token: string,
  binding: HumanProviderBinding,
  options: ValidateCloudHumanAccessTokenOptions,
): Promise<ValidatedCloudIdentity> {
  if (options.expectedAudience !== undefined) {
    const audiences = asAudiences(decodeJwt(token).aud);
    if (!audiences.includes(options.expectedAudience)) throw new Error("access token audience mismatch");
  }
  const issuer = new URL(binding.normalizedIssuer);
  const discoveryUrl = new URL(`${issuer.pathname}/.well-known/openid-configuration`, issuer.origin);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HUMAN_OIDC_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_HUMAN_OIDC_MAX_RESPONSE_BYTES;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 10_000 || !Number.isSafeInteger(timeoutMs)) throw new Error("invalid timeout");
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes <= 0 || maxResponseBytes > 1_000_000) throw new Error("invalid response limit");

  const discovery = await fetchBoundedJson(discoveryUrl, fetchImpl, timeoutMs, maxResponseBytes);
  if (typeof discovery.issuer !== "string" || normalizeIssuer(discovery.issuer) !== binding.normalizedIssuer) throw new Error("discovery issuer mismatch");
  if (typeof discovery.userinfo_endpoint !== "string") throw new Error("userinfo endpoint missing");
  const userInfoEndpoint = assertExactCloudflareUserInfoEndpoint(discovery.userinfo_endpoint, issuer);
  const userInfo = await fetchBoundedJson(userInfoEndpoint, fetchImpl, timeoutMs, maxResponseBytes, `Bearer ${token}`);
  if (typeof userInfo.iss === "string" && normalizeIssuer(userInfo.iss) !== binding.normalizedIssuer) throw new Error("userinfo issuer mismatch");
  if (userInfo.iss !== undefined && typeof userInfo.iss !== "string") throw new Error("userinfo issuer shape invalid");
  if (typeof userInfo.sub !== "string" || !userInfo.sub.trim() || new TextEncoder().encode(userInfo.sub).byteLength > MAX_SUBJECT_LENGTH) {
    throw new Error("userinfo subject shape invalid");
  }
  return {
    subject: userInfo.sub,
    normalizedIssuer: binding.normalizedIssuer,
    organizationId: binding.organizationId,
    providerBindingId: binding.id,
    tenantClaimValue: null,
    claims: { iss: binding.normalizedIssuer, sub: userInfo.sub },
  };
}

/**
 * Validates a human OAuth bearer using an explicit provider strategy.  Generic
 * Cloudflare OIDC app issuers use the trusted discovery/UserInfo contract;
 * every other provider remains on the existing self-verifiable JWT path.
 */
export async function validateCloudHumanAccessToken(
  token: string,
  store: ProviderCandidateStore,
  now = Date.now(),
  options: ValidateCloudHumanAccessTokenOptions = {},
): Promise<ValidatedCloudIdentity> {
  if (store.findEnabledHumanProviderBindings) {
    let normalizedIssuer: string;
    try {
      const claims = decodeJwt(token);
      if (typeof claims.iss !== "string") return validateCloudAccessToken(token, store, now, options);
      normalizedIssuer = normalizeIssuer(claims.iss);
    } catch {
      return validateCloudAccessToken(token, store, now, options);
    }
    let bindings: readonly HumanProviderBinding[];
    try {
      bindings = await store.findEnabledHumanProviderBindings({ normalizedIssuer });
    } catch {
      throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "human access token was not accepted", 401);
    }
    const genericBindings = bindings.filter(isExactCloudflareGenericOidcBinding);
    if (genericBindings.length > 1) throw new CloudDomainError("AMBIGUOUS_PROVIDER_BINDING", "more than one provider binding matches the human token issuer", 401);
    if (genericBindings.length === 1) {
      try {
        return await validateCloudflareGenericOidcUserInfo(token, genericBindings[0], options);
      } catch {
        throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "human access token was not accepted", 401);
      }
    }
  }
  return validateCloudAccessToken(token, store, now, options);
}

export class InMemoryProviderCandidateStore implements ProviderCandidateStore {
  constructor(private readonly candidates: readonly ProviderCandidate[]) {}

  async findEnabledHumanProviderBindings(input: { normalizedIssuer: string }): Promise<readonly HumanProviderBinding[]> {
    let normalizedIssuer: string;
    try {
      normalizedIssuer = normalizeIssuer(input.normalizedIssuer);
    } catch {
      return [];
    }
    return this.candidates
      .filter((candidate) => candidate.enabled && candidate.normalizedIssuer === normalizedIssuer && typeof candidate.oauthClientId === "string")
      .map((candidate) => ({
        id: candidate.id,
        organizationId: candidate.organizationId,
        normalizedIssuer: candidate.normalizedIssuer,
        canonicalAudience: candidate.canonicalAudience,
        resolutionMode: candidate.resolutionMode,
        tenantClaimName: candidate.tenantClaimName,
        canonicalTenantClaimValue: candidate.canonicalTenantClaimValue,
        jwksUri: candidate.jwksUri,
        allowedAlgorithms: candidate.allowedAlgorithms,
        enabled: candidate.enabled,
        oauthClientId: candidate.oauthClientId!,
      }));
  }

  async findEnabledPredicateMatches(input: {
    normalizedIssuer: string;
    unverifiedAudiences: readonly string[];
  }): Promise<ProviderTokenPredicateDiagnostic> {
    if (
      typeof input.normalizedIssuer !== "string" ||
      input.normalizedIssuer.length > MAX_DIAGNOSTIC_ISSUER_LENGTH ||
      !Array.isArray(input.unverifiedAudiences) ||
      input.unverifiedAudiences.length > MAX_DIAGNOSTIC_AUDIENCES ||
      Array.from(input.unverifiedAudiences).some((audience) =>
        typeof audience !== "string" || !audience.trim() || audience.length > MAX_DIAGNOSTIC_AUDIENCE_LENGTH,
      )
    ) {
      return {
        issuerMatchesAnyEnabledBinding: false,
        audienceMatchesAnyEnabledBinding: false,
        issuerAudienceCandidateMatch: false,
        candidateCount: 0,
      };
    }
    let normalizedIssuer: string;
    try {
      normalizedIssuer = normalizeIssuer(input.normalizedIssuer);
    } catch {
      return {
        issuerMatchesAnyEnabledBinding: false,
        audienceMatchesAnyEnabledBinding: false,
        issuerAudienceCandidateMatch: false,
        candidateCount: 0,
      };
    }

    const enabled = this.candidates.filter((candidate) => candidate.enabled);
    const issuerMatchesAnyEnabledBinding = enabled.some((candidate) => candidate.normalizedIssuer === normalizedIssuer);
    const audienceMatchesAnyEnabledBinding = enabled.some((candidate) => input.unverifiedAudiences.includes(candidate.canonicalAudience));
    const matchingCandidates = enabled.filter((candidate) =>
      candidate.normalizedIssuer === normalizedIssuer &&
      input.unverifiedAudiences.includes(candidate.canonicalAudience),
    );
    const matchingBindingIds = new Set(matchingCandidates.map((candidate) => candidate.id));
    return {
      issuerMatchesAnyEnabledBinding,
      audienceMatchesAnyEnabledBinding,
      issuerAudienceCandidateMatch: matchingBindingIds.size > 0,
      candidateCount: Math.min(matchingBindingIds.size, MAX_DIAGNOSTIC_CANDIDATE_COUNT),
    };
  }

  async findCandidates(input: {
    unverifiedIssuer: string;
    unverifiedAudiences: readonly string[];
    unverifiedKeyId?: string;
  }): Promise<readonly ProviderCandidate[]> {
    let normalizedIssuer: string;
    try {
      normalizedIssuer = normalizeIssuer(input.unverifiedIssuer);
    } catch {
      return [];
    }
    return this.candidates.filter((candidate) =>
      candidate.normalizedIssuer === normalizedIssuer &&
      input.unverifiedAudiences.includes(candidate.canonicalAudience),
    );
  }
}
