import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type {
  BindingV1,
  CapabilityPolicyRequestV2,
  ConnectionV1,
  ControlAuthoritySnapshotV2,
  InformationPolicyV1,
  ObservationFactV1,
  ObservationV1,
  PolicyV1,
  RealitySourceV1,
  ResourceV1,
  SourceFactCapabilityV1,
  SourceRecordV1,
} from "@planloop/shared-contracts";
import type { ControlPlaneStore } from "./controlPlaneService.js";
import { CloudDomainError } from "./errors.js";
import type { CloudSourcesRuntimeV1 } from "./sourcesService.js";
import {
  acceptSourceObservationV1,
  sourceAcceptanceAuthorityFingerprintV1,
  sourceObservationFactsDigestV1,
  type AcceptedSourceObservationWriteV1,
  type SourceObservationAcceptanceContextV1,
  type SourceObservationAcceptanceRequestV1,
  type SourceObservationAcceptanceResultV1,
  type SourceObservationAcceptanceStoreV1,
} from "./sourceObservationAcceptanceService.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

type SourcesDb = PrismaClient | Prisma.TransactionClient;

const SOURCE_CAPABILITY_ID = "EXTERNAL_MCP_CONNECTORS";

function domain(code: string, message: string, status: number): never {
  throw new CloudDomainError(code, message, status);
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort((left, right) => left.localeCompare(right));
}

async function readAcceptanceContext(
  db: SourcesDb,
  input: { workspaceId: string; bindingId: string },
): Promise<SourceObservationAcceptanceContextV1 | null> {
  const row = await db.realitySourceBinding.findFirst({
    where: { id: input.bindingId, workspaceId: input.workspaceId, revokedAt: null },
    include: {
      organization: { select: { id: true, active: true } },
      workspace: { select: { id: true, organizationId: true, active: true } },
      membership: { select: { id: true, status: true, workspaceId: true, user: { select: { active: true } } } },
      realitySource: {
        include: {
          connection: true,
          resource: true,
          factCapabilities: true,
        },
      },
      sourcePolicy: true,
      informationPolicy: true,
    },
  });
  if (!row) return null;

  if (
    row.organizationId !== row.organization.id
    || row.workspaceId !== row.workspace.id
    || row.workspace.organizationId !== row.organizationId
    || row.membership.workspaceId !== row.workspaceId
    || row.sourcePolicy.revision !== row.sourcePolicyRevision
    || row.informationPolicy.revision !== row.informationPolicyRevision
    || row.realitySource.organizationId !== row.organizationId
    || row.realitySource.workspaceId !== row.workspaceId
    || row.realitySource.connection.organizationId !== row.organizationId
    || row.realitySource.connection.workspaceId !== row.workspaceId
    || row.realitySource.resource.organizationId !== row.organizationId
    || row.realitySource.resource.workspaceId !== row.workspaceId
  ) {
    domain("SOURCE_BINDING_SCOPE_INVALID", "stored source authority crosses a workspace or revision boundary", 409);
  }

  const connection: ConnectionV1 = {
    version: 1,
    connectionId: row.realitySource.connection.id,
    workspaceId: row.realitySource.connection.workspaceId,
    provider: row.realitySource.connection.provider,
    externalIdentity: row.realitySource.connection.externalIdentity,
  };
  const resource: ResourceV1 = {
    version: 1,
    resourceId: row.realitySource.resource.id,
    connectionId: row.realitySource.resource.connectionId,
    externalResourceId: row.realitySource.resource.externalResourceId,
    resourceKind: row.realitySource.resource.resourceKind,
    displayName: row.realitySource.resource.displayName,
    informationClass: row.realitySource.resource.informationClass,
  };
  const realitySource: RealitySourceV1 = {
    version: 1,
    realitySourceId: row.realitySource.id,
    connectionId: row.realitySource.connectionId,
    resourceId: row.realitySource.resourceId,
    authorityReference: row.realitySource.authorityReference,
  };
  const factCapabilities: SourceFactCapabilityV1[] = row.realitySource.factCapabilities
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(capability => ({
      version: 1,
      sourceFactCapabilityId: capability.id,
      realitySourceId: capability.realitySourceId,
      factType: capability.factType,
      informationClass: capability.informationClass,
      allowedPurposes: sorted(capability.allowedPurposes),
      evidenceClass: capability.evidenceClass,
      derivationAllowed: capability.derivationAllowed,
    }));
  const binding: BindingV1 = {
    version: 1,
    bindingId: row.id,
    workspaceId: row.workspaceId,
    membershipId: row.membershipId,
    realitySourceId: row.realitySourceId,
    authorityReference: row.authorityReference,
    authorityRevision: row.authorityRevision,
  };
  const policy: PolicyV1 = {
    version: 1,
    policyId: row.sourcePolicy.id,
    workspaceId: row.sourcePolicy.workspaceId,
    allowedProviders: sorted(row.sourcePolicy.allowedProviders) as PolicyV1["allowedProviders"],
    allowedPurposes: sorted(row.sourcePolicy.allowedPurposes),
    maxObservationAgeMs: row.sourcePolicy.maxObservationAgeMs,
    expiresAt: row.sourcePolicy.expiresAt.toISOString(),
  };
  const informationPolicy: InformationPolicyV1 = {
    version: 1,
    informationPolicyId: row.informationPolicy.id,
    workspaceId: row.informationPolicy.workspaceId,
    allowedClasses: sorted(row.informationPolicy.allowedClasses) as InformationPolicyV1["allowedClasses"],
    allowedPurposes: sorted(row.informationPolicy.allowedPurposes),
    derivationAllowed: row.informationPolicy.derivationAllowed,
    expiresAt: row.informationPolicy.expiresAt.toISOString(),
  };
  const base = {
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    membershipActive: row.membership.status === "ACTIVE" && row.membership.user.active,
    workspaceActive: row.workspace.active,
    organizationActive: row.organization.active,
    producerIdentity: row.producerIdentity,
    connection,
    resource,
    realitySource,
    factCapabilities,
    binding,
    policy,
    informationPolicy,
    policyRevision: row.sourcePolicyRevision,
    informationPolicyRevision: row.informationPolicyRevision,
  };
  return {
    ...base,
    authorityFingerprint: sourceAcceptanceAuthorityFingerprintV1(base),
  };
}

