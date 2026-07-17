import { PrismaClient, MembershipStatus } from "@prisma/client";
import { deriveSubjectHash } from "../subjectIdentity.js";
import type { ValidatedCloudIdentity } from "../providerBinding.js";

export interface MembershipResolution {
  membershipActive: boolean;
  role: string;
  userId?: string | null;
}

export class PrismaMembershipStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly subjectHashSecret: string,
  ) {}

  async resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<MembershipResolution> {
    const subjectHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);
    const user = await this.prisma.user.findUnique({ where: { subjectHash } });
    if (!user) return { membershipActive: false, role: "", userId: null };

    const membership = await this.prisma.membership.findFirst({
      where: {
        userId: user.id,
        workspaceId,
        status: MembershipStatus.ACTIVE,
        workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } },
      },
      select: { id: true, role: true, userId: true },
    });
    if (!membership) return { membershipActive: false, role: "", userId: user.id };
    return { membershipActive: true, role: membership.role, userId: membership.userId };
  }
}
