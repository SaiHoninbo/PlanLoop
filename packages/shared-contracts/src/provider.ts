export const PROVIDER_CONTRACT_VERSION = "1.1" as const;

export type ProviderResolutionMode =
  | "ISSUER_AUDIENCE_UNIQUE"
  | "ISSUER_AUDIENCE_TENANT_CLAIM";

export interface ProviderBindingDescriptor {
  id: string;
  organizationId: string;
  normalizedIssuer: string;
  canonicalAudience: string;
  resolutionMode: ProviderResolutionMode;
  tenantClaimName: string | null;
  canonicalTenantClaimValue: string | null;
  jwksUri: string;
  allowedAlgorithms: readonly string[];
  enabled: boolean;
}

export function normalizeIssuer(input: string): string {
  const value = input.trim();
  if (!value) throw new Error("issuer must not be empty");

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("issuer must be an absolute URL");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("issuer must use https");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("issuer must not contain credentials, query, or fragment");
  }

  parsed.hostname = parsed.hostname.toLowerCase();
  if (parsed.port === "443") {
    parsed.port = "";
  }

  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

export function canonicalAudience(input: string): string {
  const value = input.trim();
  if (!value) throw new Error("audience must not be empty");
  return value;
}

export function assertProviderBindingShape(binding: ProviderBindingDescriptor): void {
  if (!binding.id || !binding.organizationId) throw new Error("provider binding identity is required");
  if (normalizeIssuer(binding.normalizedIssuer) !== binding.normalizedIssuer) {
    throw new Error("normalizedIssuer is not canonical");
  }
  if (canonicalAudience(binding.canonicalAudience) !== binding.canonicalAudience) {
    throw new Error("canonicalAudience is not canonical");
  }
  if (!binding.allowedAlgorithms.length) throw new Error("at least one allowed algorithm is required");

  const hasTenantName = binding.tenantClaimName !== null;
  const hasTenantValue = binding.canonicalTenantClaimValue !== null;
  if (binding.resolutionMode === "ISSUER_AUDIENCE_UNIQUE" && (hasTenantName || hasTenantValue)) {
    throw new Error("unique provider mode must not define tenant claim fields");
  }
  if (binding.resolutionMode === "ISSUER_AUDIENCE_TENANT_CLAIM" && (!hasTenantName || !hasTenantValue)) {
    throw new Error("tenant provider mode requires tenant claim fields");
  }
}
