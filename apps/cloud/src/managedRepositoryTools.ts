import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  evaluateCapabilityPolicyV2,
  isManagedRepositoryTool,
  MANAGED_REPOSITORY_CAPABILITY_HEADER,
  type ManagedRepositoryTool,
} from "@planloop/shared-contracts";
import { deriveCloudflareManagedTransportRoute, type CloudflareManagedTransportBinding, type CloudflareManagedTransportBindingStore, type CloudflareManagedTransportRoute } from "./cloudflareManagedTransportProvider.js";
import { introspectReadonlyCapability, issueReadonlyCapability, revokeReadonlyCapability, type ControlPlaneStore } from "./controlPlaneService.js";
import { CloudDomainError } from "./errors.js";
import { resolveDeclaredRepositoryAlias } from "./repoLocalAuthorityService.js";
import { inspectFormalGoalFilesystemAuthority, type FormalGoalFilesystemAuthorityFailureCode } from "./stores/prismaControlPlaneStore.js";

const RESPONSE_BYTES_LIMIT = 2 * 1024 * 1024;

export interface ManagedRepositoryTransport {
  bindings: CloudflareManagedTransportBindingStore;
  managedBaseDomain: string;
  access: { clientId: string; clientSecret: string };
  fetch?: typeof fetch;
}

export interface ManagedRepositoryToolRequest {
  workspaceId: string;
  repositoryAlias: string;
  tool: ManagedRepositoryTool;
  arguments: Record<string, unknown>;
}

type ManagedRepositoryToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export type ManagedRepositoryDiagnosticStatus = "CONFIRMED" | "FAILED" | "NOT_PROVEN";
export type ManagedRepositoryFormalGoalFailureCode = FormalGoalFilesystemAuthorityFailureCode;
export type ManagedRepositoryFailureStage =
  | "SESSION_SELECTION"
  | "AUTHORITY_BINDING"
  | "REPOSITORY_ALIAS"
  | "MANAGED_TUNNEL"
  | "CAPABILITY_POLICY"
  | "PRE_DISPATCH_RECHECK"
  | "CAPABILITY_CLEANUP"
  | "ROUTE_UNEXPECTED";

export interface ManagedRepositoryAdmissionDiagnostic {
  authority: "NOT_PROVEN";
  source: "cloud_control_plane";
  requestId: string;
  observedAt: string;
  executionAuthority: false;
  requestScope: { status: ManagedRepositoryDiagnosticStatus; callerMembershipMatchesSession: boolean | null };
  checks: {
    sessionSelection: { status: ManagedRepositoryDiagnosticStatus; candidateCount: 0 | 1 | 2 };
    goalRepoBinding: { status: ManagedRepositoryDiagnosticStatus; consistent: boolean | null };
    formalGoalAuthority: { status: ManagedRepositoryDiagnosticStatus; failureCode?: ManagedRepositoryFormalGoalFailureCode };
    deviceLease: { status: ManagedRepositoryDiagnosticStatus; active: boolean | null };
    endpointRegistration: { status: ManagedRepositoryDiagnosticStatus; active: boolean | null; unique: boolean | null };
    repositoryAlias: { status: ManagedRepositoryDiagnosticStatus; unique: boolean | null; matchesBoundRepository: boolean | null };
    revisions: { status: ManagedRepositoryDiagnosticStatus; locationRegistryAuthorityMatch: boolean | null };
    managedTunnelBinding: { status: ManagedRepositoryDiagnosticStatus; active: boolean | null; hostnameMatches: boolean | null };
    effectiveCapabilityPolicy: { status: ManagedRepositoryDiagnosticStatus; localRepoReadonlyAllowed: boolean | null };
    dispatchRecheck: { status: "NOT_PROVEN"; reason: "NO_CAPABILITY_ISSUED_BY_DIAGNOSTIC" };
  };
  failureCode?: ManagedRepositoryAdmissionFailureCode;
}

type ManagedRepositoryAdmissionFailureCode =
  | "MANAGED_REPOSITORY_TOOL_INVALID"
  | "MANAGED_REPOSITORY_SESSION_UNAVAILABLE"
  | "MANAGED_REPOSITORY_AUTHORITY_STALE"
  | "MEMBERSHIP_DEVICE_BINDING_INVALID"
  | "REPOSITORY_ALIAS_NOT_FOUND"
  | "REPOSITORY_ALIAS_AMBIGUOUS"
  | "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE"
  | "MANAGED_REPOSITORY_READ_DENIED"
  | "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED"
  | "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE"
  | "CAPABILITY_STALE"
  | "ATTESTATION_STALE"
  | "GOAL_TERMINAL"
  | "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED";