function toObservation(row: {
  observationId: string;
  bindingId: string;
  realitySourceId: string;
  observedAt: Date;
  evidenceId: string;
  evidenceDigest: string;
  evidenceSourceRef: string;
  facts: Prisma.JsonValue;
}): ObservationV1 {
  if (!Array.isArray(row.facts)) domain("SOURCE_OBSERVATION_CORRUPT", "stored observation facts are invalid", 503);
  return {
    version: 1,
    observationId: row.observationId,
    bindingId: row.bindingId,
    realitySourceId: row.realitySourceId,
    observedAt: row.observedAt.toISOString(),
    evidence: {
      id: row.evidenceId,
      payloadDigest: row.evidenceDigest,
      observedAt: row.observedAt.toISOString(),
      sourceRef: row.evidenceSourceRef,
    },
    facts: row.facts as unknown as ObservationFactV1[],
  };
}

function toSourceRecord(binding: {
  workspaceId: string;
  membershipId: string;
  authorityReference: string;
  authorityRevision: number;
  sourcePolicyRevision: number;
  informationPolicyRevision: number;
  organization: { active: boolean };
  workspace: { active: boolean };
  membership: { status: string; user: { active: boolean } };
  realitySource: {
    id: string;
    connectionId: string;
    resourceId: string;
    authorityReference: string;
    connection: { id: string; workspaceId: string; provider: string; externalIdentity: string };
    resource: { id: string; connectionId: string; externalResourceId: string; resourceKind: string; displayName: string; informationClass: string };
    factCapabilities: Array<{ id: string; realitySourceId: string; factType: string; informationClass: string; allowedPurposes: string[]; evidenceClass: string; derivationAllowed: boolean }>;
  };
  sourcePolicy: { id: string; workspaceId: string; allowedProviders: string[]; allowedPurposes: string[]; maxObservationAgeMs: number; expiresAt: Date };
  informationPolicy: { id: string; workspaceId: string; allowedClasses: string[]; allowedPurposes: string[]; derivationAllowed: boolean; expiresAt: Date };
  observations: Array<{
    observationId: string; bindingId: string; realitySourceId: string; observedAt: Date;
    evidenceId: string; evidenceDigest: string; evidenceSourceRef: string; facts: Prisma.JsonValue;
  }>;
}): SourceRecordV1 | null {
  const latest = binding.observations[0];
  if (!latest) return null;
  const source = binding.realitySource;
  return {
    connection: {
      version: 1,
      connectionId: source.connection.id,
      workspaceId: source.connection.workspaceId,
      provider: source.connection.provider as ConnectionV1["provider"],
      externalIdentity: source.connection.externalIdentity,
    },
    resource: {
      version: 1,
      resourceId: source.resource.id,
      connectionId: source.resource.connectionId,
      externalResourceId: source.resource.externalResourceId,
      resourceKind: source.resource.resourceKind,
      displayName: source.resource.displayName,
      informationClass: source.resource.informationClass as ResourceV1["informationClass"],
    },
    realitySource: {
      version: 1,
      realitySourceId: source.id,
      connectionId: source.connectionId,
      resourceId: source.resourceId,
      authorityReference: source.authorityReference,
    },
    factCapabilities: source.factCapabilities
      .map(item => ({
        version: 1 as const,
        sourceFactCapabilityId: item.id,
        realitySourceId: item.realitySourceId,
        factType: item.factType,
        informationClass: item.informationClass as SourceFactCapabilityV1["informationClass"],
        allowedPurposes: sorted(item.allowedPurposes),
        evidenceClass: item.evidenceClass,
        derivationAllowed: item.derivationAllowed,
      })),
    binding: {
      version: 1,
      bindingId: (latest as { bindingId: string }).bindingId,
      workspaceId: binding.workspaceId,
      membershipId: binding.membershipId,
      realitySourceId: source.id,
      authorityReference: binding.authorityReference,
      authorityRevision: binding.authorityRevision,
    },
    observation: toObservation(latest),
    policy: {
      version: 1,
      policyId: binding.sourcePolicy.id,
      workspaceId: binding.sourcePolicy.workspaceId,
      allowedProviders: sorted(binding.sourcePolicy.allowedProviders) as PolicyV1["allowedProviders"],
      allowedPurposes: sorted(binding.sourcePolicy.allowedPurposes),
      maxObservationAgeMs: binding.sourcePolicy.maxObservationAgeMs,
      expiresAt: binding.sourcePolicy.expiresAt.toISOString(),
    },
    informationPolicy: {
      version: 1,
      informationPolicyId: binding.informationPolicy.id,
      workspaceId: binding.informationPolicy.workspaceId,
      allowedClasses: sorted(binding.informationPolicy.allowedClasses) as InformationPolicyV1["allowedClasses"],
      allowedPurposes: sorted(binding.informationPolicy.allowedPurposes),
      derivationAllowed: binding.informationPolicy.derivationAllowed,
      expiresAt: binding.informationPolicy.expiresAt.toISOString(),
    },
  };
}

