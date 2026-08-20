import { CloudDomainError } from "./errors.js";
import type {
  SubjectHashRehashActorContext,
  SubjectHashRehashRequest,
  SubjectHashRehashResult,
  SubjectHashRehashTargetPreview,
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
  /** Governed delegate only; this foundation does not wire a production DB writer. */
  executeTarget(request: SubjectHashRehashRequest, actor: SubjectHashRehashActorContext & { capabilityRef: string; targetFingerprint: string }): Promise<SubjectHashRehashResult>;
}

export interface SubjectHashRehashProductionAdapterOptions {
  store: Pick<PrismaMembershipStore, "assertSubjectHashRehashActor" | "previewSubjectHashRehashTarget">;
  actorAuthority: SubjectHashRehashProductionActorAuthority;
  execution: SubjectHashRehashProductionExecution;
  idempotency: SubjectHashRehashIdempotencyStore;
  snapshot: SubjectHashRehashSnapshotSink;
  audit: SubjectHashRehashAuditSink;
  clock?: () => string;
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
    previewTarget: async (request, targetFingerprint): Promise<SubjectHashRehashPreviewResult> => {
      const preview: SubjectHashRehashTargetPreview = await options.store.previewSubjectHashRehashTarget(request, targetFingerprint);
      return { status: preview.status };
    },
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
        capabilityRef: actorInputValue.capabilityRef,
        targetFingerprint: actorInputValue.targetFingerprint,
      });
    },
    idempotency: options.idempotency,
    snapshot: options.snapshot,
    audit: options.audit,
    ...(options.clock ? { clock: options.clock } : {}),
  };
}
