import * as z from "zod";
import { PolicyError, type PolicyContext } from "./policy.js";

export const sourceScopeSchema = z.enum(["LOCAL_ONLY", "REMOTE_ONLY", "LOCAL_AND_REMOTE"]);
export type SourceScope = z.infer<typeof sourceScopeSchema>;

export type RequestedSource =
  | "UNSPECIFIED"
  | "LOCAL_REPOSITORY"
  | "REMOTE_REPOSITORY"
  | "LOCAL_AND_REMOTE";
export type ResolvedSource =
  | "LOCAL_REPOSITORY"
  | "REMOTE_REPOSITORY"
  | "LOCAL_AND_REMOTE"
  | "UNRESOLVED";
export type ScopeOrigin =
  | "EXPLICIT_CALLER"
  | "LEGACY_COMPAT"
  | "LEGACY_DISCOVERY_COMPAT"
  | "CONTROLLED_BOUND_CONTEXT";
export type SourceResolution =
  | "EXACT"
  | "LEGACY_COMPAT_LOCAL_ONLY"
  | "LEGACY_DISCOVERY"
  | "PARTIAL"
  | "SOURCE_UNAVAILABLE"
  | "BINDING_REQUIRED";
export type AuthorityClass =
  | "LOCAL_FILESYSTEM_OBSERVATION"
  | "CONTROLLED_BOUND_AUTHORITY"
  | "REMOTE_OBSERVATION"
  | "NONE";

export interface SourceAuthorityEnvelope {
  requested_source: RequestedSource;
  resolved_source: ResolvedSource;
  scope_origin: ScopeOrigin;
  resolution: SourceResolution;
  authority_class: AuthorityClass;
  cloud_authoritative: boolean;
  goal_binding_proven: boolean;
  fallback_used: boolean;
  cross_source_substitution: boolean;
  requested_sources_satisfied: boolean;
  available_sources: Array<"LOCAL_REPOSITORY" | "REMOTE_REPOSITORY">;
}

export const sourceAuthoritySchema = z.object({
  requested_source: z.enum(["UNSPECIFIED", "LOCAL_REPOSITORY", "REMOTE_REPOSITORY", "LOCAL_AND_REMOTE"]),
  resolved_source: z.enum(["LOCAL_REPOSITORY", "REMOTE_REPOSITORY", "LOCAL_AND_REMOTE", "UNRESOLVED"]),
  scope_origin: z.enum(["EXPLICIT_CALLER", "LEGACY_COMPAT", "LEGACY_DISCOVERY_COMPAT", "CONTROLLED_BOUND_CONTEXT"]),
  resolution: z.enum(["EXACT", "LEGACY_COMPAT_LOCAL_ONLY", "LEGACY_DISCOVERY", "PARTIAL", "SOURCE_UNAVAILABLE", "BINDING_REQUIRED"]),
  authority_class: z.enum(["LOCAL_FILESYSTEM_OBSERVATION", "CONTROLLED_BOUND_AUTHORITY", "REMOTE_OBSERVATION", "NONE"]),
  cloud_authoritative: z.boolean(),
  goal_binding_proven: z.boolean(),
  fallback_used: z.boolean(),
  cross_source_substitution: z.boolean(),
  requested_sources_satisfied: z.boolean(),
  available_sources: z.array(z.enum(["LOCAL_REPOSITORY", "REMOTE_REPOSITORY"])),
});

export interface SourceAuthorityOptions {
  requestedScope?: string;
  legacyDiscovery?: boolean;
}