const ADMISSION_DIAGNOSTIC_FAILURE_CODES = new Set<ManagedRepositoryAdmissionFailureCode>([
  "MANAGED_REPOSITORY_TOOL_INVALID",
  "MANAGED_REPOSITORY_SESSION_UNAVAILABLE",
  "MANAGED_REPOSITORY_AUTHORITY_STALE",
  "MEMBERSHIP_DEVICE_BINDING_INVALID",
  "REPOSITORY_ALIAS_NOT_FOUND",
  "REPOSITORY_ALIAS_AMBIGUOUS",
  "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE",
  "MANAGED_REPOSITORY_READ_DENIED",
  "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED",
  "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE",
  "CAPABILITY_STALE",
  "ATTESTATION_STALE",
  "GOAL_TERMINAL",
  "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED",
]);

const MANAGED_REPOSITORY_FAILURE_STAGES = new Set<ManagedRepositoryFailureStage>([
  "SESSION_SELECTION", "AUTHORITY_BINDING", "REPOSITORY_ALIAS", "MANAGED_TUNNEL",
  "CAPABILITY_POLICY", "PRE_DISPATCH_RECHECK", "CAPABILITY_CLEANUP", "ROUTE_UNEXPECTED",
]);

function failureStageForCode(code: string): ManagedRepositoryFailureStage {
  if (code === "MANAGED_REPOSITORY_SESSION_UNAVAILABLE" || code === "MEMBERSHIP_DEVICE_BINDING_INVALID") return "SESSION_SELECTION";
  if (code === "MANAGED_REPOSITORY_AUTHORITY_STALE" || code === "ATTESTATION_STALE" || code === "GOAL_TERMINAL" || code === "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED") return "AUTHORITY_BINDING";
  if (code === "REPOSITORY_ALIAS_NOT_FOUND" || code === "REPOSITORY_ALIAS_AMBIGUOUS" || code === "MANAGED_REPOSITORY_TOOL_INVALID") return "REPOSITORY_ALIAS";
  if (code === "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE") return "MANAGED_TUNNEL";
  if (code === "MANAGED_REPOSITORY_READ_DENIED") return "CAPABILITY_POLICY";
  if (code === "CAPABILITY_STALE") return "PRE_DISPATCH_RECHECK";
  return code === "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED" ? "CAPABILITY_CLEANUP" : "ROUTE_UNEXPECTED";
}

export function managedRepositoryFailureDiagnostic(error: unknown, requestId: string): { requestId: string; failureStage: ManagedRepositoryFailureStage; httpStatus: number } | null {
  if (!(error instanceof CloudDomainError) || !ADMISSION_DIAGNOSTIC_FAILURE_CODES.has(error.code as ManagedRepositoryAdmissionFailureCode)) return null;
  const value = error as CloudDomainError & { failureStage?: unknown };
  const failureStage = typeof value.failureStage === "string" && MANAGED_REPOSITORY_FAILURE_STAGES.has(value.failureStage as ManagedRepositoryFailureStage)
    ? value.failureStage as ManagedRepositoryFailureStage
    : failureStageForCode(error.code);
  return { requestId, failureStage, httpStatus: error.httpStatus };
}

function tagManagedRepositoryFailure(error: CloudDomainError, stage = failureStageForCode(error.code)): CloudDomainError {
  Object.assign(error, { failureStage: stage });
  return error;
}

type ManagedRepositoryAuthorityScope = { organizationId: string; workspaceId: string; membershipId: string };
type ManagedRepositorySession = {
  id: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string | null;
  deviceId: string;
  repositoryId: string | null;
  activeGoalRef: string | null;
  currentGoalRepoBindingId: string | null;
  authorityRevision: number;
  status: string;
  currentGoalRepoBinding?: {
    id: string;
    organizationId: string;
    workspaceId: string;
    sessionId: string;
    repositoryId: string;
    authorityRevision: number;
  } | null;
  device?: {
    id: string;
    organizationId: string;
    workspaceId: string;
    membershipId: string | null;
    status: string;
    revokedAt: Date | null;
    desktopLeaseExpiresAt: Date | null;
    endpointRegistration?: {
      id: string;
      endpointIdentity: string;
      status: string;
      revokedAt: Date | null;
    } | null;
  } | null;
};

