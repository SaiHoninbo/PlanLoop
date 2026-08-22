import type { PrismaClient } from "@prisma/client";
import {
  createBoundPrismaSubjectHashRehashExecution,
  createSubjectHashRehashProductionAdapter,
  type SubjectHashRehashProductionActorAuthority,
} from "./subjectHashRehashProductionAdapter.js";
import type { PrismaMembershipStore } from "./stores/prismaMembershipStore.js";
import {
  SubjectHashRehashRunner,
  type SubjectHashRehashAuditSink,
  type SubjectHashRehashIdempotencyStore,
  type SubjectHashRehashSnapshotSink,
} from "./subjectHashRehashRunner.js";
import {
  SubjectHashSecretRotationCoordinator,
  type SubjectHashSecretRotationControl,
} from "./subjectHashSecretRotation.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Record<string, any>;

const CLAIM_ACTION = "SUBJECT_HASH_REHASH_EXECUTION_CLAIM";
const SNAPSHOT_ACTION = "SUBJECT_HASH_REHASH_SNAPSHOT_CREATED";
const AUDIT_ACTION_PREFIX = "SUBJECT_HASH_REHASH_EXECUTION";
const MAX_REF = 256;

function boundedRef(value: string, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_REF || /\s/.test(value)) {
    throw new Error(`${field} is invalid`);
  }
  return value;
}

function digest(value: unknown): string {
  // The runner already supplies SHA-256 digests. This local helper only
  // derives opaque references and never receives identity or secret material.
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url").slice(0, 48);
}

function metadataOf(row: any): Record<string, unknown> {
  return row && row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
    ? row.metadata as Record<string, unknown>
    : {};
}

async function serializable<T>(prisma: Db, callback: (tx: Tx) => Promise<T>): Promise<T> {
  if (typeof prisma.$transaction !== "function") throw new Error("subject hash durable persistence is unavailable");
  return prisma.$transaction(callback, { isolationLevel: "Serializable" });
}

async function lockOperation(tx: Tx, operationId: string, kind: string): Promise<void> {
  // Advisory locking gives the existing AuditEvent ledger an atomic claim
  // primitive without requiring a new migration or a second authority table.
  if (typeof tx.$executeRaw === "function") {
    // pg_advisory_xact_lock returns PostgreSQL's `void` pseudo-type. Use the
    // execute path so Prisma does not attempt to deserialize that void column.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${kind}:${operationId}`}, 0))`;
  }
}

export class PrismaSubjectHashRehashDurableStore implements SubjectHashRehashIdempotencyStore, SubjectHashRehashSnapshotSink, SubjectHashRehashAuditSink {
  constructor(private readonly prisma: Db, private readonly clock: () => string = () => new Date().toISOString()) {}

  async claim(input: { operationId: string; planDigest: string; actorRef: string; organizationId: string; workspaceId: string; configRevision?: string; targetSetDigest?: string; capabilityRef?: string }): Promise<"CLAIMED" | "REPLAY" | "CONFLICT"> {
    boundedRef(input.operationId, "operationId");
    boundedRef(input.planDigest, "planDigest");
    boundedRef(input.actorRef, "actorRef");
    boundedRef(input.organizationId, "organizationId");
    boundedRef(input.workspaceId, "workspaceId");
    return serializable(this.prisma, async (tx) => {
      await lockOperation(tx, input.operationId, CLAIM_ACTION);
      const existing = await tx.auditEvent.findFirst({
        where: { organizationId: input.organizationId, action: CLAIM_ACTION, resourceId: input.operationId },
        orderBy: { createdAt: "desc" },
      });
      if (existing) {
        const metadata = metadataOf(existing);
        if (metadata.planDigest === input.planDigest && metadata.actorRef === input.actorRef && metadata.workspaceId === input.workspaceId && metadata.organizationId === input.organizationId && metadata.configRevision === input.configRevision && metadata.targetSetDigest === input.targetSetDigest && metadata.capabilityRef === input.capabilityRef && (metadata.status === "CLAIMED" || metadata.status === "COMPLETED")) return "REPLAY";
        return "CONFLICT";
      }
      await tx.auditEvent.create({
        data: {
          organizationId: input.organizationId,
          action: CLAIM_ACTION,
          resourceType: "SUBJECT_HASH_REHASH",
          resourceId: input.operationId,
          metadata: {
            schemaVersion: 1,
            status: "CLAIMED",
            operationId: input.operationId,
            organizationId: input.organizationId,
            planDigest: input.planDigest,
            actorRef: input.actorRef,
            workspaceId: input.workspaceId,
            ...(input.configRevision ? { configRevision: input.configRevision } : {}),
            ...(input.targetSetDigest ? { targetSetDigest: input.targetSetDigest } : {}),
            ...(input.capabilityRef ? { capabilityRef: input.capabilityRef } : {}),
            claimedAt: this.clock(),
          },
        },
      });
      return "CLAIMED";
    });
  }