export function sourceAuthorityFor(
  context: PolicyContext,
  options: SourceAuthorityOptions = {},
): SourceAuthorityEnvelope {
  const raw = options.requestedScope?.trim();
  if (raw !== undefined && !sourceScopeSchema.safeParse(raw).success) {
    throw new PolicyError("SOURCE_SCOPE_INVALID", "source_scope must be LOCAL_ONLY, REMOTE_ONLY, or LOCAL_AND_REMOTE.");
  }

  if (options.legacyDiscovery && raw === undefined) {
    return {
      requested_source: "UNSPECIFIED",
      resolved_source: "REMOTE_REPOSITORY",
      scope_origin: "LEGACY_DISCOVERY_COMPAT",
      resolution: "LEGACY_DISCOVERY",
      authority_class: "REMOTE_OBSERVATION",
      cloud_authoritative: true,
      goal_binding_proven: false,
      fallback_used: false,
      cross_source_substitution: false,
      requested_sources_satisfied: true,
      available_sources: ["REMOTE_REPOSITORY"],
    };
  }

  const scope = (raw ?? "LOCAL_ONLY") as SourceScope;
  const requestedSource: RequestedSource = raw === undefined
    ? "UNSPECIFIED"
    : scope === "LOCAL_ONLY"
      ? "LOCAL_REPOSITORY"
      : scope === "REMOTE_ONLY"
        ? "REMOTE_REPOSITORY"
        : "LOCAL_AND_REMOTE";
  const controlled = context.serverMode === "controlled_readonly";
  const boundAuthority = controlled && context.authority !== undefined && context.repositoryAlias !== undefined && context.authority.activeGoalRef.trim().length > 0 && Date.parse(context.authority.expiresAt) > Date.now();
  const localAuthority: AuthorityClass = controlled
    ? "CONTROLLED_BOUND_AUTHORITY"
    : "LOCAL_FILESYSTEM_OBSERVATION";

  if (scope === "REMOTE_ONLY") {
    return {
      requested_source: requestedSource,
      resolved_source: "UNRESOLVED",
      scope_origin: "EXPLICIT_CALLER",
      resolution: "SOURCE_UNAVAILABLE",
      authority_class: "NONE",
      cloud_authoritative: false,
      goal_binding_proven: false,
      fallback_used: false,
      cross_source_substitution: false,
      requested_sources_satisfied: false,
      available_sources: [],
    };
  }

  if (scope === "LOCAL_AND_REMOTE") {
    return {
      requested_source: requestedSource,
      resolved_source: "LOCAL_REPOSITORY",
      scope_origin: "EXPLICIT_CALLER",
      resolution: "PARTIAL",
      authority_class: localAuthority,
      cloud_authoritative: boundAuthority,
      goal_binding_proven: boundAuthority,
      fallback_used: false,
      cross_source_substitution: false,
      requested_sources_satisfied: false,
      available_sources: ["LOCAL_REPOSITORY"],
    };
  }

  return {
    requested_source: requestedSource,
    resolved_source: "LOCAL_REPOSITORY",
    scope_origin: raw === undefined
      ? controlled
        ? "CONTROLLED_BOUND_CONTEXT"
        : "LEGACY_COMPAT"
      : "EXPLICIT_CALLER",
    resolution: raw === undefined ? "LEGACY_COMPAT_LOCAL_ONLY" : "EXACT",
    authority_class: localAuthority,
    cloud_authoritative: boundAuthority,
    goal_binding_proven: boundAuthority,
    fallback_used: false,
    cross_source_substitution: false,
    requested_sources_satisfied: true,
    available_sources: ["LOCAL_REPOSITORY"],
  };
}

export function sourceAuthorityError(
  context: PolicyContext,
  requestedScope: string | undefined,
): SourceAuthorityEnvelope {
  try {
    return sourceAuthorityFor(context, { requestedScope });
  } catch {
    return {
      requested_source: "UNSPECIFIED",
      resolved_source: "UNRESOLVED",
      scope_origin: "EXPLICIT_CALLER",
      resolution: "SOURCE_UNAVAILABLE",
      authority_class: "NONE",
      cloud_authoritative: false,
      goal_binding_proven: false,
      fallback_used: false,
      cross_source_substitution: false,
      requested_sources_satisfied: false,
      available_sources: [],
    };
  }
}

/** Authority envelope for an explicitly approved, local, masked settings-file
 * diagnostic. This is a local filesystem observation, not a repository root
 * or a Cloud-authoritative source. */
export function localMaskedFileDiagnosticAuthority(): SourceAuthorityEnvelope {
  return {
    requested_source: "UNSPECIFIED",
    resolved_source: "UNRESOLVED",
    scope_origin: "EXPLICIT_CALLER",
    resolution: "EXACT",
    authority_class: "LOCAL_FILESYSTEM_OBSERVATION",
    cloud_authoritative: false,
    goal_binding_proven: false,
    fallback_used: false,
    cross_source_substitution: false,
    requested_sources_satisfied: true,
    available_sources: [],
  };
}

export function assertSourceAvailable(envelope: SourceAuthorityEnvelope): void {
  if (envelope.resolution === "SOURCE_UNAVAILABLE") {
    throw new PolicyError("REMOTE_PROVIDER_UNAVAILABLE", "The requested remote repository provider is unavailable.");
  }
}