type ManagedRepositoryAdmissionInspection = {
  projection: ManagedRepositoryAdmissionDiagnostic;
  session: ManagedRepositorySession | null;
  selection: Awaited<ReturnType<typeof resolveDeclaredRepositoryAlias>> | null;
  route: CloudflareManagedTransportRoute | null;
  binding: CloudflareManagedTransportBinding | null;
  policy: Awaited<ReturnType<NonNullable<ControlPlaneStore["readCapabilityPolicyV2ForSession"]>>> | null;
  failure: CloudDomainError | null;
};

function managedRepositorySessionWhere(authority: ManagedRepositoryAuthorityScope, repositoryAlias: string, now: number) {
  // Keep this exact eligibility predicate shared by production dispatch and
  // the diagnostic candidate count. The diagnostic reads at most two rows.
  return {
    ...authority,
    status: "ACTIVE" as const,
    activeGoalRef: { not: null },
    currentGoalRepoBindingId: { not: null },
    repository: { is: { status: "ACTIVE" as const, repositoryAliases: { some: { normalizedAlias: repositoryAlias } } } },
    device: {
      status: "ACTIVE" as const,
      revokedAt: null,
      desktopLeaseExpiresAt: { gt: new Date(now) },
      endpointRegistration: { is: { status: "ACTIVE" as const, revokedAt: null } },
    },
  };
}

function managedRepositorySessionSelect() {
  return {
    id: true,
    organizationId: true,
    workspaceId: true,
    membershipId: true,
    deviceId: true,
    repositoryId: true,
    activeGoalRef: true,
    currentGoalRepoBindingId: true,
    authorityRevision: true,
    status: true,
    currentGoalRepoBinding: { select: { id: true, organizationId: true, workspaceId: true, sessionId: true, repositoryId: true, authorityRevision: true } },
  device: { select: {
      id: true,
      organizationId: true,
      workspaceId: true,
      membershipId: true,
      status: true,
      revokedAt: true,
      desktopLeaseExpiresAt: true,
      endpointRegistration: { select: { id: true, endpointIdentity: true, status: true, revokedAt: true } },
    } },
  } as const;
}

function admissionProjection(observedAt: string, requestId: string): ManagedRepositoryAdmissionDiagnostic {
  return {
    authority: "NOT_PROVEN",
    source: "cloud_control_plane",
    requestId,
    observedAt,
    executionAuthority: false,
    requestScope: { status: "NOT_PROVEN", callerMembershipMatchesSession: null },
    checks: {
      sessionSelection: { status: "NOT_PROVEN", candidateCount: 0 },
      goalRepoBinding: { status: "NOT_PROVEN", consistent: null },
      formalGoalAuthority: { status: "NOT_PROVEN" },
      deviceLease: { status: "NOT_PROVEN", active: null },
      endpointRegistration: { status: "NOT_PROVEN", active: null, unique: null },
      repositoryAlias: { status: "NOT_PROVEN", unique: null, matchesBoundRepository: null },
      revisions: { status: "NOT_PROVEN", locationRegistryAuthorityMatch: null },
      managedTunnelBinding: { status: "NOT_PROVEN", active: null, hostnameMatches: null },
      effectiveCapabilityPolicy: { status: "NOT_PROVEN", localRepoReadonlyAllowed: null },
      dispatchRecheck: { status: "NOT_PROVEN", reason: "NO_CAPABILITY_ISSUED_BY_DIAGNOSTIC" },
    },
  };
}

function admissionFailureCode(error: unknown): ManagedRepositoryAdmissionFailureCode {
  if (error instanceof CloudDomainError && ADMISSION_DIAGNOSTIC_FAILURE_CODES.has(error.code as ManagedRepositoryAdmissionFailureCode)) {
    return error.code as ManagedRepositoryAdmissionFailureCode;
  }
  if (error instanceof CloudDomainError && error.code === "MEMBERSHIP_NOT_AUTHORIZED") {
    return "MANAGED_REPOSITORY_SESSION_UNAVAILABLE";
  }
  return "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE";
}

function admissionStatus(passed: boolean): ManagedRepositoryDiagnosticStatus {
  return passed ? "CONFIRMED" : "FAILED";
}