function observationMatchesWrite(
  existing: {
    producerIdentity: string;
    sourceRevision: string;
    contentDigest: string;
    policyRevision: number;
    informationPolicyRevision: number;
    observedAt: Date;
    evidenceId: string;
    evidenceDigest: string;
    evidenceSourceRef: string;
  },
  input: AcceptedSourceObservationWriteV1,
): boolean {
  const observation = input.observation;
  return existing.producerIdentity === input.producerIdentity
    && existing.sourceRevision === input.sourceRevision
    && existing.contentDigest === input.contentDigest
    && existing.policyRevision === input.policyRevision
    && existing.informationPolicyRevision === input.informationPolicyRevision
    && existing.observedAt.getTime() === Date.parse(observation.observedAt)
    && existing.evidenceId === observation.evidence.id
    && existing.evidenceDigest === observation.evidence.payloadDigest
    && existing.evidenceSourceRef === observation.evidence.sourceRef
    && sourceObservationFactsDigestV1(observation.facts) === input.contentDigest;
}

/** Cloud-owned, append-only persistence and current-source projection runtime. */
export class PrismaSourcesRuntimeV1 implements CloudSourcesRuntimeV1, SourceObservationAcceptanceStoreV1 {
  readonly store: SourceObservationAcceptanceStoreV1;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly controlPlaneStore: Pick<ControlPlaneStore, "getSession" | "readCapabilityPolicyV2ForSession">,
    private readonly now: () => number = Date.now,
  ) {
    this.store = this;
  }

  async resolveAuthority(
    identity: ValidatedCloudIdentity,
    input: { workspaceId: string; membershipId: string; userId: string; sessionId: string },
  ): Promise<{ capabilityRequest: CapabilityPolicyRequestV2; authoritySnapshot: ControlAuthoritySnapshotV2 }> {
    const session = await this.controlPlaneStore.getSession(input.sessionId);
    if (
      !session
      || session.status !== "ACTIVE"
      || !session.createdByUserId
      || session.createdByUserId !== input.userId
      || session.organizationId !== identity.organizationId
      || session.workspaceId !== input.workspaceId
      || session.membershipId !== input.membershipId
      || !session.repositoryId
      || !session.activeGoalRef
    ) {
      domain("SOURCE_SESSION_AUTHORITY_INVALID", "an active session owned by this workspace member is required", 403);
    }
    const readPolicy = this.controlPlaneStore.readCapabilityPolicyV2ForSession;
    if (!readPolicy) domain("SOURCE_ACCESS_NOT_AUTHORIZED", "current capability authority is unavailable", 403);
    const capabilityRequest: CapabilityPolicyRequestV2 = {
      capabilityId: SOURCE_CAPABILITY_ID,
      workspaceId: session.workspaceId,
      sessionId: session.id,
      deviceId: session.deviceId,
      repositoryId: session.repositoryId,
      goalRef: session.activeGoalRef,
      authorityRevision: session.authorityRevision,
    };
    const authoritySnapshot = await readPolicy.call(this.controlPlaneStore, session.id, this.now());
    return { capabilityRequest, authoritySnapshot };
  }

  async listForMembership(input: { workspaceId: string; membershipId: string }): Promise<readonly SourceRecordV1[]> {
    const now = new Date(this.now());
    const bindings = await this.prisma.realitySourceBinding.findMany({
      where: {
        workspaceId: input.workspaceId,
        membershipId: input.membershipId,
        revokedAt: null,
        membership: { status: "ACTIVE", user: { active: true } },
        workspace: { active: true, organization: { active: true } },
        sourcePolicy: { expiresAt: { gt: now } },
        informationPolicy: { expiresAt: { gt: now } },
      },
      include: {
        organization: { select: { active: true } },
        workspace: { select: { active: true } },
        membership: { select: { status: true, user: { select: { active: true } } } },
        realitySource: {
          include: {
            connection: true,
            resource: true,
            factCapabilities: { orderBy: { id: "asc" } },
          },
        },
        sourcePolicy: true,
        informationPolicy: true,
        observations: { orderBy: [{ acceptedAt: "desc" }, { id: "desc" }], take: 1 },
      },
    });
    const records: SourceRecordV1[] = [];
    for (const binding of bindings) {
      if (
        !binding.organization.active
        || !binding.workspace.active
        || binding.membership.status !== "ACTIVE"
        || !binding.membership.user.active
        || binding.sourcePolicy.revision !== binding.sourcePolicyRevision
        || binding.informationPolicy.revision !== binding.informationPolicyRevision
      ) continue;
      const sourceRecord = toSourceRecord(binding);
      if (sourceRecord) records.push(sourceRecord);
    }
    return records;
  }

  async loadContext(input: { workspaceId: string; bindingId: string }): Promise<SourceObservationAcceptanceContextV1 | null> {
    return readAcceptanceContext(this.prisma, input);
  }

  /** Resolve the workspace from the canonical binding before loading producer context. */
  async loadProducerContext(bindingId: string): Promise<SourceObservationAcceptanceContextV1 | null> {
    const binding = await this.prisma.realitySourceBinding.findUnique({
      where: { id: bindingId },
      select: { workspaceId: true },
    });
    if (!binding) return null;
    return readAcceptanceContext(this.prisma, { workspaceId: binding.workspaceId, bindingId });
  }

  async appendObservation(input: AcceptedSourceObservationWriteV1): Promise<{ acceptedAt: string; duplicate: boolean }> {
    const identity = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      bindingId: input.bindingId,
      producerIdentity: input.producerIdentity,
      observationId: input.observation.observationId,
    };
    try {
      return await this.prisma.$transaction(async tx => {
        const current = await readAcceptanceContext(tx, { workspaceId: input.workspaceId, bindingId: input.bindingId });
        if (!current) domain("SOURCE_BINDING_NOT_FOUND", "active source binding was not found", 404);
        if (
          !current.membershipActive
          || !current.workspaceActive
          || !current.organizationActive
          || current.organizationId !== input.organizationId
          || current.producerIdentity !== input.producerIdentity
          || current.policyRevision !== input.policyRevision
          || current.informationPolicyRevision !== input.informationPolicyRevision
          || current.authorityFingerprint !== input.authorityFingerprint
          || current.policy.expiresAt <= new Date(this.now()).toISOString()
          || current.informationPolicy.expiresAt <= new Date(this.now()).toISOString()
        ) {
          domain("SOURCE_AUTHORITY_CHANGED", "source binding or policy changed before persistence", 409);
        }

        const existing = await tx.realityObservation.findUnique({
          where: {
            organizationId_workspaceId_bindingId_producerIdentity_observationId: identity,
          },
        });
        if (existing) {
          if (!observationMatchesWrite(existing, input)) {
            domain("SOURCE_OBSERVATION_IDENTITY_CONFLICT", "observation identity already exists with different content", 409);
          }
          return { acceptedAt: existing.acceptedAt.toISOString(), duplicate: true };
        }

        const created = await tx.realityObservation.create({
          data: {
            id: randomUUID(),
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            realitySourceId: input.observation.realitySourceId,
            bindingId: input.bindingId,
            producerIdentity: input.producerIdentity,
            observationId: input.observation.observationId,
            sourceRevision: input.sourceRevision,
            contentDigest: input.contentDigest,
            policyRevision: input.policyRevision,
            informationPolicyRevision: input.informationPolicyRevision,
            observedAt: new Date(input.observation.observedAt),
            evidenceId: input.observation.evidence.id,
            evidenceDigest: input.observation.evidence.payloadDigest.toLowerCase(),
            evidenceSourceRef: input.observation.evidence.sourceRef,
            facts: input.observation.facts as unknown as Prisma.InputJsonValue,
          },
          select: { acceptedAt: true },
        });
        return { acceptedAt: created.acceptedAt.toISOString(), duplicate: false };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      if ((error as { code?: unknown })?.code === "P2002") {
        const existing = await this.prisma.realityObservation.findUnique({
          where: { organizationId_workspaceId_bindingId_producerIdentity_observationId: identity },
        });
        if (existing && observationMatchesWrite(existing, input)) {
          return { acceptedAt: existing.acceptedAt.toISOString(), duplicate: true };
        }
        if (existing) domain("SOURCE_OBSERVATION_IDENTITY_CONFLICT", "observation identity already exists with different content", 409);
      }
      throw error;
    }
  }

  acceptObservation(input: SourceObservationAcceptanceRequestV1): Promise<SourceObservationAcceptanceResultV1> {
    return acceptSourceObservationV1({ store: this, now: this.now }, input);
  }
}
