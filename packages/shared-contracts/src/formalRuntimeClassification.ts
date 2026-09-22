/**
 * Machine-readable classification for the two local MCP lanes.
 *
 * This is an evidence projection only.  It never grants authority and it
 * deliberately makes the legacy 8787 lane ineligible for formal Plugin
 * closure, even when that lane is healthy or reachable through a tunnel.
 */
export const FORMAL_RUNTIME_CLASSIFICATIONS = [
  "FORMAL_DESKTOP_PLUGIN",
  "LEGACY_DIAGNOSTIC",
  "NONCANONICAL",
  "NOT_PROVEN",
] as const;
export type FormalRuntimeClassification = typeof FORMAL_RUNTIME_CLASSIFICATIONS[number];

export const FORMAL_RUNTIME_PORT = 8888 as const;
export const LEGACY_DIAGNOSTIC_PORT = 8787 as const;

export type FormalRuntimeHealth = "PASS" | "FAIL" | "NOT_PROVEN";
export type ManagedAuthorityState = "PROVEN" | "NOT_PROVEN" | "REJECTED";

export interface FormalRuntimeObservation {
  /** The listener port observed for this candidate. */
  readonly port?: number | null;
  /** Whether a runtime is present; absence is not a legacy fallback signal. */
  readonly present?: boolean | null;
  readonly health?: FormalRuntimeHealth | null;
  /** Managed context / controlled runtime proof. */
  readonly managedRuntime?: boolean | null;
  /** Alias accepted for callers that name the fact explicitly as context. */
  readonly managedContext?: boolean | null;
  readonly pluginAuthMode?: string | null;
  readonly oauthIssuer?: string | null;
  readonly managedAuthority?: ManagedAuthorityState | null;
  readonly bindingCoherent?: boolean | null;
}

export interface FormalRuntimeClassificationResult {
  readonly classification: FormalRuntimeClassification;
  readonly formalEligible: boolean;
  readonly fallbackAllowed: false;
  readonly formalPort: typeof FORMAL_RUNTIME_PORT;
  readonly observedPort: number | null;
  readonly reasons: readonly string[];
}

export interface FormalRuntimeSelectionProjection {
  readonly formal: FormalRuntimeClassificationResult;
  readonly legacyDiagnostic: FormalRuntimeClassificationResult;
  readonly fallbackAllowed: false;
}

export interface FormalRuntimeCandidate {
  readonly id: string;
  readonly observation: FormalRuntimeObservation;
}

export interface FormalRuntimeCandidateSelection {
  readonly selectedCandidateId: string | null;
  readonly classification: FormalRuntimeClassification;
  readonly formalEligible: boolean;
  readonly fallbackAllowed: false;
  readonly candidates: readonly FormalRuntimeClassificationResult[];
  readonly reasons: readonly string[];
}

function normalizedPort(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535 ? value : null;
}

function issuerHost(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname.length === 0 || url.username || url.password || url.search || url.hash) return null;
    return url.hostname.toLowerCase().replace(/\.$/u, "");
  } catch {
    return null;
  }
}

function isCloudflareAccessIssuer(value: string): boolean {
  const hostname = issuerHost(value);
  return hostname !== null && (hostname === "cloudflareaccess.com" || hostname.endsWith(".cloudflareaccess.com"));
}

/**
 * Classify one observed runtime without inferring any missing authority.
 * Known-wrong facts produce NONCANONICAL; absent facts produce NOT_PROVEN.
 * Port 8787 is always LEGACY_DIAGNOSTIC and can never be selected as a
 * formal fallback for the managed 8888 lane.
 */
