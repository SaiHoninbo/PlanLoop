import type { PrismaClient } from "@prisma/client";
import type { PlatformBootstrapFirstUserConfig } from "./platformBootstrapService.js";
import type { ProviderBindingReconciliationProviderMetadata } from "./providerBindingReconciliationService.js";
import { DESKTOP_PROVIDER_PKCE_METHOD, DESKTOP_PROVIDER_REDIRECT_URI } from "./providerBindingReconciliationService.js";
import { PLATFORM_BOOTSTRAP_KEY } from "./platformBootstrapService.js";

export type FirstUserEligibilityClassification =
  | "EMPTY_ELIGIBLE_GRAPH"
  | "EXISTING_CANONICAL_GRAPH"
  | "PLATFORM_PARTIAL_STATE"
  | "AUTH_PROVIDER_MISMATCH"
  | "CONFIGURATION_INCONSISTENT"
  | "NOT_PROVEN";

type Cardinality = "NONE" | "ONE" | "MULTIPLE";
type ComponentState = "PRESENT" | "ABSENT" | "INCONSISTENT" | "NOT_PROVEN";

export interface FirstUserEligibilityProjection {
  schemaVersion: 1;
  scope: "FIRST_USER_BOOTSTRAP_ELIGIBILITY";
  classification: FirstUserEligibilityClassification;
  target: {
    organizationId: string;
    organizationSlug: string;
    workspaceSlug: string;
  };
  components: {
    organization: ComponentState;
    workspace: ComponentState;
    providerBinding: ComponentState;
    platformGuard: ComponentState;
    bootstrapAudit: ComponentState;
    user: ComponentState;
    membership: ComponentState;
  };
  globalRowCardinality: {
    organizations: Cardinality;
    workspaces: Cardinality;
    providerBindings: Cardinality;
    users: Cardinality;
    memberships: Cardinality;
  };
  reasonCodes: readonly string[];
  writesPerformed: 0;
}

export interface FirstUserEligibilityReader {
  read(): Promise<FirstUserEligibilityProjection>;
}

export interface FirstUserEligibilityExpectedProvider {
  normalizedIssuer: string;
  canonicalAudience: string;
  jwksUri: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  oauthClientId: string;
  oauthScopes: readonly string[];
}

interface ProviderFact extends FirstUserEligibilityExpectedProvider {
  id: string;
  organizationId: string;
  enabled: boolean;
  allowedAlgorithms: readonly string[];
  pkceMethod: string;
  redirectUri: string;
}

interface EligibilityFacts {
  target: PlatformBootstrapFirstUserConfig;
  operationId: string;
  expectedProvider?: FirstUserEligibilityExpectedProvider;
  configReasonCodes: readonly string[];
  globalRowCounts: {
    organizations: number;
    workspaces: number;
    providerBindings: number;
    users: number;
    memberships: number;
  };
  organization: { id: string; slug: string; active: boolean } | null;
  workspace: { id: string; organizationId: string; slug: string; displayName: string; active: boolean } | null;
  providers: readonly ProviderFact[];
  guard: { id: string; platformKey: string; operationId: string; requestDigest: string; resultDigest: string | null; status: string; consumedAt: unknown } | null;
  audit: {
    id: string;
    guardId: string;
    operationId: string;
    organizationId: string;
    workspaceId: string;
    providerId: string;
    userId: string;
    membershipId: string;
    action: string;
    requestDigest: string;
    resultDigest: string;
    auditDigest: string;
  } | null;
  linkedOrganization: { id: string; slug: string; active: boolean } | null;
  linkedWorkspace: { id: string; organizationId: string; slug: string; active: boolean } | null;
  linkedProvider: ProviderFact | null;
  linkedUser: { id: string; active: boolean } | null;
  linkedMembership: { id: string; userId: string; workspaceId: string; role: string; status: string } | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_TEXT_PATTERN = /^[^\u0000-\u001f\u007f]+$/u;
const MAX_PROVIDER_ROWS = 32;

function cardinality(value: number): Cardinality {
  return value === 0 ? "NONE" : value === 1 ? "ONE" : "MULTIPLE";
}

function componentState(value: boolean | null, inconsistent = false): ComponentState {
  if (inconsistent) return "INCONSISTENT";
  if (value === null) return "NOT_PROVEN";
  return value ? "PRESENT" : "ABSENT";
}

function providerMatches(actual: ProviderFact, expected: FirstUserEligibilityExpectedProvider): boolean {
  return actual.enabled
    && actual.normalizedIssuer === expected.normalizedIssuer
    && actual.canonicalAudience === expected.canonicalAudience
    && actual.jwksUri === expected.jwksUri
    && actual.authorizationEndpoint === expected.authorizationEndpoint
    && actual.tokenEndpoint === expected.tokenEndpoint
    && actual.oauthClientId === expected.oauthClientId
    && actual.oauthScopes.length === expected.oauthScopes.length
    && actual.oauthScopes.every((scope, index) => scope === expected.oauthScopes[index])
    && actual.allowedAlgorithms.length === 1
    && actual.allowedAlgorithms[0] === "RS256"
    && actual.pkceMethod === DESKTOP_PROVIDER_PKCE_METHOD
    && actual.redirectUri === DESKTOP_PROVIDER_REDIRECT_URI;
}

function targetConfigReasonCodes(target: PlatformBootstrapFirstUserConfig): string[] {
  const reasons: string[] = [];
  if (!target.enabled) reasons.push("FIRST_USER_BOOTSTRAP_DISABLED");
  if (!UUID_PATTERN.test(target.organizationId)) reasons.push("TARGET_ORGANIZATION_ID_INVALID");
  for (const [name, value] of [
    ["TARGET_ORGANIZATION_SLUG", target.organizationSlug],
    ["TARGET_WORKSPACE_SLUG", target.workspaceSlug],
    ["TARGET_ORGANIZATION_DISPLAY_NAME", target.organizationDisplayName],
    ["TARGET_WORKSPACE_DISPLAY_NAME", target.workspaceDisplayName],
  ] as const) {
    if (!value || !value.trim() || !SAFE_TEXT_PATTERN.test(value)) reasons.push(`${name}_INVALID`);
  }
  if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/u.test(target.organizationSlug.trim().toLowerCase())) reasons.push("TARGET_ORGANIZATION_SLUG_INVALID");
  if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/u.test(target.workspaceSlug.trim().toLowerCase())) reasons.push("TARGET_WORKSPACE_SLUG_INVALID");
  return [...new Set(reasons)];
}

