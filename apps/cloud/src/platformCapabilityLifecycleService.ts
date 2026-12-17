import { createHash } from "node:crypto";
import {
  canonicalContractBytes,
  evaluateCapabilityPublicationReadinessV1,
  hasMappedCapabilityRuntimeV1,
  isCapabilitySelectableV1,
  parseGoalContractPayloadByVersion,
  parseCapabilityLifecycleGraphV1,
  parseCapabilityLifecycleRecordV1,
  parseCapabilityRuntimeEvidenceReadbackV1,
  parseRuntimeDeploymentIdentityV1,
  createDeploymentIdentityV1,
  deploymentIdentityV1Digest,
  deploymentTargetForCapabilityRuntimeV1,
  createRuntimeDeploymentIdentityV1,
  readGoalExecutableVerifierBindingsV1,
  type DeploymentTargetBindingsV1,
  type CapabilityLifecycleGraphV1,
  type CapabilityLifecycleRecordV1,
  type CapabilityPublicationReadinessV1,
  type CapabilityRuntimeEvidenceReadbackV1,
  type DeploymentIdentityV1,
} from "@planloop/shared-contracts";
import { PlatformCapabilityLifecycleStatus, Prisma, PrismaClient } from "@prisma/client";
import { canonicalJson } from "@planloop/shared-contracts";
import {
  acceptedCandidateReviewEvidenceSetDigestV1,
  matchesAcceptedCandidateVerifierEvidenceDigestV1,
  readAcceptedCandidateEscrowAuthority,
} from "./acceptedCandidateEscrowAuthorityService.js";
import { materializeEngineeringExecutionPmAcceptanceV2Evidence } from "./engineeringExecutionPmAcceptanceService.js";
import type { ApprovedDeploymentIdentityStore } from "./approvedDeploymentIdentityService.js";
import { readDeploymentCustody, type DeploymentCustodyStore } from "./deploymentCustodyService.js";
import {
  isCloudRuntimeDeploymentEnvironmentName,
  isPlanLoopCloudRuntimeDeploymentIdentity,
  PLANLOOP_CLOUD_RUNTIME_ID,
} from "./runtimeDeploymentIdentity.js";
import { CloudDomainError } from "./errors.js";
import { readExternalDurableEscrowAdmission } from "./externalDurableEscrowAdmissionService.js";
import { RailwayDeploymentIdentityResolutionError, type CurrentDeploymentIdentityLookup } from "./railwayDeploymentIdentityResolver.js";

const CLOUD_RUNTIME_SERVICE = PLANLOOP_CLOUD_RUNTIME_ID;
const CAPABILITY_EVIDENCE_TTL_MS = 5 * 60_000;
const DIGEST = /^[a-f0-9]{64}$/iu;

export interface PlatformCapabilityRuntimeEvidenceSources {
  /** Captured by the Cloud process from its immutable Railway runtime environment. */
  runtimeDeploymentIdentity: unknown;
  /** Explicit and distinct Cloud / Native MCP production Railway bindings. */
  deploymentTargetBindings?: DeploymentTargetBindingsV1;
  /** Organization owning the deployment custody source; defaults to request scope when refreshing. */
  deploymentCustodyOrganizationId?: string;
  /** Live read-only Railway query; absent configuration keeps all targets UNPROVEN. */
  resolveCurrentDeploymentIdentity?: CurrentDeploymentIdentityLookup;
  /** Existing append-only, human-approved production identity source. */
  approvedDeploymentIdentity: ApprovedDeploymentIdentityStore;
  /** Existing deployment-owned append-only provenance source. */
  deploymentCustody: DeploymentCustodyStore;
}

export interface RefreshCapabilityRuntimeEvidenceInput {
  organizationId: string;
  workspaceId: string;
  capabilityId: string;
  jobId: string;
  executionRunId: string;
  runtimeId?: string;
  now?: number;
}

export interface PlatformCapabilityDraftV1 {
  capabilityId: string;
  parentCapabilityId: string | null;
  categoryId: string;
  displayName: string;
  summary: string;
  supportedRuntimeIds: readonly string[];
  integrations: readonly {
    runtimeId: string;
    sourceCommit: string;
    integrationDigest: string;
  }[];
}

export interface CapabilityCatalogEntryV1 {
  capability: CapabilityLifecycleRecordV1;
  selectable: boolean;
  publicationReadiness: CapabilityPublicationReadinessV1;
}

type CapabilityTransaction = Prisma.TransactionClient;

