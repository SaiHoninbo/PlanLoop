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
  /** Public OAuth metadata; never a normal-login authority factor. */
  oauthClientId?: string;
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
  findPublicProviders?(organizationSlug: string): Promise<PublicProviderDiscovery | null>;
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

const MAX_DIAGNOSTIC_CANDIDATE_COUNT = 1_000;
const MAX_DIAGNOSTIC_AUDIENCES = 64;
const MAX_DIAGNOSTIC_AUDIENCE_LENGTH = 512;
const MAX_DIAGNOSTIC_ISSUER_LENGTH = 2_048;
const MAX_DIAGNOSTIC_WAIT_MS = 50;
const MAX_SUBJECT_LENGTH = 512;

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
  /**
   * First-party PlanLoop credentials carry the original upstream identity
   * while presenting a Cloud-owned issuer to downstream authority APIs. These
   * optional values keep subject-hash lookup bound to the verified upstream
   * identity without making the upstream issuer the product auth boundary.
   */
  subjectHashIssuer?: string;
  subjectHashSubject?: string;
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

export class InMemoryProviderCandidateStore implements ProviderCandidateStore {
  constructor(private readonly candidates: readonly ProviderCandidate[]) {}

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
