import { CloudDomainError } from "./errors.js";
import type {
  SubjectHashRehashActorContext,
  SubjectHashRehashRequest,
  SubjectHashRehashResult,
  SubjectHashRehashTargetPreview,
  SubjectHashRehashTargetBinding,
  SubjectHashRehashExecutionBinding,
  PrismaMembershipStore,
} from "./stores/prismaMembershipStore.js";
import type {
  SubjectHashRehashAuthorizationRequest,
  SubjectHashRehashExecutionCapability,
  SubjectHashRehashIdempotencyStore,
  SubjectHashRehashRunnerDependencies,
  SubjectHashRehashSnapshotSink,
  SubjectHashRehashAuditSink,
  SubjectHashRehashPreviewResult,
} from "./subjectHashRehashRunner.js";

export interface SubjectHashRehashProductionActorAuthority {
  resolveActor(input: Pick<SubjectHashRehashAuthorizationRequest, "actorRef" | "operationId" | "organizationId" | "workspaceId" | "configRevision">): Promise<SubjectHashRehashActorContext | null>;
  authorizePreview(input: SubjectHashRehashAuthorizationRequest, actor: SubjectHashRehashActorContext): Promise<void>;
  authorizeExecute(input: SubjectHashRehashAuthorizationRequest, actor: SubjectHashRehashActorContext): Promise<SubjectHashRehashExecutionCapability>;
}

export interface SubjectHashRehashProductionExecution {
  /** Governed delegate only; callers must use the bound CAS writer, never the legacy unbound writer. */
  executeTarget(request: SubjectHashRehashRequest, actor: SubjectHashRehashActorContext & { operationId: string; configRevision: string; capabilityRef: string; targetFingerprint: string; targetUserId?: string; expectedOldHashFingerprint?: string; targetRef: string; targetBindingDigest: string; planDigest: string; targetSetDigest: string }): Promise<SubjectHashRehashResult>;
  verifyTarget?(request: SubjectHashRehashRequest, input: { targetFingerprint: string; targetUserId?: string; expectedOldHashFingerprint?: string }): Promise<SubjectHashRehashTargetBinding>;
}

export interface SubjectHashRehashProductionAdapterOptions {
  store: Pick<PrismaMembershipStore, "assertSubjectHashRehashActor" | "previewSubjectHashRehashTarget"> & Partial<Pick<PrismaMembershipStore, "previewSubjectHashRehashTargetBinding">>;
  actorAuthority: SubjectHashRehashProductionActorAuthority;
  execution: SubjectHashRehashProductionExecution;
  idempotency: SubjectHashRehashIdempotencyStore;
  snapshot: SubjectHashRehashSnapshotSink;
  audit: SubjectHashRehashAuditSink;
  clock?: () => string;
}

/**
 * Concrete delegate factory for the secure production profile. It refuses to
 * call the legacy identity-only writer and binds every write to the previewed
 * user/old-hash pair.
 */
export function createBoundPrismaSubjectHashRehashExecution(options: Pick<PrismaMembershipStore, "rehashSubjectHashForMembershipBound" | "previewSubjectHashRehashTargetBinding">): SubjectHashRehashProductionExecution {
  return {
    executeTarget: async (request, actor) => {
      if (!actor.targetUserId || !actor.expectedOldHashFingerprint) authorityFailure();
      const binding: SubjectHashRehashExecutionBinding = { targetUserId: actor.targetUserId, expectedOldHashFingerprint: actor.expectedOldHashFingerprint, targetFingerprint: actor.targetFingerprint, operationId: actor.operationId, organizationId: actor.organizationId, workspaceId: actor.workspaceId, actorRef: actor.actorRef, configRevision: actor.configRevision, planDigest: actor.planDigest, targetSetDigest: actor.targetSetDigest, targetRef: actor.targetRef, targetBindingDigest: actor.targetBindingDigest, capabilityRef: actor.capabilityRef };
      return options.rehashSubjectHashForMembershipBound(request, binding);
    },
    verifyTarget: async (request, input) => options.previewSubjectHashRehashTargetBinding(request, input.targetFingerprint),
  };
}