interface CapabilityRow {
  capabilityId: string;
  parentCapabilityId: string | null;
  categoryId: string;
  displayName: string;
  summary: string;
  status: PlatformCapabilityLifecycleStatus;
  revision: number;
  publicationRevision: number;
  supportedRuntimeIds: Prisma.JsonValue;
  integrations: Prisma.JsonValue;
  publication: Prisma.JsonValue | null;
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function digestBytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function parseJsonArray(value: Prisma.JsonValue, name: string): unknown[] {
  if (!Array.isArray(value)) throw new CloudDomainError("CAPABILITY_CATALOG_CORRUPT", `${name} is not an array`, 500);
  return value;
}

function recordFromRow(row: CapabilityRow): CapabilityLifecycleRecordV1 {
  try {
    return parseCapabilityLifecycleRecordV1({
      contractVersion: 1,
      capabilityId: row.capabilityId,
      parentCapabilityId: row.parentCapabilityId,
      categoryId: row.categoryId,
      displayName: row.displayName,
      summary: row.summary,
      status: row.status,
      revision: row.revision,
      supportedRuntimeIds: parseJsonArray(row.supportedRuntimeIds, "supportedRuntimeIds"),
      integrations: parseJsonArray(row.integrations, "integrations"),
      publication: row.publication,
    });
  } catch (error) {
    throw new CloudDomainError("CAPABILITY_CATALOG_CORRUPT", error instanceof Error ? error.message : "capability record is invalid", 500);
  }
}

function jsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function mapCapabilityStatus(record: CapabilityLifecycleRecordV1): PlatformCapabilityLifecycleStatus {
  return record.status as PlatformCapabilityLifecycleStatus;
}

function activeReadbacks(rows: readonly {
  capabilityId: string;
  runtimeId: string;
  recordDigest: string;
  readAt: Date;
  validUntil: Date;
  readback: Prisma.JsonValue;
}[], capability: CapabilityLifecycleRecordV1, now: number, runtimeIdentityDigests: ReadonlyMap<string, string>): CapabilityRuntimeEvidenceReadbackV1[] {
  const latestByRuntime = new Map<string, number>();
  const parsed: Array<{ readback: CapabilityRuntimeEvidenceReadbackV1; readAt: number; recordDigest: string }> = [];
  for (const row of rows) {
    if (row.capabilityId !== capability.capabilityId || !capability.supportedRuntimeIds.includes(row.runtimeId)) continue;
    if (row.readAt.getTime() > now || row.validUntil.getTime() <= now) continue;
    try {
      const readback = parseCapabilityRuntimeEvidenceReadbackV1(row.readback);
      const readAt = Date.parse(readback.readAt);
      const validUntil = Date.parse(readback.validUntil);
      if (
        readback.capabilityId !== row.capabilityId
        || readback.runtimeId !== row.runtimeId
        || !runtimeIdentityDigests.has(row.runtimeId)
        || readback.deployment.identityDigest !== runtimeIdentityDigests.get(row.runtimeId)
        || readback.deployment.approvedIdentityDigest !== runtimeIdentityDigests.get(row.runtimeId)
        || readAt !== row.readAt.getTime()
        || validUntil !== row.validUntil.getTime()
        || readback.deployment.target !== deploymentTargetForCapabilityRuntimeV1(row.runtimeId)
        || digest(readback) !== row.recordDigest
      ) continue;
      const previous = latestByRuntime.get(row.runtimeId);
      if (previous === undefined || readAt > previous) latestByRuntime.set(row.runtimeId, readAt);
      parsed.push({ readback, readAt, recordDigest: row.recordDigest });
    } catch {
      // Invalid or non-authoritative database rows cannot satisfy readiness.
    }
  }
  return parsed
    .filter(item => item.readAt === latestByRuntime.get(item.readback.runtimeId))
    .sort((left, right) => left.readback.runtimeId.localeCompare(right.readback.runtimeId) || left.recordDigest.localeCompare(right.recordDigest))
    .map(item => item.readback);
}

function evidenceCapableRecord(record: CapabilityLifecycleRecordV1): CapabilityLifecycleRecordV1 {
  return {
    ...record,
    status: "INTEGRATION_IN_PROGRESS",
    publication: null,
  };
}

function evidenceError(code: string, message: string): never {
  throw new CloudDomainError(code, message, 409);
}

function evidenceRowsDigest(rows: readonly any[]): string {
  const entries = rows
    .slice()
    .sort((left, right) => String(left.id).localeCompare(String(right.id)))
    .map(row => [row.id, `${row.evidenceClass}:${String(row.payloadDigest).toLowerCase()}:${new Date(row.observedAt).toISOString()}:${new Date(row.freshnessExpiresAt).toISOString()}`] as const);
  return createHash("sha256").update(canonicalContractBytes("ENGINEERING_EXECUTION_PM_ACCEPTANCE_EVIDENCE_V1", entries)).digest("hex");
}

function verifierPolicyDigest(input: {
  goalVersionId: string;
  contractDigest: string;
  contract: unknown;
  obligationIds: readonly string[];
  verifierId: string;
  verifierVersion: string;
}): string {
  const bindings = readGoalExecutableVerifierBindingsV1(input.contract as Parameters<typeof readGoalExecutableVerifierBindingsV1>[0]);
  if (!bindings) evidenceError("CAPABILITY_VERIFIER_POLICY_MISSING", "the accepted GoalVersion has no executable verifier policy");
  const selected = bindings.bindings.filter(binding => input.obligationIds.includes(binding.obligationId));
  if (selected.length !== input.obligationIds.length || selected.some(binding =>
    binding.verification.verifierId !== input.verifierId || binding.verification.verifierVersion !== input.verifierVersion,
  )) {
    evidenceError("CAPABILITY_VERIFIER_POLICY_MISMATCH", "the persisted verification does not match its GoalVersion verifier policy");
  }
  return digest({
    goalVersionId: input.goalVersionId,
    contractDigest: input.contractDigest.toLowerCase(),
    bindings: selected,
  });
}

export class PlatformCapabilityLifecycleService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly runtimeEvidenceSources?: PlatformCapabilityRuntimeEvidenceSources,
  ) {}

  private async currentRuntimeIdentityDigests(): Promise<ReadonlyMap<string, string>> {
    const digests = new Map<string, string>();
    const sources = this.runtimeEvidenceSources;
    const bindings = sources?.deploymentTargetBindings;
    const organizationId = sources?.deploymentCustodyOrganizationId;
    if (!sources || !bindings || !organizationId || !sources.deploymentCustody.readLatestTarget) return digests;

    for (const target of ["CLOUD", "NATIVE_MCP"] as const) {
      const binding = bindings[target];
      const latest = await sources.deploymentCustody.readLatestTarget({ organizationId, target, serviceId: binding.serviceId });
      if (!latest?.targetIdentity || !latest.trustEvidence || !sources.resolveCurrentDeploymentIdentity) continue;
      let identityDigest: string;
      try {
        if (latest.targetIdentity.target !== target
          || deploymentIdentityV1Digest(createDeploymentIdentityV1(latest.targetIdentity, binding)) !== deploymentIdentityV1Digest(latest.targetIdentity)) continue;
        const liveRailwayIdentity = await sources.resolveCurrentDeploymentIdentity({
          binding,
          commitSha: latest.targetIdentity.commitSha,
          branch: binding.branch,
          sourceTree: latest.targetIdentity.sourceTree ?? "",
        });
        if (!liveRailwayIdentity || deploymentIdentityV1Digest(liveRailwayIdentity) !== deploymentIdentityV1Digest(latest.targetIdentity)) continue;
        if (target === "CLOUD") {
          const live = parseRuntimeDeploymentIdentityV1(sources.runtimeDeploymentIdentity, binding);
          if (live.status !== "PROVEN" || !live.identity
            || deploymentIdentityV1Digest({ ...live.identity, sourceTree: latest.targetIdentity.sourceTree })
              !== deploymentIdentityV1Digest(latest.targetIdentity)) continue;
        }
        identityDigest = deploymentIdentityV1Digest(latest.targetIdentity);
        for (const runtimeId of target === "CLOUD"
          ? [CLOUD_RUNTIME_SERVICE]
          : ["planloop-mcp", "planloop-cloud-native-mcp"]) {
          digests.set(runtimeId, identityDigest);
        }
      } catch {
        // Incomplete or mismatched runtime/custody metadata cannot satisfy readiness.
      }
    }
    return digests;
  }

  async readGraph(): Promise<CapabilityLifecycleGraphV1> {
    const rows = await this.prisma.platformCapability.findMany({
      orderBy: [{ categoryId: "asc" }, { displayName: "asc" }, { capabilityId: "asc" }],
    }) as CapabilityRow[];
    return this.graphFromRows(rows);
  }

  async readCatalog(now = Date.now()): Promise<readonly CapabilityCatalogEntryV1[]> {
    return (await this.readCatalogGraph(now)).entries;
  }

  async readCatalogGraph(now = Date.now()): Promise<{
    graph: CapabilityLifecycleGraphV1;
    entries: readonly CapabilityCatalogEntryV1[];
  }> {
    const rows = await this.prisma.platformCapability.findMany({
      include: { runtimeEvidence: { where: { validUntil: { gt: new Date(now) }, readAt: { lte: new Date(now) } } } },
      orderBy: [{ categoryId: "asc" }, { displayName: "asc" }, { capabilityId: "asc" }],
    });
    const graph = this.graphFromRows(rows as CapabilityRow[]);
    const runtimeIdentityDigests = await this.currentRuntimeIdentityDigests();
    const entries = rows.map(row => {
      const capability = recordFromRow(row as CapabilityRow);
      const runtimeReadbacks = activeReadbacks(row.runtimeEvidence, capability, now, runtimeIdentityDigests);
      const evidenceReadiness = evaluateCapabilityPublicationReadinessV1({
        capability: evidenceCapableRecord(capability),
        runtimeReadbacks,
        now,
      });
      const selectable = isCapabilitySelectableV1({ capability, runtimeReadbacks, now });
      return {
        capability,
        selectable,
        publicationReadiness: evidenceReadiness,
      };
    });
    return { graph, entries };
  }

  async upsertCandidate(input: {
    draft: PlatformCapabilityDraftV1;
    expectedRevision: number;
    actorUserId: string;
  }): Promise<CapabilityLifecycleRecordV1> {
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
      throw new CloudDomainError("CAPABILITY_REVISION_INVALID", "expected capability revision is invalid", 400);
    }
    const candidate = parseCapabilityLifecycleRecordV1({
      contractVersion: 1,
      ...input.draft,
      status: input.draft.integrations.length > 0 ? "INTEGRATION_IN_PROGRESS" : "CANDIDATE",
      revision: Math.max(1, input.expectedRevision + 1),
      publication: null,
    });
    if (candidate.status === "PUBLISHED" || candidate.status === "WITHDRAWN") {
      throw new CloudDomainError("CAPABILITY_STATUS_INVALID", "candidate status is derived from its integration references", 400);
    }

    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`platform-capability:${candidate.capabilityId}`}))`;
      const current = await tx.platformCapability.findUnique({ where: { capabilityId: candidate.capabilityId } });
      const currentRevision = current?.revision ?? 0;
      if (currentRevision !== input.expectedRevision) {
        throw new CloudDomainError("CAPABILITY_REVISION_CONFLICT", "capability catalog revision is stale", 409);
      }
      if (current?.status === PlatformCapabilityLifecycleStatus.RETIRED) {
        throw new CloudDomainError("CAPABILITY_RETIRED", "a retired capability cannot be changed or republished", 409);
      }
      if (current?.status === PlatformCapabilityLifecycleStatus.PUBLISHED) {
        throw new CloudDomainError("CAPABILITY_WITHDRAWAL_REQUIRED", "withdraw the published capability before changing its integration", 409);
      }
      const revision = currentRevision + 1;
      const data = {
        parentCapabilityId: candidate.parentCapabilityId,
        categoryId: candidate.categoryId,
        displayName: candidate.displayName,
        summary: candidate.summary,
        status: mapCapabilityStatus(candidate),
        revision,
        supportedRuntimeIds: jsonInput(candidate.supportedRuntimeIds),
        integrations: jsonInput(candidate.integrations),
        publicationRevision: current?.publicationRevision ?? 0,
        publication: Prisma.DbNull,
      };
      const row = current
        ? await tx.platformCapability.update({ where: { id: current.id }, data })
        : await tx.platformCapability.create({ data: { capabilityId: candidate.capabilityId, ...data } });
      const graphRows = await tx.platformCapability.findMany({
        orderBy: [{ categoryId: "asc" }, { displayName: "asc" }, { capabilityId: "asc" }],
      }) as CapabilityRow[];
      const graph = this.graphFromRows(graphRows);
      const saved = graph.capabilities.find(item => item.capabilityId === candidate.capabilityId);
      if (!saved) throw new CloudDomainError("CAPABILITY_CATALOG_WRITE_FAILED", "capability candidate was not persisted", 500);
      await this.writeAudit(tx, {
        actorUserId: input.actorUserId,
        capabilityId: saved.capabilityId,
        action: current ? "CAPABILITY_INTEGRATION_UPDATED" : "CAPABILITY_CANDIDATE_CREATED",
        revision,
        metadata: { previousRevision: currentRevision, nextRevision: revision, status: saved.status },
      });
      return saved;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async readPublicationReadiness(capabilityId: string, now = Date.now()): Promise<CapabilityPublicationReadinessV1> {
    const row = await this.prisma.platformCapability.findUnique({
      where: { capabilityId },
      include: { runtimeEvidence: { where: { validUntil: { gt: new Date(now) }, readAt: { lte: new Date(now) } } } },
    });
    if (!row) throw new CloudDomainError("CAPABILITY_NOT_FOUND", "capability does not exist", 404);
    const capability = recordFromRow(row as CapabilityRow);
    const runtimeIdentityDigests = await this.currentRuntimeIdentityDigests();
    return evaluateCapabilityPublicationReadinessV1({
      capability,
      runtimeReadbacks: activeReadbacks(row.runtimeEvidence, capability, now, runtimeIdentityDigests),
      now,
    });
  }

  async publish(input: {
    capabilityId: string;
    expectedRevision: number;
    actorUserId: string;
    now?: number;
  }): Promise<{ capability: CapabilityLifecycleRecordV1 | null; readiness: CapabilityPublicationReadinessV1 }> {
    const now = input.now ?? Date.now();
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new CloudDomainError("CAPABILITY_REVISION_INVALID", "expected capability revision is invalid", 400);
    }
    const runtimeIdentityDigests = await this.currentRuntimeIdentityDigests();
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`platform-capability:${input.capabilityId}`}))`;
      const row = await tx.platformCapability.findUnique({
        where: { capabilityId: input.capabilityId },
        include: { runtimeEvidence: { where: { validUntil: { gt: new Date(now) }, readAt: { lte: new Date(now) } } } },
      });
      if (!row) throw new CloudDomainError("CAPABILITY_NOT_FOUND", "capability does not exist", 404);
      const capability = recordFromRow(row as CapabilityRow);
      if (row.revision !== input.expectedRevision) throw new CloudDomainError("CAPABILITY_REVISION_CONFLICT", "capability catalog revision is stale", 409);
      if (capability.status === "PUBLISHED" || capability.status === "WITHDRAWN" || capability.status === "RETIRED") {
        throw new CloudDomainError("CAPABILITY_STATUS_INVALID", "capability cannot be published from its current state", 409);
      }
      const runtimeReadbacks = activeReadbacks(row.runtimeEvidence, capability, now, runtimeIdentityDigests);
      const readiness = evaluateCapabilityPublicationReadinessV1({ capability, runtimeReadbacks, now });
      if (!readiness.canPublish || !readiness.evidenceDigest) return { capability: null, readiness };
      const publishedAt = new Date(now).toISOString();
      const publicationRevision = row.publicationRevision + 1;
      const publication = {
        publicationRevision,
        sourceRevision: row.revision,
        publishedAt,
        publishedByPlatformOwnerId: input.actorUserId,
        evidenceDigest: readiness.evidenceDigest,
      };
      const nextRevision = row.revision + 1;
      const updated = await tx.platformCapability.update({
        where: { id: row.id },
        data: {
          status: PlatformCapabilityLifecycleStatus.PUBLISHED,
          revision: nextRevision,
          publicationRevision,
          publication: jsonInput(publication),
        },
      });
      await this.writeAudit(tx, {
        actorUserId: input.actorUserId,
        capabilityId: capability.capabilityId,
        action: "CAPABILITY_PUBLISHED",
        revision: nextRevision,
        metadata: { previousRevision: row.revision, nextRevision, publicationRevision, evidenceDigest: readiness.evidenceDigest },
      });
      return { capability: recordFromRow(updated as CapabilityRow), readiness };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async withdraw(input: {
    capabilityId: string;
    expectedRevision: number;
    actorUserId: string;
  }): Promise<CapabilityLifecycleRecordV1> {
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new CloudDomainError("CAPABILITY_REVISION_INVALID", "expected capability revision is invalid", 400);
    }
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`platform-capability:${input.capabilityId}`}))`;
      const row = await tx.platformCapability.findUnique({ where: { capabilityId: input.capabilityId } });
      if (!row) throw new CloudDomainError("CAPABILITY_NOT_FOUND", "capability does not exist", 404);
      if (row.revision !== input.expectedRevision) throw new CloudDomainError("CAPABILITY_REVISION_CONFLICT", "capability catalog revision is stale", 409);
      if (row.status !== PlatformCapabilityLifecycleStatus.PUBLISHED) {
        throw new CloudDomainError("CAPABILITY_NOT_PUBLISHED", "only a published capability can be withdrawn", 409);
      }
      const nextRevision = row.revision + 1;
      const updated = await tx.platformCapability.update({
        where: { id: row.id },
        data: { status: PlatformCapabilityLifecycleStatus.WITHDRAWN, revision: nextRevision, publication: Prisma.DbNull },
      });
      await this.writeAudit(tx, {
        actorUserId: input.actorUserId,
        capabilityId: row.capabilityId,
        action: "CAPABILITY_WITHDRAWN",
        revision: nextRevision,
        metadata: { previousRevision: row.revision, nextRevision, publicationRevision: row.publicationRevision },
      });
      return recordFromRow(updated as CapabilityRow);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async retire(input: {
    capabilityId: string;
    expectedRevision: number;
    actorUserId: string;
  }): Promise<CapabilityLifecycleRecordV1> {
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new CloudDomainError("CAPABILITY_REVISION_INVALID", "expected capability revision is invalid", 400);
    }
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`platform-capability:${input.capabilityId}`}))`;
      const row = await tx.platformCapability.findUnique({ where: { capabilityId: input.capabilityId } });
      if (!row) throw new CloudDomainError("CAPABILITY_NOT_FOUND", "capability does not exist", 404);
      if (row.revision !== input.expectedRevision) throw new CloudDomainError("CAPABILITY_REVISION_CONFLICT", "capability catalog revision is stale", 409);
      if (row.status === PlatformCapabilityLifecycleStatus.RETIRED) {
        throw new CloudDomainError("CAPABILITY_ALREADY_RETIRED", "capability is already retired", 409);
      }
      const previousStatus = row.status;
      const nextRevision = row.revision + 1;
      const updated = await tx.platformCapability.update({
        where: { id: row.id },
        data: { status: PlatformCapabilityLifecycleStatus.RETIRED, revision: nextRevision, publication: Prisma.DbNull },
      });
      await this.writeAudit(tx, {
        actorUserId: input.actorUserId,
        capabilityId: row.capabilityId,
        action: "CAPABILITY_RETIRED",
        revision: nextRevision,
        metadata: { previousRevision: row.revision, nextRevision, previousStatus },
      });
      return recordFromRow(updated as CapabilityRow);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  /**
   * Build evidence from existing Cloud authority stores. Request values select
   * records only; none of the deployment, artifact, verifier, or digest fields
   * are accepted from the request.
   */
  async refreshRuntimeEvidenceFromTrustedSources(input: RefreshCapabilityRuntimeEvidenceInput): Promise<{ capabilityId: string; runtimeId: string; recordDigest: string }> {
    const now = input.now ?? Date.now();
    if (!Number.isFinite(now)) throw new CloudDomainError("CAPABILITY_EVIDENCE_INVALID", "evidence refresh time is invalid", 400);
    if (!this.runtimeEvidenceSources) throw new CloudDomainError("CAPABILITY_EVIDENCE_SOURCE_NOT_CONFIGURED", "trusted runtime evidence sources are not configured", 503);

    const row = await this.prisma.platformCapability.findUnique({ where: { capabilityId: input.capabilityId } });
    if (!row) throw new CloudDomainError("CAPABILITY_NOT_FOUND", "capability does not exist", 404);
    const capability = recordFromRow(row as CapabilityRow);
    const runtimeId = input.runtimeId ?? CLOUD_RUNTIME_SERVICE;
    const target = deploymentTargetForCapabilityRuntimeV1(runtimeId);
    if (!target) evidenceError("CAPABILITY_RUNTIME_TARGET_UNSUPPORTED", "the capability runtime has no trusted production deployment target");
    const binding = this.runtimeEvidenceSources.deploymentTargetBindings?.[target];
    if (!binding || !this.runtimeEvidenceSources.deploymentCustody.readLatestTarget) {
      evidenceError("CAPABILITY_RUNTIME_DEPLOYMENT_UNPROVEN", "target-specific deployment binding or custody readback is unavailable");
    }
    const latestCustody = await this.runtimeEvidenceSources.deploymentCustody.readLatestTarget({
      organizationId: input.organizationId,
      target,
      serviceId: binding.serviceId,
    });
    if (!latestCustody?.targetIdentity || !latestCustody.trustEvidence
      || latestCustody.targetIdentity.target !== target
      || !this.runtimeEvidenceSources.resolveCurrentDeploymentIdentity) {
      evidenceError("CAPABILITY_RUNTIME_DEPLOYMENT_UNPROVEN", "the latest target-specific deployment identity is not proven");
    }
    let targetIdentity: DeploymentIdentityV1;
    try {
      targetIdentity = createDeploymentIdentityV1(latestCustody.targetIdentity, binding);
    } catch {
      evidenceError("CAPABILITY_RUNTIME_DEPLOYMENT_IDENTITY_MISMATCH", "the latest custody identity does not match the configured production target");
    }
    let liveRailwayIdentity: DeploymentIdentityV1 | null;
    try {
      liveRailwayIdentity = await this.runtimeEvidenceSources.resolveCurrentDeploymentIdentity({
        binding,
        commitSha: targetIdentity.commitSha,
        branch: binding.branch,
        sourceTree: targetIdentity.sourceTree ?? "",
      });
    } catch (error) {
      if (error instanceof RailwayDeploymentIdentityResolutionError
        && (error.reason === "MISMATCH" || error.reason === "TARGET_NOT_CURRENT")) {
        evidenceError("CAPABILITY_RUNTIME_DEPLOYMENT_IDENTITY_MISMATCH", "the current Railway service identity does not match trusted custody");
      }
      throw new CloudDomainError("CAPABILITY_RUNTIME_DEPLOYMENT_UNPROVEN", "the current Railway deployment identity could not be read", 503);
    }
    if (!liveRailwayIdentity || deploymentIdentityV1Digest(liveRailwayIdentity) !== deploymentIdentityV1Digest(targetIdentity)) {
      evidenceError("CAPABILITY_RUNTIME_DEPLOYMENT_IDENTITY_MISMATCH", "the current Railway service identity no longer matches the latest trusted custody record");
    }
    const runtimeIdentity = createRuntimeDeploymentIdentityV1(target, targetIdentity, binding);
    if (runtimeIdentity.status !== "PROVEN" || !runtimeIdentity.identity) {
      evidenceError("CAPABILITY_RUNTIME_DEPLOYMENT_UNPROVEN", "the latest target-specific deployment identity is not proven");
    }
    if (target === "CLOUD") {
      let actualCloudRuntime: ReturnType<typeof parseRuntimeDeploymentIdentityV1>;
      try { actualCloudRuntime = parseRuntimeDeploymentIdentityV1(this.runtimeEvidenceSources.runtimeDeploymentIdentity, binding); }
      catch { evidenceError("CAPABILITY_RUNTIME_DEPLOYMENT_UNPROVEN", "the running Cloud deployment identity is invalid"); }
      if (actualCloudRuntime.status !== "PROVEN" || !actualCloudRuntime.identity
        || !isPlanLoopCloudRuntimeDeploymentIdentity(actualCloudRuntime.identity)
        || !isCloudRuntimeDeploymentEnvironmentName(actualCloudRuntime.identity.environmentName)
        || deploymentIdentityV1Digest({ ...actualCloudRuntime.identity, sourceTree: targetIdentity.sourceTree }) !== runtimeIdentity.identityDigest) {
        evidenceError("CAPABILITY_RUNTIME_DEPLOYMENT_IDENTITY_MISMATCH", "the running Cloud deployment does not match the latest verified Railway identity");
      }
    }
    if (!hasMappedCapabilityRuntimeV1(capability.capabilityId, runtimeId)) {
      evidenceError("CAPABILITY_RUNTIME_OPERATION_NOT_MAPPED", "the selected runtime does not implement an operation mapped to this capability");
    }
    const integration = capability.integrations.find(item => item.runtimeId === runtimeId);
    if (!capability.supportedRuntimeIds.includes(runtimeId) || !integration) {
      evidenceError("CAPABILITY_RUNTIME_NOT_DECLARED", "the current Cloud runtime is not declared for this capability");
    }
    if (integration.sourceCommit.toLowerCase() !== runtimeIdentity.identity.commitSha.toLowerCase()) {
      evidenceError("CAPABILITY_RUNTIME_SOURCE_MISMATCH", "the declared integration commit does not match the running Cloud build");
    }

    const approved = await this.runtimeEvidenceSources.approvedDeploymentIdentity.read(
      input.organizationId,
      input.workspaceId,
      target,
    );
    if (!approved || approved.status !== "APPROVED"
      || approved.target !== target
      || approved.identityDigest !== runtimeIdentity.identityDigest
      || deploymentIdentityV1Digest(approved.identity) !== approved.identityDigest) {
      evidenceError("CAPABILITY_DEPLOYMENT_NOT_APPROVED", "the running Cloud deployment does not match its separately approved deployment identity");
    }
    const custody = await readDeploymentCustody(this.runtimeEvidenceSources.deploymentCustody, {
      organizationId: input.organizationId,
      deploymentId: runtimeIdentity.identity.deploymentId,
      sourceCommit: runtimeIdentity.identity.commitSha,
    });
    if (!custody || !custody.targetIdentity || !custody.trustEvidence
      || custody.recordDigest !== approved.sourceCustodyRecordDigest
      || custody.recordDigest !== latestCustody.recordDigest
      || deploymentIdentityV1Digest(custody.targetIdentity) !== approved.identityDigest
      || custody.sourceCommit?.toLowerCase() !== runtimeIdentity.identity.commitSha.toLowerCase()
      || !approved.identity.sourceTree
      || custody.sourceTree?.toLowerCase() !== approved.identity.sourceTree.toLowerCase()
      || custody.environment !== runtimeIdentity.identity.environmentName
      || custody.service !== runtimeIdentity.identity.serviceName) {
      evidenceError("CAPABILITY_DEPLOYMENT_CUSTODY_UNPROVEN", "the approved deployment lacks matching target-bound OIDC, Railway, source commit, and source tree custody");
    }
    const sourceScope = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      jobId: input.jobId,
      executionRunId: input.executionRunId,
    };
    const accepted = await readAcceptedCandidateEscrowAuthority(this.prisma, sourceScope);
    if (!accepted) evidenceError("CAPABILITY_ACCEPTED_CANDIDATE_MISSING", "no accepted V2 candidate is stored for the selected execution run");
    const manifest = accepted.manifest;
    if (manifest.schemaVersion !== 2 || manifest.durableEscrowProven !== false
      || accepted.organizationId !== input.organizationId || accepted.workspaceId !== input.workspaceId
      || accepted.jobId !== input.jobId || accepted.executionRunId !== input.executionRunId) {
      evidenceError("CAPABILITY_ACCEPTED_CANDIDATE_SCOPE_MISMATCH", "the accepted candidate does not match the selected execution scope");
    }
    const durable = await readExternalDurableEscrowAdmission(this.prisma, sourceScope);
    if (!durable || durable.durableEscrowProven !== true
      || durable.candidateContentDigest !== accepted.candidateContentDigest
      || durable.acceptedEscrowDigest !== accepted.acceptedEscrowDigest
      || durable.manifestDigest !== accepted.acceptedEscrowDigest
      || durable.acceptedDiffSha256 !== accepted.acceptedDiffSha256
      || durable.changedPathsDigest !== accepted.changedPathsDigest) {
      evidenceError("CAPABILITY_CANDIDATE_ARTIFACT_UNPROVEN", "the accepted candidate has no matching independent durable artifact readback");
    }
    if (manifest.baselineCommit.toLowerCase() !== runtimeIdentity.identity.commitSha.toLowerCase()
      || manifest.acceptedDiffSha256 !== custody.sourceDiffDigest
      || manifest.candidateContentDigest !== custody.runtimeManifestDigest
      || manifest.candidateContentDigest !== integration.integrationDigest) {
      evidenceError("CAPABILITY_DEPLOYED_CANDIDATE_MISMATCH", "deployment custody, declared integration, and independently read candidate do not identify the same artifact");
    }

    const db = this.prisma as any;
    const acceptance = await db.engineeringExecutionPmAcceptance.findUnique({
      where: { id: accepted.pmAcceptanceId },
      include: { auditEvent: true, verification: { include: { claim: true } }, goalVersion: true, job: true },
    });
    const verification = acceptance?.verification;
    const claim = verification?.claim;
    const goalVersion = acceptance?.goalVersion;
    const auditMetadata = acceptance?.auditEvent?.metadata;
    if (!acceptance || !acceptance.job || !verification || !claim || !goalVersion
      || acceptance.decision !== "ACCEPTED" && acceptance.decision !== "ACCEPTED_WITH_DECLARED_LIMITS"
      || acceptance.reviewedCandidateSchemaVersion !== 2
      || acceptance.reviewedCandidateContentDigest !== accepted.candidateContentDigest
      || acceptance.reviewedBaselineCommit?.toLowerCase() !== manifest.baselineCommit.toLowerCase()
      || acceptance.reviewedDiffSha256 !== accepted.acceptedDiffSha256
      || acceptance.reviewedChangedPathsDigest !== accepted.changedPathsDigest
      || acceptance.jobId !== accepted.jobId || acceptance.executionRunId !== accepted.executionRunId
      || acceptance.goalId !== accepted.goalId || acceptance.goalVersionId !== accepted.goalVersionId
      || acceptance.verificationId !== verification.id
      || acceptance.verifierId !== verification.verifierId || acceptance.verifierVersion !== verification.verifierVersion
      || acceptance.auditEvent?.action !== "ENGINEERING_EXECUTION_PM_DECISION_RECORDED"
      || !auditMetadata || typeof auditMetadata !== "object"
      || (auditMetadata as Record<string, unknown>).decisionDigest !== acceptance.decisionDigest
      || (auditMetadata as Record<string, unknown>).evidenceDigest !== acceptance.evidenceDigest) {
      evidenceError("CAPABILITY_ACCEPTED_VERIFICATION_BINDING_INVALID", "the persisted PM acceptance is not bound to the accepted candidate and verifier record");
    }
    if (verification.organizationId !== accepted.organizationId || verification.workspaceId !== accepted.workspaceId
      || verification.goalId !== accepted.goalId || verification.epistemicState !== "SUPPORTED"
      || verification.classificationReason !== "NONE" || verification.independent !== true
      || verification.complete !== true || verification.fresh !== true
      || claim.id !== verification.claimId || claim.organizationId !== accepted.organizationId
      || claim.workspaceId !== accepted.workspaceId || claim.goalId !== accepted.goalId
      || claim.epistemicState !== "SUPPORTED" || claim.classificationReason !== "NONE"
      || claim.applicability !== "APPLICABLE") {
      evidenceError("CAPABILITY_VERIFICATION_NOT_QUALIFIED", "the persisted independent verification is not current, complete, and supported for the accepted candidate");
    }
    const obligationIds = Array.isArray(verification.obligationIds)
      ? verification.obligationIds.filter((value: unknown): value is string => typeof value === "string").slice().sort()
      : [];
    const evidenceItemIds = Array.isArray(verification.evidenceItemIds)
      ? verification.evidenceItemIds.filter((value: unknown): value is string => typeof value === "string").slice().sort()
      : [];
    const acceptedEvidenceIds = Array.isArray(acceptance.evidenceItemIds)
      ? acceptance.evidenceItemIds.filter((value: unknown): value is string => typeof value === "string").slice().sort()
      : [];
    if (obligationIds.length === 0 || evidenceItemIds.length === 0
      || new Set(obligationIds).size !== obligationIds.length || new Set(evidenceItemIds).size !== evidenceItemIds.length
      || JSON.stringify(evidenceItemIds) !== JSON.stringify(acceptedEvidenceIds)) {
      evidenceError("CAPABILITY_VERIFICATION_EVIDENCE_INVALID", "the independent verifier evidence set is empty, duplicated, or inconsistent with PM acceptance");
    }
    const evidenceRows = await db.evidenceItem.findMany({
      where: {
        id: { in: evidenceItemIds },
        organizationId: accepted.organizationId,
        workspaceId: accepted.workspaceId,
        goalId: accepted.goalId,
      },
    });
    if (!Array.isArray(evidenceRows) || evidenceRows.length !== evidenceItemIds.length) {
      evidenceError("CAPABILITY_VERIFICATION_EVIDENCE_MISSING", "the accepted verification evidence is no longer available in its original scope");
    }
    const nowMs = now;
    const evidenceExpiries: number[] = [];
    for (const evidence of evidenceRows) {
      const scope = evidence.scope as Record<string, unknown> | null;
      const observedAt = new Date(evidence.observedAt).getTime();
      const expiresAt = evidence.freshnessExpiresAt ? new Date(evidence.freshnessExpiresAt).getTime() : NaN;
      if (!scope || scope.goalId !== accepted.goalId || scope.goalVersionId !== accepted.goalVersionId
        || scope.repositoryBindingId !== accepted.repositoryBindingId || scope.executionRunId !== accepted.executionRunId
        || scope.engineeringExecutionJobId !== accepted.jobId || scope.terminalProofDigest !== accepted.terminalProofDigest
        || scope.custodyRevision !== accepted.custodyRevision || scope.baselineCommit !== accepted.baselineCommit
        || scope.candidateContentDigest !== accepted.candidateContentDigest
        || scope.diffSha256 !== accepted.acceptedDiffSha256 || scope.changedPathsDigest !== accepted.changedPathsDigest
        || !Number.isFinite(observedAt) || observedAt > nowMs || !Number.isFinite(expiresAt) || expiresAt <= nowMs
        || typeof evidence.payloadDigest !== "string" || !DIGEST.test(evidence.payloadDigest)) {
        evidenceError("CAPABILITY_VERIFICATION_EVIDENCE_BINDING_INVALID", "verification evidence is stale or no longer bound to the accepted candidate");
      }
      evidenceExpiries.push(expiresAt);
    }
    if (evidenceRowsDigest(evidenceRows) !== acceptance.evidenceDigest) {
      evidenceError("CAPABILITY_VERIFICATION_EVIDENCE_DIGEST_MISMATCH", "the persisted verifier evidence changed after PM acceptance");
    }
    if (acceptedCandidateReviewEvidenceSetDigestV1({
      job: acceptance.job,
      acceptance,
      candidateContentDigest: accepted.candidateContentDigest,
      evidenceRows,
    }) !== accepted.manifest.reviewEvidenceSetDigest) {
      evidenceError("CAPABILITY_REVIEW_EVIDENCE_DIGEST_MISMATCH", "the current PM evidence rows no longer reproduce the accepted escrow review digest");
    }
    if (!matchesAcceptedCandidateVerifierEvidenceDigestV1({
      job: acceptance.job,
      acceptance,
      verification,
      candidateContentDigest: accepted.candidateContentDigest,
      expectedDigest: accepted.verifierEvidenceDigest,
    })) {
      evidenceError("CAPABILITY_VERIFIER_EVIDENCE_DIGEST_MISMATCH", "the current independent verifier record no longer reproduces the accepted escrow verifier digest");
    }
    let pmAcceptanceDigest: string;
    try {
      pmAcceptanceDigest = digestBytes(materializeEngineeringExecutionPmAcceptanceV2Evidence(acceptance));
    } catch {
      evidenceError("CAPABILITY_PM_ACCEPTANCE_EVIDENCE_INVALID", "the current PM acceptance no longer reproduces its canonical V2 evidence");
    }
    if (pmAcceptanceDigest !== accepted.manifest.pmAcceptanceDigest) {
      evidenceError("CAPABILITY_PM_ACCEPTANCE_EVIDENCE_DIGEST_MISMATCH", "the current PM decision does not reproduce the accepted escrow PM digest");
    }
    const verifiedAtMs = new Date(verification.evaluatedAt).getTime();
    if (!Number.isFinite(verifiedAtMs) || verifiedAtMs > nowMs) {
      evidenceError("CAPABILITY_VERIFICATION_TIME_INVALID", "the verifier record has an invalid or future evaluation time");
    }
    let goalContract: unknown;
    try {
      goalContract = parseGoalContractPayloadByVersion(goalVersion.contractPayload, goalVersion.contractSchemaVersion);
    } catch {
      evidenceError("CAPABILITY_VERIFIER_POLICY_INVALID", "the accepted GoalVersion contract cannot be parsed");
    }
    const policyDigest = verifierPolicyDigest({
      goalVersionId: accepted.goalVersionId,
      contractDigest: goalVersion.contractDigest,
      contract: goalContract,
      obligationIds,
      verifierId: verification.verifierId,
      verifierVersion: verification.verifierVersion,
    });
    const validUntilMs = Math.min(nowMs + CAPABILITY_EVIDENCE_TTL_MS, ...evidenceExpiries);
    if (validUntilMs <= nowMs) evidenceError("CAPABILITY_VERIFICATION_EVIDENCE_EXPIRED", "the accepted verification evidence has expired");
    const readback = {
      contractVersion: 1,
      source: "CLOUD_AUTHORITATIVE",
      executionAuthority: false,
      capabilityId: capability.capabilityId,
      runtimeId,
      readAt: new Date(nowMs).toISOString(),
      validUntil: new Date(validUntilMs).toISOString(),
      integration: {
        sourceCommit: runtimeIdentity.identity.commitSha,
        integrationDigest: integration.integrationDigest,
      },
      deployment: {
        status: "PROVEN",
        target,
        deploymentId: runtimeIdentity.identity.deploymentId,
        sourceCommit: runtimeIdentity.identity.commitSha,
        sourceTree: approved.identity.sourceTree,
        identityDigest: runtimeIdentity.identityDigest!,
        approvedIdentityDigest: approved.identityDigest,
        artifactDigest: approved.identity.sourceTree,
      },
      verification: {
        status: "PASS",
        sourceCommit: accepted.baselineCommit,
        integrationDigest: integration.integrationDigest,
        deploymentIdentityDigest: approved.identityDigest,
        artifactDigest: accepted.candidateContentDigest,
        verifierId: verification.verifierId,
        verifierVersion: verification.verifierVersion,
        policyDigest,
        reportDigest: accepted.verifierEvidenceDigest,
        verifiedAt: new Date(verifiedAtMs).toISOString(),
      },
    };
    return this.recordRuntimeEvidenceFromTrustedVerifier(readback);
  }

  /** Internal persistence sink; only the source-backed refresh method can call it. */
  private async recordRuntimeEvidenceFromTrustedVerifier(value: unknown): Promise<{ capabilityId: string; runtimeId: string; recordDigest: string }> {
    let readback: CapabilityRuntimeEvidenceReadbackV1;
    try {
      readback = parseCapabilityRuntimeEvidenceReadbackV1(value);
    } catch (error) {
      throw new CloudDomainError("CAPABILITY_EVIDENCE_INVALID", error instanceof Error ? error.message : "runtime evidence is invalid", 400);
    }
    const capability = await this.prisma.platformCapability.findUnique({ where: { capabilityId: readback.capabilityId } });
    if (!capability) throw new CloudDomainError("CAPABILITY_NOT_FOUND", "capability does not exist", 404);
    const declared = recordFromRow(capability as CapabilityRow);
    const integration = declared.integrations.find(item => item.runtimeId === readback.runtimeId);
    if (!declared.supportedRuntimeIds.includes(readback.runtimeId) || !integration) {
      throw new CloudDomainError("CAPABILITY_RUNTIME_NOT_DECLARED", "runtime evidence is outside the declared capability integration", 409);
    }
    if (
      readback.integration.integrationDigest !== integration.integrationDigest
      || readback.integration.sourceCommit !== integration.sourceCommit
    ) {
      throw new CloudDomainError("CAPABILITY_EVIDENCE_INTEGRATION_MISMATCH", "runtime evidence does not match the declared integration", 409);
    }
    const runtimeIdentityDigests = await this.currentRuntimeIdentityDigests();
    if (readback.deployment.target !== deploymentTargetForCapabilityRuntimeV1(readback.runtimeId)
      || readback.deployment.identityDigest !== runtimeIdentityDigests.get(readback.runtimeId)
      || readback.deployment.approvedIdentityDigest !== runtimeIdentityDigests.get(readback.runtimeId)) {
      evidenceError("CAPABILITY_EVIDENCE_DEPLOYMENT_IDENTITY_MISMATCH", "runtime evidence must match the latest approved and service-bound deployment identity");
    }
    const recordDigest = digest(readback);
    try {
      await this.prisma.platformCapabilityRuntimeEvidence.create({
        data: {
          capabilityId: readback.capabilityId,
          runtimeId: readback.runtimeId,
          recordDigest,
          readAt: new Date(readback.readAt),
          validUntil: new Date(readback.validUntil),
          readback: jsonInput(readback),
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await this.prisma.platformCapabilityRuntimeEvidence.findUnique({
          where: { capabilityId_runtimeId_recordDigest: { capabilityId: readback.capabilityId, runtimeId: readback.runtimeId, recordDigest } },
          select: { id: true },
        });
        if (existing) return { capabilityId: readback.capabilityId, runtimeId: readback.runtimeId, recordDigest };
      }
      throw error;
    }
    return { capabilityId: readback.capabilityId, runtimeId: readback.runtimeId, recordDigest };
  }

  async isSelectable(capabilityId: string, now = Date.now()): Promise<boolean> {
    const row = await this.prisma.platformCapability.findUnique({
      where: { capabilityId },
      include: { runtimeEvidence: { where: { validUntil: { gt: new Date(now) }, readAt: { lte: new Date(now) } } } },
    });
    if (!row) return false;
    const capability = recordFromRow(row as CapabilityRow);
    const runtimeIdentityDigests = await this.currentRuntimeIdentityDigests();
    return isCapabilitySelectableV1({
      capability,
      runtimeReadbacks: activeReadbacks(row.runtimeEvidence, capability, now, runtimeIdentityDigests),
      now,
    });
  }

  private graphFromRows(rows: readonly CapabilityRow[]): CapabilityLifecycleGraphV1 {
    const capabilities = rows.map(recordFromRow);
    const revision = Math.max(1, capabilities.reduce((total, capability) => total + capability.revision, 0));
    try {
      return parseCapabilityLifecycleGraphV1({ contractVersion: 1, revision, capabilities });
    } catch (error) {
      throw new CloudDomainError("CAPABILITY_CATALOG_CORRUPT", error instanceof Error ? error.message : "capability graph is invalid", 500);
    }
  }

  private async writeAudit(tx: CapabilityTransaction, input: {
    actorUserId: string;
    capabilityId: string;
    action: "CAPABILITY_CANDIDATE_CREATED" | "CAPABILITY_INTEGRATION_UPDATED" | "CAPABILITY_PUBLISHED" | "CAPABILITY_WITHDRAWN" | "CAPABILITY_RETIRED";
    revision: number;
    metadata: Record<string, unknown>;
  }): Promise<void> {
    const createdAt = new Date();
    const eventDigest = digest({ ...input, metadata: input.metadata, createdAt: createdAt.toISOString() });
    await tx.platformCapabilityAuditEvent.create({
      data: {
        actorUserId: input.actorUserId,
        capabilityId: input.capabilityId,
        action: input.action,
        revision: input.revision,
        eventDigest,
        metadata: jsonInput(input.metadata),
        createdAt,
      },
    });
  }
}
