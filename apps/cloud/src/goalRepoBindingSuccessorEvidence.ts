import { createHash } from "node:crypto";
import {
  canonicalGoalVersionBytes,
  parseGoalContractPayloadByVersion,
  predecessorAnchorFromVerificationPolicy,
  readGoalContinuationOrphanAuthorizationFromGoalContractV2,
  type OrphanGoalContinuationLineageV2,
} from "@planloop/shared-contracts";
import { assertAuthoritativePredecessorAnchor } from "./goalGitCustodyService.js";

/** Read-only proof that a retained Binding is the exact audited successor of another retained Binding. */
export async function verifyExactGoalRepoBindingSuccessorEdgeV1(input: {
  tx: any;
  organizationId: string;
  workspaceId: string;
  session: any;
  predecessor: any;
  successor: any;
}): Promise<boolean> {
  const { tx, organizationId, workspaceId, session, predecessor, successor } = input;
  if (!tx.auditEvent?.findMany || !tx.deviceRepositoryLocation?.findUnique || !tx.deviceRepositoryLocationRevision?.findUnique
    || !session || !predecessor || !successor || predecessor.id === successor.id) return false;
  if (predecessor.organizationId !== organizationId || successor.organizationId !== organizationId
    || predecessor.workspaceId !== workspaceId || successor.workspaceId !== workspaceId
    || predecessor.sessionId !== session.id || successor.sessionId !== session.id
    || predecessor.goalId !== successor.goalId || predecessor.goalVersionId !== successor.goalVersionId
    || predecessor.goalVersion !== successor.goalVersion || predecessor.repositoryId !== successor.repositoryId
    || predecessor.canonicalRemoteIdentity !== successor.canonicalRemoteIdentity || predecessor.branch !== successor.branch
    || predecessor.inheritedHead !== successor.inheritedHead || predecessor.inheritedStatusDigest !== successor.inheritedStatusDigest
    || predecessor.authorityRevision + 1 !== successor.authorityRevision || session.currentGoalRepoBindingId !== successor.id
    || session.authorityRevision !== successor.authorityRevision) return false;
  const events = await tx.auditEvent.findMany({ where: { organizationId, resourceType: "GOAL_REPO_BINDING",
    resourceId: successor.id, action: "GOAL_REPO_BINDING_SUCCESSOR_CREATED" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 2,
    select: { id: true, metadata: true } });
  if (!Array.isArray(events) || events.length !== 1) return false;
  const metadata = events[0]?.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)
    || (metadata as Record<string, unknown>).predecessorBindingId !== predecessor.id
    || (metadata as Record<string, unknown>).authorityRevisionBefore !== predecessor.authorityRevision
    || (metadata as Record<string, unknown>).authorityRevisionAfter !== successor.authorityRevision
    || (metadata as Record<string, unknown>).goalVersion !== successor.goalVersion) return false;

  const location = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: {
    deviceId: session.deviceId, repositoryId: successor.repositoryId,
  } } });
  if (!location || location.organizationId !== organizationId || location.workspaceId !== workspaceId
    || location.membershipId !== session.membershipId || location.deviceId !== session.deviceId
    || location.repositoryId !== successor.repositoryId || !Number.isSafeInteger(location.locationRevision)
    || location.locationRevision <= 1) return false;
  const previous = await tx.deviceRepositoryLocationRevision.findUnique({ where: {
    deviceRepositoryLocationId_locationRevision: { deviceRepositoryLocationId: location.id, locationRevision: location.locationRevision - 1 },
  } });
  const previousObservedAt = previous?.observedAt instanceof Date ? previous.observedAt.getTime() : Date.parse(String(previous?.observedAt ?? ""));
  const currentObservedAt = location.observedAt instanceof Date ? location.observedAt.getTime() : Date.parse(String(location.observedAt));
  const predecessorBoundAt = predecessor.boundAt instanceof Date ? predecessor.boundAt.getTime() : Date.parse(String(predecessor.boundAt));
  const successorBoundAt = successor.boundAt instanceof Date ? successor.boundAt.getTime() : Date.parse(String(successor.boundAt));
  return Boolean(previous && previous.deviceRepositoryLocationId === location.id
    && previous.locationRevision === location.locationRevision - 1
    && previous.canonicalRepoPathHash !== location.canonicalRepoPathHash
    && Number.isFinite(previousObservedAt) && Number.isFinite(currentObservedAt)
    && Number.isFinite(predecessorBoundAt) && Number.isFinite(successorBoundAt)
    && previousObservedAt <= predecessorBoundAt && predecessorBoundAt < currentObservedAt
    && currentObservedAt <= successorBoundAt);
}