function managedRepositoryFailure(code: ManagedRepositoryAdmissionFailureCode, stage = failureStageForCode(code)): CloudDomainError {
  const status = code === "MANAGED_REPOSITORY_SESSION_UNAVAILABLE" || code === "MANAGED_REPOSITORY_AUTHORITY_STALE"
    || code === "REPOSITORY_ALIAS_AMBIGUOUS" || code === "CAPABILITY_STALE" || code === "ATTESTATION_STALE"
    || code === "GOAL_TERMINAL" || code === "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED"
    ? 409
    : code === "REPOSITORY_ALIAS_NOT_FOUND" ? 404
      : code === "MANAGED_REPOSITORY_READ_DENIED" || code === "MEMBERSHIP_DEVICE_BINDING_INVALID" ? 403 : 503;
  const message = code === "MANAGED_REPOSITORY_SESSION_UNAVAILABLE"
    ? "one active Desktop and Goal repository binding is required"
    : code === "MANAGED_REPOSITORY_AUTHORITY_STALE" || code === "CAPABILITY_STALE"
      ? "the Desktop session binding is not current"
      : code === "ATTESTATION_STALE" ? "the formal Goal binding evidence is stale"
        : code === "GOAL_TERMINAL" ? "the formally bound Goal is not active"
          : code === "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED" ? "a fresh provider Goal readback is required"
      : code === "MEMBERSHIP_DEVICE_BINDING_INVALID" ? "the device is not bound to the requesting membership"
      : code === "REPOSITORY_ALIAS_NOT_FOUND" ? "repository alias is not declared on this device"
        : code === "REPOSITORY_ALIAS_AMBIGUOUS" ? "repository alias resolves to multiple declared repositories"
          : code === "MANAGED_REPOSITORY_READ_DENIED" ? "the current Cloud policy does not grant repository reads"
            : code === "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE" ? "the active Desktop has no verified managed Tunnel"
              : code === "MANAGED_REPOSITORY_TOOL_INVALID" ? "the tool must use the exact bound repository"
                : "managed repository admission could not be verified";
  return tagManagedRepositoryFailure(new CloudDomainError(code, message, status), stage);
}

