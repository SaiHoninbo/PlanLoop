import type { PrismaClient } from "@prisma/client";
import {
  CANONICAL_NATIVE_ACCOUNT_EMAIL,
  CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG,
} from "./nativeAccountActivationService.js";
import type { ProviderBindingReconciliationConfig } from "./providerBindingReconciliationService.js";

export type NativeIdentityTruth = "PRESENT" | "ABSENT" | "NOT_PROVEN";

export type NativeIdentityStateClassification =
  | "FIRST_RUN_BOOTSTRAP_REQUIRED"
  | "CREDENTIAL_ENROLLMENT_REQUIRED"
  | "EXISTING_ACCOUNT_LOGIN_VALID"
  | "IDENTITY_STATE_INCONSISTENT"
  | "IDENTITY_STATE_NOT_PROVEN";

/**
 * Redacted, fixed-scope native identity state.  The route deliberately does
 * not accept an email or any other selector: this is the one canonical
 * activation target owned by the existing operator configuration, not an
 * account-enumeration API.
 */
export interface NativeIdentityStateProjection {
  schemaVersion: 1;
  scope: "CANONICAL_NATIVE_ACCOUNT";
  classification: NativeIdentityStateClassification;
  userRecord: NativeIdentityTruth;
  planLoopNativeEmailBinding: NativeIdentityTruth;
  activeOrganization: NativeIdentityTruth;
  activeWorkspace: NativeIdentityTruth;
  activeMembership: NativeIdentityTruth;
  passwordCredentialPresent: NativeIdentityTruth;
  passwordCredentialActive: NativeIdentityTruth;
  activationAuditPresent: NativeIdentityTruth;
  successfulLoginEvidence: NativeIdentityTruth;
  deviceBinding: NativeIdentityTruth;
}
export interface NativeIdentityStateReader {
  read(): Promise<NativeIdentityStateProjection>;
}

export interface NativeIdentityFacts {
  organization: NativeIdentityTruth;
  workspace: NativeIdentityTruth;
  canonicalUserCount: number;
  canonicalUserActive: boolean | null;
  activeMembershipCount: number | null;
  passwordCredentialPresent: NativeIdentityTruth;
  passwordCredentialActive: NativeIdentityTruth;
  activationAudit: NativeIdentityTruth;
  deviceBinding: NativeIdentityTruth;
  unboundActiveUserCount: number | null;
}

function truthPresent(value: boolean): NativeIdentityTruth {
  return value ? "PRESENT" : "ABSENT";
}

/**
 * Pure classifier kept separate from Prisma reads so the state machine can be
 * tested without a database and cannot accidentally leak database rows.
 */
export function classifyNativeIdentityState(facts: NativeIdentityFacts): NativeIdentityStateProjection {
  const activeOrganization = facts.organization;
  const activeWorkspace = facts.workspace;
  const userRecord = facts.canonicalUserCount === 0
    ? "ABSENT"
    : facts.canonicalUserCount === 1
      ? "PRESENT"
      : "PRESENT";
  const emailBinding = facts.canonicalUserCount === 0 ? "ABSENT" : "PRESENT";
  const activeMembership = facts.activeMembershipCount === null
    ? "NOT_PROVEN"
    : truthPresent(facts.activeMembershipCount > 0);

  let classification: NativeIdentityStateClassification;
  if (activeOrganization === "NOT_PROVEN" || activeWorkspace === "NOT_PROVEN" || facts.activeMembershipCount === null) {
    classification = "IDENTITY_STATE_NOT_PROVEN";
  } else if (facts.canonicalUserCount > 1 || activeOrganization === "ABSENT") {
    classification = "IDENTITY_STATE_INCONSISTENT";
  } else if (facts.canonicalUserCount === 0) {
    classification = facts.unboundActiveUserCount !== null && facts.unboundActiveUserCount > 1
      ? "IDENTITY_STATE_INCONSISTENT"
      : "FIRST_RUN_BOOTSTRAP_REQUIRED";
  } else if (facts.canonicalUserActive !== true || activeWorkspace === "ABSENT" || activeMembership === "ABSENT") {
    classification = "IDENTITY_STATE_INCONSISTENT";
  } else if (facts.passwordCredentialActive !== "PRESENT") {
    classification = "CREDENTIAL_ENROLLMENT_REQUIRED";
  } else {
    classification = "EXISTING_ACCOUNT_LOGIN_VALID";
  }

  return {
    schemaVersion: 1,
    scope: "CANONICAL_NATIVE_ACCOUNT",
    classification,
    userRecord,
    planLoopNativeEmailBinding: emailBinding,
    activeOrganization,
    activeWorkspace,
    activeMembership,
    passwordCredentialPresent: facts.passwordCredentialPresent,
    passwordCredentialActive: facts.passwordCredentialActive,
    activationAuditPresent: facts.activationAudit,
    // The current schema records auth challenges and credential changes, but
    // has no durable successful-native-login event.  Never infer a login from
    // a rendered page, a challenge request, or a password hash.
    successfulLoginEvidence: "NOT_PROVEN",
    deviceBinding: facts.deviceBinding,
  };
}