function authorityFailure(): never {
  throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED", "subject hash compatibility authority is unresolved", 409);
}

function actorInput(input: SubjectHashRehashAuthorizationRequest): Pick<SubjectHashRehashAuthorizationRequest, "actorRef" | "operationId" | "organizationId" | "workspaceId" | "configRevision"> {
  return {
    actorRef: input.actorRef,
    operationId: input.operationId,
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    configRevision: input.configRevision,
  };
}

export function createSubjectHashRehashProductionAdapter(options: SubjectHashRehashProductionAdapterOptions): SubjectHashRehashRunnerDependencies {
  const resolveAndAssertActor = async (input: SubjectHashRehashAuthorizationRequest): Promise<SubjectHashRehashActorContext> => {
    const actor = await options.actorAuthority.resolveActor(actorInput(input));
    if (!actor || actor.actorRef !== input.actorRef || actor.organizationId !== input.organizationId || actor.workspaceId !== input.workspaceId) authorityFailure();
    await options.store.assertSubjectHashRehashActor(actor);
    return actor;
  };

  return {
    secureProfile: true,
    previewTarget: async (request, targetFingerprint): Promise<SubjectHashRehashPreviewResult> => {
      const preview: SubjectHashRehashTargetPreview = await options.store.previewSubjectHashRehashTarget(request, targetFingerprint);
      return { status: preview.status };
    },
    ...(options.store.previewSubjectHashRehashTargetBinding ? {
      previewTargetBinding: async (request: SubjectHashRehashRequest, targetFingerprint: string): Promise<SubjectHashRehashTargetBinding> => options.store.previewSubjectHashRehashTargetBinding!(request, targetFingerprint),
    } : {}),
    authorizePreview: async (input) => {
      const actor = await resolveAndAssertActor(input);
      await options.actorAuthority.authorizePreview(input, actor);
    },
    authorizeExecute: async (input): Promise<SubjectHashRehashExecutionCapability> => {
      const actor = await resolveAndAssertActor(input);
      return options.actorAuthority.authorizeExecute(input, actor);
    },
    executeTarget: async (request, actorInputValue) => {
      const actor = await options.actorAuthority.resolveActor({
        actorRef: actorInputValue.actorRef,
        operationId: actorInputValue.operationId,
        organizationId: actorInputValue.organizationId,
        workspaceId: actorInputValue.workspaceId,
        configRevision: actorInputValue.configRevision,
      });
      if (!actor || actor.actorRef !== actorInputValue.actorRef || actor.organizationId !== actorInputValue.organizationId || actor.workspaceId !== actorInputValue.workspaceId) authorityFailure();
      await options.store.assertSubjectHashRehashActor(actor);
      return options.execution.executeTarget(request, {
        ...actor,
        operationId: actorInputValue.operationId,
        configRevision: actorInputValue.configRevision,
        capabilityRef: actorInputValue.capabilityRef,
        targetFingerprint: actorInputValue.targetFingerprint,
        ...(actorInputValue.targetUserId ? { targetUserId: actorInputValue.targetUserId } : {}),
        ...(actorInputValue.expectedOldHashFingerprint ? { expectedOldHashFingerprint: actorInputValue.expectedOldHashFingerprint } : {}),
        targetRef: actorInputValue.targetRef,
        targetBindingDigest: actorInputValue.targetBindingDigest,
        planDigest: actorInputValue.planDigest,
        targetSetDigest: actorInputValue.targetSetDigest,
      });
    },
    ...(options.execution.verifyTarget ? { verifyTarget: options.execution.verifyTarget.bind(options.execution) } : {}),
    idempotency: options.idempotency,
    snapshot: options.snapshot,
    audit: options.audit,
    ...(options.clock ? { clock: options.clock } : {}),
  };
}
