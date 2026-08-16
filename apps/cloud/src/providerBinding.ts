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

export interface ProviderCandidateStore {
  findCandidates(input: {
    unverifiedIssuer: string;
    unverifiedAudiences: readonly string[];
    unverifiedKeyId?: string;
  }): Promise<readonly ProviderCandidate[]>;
  findPublicProviders?(organizationSlug: string): Promise<PublicProviderDiscovery | null>;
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
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value;
  return [];
}

export async function validateCloudAccessToken(
  token: string,
  store: ProviderCandidateStore,
  now = Date.now(),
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
      if (typeof result.payload.sub !== "string" || typeof result.payload.exp !== "number") continue;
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
): Promise<ValidatedCloudIdentity> {
  const identity = await validateCloudAccessToken(assertion, store, now);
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