  async markCompleted(input: { operationId: string; planDigest: string; organizationId: string; workspaceId: string; updatedCount: number }): Promise<void> {
    await this.updateClaim(input, "COMPLETED");
  }

  async markFailed(input: { operationId: string; planDigest: string; organizationId: string; workspaceId: string; updatedCount: number }): Promise<void> {
    await this.updateClaim(input, "FAILED");
  }

  private async updateClaim(input: { operationId: string; planDigest: string; organizationId: string; workspaceId: string; updatedCount: number }, status: "COMPLETED" | "FAILED"): Promise<void> {
    await serializable(this.prisma, async (tx) => {
      await lockOperation(tx, input.operationId, CLAIM_ACTION);
      const existing = await tx.auditEvent.findFirst({ where: { organizationId: input.organizationId, action: CLAIM_ACTION, resourceId: input.operationId }, orderBy: { createdAt: "desc" } });
      if (!existing || metadataOf(existing).planDigest !== input.planDigest || metadataOf(existing).workspaceId !== input.workspaceId) throw new Error("subject hash execution claim is unresolved");
      await tx.auditEvent.update({
        where: { id: existing.id },
        data: { metadata: { ...metadataOf(existing), status, updatedCount: input.updatedCount, completedAt: this.clock() } },
      });
    });
  }

  async create(input: Parameters<SubjectHashRehashSnapshotSink["create"]>[0]): Promise<Awaited<ReturnType<SubjectHashRehashSnapshotSink["create"]>>> {
    const snapshotRef = `subject-hash-snapshot-${digest({ operationId: input.operationId, planDigest: input.planDigest }).slice(0, 32)}`;
    const rollbackProcedureRef = `subject-hash-rollback-${digest({ operationId: input.operationId, planDigest: input.planDigest, scopeDigest: input.scopeDigest }).slice(0, 32)}`;
    const recoveryMappingRef = `subject-hash-mapping-${digest({ operationId: input.operationId, planDigest: input.planDigest, targetDigests: input.targetDigests }).slice(0, 32)}`;
    const targetBindingDigests = (input.targetBindings ?? []).map((binding) => binding.bindingDigest);
    return serializable(this.prisma, async (tx) => {
      await lockOperation(tx, input.operationId, SNAPSHOT_ACTION);
      const existing = await tx.auditEvent.findFirst({ where: { organizationId: input.organizationId, action: SNAPSHOT_ACTION, resourceId: input.operationId }, orderBy: { createdAt: "desc" } });
      if (existing) {
        const metadata = metadataOf(existing);
        if (metadata.planDigest !== input.planDigest || metadata.workspaceId !== input.workspaceId || JSON.stringify(metadata.targetDigests) !== JSON.stringify([...input.targetDigests]) || JSON.stringify(metadata.targetBindings) !== JSON.stringify(input.targetBindings ?? [])) throw new Error("subject hash snapshot conflicts with the frozen plan");
        return {
          snapshotRef: String(metadata.snapshotRef),
          recoverable: metadata.recoverable === true,
          rollbackProcedureRef: String(metadata.rollbackProcedureRef),
          preparedTargetDigests: Array.isArray(metadata.targetDigests) ? metadata.targetDigests.map(String) : [],
          preparedTargetBindingDigests: Array.isArray(metadata.targetBindingDigests) ? metadata.targetBindingDigests.map(String) : [],
          recoveryMappingRef: String(metadata.recoveryMappingRef),
        };
      }
      await tx.auditEvent.create({
        data: {
          organizationId: input.organizationId,
          action: SNAPSHOT_ACTION,
          resourceType: "SUBJECT_HASH_REHASH",
          resourceId: input.operationId,
          metadata: {
            schemaVersion: 1,
            operationId: input.operationId,
            planDigest: input.planDigest,
            scopeDigest: input.scopeDigest,
            workspaceId: input.workspaceId,
            targetCount: input.targetCount,
            targetDigests: [...input.targetDigests],
            targetBindingDigests,
            // Target bindings are opaque recovery metadata only. Deliberately
            // omit targetRequests; they may contain identity material even
            // when the caller supplies a redacted copy.
            targetBindings: (input.targetBindings ?? []).map((binding) => ({
              targetRef: binding.targetRef,
              bindingDigest: binding.bindingDigest,
              targetFingerprint: binding.targetFingerprint,
              ...(binding.targetUserId ? { targetUserId: binding.targetUserId } : {}),
              ...(binding.expectedOldHashFingerprint ? { expectedOldHashFingerprint: binding.expectedOldHashFingerprint } : {}),
              ...(binding.nextHashFingerprint ? { nextHashFingerprint: binding.nextHashFingerprint } : {}),
            })),
            recoverable: true,
            recoverableMappingRequired: true,
            snapshotRef,
            rollbackProcedureRef,
            recoveryMappingRef,
            createdAt: this.clock(),
          },
        },
      });
      return { snapshotRef, recoverable: true, rollbackProcedureRef, preparedTargetDigests: [...input.targetDigests], preparedTargetBindingDigests: targetBindingDigests, recoveryMappingRef };
    });
  }