async function inspectManagedRepositoryAdmission(input: {
  prisma: PrismaClient;
  store?: ControlPlaneStore;
  transport?: ManagedRepositoryTransport;
  authority: ManagedRepositoryAuthorityScope;
  repositoryAlias: string;
  requestId?: string;
  now?: number;
  targetSessionId?: string;
  strict?: boolean;
}): Promise<ManagedRepositoryAdmissionInspection> {
  const now = input.now ?? Date.now();
  const requestId = input.requestId ?? randomUUID();
  const projection = admissionProjection(new Date(now).toISOString(), requestId);
  let failure: CloudDomainError | null = null;
  const rememberFailure = (error: unknown): void => {
    if (failure) return;
    failure = error instanceof CloudDomainError
      ? error
      : managedRepositoryFailure("MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE");
    projection.failureCode = admissionFailureCode(error);
  };
  const fail = (code: ManagedRepositoryAdmissionFailureCode, stage?: ManagedRepositoryFailureStage): void => {
    const error = managedRepositoryFailure(code, stage);
    rememberFailure(error);
    if (input.strict) throw error;
  };
  const unexpected = (error: unknown): void => {
    rememberFailure(error);
    if (input.strict) throw error;
  };

  let session: ManagedRepositorySession | null = null;
  if (input.targetSessionId) {
    try {
      // Establish tenant/workspace scope before observing even a candidate
      // count, so an Owner/Admin cannot use a foreign session ID to infer
      // facts about another workspace's managed sessions.
      session = await input.prisma.controlSession.findFirst({
        where: {
          id: input.targetSessionId,
          organizationId: input.authority.organizationId,
          workspaceId: input.authority.workspaceId,
        },
        select: managedRepositorySessionSelect(),
      }) as unknown as ManagedRepositorySession | null;
    } catch (error) {
      projection.failureCode = "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE";
      unexpected(error);
      projection.checks.sessionSelection = { status: "NOT_PROVEN", candidateCount: 0 };
      return { projection, session: null, selection: null, route: null, binding: null, policy: null, failure };
    }
    if (!session) {
      projection.failureCode = "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE";
      projection.checks.sessionSelection = { status: "NOT_PROVEN", candidateCount: 0 };
      return { projection, session: null, selection: null, route: null, binding: null, policy: null, failure: null };
    }
  }

  let candidates: ManagedRepositorySession[] = [];
  let candidateSelectionObserved = true;
  try {
    candidates = await input.prisma.controlSession.findMany({
      where: managedRepositorySessionWhere(input.authority, input.repositoryAlias, now),
      select: managedRepositorySessionSelect(),
      take: 2,
      orderBy: { id: "asc" },
    }) as unknown as ManagedRepositorySession[];
  } catch (error) {
    candidateSelectionObserved = false;
    projection.checks.sessionSelection = { status: "NOT_PROVEN", candidateCount: 0 };
    unexpected(error);
  }

  const candidateCount = Math.min(candidates.length, 2) as 0 | 1 | 2;
  if (!input.targetSessionId && candidates.length === 1) {
    session = candidates[0] ?? null;
  }

  const uniquelySelected = candidateSelectionObserved && candidates.length === 1
    && (!input.targetSessionId || candidates[0]?.id === input.targetSessionId);
  projection.checks.sessionSelection = {
    status: candidateSelectionObserved ? admissionStatus(uniquelySelected) : "NOT_PROVEN",
    candidateCount,
  };
  if (candidateSelectionObserved && !uniquelySelected) fail("MANAGED_REPOSITORY_SESSION_UNAVAILABLE");
  if (!session) return { projection, session: null, selection: null, route: null, binding: null, policy: null, failure };

  const callerMembershipMatchesSession = !session.membershipId || !input.authority.membershipId
    ? null
    : session.membershipId === input.authority.membershipId;
  projection.requestScope = {
    status: callerMembershipMatchesSession === null ? "NOT_PROVEN" : admissionStatus(callerMembershipMatchesSession),
    callerMembershipMatchesSession,
  };

  const currentBinding = session.currentGoalRepoBinding ?? null;
  const bindingConsistent = session.status === "ACTIVE"
    && Boolean(session.activeGoalRef)
    && Boolean(session.membershipId)
    && Boolean(session.currentGoalRepoBindingId)
    && Boolean(currentBinding)
    && currentBinding?.id === session.currentGoalRepoBindingId
    && currentBinding?.organizationId === input.authority.organizationId
    && currentBinding?.workspaceId === input.authority.workspaceId
    && currentBinding?.sessionId === session.id
    && currentBinding?.repositoryId === session.repositoryId
    && currentBinding?.authorityRevision === session.authorityRevision;
  projection.checks.goalRepoBinding = { status: admissionStatus(bindingConsistent), consistent: bindingConsistent };
  if (!bindingConsistent) fail("MANAGED_REPOSITORY_AUTHORITY_STALE");

  // This is the same read-only predicate used by formal Capability issuance.
  // The diagnostic reports it without issuing a Capability or promoting the
  // result to execution authority. Dispatch still performs its locked check.
  if (!input.strict) {
    try {
      const formalGoalAuthority = await inspectFormalGoalFilesystemAuthority(input.prisma, session, now);
      projection.checks.formalGoalAuthority = formalGoalAuthority;
      if (formalGoalAuthority.status === "FAILED") fail(formalGoalAuthority.failureCode);
    } catch {
      projection.checks.formalGoalAuthority = { status: "NOT_PROVEN" };
      rememberFailure(managedRepositoryFailure("MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE"));
    }
  }

  const device = session.device ?? null;
  const deviceScopeMismatch = Boolean(device)
    && (device?.organizationId !== session.organizationId || device?.workspaceId !== session.workspaceId);
  const leaseActive = Boolean(device)
    && !deviceScopeMismatch
    && device?.status === "ACTIVE"
    && Boolean(session.membershipId)
    && device?.membershipId === session.membershipId
    && !device?.revokedAt
    && Boolean(device?.desktopLeaseExpiresAt)
    && Date.parse(String(device?.desktopLeaseExpiresAt)) > now;
  projection.checks.deviceLease = { status: admissionStatus(leaseActive), active: leaseActive };
  if (!leaseActive) fail(deviceScopeMismatch ? "MANAGED_REPOSITORY_AUTHORITY_STALE" : "MANAGED_REPOSITORY_SESSION_UNAVAILABLE");

  const registration = device?.endpointRegistration ?? null;
  const endpointActive = Boolean(registration)
    && registration?.status === "ACTIVE"
    && !registration?.revokedAt
    && Boolean(registration?.endpointIdentity);
  projection.checks.endpointRegistration = {
    status: registration ? admissionStatus(endpointActive) : "FAILED",
    active: endpointActive,
    // The Prisma model has unique constraints on both deviceId and endpointIdentity.
    unique: registration ? true : null,
  };
  if (!endpointActive) fail("MANAGED_REPOSITORY_SESSION_UNAVAILABLE");

  let selection: Awaited<ReturnType<typeof resolveDeclaredRepositoryAlias>> | null = null;
  if (leaseActive && session.membershipId && session.deviceId) {
    try {
      selection = await resolveDeclaredRepositoryAlias(input.prisma, {
        workspaceId: session.workspaceId,
        // A workspace Owner/Admin may inspect another member's tenant-scoped
        // Session. Resolve its stored declaration against that Session's own
        // membership; requestScope separately reports caller eligibility.
        membershipId: session.membershipId,
        deviceId: session.deviceId,
        alias: input.repositoryAlias,
        now,
      });
      const matchesBoundRepository = selection.repositoryId === session.repositoryId;
      projection.checks.repositoryAlias = { status: admissionStatus(matchesBoundRepository), unique: true, matchesBoundRepository };
      if (!matchesBoundRepository) fail("MANAGED_REPOSITORY_AUTHORITY_STALE", "REPOSITORY_ALIAS");
    } catch (error) {
      if (error instanceof CloudDomainError && error.code === "REPOSITORY_ALIAS_NOT_FOUND") {
        projection.checks.repositoryAlias = { status: "FAILED", unique: false, matchesBoundRepository: false };
      } else if (error instanceof CloudDomainError && error.code === "REPOSITORY_ALIAS_AMBIGUOUS") {
        projection.checks.repositoryAlias = { status: "FAILED", unique: false, matchesBoundRepository: null };
      } else {
        projection.checks.repositoryAlias = { status: "NOT_PROVEN", unique: null, matchesBoundRepository: null };
      }
      if (error instanceof CloudDomainError && ADMISSION_DIAGNOSTIC_FAILURE_CODES.has(error.code as ManagedRepositoryAdmissionFailureCode)) {
        tagManagedRepositoryFailure(error);
      }
      rememberFailure(error);
      if (input.strict) throw error;
    }
  } else {
    projection.checks.repositoryAlias = { status: "NOT_PROVEN", unique: null, matchesBoundRepository: null };
  }

  const endpointIdentity = registration?.endpointIdentity;
  let route: CloudflareManagedTransportRoute | null = null;
  let tunnelBinding: CloudflareManagedTransportBinding | null = null;
  if (endpointActive && endpointIdentity && input.transport) {
    const endpointScope = { organizationId: input.authority.organizationId, deviceId: session.deviceId, endpointIdentity };
    try {
      tunnelBinding = await input.transport.bindings.find(endpointScope);
      route = deriveCloudflareManagedTransportRoute(endpointScope, input.transport.managedBaseDomain);
      const tunnelActive = Boolean(tunnelBinding)
        && tunnelBinding?.state === "ACTIVE"
        && tunnelBinding?.organizationId === endpointScope.organizationId
        && tunnelBinding?.deviceId === endpointScope.deviceId
        && tunnelBinding?.endpointIdentity === endpointScope.endpointIdentity;
      const hostnameMatches = Boolean(tunnelBinding && route && tunnelBinding.publicHostname === route.publicHostname);
      const tunnelConfirmed = tunnelActive && hostnameMatches;
      projection.checks.managedTunnelBinding = { status: admissionStatus(tunnelConfirmed), active: tunnelActive, hostnameMatches };
      if (!tunnelConfirmed) fail("MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE");
    } catch (error) {
      projection.checks.managedTunnelBinding = { status: "NOT_PROVEN", active: null, hostnameMatches: null };
      rememberFailure(error);
      if (input.strict) throw error;
    }
  } else {
    projection.checks.managedTunnelBinding = { status: "NOT_PROVEN", active: null, hostnameMatches: null };
  }

  let policy: Awaited<ReturnType<NonNullable<ControlPlaneStore["readCapabilityPolicyV2ForSession"]>>> | null = null;
  if (input.store?.readCapabilityPolicyV2ForSession) {
    try {
      policy = await input.store.readCapabilityPolicyV2ForSession(session.id, now);
      const localRepoReadonlyAllowed = Boolean(policy && session.repositoryId && session.activeGoalRef && evaluateCapabilityPolicyV2(policy, {
        capabilityId: "LOCAL_REPO_READONLY",
        workspaceId: input.authority.workspaceId,
        sessionId: session.id,
        deviceId: session.deviceId,
        repositoryId: session.repositoryId ?? "",
        goalRef: session.activeGoalRef ?? "",
        authorityRevision: session.authorityRevision,
      }, now).allowed);
      projection.checks.effectiveCapabilityPolicy = { status: admissionStatus(localRepoReadonlyAllowed), localRepoReadonlyAllowed };
      if (!localRepoReadonlyAllowed) fail("MANAGED_REPOSITORY_READ_DENIED");
    } catch (error) {
      projection.checks.effectiveCapabilityPolicy = { status: "NOT_PROVEN", localRepoReadonlyAllowed: null };
      rememberFailure(error);
      if (input.strict) throw error;
    }
  } else {
    projection.checks.effectiveCapabilityPolicy = { status: "NOT_PROVEN", localRepoReadonlyAllowed: null };
    if (input.strict) fail("MANAGED_REPOSITORY_READ_DENIED");
    else rememberFailure(managedRepositoryFailure("MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE"));
  }

  const hasComparableRevisions = Boolean(selection && policy
    && Number.isInteger(selection.locationRevision)
    && Number.isInteger(selection.registryRevision)
    && Number.isInteger(policy.locationRevision)
    && Number.isInteger(policy.registryRevision)
    && Number.isInteger(policy.authorityRevision)
    && Number.isInteger(session.authorityRevision));
  const revisionsMatch = hasComparableRevisions
    ? selection!.locationRevision === policy!.locationRevision
      && selection!.registryRevision === policy!.registryRevision
      && policy!.authorityRevision === session.authorityRevision
    : null;
  projection.checks.revisions = {
    status: revisionsMatch === null ? "NOT_PROVEN" : admissionStatus(revisionsMatch),
    locationRegistryAuthorityMatch: revisionsMatch,
  };
  if (revisionsMatch === false) fail("MANAGED_REPOSITORY_AUTHORITY_STALE", "AUTHORITY_BINDING");

  projection.checks.dispatchRecheck = { status: "NOT_PROVEN", reason: "NO_CAPABILITY_ISSUED_BY_DIAGNOSTIC" };
  return { projection, session, selection, route, binding: tunnelBinding, policy, failure };
}