function projection(
  facts: EligibilityFacts,
  classification: FirstUserEligibilityClassification,
  reasonCodes: readonly string[],
  components: FirstUserEligibilityProjection["components"],
): FirstUserEligibilityProjection {
  return {
    schemaVersion: 1,
    scope: "FIRST_USER_BOOTSTRAP_ELIGIBILITY",
    classification,
    target: {
      organizationId: facts.target.organizationId,
      organizationSlug: facts.target.organizationSlug,
      workspaceSlug: facts.target.workspaceSlug,
    },
    components,
    globalRowCardinality: {
      organizations: cardinality(facts.globalRowCounts.organizations),
      workspaces: cardinality(facts.globalRowCounts.workspaces),
      providerBindings: cardinality(facts.globalRowCounts.providerBindings),
      users: cardinality(facts.globalRowCounts.users),
      memberships: cardinality(facts.globalRowCounts.memberships),
    },
    reasonCodes: [...new Set(reasonCodes)],
    writesPerformed: 0,
  };
}

/**
 * Pure, redacted classifier for the first-user graph. It deliberately mirrors
 * the one-time writer's empty-platform predicate, but never calls that writer
 * and never returns row identities, email addresses, subjects, or secrets.
 */
export function classifyFirstUserEligibility(facts: EligibilityFacts): FirstUserEligibilityProjection {
  const configReasons = [...facts.configReasonCodes];
  if (!UUID_PATTERN.test(facts.operationId)) configReasons.push("BOOTSTRAP_OPERATION_ID_INVALID");
  const configInvalid = configReasons.length > 0;
  const organizationMatches = Boolean(facts.organization && facts.organization.id === facts.target.organizationId && facts.organization.slug === facts.target.organizationSlug);
  const organizationActive = organizationMatches && facts.organization?.active === true;
  const workspaceMatches = Boolean(facts.workspace && facts.workspace.organizationId === facts.target.organizationId && facts.workspace.slug === facts.target.workspaceSlug);
  const workspaceActive = workspaceMatches && facts.workspace?.active === true;
  const expectedProviderMatches = facts.expectedProvider
    ? facts.providers.some(provider => providerMatches(provider, facts.expectedProvider!))
    : null;
  const providerMismatch = Boolean(facts.expectedProvider && facts.providers.length > 0 && !expectedProviderMatches);
  const guardValid = Boolean(
    facts.guard
      && facts.guard.platformKey === PLATFORM_BOOTSTRAP_KEY
      && facts.guard.status === "CONSUMED"
      && Boolean(facts.guard.consumedAt)
      && facts.guard.operationId === facts.operationId,
  );
  const auditValid = Boolean(
    facts.audit
      && facts.guard
      && facts.audit.guardId === facts.guard.id
      && facts.audit.operationId === facts.guard.operationId
      && facts.audit.requestDigest === facts.guard.requestDigest
      && Boolean(facts.audit.resultDigest)
      && Boolean(facts.audit.auditDigest)
      && facts.audit.action === "PLATFORM_AUTHORITY_BOOTSTRAPPED",
  );
  const linkedGraphValid = Boolean(
    facts.audit
      && organizationActive
      && workspaceActive
      && facts.linkedOrganization?.id === facts.target.organizationId
      && facts.linkedWorkspace?.id === facts.audit.workspaceId
      && facts.linkedWorkspace.organizationId === facts.target.organizationId
      && facts.linkedWorkspace.slug === facts.target.workspaceSlug
      && facts.linkedWorkspace.active
      && facts.linkedProvider?.id === facts.audit.providerId
      && facts.linkedProvider.organizationId === facts.target.organizationId
      && facts.linkedProvider.enabled
      && facts.linkedUser?.id === facts.audit.userId
      && facts.linkedUser.active
      && facts.linkedMembership?.id === facts.audit.membershipId
      && facts.linkedMembership.userId === facts.audit.userId
      && facts.linkedMembership.workspaceId === facts.audit.workspaceId
      && facts.linkedMembership.role === "workspace_owner"
      && facts.linkedMembership.status === "ACTIVE",
  );
  const hasGlobalRows = Object.values(facts.globalRowCounts).some(count => count > 0);
  const components: FirstUserEligibilityProjection["components"] = {
    organization: componentState(facts.organization === null ? false : organizationActive, facts.organization !== null && !organizationMatches),
    workspace: componentState(facts.workspace === null ? false : workspaceActive, facts.workspace !== null && !workspaceMatches),
    providerBinding: componentState(facts.providers.length === 0 ? false : expectedProviderMatches, providerMismatch),
    platformGuard: componentState(facts.guard === null ? false : guardValid, facts.guard !== null && !guardValid),
    bootstrapAudit: componentState(facts.audit === null ? false : auditValid, facts.audit !== null && !auditValid),
    user: componentState(facts.linkedUser === null ? false : Boolean(facts.linkedUser.active), facts.audit !== null && facts.linkedUser === null),
    membership: componentState(facts.linkedMembership === null ? false : Boolean(facts.linkedMembership.status === "ACTIVE" && facts.linkedMembership.role === "workspace_owner"), facts.audit !== null && facts.linkedMembership === null),
  };

  if (configInvalid) {
    return projection(facts, "CONFIGURATION_INCONSISTENT", configReasons, components);
  }
  if (facts.expectedProvider === undefined) {
    return projection(facts, "NOT_PROVEN", ["FIRST_USER_PROVIDER_METADATA_NOT_PROVEN"], components);
  }
  if (facts.providers.length > MAX_PROVIDER_ROWS) {
    return projection(facts, "NOT_PROVEN", ["PROVIDER_BINDING_READBACK_BOUNDED"], components);
  }
  if (providerMismatch) {
    return projection(facts, "AUTH_PROVIDER_MISMATCH", ["CONFIGURED_PROVIDER_BINDING_MISMATCH"], components);
  }
  if (facts.guard && (!guardValid || !auditValid || !linkedGraphValid)) {
    return projection(facts, "PLATFORM_PARTIAL_STATE", [
      "PLATFORM_BOOTSTRAP_GUARD_OR_AUDIT_INCONSISTENT",
      ...(linkedGraphValid ? [] : ["CANONICAL_GRAPH_LINK_INCONSISTENT"]),
    ], components);
  }
  if (!facts.guard && hasGlobalRows) {
    return projection(facts, "PLATFORM_PARTIAL_STATE", ["PLATFORM_AUTHORITY_ROWS_PRESENT_WITHOUT_BOOTSTRAP_GUARD"], components);
  }
  if (!facts.guard && !hasGlobalRows) {
    return projection(facts, "EMPTY_ELIGIBLE_GRAPH", ["CANONICAL_GRAPH_EMPTY", "FIRST_USER_TARGET_CONFIGURED"], components);
  }
  if (facts.guard && guardValid && auditValid && linkedGraphValid) {
    return projection(facts, "EXISTING_CANONICAL_GRAPH", ["CANONICAL_GRAPH_PRESENT", "PLATFORM_BOOTSTRAP_AUDIT_INTEGRITY_VERIFIED"], components);
  }
  return projection(facts, "NOT_PROVEN", ["ELIGIBILITY_FACTS_INCOMPLETE"], components);
}