/**
 * Read-only proof for the narrowly authorized numeric GoalVersion 1 → 2
 * orphan-continuation Binding edge. The V1 same-version verifier above stays
 * unchanged; a cross-version edge is accepted only when the current V2
 * contract anchors the exact historical V1 version, Binding, and custody.
 */
export async function verifyOrphanGoalRepoBindingV1ToV2SuccessorEdgeV2(input: {
  tx: any;
  organizationId: string;
  workspaceId: string;
  session: any;
  predecessor: any;
  successor: any;
  lineage: OrphanGoalContinuationLineageV2;
}): Promise<boolean> {
  const { tx, organizationId, workspaceId, session, predecessor, successor, lineage } = input;
  if (!tx.goalVersion?.findUnique || !tx.auditEvent?.findMany || !tx.deviceRepositoryLocation?.findUnique
    || !tx.deviceRepositoryLocationRevision?.findUnique || !session || !predecessor || !successor
    || predecessor.id === successor.id || predecessor.goalVersionId === successor.goalVersionId) return false;
  if (predecessor.organizationId !== organizationId || successor.organizationId !== organizationId
    || predecessor.workspaceId !== workspaceId || successor.workspaceId !== workspaceId
    || predecessor.sessionId !== session.id || successor.sessionId !== session.id
    || predecessor.goalId !== successor.goalId || predecessor.repositoryId !== successor.repositoryId
    || predecessor.canonicalRemoteIdentity !== successor.canonicalRemoteIdentity || predecessor.branch !== successor.branch
    || predecessor.inheritedHead !== successor.inheritedHead || predecessor.inheritedStatusDigest !== successor.inheritedStatusDigest
    // A path/location re-observation advances the current Session revision
    // before the successor Binding is created; the Binding then advances it
    // once more. The persisted edge must bind that exact two-step history.
    || predecessor.authorityRevision + 2 !== successor.authorityRevision || session.currentGoalRepoBindingId !== successor.id
    || session.authorityRevision !== successor.authorityRevision || lineage.authorityRevision !== successor.authorityRevision
    || lineage.predecessorBindingId !== predecessor.id
    || lineage.successorBindingId !== successor.id || lineage.repositoryId !== successor.repositoryId
    || lineage.goalId !== successor.goalId || lineage.sourceGoalVersionId !== predecessor.goalVersionId
    || lineage.sourceGoalVersion !== predecessor.goalVersion || lineage.goalVersionId !== successor.goalVersionId
    || lineage.goalVersion !== successor.goalVersion) return false;

  const [sourceVersion, targetVersion] = await Promise.all([
    tx.goalVersion.findUnique({ where: { id: predecessor.goalVersionId } }),
    tx.goalVersion.findUnique({ where: { id: successor.goalVersionId } }),
  ]);
  if (!sourceVersion || !targetVersion || sourceVersion.id !== predecessor.goalVersionId || targetVersion.id !== successor.goalVersionId
    || sourceVersion.goalId !== predecessor.goalId || targetVersion.goalId !== successor.goalId
    || sourceVersion.organizationId !== organizationId || targetVersion.organizationId !== organizationId
    || sourceVersion.workspaceId !== workspaceId || targetVersion.workspaceId !== workspaceId
    || sourceVersion.version !== 1 || sourceVersion.version !== predecessor.goalVersion
    || !["SUPERSEDED", "ARCHIVED"].includes(sourceVersion.status)
    || targetVersion.version !== 2 || targetVersion.version !== successor.goalVersion || targetVersion.status !== "ACTIVE"
    || targetVersion.contractSchemaVersion !== 2 || !Number.isInteger(sourceVersion.contractSchemaVersion)
    || sourceVersion.contractSchemaVersion < 1 || typeof sourceVersion.contractDigest !== "string"
    || typeof targetVersion.contractDigest !== "string") return false;

  let sourceContract: any;
  let targetContract: any;
  let sourceDigest: string;
  let targetDigest: string;
  try {
    sourceContract = parseGoalContractPayloadByVersion(sourceVersion.contractPayload, sourceVersion.contractSchemaVersion);
    targetContract = parseGoalContractPayloadByVersion(targetVersion.contractPayload, targetVersion.contractSchemaVersion);
    sourceDigest = createHash("sha256").update(canonicalGoalVersionBytes(sourceContract, sourceVersion.contractSchemaVersion)).digest("hex");
    targetDigest = createHash("sha256").update(canonicalGoalVersionBytes(targetContract, targetVersion.contractSchemaVersion)).digest("hex");
  } catch { return false; }
  if (sourceDigest !== sourceVersion.contractDigest.toLowerCase() || targetDigest !== targetVersion.contractDigest.toLowerCase()) return false;
  let targetAuthorization;
  try { targetAuthorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(targetContract, targetVersion.contractSchemaVersion); }
  catch { return false; }
  const targetBoundAt = successor.boundAt instanceof Date ? successor.boundAt.getTime() : Date.parse(String(successor.boundAt ?? ""));
  if (targetAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION" || !targetAuthorization.expiresAt
    || !Number.isFinite(targetBoundAt) || Date.parse(targetAuthorization.expiresAt) <= targetBoundAt) return false;

  let anchor;
  try { anchor = predecessorAnchorFromVerificationPolicy(targetContract.verificationPolicy); }
  catch { return false; }
  if (!anchor || anchor.predecessorGoalVersionId !== sourceVersion.id
    || anchor.predecessorGoalRepoBindingId !== predecessor.id) return false;
  try { await assertAuthoritativePredecessorAnchor(tx, successor.goalId, anchor); }
  catch { return false; }

  const readAudit = async (resourceId: string, action: string): Promise<any[]> => {
    const rows = await tx.auditEvent.findMany({ where: { organizationId, resourceType: "GOAL_VERSION", resourceId, action },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 8, select: { id: true, metadata: true, createdAt: true } });
    return Array.isArray(rows) ? rows : [];
  };
  const [sourceTransitions, targetTransitions, targetCreations] = await Promise.all([
    readAudit(sourceVersion.id, "GOAL_VERSION_TRANSITIONED"),
    readAudit(targetVersion.id, "GOAL_VERSION_TRANSITIONED"),
    readAudit(targetVersion.id, "GOAL_VERSION_CREATED"),
  ]);
  const sourceTransition = sourceTransitions.filter(event => event.metadata && typeof event.metadata === "object"
    && (event.metadata as Record<string, unknown>).fromStatus === "ACTIVE"
    && (event.metadata as Record<string, unknown>).toStatus === sourceVersion.status);
  const targetTransition = targetTransitions.filter(event => event.metadata && typeof event.metadata === "object"
    && (event.metadata as Record<string, unknown>).fromStatus === "DRAFT"
    && (event.metadata as Record<string, unknown>).toStatus === "ACTIVE");
  const targetCreation = targetCreations.filter(event => event.metadata && typeof event.metadata === "object"
    && (event.metadata as Record<string, unknown>).goalId === targetVersion.goalId
    && (event.metadata as Record<string, unknown>).version === targetVersion.version
    && (event.metadata as Record<string, unknown>).contractSchemaVersion === targetVersion.contractSchemaVersion
    && (event.metadata as Record<string, unknown>).contractDigest === targetVersion.contractDigest);
  const auditTime = (value: unknown) => value instanceof Date ? value.getTime() : Date.parse(String(value ?? ""));
  const sourceTransitionAt = auditTime(sourceTransition[0]?.createdAt);
  const targetTransitionAt = auditTime(targetTransition[0]?.createdAt);
  const targetCreatedAt = auditTime(targetCreation[0]?.createdAt);
  const targetBindingCreationAt = input.successor.boundAt instanceof Date ? input.successor.boundAt.getTime() : Date.parse(String(input.successor.boundAt ?? ""));
  if (sourceTransition.length !== 1 || targetTransition.length !== 1 || targetCreation.length !== 1
    || !Number.isFinite(sourceTransitionAt) || !Number.isFinite(targetTransitionAt) || !Number.isFinite(targetCreatedAt)
    || !Number.isFinite(targetBindingCreationAt) || sourceTransitionAt >= targetTransitionAt
    || targetCreatedAt > targetTransitionAt || targetTransitionAt > targetBindingCreationAt) return false;

  const bindingEvents = await tx.auditEvent.findMany({ where: { organizationId, resourceType: "GOAL_REPO_BINDING",
    resourceId: successor.id, action: "GOAL_REPO_BINDING_SUCCESSOR_CREATED" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 2,
    select: { id: true, metadata: true } });
  if (!Array.isArray(bindingEvents) || bindingEvents.length !== 1) return false;
  const metadata = bindingEvents[0]?.metadata as Record<string, unknown> | null;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)
    || metadata.successorEdgeContractVersion !== 2 || metadata.successorEdgeKind !== "ORPHAN_CONTINUATION_V1_TO_V2"
    || metadata.predecessorBindingId !== predecessor.id || metadata.authorityRevisionBefore !== predecessor.authorityRevision + 1
    || metadata.authorityRevisionAfter !== successor.authorityRevision || metadata.goalVersion !== targetVersion.version
    || metadata.sourceGoalVersionId !== sourceVersion.id || metadata.sourceGoalVersion !== sourceVersion.version
    || metadata.sourceContractSchemaVersion !== sourceVersion.contractSchemaVersion || metadata.sourceContractDigest !== sourceDigest
    || metadata.targetGoalVersionId !== targetVersion.id || metadata.targetGoalVersion !== targetVersion.version
    || metadata.targetContractSchemaVersion !== targetVersion.contractSchemaVersion || metadata.targetContractDigest !== targetDigest
    || metadata.predecessorCustodyId !== anchor.custodyId || metadata.predecessorCustodyRevision !== anchor.revision
    || metadata.predecessorIdentityDigest !== anchor.identityDigest
    || metadata.sourceJobId !== lineage.predecessorJobId || metadata.sourceRunId !== lineage.predecessorRunId
    || metadata.sourceWriterLeaseId !== lineage.predecessorLeaseId
    || metadata.orphanDispositionId !== lineage.dispositionId || metadata.orphanDispositionDigest !== lineage.dispositionDigest
    || metadata.sourceFenceRecoveryId !== lineage.fenceRecoveryId || metadata.sourceFenceEventDigest !== lineage.fenceEventDigest
    || metadata.sourceWriterEpoch !== lineage.sourceWriterEpoch || metadata.sourceWriterFencingToken !== lineage.sourceWriterFencingToken
    || metadata.currentWriterEpoch !== lineage.sourceCurrentEpoch || metadata.currentWriterFencingToken !== lineage.sourceCurrentFencingToken) return false;

  const location = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: {
    deviceId: session.deviceId, repositoryId: successor.repositoryId,
  } } });
  if (!location || location.organizationId !== organizationId || location.workspaceId !== workspaceId
    || location.membershipId !== session.membershipId || location.deviceId !== session.deviceId
    || location.repositoryId !== successor.repositoryId || !Number.isSafeInteger(location.locationRevision)
    || location.locationRevision <= 1) return false;
  const [previous, currentRevision] = await Promise.all([
    tx.deviceRepositoryLocationRevision.findUnique({ where: {
      deviceRepositoryLocationId_locationRevision: { deviceRepositoryLocationId: location.id, locationRevision: location.locationRevision - 1 },
    } }),
    tx.deviceRepositoryLocationRevision.findUnique({ where: {
      deviceRepositoryLocationId_locationRevision: { deviceRepositoryLocationId: location.id, locationRevision: location.locationRevision },
    } }),
  ]);
  const previousObservedAt = previous?.observedAt instanceof Date ? previous.observedAt.getTime() : Date.parse(String(previous?.observedAt ?? ""));
  const currentObservedAt = location.observedAt instanceof Date ? location.observedAt.getTime() : Date.parse(String(location.observedAt));
  // observedAt is client supplied. Causal order uses immutable revision rows'
  // DB-generated createdAt values, not Prisma's client-side @updatedAt field.
  const previousRecordedAt = previous?.createdAt instanceof Date ? previous.createdAt.getTime() : Date.parse(String(previous?.createdAt ?? ""));
  const currentRecordedAt = currentRevision?.createdAt instanceof Date ? currentRevision.createdAt.getTime() : Date.parse(String(currentRevision?.createdAt ?? ""));
  const predecessorBoundAt = predecessor.boundAt instanceof Date ? predecessor.boundAt.getTime() : Date.parse(String(predecessor.boundAt));
  const successorBoundAt = successor.boundAt instanceof Date ? successor.boundAt.getTime() : Date.parse(String(successor.boundAt));
  return Boolean(previous && currentRevision
    && previous.deviceRepositoryLocationId === location.id && currentRevision.deviceRepositoryLocationId === location.id
    && previous.organizationId === location.organizationId && previous.workspaceId === location.workspaceId
    && previous.membershipId === location.membershipId && previous.deviceId === location.deviceId
    && previous.repositoryId === location.repositoryId
    && previous.locationRevision === location.locationRevision - 1
    && currentRevision.locationRevision === location.locationRevision
    && currentRevision.organizationId === location.organizationId && currentRevision.workspaceId === location.workspaceId
    && currentRevision.membershipId === location.membershipId && currentRevision.deviceId === location.deviceId
    && currentRevision.repositoryId === location.repositoryId
    && currentRevision.canonicalRepoPathHash === location.canonicalRepoPathHash
    && currentRevision.observedAt instanceof Date && currentRevision.observedAt.getTime() === currentObservedAt
    && previous.canonicalRepoPathHash !== location.canonicalRepoPathHash
    && Number.isFinite(previousObservedAt) && Number.isFinite(currentObservedAt) && previousObservedAt <= currentObservedAt
    && Number.isFinite(previousRecordedAt) && Number.isFinite(currentRecordedAt)
    && Number.isFinite(predecessorBoundAt) && Number.isFinite(successorBoundAt)
    && previousRecordedAt <= predecessorBoundAt && predecessorBoundAt < currentRecordedAt
    && currentRecordedAt <= successorBoundAt);
}
