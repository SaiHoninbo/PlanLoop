import { randomUUID } from "node:crypto";
import { PrismaClient, MembershipStatus } from "@prisma/client";
import { deriveSubjectHash } from "../../src/subjectIdentity.js";
import type { ValidatedCloudIdentity } from "../../src/providerBinding.js";

export const TEST_SUBJECT_HASH_SECRET = "b1a-integration-subject-hash-secret-32-bytes";

export interface PrismaFixture {
  organizationId: string;
  organizationSlug: string;
  workspaceId: string;
  userId: string;
  membershipId: string;
  subject: string;
  issuer: string;
  audience: string;
  providerId: string;
  identity: ValidatedCloudIdentity;
}

export async function createPrismaFixture(prisma: PrismaClient): Promise<PrismaFixture> {
  const suffix = randomUUID();
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const providerId = randomUUID();
  const membershipId = randomUUID();
  const organizationSlug = `b1a-${suffix}`;
  const subject = `subject-${suffix}`;
  const issuer = `https://idp-${suffix}.example`;
  const audience = `planloop-cloud-${suffix}`;

  await prisma.organization.create({ data: { id: organizationId, slug: organizationSlug, displayName: "B1a Integration Organization" } });
  await prisma.workspace.create({ data: { id: workspaceId, organizationId, slug: `workspace-${suffix}`, displayName: "B1a Integration Workspace" } });
  await prisma.user.create({ data: { id: userId, subjectHash: deriveSubjectHash(issuer, subject, TEST_SUBJECT_HASH_SECRET) } });
  await prisma.membership.create({ data: { id: membershipId, userId, workspaceId, role: "workspace_owner", status: MembershipStatus.ACTIVE } });
  await prisma.organizationIdentityProvider.create({ data: {
    id: providerId,
    organizationId,
    normalizedIssuer: issuer,
    canonicalAudience: audience,
    resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
    tenantClaimName: null,
    canonicalTenantClaimValue: null,
    jwksUri: `${issuer}/.well-known/jwks.json`,
    allowedAlgorithms: ["HS256"],
    authorizationEndpoint: `${issuer}/authorize`,
    tokenEndpoint: `${issuer}/token`,
    oauthClientId: `client-${suffix}`,
    oauthScopes: ["openid", "profile"],
    pkceMethod: "S256",
    redirectUri: "com.planloop.desktop://oauth/callback",
  } });

  return {
    organizationId,
    organizationSlug,
    workspaceId,
    userId,
    membershipId,
    subject,
    issuer,
    audience,
    providerId,
    identity: {
      subject,
      normalizedIssuer: issuer,
      organizationId,
      providerBindingId: providerId,
      tenantClaimValue: null,
      claims: {},
    },
  };
}

export async function cleanupPrismaFixture(prisma: PrismaClient, fixture: PrismaFixture): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.controlSession.updateMany({ where: { organizationId: fixture.organizationId, currentGoalRepoBindingId: { not: null } }, data: { currentGoalRepoBindingId: null, currentGoalRepoBindingOrganizationId: null, currentGoalRepoBindingWorkspaceId: null } });
    await tx.deviceRepositoryLocationRevision.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.deviceRepositoryLocation.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.repositoryAlias.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.goalRepoBinding.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.goalVersion.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.goal.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.authoritySnapshotNonce.deleteMany({ where: { device: { organizationId: fixture.organizationId } } });
    await tx.deviceEndpointRegistration.deleteMany({ where: { device: { organizationId: fixture.organizationId } } });
    await tx.enrollmentRequest.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.readonlyCapability.deleteMany({ where: { workspace: { organizationId: fixture.organizationId } } });
    await tx.controlSession.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.membershipRepositoryAssignment.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.logicalRepository.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.projectCard.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.project.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.auditEvent.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.deviceEnrollment.deleteMany({ where: { challenge: { organizationId: fixture.organizationId } } });
    await tx.heartbeat.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.enrollmentChallenge.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.device.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.membership.deleteMany({ where: { workspace: { organizationId: fixture.organizationId } } });
    await tx.invitation.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.organizationIdentityProvider.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.workspace.deleteMany({ where: { organizationId: fixture.organizationId } });
    await tx.user.deleteMany({ where: { id: fixture.userId } });
    await tx.organization.delete({ where: { id: fixture.organizationId } });
  });
}