  async record(event: Parameters<SubjectHashRehashAuditSink["record"]>[0]): Promise<void> {
    const action = `${AUDIT_ACTION_PREFIX}_${event.outcome}`;
    await serializable(this.prisma, async (tx) => {
      await lockOperation(tx, event.operationId, action);
      // The runner deliberately exposes only an opaque scope digest. Recover
      // the real organization scope from the durable claim created before any
      // write, rather than deriving a UUID from that digest.
      const claim = await tx.auditEvent.findFirst({ where: { organizationId: event.organizationId, action: CLAIM_ACTION, resourceId: event.operationId }, orderBy: { createdAt: "desc" } });
      if (!claim?.organizationId || metadataOf(claim).workspaceId !== event.workspaceId || metadataOf(claim).planDigest !== event.planDigest) throw new Error("subject hash audit claim is unresolved");
      const organizationId = claim.organizationId as string;
      const existing = await tx.auditEvent.findFirst({ where: { organizationId, action, resourceId: event.operationId }, orderBy: { createdAt: "desc" } });
      if (existing && metadataOf(existing).planDigest === event.planDigest) return;
      await tx.auditEvent.create({
        data: {
          organizationId,
          action,
          resourceType: "SUBJECT_HASH_REHASH",
          resourceId: event.operationId,
          metadata: {
            schemaVersion: 1,
            operationId: event.operationId,
            mode: event.mode,
            outcome: event.outcome,
            scopeDigest: event.scopeDigest,
            planDigest: event.planDigest,
            organizationId,
            workspaceId: event.workspaceId,
            ...(metadataOf(claim).actorRef ? { actorRef: metadataOf(claim).actorRef } : {}),
            ...(metadataOf(claim).configRevision ? { configRevision: metadataOf(claim).configRevision } : {}),
            eligibleCount: event.eligibleCount,
            updatedCount: event.updatedCount,
            skippedCount: event.skippedCount,
            collisionCount: event.collisionCount,
            casFailureCount: event.casFailureCount,
            authorityFailureCount: event.authorityFailureCount,
            ...(event.snapshotRef ? { snapshotRef: event.snapshotRef } : {}),
            ...(event.rollbackProcedureRef ? { rollbackProcedureRef: event.rollbackProcedureRef } : {}),
            recordedAt: this.clock(),
          },
        },
      });
    });
  }
}

export interface SubjectHashProductionWiring {
  readonly durable: PrismaSubjectHashRehashDurableStore;
  readonly runner: SubjectHashRehashRunner;
  readonly rotation: SubjectHashSecretRotationCoordinator;
}

export interface SubjectHashProductionWiringOptions {
  prisma: PrismaClient;
  membershipStore: Pick<PrismaMembershipStore, "assertSubjectHashRehashActor" | "previewSubjectHashRehashTarget" | "previewSubjectHashRehashTargetBinding" | "rehashSubjectHashForMembershipBound">;
  actorAuthority: SubjectHashRehashProductionActorAuthority;
  rotationControl: SubjectHashSecretRotationControl;
  clock?: () => string;
}

/**
 * Compose the production execution plane without granting it secret cutover
 * authority. The caller must provide an independently authorized actor
 * authority and cutover/retirement control; this factory only binds the
 * already PM-accepted candidate to durable, metadata-only execution state.
 */
export function createSubjectHashProductionWiring(options: SubjectHashProductionWiringOptions): SubjectHashProductionWiring {
  const durable = new PrismaSubjectHashRehashDurableStore(options.prisma, options.clock);
  const execution = createBoundPrismaSubjectHashRehashExecution(options.membershipStore);
  const adapter = createSubjectHashRehashProductionAdapter({
    store: options.membershipStore,
    actorAuthority: options.actorAuthority,
    execution,
    idempotency: durable,
    snapshot: durable,
    audit: durable,
    ...(options.clock ? { clock: options.clock } : {}),
  });
  const runner = new SubjectHashRehashRunner(adapter);
  return {
    durable,
    runner,
    rotation: new SubjectHashSecretRotationCoordinator(runner, options.rotationControl, options.clock),
  };
}