type PrismaDb = any;

function providerSelect() {
  return {
    id: true,
    organizationId: true,
    normalizedIssuer: true,
    canonicalAudience: true,
    jwksUri: true,
    authorizationEndpoint: true,
    tokenEndpoint: true,
    oauthClientId: true,
    oauthScopes: true,
    enabled: true,
    allowedAlgorithms: true,
    pkceMethod: true,
    redirectUri: true,
  } as const;
}

/** Production adapter that performs only bounded Prisma reads. */
export class PrismaFirstUserEligibilityReader implements FirstUserEligibilityReader {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly target: PlatformBootstrapFirstUserConfig,
    private readonly operationId: string,
    private readonly expectedProvider?: FirstUserEligibilityExpectedProvider,
  ) {}

  async read(): Promise<FirstUserEligibilityProjection> {
    const db = this.prisma as PrismaDb;
    const configReasonCodes = targetConfigReasonCodes(this.target);
    const [globalRowCounts, organization, workspace, providers, guard] = await Promise.all([
      Promise.all([
        db.organization.count(),
        db.workspace.count(),
        db.organizationIdentityProvider.count(),
        db.user.count(),
        db.membership.count(),
      ]).then(([organizations, workspaces, providerBindings, users, memberships]) => ({ organizations, workspaces, providerBindings, users, memberships })),
      db.organization.findUnique({ where: { id: this.target.organizationId }, select: { id: true, slug: true, active: true } }),
      db.workspace.findFirst({ where: { organizationId: this.target.organizationId, slug: this.target.workspaceSlug }, select: { id: true, organizationId: true, slug: true, displayName: true, active: true } }),
      // The route is an operator diagnostic surface, not an unbounded row
      // export. One extra row lets the classifier fail closed when a target
      // organization contains more than the supported bounded readback set.
      db.organizationIdentityProvider.findMany({ where: { organizationId: this.target.organizationId }, select: providerSelect(), orderBy: { id: "asc" }, take: MAX_PROVIDER_ROWS + 1 }),
      db.platformBootstrapGuard.findUnique({ where: { platformKey: PLATFORM_BOOTSTRAP_KEY }, select: { id: true, platformKey: true, operationId: true, requestDigest: true, resultDigest: true, status: true, consumedAt: true } }),
    ]);

    const audit = guard
      ? await db.platformBootstrapAuditEvent.findUnique({ where: { guardId: guard.id }, select: { id: true, guardId: true, operationId: true, organizationId: true, workspaceId: true, providerId: true, userId: true, membershipId: true, action: true, requestDigest: true, resultDigest: true, auditDigest: true } })
      : null;
    const [linkedOrganization, linkedWorkspace, linkedProvider, linkedUser, linkedMembership] = audit
      ? await Promise.all([
        db.organization.findUnique({ where: { id: audit.organizationId }, select: { id: true, slug: true, active: true } }),
        db.workspace.findFirst({ where: { id: audit.workspaceId, organizationId: audit.organizationId }, select: { id: true, organizationId: true, slug: true, active: true } }),
        db.organizationIdentityProvider.findUnique({ where: { id: audit.providerId }, select: providerSelect() }),
        db.user.findUnique({ where: { id: audit.userId }, select: { id: true, active: true } }),
        db.membership.findFirst({ where: { id: audit.membershipId, workspaceId: audit.workspaceId }, select: { id: true, userId: true, workspaceId: true, role: true, status: true } }),
      ])
      : [null, null, null, null, null];

    return classifyFirstUserEligibility({
      target: this.target,
      operationId: this.operationId,
      expectedProvider: this.expectedProvider,
      configReasonCodes,
      globalRowCounts,
      organization,
      workspace,
      providers,
      guard,
      audit,
      linkedOrganization,
      linkedWorkspace,
      linkedProvider,
      linkedUser,
      linkedMembership,
    });
  }
}

export function createFirstUserEligibilityReader(options: {
  prisma: PrismaClient;
  target: PlatformBootstrapFirstUserConfig;
  operationId: string;
  expectedProvider?: ProviderBindingReconciliationProviderMetadata;
}): FirstUserEligibilityReader {
  return new PrismaFirstUserEligibilityReader(options.prisma, options.target, options.operationId, options.expectedProvider);
}