type PrismaDb = any;

/** Production readonly adapter over the existing canonical identity tables. */
export class PrismaNativeIdentityStateReader implements NativeIdentityStateReader {
  private readonly prisma: PrismaDb;
  private readonly organizationId: string;
  private readonly operationId: string;

  constructor(prisma: PrismaClient, config: Pick<ProviderBindingReconciliationConfig, "organizationId" | "operationId">) {
    this.prisma = prisma as PrismaDb;
    this.organizationId = config.organizationId;
    this.operationId = config.operationId;
  }

  async read(): Promise<NativeIdentityStateProjection> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: this.organizationId },
      select: { id: true, slug: true, active: true },
    });
    const organizationTruth: NativeIdentityTruth = organization && organization.slug === CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG
      ? truthPresent(organization.active === true)
      : "ABSENT";

    const workspaces = organizationTruth === "PRESENT"
      ? await this.prisma.workspace.findMany({
        where: { organizationId: this.organizationId, active: true },
        select: { id: true },
        orderBy: { id: "asc" },
      })
      : [];

    const users = await this.prisma.user.findMany({
      where: { emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL },
      select: {
        id: true,
        active: true,
        passwordCredential: { select: { active: true } },
        memberships: {
          where: {
            status: "ACTIVE",
            workspace: { active: true, organizationId: this.organizationId, organization: { active: true } },
          },
          select: { id: true, workspaceId: true },
          orderBy: { id: "asc" },
        },
      },
      orderBy: { id: "asc" },
    });

    const canonicalUser = users.length === 1 ? users[0] : null;
    const activeMembershipCount = canonicalUser
      ? canonicalUser.memberships.length
      : users.length === 0
        ? 0
        : null;
    const passwordCredentialPresent: NativeIdentityTruth = canonicalUser
      ? truthPresent(canonicalUser.passwordCredential !== null)
      : users.length === 0
        ? "ABSENT"
        : "NOT_PROVEN";
    const passwordCredentialActive: NativeIdentityTruth = canonicalUser?.passwordCredential
      ? truthPresent(canonicalUser.passwordCredential.active === true)
      : canonicalUser
        ? "ABSENT"
        : users.length === 0
          ? "ABSENT"
          : "NOT_PROVEN";

    // This is deliberately a bounded count only.  It never returns the
    // candidate user's id or any other identifier.
    const unboundActiveUsers = organizationTruth === "PRESENT"
      ? await this.prisma.user.findMany({
        where: {
          emailNormalized: null,
          active: true,
          memberships: {
            some: {
              status: "ACTIVE",
              workspace: { active: true, organizationId: this.organizationId, organization: { active: true } },
            },
          },
        },
        select: { id: true },
        take: 2,
      })
      : [];

    const activationAudit = organizationTruth === "PRESENT"
      ? await this.prisma.auditEvent.findFirst({
        where: {
          organizationId: this.organizationId,
          action: "HUMAN_AUTH_NATIVE_IDENTITY_BOUND",
          resourceType: "NATIVE_ACCOUNT_ACTIVATION",
          resourceId: this.operationId,
        },
        select: { id: true },
      })
      : null;

    const deviceBinding = canonicalUser && canonicalUser.memberships.length > 0
      ? truthPresent((await this.prisma.device.count({
        where: { membershipId: { in: canonicalUser.memberships.map((membership: { id: string }) => membership.id) }, status: "ACTIVE" },
      })) > 0)
      : canonicalUser
        ? "ABSENT"
        : users.length === 0
          ? "NOT_PROVEN"
          : "NOT_PROVEN";

    return classifyNativeIdentityState({
      organization: organizationTruth,
      workspace: organizationTruth === "PRESENT" ? truthPresent(workspaces.length > 0) : "NOT_PROVEN",
      canonicalUserCount: users.length,
      canonicalUserActive: canonicalUser?.active ?? (users.length === 0 ? null : null),
      activeMembershipCount,
      passwordCredentialPresent,
      passwordCredentialActive,
      activationAudit: organizationTruth === "PRESENT" ? truthPresent(activationAudit !== null) : "NOT_PROVEN",
      deviceBinding,
      unboundActiveUserCount: organizationTruth === "PRESENT" ? unboundActiveUsers.length : null,
    });
  }
}