/** Read-only, workspace Owner/Admin-only projection. It never issues a capability, starts a tunnel or writes Cloud authority. */
export async function readManagedRepositoryAdmissionDiagnostic(input: {
  prisma?: PrismaClient;
  store?: ControlPlaneStore;
  transport?: ManagedRepositoryTransport;
  authority: ManagedRepositoryAuthorityScope;
  sessionId: string;
  repositoryAlias: string;
  requestId?: string;
  now?: number;
}): Promise<ManagedRepositoryAdmissionDiagnostic> {
  const requestId = input.requestId ?? randomUUID();
  const projection = admissionProjection(new Date(input.now ?? Date.now()).toISOString(), requestId);
  if (!input.prisma || !input.authority.membershipId) {
    projection.failureCode = "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE";
    return projection;
  }
  try {
    return (await inspectManagedRepositoryAdmission({
      prisma: input.prisma,
      store: input.store,
      transport: input.transport,
      authority: input.authority,
      repositoryAlias: input.repositoryAlias,
      requestId,
      targetSessionId: input.sessionId,
      now: input.now,
    })).projection;
  } catch {
    projection.failureCode = "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE";
    return projection;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

async function readToolResult(response: Response, requestId: string): Promise<ManagedRepositoryToolResult> {
  if (!response.ok || !response.body) {
    throw new CloudDomainError("MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE", "the managed Desktop endpoint did not accept the request", 503);
  }
  const contentType = response.headers.get("content-type")?.split(";")[0].trim();
  if (contentType !== "application/json" && contentType !== "text/event-stream") {
    throw new CloudDomainError("MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE", "the managed Desktop endpoint did not return an MCP response", 503);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let wire = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > RESPONSE_BYTES_LIMIT) {
        throw new CloudDomainError("MANAGED_REPOSITORY_RESPONSE_TOO_LARGE", "the read-only response exceeds its bound", 502);
      }
      wire += decoder.decode(value, { stream: true });
    }
    wire += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const messages = contentType === "application/json"
    ? [wire]
    : wire.split(/\r?\n/u).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim());
  const envelopes = messages.map(message => JSON.parse(message) as unknown)
    .filter(envelope => record(envelope) && envelope.id === requestId);
  const result = envelopes.length === 1 && record(envelopes[0]) ? envelopes[0].result : undefined;
  if (!record(result) || !Array.isArray(result.content)
      || !result.content.every(item => record(item) && item.type === "text" && typeof item.text === "string")
      || (result.structuredContent !== undefined && !record(result.structuredContent))) {
    throw new CloudDomainError("MANAGED_REPOSITORY_RESPONSE_INVALID", "the Desktop MCP result could not be verified", 502);
  }
  return {
    content: result.content.map(item => ({ type: "text", text: item.text })),
    ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
    ...(result.isError === true ? { isError: true } : {}),
  };
}