export function classifyFormalRuntime(
  observation: FormalRuntimeObservation = {},
): FormalRuntimeClassificationResult {
  const port = normalizedPort(observation.port);
  const base = {
    fallbackAllowed: false as const,
    formalPort: FORMAL_RUNTIME_PORT,
    observedPort: port,
  };

  if (port === LEGACY_DIAGNOSTIC_PORT) {
    return {
      ...base,
      classification: "LEGACY_DIAGNOSTIC",
      formalEligible: false,
      reasons: ["LEGACY_DIAGNOSTIC_PORT", "FORMAL_FALLBACK_FORBIDDEN"],
    };
  }

  if (port === null) {
    return {
      ...base,
      classification: "NOT_PROVEN",
      formalEligible: false,
      reasons: ["FORMAL_PORT_NOT_PROVEN"],
    };
  }

  if (port !== FORMAL_RUNTIME_PORT) {
    return {
      ...base,
      classification: "NONCANONICAL",
      formalEligible: false,
      reasons: ["NONCANONICAL_RUNTIME_PORT", "FORMAL_FALLBACK_FORBIDDEN"],
    };
  }

  const noncanonicalReasons: string[] = [];
  const missingReasons: string[] = [];
  if (observation.managedRuntime !== undefined && observation.managedRuntime !== null && observation.managedContext !== undefined && observation.managedContext !== null && observation.managedRuntime !== observation.managedContext) {
    noncanonicalReasons.push("MANAGED_RUNTIME_FACTS_CONFLICT");
  }
  const managed = observation.managedRuntime ?? observation.managedContext;

  if (observation.present === false) missingReasons.push("FORMAL_RUNTIME_NOT_PRESENT");
  if (observation.present === null || observation.present === undefined) missingReasons.push("FORMAL_RUNTIME_PRESENCE_NOT_PROVEN");
  if (observation.health === "FAIL") noncanonicalReasons.push("FORMAL_RUNTIME_HEALTH_FAILED");
  if (observation.health === null || observation.health === undefined || observation.health === "NOT_PROVEN") missingReasons.push("FORMAL_RUNTIME_HEALTH_NOT_PROVEN");

  if (managed === false) noncanonicalReasons.push("MANAGED_RUNTIME_REQUIRED");
  if (managed === null || managed === undefined) missingReasons.push("MANAGED_RUNTIME_NOT_PROVEN");

  if (observation.pluginAuthMode !== undefined && observation.pluginAuthMode !== null && observation.pluginAuthMode !== "human_bearer") {
    noncanonicalReasons.push("PLUGIN_HUMAN_BEARER_REQUIRED");
  } else if (observation.pluginAuthMode === null || observation.pluginAuthMode === undefined) {
    missingReasons.push("PLUGIN_AUTH_MODE_NOT_PROVEN");
  }

  if (observation.oauthIssuer !== undefined && observation.oauthIssuer !== null && observation.oauthIssuer.trim().length > 0) {
    if (isCloudflareAccessIssuer(observation.oauthIssuer)) noncanonicalReasons.push("CLOUDFLARE_ACCESS_ISSUER_FORBIDDEN");
    else if (issuerHost(observation.oauthIssuer) === null) noncanonicalReasons.push("NONCANONICAL_OAUTH_ISSUER");
  } else {
    missingReasons.push("PLANLOOP_OAUTH_ISSUER_NOT_PROVEN");
  }

  if (observation.managedAuthority === "REJECTED") noncanonicalReasons.push("MANAGED_AUTHORITY_REJECTED");
  else if (observation.managedAuthority !== "PROVEN") missingReasons.push("MANAGED_AUTHORITY_NOT_PROVEN");

  if (observation.bindingCoherent === false) noncanonicalReasons.push("MANAGED_BINDING_INCOHERENT");
  else if (observation.bindingCoherent !== true) missingReasons.push("MANAGED_BINDING_NOT_PROVEN");

  if (noncanonicalReasons.length > 0) {
    return { ...base, classification: "NONCANONICAL", formalEligible: false, reasons: noncanonicalReasons };
  }
  if (missingReasons.length > 0) {
    return { ...base, classification: "NOT_PROVEN", formalEligible: false, reasons: missingReasons };
  }
  return {
    ...base,
    classification: "FORMAL_DESKTOP_PLUGIN",
    formalEligible: true,
    reasons: ["FORMAL_MANAGED_RUNTIME_PROVEN"],
  };
}

/**
 * Project both lanes together.  The legacy lane is exposed for diagnostics,
 * but its result is never used as a fallback for the formal lane.
 */
export function projectFormalRuntimeSelection(
  formalObservation: FormalRuntimeObservation = {},
  legacyObservation: FormalRuntimeObservation = {},
): FormalRuntimeSelectionProjection {
  const hasFormalObservation = Object.keys(formalObservation).length > 0;
  const hasLegacyObservation = Object.keys(legacyObservation).length > 0;
  const normalizedFormalObservation = hasFormalObservation && (formalObservation.port === undefined || formalObservation.port === null)
    ? { ...formalObservation, port: FORMAL_RUNTIME_PORT }
    : formalObservation;
  const normalizedLegacyObservation = hasLegacyObservation && (legacyObservation.port === undefined || legacyObservation.port === null)
    ? { ...legacyObservation, port: LEGACY_DIAGNOSTIC_PORT }
    : legacyObservation;
  return {
    formal: classifyFormalRuntime(hasFormalObservation ? normalizedFormalObservation : {}),
    legacyDiagnostic: classifyFormalRuntime(hasLegacyObservation ? normalizedLegacyObservation : {}),
    fallbackAllowed: false,
  };
}

/**
 * Select only a formally eligible managed candidate.  A healthy legacy
 * candidate is retained in the readback list for diagnostics, but is never
 * selected when 8888 is unavailable.
 */
export function selectFormalRuntimeCandidate(
  candidates: readonly FormalRuntimeCandidate[] = [],
): FormalRuntimeCandidateSelection {
  const classified = candidates.map(candidate => ({
    id: candidate.id,
    result: classifyFormalRuntime(candidate.observation),
  }));
  const eligible = classified.filter(item => item.result.formalEligible);
  if (eligible.length === 1) {
    return {
      selectedCandidateId: eligible[0]!.id,
      classification: "FORMAL_DESKTOP_PLUGIN",
      formalEligible: true,
      fallbackAllowed: false,
      candidates: classified.map(item => item.result),
      reasons: ["FORMAL_CANDIDATE_SELECTED"],
    };
  }
  if (eligible.length > 1) {
    return {
      selectedCandidateId: null,
      classification: "NONCANONICAL",
      formalEligible: false,
      fallbackAllowed: false,
      candidates: classified.map(item => item.result),
      reasons: ["MULTIPLE_FORMAL_CANDIDATES"],
    };
  }
  return {
    selectedCandidateId: null,
    classification: classified.some(item => item.result.classification === "NONCANONICAL") ? "NONCANONICAL" : "NOT_PROVEN",
    formalEligible: false,
    fallbackAllowed: false,
    candidates: classified.map(item => item.result),
    reasons: classified.some(item => item.result.classification === "LEGACY_DIAGNOSTIC")
      ? ["FORMAL_RUNTIME_NOT_PROVEN", "LEGACY_FALLBACK_FORBIDDEN"]
      : ["FORMAL_RUNTIME_NOT_PROVEN"],
  };
}