/** Resolve an already-authorized Desktop and reuse its short-lived read-only lease. */
export async function callManagedRepositoryTool(
  prisma: PrismaClient,
  store: ControlPlaneStore,
  transport: ManagedRepositoryTransport,
  authority: { organizationId: string; workspaceId: string; membershipId: string },
  request: ManagedRepositoryToolRequest,
): Promise<ManagedRepositoryToolResult> {
  if (!isManagedRepositoryTool(request.tool) || "source_scope" in request.arguments || "repository_alias" in request.arguments
      || authority.workspaceId !== request.workspaceId) {
    throw new CloudDomainError("MANAGED_REPOSITORY_TOOL_INVALID", "the tool must use the exact bound repository", 400);
  }
  const now = Date.now();
  const admission = await inspectManagedRepositoryAdmission({
    prisma, store, transport, authority, repositoryAlias: request.repositoryAlias, now, strict: true,
  });
  const session = admission.session;
  const selection = admission.selection;
  const binding = admission.binding;
  const route = admission.route;
  if (!session || !selection || !binding || !route) {
    throw managedRepositoryFailure("MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE");
  }

  let capability: Awaited<ReturnType<typeof issueReadonlyCapability>>;
  try {
    capability = await issueReadonlyCapability(session.id, { ttlSeconds: 60 }, store, now);
  } catch (error) {
    // Capability creation can reject a fresh-but-stale authority before any
    // temporary Capability exists. Preserve that stage instead of reporting
    // it as a post-issue dispatch recheck.
    if (error instanceof CloudDomainError && error.code === "CAPABILITY_STALE") {
      throw tagManagedRepositoryFailure(error, "AUTHORITY_BINDING");
    }
    throw error;
  }
  let result: ManagedRepositoryToolResult | undefined;
  let dispatchError: unknown;
  try {
    const current = await introspectReadonlyCapability(capability.token, store);
    if (current.sessionId !== session.id || current.workspaceId !== authority.workspaceId || current.deviceId !== session.deviceId
        || current.repositoryId !== selection.repositoryId || current.canonicalAlias !== selection.canonicalAlias
        || current.locationRevision !== selection.locationRevision || current.registryRevision !== selection.registryRevision
        || current.authorityRevision !== session.authorityRevision) {
      throw tagManagedRepositoryFailure(
        new CloudDomainError("MANAGED_REPOSITORY_AUTHORITY_STALE", "the session authority changed before tool dispatch", 409),
        "PRE_DISPATCH_RECHECK",
      );
    }
    const id = randomUUID();
    const response = await (transport.fetch ?? fetch)(`https://${route.publicHostname}/mcp`, {
      method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(15_000),
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        [MANAGED_REPOSITORY_CAPABILITY_HEADER]: capability.token,
        "cf-access-client-id": transport.access.clientId,
        "cf-access-client-secret": transport.access.clientSecret,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: {
        name: request.tool, arguments: { ...request.arguments, repository_alias: current.canonicalAlias },
      } }),
    });
    result = await readToolResult(response, id);
  } catch (error) {
    dispatchError = error instanceof CloudDomainError
      ? error
      : new CloudDomainError("MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE", "the managed Desktop could not complete the read", 503);
  }
  try {
    await revokeReadonlyCapability(capability.capabilityId, store);
  } catch {
    const cleanupFailure = new CloudDomainError(
      "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED",
      "the temporary managed repository capability could not be confirmed revoked",
      503,
    ) as CloudDomainError & { failureStage?: string; primaryFailureCode?: string };
    cleanupFailure.failureStage = "CAPABILITY_CLEANUP";
    if (dispatchError instanceof CloudDomainError && ADMISSION_DIAGNOSTIC_FAILURE_CODES.has(dispatchError.code as ManagedRepositoryAdmissionFailureCode)) {
      cleanupFailure.primaryFailureCode = dispatchError.code;
    }
    throw cleanupFailure;
  }
  if (dispatchError) throw dispatchError;
  return result!;
}
