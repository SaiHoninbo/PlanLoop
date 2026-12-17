import Fastify, { type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CloudDomainError } from "./errors.js";
import { admitGenesis, readPendingProviderGenesis } from "./genesisService.js";
import type { PrismaClient } from "@prisma/client";
import { bindGoalRepository, createGoalVersion, getAuthoritativeGoalRepoBindingReadback, getCurrentGoalRepositoryBinding, getWorkspaceAdminGoalAuthorityReadback, getWorkspaceAdminGoalVersionContractReadback, getWorkspaceAdminStaleBindingDiagnostics, transitionGoalVersion } from "./goalBindingService.js";
import { readCandidateVerifierAuthorityInTransaction } from "./candidateVerifierAuthorityService.js";
import { createWriterLeaseLedgerReaderInTransaction, closeNoChangeWriterLease, PrismaWriterLeaseCustodyStore, readNoChangeWriterLeaseClosureReceipt, withWriterLeaseScopeLockInTransaction } from "./writerLeaseRecoveryService.js";
import {
  projectCandidateIntegrityRunEvidenceReadbackV1,
  projectCandidateVerifierPostWriteGoalCoverageReadbackV1,
  projectReusableCandidateIntegrityEvidenceV1,
  unprovenCandidateIntegrityRunEvidenceReadbackV1,
  unprovenCandidateVerifierPostWriteGoalCoverageReadbackV1,
} from "./candidateVerifierEvidenceReuseProjectionV1.js";
import { projectPostWriteGoalDagReevaluationV1, unprovenPostWriteGoalDagReevaluationV1 } from "./goalContinuationDagReevaluationV1.js";
import { recordCandidateIntegrityEvidence } from "./candidateIntegrityEvidenceService.js";
import { computePayloadDigest, parseCandidateIntegrityEvidenceEnvelopeV1, parseEngineeringIntentByVersion, type CandidateIntegrityApprovedRuntimeV1 } from "@planloop/shared-contracts";
import { createGoalSuccessor, getGoalLifecycle, readGoalLifecycleByProviderIdentity, terminalizeBlockedGoal } from "./goalService.js";
import { createGoalLifecycleCloseout } from "./goalLifecycleCloseoutService.js";
import { readGoalGitCustody, recordGoalGitCustodyRevision, recordGoalGitCustodyRevisionInTransaction, withSerializableGoalGitCustodyTransaction } from "./goalGitCustodyService.js";
import { persistGoalGitCustodyPushAuthority } from "./goalGitCustodyPushAuthorityService.js";
import { issueGoalGitCustodyPushAuthorityV1 } from "./goalGitCustodyPushAuthorityService.js";
import { recordEngineeringExecutionPmAcceptance, readEngineeringExecutionPmAcceptance } from "./engineeringExecutionPmAcceptanceService.js";
import { composeAcceptedCandidateEscrowAuthority, readAcceptedCandidateEscrowAuthority } from "./acceptedCandidateEscrowAuthorityService.js";
import { composeExternalDurableEscrowAdmission, readExternalDurableEscrowAdmission, type ExternalDurableEscrowProviderVerifier } from "./externalDurableEscrowAdmissionService.js";
import { readGoalGitCustodyObservationReceipt, readGoalGitCustodyObservationV2Receipt, recordGoalGitCustodyObservation } from "./goalGitCustodyObservationService.js";
import {
  expectedCommitTreeAuthorityMatchesFacts,
  readExpectedCommitTreeAuthority,
} from "./expectedCommitTreeAuthorityService.js";
import { attestProviderGoalBinding } from "./providerGoalBindingAttestationService.js";
import { adoptGenericProviderGoal, adoptProviderGoal } from "./lifecycleResolverService.js";
import { validateCloudflareAccessAssertion, type ProviderCandidateStore, type ValidatedCloudIdentity } from "./providerBinding.js";
import { approveEnrollmentRequest, requestDeviceEnrollment, recordHeartbeat, type DeviceStore } from "./deviceService.js";
import { issueAuthoritySnapshot, type AuthoritySnapshotStore } from "./authoritySnapshotService.js";
import type { DesktopConcurrencyStore } from "./desktopConcurrencyService.js";
import { CAPABILITY_OPERATION_RUNTIME_IDS, createDeploymentIdentityV1, deploymentIdentityV1Digest, evaluateCapabilityPolicyV2, parseAuthoritySnapshotRequest, parseControlAccessExchangeRequest, parseControlAuthoritySnapshotV2, parseExecutionAdmissionRequestV1, parseProviderGoalBindingAttestationRequest, parseGoalLifecycleCloseoutAttestationRequest, parseGoalGitCustodyObservationV1, parseGoalGitCustodyObservationV2, parseRuntimeDeploymentIdentityV1, parseWriterLeaseNoChangeObservationV1, requiredCapabilitiesForOperation, writerLeaseNoChangeObservationV1EnvelopeDigest, type DeploymentTargetBindingsV1, type DeploymentTargetV1 } from "@planloop/shared-contracts";
import { verifySignedRepositoryObservationV2, GOAL_GIT_CUSTODY_OBSERVATION_V1_PROFILE, GOAL_GIT_CUSTODY_OBSERVATION_V2_PROFILE, WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PROFILE } from "./repositoryObservationV2.js";
import { issueDeviceRepoDiscoveryExchange } from "./workspaceRepoDiscoveryService.js";
import { bindDeclaredRepository, declareRepositoryForDevice, listDeclaredRepositories, resolveDeclaredRepositoryAlias } from "./repoLocalAuthorityService.js";
import { executeOwnerSubjectReadback, executeOwnerSubjectRebind, type OwnerSubjectReadbackRuntime, type OwnerSubjectRebindRuntime } from "./ownerSubjectRebindService.js";
import { readWriterLeaseCustody, recoverOrphanedWriter, recordWriterLeaseTerminal, releaseWriterLease, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";
import { admitPlatformBootstrap, readPlatformMigrationHistory, type PlatformBootstrapRuntime, validatePlatformBootstrapOperatorKey } from "./platformBootstrapService.js";
import { provisionNativeInitialAdmin } from "./nativeInitialAdminService.js";
import { completeBootstrapOauth, startBootstrapOauth, type BootstrapOauthRuntime } from "./bootstrapOauthService.js";
import { executeProviderBindingReconciliation, providerReconciliationIdentityFromValidated, type ProviderBindingReconciliationOperatorIdentity, type ProviderBindingReconciliationRuntime } from "./providerBindingReconciliationService.js";
import {
  bindRepository,
  closeControlSession,
  createControlSession,
  exchangeCloudflareAccessAssertion,
  initializeProjectRef,
  introspectReadonlyCapability,
  issueReadonlyCapability,
  revokeReadonlyCapability,
  setActiveGoal,
  type ControlPlaneStore,
} from "./controlPlaneService.js";
import { exchangeValidatedPluginHumanIdentity } from "./pluginHumanBearerExchangeService.js";
import { batchDeleteProjectCards, createProject, createProjectCard, listProjectCards, listProjects } from "./projectsService.js";
import { getGoalVclt } from "./vcltService.js";
import { appendEngineeringIntentRevision, createEngineeringIntent, linkEngineeringIntentGoal, projectPmBootstrap, readEngineeringIntent, recordEngineeringProposalDecision } from "./engineeringIntentService.js";
import { createGoalClaim, evaluateAndPersistGoalClosure, linkGoalClaimEvidence, readGoalClaimGraph, readGoalClaimGraphInTransaction, recordGoalEvidence, recordGoalVerification, scanGoalClaimGraphContradictions } from "./claimEvidenceService.js";
import { appendResourceLedgerEntry, readGoalResourceBalances } from "./resourceLedgerService.js";
import { readAuthoritativeEngineeringWorkStatus } from "./engineeringWorkStatusService.js";
import { readFreshSessionWorkContext } from "./freshSessionWorkContextService.js";
import { readCloudAdministrationOverview, setCloudRepositoryMembershipAuthority, updateCloudWorkspaceMembership } from "./cloudAdministrationService.js";
import { createCloudAdministrationPage } from "./cloudAdministrationConsole.js";
import { createCloudAccountPage } from "./cloudAccountConsole.js";
import { createCloudInvitationPage } from "./cloudInvitationConsole.js";
import { acceptWorkspaceInvitation, createWorkspaceInvitation, listWorkspaceInvitations, revokeWorkspaceInvitation } from "./workspaceInvitationService.js";
import { canonicalizeApprovedRelativePaths, canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest, freezeExecutionScope } from "./executionScopeApprovalService.js";
import { admitExecutionAndIssueWriterLease, readUnstartedWriterRecoveryCandidate } from "./executionAdmissionService.js";
import {
  issueUnstartedWriterRecoveryAuthorization, projectUnstartedWriterRecoveryCapability, reviewUnstartedWriterRecoveryAuthorization,
  UNSTARTED_WRITER_RECOVERY_AUTHORIZATION_PREFIX,
} from "./unstartedWriterRecoveryAuthorization.js";
import { claimPendingEngineeringExecutionJob, persistEngineeringExecutionTerminalResult, verifiedCompanionCapabilityEventForTerminalResult, verifyGoalContinuationOrphanSuccessorJobLineageV2, verifyGoalContinuationSuccessorJobLineageV1 } from "./engineeringExecutionJobService.js";
import { createGoalContinuationSuccessorForCurrentSession, type GoalContinuationSuccessorDispatchResultV1 } from "./goalContinuationSuccessorDispatchService.js";
import { createGoalContinuationOrphanSuccessorForCurrentSession, type GoalContinuationOrphanSuccessorDispatchResultV2 } from "./goalContinuationOrphanSuccessorDispatchService.js";
import { buildExecutionRunRecoveryReadback, type ExecutionRunRecoverySnapshot } from "./executionRunRecoveryService.js";
import { MAX_REQUESTED_PATHS, projectTrustedExecutionIntent } from "./trustedExecutionIntentProjection.js";
import { resolveFreshSessionWorkContextDiscovery, type FreshSessionRepositoryResolution, type FreshSessionWorkspaceResolution } from "./freshSessionWorkContextDiscoveryService.js";
import { consumeMaterialAuthorization, issueMaterialAuthorization, isMaterialAuthorizationOperation, readMaterialAuthorization, revokeMaterialAuthorization } from "./materialAuthorizationService.js";
import {
  createPendingMaterialOperation,
  listPendingMaterialOperations,
  markPendingMaterialOperationApproved,
  markPendingMaterialOperationCancelled,
  readPendingMaterialOperation,
} from "./materialAuthorizationRequestService.js";
import { issueManagedTransportBootstrap, type ManagedTransportBootstrapRuntime } from "./managedTransportBootstrapService.js";
import { callManagedRepositoryTool, managedRepositoryFailureDiagnostic, readManagedRepositoryAdmissionDiagnostic, type ManagedRepositoryTransport } from "./managedRepositoryTools.js";
import { MANAGED_REPOSITORY_TOOLS } from "@planloop/shared-contracts";
import { assertNativePluginIdentity } from "./pluginHumanBearerExchangeService.js";
import {
  changeNativeHumanPassword,
  completeNativeHumanToken,
  isNativePmIdentity,
  normalizeCanonicalHumanEmail,
  readNativeHumanProviderMetadata,
  requestNativeHumanVerificationCode,
  validateNativePmBearer,
  resolveNativeHumanPrincipalByEmail,
  resolveNativeHumanPrincipalFromValidatedBearer,
  startNativeHumanAuthorization,
  validateNativePlanLoopHumanBearer,
  verifyNativeHumanChallenge,
  startNativeHumanPasswordRecovery,
  completeNativeHumanPasswordRecovery,
  verifyNativeHumanPassword,
  type NativeHumanAuthRuntime,
  type NativeHumanAuthorizationRequest,
  type NativeHumanTokenRequest,
} from "./nativeHumanAuthService.js";
import { nativePmAuthorizationCallback, NATIVE_PM_OAUTH_SCOPE, WORKSPACE_MCP_OAUTH_SCOPE } from "./nativePmOAuth.js";
import { registerNativePmOAuthRoutes } from "./nativePmOAuthRoutes.js";
import { createOrReplacePlanLoopPasswordCredential } from "./passwordAuthService.js";
import { readDeploymentCustody, type DeploymentCustodyStore } from "./deploymentCustodyService.js";
import type { NativeIdentityStateReader } from "./nativeIdentityStateService.js";
import type { FirstUserEligibilityReader } from "./firstUserEligibilityService.js";
import { parseRuntimeBuildIdentityArtifact } from "./runtimeBuildIdentity.js";
import { PlatformCapabilityLifecycleService, type PlatformCapabilityDraftV1 } from "./platformCapabilityLifecycleService.js";
import { RailwayDeploymentIdentityResolutionError } from "./railwayDeploymentIdentityResolver.js";
import { PlatformCapabilityUsageAnalyticsService, type RecordVerifiedCompanionCapabilityEventInput } from "./platformCapabilityUsageAnalyticsService.js";
import type { DeploymentCustodyProducerFactory } from "./githubActionsDeploymentCustodyProducer.js";
import type { CurrentDeploymentIdentityLookup } from "./railwayDeploymentIdentityResolver.js";
import type { ApprovedDeploymentIdentityStore } from "./approvedDeploymentIdentityService.js";

import { applyOrphanExecutionDispositionV1 } from "./orphanExecutionDispositionService.js";
import type { OrphanDispositionSupervisorVerifier } from "./orphanDispositionSupervisorVerifier.js";

function boundedCredentialHeader(value: unknown, name: string, maxLength = 16_384): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength || /[\r\n]/u.test(value)) {
    throw new CloudDomainError("DEPLOYMENT_CUSTODY_CREDENTIAL_INVALID", `${name} is missing or invalid`, 401);
  }
  return value;
}

const uuid = z.string().uuid();

const capabilityIdentifier = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9._:-]{1,127}$/u);
const capabilityAnalyticsQuerySchema = z.object({ windowDays: z.enum(["7", "30", "90", "365"]).optional() }).strict();
const capabilityRevisionSchema = z.object({ expectedRevision: z.number().int().min(0) }).strict();
const capabilityDraftUpdateSchema = z.object({
  expectedRevision: z.number().int().min(0),
  parentCapabilityId: capabilityIdentifier.nullable(),
  categoryId: capabilityIdentifier,
  displayName: z.string().trim().min(1).max(256),
  summary: z.string().trim().min(1).max(4096),
  supportedRuntimeIds: z.array(capabilityIdentifier).max(128),
  integrations: z.array(z.object({
    runtimeId: capabilityIdentifier,
    sourceCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu),
    integrationDigest: z.string().regex(/^[a-f0-9]{64}$/iu),
  }).strict()).max(128),
}).strict();
const capabilityRuntimeEvidenceRefreshSchema = z.object({ workspaceId: uuid, jobId: uuid, executionRunId: uuid, runtimeId: z.enum(["planloop-cloud", "planloop-mcp", "planloop-cloud-native-mcp"]).optional() }).strict();
const capabilityRuntimeUsageEventSchema = z.object({
  capabilityId: capabilityIdentifier,
  runtimeId: capabilityIdentifier,
  operationId: z.string().trim().min(3).max(160),
  eventType: z.enum(["USED", "UNMET_DEMAND"]),
  result: z.enum(["SUCCEEDED", "FAILED", "DENIED"]),
  requestId: uuid,
}).strict();

const deploymentIdentityApprovalSchema = z.object({ workspaceId: uuid, deploymentId: uuid }).strict();
const deploymentIdentityReadSchema = z.object({ workspaceId: uuid }).strict();

const SUCCESSOR_DISPATCH_PUBLIC_REASONS = new Set([
  "SUCCESSOR_SESSION_NOT_CURRENT",
  "ROOT_INTENT_NOT_READY",
  "ROOT_INTENT_REVISION_UNAVAILABLE",
  "ROOT_INTENT_SUCCESSOR_AUTHORITY_NOT_ENABLED",
  "SUCCESSOR_AUTHORIZATION_NOT_ACTIVE",
  "SUCCESSOR_ACTOR_MEMBERSHIP_NOT_ACTIVE",
  "ROOT_REPOSITORY_BINDING_NOT_CURRENT",
  "SUCCESSOR_OR_PREDECESSOR_JOB_ALREADY_OPEN",
  "SUCCESSOR_SCOPE_APPROVAL_NOT_ACTIVE",
  "SUCCESSOR_COUNT_READBACK_INVALID",
  "SUCCESSOR_NON_WRITER_JOB_LIFECYCLE_NOT_CONNECTED",
  "GOAL_CLAIM_GRAPH_INCOMPLETE",
  "GOAL_DAG_CLAIM_BINDING_AMBIGUOUS",
  "GOAL_DAG_CLAIM_BINDING_MISMATCH",
  "GOAL_DAG_NOT_COMPILED",
  "GOAL_DAG_REEVALUATION_NOT_PROVEN",
  "GOAL_DAG_REEVALUATION_SOURCE_OR_COMPILATION_INVALID",
  "GOAL_VERSION_CONTRACT_DIGEST_MISMATCH",
  "REQUIRED_CLAIM_PROOF_OBLIGATION_MISSING",
  "SUCCESSOR_PLAN_NOT_PROVEN",
  "SUCCESSOR_PLAN_STRATEGY_ID_NOT_PROVEN",
  "SUCCESSOR_SCOPE_BINDING_MISMATCH",
  "SUCCESSOR_SCOPE_PATHS_NOT_CANONICAL",
  "SUCCESSOR_WRITER_DEPENDENCY_NOT_EXECUTABLE",
  "SUCCESSOR_DISPATCH_NOT_PROVEN",
  "ORPHAN_SUCCESSOR_SESSION_NOT_CURRENT",
  "ORPHAN_SUCCESSOR_ROOT_INTENT_NOT_READY",
  "ORPHAN_SUCCESSOR_ROOT_REVISION_UNAVAILABLE",
  "ORPHAN_SUCCESSOR_ROOT_REVISION_INVALID",
  "ORPHAN_SUCCESSOR_ROOT_ALREADY_BRANCHED",
  "ORPHAN_SUCCESSOR_ACTOR_NOT_ACTIVE",
  "ORPHAN_SUCCESSOR_CURRENT_BINDING_INVALID",
  "ORPHAN_SUCCESSOR_ACTIVE_AUTHORITY_UNAVAILABLE",
  "ORPHAN_SUCCESSOR_GOAL_VERSION_DIGEST_INVALID",
  "ORPHAN_SUCCESSOR_GOAL_VERSION_AUTHORIZATION_DISABLED",
  "ORPHAN_SUCCESSOR_OPEN_JOB_COVERAGE_INVALID",
  "ORPHAN_SUCCESSOR_COMPETING_REPO_JOB",
  "ORPHAN_SUCCESSOR_PREDECESSOR_LINEAGE_INVALID",
  "ORPHAN_SUCCESSOR_PREDECESSOR_ROOT_OR_BINDING_MISMATCH",
  "ORPHAN_SUCCESSOR_SCOPE_NOT_ACTIVE",
  "ORPHAN_SUCCESSOR_SCOPE_AUTHORIZATION_MISMATCH",
  "ORPHAN_SUCCESSOR_DISPOSITION_UNVERIFIED",
  "ORPHAN_SUCCESSOR_SUPERVISOR_TRUST_ROOT_UNAVAILABLE",
  "ORPHAN_SUCCESSOR_DISPATCH_NOT_PROVEN",
]);

function projectSuccessorDispatchDiagnostic(result: GoalContinuationSuccessorDispatchResultV1 | GoalContinuationOrphanSuccessorDispatchResultV2) {
  const reason = result.reason === null
    ? null
    : SUCCESSOR_DISPATCH_PUBLIC_REASONS.has(result.reason) ? result.reason : "SUCCESSOR_DISPATCH_UNAVAILABLE";
  return { state: result.state, reason };
}

const enrollmentSchema = z.object({
  deviceId: uuid,
  organizationId: uuid,
  workspaceId: uuid,
  membershipId: uuid,
  idempotencyKey: z.string().trim().min(1).max(256),
  challengeId: uuid,
  nonce: z.string().min(1),
  issuedAt: z.string().datetime({ offset: true }),
  publicKeyPem: z.string().min(1),
  deviceKeySignature: z.string().min(1),
}).strict();

const heartbeatSchema = z.object({
  organizationId: uuid,
  issuedAt: z.string().datetime({ offset: true }),
  nonce: z.string().min(1),
  status: z.enum(["ONLINE", "DEGRADED", "OFFLINE"]),
  runtimeVersion: z.string().min(1),
  deviceKeySignature: z.string().min(1),
}).strict();

const challengeSchema = z.object({
  deviceId: uuid,
  organizationId: uuid,
  workspaceId: uuid,
  membershipId: uuid,
}).strict();

const discoverySchema = z.object({
  organizationSlug: z.string().trim().min(1).transform((value) => value.toLowerCase()),
}).strict();

const humanAuthorizationQuerySchema = z.object({
  response_type: z.string(),
  client_id: z.string(),
  redirect_uri: z.string(),
  scope: z.string(),
  audience: z.string().optional(),
  state: z.string(),
  code_challenge: z.string(),
  code_challenge_method: z.string(),
}).strict();

const humanTokenSchema = z.object({
  grant_type: z.string(),
  client_id: z.string(),
  code: z.string(),
  redirect_uri: z.string(),
  code_verifier: z.string(),
  state: z.string(),
}).strict();

const nativeHumanVerificationQuerySchema = z.object({
  transaction_id: z.string().trim().min(1).max(1024),
  state: z.string().min(1).max(2_048),
}).strict();

const nativeHumanVerificationSchema = z.object({
  transaction_id: z.string().trim().min(1).max(1024),
  state: z.string().min(1).max(2_048),
  email: z.string().trim().min(1).max(320),
}).strict();

const nativeHumanChallengeVerificationSchema = z.object({
  transaction_id: z.string().trim().min(1).max(1024),
  state: z.string().min(1).max(2_048),
  email: z.string().trim().min(1).max(320),
  code: z.string().min(1).max(64),
}).strict();

const nativeHumanPasswordVerificationSchema = z.object({
  transaction_id: z.string().trim().min(1).max(1024),
  state: z.string().min(1).max(2_048),
  email: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(512),
  pm_consent: z.literal("approve").optional(),
  pm_renewal: z.literal("approve").optional(),
}).strict();

const nativeHumanPasswordChangeSchema = z.object({
  current_password: z.string().min(1).max(512),
  new_password: z.string().min(1).max(512),
}).strict();

const nativeHumanPasswordResetSchema = nativeHumanChallengeVerificationSchema.extend({
  new_password: z.string().min(1).max(512),
}).strict();

const nativeInitialAdminSchema = z.object({
  email: z.string().trim().min(3).max(320),
  repository: z.object({
    logicalKey: z.string().trim().min(1).max(64),
    displayName: z.string().trim().min(1).max(256),
    normalizedRemoteIdentity: z.string().trim().min(1).max(1024),
    defaultBranch: z.string().trim().min(1).max(255),
  }).strict(),
}).strict();

const nativePasswordRecoveryStartSchema = z.object({ email: z.string().trim().min(3).max(320) }).strict();
const nativePasswordRecoveryCompleteSchema = nativeHumanChallengeVerificationSchema.extend({
  new_password: z.string().min(1).max(512),
}).strict();

const revokeSchema = z.object({
  reason: z.enum(["ADMIN_REQUEST", "DEVICE_LOST", "DEVICE_REPLACED", "SECURITY_RESPONSE"]).nullable().optional(),
}).strict();

const devicePathSchema = z.object({ deviceId: uuid }).strict();
const enrollmentRequestPathSchema = z.object({ requestId: uuid }).strict();
const controlSessionPathSchema = z.object({ sessionId: uuid }).strict();
const goalBindingReadbackQuerySchema = z.object({ codexGoalId: z.string().trim().min(1).max(256).optional(), readbackVersion: z.coerce.number().int().refine(value => value === 1 || value === 2, "readbackVersion must be 1 or 2").optional() }).strict();
const freshSessionDiscoveryQuerySchema = z.object({ workspaceId: uuid.optional(), repositoryId: uuid.optional(), projectRef: z.string().trim().min(1).max(256).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u).optional() }).strict();
const freshSessionWorkContextQuerySchema = z.object({ workspaceId: uuid, sessionId: uuid, deviceId: uuid.optional() }).strict();
const materialAuthorizationPathSchema = z.object({ approvalRef: z.string().trim().min(1).max(256) }).strict();
const materialAuthorizationReadbackQuerySchema = z.object({
  workspaceId: uuid,
  sessionId: uuid,
  deviceId: uuid.optional(),
  goalId: uuid,
  operation: z.string().trim().min(1).max(256),
  scopeDigest: z.string().regex(/^[a-f0-9]{64}$/iu),
  targetDigest: z.string().regex(/^[a-f0-9]{64}$/iu).optional(),
  planDigest: z.string().regex(/^[a-f0-9]{64}$/iu).optional(),
  authorityRevision: z.coerce.number().int().positive(),
}).strict();
const materialAuthorizationConsumeSchema = z.object({
  workspaceId: uuid,
  sessionId: uuid,
  deviceId: uuid,
  goalId: uuid,
  operation: z.string().trim().min(1).max(256),
  scopeDigest: z.string().regex(/^[a-f0-9]{64}$/iu),
  targetDigest: z.string().regex(/^[a-f0-9]{64}$/iu).nullable().optional(),
  planDigest: z.string().regex(/^[a-f0-9]{64}$/iu).nullable().optional(),
  authorityRevision: z.coerce.number().int().positive(),
  consumedBy: z.string().trim().min(1).max(256),
  consumptionRef: z.string().trim().min(1).max(256),
}).strict();
const materialOperationEventPathSchema = z.object({ workspaceId: uuid, eventId: uuid }).strict();
const materialOperationEventListQuerySchema = z.object({ sessionId: uuid, deviceId: uuid }).strict();
const materialOperationEventRequestSchema = z.object({
  sessionId: uuid,
  deviceId: uuid,
  repositoryId: uuid,
  goalId: uuid,
  operation: z.string().trim().min(1).max(256),
  authorityRevision: z.coerce.number().int().positive(),
  targetDescription: z.string().trim().min(1).max(2048),
  scopeDescription: z.string().trim().min(1).max(2048),
  planDescription: z.string().trim().min(1).max(2048),
}).strict();
const materialOperationEventApprovalSchema = z.object({
  sessionId: uuid,
  deviceId: uuid,
  repositoryId: uuid,
  goalId: uuid,
  operation: z.string().trim().min(1).max(256),
  scopeDigest: z.string().regex(/^[a-f0-9]{64}$/iu),
  targetDigest: z.string().regex(/^[a-f0-9]{64}$/iu),
  planDigest: z.string().regex(/^[a-f0-9]{64}$/iu),
  authorityRevision: z.coerce.number().int().positive(),
  targetDescription: z.string().trim().min(1).max(2048),
  scopeDescription: z.string().trim().min(1).max(2048),
  planDescription: z.string().trim().min(1).max(2048),
  confirmed: z.literal(true),
}).strict();
const materialOperationEventSessionSchema = z.object({ sessionId: uuid, deviceId: uuid }).strict();
const materialOperationEventRevokeSchema = z.object({
  sessionId: uuid,
  deviceId: uuid,
  reason: z.string().trim().min(1).max(256),
}).strict();
const capabilityPathSchema = z.object({ capabilityId: uuid }).strict();
const controlSessionCreateSchema = z.object({
  deviceId: uuid,
  workspaceId: uuid,
  projectRef: z.string().trim().min(1).max(256),
  expectedSessionId: uuid.optional(),
}).strict();
const projectRefSchema = z.object({ projectRef: z.string().trim().min(1).max(256) }).strict();
const repositoryBindSchema = z.object({ repositoryId: uuid }).strict();
const activeGoalSchema = z.object({ activeGoalRef: z.string().trim().min(1).max(256) }).strict();
const capabilityIssueSchema = z.object({ ttlSeconds: z.number().int().min(1).max(900).optional() }).strict();
const endpointSchema = z.object({ endpointIdentity: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/) }).strict();
const managedTransportBootstrapSchema = z.object({
  sessionId: uuid,
  endpointIdentity: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/),
}).strict();
const discoveryExchangeSchema = endpointSchema;
const desktopLeaseScopeSchema = z.object({ organizationId: uuid, workspaceId: uuid, membershipId: uuid }).strict();
const desktopPolicyUpdateSchema = z.object({ organizationId: uuid, desktopConcurrentLimit: z.number().int().min(1).max(32) }).strict();
const desktopPolicyQuerySchema = z.object({ organizationId: uuid }).strict();
const capabilityPolicyUpdateSchema = z.object({
  organizationId: uuid,
  expectedRevision: z.number().int().min(0),
  overrides: z.array(z.object({ capabilityId: z.string().trim().min(1).max(128), effect: z.enum(["ALLOW", "RESTRICT"]) }).strict()).max(32),
}).strict();
const capabilityPolicyQuerySchema = z.object({ organizationId: uuid }).strict();
const goalVersionCreateSchema = z.object({ goalId: uuid, workspaceId: uuid, version: z.number().int().positive(), contractPayload: z.unknown(), contractSchemaVersion: z.number().int().positive(), status: z.enum(["DRAFT", "ACTIVE", "SUPERSEDED", "ARCHIVED"]).optional() }).strict();
const goalBindingRequestSchema = z.object({ workspaceId: uuid, sessionId: uuid, goalId: uuid, goalVersionId: uuid, expectedAuthorityRevision: z.number().int().positive(), repositoryId: uuid, canonicalRemoteIdentity: z.string().min(1), branch: z.string().min(1), inheritedHead: z.string().min(1), inheritedStatusDigest: z.string().min(1), predecessorBindingId: uuid.optional() }).strict();
const executionScopeApprovalCreateSchema = z.object({
  workspaceId: uuid, goalVersionId: uuid, repositoryBindingId: uuid,
  planPayload: z.unknown(), allowedRelativePaths: z.array(z.string()).min(1).max(2_048),
  firstExecutionJobId: uuid.optional(),
}).strict();
const goalVersionTransitionSchema = z.object({ workspaceId: uuid, toStatus: z.enum(["DRAFT", "ACTIVE", "SUPERSEDED", "ARCHIVED"]), changeReason: z.string().trim().min(1), diffDigest: z.string().regex(/^[a-f0-9]{64}$/i), evidenceValidityImpact: z.string().trim().min(1), planInvalidationAssessment: z.string().trim().min(1) }).strict();
const goalLifecyclePathSchema = z.object({ goalId: uuid }).strict();
const goalLifecycleQuerySchema = z.object({ workspaceId: uuid }).strict();
const semanticGoalWriteSchema = z.object({ workspaceId: uuid }).passthrough();
const semanticGoalReadSchema = z.object({ workspaceId: uuid }).strict();
const attestedGoalEvidenceContextSchema = z.object({ workspaceId: uuid, sessionId: uuid.optional() }).strict();
const candidateGoalEvidenceReadbackSchema = attestedGoalEvidenceContextSchema.extend({ jobId: uuid.optional(), executionRunId: uuid.optional() })
  .refine(value => (!value.jobId && !value.executionRunId) || Boolean(value.sessionId && value.jobId && value.executionRunId), "candidate context requires exact session + Job + Run");
const goalVcltQuerySchema = z.object({ workspaceId: uuid, evidenceMaxAgeMs: z.coerce.number().int().min(0).max(86_400_000).optional() }).strict();
const orphanedGoalRecoveryQuerySchema = z.object({
  workspaceId: uuid,
  providerGoalId: z.string().trim().min(1).max(256),
  providerThreadId: z.string().trim().min(1).max(512),
}).strict();
const writerLeaseRecoveryQuerySchema = z.object({ workspaceId: uuid, repositoryBindingId: z.string().trim().min(1).max(128) }).strict();
const writerLeaseAuthorityQuerySchema = writerLeaseRecoveryQuerySchema;
const writerLeaseRecoverySchema = z.object({
  workspaceId: uuid,
  repositoryBindingId: z.string().trim().min(1).max(128),
  leaseId: z.string().trim().min(1).max(128),
  expectedEpoch: z.number().int().positive(),
  expectedFencingToken: z.number().int().positive(),
  expectedLeaseDigest: z.string().regex(/^[a-f0-9]{64}$/),
  canonicalHead: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  canonicalStatusDigest: z.string().regex(/^[a-f0-9]{64}$/),
  fencedWorktreeDigests: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(256),
  overlappingPaths: z.array(z.string().trim().min(1).max(512)).max(256),
  idempotencyKey: z.string().trim().min(1).max(128),
}).strict();
const writerLeaseReleaseSchema = z.object({
  workspaceId: uuid,
  repositoryBindingId: z.string().trim().min(1).max(128),
  leaseId: z.string().trim().min(1).max(128),
  expectedEpoch: z.number().int().positive(),
  expectedFencingToken: z.number().int().positive(),
  expectedLeaseDigest: z.string().regex(/^[a-f0-9]{64}$/),
  terminalProofDigest: z.string().regex(/^[a-f0-9]{64}$/),
  canonicalHead: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  changedPathsDigest: z.string().regex(/^[a-f0-9]{64}$/),
  executionStatus: z.enum(["completed", "interrupted", "failed", "cancelled"]).optional(),
  testSummary: z.string().trim().min(1).max(512).nullable().optional(),
  buildSummary: z.string().trim().min(1).max(512).nullable().optional(),
  candidateContentDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  terminalAt: z.string().datetime({ offset: true }).optional(),
}).strict();
const writerLeaseIntegrationReleaseSchema = writerLeaseReleaseSchema.extend({
  goalId: uuid,
  jobId: uuid,
  executionRunId: uuid,
  integrationCustodyRevision: z.number().int().positive(),
  candidateContentDigest: z.string().regex(/^[a-f0-9]{64}$/i),
}).strict();
const goalTerminalizationSchema = z.object({ workspaceId: uuid, sessionId: uuid, deviceId: uuid, membershipId: uuid, repositoryId: uuid, expectedAuthorityRevision: z.number().int().positive(), expectedHead: z.string().trim().min(1), providerGoalId: z.string().trim().min(1), providerThreadId: z.string().trim().min(1), providerState: z.literal("BLOCKED"), terminalizationMode: z.enum(["BOUND_GOAL", "ADMINISTRATIVE_PRE_BINDING_RECOVERY"]).optional(), reason: z.string().trim().min(1), idempotencyKey: z.string().trim().min(1) }).strict();
const goalSuccessorSchema = z.object({ workspaceId: uuid, predecessorProviderGoalId: z.string().trim().min(1), predecessorProviderThreadId: z.string().trim().min(1), successorProviderGoalId: z.string().trim().min(1), successorProviderThreadId: z.string().trim().min(1), successorProviderState: z.literal("ACTIVE"), goalGitCustodyId: uuid.optional(), goalGitCustodyRevision: z.number().int().positive().optional(), goalGitCustodyIdentityDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(), reason: z.string().trim().min(1), idempotencyKey: z.string().trim().min(1) }).strict();
const goalGitCustodyReadbackQuerySchema = z.object({ workspaceId: uuid, custodyId: uuid.optional(), revision: z.number().int().positive().optional() }).strict();
const engineeringExecutionPmAcceptanceSchema = z.object({
  workspaceId: uuid,
  goalId: uuid,
  executionRunId: uuid,
  terminalProofDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  reviewedCandidate: z.object({
    custodyRevision: z.number().int().positive(),
    baselineCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i),
    escrowDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
    candidateContentDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
    diffSha256: z.string().regex(/^[a-f0-9]{64}$/i),
    changedPathsDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  }).strict().superRefine((candidate, context) => {
    if ((candidate.escrowDigest === undefined) === (candidate.candidateContentDigest === undefined)) {
      context.addIssue({ code: "custom", path: [], message: "exactly one V1 escrow or V2 candidate content identity is required" });
    }
  }),
  decision: z.enum(["ACCEPTED", "ACCEPTED_WITH_DECLARED_LIMITS", "NOT_ACCEPTED"]),
  acceptedClaimCeiling: z.enum(["NO_LOCAL_REPO_CLAIM", "IDENTIFIED_ONLY", "PARTIAL_REPO_EVIDENCE", "FRESH_REPO_EVIDENCE", "VERIFIED_EVIDENCE", "EXECUTION_EVIDENCE"]).nullable(),
  verificationId: uuid,
  evidenceItemIds: z.array(uuid).min(1).max(64),
  idempotencyKey: z.string().trim().min(1).max(256),
}).strict().superRefine((value, context) => {
  const accepting = value.decision === "ACCEPTED" || value.decision === "ACCEPTED_WITH_DECLARED_LIMITS";
  if (accepting && value.acceptedClaimCeiling === null) {
    context.addIssue({ code: "custom", path: ["acceptedClaimCeiling"], message: "accepting decisions require an accepted claim ceiling" });
  }
  if (!accepting && value.acceptedClaimCeiling !== null) {
    context.addIssue({ code: "custom", path: ["acceptedClaimCeiling"], message: "NOT_ACCEPTED cannot carry an accepted claim ceiling" });
  }
});
const engineeringExecutionPmAcceptanceReadbackSchema = z.object({ workspaceId: uuid, executionRunId: uuid }).strict();
const acceptedCandidateEscrowCompositionSchema = z.object({
  workspaceId: uuid,
  executionRunId: uuid,
  terminalProofDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  changedPaths: z.array(z.string().trim().min(1).max(512)).min(1).max(2_048),
  files: z.array(z.object({
    path: z.string().min(1).max(512),
    byteLength: z.number().int().min(0).max(32 * 1024 * 1024),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  }).strict()).min(1).max(2_048),
  idempotencyKey: z.string().trim().min(1).max(256),
}).strict().superRefine((value, context) => {
  if (value.changedPaths.length !== value.files.length
    || new Set(value.changedPaths).size !== value.changedPaths.length
    || new Set(value.files.map(file => file.path)).size !== value.files.length
    || JSON.stringify([...value.changedPaths].sort()) !== JSON.stringify(value.files.map(file => file.path).sort())) {
    context.addIssue({ code: "custom", path: ["files"], message: "file identity projection must exactly match changedPaths" });
  }
  if (value.files.reduce((total, file) => total + file.byteLength, 0) > 32 * 1024 * 1024) {
    context.addIssue({ code: "custom", path: ["files"], message: "candidate file identity bytes exceed the bounded total" });
  }
});
const acceptedCandidateEscrowReadbackSchema = z.object({ workspaceId: uuid, executionRunId: uuid }).strict();
const externalDurableEscrowAdmissionCompositionSchema = z.object({
  workspaceId: uuid,
  executionRunId: uuid,
  idempotencyKey: z.string().trim().min(1).max(256),
  evidence: z.unknown(),
}).strict();
const externalDurableEscrowAdmissionReadbackSchema = z.object({ workspaceId: uuid, executionRunId: uuid }).strict();
const deploymentCustodyReadbackQuerySchema = z.object({
  deploymentId: z.string().trim().min(1).max(256).optional(),
  sourceCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i).optional(),
}).strict();
const engineeringIntentIdSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
const engineeringIntentCreateSchema = z.object({ organizationId: uuid, workspaceId: uuid, payload: z.unknown(), payloadDigest: z.string().regex(/^[a-f0-9]{64}$/i) }).strict();
const engineeringProposalDecisionSchema = z.object({
  baseRevision: z.number().int().positive(),
  frozenScopeDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  incomingSemanticIdentityDigest: z.string().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
  requestedDisposition: z.enum(["DISCOVERY", "OPTIONAL", "REQUIRED_CHANGE"]).optional(),
  promotionBasis: z.enum(["NEW_EVIDENCE", "MATERIAL_CONTRADICTION", "ACCEPTANCE_GAP", "MATERIAL_RISK"]).nullable().optional(),
  evidenceReferences: z.array(z.string().trim().min(1).max(512)).max(256).optional(),
  materiality: z.enum(["REVERSIBLE", "MATERIAL"]).optional(),
  proposalSource: z.string().trim().min(1).max(256).nullable().optional(),
}).strict();
const engineeringProposalDecisionRecordSchema = z.object({ organizationId: uuid, workspaceId: uuid, expectedCurrentRevision: z.number().int().positive(), proposalDigest: z.string().regex(/^[a-f0-9]{64}$/i), proposalDecision: engineeringProposalDecisionSchema }).strict();
const engineeringIntentRevisionSchema = z.object({ organizationId: uuid, workspaceId: uuid, expectedCurrentRevision: z.number().int().positive(), payload: z.unknown(), payloadDigest: z.string().regex(/^[a-f0-9]{64}$/i), proposalDecision: engineeringProposalDecisionSchema.optional() }).strict();
const engineeringIntentReadbackQuerySchema = z.object({ workspaceId: uuid }).strict();
const engineeringIntentGoalLinkSchema = z.object({ organizationId: uuid, workspaceId: uuid, expectedCurrentRevision: z.number().int().positive(), goalId: uuid }).strict();
const engineeringWorkStatusQuerySchema = z.object({
  workspaceId: uuid,
  sessionId: uuid,
  intentId: engineeringIntentIdSchema,
  deviceId: uuid.optional(),
  // The discriminator is explicit: omitted is the legacy V1 repo-only proof.
  // Worktree fields never upgrade an observation to V2 implicitly.
  proofVersion: z.enum(["V1", "V2"]).optional(),
  repositoryId: uuid.optional(),
  goalId: uuid.optional(),
  goalVersionId: uuid.optional(),
  goalRepoBindingId: uuid.optional(),
  currentBranch: z.string().trim().min(1).max(255).regex(/^[A-Za-z0-9._/-]+$/).optional(),
  currentHead: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i).optional(),
  currentStatusDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  worktreePathDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  worktreeDevice: z.string().trim().min(1).max(256).optional(),
  worktreeInode: z.string().trim().min(1).max(256).optional(),
  worktreeLocationRevision: z.coerce.number().int().positive().optional(),
  // Accept the explicit `currentWorktree*` spelling as a wire-compatible
  // alias; canonical signing always uses WorktreeIdentityProjection.
  currentWorktreePathDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  currentWorktreeDevice: z.string().trim().min(1).max(256).optional(),
  currentWorktreeInode: z.string().trim().min(1).max(256).optional(),
  currentWorktreeLocationRevision: z.coerce.number().int().positive().optional(),
  observationRequestId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u).optional(),
  observationNonce: z.string().regex(/^[A-Za-z0-9_-]{8,256}$/u).optional(),
  observationIssuedAt: z.string().datetime({ offset: true }).optional(),
  observationDeviceKeySignature: z.string().regex(/^[A-Za-z0-9_-]{86}$/u).optional(),
}).strict();
const pmBootstrapQuerySchema = z.object({ intentId: engineeringIntentIdSchema, workspaceId: uuid }).strict();
const genesisAdmissionSchema = z.object({ operationId: uuid, organizationId: uuid, workspaceId: uuid, repositoryId: uuid, sessionId: uuid, deviceId: uuid, membershipId: uuid, goalId: uuid.optional(), goalVersionId: uuid.optional(), goalVersion: z.number().int().positive().optional(), goalContractDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(), goalContractPayload: z.unknown().optional(), goalContractSchemaVersion: z.number().int().positive().optional(), goalRef: z.string().trim().min(1).max(256).optional(), goalRepoBindingId: uuid.optional(), expectedAuthorityRevision: z.number().int().positive(), canonicalRemoteIdentity: z.string().trim().min(1).max(2048), branch: z.string().trim().min(1).max(255), inheritedHead: z.string().trim().min(1).max(256), inheritedStatusDigest: z.string().regex(/^[a-f0-9]{64}$/), providerGoalId: z.string().trim().min(1).max(256).optional(), providerThreadId: z.string().trim().min(1).max(512).optional(), providerThreadBindingId: uuid.optional(), providerAttestationId: uuid.optional(), providerEvidenceDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(), deviceRepositoryLocationId: uuid, deviceRepositoryLocationRevision: z.number().int().positive(), deviceRepositoryPathDigest: z.string().regex(/^[a-f0-9]{64}$/), deviceRepositoryObservedAt: z.string().datetime({ offset: true }), proofRequestId: uuid, proofNonce: z.string().regex(/^[A-Za-z0-9_-]{8,256}$/), proofIssuedAt: z.string().datetime({ offset: true }), linkReadyIntent: z.literal(true).optional(), deviceProofDigest: z.string().regex(/^[a-f0-9]{64}$/), deviceKeySignature: z.string().regex(/^[A-Za-z0-9_-]{80,128}$/).optional(), requestDigest: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict();
const engineeringExecutionJobClaimSchema = z.object({ workspaceId: uuid, sessionId: uuid, deviceId: uuid, includeUnstartedRecovery: z.literal(true).optional() }).strict();
const orphanDispositionApplySchema = z.object({ workspaceId: uuid, evidence: z.unknown() }).strict();
const unstartedWriterRecoveryAuthorizationSchema = z.object({
  workspaceId: uuid, sessionId: uuid, deviceId: uuid, repositoryBindingId: uuid,
  executionRunId: uuid, predecessorLeaseId: uuid, scopeApprovalId: uuid,
  scopeDigest: z.string().regex(/^[a-f0-9]{64}$/),
  expectedHead: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  allowedRelativePaths: z.array(z.string().min(1).max(512)).min(1).max(MAX_REQUESTED_PATHS),
  expectedPolicyRevision: z.number().int().min(0),
  recoveryStage: z.union([z.literal(1), z.literal(2)]).optional(),
  expiresAt: z.string().datetime({ offset: true }).transform(value => new Date(value)),
}).strict();
const executionRunRecoveryQuerySchema = z.object({
  workspaceId: uuid,
  sessionId: uuid,
  executionRunId: uuid,
  mode: z.literal("dispatched-reconciliation").optional(),
}).strict();
const engineeringExecutionJobTerminalResultSchema = z.object({
  workspaceId: uuid,
  deviceId: uuid,
  repositoryBindingId: uuid,
  executionRunId: uuid,
  writerLeaseId: z.string().trim().min(1).max(256),
  status: z.enum(["COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"]),
  finalHead: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i),
  changedPaths: z.array(z.string().min(1).max(512)).max(10_000).optional(),
  changedPathsDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  terminalProofDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  candidateContentDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  testSummary: z.string().trim().min(1).max(512).nullable().optional(),
  buildSummary: z.string().trim().min(1).max(512).nullable().optional(),
  failureReason: z.string().max(2_048).nullable().optional(),
}).strict();
const providerGoalAdoptionSchema = z.object({
  organizationId: uuid,
  workspaceId: uuid,
  planloopGoalRef: z.string().trim().min(1).max(256),
  providerGoalId: z.string().trim().min(1).max(256),
  providerThreadId: z.string().trim().min(1).max(512),
  sessionId: uuid,
  deviceId: uuid,
  membershipId: uuid,
  repositoryId: uuid,
  expectedAuthorityRevision: z.number().int().positive(),
  canonicalRemoteIdentity: z.string().trim().min(1).max(2048),
  branch: z.string().trim().min(1).max(255),
  inheritedHead: z.string().trim().min(1).max(256),
  inheritedStatusDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  continuationCandidateDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  providerAttestationRequest: z.unknown(),
}).strict();
const genericProviderGoalAdoptionSchema = z.object({
  organizationId: uuid,
  workspaceId: uuid,
  goalId: uuid,
  goalVersionId: uuid,
  goalVersion: z.number().int().positive(),
  goalRepoBindingId: uuid,
  providerGoalId: z.string().trim().min(1).max(256),
  providerThreadId: z.string().trim().min(1).max(512),
  sessionId: uuid,
  deviceId: uuid,
  membershipId: uuid,
  repositoryId: uuid,
  expectedAuthorityRevision: z.number().int().positive(),
  canonicalRemoteIdentity: z.string().trim().min(1).max(2048),
  branch: z.string().trim().min(1).max(255),
  inheritedHead: z.string().trim().min(1).max(256),
  inheritedStatusDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  goalContractDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  providerAttestationRequest: z.unknown(),
  includeCapabilityPolicyV2: z.literal(true).optional(),
}).strict();
const repositoryDeclarationSchema = z.object({
  organizationId: uuid,
  workspaceId: uuid,
  membershipId: uuid,
  deviceId: uuid,
  logicalKey: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(256),
  canonicalAlias: z.string().trim().min(1).max(64),
  synonyms: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  normalizedRemoteIdentity: z.string().trim().min(1).max(1024),
  defaultBranch: z.string().trim().min(1).max(255),
  canonicalRepoPathHash: z.string().regex(/^[a-f0-9]{64}$/i),
  repositoryId: uuid.optional(),
  expectedRegistryRevision: z.number().int().positive().optional(),
  expectedLocationRevision: z.number().int().positive().optional(),
  initialLocationOnly: z.literal(true).optional(),
  expectedCanonicalRepoPathHash: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  observedAt: z.string().datetime({ offset: true }).optional(),
}).strict();
const repositoryDiscoveryQuerySchema = z.object({ workspaceId: uuid, deviceId: uuid }).strict();
const repositoryBindLocalSchema = z.object({
  organizationId: uuid,
  workspaceId: uuid,
  membershipId: uuid,
  deviceId: uuid,
  sessionId: uuid,
  repositoryId: uuid,
  expectedLocationRevision: z.number().int().positive(),
  expectedRegistryRevision: z.number().int().positive(),
  expectedAuthorityRevision: z.number().int().positive(),
}).strict();

export interface MembershipResolutionDiagnostic {
  identityOrganizationMatchesRequest: boolean;
  userResolved: boolean;
  membershipActive: boolean;
  membershipIdPresent: boolean;
  requestedMembershipMatches: boolean;
}
const ownerSubjectRebindSchema = z.object({ operationId: uuid }).strict();
const providerBindingReconciliationSchema = z.object({ operationId: uuid }).strict();
const platformBootstrapSchema = z.object({ operationId: uuid, organizationSlug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/), organizationDisplayName: z.string().trim().min(1).max(256), workspaceSlug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/), workspaceDisplayName: z.string().trim().min(1).max(256) }).strict();
const bootstrapOauthStartSchema = platformBootstrapSchema;
const bootstrapOauthCallbackSchema = z.object({ code: z.string().trim().min(1).max(8_192).optional(), state: z.string().trim().min(1).max(1_024).optional(), error: z.string().trim().min(1).max(256).optional(), error_description: z.string().trim().max(1_024).optional() }).strict();
const projectsCreateSchema = z.object({ workspaceId: uuid, name: z.string().trim().min(1).max(120) }).strict();
const projectsQuerySchema = z.object({ workspaceId: uuid, limit: z.coerce.number().int().min(1).max(100).default(50) }).strict();
const projectPathSchema = z.object({ projectId: uuid }).strict();
const projectCardCreateSchema = z.object({ workspaceId: uuid, title: z.string().trim().min(1).max(120) }).strict();
const projectCardBatchDeleteSchema = z.object({ workspaceId: uuid, cardIds: z.array(uuid).min(1).max(100) }).strict().superRefine((value, context) => {
  if (new Set(value.cardIds).size !== value.cardIds.length) context.addIssue({ code: z.ZodIssueCode.custom, path: ["cardIds"], message: "cardIds must not contain duplicates" });
});

function bearer(request: { headers: { authorization?: unknown } }): string {
  const raw = request.headers.authorization;
  if (typeof raw !== "string" || !raw.startsWith("Bearer ") || raw.slice("Bearer ".length).length === 0) {
    throw new CloudDomainError("MISSING_BEARER_TOKEN", "bearer access token is required", 401);
  }
  return raw.slice("Bearer ".length);
}

function capabilityBearer(request: { headers: { authorization?: unknown } }): string {
  const raw = request.headers.authorization;
  if (typeof raw !== "string") {
    throw new CloudDomainError("CAPABILITY_REQUIRED", "readonly capability is required", 401);
  }
  const match = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(raw);
  if (!match) throw new CloudDomainError("CAPABILITY_INVALID", "readonly capability is invalid", 401);
  return match[1];
}

function cloudflareAccessAssertion(request: { headers: { [key: string]: string | string[] | undefined } }): string {
  const raw = request.headers["cf-access-jwt-assertion"];
  if (typeof raw !== "string" || raw.length === 0) {
    throw new CloudDomainError("ACCESS_ASSERTION_REQUIRED", "Cloudflare Access assertion is required", 401);
  }
  return raw;
}

function operatorKey(request: { headers: { [key: string]: string | string[] | undefined } }): string {
  const raw = request.headers["x-planloop-operator-key"];
  if (typeof raw !== "string" || raw.length === 0) {
    throw new CloudDomainError("OPERATOR_KEY_REQUIRED", "operator key is required", 403);
  }
  return raw;
}

function operatorOperationId(request: { headers: { [key: string]: string | string[] | undefined } }): string {
  const raw = request.headers["x-planloop-operator-operation-id"];
  if (typeof raw !== "string" || raw.length === 0) {
    throw new CloudDomainError("OPERATOR_OPERATION_ID_REQUIRED", "operator operation id is required", 403);
  }
  return raw;
}

function asCloudError(error: unknown, fallbackCode: string, fallbackStatus = 400): CloudDomainError {
  if (error instanceof CloudDomainError) return error;
  if (error instanceof z.ZodError) return new CloudDomainError("INVALID_REQUEST", "request validation failed", 400);
  return new CloudDomainError(fallbackCode, "cloud operation failed", fallbackStatus);
}

const nativeHumanPasswordDiagnosticCodes = new Set([
  "INVALID_REQUEST",
  "HUMAN_AUTH_DISABLED",
  "HUMAN_AUTH_CONFIGURATION_INVALID",
  "HUMAN_AUTH_PERSISTENCE_UNAVAILABLE",
  "PASSWORD_AUTH_PERSISTENCE_UNAVAILABLE",
  "HUMAN_AUTH_REQUEST_INVALID",
  "HUMAN_AUTH_EMAIL_INVALID",
  "HUMAN_AUTH_TRANSACTION_INVALID",
  "HUMAN_AUTH_STATE_INVALID",
  "HUMAN_AUTH_PASSWORD_REPLAY",
  "PASSWORD_AUTH_DISABLED",
  "PASSWORD_AUTH_INVALID",
  "PASSWORD_AUTH_LOCKED",
  "PASSWORD_AUTH_REJECTED",
]);

function nativeHumanPasswordDiagnosticCode(code: string): string {
  return nativeHumanPasswordDiagnosticCodes.has(code) ? code : "PASSWORD_AUTH_REJECTED";
}

function parseOAuthForm(body: unknown): unknown {
  if (typeof body === "string") {
    const values = Object.fromEntries(new URLSearchParams(body).entries());
    return values;
  }
  return body;
}

function wantsJson(request: { headers: { accept?: unknown } }): boolean {
  return typeof request.headers.accept === "string" && request.headers.accept.toLowerCase().includes("application/json");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

function verificationPageShell(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body><main>${body}</main></body></html>`;
}

function renderEmailVerificationPage(transactionId: string, state: string): string {
  return verificationPageShell(
    "Verify your PlanLoop account",
    `<h1>Sign in to PlanLoop</h1><p>Use your PlanLoop email and password.</p><form method="post" action="/v1/auth/human/password" autocomplete="on"><input type="hidden" name="transaction_id" value="${escapeHtml(transactionId)}"><input type="hidden" name="state" value="${escapeHtml(state)}"><label>Email <input type="email" name="email" required maxlength="320" autocomplete="username"></label><label>Password <input type="password" name="password" required maxlength="512" autocomplete="current-password"></label><button type="submit">Sign in</button></form><hr><p>Need activation or recovery? <a href="/v1/auth/human/verify?transaction_id=${encodeURIComponent(transactionId)}&state=${encodeURIComponent(state)}">Use email verification</a>.</p>`,
  );
}

function renderCodeVerificationPage(transactionId: string, state: string, email: string): string {
  return verificationPageShell(
    "Enter your PlanLoop verification code",
    `<h1>Enter your verification code</h1><p>We sent a code to your email address.</p><form method="post" action="/v1/auth/human/verify/complete" autocomplete="one-time-code"><input type="hidden" name="transaction_id" value="${escapeHtml(transactionId)}"><input type="hidden" name="state" value="${escapeHtml(state)}"><input type="hidden" name="email" value="${escapeHtml(email)}"><label>Verification code <input type="text" name="code" inputmode="numeric" pattern="[0-9]{6}" required maxlength="6" autocomplete="one-time-code"></label><button type="submit">Continue</button></form>`,
  );
}

function renderVerificationErrorPage(): string {
  return verificationPageShell(
    "PlanLoop verification",
    "<h1>Verification could not be completed</h1><p>Please start the sign-in flow again.</p>",
  );
}

function desktopCallbackUrl(redirectUri: string, code: string, state: string): string {
  const callback = new URL(redirectUri);
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", state);
  return callback.toString();
}

async function requireActiveDesktopLease(
  dependencies: Pick<CloudAppDependencies, "desktopConcurrencyStore">,
  scope: { organizationId: string; workspaceId: string; membershipId: string; deviceId: string },
): Promise<void> {
  if (!dependencies.desktopConcurrencyStore) {
    throw new CloudDomainError("RUNTIME_NOT_READY", "desktop concurrency is not configured", 503);
  }
  const devices = await dependencies.desktopConcurrencyStore.listDevices({
    organizationId: scope.organizationId,
    workspaceId: scope.workspaceId,
    membershipId: scope.membershipId,
  });
  const device = devices.find(candidate => candidate.deviceId === scope.deviceId);
  if (!device || device.status !== "ACTIVE" || !device.leaseActive) {
    throw new CloudDomainError("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required", 409);
  }
}

export interface CloudAppDependencies {
  candidateIntegrityApprovedRuntime?: CandidateIntegrityApprovedRuntimeV1 | null;
  providerStore: ProviderCandidateStore;
  deviceStore: DeviceStore;
  controlPlaneStore?: ControlPlaneStore;
  goalBindingPrisma?: PrismaClient;
  engineeringIntentPrisma?: PrismaClient;
  materialAuthorizationPrisma?: PrismaClient;
  projectsPrisma?: PrismaClient;
  /** Existing identity/authority models used by the Cloud administration product surface. */
  cloudAdministrationPrisma?: PrismaClient;
  /** Read-only deployment provenance projection; writes stay in deployment-owned integration code. */
  deploymentCustody?: DeploymentCustodyStore;
  /** Cloud-owned capability catalog and evidence lifecycle. */
  platformCapabilityLifecycle?: PlatformCapabilityLifecycleService;
  /** Usage events and workspace analytics, with retention configured centrally. */
  platformCapabilityUsageAnalytics?: PlatformCapabilityUsageAnalyticsService;
  /** Target-scoped human approvals for Cloud and Native MCP deployments. */
  approvedDeploymentIdentity?: ApprovedDeploymentIdentityStore;
  /** OIDC producer factory; short-lived GitHub/Railway read tokens arrive per request and are never persisted. */
  deploymentCustodyProducerFactory?: DeploymentCustodyProducerFactory;
  /** Read-only target-specific current runtime identity. */
  runtimeDeploymentIdentity?: unknown;
  /** Exact production Railway bindings for Cloud and Native MCP. */
  deploymentTargetBindings?: DeploymentTargetBindingsV1;
  /** Read-only Railway API current-service verification; absent config keeps approvals fail-closed. */
  resolveCurrentDeploymentIdentity?: CurrentDeploymentIdentityLookup;
  /** Read-only build identity loaded from the immutable runtime image artifact. */
  runtimeBuildIdentity?: unknown;
  /** Fixed-scope, redacted native identity readback behind the existing operator trust root. */
  nativeIdentityState?: NativeIdentityStateReader;
  /** Fixed-scope, redacted first-user graph eligibility readback. */
  firstUserEligibility?: FirstUserEligibilityReader;
  authoritySnapshotStore?: AuthoritySnapshotStore;
  desktopConcurrencyStore?: DesktopConcurrencyStore;
  repoLocalAuthorityPrisma?: PrismaClient;
  /** Read-only pre-ControlSession discovery over the existing identity stores. */
  resolveFreshSessionWorkspaces?: (identity: ValidatedCloudIdentity) => Promise<FreshSessionWorkspaceResolution>;
  resolveFreshSessionRepositories?: (identity: ValidatedCloudIdentity, workspaceId: string) => Promise<FreshSessionRepositoryResolution>;
  ownerSubjectRebind?: OwnerSubjectRebindRuntime;
  ownerSubjectReadback?: OwnerSubjectReadbackRuntime;
  providerBindingReconciliation?: ProviderBindingReconciliationRuntime;
  /** Optional first-provider operator verifier; does not consult provider rows. */
  providerBindingReconciliationOperator?: (
    request: { headers: { authorization?: unknown } },
  ) => Promise<ProviderBindingReconciliationOperatorIdentity>;
  platformBootstrap?: PlatformBootstrapRuntime;
  bootstrapOauth?: BootstrapOauthRuntime;
  resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<{ membershipActive: boolean; role: string; membershipId?: string | null; userId?: string | null }>;
  onMembershipResolutionRejected?: (diagnostic: MembershipResolutionDiagnostic) => void;
  readiness?: () => Promise<void>;
  writerLeaseCustody?: WriterLeaseCustodyStore;
  /** Separate Supervisor trust root. Missing configuration keeps orphan disposition fail-closed with 503. */
  orphanDispositionSupervisorVerifier?: OrphanDispositionSupervisorVerifier;
  /** Selects the exact candidate in the second-stage recovery contract. Absent by default. */
  secondStageWriterRecoveryTargetDigest?: string;
  /** Exact Access application audience allowed to reach PM through the original MCP edge. */
  originalMcpCloudflareAudience?: string | null;
  /** Server-owned provider verifier. Absence fails closed; no provider credentials are accepted by this API. */
  externalDurableEscrowProviderVerifier?: ExternalDurableEscrowProviderVerifier;
  managedTransportBootstrap?: ManagedTransportBootstrapRuntime;
  managedRepositoryTransport?: ManagedRepositoryTransport;
  /** PlanLoop-owned native human auth seam; durable store and delivery remain deployment-owned. */
  nativeHumanAuth?: NativeHumanAuthRuntime;
  /** Generic post-commit hook for retiring an endpoint-bound transport. */
  onDeviceRevokedTransport?: (input: DeviceRevokedTransportInput) => Promise<void>;
}

export interface DeviceRevokedTransportInput {
  organizationId: string;
  deviceId: string;
  endpointIdentity: string;
}

async function validateHumanBearer(
  request: { headers: { authorization?: unknown } },
  dependencies: Pick<CloudAppDependencies, "nativeHumanAuth">,
): Promise<ValidatedCloudIdentity> {
  const token = bearer(request);
  if (!dependencies.nativeHumanAuth) {
    throw new CloudDomainError("HUMAN_AUTH_NATIVE_REQUIRED", "PlanLoop native human authentication is required", 503);
  }
  return validateNativePlanLoopHumanBearer(token, dependencies.nativeHumanAuth);
}

async function requirePlatformOwner(
  identity: ValidatedCloudIdentity,
  dependencies: Pick<CloudAppDependencies, "cloudAdministrationPrisma" | "resolveFreshSessionWorkspaces">,
): Promise<string> {
  if (!dependencies.cloudAdministrationPrisma || !dependencies.resolveFreshSessionWorkspaces) {
    throw new CloudDomainError("RUNTIME_NOT_READY", "platform-owner authority is not configured", 503);
  }
  const resolution = await dependencies.resolveFreshSessionWorkspaces(identity);
  if (!["NEW_ONLY", "OLD_ONLY"].includes(resolution.identityResolution)
    || resolution.truncated || !resolution.userId || identity.organizationId.length === 0) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an exact active platform-owner identity is required", 403);
  }
  const user = await (dependencies.cloudAdministrationPrisma as any).user.findUnique({
    where: { id: resolution.userId },
    select: { id: true, active: true },
  });
  if (!user?.active || user.id !== resolution.userId) {
    throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_PROVISIONED", "the identity is not provisioned for PlanLoop Cloud", 403);
  }
  const isPlatformOwner = resolution.workspaces.some(workspace =>
    workspace.organizationId === identity.organizationId
    && workspace.status === "ACTIVE"
    && workspace.role === "platform_operator",
  );
  if (!isPlatformOwner) throw new CloudDomainError("PLATFORM_OWNER_REQUIRED", "an active platform-operator membership is required", 403);
  return user.id;
}

type CapabilityOperationId = keyof typeof CAPABILITY_OPERATION_RUNTIME_IDS;

async function runCloudCapabilityOperation<T>(input: {
  dependencies: CloudAppDependencies;
  identity: ValidatedCloudIdentity;
  workspaceId: string;
  actorUserId: string;
  operationId: CapabilityOperationId;
  requestId: string;
  reportAnalyticsFailure: (errorCode: string) => void;
  execute: () => Promise<T>;
}): Promise<T> {
  const analytics = input.dependencies.platformCapabilityUsageAnalytics;
  const required = requiredCapabilitiesForOperation(input.operationId);
  const runtimes: readonly string[] = CAPABILITY_OPERATION_RUNTIME_IDS[input.operationId];
  if (!analytics || !required?.length || !runtimes.includes("planloop-cloud")) return input.execute();
  const record = async (capabilityId: string, result: "SUCCEEDED" | "FAILED") => {
    try {
      await analytics.recordCloudRuntimeEvent({
        organizationId: input.identity.organizationId,
        workspaceId: input.workspaceId,
        capabilityId,
        operationId: input.operationId,
        eventType: "USED",
        result,
        actorUserId: input.actorUserId,
        requestId: input.requestId,
      });
    } catch (error) {
      input.reportAnalyticsFailure(error instanceof CloudDomainError ? error.code : "CAPABILITY_USAGE_EVENT_WRITE_FAILED");
    }
  };
  let result: T;
  try {
    result = await input.execute();
  } catch (error) {
    await Promise.all(required.map(capabilityId => record(capabilityId, "FAILED")));
    throw error;
  }
  await Promise.all(required.map(capabilityId => record(capabilityId, "SUCCEEDED")));
  return result;
}

type MaterialOperationOwnerDependencies = Pick<
  CloudAppDependencies,
  "controlPlaneStore" | "goalBindingPrisma" | "desktopConcurrencyStore" | "resolveMembership"
>;

async function requireMaterialOperationOwnerScope(
  identity: ValidatedCloudIdentity,
  dependencies: MaterialOperationOwnerDependencies,
  input: {
    workspaceId: string;
    sessionId: string;
    deviceId: string;
    repositoryId?: string;
    goalId?: string;
    authorityRevision?: number;
    requireDesktopLease?: boolean;
  },
): Promise<{
  actorUserId: string;
  membershipId: string;
  session: NonNullable<Awaited<ReturnType<ControlPlaneStore["getSession"]>>>;
}> {
  const store = dependencies.controlPlaneStore;
  if (!store || !dependencies.goalBindingPrisma) {
    throw new CloudDomainError("RUNTIME_NOT_READY", "material operation authority is not configured", 503);
  }
  const membership = await dependencies.resolveMembership(identity, input.workspaceId);
  if (!identity.organizationId || !membership.membershipActive || !membership.membershipId
      || !membership.userId || membership.role !== "workspace_owner") {
    throw new CloudDomainError("MATERIAL_OPERATION_OWNER_REQUIRED", "an active workspace owner is required", 403);
  }
  const session = await store.getSession(input.sessionId);
  if (!session || session.status !== "ACTIVE" || session.organizationId !== identity.organizationId
      || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId
      || session.membershipId !== membership.membershipId || !session.repositoryId || !session.activeGoalRef
      || (input.repositoryId !== undefined && session.repositoryId !== input.repositoryId)
      || (input.authorityRevision !== undefined && session.authorityRevision !== input.authorityRevision)) {
    throw new CloudDomainError("MATERIAL_OPERATION_AUTHORITY_STALE", "material operation does not match the active Cloud session", 401);
  }
  if (store.isDeviceActive && !(await store.isDeviceActive(session.deviceId, session.workspaceId))) {
    throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 401);
  }
  if (!(await store.isRepositoryAssignedToMembership(membership.membershipId, session.repositoryId, session.workspaceId))
      || !(await store.isRepositoryDeclaredForDevice(membership.membershipId, session.repositoryId, session.workspaceId, session.deviceId))) {
    throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository is not authorized for this active device session", 401);
  }
  // Mutation routes defer the lease lock/read to withMaterialOperationSessionLock
  // so approval/cancel operations do not open an independent scope-lock transaction.
  if (input.requireDesktopLease !== false) {
    await requireActiveDesktopLease(dependencies, {
      organizationId: session.organizationId,
      workspaceId: session.workspaceId,
      membershipId: membership.membershipId,
      deviceId: session.deviceId,
    });
  }
  if (input.goalId !== undefined) {
    const goal = await (dependencies.goalBindingPrisma as any).goal.findUnique({
      where: {
        id_organizationId_workspaceId: {
          id: input.goalId,
          organizationId: session.organizationId,
          workspaceId: session.workspaceId,
        },
      },
      select: { id: true, codexGoalId: true, status: true },
    });
    if (!goal || goal.id !== input.goalId || goal.status !== "ACTIVE" || goal.codexGoalId !== session.activeGoalRef) {
      throw new CloudDomainError("MATERIAL_OPERATION_GOAL_MISMATCH", "material operation Goal is outside the active Cloud session", 401);
    }
  }
  return { actorUserId: membership.userId, membershipId: membership.membershipId, session };
}

async function withMaterialOperationSessionLock<T>(
  prisma: PrismaClient,
  expected: {
    organizationId: string;
    workspaceId: string;
    sessionId: string;
    deviceId: string;
    membershipId: string;
    actorUserId: string;
    repositoryId: string;
    activeGoalRef: string;
    authorityRevision: number;
  },
  work: (tx: any, lockedSession: NonNullable<Awaited<ReturnType<ControlPlaneStore["getSession"]>>>) => Promise<T>,
): Promise<T> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await (prisma as any).$transaction(async (tx: any) => {
        const memberships = await tx.$queryRawUnsafe(
          'SELECT "id", "userId", "workspaceId", "role", "status" FROM "Membership" WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid FOR UPDATE',
          expected.membershipId,
          expected.workspaceId,
        );
        if (!Array.isArray(memberships) || memberships.length !== 1
            || memberships[0].userId !== expected.actorUserId
            || memberships[0].role !== "workspace_owner"
            || memberships[0].status !== "ACTIVE") {
          throw new CloudDomainError("MATERIAL_OPERATION_OWNER_REQUIRED", "active workspace owner membership changed", 403);
        }
        const sessions = await tx.$queryRawUnsafe(
          'SELECT "id", "organizationId", "workspaceId", "deviceId", "membershipId", "repositoryId", "activeGoalRef", "authorityRevision", "status" FROM "ControlSession" WHERE "id" = $1::uuid FOR UPDATE',
          expected.sessionId,
        );
        if (!Array.isArray(sessions) || sessions.length !== 1) {
          throw new CloudDomainError("MATERIAL_OPERATION_AUTHORITY_STALE", "active Cloud session was not found", 401);
        }
        const lockedSession = sessions[0];
        if (lockedSession.status !== "ACTIVE"
            || lockedSession.organizationId !== expected.organizationId
            || lockedSession.workspaceId !== expected.workspaceId
            || lockedSession.deviceId !== expected.deviceId
            || lockedSession.membershipId !== expected.membershipId
            || lockedSession.repositoryId !== expected.repositoryId
            || lockedSession.activeGoalRef !== expected.activeGoalRef
            || lockedSession.authorityRevision !== expected.authorityRevision) {
          throw new CloudDomainError("MATERIAL_OPERATION_AUTHORITY_STALE", "Cloud session changed before material authorization", 401);
        }
        // Keep this lease check in the same transaction as the audit-ledger
        // transition. A separate listDevices() transaction can deadlock against
        // the membership/session locks when owner actions arrive concurrently.
        const devices = await tx.$queryRawUnsafe(
          'SELECT "id", "status", "desktopLeaseExpiresAt" FROM "Device" WHERE "id" = $1::uuid AND "organizationId" = $2::uuid AND "workspaceId" = $3::uuid AND "membershipId" = $4::uuid FOR UPDATE',
          expected.deviceId,
          expected.organizationId,
          expected.workspaceId,
          expected.membershipId,
        );
        if (!Array.isArray(devices) || devices.length !== 1
            || devices[0].status !== "ACTIVE"
            || !(devices[0].desktopLeaseExpiresAt instanceof Date)
            || devices[0].desktopLeaseExpiresAt.getTime() <= Date.now()) {
          throw new CloudDomainError("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required", 409);
        }
        return work(tx, lockedSession);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      const candidate = error as { code?: unknown; meta?: { code?: unknown } } | null;
      const prismaCode = typeof candidate?.code === "string" ? candidate.code : "";
      const databaseCode = typeof candidate?.meta?.code === "string" ? candidate.meta.code : "";
      const isSerializationConflict = prismaCode === "P2034"
        || (prismaCode === "P2010" && (databaseCode === "40001" || databaseCode === "40P01"));
      if (!isSerializationConflict) throw error;
      if (attempt === maxAttempts) {
        throw new CloudDomainError(
          "MATERIAL_OPERATION_CONCURRENT_CONFLICT",
          "material operation changed concurrently; refresh Cloud state and retry",
          409,
        );
      }
      await new Promise(resolve => setTimeout(resolve, attempt * 10));
    }
  }
  throw new CloudDomainError("MATERIAL_OPERATION_CONCURRENT_CONFLICT", "material operation changed concurrently; refresh Cloud state and retry", 409);
}

/** Accepts the exact connector grant for PM or Projects. Desktop/device routes keep the human-bearer guard. */
async function validateHumanOrConnectorBearer(
  request: { headers: { authorization?: unknown } },
  dependencies: Pick<CloudAppDependencies, "nativeHumanAuth">,
  scope?: typeof WORKSPACE_MCP_OAUTH_SCOPE,
): Promise<ValidatedCloudIdentity> {
  try {
    return await validateHumanBearer(request, dependencies);
  } catch (error) {
    const runtime = dependencies.nativeHumanAuth;
    const configured = scope === WORKSPACE_MCP_OAUTH_SCOPE
      ? runtime?.config.workspaceMcpOAuthResource
      : (runtime?.config.pmOAuthResource || runtime?.config.workspaceMcpOAuthResource);
    if (!runtime || !configured
        || !(error instanceof CloudDomainError) || error.code !== "ACCESS_TOKEN_NOT_AUTHORIZED") throw error;
    return validateNativePmBearer(bearer(request), runtime, scope);
  }
}

async function validatePmHumanIdentity(
  request: { headers: { authorization?: unknown; "cf-access-jwt-assertion"?: unknown } },
  dependencies: Pick<CloudAppDependencies, "nativeHumanAuth" | "providerStore" | "originalMcpCloudflareAudience">,
): Promise<ValidatedCloudIdentity> {
  const assertion = request.headers["cf-access-jwt-assertion"];
  if (assertion !== undefined && request.headers.authorization === undefined && typeof assertion === "string") {
    return validateOriginalMcpCloudflareIdentity(assertion, dependencies);
  }
  return validateHumanOrConnectorBearer(request, dependencies);
}

async function validateOriginalMcpCloudflareIdentity(
  assertion: string,
  dependencies: Pick<CloudAppDependencies, "providerStore" | "originalMcpCloudflareAudience">,
): Promise<ValidatedCloudIdentity> {
  const expectedAudience = dependencies.originalMcpCloudflareAudience;
  if (!expectedAudience) {
    throw new CloudDomainError("ORIGINAL_MCP_ACCESS_AUDIENCE_NOT_CONFIGURED", "the original MCP Access audience is not configured", 503);
  }
  const identity = await validateCloudflareAccessAssertion(assertion, dependencies.providerStore);
  const claimedAudiences = typeof identity.claims.aud === "string"
    ? [identity.claims.aud]
    : Array.isArray(identity.claims.aud) ? identity.claims.aud : [];
  if (!claimedAudiences.includes(expectedAudience)) {
    throw new CloudDomainError("ACCESS_ASSERTION_AUDIENCE_INVALID", "Cloudflare Access assertion is not for the original MCP application", 401);
  }
  return identity;
}

function assertCloudAdministrationMutationOrigin(request: { headers: Record<string, unknown>; protocol?: string }): void {
  const origin = request.headers.origin;
  // Bearer-only API clients have no ambient browser credentials. Browser
  // mutations must remain same-origin regardless of the authentication factor.
  if (origin === undefined) return;
  const host = request.headers.host;
  const forwardedProto = request.headers["x-forwarded-proto"];
  if (typeof origin !== "string" || typeof host !== "string") {
    throw new CloudDomainError("ADMIN_SAME_ORIGIN_REQUIRED", "same-origin request context is required", 403);
  }
  let parsed: URL;
  try { parsed = new URL(origin); } catch { throw new CloudDomainError("ADMIN_SAME_ORIGIN_REQUIRED", "same-origin request context is required", 403); }
  const expectedProtocol = typeof forwardedProto === "string" && (forwardedProto === "http" || forwardedProto === "https")
    ? `${forwardedProto}:`
    : `${request.protocol ?? "https"}:`;
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.host.toLowerCase() !== host.toLowerCase() || parsed.protocol !== expectedProtocol) {
    throw new CloudDomainError("ADMIN_SAME_ORIGIN_REQUIRED", "same-origin request context is required", 403);
  }
}

function validatedIdentityEmail(identity: ValidatedCloudIdentity): string | null {
  const email = identity.claims.email;
  return typeof email === "string" && email.length <= 320 && email.includes("@") ? email : null;
}

export function buildCloudApp(dependencies: CloudAppDependencies): FastifyInstance {
  const app = Fastify({ logger: false, requestIdHeader: false, genReqId: () => randomUUID() });
  // OAuth token requests use the standards-defined URL-encoded form body. The
  // Cloud app otherwise has no form parser installed and Fastify would reject
  // the request with 415 before the bounded broker can validate it.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => done(null, body),
  );
  app.get("/healthz", async () => ({ status: "ok", service: "planloop-cloud", contractVersion: "1.1" }));

  app.get("/readyz", async (_request, reply) => {
    try {
      await dependencies.readiness?.();
      return reply.send({ status: "ready", service: "planloop-cloud", contractVersion: "1.1" });
    } catch {
      return reply.code(503).send({ error: "NOT_READY" });
    }
  });

  app.get("/v1/admin/runtime/readback", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.cloudAdministrationPrisma || !dependencies.resolveFreshSessionWorkspaces) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "runtime identity readback is not configured", 503);
      }
      z.object({}).strict().parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const resolution = await dependencies.resolveFreshSessionWorkspaces(identity);
      if (
        !["NEW_ONLY", "OLD_ONLY"].includes(resolution.identityResolution)
        || resolution.truncated
        || !resolution.userId
      ) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an exact active workspace administrator identity is required", 403);
      }
      const user = await (dependencies.cloudAdministrationPrisma as any).user.findUnique({
        where: { id: resolution.userId },
        select: { id: true, active: true },
      });
      if (!user?.active || user.id !== resolution.userId) {
        throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_PROVISIONED", "the identity is not provisioned for PlanLoop Cloud", 403);
      }
      const candidate = resolution.workspaces.find((workspace) =>
        workspace.organizationId === identity.organizationId
        && workspace.status === "ACTIVE"
        && ["workspace_owner", "workspace_admin"].includes(workspace.role),
      );
      if (!candidate) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const membership = await dependencies.resolveMembership(identity, candidate.workspaceId);
      if (
        !membership.membershipActive
        || !membership.membershipId
        || !membership.userId
        || membership.membershipId !== candidate.membershipId
        || membership.userId !== user.id
        || !["workspace_owner", "workspace_admin"].includes(membership.role)
      ) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const buildIdentity = parseRuntimeBuildIdentityArtifact(dependencies.runtimeBuildIdentity);
      return reply.send({
        service: "planloop-cloud",
        commitSha: buildIdentity.commitSha,
        branch: buildIdentity.branch,
        sourceRepository: buildIdentity.sourceRepository,
        deployment: buildIdentity.deployment,
        rebindCompatibilityContract: buildIdentity.rebindCompatibilityContract,
        buildIdentityStatus: buildIdentity.status,
      });
    } catch (error) {
      const domain = asCloudError(error, "RUNTIME_IDENTITY_READBACK_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/admin", async (_request, reply) => {
    const page = createCloudAdministrationPage();
    reply
      .header("cache-control", "no-store")
      .header("content-security-policy", `default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; connect-src 'self'; style-src 'nonce-${page.nonce}'; script-src 'nonce-${page.nonce}'`)
      .header("referrer-policy", "no-referrer")
      .header("x-content-type-options", "nosniff")
      .header("x-frame-options", "DENY")
      .type("text/html; charset=utf-8");
    return reply.send(page.html);
  });

  app.get("/admin/callback", async (_request, reply) => {
    const page = createCloudAdministrationPage();
    reply
      .header("cache-control", "no-store")
      .header("content-security-policy", `default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; connect-src 'self'; style-src 'nonce-${page.nonce}'; script-src 'nonce-${page.nonce}'`)
      .header("referrer-policy", "no-referrer")
      .header("x-content-type-options", "nosniff")
      .header("x-frame-options", "DENY")
      .type("text/html; charset=utf-8");
    return reply.send(page.html);
  });

  app.get("/account", async (_request, reply) => {
    const page = createCloudAccountPage();
    reply
      .header("cache-control", "no-store")
      .header("content-security-policy", `default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; connect-src 'self'; style-src 'nonce-${page.nonce}'; script-src 'nonce-${page.nonce}'`)
      .header("referrer-policy", "no-referrer")
      .header("x-content-type-options", "nosniff")
      .header("x-frame-options", "DENY")
      .type("text/html; charset=utf-8");
    return reply.send(page.html);
  });

  app.get("/invitation", async (_request, reply) => {
    const page = createCloudInvitationPage();
    reply
      .header("cache-control", "no-store")
      .header("content-security-policy", `default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; connect-src 'self'; style-src 'nonce-${page.nonce}'; script-src 'nonce-${page.nonce}'`)
      .header("referrer-policy", "no-referrer")
      .header("x-content-type-options", "nosniff")
      .header("x-frame-options", "DENY")
      .type("text/html; charset=utf-8");
    return reply.send(page.html);
  });

  app.get("/v1/account", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 404);
      const identity = await validateNativePlanLoopHumanBearer(bearer(request), dependencies.nativeHumanAuth);
      const principal = await resolveNativeHumanPrincipalFromValidatedBearer(dependencies.nativeHumanAuth, identity);
      return reply.send({ account: { userId: principal.userId, membershipId: principal.membershipId, organizationId: principal.organizationId, email: principal.emailNormalized } });
    } catch (error) {
      const domain = asCloudError(error, "ACCOUNT_READ_REJECTED", 401);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { invitationId: string } }>("/v1/invitations/:invitationId/accept", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.cloudAdministrationPrisma || !dependencies.nativeHumanAuth) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "workspace invitation acceptance is not configured", 503);
      }
      const params = z.object({ invitationId: uuid }).strict().parse(request.params);
      const body = z.object({ email: z.string().min(1).max(320), token: z.string().min(43).max(43) }).strict().parse(request.body);
      const origin = request.headers.origin;
      if (typeof origin === "string" && origin !== new URL(dependencies.nativeHumanAuth.config.issuer).origin) {
        throw new CloudDomainError("INVITATION_ORIGIN_REJECTED", "invitation origin is not authorized", 403);
      }
      const accepted = await acceptWorkspaceInvitation(dependencies.cloudAdministrationPrisma, {
        invitationId: params.invitationId,
        email: body.email,
        token: body.token,
        issuer: dependencies.nativeHumanAuth.config.issuer,
        nativeOrganizationId: dependencies.nativeHumanAuth.config.organizationId,
        subjectHashSecret: dependencies.nativeHumanAuth.config.subjectHashSecret,
      });
      return reply.send({ accepted: accepted.accepted, workspaceName: accepted.workspaceName });
    } catch (error) {
      const domain = asCloudError(error, "INVITATION_ACCEPTANCE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/admin/workspaces", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.cloudAdministrationPrisma || !dependencies.resolveFreshSessionWorkspaces) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "Cloud administration readback is not configured", 503);
      }
      const identity = await validateHumanBearer(request, dependencies);
      const resolution = await dependencies.resolveFreshSessionWorkspaces(identity);
      const user = resolution.userId
        ? await (dependencies.cloudAdministrationPrisma as any).user.findUnique({ where: { id: resolution.userId }, select: { id: true, emailNormalized: true, active: true } })
        : null;
      if (!user?.active) throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_PROVISIONED", "the identity is not provisioned for PlanLoop Cloud", 403);
      return reply.send({
        account: { userId: user.id, email: user.emailNormalized ?? validatedIdentityEmail(identity) },
        workspaces: resolution.workspaces.map((workspace) => ({
          organizationId: workspace.organizationId,
          workspaceId: workspace.workspaceId,
          membershipId: workspace.membershipId,
          displayName: workspace.displayName,
          role: workspace.role,
          status: workspace.status,
        })),
        identityResolution: resolution.identityResolution,
        truncated: resolution.truncated,
      });
    } catch (error) {
      const domain = asCloudError(error, "CLOUD_ADMIN_WORKSPACE_LIST_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string } }>("/v1/admin/workspaces/:workspaceId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.cloudAdministrationPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Cloud administration persistence is not configured", 503);
      const params = z.object({ workspaceId: uuid }).strict().parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const actor = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!actor.membershipActive || !actor.membershipId || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.send(await readCloudAdministrationOverview(dependencies.cloudAdministrationPrisma, {
        actor: { organizationId: identity.organizationId, userId: actor.userId, membershipId: actor.membershipId, role: actor.role },
        workspaceId: params.workspaceId,
        identityEmail: validatedIdentityEmail(identity),
      }));
    } catch (error) {
      const domain = asCloudError(error, "CLOUD_ADMIN_WORKSPACE_READ_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string } }>("/v1/admin/workspaces/:workspaceId/invitations", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.cloudAdministrationPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Cloud administration persistence is not configured", 503);
      const params = z.object({ workspaceId: uuid }).strict().parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const actor = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!actor.membershipActive || !actor.membershipId || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.send(await listWorkspaceInvitations(dependencies.cloudAdministrationPrisma, {
        actor: { organizationId: identity.organizationId, userId: actor.userId, membershipId: actor.membershipId, role: actor.role },
        workspaceId: params.workspaceId,
      }));
    } catch (error) {
      const domain = asCloudError(error, "CLOUD_ADMIN_INVITATION_READ_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { workspaceId: string } }>("/v1/admin/workspaces/:workspaceId/invitations", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.cloudAdministrationPrisma || !dependencies.nativeHumanAuth?.delivery) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "workspace invitation delivery is not configured", 503);
      }
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ workspaceId: uuid }).strict().parse(request.params);
      const body = z.object({ email: z.string().min(1).max(320), role: z.enum(["workspace_owner", "workspace_admin", "workspace_member"]) }).strict().parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const actor = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!actor.membershipActive || !actor.membershipId || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.code(201).send(await createWorkspaceInvitation(dependencies.cloudAdministrationPrisma, {
        actor: { organizationId: identity.organizationId, userId: actor.userId, membershipId: actor.membershipId, role: actor.role },
        workspaceId: params.workspaceId,
        email: body.email,
        role: body.role,
        issuer: dependencies.nativeHumanAuth.config.issuer,
        nativeOrganizationId: dependencies.nativeHumanAuth.config.organizationId,
        subjectHashSecret: dependencies.nativeHumanAuth.config.subjectHashSecret,
        delivery: dependencies.nativeHumanAuth.delivery,
      }));
    } catch (error) {
      const domain = asCloudError(error, "CLOUD_ADMIN_INVITATION_CREATE_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { workspaceId: string; invitationId: string } }>("/v1/admin/workspaces/:workspaceId/invitations/:invitationId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.cloudAdministrationPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Cloud administration persistence is not configured", 503);
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ workspaceId: uuid, invitationId: uuid }).strict().parse(request.params);
      z.object({}).strict().parse(request.body ?? {});
      const identity = await validateHumanBearer(request, dependencies);
      const actor = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!actor.membershipActive || !actor.membershipId || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.send(await revokeWorkspaceInvitation(dependencies.cloudAdministrationPrisma, {
        actor: { organizationId: identity.organizationId, userId: actor.userId, membershipId: actor.membershipId, role: actor.role },
        workspaceId: params.workspaceId,
        invitationId: params.invitationId,
      }));
    } catch (error) {
      const domain = asCloudError(error, "CLOUD_ADMIN_INVITATION_REVOKE_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.patch<{ Params: { workspaceId: string; membershipId: string } }>("/v1/admin/workspaces/:workspaceId/members/:membershipId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.cloudAdministrationPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Cloud administration persistence is not configured", 503);
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ workspaceId: uuid, membershipId: uuid }).strict().parse(request.params);
      const body = z.object({ role: z.enum(["workspace_owner", "workspace_admin", "workspace_member"]), status: z.enum(["ACTIVE", "SUSPENDED", "REVOKED"]) }).strict().parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const actor = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!actor.membershipActive || !actor.membershipId || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.send(await updateCloudWorkspaceMembership(dependencies.cloudAdministrationPrisma, {
        organizationId: identity.organizationId,
        workspaceId: params.workspaceId,
        membershipId: actor.membershipId,
        userId: actor.userId,
        role: actor.role,
        targetMembershipId: params.membershipId,
        requestedRole: body.role,
        status: body.status,
      }));
    } catch (error) {
      const domain = asCloudError(error, "CLOUD_ADMIN_MEMBERSHIP_UPDATE_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.put<{ Params: { workspaceId: string; membershipId: string; repositoryId: string } }>("/v1/admin/workspaces/:workspaceId/members/:membershipId/repositories/:repositoryId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.cloudAdministrationPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Cloud administration persistence is not configured", 503);
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ workspaceId: uuid, membershipId: uuid, repositoryId: uuid }).strict().parse(request.params);
      const body = z.object({ assigned: z.boolean() }).strict().parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const actor = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!actor.membershipActive || !actor.membershipId || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.send(await setCloudRepositoryMembershipAuthority(dependencies.cloudAdministrationPrisma, {
        organizationId: identity.organizationId,
        workspaceId: params.workspaceId,
        membershipId: actor.membershipId,
        userId: actor.userId,
        role: actor.role,
        targetMembershipId: params.membershipId,
        repositoryId: params.repositoryId,
        assigned: body.assigned,
      }));
    } catch (error) {
      const domain = asCloudError(error, "CLOUD_ADMIN_REPOSITORY_AUTHORITY_UPDATE_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { deviceId: string } }>("/v1/admin/devices/:deviceId/revoke", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      assertCloudAdministrationMutationOrigin(request);
      const params = devicePathSchema.parse(request.params);
      const body = revokeSchema.parse(request.body ?? {});
      const identity = await validateHumanBearer(request, dependencies);
      const device = await dependencies.deviceStore.getDevice(params.deviceId);
      if (!device || device.organizationId !== identity.organizationId) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
      const actor = await dependencies.resolveMembership(identity, device.workspaceId);
      if (!actor.membershipActive || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      if (!dependencies.deviceStore.revokeDeviceAtomically) throw new CloudDomainError("RUNTIME_NOT_READY", "device revocation is not configured", 503);
      const result = await dependencies.deviceStore.revokeDeviceAtomically({
        deviceId: device.id,
        organizationId: device.organizationId,
        workspaceId: device.workspaceId,
        actorUserId: actor.userId,
        reason: body.reason ?? null,
      });
      if (result.endpointIdentity !== null && dependencies.onDeviceRevokedTransport) {
        try { await dependencies.onDeviceRevokedTransport({ organizationId: device.organizationId, deviceId: result.deviceId, endpointIdentity: result.endpointIdentity }); }
        catch { throw new CloudDomainError("DEVICE_REVOKED_TRANSPORT_CLEANUP_FAILED", "device authorization was revoked but transport cleanup failed", 503); }
      }
      return reply.send({ deviceId: result.deviceId, status: result.status, revokedAt: result.revokedAt === null ? null : new Date(result.revokedAt).toISOString() });
    } catch (error) {
      const domain = asCloudError(error, "CLOUD_ADMIN_DEVICE_REVOKE_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { sessionId: string } }>("/v1/admin/sessions/:sessionId/revoke", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      assertCloudAdministrationMutationOrigin(request);
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "session persistence is not configured", 503);
      const params = z.object({ sessionId: uuid }).strict().parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const session = await dependencies.controlPlaneStore.getSession(params.sessionId);
      if (!session || session.organizationId !== identity.organizationId) throw new CloudDomainError("SESSION_NOT_FOUND", "session was not found", 404);
      const actor = await dependencies.resolveMembership(identity, session.workspaceId);
      if (!actor.membershipActive || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const closed = await closeControlSession(session.id, dependencies.controlPlaneStore, Date.now(), actor.userId);
      return reply.send({
        sessionId: closed.id,
        status: closed.status,
        closedAt: closed.closedAt === null ? null : new Date(closed.closedAt).toISOString(),
        authorityRevision: closed.authorityRevision,
      });
    } catch (error) {
      const domain = asCloudError(error, "CLOUD_ADMIN_SESSION_REVOKE_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  registerNativePmOAuthRoutes(app, dependencies.nativeHumanAuth);

  /** Product OAuth always uses PlanLoop native identity and the existing PKCE contract. */
  app.get("/v1/auth/human/authorize", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_NATIVE_REQUIRED", "PlanLoop native human authentication is required", 503);
      const query = humanAuthorizationQuerySchema.parse(request.query);
      const result = await startNativeHumanAuthorization(dependencies.nativeHumanAuth, {
        responseType: query.response_type,
        clientId: query.client_id,
        redirectUri: query.redirect_uri,
        scope: query.scope,
        audience: query.audience,
        state: query.state,
        codeChallenge: query.code_challenge,
        codeChallengeMethod: query.code_challenge_method,
      } satisfies NativeHumanAuthorizationRequest);
      return reply.redirect(result.authorizationUrl);
    } catch (error) {
      const domain = asCloudError(error, "HUMAN_AUTH_START_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/auth/human/token", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_NATIVE_REQUIRED", "PlanLoop native human authentication is required", 503);
      const parsed = humanTokenSchema.parse(parseOAuthForm(request.body));
      return reply.send(await completeNativeHumanToken(dependencies.nativeHumanAuth, {
        grantType: parsed.grant_type,
        clientId: parsed.client_id,
        code: parsed.code,
        redirectUri: parsed.redirect_uri,
        codeVerifier: parsed.code_verifier,
        state: parsed.state,
      } satisfies NativeHumanTokenRequest));
    } catch (error) {
      const domain = asCloudError(error, "HUMAN_AUTH_TOKEN_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  /** PlanLoop-owned native verification browser surface. JSON remains
   * available to service clients that explicitly request it. */
  app.get("/v1/auth/human/verify", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 404);
      const query = nativeHumanVerificationQuerySchema.parse(request.query);
      if (wantsJson(request)) {
        return reply.send({ transactionId: query.transaction_id, state: query.state, status: "EMAIL_REQUIRED" });
      }
      return reply.type("text/html; charset=utf-8").send(renderEmailVerificationPage(query.transaction_id, query.state));
    } catch (error) {
      const domain = asCloudError(error, "HUMAN_AUTH_VERIFICATION_REJECTED", 400);
      if (!wantsJson(request)) return reply.code(domain.httpStatus).type("text/html; charset=utf-8").send(renderVerificationErrorPage());
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/auth/human/password", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 404);
      const body = nativeHumanPasswordVerificationSchema.parse(parseOAuthForm(request.body));
      const result = await verifyNativeHumanPassword(dependencies.nativeHumanAuth, {
        transactionId: body.transaction_id,
        state: body.state,
        email: body.email,
        password: body.password,
        pmConsent: body.pm_consent === "approve",
        pmRenewal: body.pm_renewal === "approve",
      });
      if (wantsJson(request)) return reply.send(result);
      return reply.header("referrer-policy", "no-referrer").redirect(result.issuer
        ? nativePmAuthorizationCallback(result.issuer, result.state, { code: result.code })
        : desktopCallbackUrl(result.redirectUri, result.code, result.state));
    } catch (error) {
      const domain = asCloudError(error, "PASSWORD_AUTH_REJECTED", 401);
      console.warn(JSON.stringify({
        event: "native_human_password_auth_rejected",
        route: "/v1/auth/human/password",
        httpStatus: domain.httpStatus,
        errorCode: nativeHumanPasswordDiagnosticCode(domain.code),
      }));
      if (!wantsJson(request)) return reply.code(domain.httpStatus).type("text/html; charset=utf-8").send(renderVerificationErrorPage());
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  /** Password change is bearer-protected and never creates a second session. */
  app.post("/v1/auth/human/password/change", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 404);
      const body = nativeHumanPasswordChangeSchema.parse(parseOAuthForm(request.body));
      const identity = await validateNativePlanLoopHumanBearer(bearer(request), dependencies.nativeHumanAuth);
      const principal = await resolveNativeHumanPrincipalFromValidatedBearer(dependencies.nativeHumanAuth, identity);
      const result = await changeNativeHumanPassword(dependencies.nativeHumanAuth, {
        userId: principal.userId,
        currentPassword: body.current_password,
        newPassword: body.new_password,
      });
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "PASSWORD_AUTH_CHANGE_REJECTED", 401);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/account/password/recovery/start", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      assertCloudAdministrationMutationOrigin(request);
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 404);
      const body = nativePasswordRecoveryStartSchema.parse(request.body);
      const result = await startNativeHumanPasswordRecovery(dependencies.nativeHumanAuth, {
        email: body.email,
        sourceKey: request.ip,
      });
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "PASSWORD_RECOVERY_START_REJECTED", 400);
      return reply.header("cache-control", "no-store").code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/account/password/recovery/complete", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      assertCloudAdministrationMutationOrigin(request);
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 404);
      const body = nativePasswordRecoveryCompleteSchema.parse(request.body);
      return reply.send(await completeNativeHumanPasswordRecovery(dependencies.nativeHumanAuth, {
        transactionId: body.transaction_id,
        state: body.state,
        email: body.email,
        code: body.code,
        newPassword: body.new_password,
      }));
    } catch (error) {
      const domain = asCloudError(error, "PASSWORD_RECOVERY_REJECTED", 401);
      return reply.header("cache-control", "no-store").code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/auth/human/verify", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 404);
      const body = nativeHumanVerificationSchema.parse(parseOAuthForm(request.body));
      const result = await requestNativeHumanVerificationCode(dependencies.nativeHumanAuth, {
        transactionId: body.transaction_id,
        state: body.state,
        email: body.email,
        // Never trust a client-supplied rate-limit key. Fastify's request IP
        // is the coarse network source; deployments may replace it with a
        // trusted edge-derived value in their runtime adapter.
        sourceKey: request.ip,
      });
      if (wantsJson(request)) return reply.send(result);
      return reply.type("text/html; charset=utf-8").send(renderCodeVerificationPage(result.transactionId, body.state, body.email));
    } catch (error) {
      const domain = asCloudError(error, "HUMAN_AUTH_VERIFICATION_REJECTED", 400);
      if (!wantsJson(request)) return reply.code(domain.httpStatus).type("text/html; charset=utf-8").send(renderVerificationErrorPage());
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/auth/human/verify/complete", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 404);
      const body = nativeHumanChallengeVerificationSchema.parse(parseOAuthForm(request.body));
      const result = await verifyNativeHumanChallenge(dependencies.nativeHumanAuth, {
        transactionId: body.transaction_id,
        state: body.state,
        email: body.email,
        code: body.code,
      });
      if (wantsJson(request)) return reply.send(result);
      return reply.redirect(desktopCallbackUrl(result.redirectUri, result.code, result.state));
    } catch (error) {
      const domain = asCloudError(error, "HUMAN_AUTH_VERIFICATION_REJECTED", 400);
      if (!wantsJson(request)) return reply.code(domain.httpStatus).type("text/html; charset=utf-8").send(renderVerificationErrorPage());
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  /**
   * OTP is retained for activation/recovery. A successful recovery rotates
   * only the existing User's password factor, then returns the same PKCE
   * authorization callback as the normal OTP flow.
   */
  app.post("/v1/auth/human/password/reset", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 404);
      const body = nativeHumanPasswordResetSchema.parse(parseOAuthForm(request.body));
      if (!dependencies.nativeHumanAuth.passwordCredentialLifecycle) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password lifecycle is not configured", 404);
      const result = await verifyNativeHumanChallenge(dependencies.nativeHumanAuth, {
        transactionId: body.transaction_id,
        state: body.state,
        email: body.email,
        code: body.code,
      });
      const principal = await resolveNativeHumanPrincipalByEmail(dependencies.nativeHumanAuth, normalizeCanonicalHumanEmail(body.email));
      if (!principal) throw new CloudDomainError("PASSWORD_AUTH_INVALID", "password credential was not accepted", 401);
      await createOrReplacePlanLoopPasswordCredential(dependencies.nativeHumanAuth.passwordCredentialLifecycle, { userId: principal.userId, password: body.new_password });
      if (wantsJson(request)) return reply.send(result);
      return reply.redirect(desktopCallbackUrl(result.redirectUri, result.code, result.state));
    } catch (error) {
      const domain = asCloudError(error, "PASSWORD_AUTH_RESET_REJECTED", 401);
      if (!wantsJson(request)) return reply.code(domain.httpStatus).type("text/html; charset=utf-8").send(renderVerificationErrorPage());
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/identity/providers/discovery", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      const native = dependencies.nativeHumanAuth;
      if (!native) throw new CloudDomainError("HUMAN_AUTH_NATIVE_REQUIRED", "PlanLoop native human authentication is required", 503);
      const body = discoverySchema.parse(request.body);
      const store = dependencies.providerStore;
      if (!store.findPublicProviders) {
        throw new CloudDomainError("PROVIDER_DISCOVERY_UNAVAILABLE", "provider discovery is not configured", 503);
      }
      const result = await store.findPublicProviders(body.organizationSlug);
      if (!result || result.organizationId !== native.config.organizationId) {
        throw new CloudDomainError("ORGANIZATION_NOT_FOUND", "organization was not found", 404);
      }
      // The active Organization is resolved from persisted state. Login
      // metadata comes from Native Auth, independent of retired provider rows.
      return reply.send({
        organizationId: result.organizationId,
        organizationSlug: result.organizationSlug,
        providers: [readNativeHumanProviderMetadata(native)],
      });
    } catch (error) {
      const domain = asCloudError(error, "PROVIDER_DISCOVERY_UNAVAILABLE", 503);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/identity/validate", async (request, reply) => {
    try {
      const identity = await validateHumanBearer(request, dependencies);
      return reply.send({ identity });
    } catch (error) {
      const domain = asCloudError(error, "IDENTITY_REJECTED", 401);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  if (dependencies.ownerSubjectRebind) {
    app.post("/v1/operator/owner-subject-rebind", async (request, reply) => {
      try {
        const body = ownerSubjectRebindSchema.parse(request.body);
        const identity = await validateHumanBearer(request, dependencies);
        await executeOwnerSubjectRebind(dependencies.ownerSubjectRebind!, {
          operationId: body.operationId,
          operatorKey: operatorKey(request),
          identity,
        });
        return reply.send({ updated: 1 });
      } catch (error) {
        const domain = asCloudError(error, "OWNER_SUBJECT_REBIND_REJECTED", 403);
        return reply.code(domain.httpStatus).send({ error: domain.code });
      }
    });
  }

  if (dependencies.ownerSubjectReadback) {
    app.post("/v1/operator/owner-subject-rebind-target/readback", async (request, reply) => {
      try {
        const body = ownerSubjectRebindSchema.parse(request.body);
        const identity = await validateHumanBearer(request, dependencies);
        const result = await executeOwnerSubjectReadback(dependencies.ownerSubjectReadback!, {
          operationId: body.operationId,
          operatorKey: operatorKey(request),
          identity,
        });
        return reply.send(result);
      } catch (error) {
        const domain = asCloudError(error, "OWNER_SUBJECT_READBACK_REJECTED", 403);
        return reply.code(domain.httpStatus).send({ error: domain.code });
      }
    });
  }

  if (dependencies.providerBindingReconciliation) {
    app.post("/v1/operator/provider-binding-reconcile", async (request, reply) => {
      try {
        const body = providerBindingReconciliationSchema.parse(request.body);
        const identity = dependencies.providerBindingReconciliationOperator
          ? await dependencies.providerBindingReconciliationOperator(request)
          : providerReconciliationIdentityFromValidated(await validateHumanBearer(request, dependencies));
        const result = await executeProviderBindingReconciliation(dependencies.providerBindingReconciliation!, {
          operationId: body.operationId,
          operatorKey: operatorKey(request),
          identity,
        });
        return reply.code(result.disposition === "CREATED" ? 201 : 200).send(result);
      } catch (error) {
        const domain = asCloudError(error, "PROVIDER_RECONCILIATION_REJECTED", 403);
        return reply.code(domain.httpStatus).send({ error: domain.code });
      }
    });
  }

  if (dependencies.nativeIdentityState && dependencies.providerBindingReconciliationOperator) {
    app.get("/v1/operator/native-identity/state", async (request, reply) => {
      try {
        // Reuse the configured operator trust-root verifier. The route has no
        // email/query selector and the reader returns only redacted state.
        await dependencies.providerBindingReconciliationOperator!(request);
        reply.header("cache-control", "no-store");
        return reply.send(await dependencies.nativeIdentityState!.read());
      } catch (error) {
        const domain = asCloudError(error, "NATIVE_IDENTITY_STATE_READBACK_REJECTED", 403);
        return reply.header("cache-control", "no-store").code(domain.httpStatus).send({ error: domain.code });
      }
    });
  }

  if (dependencies.firstUserEligibility && (dependencies.providerBindingReconciliationOperator || dependencies.platformBootstrap)) {
    app.get("/v1/operator/first-user/eligibility", async (request, reply) => {
      try {
        // Reuse the existing operator verifier. The eligibility reader is
        // strictly read-only and returns only bounded cardinalities/status;
        // it never accepts an identity selector or invokes the graph writer.
        const hasPreGraphOperatorFactor = request.headers["x-planloop-operator-key"] !== undefined
          || request.headers["x-planloop-operator-operation-id"] !== undefined;
        if (hasPreGraphOperatorFactor) {
          if (!dependencies.platformBootstrap) throw new CloudDomainError("PLATFORM_BOOTSTRAP_OPERATOR_DISABLED", "platform bootstrap operator authority is disabled", 404);
          validatePlatformBootstrapOperatorKey(dependencies.platformBootstrap, operatorOperationId(request), operatorKey(request));
        } else {
          if (!dependencies.providerBindingReconciliationOperator) throw new CloudDomainError("OPERATOR_AUTHORITY_UNAVAILABLE", "operator authorization is unavailable", 403);
          await dependencies.providerBindingReconciliationOperator(request);
        }
        reply.header("cache-control", "no-store");
        return reply.send(await dependencies.firstUserEligibility!.read());
      } catch (error) {
        const domain = asCloudError(error, "FIRST_USER_ELIGIBILITY_READBACK_REJECTED", 403);
        return reply.header("cache-control", "no-store").code(domain.httpStatus).send({ error: domain.code });
      }
    });
  }

  app.post("/v1/operator/platform-authority-bootstrap", async (request, reply) => {
    try {
      if (!dependencies.platformBootstrap) throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap is disabled", 404);
      const body = platformBootstrapSchema.parse(request.body);
      const result = await admitPlatformBootstrap(dependencies.platformBootstrap, body, operatorKey(request), bearer(request));
      return reply.code(result.created ? 201 : 200).send(result);
    } catch (error) {
      const domain = asCloudError(error, "PLATFORM_BOOTSTRAP_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/operator/platform-native-initial-admin", async (request, reply) => {
    try {
      if (!dependencies.platformBootstrap) throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap is disabled", 404);
      if (!dependencies.nativeHumanAuth) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is not configured", 503);
      const body = nativeInitialAdminSchema.parse(request.body);
      const result = await provisionNativeInitialAdmin(
        dependencies.platformBootstrap,
        { ...body, operationId: operatorOperationId(request) },
        operatorKey(request),
        { organizationId: dependencies.nativeHumanAuth.config.organizationId, issuer: dependencies.nativeHumanAuth.config.issuer },
      );
      return reply.header("cache-control", "no-store").code(result.created ? 201 : 200).send(result);
    } catch (error) {
      const domain = asCloudError(error, "INITIAL_ADMIN_PROVISIONING_REJECTED", 400);
      return reply.header("cache-control", "no-store").code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/operator/platform-migration-history", async (request, reply) => {
    try {
      if (!dependencies.platformBootstrap) throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap is disabled", 404);
      const result = await readPlatformMigrationHistory(
        dependencies.platformBootstrap,
        operatorOperationId(request),
        operatorKey(request),
      );
      return reply.header("cache-control", "no-store").send(result);
    } catch (error) {
      const domain = asCloudError(error, "PLATFORM_MIGRATION_READBACK_REJECTED", 403);
      return reply.header("cache-control", "no-store").code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/operator/bootstrap/oauth/start", async (request, reply) => {
    try {
      if (!dependencies.bootstrapOauth) throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap OAuth transport is disabled", 404);
      const body = bootstrapOauthStartSchema.parse(request.body);
      const result = await startBootstrapOauth(dependencies.bootstrapOauth, { ...body, operatorKey: operatorKey(request) });
      return reply.header("Set-Cookie", result.cookie).header("Cache-Control", "no-store").send({ authorizationUrl: result.authorizationUrl, expiresAt: result.expiresAt });
    } catch (error) {
      const domain = asCloudError(error, "PLATFORM_BOOTSTRAP_OAUTH_START_FAILED", 400);
      return reply.header("Cache-Control", "no-store").code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/operator/bootstrap/oauth/callback", async (request, reply) => {
    try {
      if (!dependencies.bootstrapOauth) throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap OAuth transport is disabled", 404);
      const query = bootstrapOauthCallbackSchema.parse(request.query);
      const result = await completeBootstrapOauth(dependencies.bootstrapOauth, { code: query.code, state: query.state, error: query.error, errorDescription: query.error_description, cookieHeader: request.headers.cookie });
      return reply.header("Set-Cookie", result.setCookie).header("Cache-Control", "no-store").send(result.readback);
    } catch (error) {
      const domain = asCloudError(error, "PLATFORM_BOOTSTRAP_OAUTH_CALLBACK_FAILED", 400);
      return reply.header("Cache-Control", "no-store").code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/devices/enrollment-challenges", async (request, reply) => {
    try {
      const body = challengeSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const identityOrganizationMatchesRequest = identity.organizationId === body.organizationId;
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      const membershipDiagnostic: MembershipResolutionDiagnostic = {
        identityOrganizationMatchesRequest,
        userResolved: Boolean(membership.userId),
        membershipActive: membership.membershipActive === true,
        membershipIdPresent: Boolean(membership.membershipId),
        requestedMembershipMatches: Boolean(membership.membershipId) && membership.membershipId === body.membershipId,
      };
      if (!membership.membershipActive || !membership.membershipId || membership.membershipId !== body.membershipId) {
        dependencies.onMembershipResolutionRejected?.(membershipDiagnostic);
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "the requesting active membership is required", 403);
      }
      if (!identityOrganizationMatchesRequest) {
        dependencies.onMembershipResolutionRejected?.(membershipDiagnostic);
        throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
      }
      if (!dependencies.deviceStore.createOrReturnEnrollmentChallenge) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "challenge persistence is not configured", 503);
      }
      const result = await dependencies.deviceStore.createOrReturnEnrollmentChallenge({
        ...body,
        createdByUserId: membership.userId ?? null,
      });
      return reply.code(result.reused ? 200 : 201).send({
        challengeId: result.challengeId,
        deviceId: result.deviceId,
        organizationId: result.organizationId,
        workspaceId: result.workspaceId,
        nonce: result.nonce,
        expiresAt: new Date(result.expiresAt).toISOString(),
      });
    } catch (error) {
      const domain = asCloudError(error, "ENROLLMENT_CHALLENGE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/devices/enrollment", async (request, reply) => {
    try {
      const body = enrollmentSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      const result = await requestDeviceEnrollment({ ...identity, ...membership }, body, dependencies.deviceStore);
      return reply.code(202).send({ requestId: result.request.id, deviceId: result.device.id, status: result.request.status });
    } catch (error) {
      const domain = asCloudError(error, "ENROLLMENT_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { requestId: string } }>("/v1/devices/enrollment-requests/:requestId", async (request, reply) => {
    try {
      const params = enrollmentRequestPathSchema.parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const enrollment = dependencies.deviceStore.getEnrollmentRequest ? await dependencies.deviceStore.getEnrollmentRequest(params.requestId) : null;
      if (!enrollment) throw new CloudDomainError("ENROLLMENT_REQUEST_NOT_FOUND", "enrollment request was not found", 404);
      if (identity.organizationId !== enrollment.organizationId) {
        throw new CloudDomainError("ORGANIZATION_MISMATCH", "enrollment request is outside the identity organization", 403);
      }
      const membership = await dependencies.resolveMembership(identity, enrollment.workspaceId);
      const isAdministrator = ["workspace_owner", "workspace_admin"].includes(membership.role);
      if (!membership.membershipActive || !membership.membershipId || (!isAdministrator && membership.membershipId !== enrollment.membershipId)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "the requesting membership cannot inspect this enrollment", 403);
      }
      const device = await dependencies.deviceStore.getDevice(enrollment.deviceId);
      if (!device || device.organizationId !== enrollment.organizationId || device.workspaceId !== enrollment.workspaceId || (device.membershipId !== null && device.membershipId !== enrollment.membershipId)) {
        throw new CloudDomainError("ENROLLMENT_BINDING_MISMATCH", "enrollment request and device binding do not match", 403);
      }
      return reply.send({
        requestId: enrollment.id,
        deviceId: device.id,
        requestStatus: enrollment.status,
        deviceStatus: device.status,
      });
    } catch (error) {
      const domain = asCloudError(error, "ENROLLMENT_STATUS_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { requestId: string } }>("/v1/devices/enrollment-requests/:requestId/approve", async (request, reply) => {
    try {
      const params = z.object({ requestId: uuid }).parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const pending = dependencies.deviceStore.getEnrollmentRequest ? await dependencies.deviceStore.getEnrollmentRequest(params.requestId) : null;
      if (!pending) throw new CloudDomainError("ENROLLMENT_REQUEST_NOT_FOUND", "enrollment request was not found", 404);
      const membership = await dependencies.resolveMembership(identity, pending.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role) || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const device = await approveEnrollmentRequest({ ...identity, ...membership }, { requestId: pending.id, organizationId: pending.organizationId, workspaceId: pending.workspaceId }, dependencies.deviceStore);
      return reply.send({ requestId: pending.id, deviceId: device.id, status: device.status });
    } catch (error) {
      const domain = asCloudError(error, "ENROLLMENT_APPROVAL_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { deviceId: string } }>("/v1/devices/:deviceId/heartbeat", async (request, reply) => {
    try {
      const params = devicePathSchema.parse(request.params);
      const body = heartbeatSchema.parse(request.body);
      const result = await recordHeartbeat({ ...body, deviceId: params.deviceId }, dependencies.deviceStore);
      if (dependencies.desktopConcurrencyStore) {
        const device = await dependencies.deviceStore.getDevice(params.deviceId);
        if (!device || !device.membershipId) throw new CloudDomainError("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required for heartbeat", 409);
        await dependencies.desktopConcurrencyStore.renewLease({
          organizationId: device.organizationId,
          workspaceId: device.workspaceId,
          membershipId: device.membershipId,
          deviceId: device.id,
        });
      }
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "HEARTBEAT_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { deviceId: string } }>("/v1/devices/:deviceId/desktop-lease", async (request, reply) => {
    try {
      if (!dependencies.desktopConcurrencyStore) throw new CloudDomainError("RUNTIME_NOT_READY", "desktop concurrency is not configured", 503);
      const params = devicePathSchema.parse(request.params);
      const body = desktopLeaseScopeSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "device lease is outside the identity organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || membership.membershipId !== body.membershipId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      const lease = await dependencies.desktopConcurrencyStore.acquireLease({ ...body, deviceId: params.deviceId });
      return reply.code(201).send({ deviceId: lease.deviceId, membershipId: lease.membershipId, acquiredAt: new Date(lease.acquiredAt).toISOString(), expiresAt: new Date(lease.expiresAt).toISOString() });
    } catch (error) {
      const domain = asCloudError(error, "DESKTOP_LEASE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.delete<{ Params: { deviceId: string } }>("/v1/devices/:deviceId/desktop-lease", async (request, reply) => {
    try {
      if (!dependencies.desktopConcurrencyStore) throw new CloudDomainError("RUNTIME_NOT_READY", "desktop concurrency is not configured", 503);
      const params = devicePathSchema.parse(request.params);
      const body = desktopLeaseScopeSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "device lease is outside the identity organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || membership.membershipId !== body.membershipId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      return reply.send(await dependencies.desktopConcurrencyStore.releaseLease({ ...body, deviceId: params.deviceId }));
    } catch (error) {
      const domain = asCloudError(error, "DESKTOP_LEASE_RELEASE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string; membershipId: string }; Querystring: { organizationId: string } }>("/v1/workspaces/:workspaceId/memberships/:membershipId/desktop-policy", async (request, reply) => {
    try {
      if (!dependencies.desktopConcurrencyStore) throw new CloudDomainError("RUNTIME_NOT_READY", "desktop concurrency is not configured", 503);
      const params = z.object({ workspaceId: uuid, membershipId: uuid }).parse(request.params);
      const query = desktopPolicyQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== query.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "policy is outside the identity organization", 403);
      const membership = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "workspace administration is required", 403);
      return reply.send(await dependencies.desktopConcurrencyStore.getPolicy({ organizationId: query.organizationId, workspaceId: params.workspaceId, membershipId: params.membershipId }));
    } catch (error) {
      const domain = asCloudError(error, "DESKTOP_POLICY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.put<{ Params: { workspaceId: string; membershipId: string } }>("/v1/workspaces/:workspaceId/memberships/:membershipId/desktop-policy", async (request, reply) => {
    try {
      if (!dependencies.desktopConcurrencyStore) throw new CloudDomainError("RUNTIME_NOT_READY", "desktop concurrency is not configured", 503);
      const params = z.object({ workspaceId: uuid, membershipId: uuid }).parse(request.params);
      const body = desktopPolicyUpdateSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "policy is outside the identity organization", 403);
      const actor = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!actor.membershipActive || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "workspace administration is required", 403);
      return reply.send(await dependencies.desktopConcurrencyStore.updatePolicy({ organizationId: body.organizationId, workspaceId: params.workspaceId, membershipId: params.membershipId, actorUserId: actor.userId, desktopConcurrentLimit: body.desktopConcurrentLimit }));
    } catch (error) {
      const domain = asCloudError(error, "DESKTOP_POLICY_UPDATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string }; Querystring: { organizationId: string } }>("/v1/workspaces/:workspaceId/capability-policy", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore?.readWorkspaceCapabilityPolicy) throw new CloudDomainError("RUNTIME_NOT_READY", "capability policy authoring is not configured", 503);
      const params = z.object({ workspaceId: uuid }).parse(request.params);
      const query = capabilityPolicyQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== query.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "capability policy is outside the identity organization", 403);
      const actor = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!actor.membershipActive || !["workspace_owner", "workspace_admin"].includes(actor.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "workspace administration is required", 403);
      return reply.send(await dependencies.controlPlaneStore.readWorkspaceCapabilityPolicy(query.organizationId, params.workspaceId));
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_POLICY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.put<{ Params: { workspaceId: string } }>("/v1/workspaces/:workspaceId/capability-policy", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore?.replaceWorkspaceCapabilityPolicy) throw new CloudDomainError("RUNTIME_NOT_READY", "capability policy authoring is not configured", 503);
      const params = z.object({ workspaceId: uuid }).parse(request.params);
      const body = capabilityPolicyUpdateSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "capability policy is outside the identity organization", 403);
      const actor = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!actor.membershipActive || !actor.userId || !["workspace_owner", "workspace_admin"].includes(actor.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "workspace administration is required", 403);
      return reply.send(await dependencies.controlPlaneStore.replaceWorkspaceCapabilityPolicy({
        organizationId: body.organizationId,
        workspaceId: params.workspaceId,
        expectedRevision: body.expectedRevision,
        overrides: body.overrides,
        actorUserId: actor.userId,
      }));
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_POLICY_UPDATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string } }>("/v1/workspaces/:workspaceId/capabilities", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityLifecycle) throw new CloudDomainError("RUNTIME_NOT_READY", "capability catalog is not configured", 503);
      const params = z.object({ workspaceId: uuid }).strict().parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const member = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!member.membershipActive || !member.userId || !member.membershipId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace membership is required", 403);
      }
      const { graph, entries } = await dependencies.platformCapabilityLifecycle.readCatalogGraph();
      if (!["workspace_owner", "workspace_admin"].includes(member.role)) {
        if (!dependencies.controlPlaneStore?.readWorkspaceCapabilityPolicy) {
          throw new CloudDomainError("RUNTIME_NOT_READY", "workspace capability access is not configured", 503);
        }
        const policy = await dependencies.controlPlaneStore.readWorkspaceCapabilityPolicy(identity.organizationId, params.workspaceId);
        if (policy.organizationId !== identity.organizationId || policy.workspaceId !== params.workspaceId) {
          throw new CloudDomainError("CAPABILITY_POLICY_SCOPE_MISMATCH", "the authoritative capability policy does not match the requested workspace", 409);
        }
        const enabled = new Set(policy.overrides.filter(item => item.effect === "ALLOW").map(item => item.capabilityId));
        const visible = entries.filter(entry => entry.capability.status === "PUBLISHED" && entry.selectable && enabled.has(entry.capability.capabilityId));
        return reply.send({ ...graph, capabilities: visible.map(entry => ({ ...entry.capability, selectable: true, workspaceEnabled: true })) });
      }
      return reply.send({ ...graph, capabilities: entries.map(entry => ({
        ...entry.capability,
        selectable: entry.selectable,
        publicationReadiness: entry.publicationReadiness,
      })) });
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_CATALOG_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string } }>("/v1/workspaces/:workspaceId/capabilities/analytics", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityUsageAnalytics) throw new CloudDomainError("RUNTIME_NOT_READY", "capability analytics is not configured", 503);
      const params = z.object({ workspaceId: uuid }).strict().parse(request.params);
      const query = capabilityAnalyticsQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const member = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!member.membershipActive || !member.userId || !["workspace_owner", "workspace_admin"].includes(member.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.send(await dependencies.platformCapabilityUsageAnalytics.readWorkspaceAnalytics({
        organizationId: identity.organizationId,
        workspaceId: params.workspaceId,
        windowDays: query.windowDays ? Number(query.windowDays) as 7 | 30 | 90 | 365 : 30,
      }));
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_ANALYTICS_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { workspaceId: string } }>("/v1/workspaces/:workspaceId/capabilities/recommendations", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityUsageAnalytics || !dependencies.controlPlaneStore?.readWorkspaceCapabilityPolicy) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "capability recommendations are not configured", 503);
      }
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ workspaceId: uuid }).strict().parse(request.params);
      z.object({}).strict().parse(request.body ?? {});
      const identity = await validateHumanBearer(request, dependencies);
      const member = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!member.membershipActive || !member.userId || !["workspace_owner", "workspace_admin"].includes(member.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const policy = await dependencies.controlPlaneStore.readWorkspaceCapabilityPolicy(identity.organizationId, params.workspaceId);
      if (policy.organizationId !== identity.organizationId || policy.workspaceId !== params.workspaceId) {
        throw new CloudDomainError("CAPABILITY_POLICY_SCOPE_MISMATCH", "the authoritative capability policy does not match the requested workspace", 409);
      }
      return reply.send(await dependencies.platformCapabilityUsageAnalytics.recommendWorkspaceCapabilities({
        organizationId: identity.organizationId,
        workspaceId: params.workspaceId,
        actorUserId: member.userId,
        requestId: request.id,
        enabledCapabilityIds: policy.overrides.filter(item => item.effect === "ALLOW").map(item => item.capabilityId),
      }));
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_RECOMMENDATIONS_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { target: string }; Querystring: { workspaceId: string } }>("/v1/platform/deployment-identities/:target", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.approvedDeploymentIdentity || !dependencies.deploymentCustody?.readLatestTarget || !dependencies.deploymentTargetBindings) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "target-bound deployment identity readback is not configured", 503);
      }
      const params = z.object({ target: z.enum(["CLOUD", "NATIVE_MCP"]) }).strict().parse(request.params);
      const query = deploymentIdentityReadSchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      await requirePlatformOwner(identity, dependencies);
      const target = params.target as DeploymentTargetV1;
      const binding = dependencies.deploymentTargetBindings[target];
      const [approval, latestCustody] = await Promise.all([
        dependencies.approvedDeploymentIdentity.read(identity.organizationId, query.workspaceId, target),
        dependencies.deploymentCustody.readLatestTarget({
          organizationId: identity.organizationId,
          target,
          serviceId: binding.serviceId,
        }),
      ]);
      let latestIdentityDigest: string | null = null;
      let liveIdentityStatus: "NO_CUSTODY" | "UNCONFIGURED" | "UNAVAILABLE" | "MISMATCH" | "MATCH" = "NO_CUSTODY";
      if (latestCustody?.targetIdentity && latestCustody.trustEvidence) {
        try {
          const latestIdentity = createDeploymentIdentityV1(latestCustody.targetIdentity, binding);
          latestIdentityDigest = deploymentIdentityV1Digest(latestIdentity);
          liveIdentityStatus = dependencies.resolveCurrentDeploymentIdentity ? "UNAVAILABLE" : "UNCONFIGURED";
          if (dependencies.resolveCurrentDeploymentIdentity) {
            const liveIdentity = await dependencies.resolveCurrentDeploymentIdentity({
              binding,
              commitSha: latestIdentity.commitSha,
              branch: binding.branch,
              sourceTree: latestIdentity.sourceTree ?? "",
            });
            if (liveIdentity && deploymentIdentityV1Digest(liveIdentity) === latestIdentityDigest) {
              if (target === "CLOUD") {
                const runtime = parseRuntimeDeploymentIdentityV1(dependencies.runtimeDeploymentIdentity, binding);
                liveIdentityStatus = runtime.status === "PROVEN" && runtime.identity
                  && deploymentIdentityV1Digest({ ...runtime.identity, sourceTree: latestIdentity.sourceTree }) === latestIdentityDigest
                  ? "MATCH"
                  : "MISMATCH";
              } else {
                liveIdentityStatus = "MATCH";
              }
            } else {
              liveIdentityStatus = "MISMATCH";
            }
          }
        } catch (error) {
          liveIdentityStatus = error instanceof RailwayDeploymentIdentityResolutionError
            && (error.reason === "MISMATCH" || error.reason === "TARGET_NOT_CURRENT")
            ? "MISMATCH"
            : "UNAVAILABLE";
        }
      }
      return reply.send({
        target,
        approval,
        latestCustody,
        latestIdentityDigest,
        liveIdentityStatus,
      });
    } catch (error) {
      const domain = asCloudError(error, "APPROVED_DEPLOYMENT_IDENTITY_READ_REJECTED", 403);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { target: string } }>("/v1/platform/deployment-identities/:target/approve", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.approvedDeploymentIdentity || !dependencies.deploymentCustody || !dependencies.deploymentTargetBindings) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "target-bound deployment approval authority is not configured", 503);
      }
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ target: z.enum(["CLOUD", "NATIVE_MCP"]) }).strict().parse(request.params);
      const body = deploymentIdentityApprovalSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const actorUserId = await requirePlatformOwner(identity, dependencies);
      const target = params.target as DeploymentTargetV1;
      const binding = dependencies.deploymentTargetBindings[target];
      const custody = await readDeploymentCustody(dependencies.deploymentCustody, {
        organizationId: identity.organizationId,
        deploymentId: body.deploymentId,
      });
      if (!custody || !custody.targetIdentity || !custody.trustEvidence
        || custody.deploymentId !== body.deploymentId
        || custody.service !== binding.serviceName || custody.environment !== binding.environmentName
        || !custody.sourceCommit || !custody.sourceTree) {
        throw new CloudDomainError("DEPLOYMENT_CUSTODY_NOT_APPROVABLE", "target-bound OIDC and Railway custody is required", 409);
      }
      const latestCustody = await dependencies.deploymentCustody.readLatestTarget?.({
        organizationId: identity.organizationId,
        target,
        serviceId: binding.serviceId,
      });
      if (!latestCustody || latestCustody.recordDigest !== custody.recordDigest) {
        throw new CloudDomainError("DEPLOYMENT_CUSTODY_NOT_CURRENT", "the selected deployment is not the latest verified identity for this production service", 409);
      }
      const deploymentIdentity = createDeploymentIdentityV1({
        ...binding,
        deploymentId: custody.deploymentId,
        commitSha: custody.sourceCommit,
        sourceTree: custody.sourceTree,
      }, binding);
      if (deploymentIdentityV1Digest(custody.targetIdentity) !== deploymentIdentityV1Digest(deploymentIdentity)) {
        throw new CloudDomainError("DEPLOYMENT_CUSTODY_TARGET_MISMATCH", "custody does not match the requested production service binding", 409);
      }
      if (!dependencies.resolveCurrentDeploymentIdentity) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "live Railway service identity verification is not configured", 503);
      }
      let liveIdentity;
      try {
        liveIdentity = await dependencies.resolveCurrentDeploymentIdentity({
          binding,
          commitSha: deploymentIdentity.commitSha,
          branch: deploymentIdentity.branch,
          sourceTree: deploymentIdentity.sourceTree ?? "",
        });
      } catch (error) {
        if (error instanceof RailwayDeploymentIdentityResolutionError
          && (error.reason === "MISMATCH" || error.reason === "TARGET_NOT_CURRENT")) {
          throw new CloudDomainError("DEPLOYMENT_RUNTIME_IDENTITY_MISMATCH", "the Railway service identity does not match the selected deployment", 409);
        }
        throw new CloudDomainError("DEPLOYMENT_RUNTIME_IDENTITY_UNAVAILABLE", "the current Railway deployment identity could not be read", 503);
      }
      if (!liveIdentity || deploymentIdentityV1Digest(liveIdentity) !== deploymentIdentityV1Digest(deploymentIdentity)) {
        throw new CloudDomainError("DEPLOYMENT_RUNTIME_IDENTITY_MISMATCH", "the selected Railway service is no longer running the exact deployment", 409);
      }
      if (target === "CLOUD") {
        const runtime = parseRuntimeDeploymentIdentityV1(dependencies.runtimeDeploymentIdentity, binding);
        if (runtime.status !== "PROVEN" || !runtime.identity
          || deploymentIdentityV1Digest({ ...runtime.identity, sourceTree: deploymentIdentity.sourceTree }) !== deploymentIdentityV1Digest(deploymentIdentity)) {
          throw new CloudDomainError("DEPLOYMENT_RUNTIME_IDENTITY_MISMATCH", "the live Cloud runtime does not match the selected deployment", 409);
        }
      }
      const approval = await dependencies.approvedDeploymentIdentity.approve({
        organizationId: identity.organizationId,
        workspaceId: body.workspaceId,
        approvedByUserId: actorUserId,
        identity: deploymentIdentity,
        sourceCustodyRecordDigest: custody.recordDigest,
      });
      return reply.code(201).send(approval);
    } catch (error) {
      const domain = asCloudError(error, "APPROVED_DEPLOYMENT_IDENTITY_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/platform/capabilities", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityLifecycle) throw new CloudDomainError("RUNTIME_NOT_READY", "capability lifecycle is not configured", 503);
      const identity = await validateHumanBearer(request, dependencies);
      await requirePlatformOwner(identity, dependencies);
      const { graph, entries } = await dependencies.platformCapabilityLifecycle.readCatalogGraph();
      return reply.send({ ...graph, capabilities: entries.map(entry => ({
        ...entry.capability, selectable: entry.selectable, publicationReadiness: entry.publicationReadiness,
      })) });
    } catch (error) {
      const domain = asCloudError(error, "PLATFORM_CAPABILITY_CATALOG_READ_REJECTED", 403);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.put<{ Params: { capabilityId: string } }>("/v1/platform/capabilities/:capabilityId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityLifecycle) throw new CloudDomainError("RUNTIME_NOT_READY", "capability lifecycle is not configured", 503);
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ capabilityId: capabilityIdentifier }).strict().parse(request.params);
      const body = capabilityDraftUpdateSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const actorUserId = await requirePlatformOwner(identity, dependencies);
      const draft: PlatformCapabilityDraftV1 = { capabilityId: params.capabilityId, ...body };
      const capability = await dependencies.platformCapabilityLifecycle.upsertCandidate({ draft, expectedRevision: body.expectedRevision, actorUserId });
      return reply.code(body.expectedRevision === 0 ? 201 : 200).send(capability);
    } catch (error) {
      const domain = asCloudError(error, "PLATFORM_CAPABILITY_CANDIDATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { capabilityId: string } }>("/v1/platform/capabilities/:capabilityId/runtime-evidence/refresh", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityLifecycle) throw new CloudDomainError("RUNTIME_NOT_READY", "capability lifecycle is not configured", 503);
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ capabilityId: capabilityIdentifier }).strict().parse(request.params);
      const body = capabilityRuntimeEvidenceRefreshSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      await requirePlatformOwner(identity, dependencies);
      return reply.code(201).send(await dependencies.platformCapabilityLifecycle.refreshRuntimeEvidenceFromTrustedSources({
        organizationId: identity.organizationId,
        workspaceId: body.workspaceId,
        capabilityId: params.capabilityId,
        jobId: body.jobId,
        executionRunId: body.executionRunId,
        runtimeId: body.runtimeId,
      }));
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_RUNTIME_EVIDENCE_REFRESH_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { capabilityId: string } }>("/v1/platform/capabilities/:capabilityId/readiness", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityLifecycle) throw new CloudDomainError("RUNTIME_NOT_READY", "capability lifecycle is not configured", 503);
      const params = z.object({ capabilityId: capabilityIdentifier }).strict().parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      await requirePlatformOwner(identity, dependencies);
      return reply.send(await dependencies.platformCapabilityLifecycle.readPublicationReadiness(params.capabilityId));
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_PUBLICATION_READINESS_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { capabilityId: string } }>("/v1/platform/capabilities/:capabilityId/publish", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityLifecycle) throw new CloudDomainError("RUNTIME_NOT_READY", "capability lifecycle is not configured", 503);
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ capabilityId: capabilityIdentifier }).strict().parse(request.params);
      const body = capabilityRevisionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const actorUserId = await requirePlatformOwner(identity, dependencies);
      const result = await dependencies.platformCapabilityLifecycle.publish({ capabilityId: params.capabilityId, expectedRevision: body.expectedRevision, actorUserId });
      if (!result.capability) return reply.code(409).send({ error: "CAPABILITY_PUBLICATION_NOT_READY", readiness: result.readiness });
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_PUBLICATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { capabilityId: string } }>("/v1/platform/capabilities/:capabilityId/withdraw", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityLifecycle) throw new CloudDomainError("RUNTIME_NOT_READY", "capability lifecycle is not configured", 503);
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ capabilityId: capabilityIdentifier }).strict().parse(request.params);
      const body = capabilityRevisionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const actorUserId = await requirePlatformOwner(identity, dependencies);
      return reply.send(await dependencies.platformCapabilityLifecycle.withdraw({ capabilityId: params.capabilityId, expectedRevision: body.expectedRevision, actorUserId }));
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_WITHDRAWAL_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { capabilityId: string } }>("/v1/platform/capabilities/:capabilityId/retire", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.platformCapabilityLifecycle) throw new CloudDomainError("RUNTIME_NOT_READY", "capability lifecycle is not configured", 503);
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ capabilityId: capabilityIdentifier }).strict().parse(request.params);
      const body = capabilityRevisionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const actorUserId = await requirePlatformOwner(identity, dependencies);
      return reply.send(await dependencies.platformCapabilityLifecycle.retire({ capabilityId: params.capabilityId, expectedRevision: body.expectedRevision, actorUserId }));
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_RETIREMENT_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string; membershipId: string }; Querystring: { organizationId: string } }>("/v1/workspaces/:workspaceId/memberships/:membershipId/devices", async (request, reply) => {
    try {
      if (!dependencies.desktopConcurrencyStore) throw new CloudDomainError("RUNTIME_NOT_READY", "desktop concurrency is not configured", 503);
      const params = z.object({ workspaceId: uuid, membershipId: uuid }).parse(request.params);
      const query = desktopPolicyQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== query.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "devices are outside the identity organization", 403);
      const membership = await dependencies.resolveMembership(identity, params.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "workspace administration is required", 403);
      return reply.send({ devices: await dependencies.desktopConcurrencyStore.listDevices({ organizationId: query.organizationId, workspaceId: params.workspaceId, membershipId: params.membershipId }) });
    } catch (error) {
      const domain = asCloudError(error, "DESKTOP_DEVICE_LIST_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { deviceId: string } }>("/v1/devices/:deviceId/revoke", async (request, reply) => {
    try {
      const params = devicePathSchema.parse(request.params);
      const body = revokeSchema.parse(request.body ?? {});
      const identity = await validateHumanBearer(request, dependencies);
      const device = await dependencies.deviceStore.getDevice(params.deviceId);
      if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
      const membership = await dependencies.resolveMembership(identity, device.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      if (identity.organizationId !== device.organizationId) {
        throw new CloudDomainError("ORGANIZATION_MISMATCH", "device does not belong to this organization", 403);
      }
      if (!dependencies.deviceStore.revokeDeviceAtomically || !membership.userId) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "device revocation is not configured", 503);
      }
      const result = await dependencies.deviceStore.revokeDeviceAtomically({
        deviceId: device.id,
        organizationId: device.organizationId,
        workspaceId: device.workspaceId,
        actorUserId: membership.userId,
        reason: body.reason ?? null,
      });
      // The device transaction has committed before this callback runs. A
      // transport cleanup failure must not roll back authorization revocation;
      // callers receive only a bounded domain code, never provider details.
      if (result.endpointIdentity !== null && dependencies.onDeviceRevokedTransport) {
        try {
          await dependencies.onDeviceRevokedTransport({
            organizationId: device.organizationId,
            deviceId: result.deviceId,
            endpointIdentity: result.endpointIdentity,
          });
        } catch {
          throw new CloudDomainError("DEVICE_REVOKED_TRANSPORT_CLEANUP_FAILED", "device authorization was revoked but transport cleanup failed", 503);
        }
      }
      return reply.send({
        deviceId: result.deviceId,
        status: result.status,
        revokedAt: result.revokedAt === null ? null : new Date(result.revokedAt).toISOString(),
      });
    } catch (error) {
      const domain = asCloudError(error, "DEVICE_REVOKE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.put<{ Params: { deviceId: string } }>("/v1/devices/:deviceId/endpoint", async (request, reply) => {
    try {
      const params = devicePathSchema.parse(request.params);
      const body = endpointSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const device = await dependencies.deviceStore.getDevice(params.deviceId);
      if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
      const membership = await dependencies.resolveMembership(identity, device.workspaceId);
      if (!membership.membershipActive || !membership.membershipId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      if (identity.organizationId !== device.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "device does not belong to this organization", 403);
      if (device.membershipId !== membership.membershipId) throw new CloudDomainError("MEMBERSHIP_DEVICE_BINDING_INVALID", "device is not bound to the requesting membership", 403);
      await requireActiveDesktopLease(dependencies, {
        organizationId: device.organizationId,
        workspaceId: device.workspaceId,
        membershipId: membership.membershipId,
        deviceId: device.id,
      });
      if (!dependencies.deviceStore.registerEndpointAtomically) throw new CloudDomainError("RUNTIME_NOT_READY", "endpoint registration is not configured", 503);
      const endpoint = await dependencies.deviceStore.registerEndpointAtomically({ deviceId: device.id, organizationId: device.organizationId, workspaceId: device.workspaceId, endpointIdentity: body.endpointIdentity });
      return reply.send(endpoint);
    } catch (error) {
      const domain = asCloudError(error, "ENDPOINT_REGISTRATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  /**
   * Issues a short-lived, one-shot transport bootstrap only after the same
   * Cloud authority used by Desktop identity has been proven. The opaque
   * credential is never persisted or logged by this route; an injected
   * adapter owns the provider-specific issuance details.
   */
  app.post<{ Params: { deviceId: string } }>("/v1/devices/:deviceId/managed-transport/bootstrap", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.controlPlaneStore || !dependencies.desktopConcurrencyStore) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "managed transport authority dependencies are not configured", 503);
      }
      const params = devicePathSchema.parse(request.params);
      const body = managedTransportBootstrapSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      assertNativePluginIdentity(identity);
      const response = await issueManagedTransportBootstrap(
        identity,
        { deviceId: params.deviceId, sessionId: body.sessionId, endpointIdentity: body.endpointIdentity },
        dependencies.managedTransportBootstrap,
        {
          deviceStore: dependencies.deviceStore,
          controlPlaneStore: dependencies.controlPlaneStore,
          desktopConcurrencyStore: dependencies.desktopConcurrencyStore,
          resolveMembership: async (validatedIdentity, workspaceId) => {
            const membership = await dependencies.resolveMembership(validatedIdentity, workspaceId);
            return { membershipActive: membership.membershipActive, membershipId: membership.membershipId };
          },
        },
      );
      return reply.code(201).send(response);
    } catch (error) {
      const domain = asCloudError(error, "MANAGED_TRANSPORT_BOOTSTRAP_REJECTED", 403);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/repositories/declarations", async (request, reply) => {
    try {
      if (!dependencies.repoLocalAuthorityPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "repo-local authority persistence is not configured", 503);
      const body = repositoryDeclarationSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "repository declaration is outside the identity organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || membership.membershipId !== body.membershipId || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active membership is required for repository declaration", 403);
      }
      await requireActiveDesktopLease(dependencies, body);
      const declared = await declareRepositoryForDevice(dependencies.repoLocalAuthorityPrisma, {
        ...body,
        actorUserId: membership.userId,
        observedAt: body.observedAt ? new Date(body.observedAt) : undefined,
      });
      return reply.code(body.repositoryId ? 200 : 201).send(declared);
    } catch (error) {
      const domain = asCloudError(error, "REPOSITORY_DECLARATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/repositories/discovery", async (request, reply) => {
    try {
      if (!dependencies.repoLocalAuthorityPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "repo-local authority persistence is not configured", 503);
      const query = repositoryDiscoveryQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !membership.membershipId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active membership is required for repository discovery", 403);
      await requireActiveDesktopLease(dependencies, { organizationId: identity.organizationId, workspaceId: query.workspaceId, membershipId: membership.membershipId, deviceId: query.deviceId });
      const listed = await listDeclaredRepositories(dependencies.repoLocalAuthorityPrisma, { workspaceId: query.workspaceId, membershipId: membership.membershipId, deviceId: query.deviceId });
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 300_000);
      const exchange = issueDeviceRepoDiscoveryExchange(
        {
          authorityId: randomUUID(),
          workspaceId: query.workspaceId,
          deviceId: query.deviceId,
          membershipId: membership.membershipId,
          authorityRevision: Math.max(1, listed.registryRevision),
          issuedAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
        },
        {
          workspaceId: query.workspaceId,
          deviceId: query.deviceId,
          membershipId: membership.membershipId,
          registryRevision: listed.registryRevision,
          issuedAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
          repositories: listed.repositories.map(repository => ({
            logicalRepositoryId: repository.logicalRepositoryId,
            canonicalAlias: repository.canonicalAlias,
            synonyms: repository.synonyms,
            displayName: repository.displayName,
            normalizedRemoteIdentity: repository.normalizedRemoteIdentity,
            defaultBranch: repository.defaultBranch,
            active: true,
            locations: [{
              workspaceId: repository.workspaceId,
              deviceId: repository.deviceId,
              deviceRepositoryLocationId: repository.deviceRepositoryLocationId,
              deviceRepositoryObservedAt: repository.deviceRepositoryObservedAt,
              canonicalRepoPathHash: repository.canonicalRepoPathHash,
              locationRevision: repository.locationRevision,
            }],
          })),
        },
      );
      return reply.send(exchange);
    } catch (error) {
      const domain = asCloudError(error, "REPOSITORY_DISCOVERY_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/workspace-repo-discovery/exchange", async (request, reply) => {
    try {
      if (!dependencies.repoLocalAuthorityPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "repo-local authority persistence is not configured", 503);
      const body = discoveryExchangeSchema.parse(request.body);
      const identity = await validateCloudflareAccessAssertion(cloudflareAccessAssertion(request), dependencies.providerStore);
      if (!dependencies.deviceStore.findEndpointRegistrationsByIdentity) throw new CloudDomainError("RUNTIME_NOT_READY", "endpoint discovery is not configured", 503);
      const endpoints = await dependencies.deviceStore.findEndpointRegistrationsByIdentity(body.endpointIdentity);
      const activeEndpoints = endpoints.filter(endpoint => endpoint.status === "ACTIVE");
      if (activeEndpoints.length !== 1) throw new CloudDomainError("ENDPOINT_AUTHORITY_INVALID", "endpoint identity is not uniquely active", 403);
      const device = await dependencies.deviceStore.getDevice(activeEndpoints[0].deviceId);
      if (!device || device.status !== "ACTIVE" || device.organizationId !== identity.organizationId || !device.membershipId) {
        throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active for discovery", 403);
      }
      const membership = await dependencies.resolveMembership(identity, device.workspaceId);
      if (!membership.membershipActive || membership.membershipId !== device.membershipId) throw new CloudDomainError("MEMBERSHIP_DEVICE_BINDING_INVALID", "device is not actively bound to the authenticated membership", 403);
      await requireActiveDesktopLease(dependencies, { organizationId: device.organizationId, workspaceId: device.workspaceId, membershipId: device.membershipId, deviceId: device.id });
      const listed = await listDeclaredRepositories(dependencies.repoLocalAuthorityPrisma, { workspaceId: device.workspaceId, membershipId: device.membershipId, deviceId: device.id });
      const now = new Date();
      const exchange = issueDeviceRepoDiscoveryExchange(
        { authorityId: randomUUID(), workspaceId: device.workspaceId, deviceId: device.id, membershipId: device.membershipId, authorityRevision: Math.max(1, listed.registryRevision), issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 300_000).toISOString() },
        { workspaceId: device.workspaceId, deviceId: device.id, membershipId: device.membershipId, registryRevision: listed.registryRevision, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 300_000).toISOString(), repositories: listed.repositories.map(repository => ({ logicalRepositoryId: repository.logicalRepositoryId, canonicalAlias: repository.canonicalAlias, synonyms: repository.synonyms, displayName: repository.displayName, normalizedRemoteIdentity: repository.normalizedRemoteIdentity, defaultBranch: repository.defaultBranch, active: true, locations: [{ workspaceId: repository.workspaceId, deviceId: repository.deviceId, deviceRepositoryLocationId: repository.deviceRepositoryLocationId, deviceRepositoryObservedAt: repository.deviceRepositoryObservedAt, canonicalRepoPathHash: repository.canonicalRepoPathHash, locationRevision: repository.locationRevision }] })) },
      );
      return reply.code(201).send(exchange);
    } catch (error) {
      const domain = asCloudError(error, "REPOSITORY_DISCOVERY_EXCHANGE_REJECTED", 403);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/repositories/bind", async (request, reply) => {
    try {
      if (!dependencies.repoLocalAuthorityPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "repo-local authority persistence is not configured", 503);
      const body = repositoryBindLocalSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "repository binding is outside the identity organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || membership.membershipId !== body.membershipId || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active membership is required for repository binding", 403);
      await requireActiveDesktopLease(dependencies, body);
      const binding = await bindDeclaredRepository(dependencies.repoLocalAuthorityPrisma, { ...body, actorUserId: membership.userId });
      return reply.code(201).send(binding);
    } catch (error) {
      const domain = asCloudError(error, "REPOSITORY_BIND_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/control-sessions", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const body = controlSessionCreateSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.membershipId || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      }
      await requireActiveDesktopLease(dependencies, {
        organizationId: identity.organizationId,
        workspaceId: body.workspaceId,
        membershipId: membership.membershipId,
        deviceId: body.deviceId,
      });
      const session = await createControlSession({ ...identity, userId: membership.userId, membershipId: membership.membershipId, membershipActive: membership.membershipActive }, { ...body, membershipId: membership.membershipId }, dependencies.controlPlaneStore, dependencies.deviceStore);
      // A newly created session may still be awaiting the existing explicit
      // repository/Goal binding flow.  Project V2 only once that authority is
      // complete; do not turn the additive field into a new prerequisite for
      // the pre-binding session response.
      const capabilityPolicyV2 = dependencies.controlPlaneStore.readCapabilityPolicyV2ForSession &&
        session.repositoryId && session.activeGoalRef
        ? await dependencies.controlPlaneStore.readCapabilityPolicyV2ForSession(session.id, Date.now())
        : undefined;
      const goalBindingPrisma = ["workspace_owner", "workspace_admin"].includes(membership.role)
        ? dependencies.goalBindingPrisma
        : undefined;
      const pendingProviderGenesis = goalBindingPrisma
        ? await readPendingProviderGenesis(goalBindingPrisma, membership.userId, session)
        : undefined;
      const adoptedGoalBinding = goalBindingPrisma && session.currentGoalRepoBindingId && session.activeGoalRef && session.activeGoalRef !== session.projectRef
        ? await getAuthoritativeGoalRepoBindingReadback(goalBindingPrisma, session.id, 2).then(({ goal, goalVersion, binding }) => {
          if (binding.bindingId !== session.currentGoalRepoBindingId || binding.authorityRevision !== session.authorityRevision) return undefined;
          return {
            organizationId: goal.organizationId, workspaceId: goal.workspaceId, sessionId: binding.sessionId,
            repositoryId: binding.repositoryId, authorityRevision: binding.authorityRevision, codexGoalId: goal.codexGoalId,
            goalId: goal.goalId, goalVersionId: goalVersion.goalVersionId, goalRepoBindingId: binding.bindingId,
          };
        }).catch(error => {
          if (error instanceof CloudDomainError && [404, 409].includes(error.httpStatus)) return undefined;
          throw error;
        })
        : undefined;
      return reply.header("cache-control", "no-store").code(201).send({
        sessionId: session.id, workspaceId: session.workspaceId, deviceId: session.deviceId, projectRef: session.projectRef,
        repositoryId: session.repositoryId, activeGoalRef: session.activeGoalRef, authorityRevision: session.authorityRevision, status: session.status,
        ...(capabilityPolicyV2 ? { capabilityPolicyV2 } : {}),
        ...(pendingProviderGenesis ? { pendingProviderGenesis } : {}),
        ...(adoptedGoalBinding ? { adoptedGoalBinding } : {}),
      });
    } catch (error) {
      const domain = asCloudError(error, "CONTROL_SESSION_CREATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/control-access/exchange", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      let body;
      try {
        body = parseControlAccessExchangeRequest(request.body);
        if (body.includeCapabilityPolicyV2) throw new Error("The legacy exchange does not issue V2 policy");
      } catch {
        throw new CloudDomainError("INVALID_CONTROL_ACCESS_EXCHANGE_REQUEST", "control access exchange request is invalid", 400);
      }
      const identity = await validateCloudflareAccessAssertion(cloudflareAccessAssertion(request), dependencies.providerStore);
      if (!body.repositoryAlias) {
        throw new CloudDomainError("REPOSITORY_SELECTION_REQUIRED", "an explicit repository alias is required", 403);
      }
      const result = await exchangeCloudflareAccessAssertion(
        identity,
        body.endpointIdentity,
        dependencies.deviceStore,
        dependencies.controlPlaneStore,
        async (workspaceId) => {
          const membership = await dependencies.resolveMembership(identity, workspaceId);
          return { membershipActive: membership.membershipActive, membershipId: membership.membershipId };
        },
        Date.now(),
        body.repositoryAlias,
        async ({ workspaceId, membershipId, deviceId, alias }) => {
          if (!dependencies.repoLocalAuthorityPrisma) throw new CloudDomainError("REPOSITORY_SELECTION_UNAVAILABLE", "repository selection is unavailable", 503);
          return resolveDeclaredRepositoryAlias(dependencies.repoLocalAuthorityPrisma, { workspaceId, membershipId, deviceId, alias });
        },
      );
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "CONTROL_ACCESS_EXCHANGE_REJECTED", 403);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  /**
   * Plugin-facing exchange: a PlanLoop Native human bearer is
   * authenticated by Cloud, then enters the same endpoint/device/lease,
   * membership, session, repository, Goal, and short-lived capability path as
   * the legacy Cloudflare transport. Cloudflare assertions are intentionally
   * not accepted on this route.
   */
  app.post("/v1/plugin-access/exchange", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      let body;
      try {
        body = parseControlAccessExchangeRequest(request.body);
      } catch {
        throw new CloudDomainError("INVALID_CONTROL_ACCESS_EXCHANGE_REQUEST", "plugin access exchange request is invalid", 400);
      }
      if (!body.repositoryAlias) {
        throw new CloudDomainError("REPOSITORY_SELECTION_REQUIRED", "an explicit repository alias is required", 403);
      }
      const identity = await validateHumanBearer(request, dependencies);
      const result = await exchangeValidatedPluginHumanIdentity(
        identity,
        { endpointIdentity: body.endpointIdentity, repositoryAlias: body.repositoryAlias },
        {
          deviceStore: dependencies.deviceStore,
          controlPlaneStore: dependencies.controlPlaneStore,
          resolveMembership: async (validatedIdentity, workspaceId) => {
            const membership = await dependencies.resolveMembership(validatedIdentity, workspaceId);
            return { membershipActive: membership.membershipActive, membershipId: membership.membershipId };
          },
          resolveRepositoryAlias: async ({ workspaceId, membershipId, deviceId, alias }) => {
            if (!dependencies.repoLocalAuthorityPrisma) throw new CloudDomainError("REPOSITORY_SELECTION_UNAVAILABLE", "repository selection is unavailable", 503);
            return resolveDeclaredRepositoryAlias(dependencies.repoLocalAuthorityPrisma, { workspaceId, membershipId, deviceId, alias });
          },
        },
      );
      if (body.includeCapabilityPolicyV2) {
        const store = dependencies.controlPlaneStore;
        if (!store.readCapabilityPolicyV2ForSession) throw new CloudDomainError("RUNTIME_NOT_READY", "V2 capability policy is unavailable", 503);
        const now = Date.now();
        const authority = await introspectReadonlyCapability(result.capabilityToken, store, now);
        const policy = parseControlAuthoritySnapshotV2(await store.readCapabilityPolicyV2ForSession(authority.sessionId, now));
        if (policy.sessionId !== authority.sessionId || policy.workspaceId !== authority.workspaceId
          || policy.deviceId !== authority.deviceId || policy.repositoryId !== authority.repositoryId
          || policy.activeGoalRef !== authority.activeGoalRef || policy.authorityRevision !== authority.authorityRevision
          || policy.canonicalAlias !== authority.canonicalAlias || policy.canonicalRepoPathHash !== authority.canonicalRepoPathHash
          || policy.locationRevision !== authority.locationRevision || policy.registryRevision !== authority.registryRevision
          || Date.parse(policy.expiresAt) > Date.parse(result.expiresAt)) {
          throw new CloudDomainError("CAPABILITY_STALE", "V2 capability policy has stale repository authority", 409);
        }
        return reply.code(201).send({ ...result, capabilityPolicyV2: policy });
      }
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "PLUGIN_AUTH_EXCHANGE_REJECTED", 403);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.put<{ Params: { sessionId: string } }>("/v1/control-sessions/:sessionId/project-ref", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const params = controlSessionPathSchema.parse(request.params);
      const body = projectRefSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const session = await dependencies.controlPlaneStore.getSession(params.sessionId);
      if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      const membership = await dependencies.resolveMembership(identity, session.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role) || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const updated = await initializeProjectRef(session.id, body.projectRef, membership.userId, dependencies.controlPlaneStore);
      return reply.send({ sessionId: updated.id, projectRef: updated.projectRef, authorityRevision: updated.authorityRevision, status: updated.status });
    } catch (error) {
      const domain = asCloudError(error, "PROJECT_REF_INITIALIZATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { sessionId: string } }>("/v1/control-sessions/:sessionId/authority-snapshot", async (request, reply) => {
    try {
      if (!dependencies.authoritySnapshotStore) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "authority snapshot persistence is not configured", 503);
      }
      const params = controlSessionPathSchema.parse(request.params);
      let body;
      try {
        body = parseAuthoritySnapshotRequest(request.body);
      } catch {
        throw new CloudDomainError("INVALID_AUTHORITY_SNAPSHOT_REQUEST", "authority snapshot request is invalid", 400);
      }
      if (body.sessionId !== params.sessionId) {
        throw new CloudDomainError("INVALID_DEVICE_PROOF", "device proof session does not match the request path", 401);
      }
      const snapshot = await issueAuthoritySnapshot(body, dependencies.authoritySnapshotStore);
      return reply.send(snapshot);
    } catch (error) {
      const domain = asCloudError(error, "AUTHORITY_SNAPSHOT_REJECTED", 401);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.put<{ Params: { sessionId: string } }>("/v1/control-sessions/:sessionId/repository", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const params = controlSessionPathSchema.parse(request.params);
      const body = repositoryBindSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const session = await dependencies.controlPlaneStore.getSession(params.sessionId);
      if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      const membership = await dependencies.resolveMembership(identity, session.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role) || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const updated = await bindRepository(session.id, body.repositoryId, dependencies.controlPlaneStore, Date.now(), membership.userId);
      return reply.send({ sessionId: updated.id, repositoryId: updated.repositoryId, authorityRevision: updated.authorityRevision, status: updated.status });
    } catch (error) {
      const domain = asCloudError(error, "REPOSITORY_BIND_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.put<{ Params: { sessionId: string } }>("/v1/control-sessions/:sessionId/active-goal", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const params = controlSessionPathSchema.parse(request.params);
      const body = activeGoalSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const session = await dependencies.controlPlaneStore.getSession(params.sessionId);
      if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      const membership = await dependencies.resolveMembership(identity, session.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role) || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const updated = await setActiveGoal(session.id, body.activeGoalRef, dependencies.controlPlaneStore, Date.now(), membership.userId);
      return reply.send({ sessionId: updated.id, activeGoalRef: updated.activeGoalRef, authorityRevision: updated.authorityRevision, status: updated.status });
    } catch (error) {
      const domain = asCloudError(error, "ACTIVE_GOAL_UPDATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { sessionId: string } }>("/v1/control-sessions/:sessionId/capabilities", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const params = controlSessionPathSchema.parse(request.params);
      const body = capabilityIssueSchema.parse(request.body ?? {});
      const identity = await validateHumanBearer(request, dependencies);
      const session = await dependencies.controlPlaneStore.getSession(params.sessionId);
      if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      const membership = await dependencies.resolveMembership(identity, session.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const capability = await issueReadonlyCapability(session.id, body, dependencies.controlPlaneStore);
      return reply.code(201).send({ capabilityId: capability.capabilityId, token: capability.token, scope: capability.scope, expiresAt: capability.expiresAt });
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_ISSUE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/control-capabilities/introspect", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const snapshot = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      if (request.body && typeof request.body === "object" && "managedEndpointIdentity" in request.body) {
        const extension = z.object({ managedEndpointIdentity: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/u) }).strict().parse(request.body);
        const endpointReader = dependencies.deviceStore.findEndpointRegistrationsByIdentity;
        const store = dependencies.controlPlaneStore;
        if (!endpointReader || !store.readCapabilityPolicyV2ForSession) {
          throw new CloudDomainError("RUNTIME_NOT_READY", "managed endpoint authority is unavailable", 503);
        }
        const endpoints = await endpointReader.call(dependencies.deviceStore, extension.managedEndpointIdentity);
        if (endpoints.length !== 1 || endpoints[0].status !== "ACTIVE" || endpoints[0].deviceId !== snapshot.deviceId) {
          throw new CloudDomainError("CAPABILITY_STALE", "the capability belongs to a different or inactive endpoint", 401);
        }
        const policy = parseControlAuthoritySnapshotV2(await store.readCapabilityPolicyV2ForSession(snapshot.sessionId, Date.now()));
        if (policy.sessionId !== snapshot.sessionId || policy.workspaceId !== snapshot.workspaceId
            || policy.deviceId !== snapshot.deviceId || policy.repositoryId !== snapshot.repositoryId
            || policy.activeGoalRef !== snapshot.activeGoalRef || policy.authorityRevision !== snapshot.authorityRevision
            || policy.canonicalAlias !== snapshot.canonicalAlias || policy.canonicalRepoPathHash !== snapshot.canonicalRepoPathHash
            || policy.locationRevision !== snapshot.locationRevision || policy.registryRevision !== snapshot.registryRevision) {
          throw new CloudDomainError("CAPABILITY_STALE", "the capability policy changed during introspection", 401);
        }
        return reply.send({ snapshot, capabilityPolicyV2: policy });
      }
      return reply.send({ ...snapshot, scope: [...snapshot.scope] });
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_INTROSPECTION_REJECTED", 401);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/control-capabilities/usage-events", async (request, reply) => {
    try {
      if (!dependencies.platformCapabilityUsageAnalytics || !dependencies.controlPlaneStore?.readCapabilityPolicyV2ForSession) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "capability usage analytics authority is not configured", 503);
      }
      const body = capabilityRuntimeUsageEventSchema.parse(request.body);
      const capability = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      if (capability.scope.length !== 1 || capability.scope[0] !== "readonly_filesystem") {
        throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "an exact runtime capability scope is required", 403);
      }
      const [session, policy] = await Promise.all([
        dependencies.controlPlaneStore.getSession(capability.sessionId),
        dependencies.controlPlaneStore.readCapabilityPolicyV2ForSession(capability.sessionId, Date.now()),
      ]);
      if (!session || session.status !== "ACTIVE" || session.closedAt !== null
        || session.workspaceId !== capability.workspaceId || session.deviceId !== capability.deviceId
        || session.repositoryId !== capability.repositoryId || session.activeGoalRef !== capability.activeGoalRef
        || session.authorityRevision !== capability.authorityRevision
        || policy.sessionId !== capability.sessionId || policy.workspaceId !== capability.workspaceId
        || policy.deviceId !== capability.deviceId || policy.repositoryId !== capability.repositoryId
        || policy.activeGoalRef !== capability.activeGoalRef || policy.authorityRevision !== capability.authorityRevision) {
        throw new CloudDomainError("CAPABILITY_STALE", "runtime usage event is outside the active capability authority", 401);
      }
      const required = requiredCapabilitiesForOperation(body.operationId);
      if (!required || !required.includes(body.capabilityId as never)) {
        throw new CloudDomainError("CAPABILITY_OPERATION_UNMAPPED", "runtime usage operation is not mapped to the reported capability", 409);
      }
      const mappedRuntimes: readonly string[] = CAPABILITY_OPERATION_RUNTIME_IDS[body.operationId as CapabilityOperationId];
      if (!mappedRuntimes?.includes(body.runtimeId)) {
        throw new CloudDomainError("CAPABILITY_RUNTIME_OPERATION_UNMAPPED", "runtime usage operation is not mapped to the reported runtime", 409);
      }
      const decisions = new Map(required.map(capabilityId => [capabilityId, evaluateCapabilityPolicyV2(policy, {
        capabilityId,
        workspaceId: capability.workspaceId,
        sessionId: capability.sessionId,
        deviceId: capability.deviceId,
        repositoryId: capability.repositoryId,
        goalRef: capability.activeGoalRef,
        authorityRevision: capability.authorityRevision,
      })] as const));
      const decision = decisions.get(body.capabilityId as never);
      if (!decision) throw new CloudDomainError("CAPABILITY_OPERATION_UNMAPPED", "runtime usage capability is not required by the mapped operation", 409);
      if (body.eventType === "UNMET_DEMAND" && decision.allowed) {
        throw new CloudDomainError("CAPABILITY_UNMET_DEMAND_NOT_PROVEN", "the current workspace policy does not deny this capability", 409);
      }
      if (body.eventType === "USED" && required.some(capabilityId => !decisions.get(capabilityId)?.allowed)) {
        throw new CloudDomainError("CAPABILITY_USAGE_NOT_AUTHORIZED", "the current workspace policy does not authorize this capability use", 409);
      }
      const event = await dependencies.platformCapabilityUsageAnalytics.recordRuntimeEvent({
        organizationId: session.organizationId,
        workspaceId: session.workspaceId,
        capabilityId: body.capabilityId,
        runtimeId: body.runtimeId,
        operationId: body.operationId,
        eventType: body.eventType,
        result: body.result,
        sessionId: session.id,
        repositoryId: capability.repositoryId,
        goalRef: capability.activeGoalRef,
        requestId: body.requestId,
      });
      return reply.code(event.idempotent ? 200 : 201).send(event);
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_USAGE_EVENT_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Request-scoped capability adapter for the authoritative engineering
  // work-status composition. The user-facing human-bearer route remains a
  // separate boundary; MCP must present the short-lived readonly capability
  // issued for this exact session, repository, and active Goal.
  app.get("/v1/control-capabilities/engineering-work-status", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma || !dependencies.controlPlaneStore) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "engineering work status readback is not configured", 503);
      }
      const query = engineeringWorkStatusQuerySchema.parse(request.query);
      const capability = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      if (!capability.scope.includes("readonly_filesystem")) {
        throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "readonly filesystem capability scope is required", 403);
      }
      if (capability.workspaceId !== query.workspaceId || capability.sessionId !== query.sessionId) {
        throw new CloudDomainError("CAPABILITY_STALE", "capability is not scoped to the requested control session", 401);
      }
      if (query.deviceId !== undefined && query.deviceId !== capability.deviceId) {
        throw new CloudDomainError("CAPABILITY_STALE", "capability device does not match the requested readback", 401);
      }
      const session = await dependencies.controlPlaneStore.getSession(capability.sessionId);
      if (
        !session ||
        session.workspaceId !== capability.workspaceId ||
        session.deviceId !== capability.deviceId ||
        session.repositoryId !== capability.repositoryId ||
        session.activeGoalRef !== capability.activeGoalRef ||
        session.authorityRevision !== capability.authorityRevision
      ) {
        throw new CloudDomainError("CAPABILITY_STALE", "capability no longer matches the active control authority", 401);
      }
      const readback = await readAuthoritativeEngineeringWorkStatus(
        { organizationId: session.organizationId, ...query },
        {
          engineeringIntentPrisma: dependencies.engineeringIntentPrisma,
          goalBindingPrisma: dependencies.goalBindingPrisma,
          controlPlaneStore: dependencies.controlPlaneStore,
          writerLeaseCustody: dependencies.writerLeaseCustody,
          orphanDispositionSupervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
          deviceStore: dependencies.deviceStore,
          authoritySnapshotStore: dependencies.authoritySnapshotStore,
        },
      );
      if (
        readback.identity.sessionId !== capability.sessionId ||
        readback.identity.workspaceId !== capability.workspaceId ||
        readback.identity.deviceId !== capability.deviceId ||
        readback.identity.authorityRevision !== capability.authorityRevision ||
        readback.repository.repositoryId !== capability.repositoryId ||
        readback.goal.goalRef !== capability.activeGoalRef
      ) {
        throw new CloudDomainError("CAPABILITY_STALE", "engineering work status is outside the capability authority", 401);
      }
      return reply.send(readback);
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_WORK_STATUS_CAPABILITY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Fresh Desktop clean-install discovery is deliberately pre-ControlSession:
  // it is human-authenticated, read-only candidate projection only. It does
  // not create a session, bind a repository, create an Intent, or authorize
  // execution. The later capability route below is a different stage and
  // remains session/capability scoped.
  app.get("/v1/fresh-session-work-context", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma || !dependencies.resolveFreshSessionWorkspaces || !dependencies.resolveFreshSessionRepositories) {
        throw new CloudDomainError("FRESH_SESSION_DISCOVERY_UNAVAILABLE", "fresh-session work-context discovery is not configured", 503);
      }
      const query = freshSessionDiscoveryQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const workspaces = await dependencies.resolveFreshSessionWorkspaces(identity);
      const identityCanAutoSelect = workspaces.identityResolution === "NEW_ONLY" || workspaces.identityResolution === "OLD_ONLY";
      const selectedWorkspace = query.workspaceId
        ? workspaces.workspaces.find(candidate => candidate.workspaceId === query.workspaceId)
        : !workspaces.truncated && identityCanAutoSelect && workspaces.workspaces.length === 1
          ? workspaces.workspaces[0]
          : undefined;
      const repositories = selectedWorkspace
        ? await dependencies.resolveFreshSessionRepositories(identity, selectedWorkspace.workspaceId)
        : { repositories: [], truncated: false };
      return reply.send(await resolveFreshSessionWorkContextDiscovery(dependencies.engineeringIntentPrisma, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId ?? null,
        repositoryId: query.repositoryId ?? null,
        projectRef: query.projectRef ?? null,
        identityResolution: workspaces.identityResolution,
        workspaceCandidates: workspaces.workspaces,
        workspaceCandidatesTruncated: workspaces.truncated,
        repositoryCandidates: repositories.repositories,
        repositoryCandidatesTruncated: repositories.truncated,
      }));
    } catch (error) {
      const domain = asCloudError(error, "FRESH_SESSION_WORK_CONTEXT_DISCOVERY_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Fresh Desktop/MCP sessions consume the same Cloud session authority as
  // engineering-work-status. This route is a readonly projection only: it
  // never creates or binds a workspace, Intent, Goal, repository, or grant.
  app.get("/v1/control-capabilities/fresh-session-work-context", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma || !dependencies.controlPlaneStore) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "fresh-session work-context readback is not configured", 503);
      }
      const query = freshSessionWorkContextQuerySchema.parse(request.query);
      const capability = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      if (!capability.scope.includes("readonly_filesystem")) {
        throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "readonly filesystem capability scope is required", 403);
      }
      if (capability.workspaceId !== query.workspaceId || capability.sessionId !== query.sessionId || (query.deviceId !== undefined && query.deviceId !== capability.deviceId)) {
        throw new CloudDomainError("CAPABILITY_STALE", "capability is not scoped to the requested control session", 401);
      }
      const session = await dependencies.controlPlaneStore.getSession(capability.sessionId);
      if (
        !session ||
        session.status !== "ACTIVE" ||
        session.workspaceId !== capability.workspaceId ||
        session.deviceId !== capability.deviceId ||
        session.repositoryId !== capability.repositoryId ||
        session.activeGoalRef !== capability.activeGoalRef ||
        session.authorityRevision !== capability.authorityRevision
      ) {
        throw new CloudDomainError("CAPABILITY_STALE", "capability no longer matches the active control authority", 401);
      }
      const readback = await readFreshSessionWorkContext(
        { organizationId: session.organizationId, workspaceId: query.workspaceId, sessionId: query.sessionId, deviceId: query.deviceId },
        { controlPlaneStore: dependencies.controlPlaneStore, engineeringIntentPrisma: dependencies.engineeringIntentPrisma },
      );
      if (readback.sessionId !== capability.sessionId || (readback.workspaceId !== null && readback.workspaceId !== capability.workspaceId) || readback.repositoryId !== session.repositoryId) {
        throw new CloudDomainError("CAPABILITY_STALE", "fresh-session work-context is outside the capability authority", 401);
      }
      return reply.send(readback);
    } catch (error) {
      const domain = asCloudError(error, "FRESH_SESSION_WORK_CONTEXT_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string } }>("/v1/admin/workspaces/:workspaceId/material-operation-events", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.materialAuthorizationPrisma) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "material operation event source is not configured", 503);
      }
      const params = z.object({ workspaceId: uuid }).strict().parse(request.params);
      const query = materialOperationEventListQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const { session } = await requireMaterialOperationOwnerScope(identity, dependencies, {
        workspaceId: params.workspaceId,
        sessionId: query.sessionId,
        deviceId: query.deviceId,
      });
      return reply.send({
        source: "CLOUD_AUTHORITATIVE",
        events: await listPendingMaterialOperations(dependencies.materialAuthorizationPrisma, {
          organizationId: session.organizationId,
          workspaceId: session.workspaceId,
          sessionId: session.id,
          deviceId: session.deviceId,
          repositoryId: session.repositoryId!,
          authorityRevision: session.authorityRevision,
        }),
      });
    } catch (error) {
      const domain = asCloudError(error, "MATERIAL_OPERATION_EVENT_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { workspaceId: string } }>("/v1/admin/workspaces/:workspaceId/material-operation-events", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.materialAuthorizationPrisma) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "material operation event source is not configured", 503);
      }
      assertCloudAdministrationMutationOrigin(request);
      const params = z.object({ workspaceId: uuid }).strict().parse(request.params);
      const body = materialOperationEventRequestSchema.parse(request.body);
      if (!isMaterialAuthorizationOperation(body.operation) || body.operation === "WRITER_RECOVERY_STAGE_2") {
        throw new CloudDomainError("MATERIAL_AUTHORIZATION_OPERATION_REJECTED", "operation is not available in the owner approval inbox", 400);
      }
      const identity = await validateHumanBearer(request, dependencies);
      const { actorUserId, membershipId, session } = await requireMaterialOperationOwnerScope(identity, dependencies, {
        workspaceId: params.workspaceId,
        sessionId: body.sessionId,
        deviceId: body.deviceId,
        repositoryId: body.repositoryId,
        goalId: body.goalId,
        authorityRevision: body.authorityRevision,
        requireDesktopLease: false,
      });
      const event = await withMaterialOperationSessionLock(dependencies.materialAuthorizationPrisma, {
        organizationId: session.organizationId, workspaceId: session.workspaceId, sessionId: session.id,
        deviceId: session.deviceId, membershipId, actorUserId, repositoryId: session.repositoryId!,
        activeGoalRef: session.activeGoalRef!, authorityRevision: session.authorityRevision,
      }, async (tx, lockedSession) => {
        const pending = await listPendingMaterialOperations(tx, {
          organizationId: lockedSession.organizationId,
          workspaceId: lockedSession.workspaceId,
          sessionId: lockedSession.id,
          deviceId: lockedSession.deviceId,
          repositoryId: lockedSession.repositoryId!,
          authorityRevision: lockedSession.authorityRevision,
        });
        if (pending.length > 0) {
          throw new CloudDomainError("MATERIAL_OPERATION_ALREADY_PENDING", "resolve the existing pending operation before creating another", 409);
        }
        return createPendingMaterialOperation(tx, {
          organizationId: lockedSession.organizationId,
          workspaceId: lockedSession.workspaceId,
          sessionId: lockedSession.id,
          deviceId: lockedSession.deviceId,
          repositoryId: lockedSession.repositoryId!,
          goalId: body.goalId,
          operation: body.operation,
          authorityRevision: lockedSession.authorityRevision,
          targetDescription: body.targetDescription,
          scopeDescription: body.scopeDescription,
          planDescription: body.planDescription,
          actorUserId,
        });
      });
      return reply.code(201).send(event);
    } catch (error) {
      const domain = asCloudError(error, "MATERIAL_OPERATION_EVENT_CREATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { workspaceId: string; eventId: string } }>("/v1/admin/workspaces/:workspaceId/material-operation-events/:eventId/approve", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.materialAuthorizationPrisma) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "material authorization issue path is not configured", 503);
      }
      assertCloudAdministrationMutationOrigin(request);
      const params = materialOperationEventPathSchema.parse(request.params);
      const body = materialOperationEventApprovalSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const { actorUserId, membershipId, session } = await requireMaterialOperationOwnerScope(identity, dependencies, {
        workspaceId: params.workspaceId,
        sessionId: body.sessionId,
        deviceId: body.deviceId,
        repositoryId: body.repositoryId,
        goalId: body.goalId,
        authorityRevision: body.authorityRevision,
        requireDesktopLease: false,
      });
      const grant = await withMaterialOperationSessionLock(dependencies.materialAuthorizationPrisma, {
        organizationId: session.organizationId, workspaceId: session.workspaceId, sessionId: session.id,
        deviceId: session.deviceId, membershipId, actorUserId, repositoryId: session.repositoryId!,
        activeGoalRef: session.activeGoalRef!, authorityRevision: session.authorityRevision,
      }, async (tx, lockedSession) => {
        const event = await readPendingMaterialOperation(tx, lockedSession.organizationId, params.eventId);
        if (event.workspaceId !== lockedSession.workspaceId || event.sessionId !== lockedSession.id || event.deviceId !== lockedSession.deviceId
            || event.repositoryId !== lockedSession.repositoryId || event.goalId !== body.goalId || event.operation !== body.operation
            || event.scopeDigest !== body.scopeDigest.toLowerCase() || event.targetDigest !== body.targetDigest.toLowerCase()
            || event.planDigest !== body.planDigest.toLowerCase() || event.authorityRevision !== body.authorityRevision
            || event.targetDescription !== body.targetDescription || event.scopeDescription !== body.scopeDescription
            || event.planDescription !== body.planDescription) {
          throw new CloudDomainError("MATERIAL_OPERATION_CONFIRMATION_MISMATCH", "approval confirmation does not match the exact Cloud event", 409);
        }
        const approvedAt = new Date();
        const expiresAt = new Date(event.expiresAt);
        if (expiresAt.getTime() <= approvedAt.getTime()) {
          throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_EXPIRED", "material operation request has expired", 409);
        }
        const issued = await issueMaterialAuthorization(tx, {
          organizationId: lockedSession.organizationId,
          approvalRef: event.eventId,
          goalId: event.goalId,
          operation: event.operation,
          scopeDigest: event.scopeDigest,
          targetDigest: event.targetDigest,
          planDigest: event.planDigest,
          authorityRevision: event.authorityRevision,
          approvedAt,
          expiresAt,
          replayPolicy: "SINGLE_USE",
          actorUserId,
        });
        if (issued.status !== "ACTIVE" || issued.replayPolicy !== "SINGLE_USE"
            || issued.expiresAt !== event.expiresAt || issued.approvalRef !== event.eventId) {
          throw new CloudDomainError("MATERIAL_AUTHORIZATION_NOT_ACTIVE", "material authorization is no longer active", 409);
        }
        await markPendingMaterialOperationApproved(tx, {
          organizationId: lockedSession.organizationId,
          eventId: event.eventId,
          actorUserId,
          approvedAt,
        });
        const readback = await readMaterialAuthorization(tx, lockedSession.organizationId, event.eventId, approvedAt);
        if (readback.status !== "ACTIVE" || readback.replayPolicy !== "SINGLE_USE"
            || readback.expiresAt !== event.expiresAt || readback.approvalRef !== event.eventId
            || readback.goalId !== event.goalId || readback.operation !== event.operation
            || readback.scopeDigest !== event.scopeDigest || readback.targetDigest !== event.targetDigest
            || readback.planDigest !== event.planDigest || readback.authorityRevision !== event.authorityRevision
            || issued.status !== readback.status) {
          throw new CloudDomainError("MATERIAL_AUTHORIZATION_READBACK_INVALID", "exact Cloud authorization readback did not match the issued grant", 409);
        }
        return readback;
      });
      return reply.code(201).send(grant);
    } catch (error) {
      const domain = asCloudError(error, "MATERIAL_OPERATION_APPROVAL_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { workspaceId: string; eventId: string } }>("/v1/admin/workspaces/:workspaceId/material-operation-events/:eventId/cancel", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.materialAuthorizationPrisma) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "material operation event source is not configured", 503);
      }
      assertCloudAdministrationMutationOrigin(request);
      const params = materialOperationEventPathSchema.parse(request.params);
      const body = materialOperationEventSessionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const event = await readPendingMaterialOperation(dependencies.materialAuthorizationPrisma, identity.organizationId, params.eventId);
      const { actorUserId, membershipId, session } = await requireMaterialOperationOwnerScope(identity, dependencies, {
        workspaceId: params.workspaceId,
        sessionId: body.sessionId,
        deviceId: body.deviceId,
        repositoryId: event.repositoryId,
        goalId: event.goalId,
        authorityRevision: event.authorityRevision,
        requireDesktopLease: false,
      });
      if (event.workspaceId !== session.workspaceId || event.sessionId !== session.id || event.deviceId !== session.deviceId) {
        throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_SCOPE_MISMATCH", "event is outside the active owner session", 404);
      }
      await withMaterialOperationSessionLock(dependencies.materialAuthorizationPrisma, {
        organizationId: session.organizationId, workspaceId: session.workspaceId, sessionId: session.id,
        deviceId: session.deviceId, membershipId, actorUserId, repositoryId: session.repositoryId!,
        activeGoalRef: session.activeGoalRef!, authorityRevision: session.authorityRevision,
      }, async (tx, lockedSession) => {
        const current = await readPendingMaterialOperation(tx, lockedSession.organizationId, event.eventId);
        try {
          await readMaterialAuthorization(tx, lockedSession.organizationId, current.eventId);
          throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_NOT_PENDING", "an issued authorization cannot be cancelled", 409);
        } catch (error) {
          if (!(error instanceof CloudDomainError) || error.code !== "MATERIAL_AUTHORIZATION_NOT_FOUND") throw error;
        }
        await markPendingMaterialOperationCancelled(tx, {
          organizationId: lockedSession.organizationId,
          eventId: current.eventId,
          actorUserId,
        });
      });
      return reply.send({ eventId: event.eventId, status: "CANCELLED" });
    } catch (error) {
      const domain = asCloudError(error, "MATERIAL_OPERATION_EVENT_CANCEL_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string; eventId: string } }>("/v1/admin/workspaces/:workspaceId/material-operation-events/:eventId/authorization", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.materialAuthorizationPrisma) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "material authorization readback is not configured", 503);
      }
      const params = materialOperationEventPathSchema.parse(request.params);
      const query = materialOperationEventListQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const event = await readPendingMaterialOperation(dependencies.materialAuthorizationPrisma, identity.organizationId, params.eventId);
      const { session } = await requireMaterialOperationOwnerScope(identity, dependencies, {
        workspaceId: params.workspaceId,
        sessionId: query.sessionId,
        deviceId: query.deviceId,
        repositoryId: event.repositoryId,
        goalId: event.goalId,
        authorityRevision: event.authorityRevision,
      });
      if (event.workspaceId !== session.workspaceId || event.sessionId !== session.id || event.deviceId !== session.deviceId) {
        throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_SCOPE_MISMATCH", "event is outside the active owner session", 404);
      }
      const grant = await readMaterialAuthorization(dependencies.materialAuthorizationPrisma, session.organizationId, event.eventId);
      if (grant.goalId !== event.goalId || grant.operation !== event.operation || grant.scopeDigest !== event.scopeDigest
          || grant.targetDigest !== event.targetDigest || grant.planDigest !== event.planDigest
          || grant.authorityRevision !== event.authorityRevision) {
        throw new CloudDomainError("MATERIAL_AUTHORIZATION_SCOPE_MISMATCH", "authorization does not match the exact Cloud event", 409);
      }
      return reply.send(grant);
    } catch (error) {
      const domain = asCloudError(error, "MATERIAL_AUTHORIZATION_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { workspaceId: string; eventId: string } }>("/v1/admin/workspaces/:workspaceId/material-operation-events/:eventId/revoke", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.materialAuthorizationPrisma) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "material authorization revoke path is not configured", 503);
      }
      assertCloudAdministrationMutationOrigin(request);
      const params = materialOperationEventPathSchema.parse(request.params);
      const body = materialOperationEventRevokeSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const event = await readPendingMaterialOperation(dependencies.materialAuthorizationPrisma, identity.organizationId, params.eventId);
      const { actorUserId, membershipId, session } = await requireMaterialOperationOwnerScope(identity, dependencies, {
        workspaceId: params.workspaceId,
        sessionId: body.sessionId,
        deviceId: body.deviceId,
        repositoryId: event.repositoryId,
        goalId: event.goalId,
        authorityRevision: event.authorityRevision,
        requireDesktopLease: false,
      });
      if (event.workspaceId !== session.workspaceId || event.sessionId !== session.id || event.deviceId !== session.deviceId) {
        throw new CloudDomainError("MATERIAL_OPERATION_REQUEST_SCOPE_MISMATCH", "event is outside the active owner session", 404);
      }
      const grant = await withMaterialOperationSessionLock(dependencies.materialAuthorizationPrisma, {
        organizationId: session.organizationId, workspaceId: session.workspaceId, sessionId: session.id,
        deviceId: session.deviceId, membershipId, actorUserId, repositoryId: session.repositoryId!,
        activeGoalRef: session.activeGoalRef!, authorityRevision: session.authorityRevision,
      }, async (tx, lockedSession) => {
        await revokeMaterialAuthorization(tx, {
          organizationId: lockedSession.organizationId,
          approvalRef: event.eventId,
          revokedBy: actorUserId,
          actorUserId,
          reason: body.reason,
        });
        const readback = await readMaterialAuthorization(tx, lockedSession.organizationId, event.eventId);
        if (readback.status !== "REVOKED" || readback.revokedBy !== actorUserId
            || readback.revocationReason !== body.reason) {
          throw new CloudDomainError("MATERIAL_AUTHORIZATION_READBACK_INVALID", "exact Cloud revocation readback did not match the request", 409);
        }
        return readback;
      },
      );
      return reply.send(grant);
    } catch (error) {
      const domain = asCloudError(error, "MATERIAL_AUTHORIZATION_REVOKE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Material authorization readback is Cloud-owned and append-only. Issue,
  // consume, and revoke remain service-level operations behind their own
  // material policy; this capability route only proves the exact grant that a
  // Desktop/Companion continuation is asking to reuse.
  app.get<{ Params: { approvalRef: string } }>("/v1/control-capabilities/material-authorizations/:approvalRef", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.materialAuthorizationPrisma || !dependencies.controlPlaneStore || !dependencies.goalBindingPrisma) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "material authorization readback is not configured", 503);
      }
      const params = materialAuthorizationPathSchema.parse(request.params);
      const query = materialAuthorizationReadbackQuerySchema.parse(request.query);
      const capability = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      if (!capability.scope.includes("readonly_filesystem")) throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "readonly filesystem capability scope is required", 403);
      if (capability.workspaceId !== query.workspaceId || capability.sessionId !== query.sessionId || (query.deviceId !== undefined && query.deviceId !== capability.deviceId)) throw new CloudDomainError("CAPABILITY_STALE", "capability is not scoped to the requested control session", 401);
      const session = await dependencies.controlPlaneStore.getSession(capability.sessionId);
      if (!session || session.status !== "ACTIVE" || session.workspaceId !== capability.workspaceId || session.deviceId !== capability.deviceId || session.repositoryId !== capability.repositoryId || session.activeGoalRef !== capability.activeGoalRef || session.authorityRevision !== capability.authorityRevision) throw new CloudDomainError("CAPABILITY_STALE", "capability no longer matches the active control authority", 401);
      const goal = await (dependencies.goalBindingPrisma as any).goal.findUnique({ where: { id_organizationId_workspaceId: { id: query.goalId, organizationId: session.organizationId, workspaceId: session.workspaceId } }, select: { id: true, codexGoalId: true, status: true } });
      if (!goal || goal.id !== query.goalId || goal.status !== "ACTIVE" || goal.codexGoalId !== capability.activeGoalRef) throw new CloudDomainError("CAPABILITY_STALE", "material authorization Goal is outside the active capability authority", 401);
      const grant = await readMaterialAuthorization(dependencies.materialAuthorizationPrisma, session.organizationId, params.approvalRef);
      if (grant.goalId !== query.goalId || grant.operation !== query.operation || grant.scopeDigest !== query.scopeDigest.toLowerCase() || grant.targetDigest !== (query.targetDigest?.toLowerCase() ?? null) || grant.planDigest !== (query.planDigest?.toLowerCase() ?? null) || grant.authorityRevision !== query.authorityRevision) throw new CloudDomainError("MATERIAL_AUTHORIZATION_SCOPE_MISMATCH", "material authorization does not match the exact requested operation", 409);
      return reply.send(grant);
    } catch (error) {
      const domain = asCloudError(error, "MATERIAL_AUTHORIZATION_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // The only remote material-authorization mutation surface. This is a
  // request-scoped consume operation, not a generic grant-admin API: the
  // existing Cloud capability/session authority must still prove the exact
  // workspace, device, repository, active Goal, and authority revision before
  // the serializable ledger transition is attempted.
  app.post<{ Params: { approvalRef: string } }>("/v1/control-capabilities/material-authorizations/:approvalRef/consume", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.materialAuthorizationPrisma || !dependencies.controlPlaneStore || !dependencies.goalBindingPrisma) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "material authorization consume is not configured", 503);
      }
      const params = materialAuthorizationPathSchema.parse(request.params);
      const body = materialAuthorizationConsumeSchema.parse(request.body);
      if (params.approvalRef.startsWith(UNSTARTED_WRITER_RECOVERY_AUTHORIZATION_PREFIX)) {
        throw new CloudDomainError("MATERIAL_AUTHORIZATION_OPERATION_REJECTED", "the signed Writer recovery admission must consume this authorization", 403);
      }
      const capability = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      if (!capability.scope.includes("readonly_filesystem")) throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "readonly filesystem capability scope is required", 403);
      if (capability.workspaceId !== body.workspaceId || capability.sessionId !== body.sessionId || capability.deviceId !== body.deviceId || capability.authorityRevision !== body.authorityRevision) throw new CloudDomainError("CAPABILITY_STALE", "capability is not scoped to the requested control session", 401);
      const session = await dependencies.controlPlaneStore.getSession(capability.sessionId);
      if (!session || session.status !== "ACTIVE" || session.workspaceId !== capability.workspaceId || session.deviceId !== capability.deviceId || session.repositoryId !== capability.repositoryId || session.activeGoalRef !== capability.activeGoalRef || session.authorityRevision !== capability.authorityRevision || !session.repositoryId || !session.activeGoalRef || !session.membershipId) throw new CloudDomainError("CAPABILITY_STALE", "capability no longer matches the active control authority", 401);
      if (dependencies.controlPlaneStore.isDeviceActive && !(await dependencies.controlPlaneStore.isDeviceActive(session.deviceId, session.workspaceId))) throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 401);
      if (!(await dependencies.controlPlaneStore.isRepositoryAssignedToMembership(session.membershipId, session.repositoryId, session.workspaceId)) || !(await dependencies.controlPlaneStore.isRepositoryDeclaredForDevice(session.membershipId, session.repositoryId, session.workspaceId, session.deviceId))) throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository is not authorized for this active device session", 401);
      const goal = await (dependencies.goalBindingPrisma as any).goal.findUnique({ where: { id_organizationId_workspaceId: { id: body.goalId, organizationId: session.organizationId, workspaceId: session.workspaceId } }, select: { id: true, codexGoalId: true, status: true } });
      if (!goal || goal.id !== body.goalId || goal.status !== "ACTIVE" || goal.codexGoalId !== capability.activeGoalRef) throw new CloudDomainError("CAPABILITY_STALE", "material authorization Goal is outside the active capability authority", 401);
      const grant = await consumeMaterialAuthorization(dependencies.materialAuthorizationPrisma, {
        organizationId: session.organizationId,
        approvalRef: params.approvalRef,
        goalId: body.goalId,
        operation: body.operation,
        scopeDigest: body.scopeDigest.toLowerCase(),
        targetDigest: body.targetDigest?.toLowerCase() ?? null,
        planDigest: body.planDigest?.toLowerCase() ?? null,
        authorityRevision: body.authorityRevision,
        consumedBy: body.consumedBy,
        consumptionRef: body.consumptionRef,
      });
      if (grant.status !== "CONSUMED" || grant.goalId !== body.goalId || grant.operation !== body.operation || grant.scopeDigest !== body.scopeDigest.toLowerCase() || grant.targetDigest !== (body.targetDigest?.toLowerCase() ?? null) || grant.planDigest !== (body.planDigest?.toLowerCase() ?? null) || grant.authorityRevision !== body.authorityRevision || grant.consumedBy !== body.consumedBy || grant.consumptionRef !== body.consumptionRef) throw new CloudDomainError("MATERIAL_AUTHORIZATION_READBACK_INVALID", "consumed material authorization readback is outside the exact request", 409);
      return reply.send(grant);
    } catch (error) {
      const domain = asCloudError(error, "MATERIAL_AUTHORIZATION_CONSUME_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { capabilityId: string } }>("/v1/control-capabilities/:capabilityId/revoke", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const params = capabilityPathSchema.parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const capability = await dependencies.controlPlaneStore.getCapabilityById(params.capabilityId);
      if (!capability) throw new CloudDomainError("CAPABILITY_NOT_FOUND", "capability was not found", 404);
      const session = await dependencies.controlPlaneStore.getSession(capability.sessionId);
      if (!session || session.organizationId !== identity.organizationId) throw new CloudDomainError("CAPABILITY_NOT_FOUND", "capability was not found", 404);
      const membership = await dependencies.resolveMembership(identity, session.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      await revokeReadonlyCapability(capability.id, dependencies.controlPlaneStore);
      return reply.send({ capabilityId: capability.id, revoked: true });
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_REVOKE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { sessionId: string } }>("/v1/control-sessions/:sessionId/close", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const params = controlSessionPathSchema.parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const session = await dependencies.controlPlaneStore.getSession(params.sessionId);
      if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      const membership = await dependencies.resolveMembership(identity, session.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role) || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const closed = await closeControlSession(session.id, dependencies.controlPlaneStore, Date.now(), membership.userId);
      return reply.send({ sessionId: closed.id, status: closed.status, authorityRevision: closed.authorityRevision, closedAt: closed.closedAt === null ? null : new Date(closed.closedAt).toISOString() });
    } catch (error) {
      const domain = asCloudError(error, "CONTROL_SESSION_CLOSE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/engineering-intents", async (request, reply) => {
    try {
      if (!dependencies.engineeringIntentPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Engineering Intent persistence is not configured", 503);
      const body = engineeringIntentCreateSchema.parse(request.body);
      const identity = await validatePmHumanIdentity(request, dependencies);
      const usesOriginalMcpAccess = typeof request.headers["cf-access-jwt-assertion"] === "string"
        && request.headers.authorization === undefined;
      if (usesOriginalMcpAccess) {
        const payload = parseEngineeringIntentByVersion(body.payload);
        if (payload.state !== "INTENT_DRAFT" || payload.revisionIdentity.revisionNumber !== 1) {
          throw new CloudDomainError("PM_DRAFT_REQUIRED", "the original MCP Access lane may create only an initial INTENT_DRAFT", 403);
        }
      }
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      const result = await runCloudCapabilityOperation({
        dependencies, identity, workspaceId: body.workspaceId, actorUserId: membership.userId,
        operationId: "pm.planloop_engineering_intent_create", requestId: request.id,
        reportAnalyticsFailure: errorCode => request.log.error({ errorCode }, "failed to record Cloud capability usage event"),
        execute: () => createEngineeringIntent(dependencies.engineeringIntentPrisma!, membership.userId!, body),
      });
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_INTENT_CREATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { intentId: string } }>("/v1/engineering-intents/:intentId/proposal-decisions", async (request, reply) => {
    try {
      if (!dependencies.engineeringIntentPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Engineering Intent persistence is not configured", 503);
      const params = { intentId: engineeringIntentIdSchema.parse(request.params.intentId) };
      const body = engineeringProposalDecisionRecordSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "PM/Human product authority is required for a promotion decision", 403);
      return reply.code(201).send(await recordEngineeringProposalDecision(dependencies.engineeringIntentPrisma, membership.userId, { ...body, intentId: params.intentId }));
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_PROPOSAL_DECISION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { intentId: string } }>("/v1/engineering-intents/:intentId/revisions", async (request, reply) => {
    try {
      if (!dependencies.engineeringIntentPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Engineering Intent persistence is not configured", 503);
      const params = { intentId: engineeringIntentIdSchema.parse(request.params.intentId) };
      const body = engineeringIntentRevisionSchema.parse(request.body);
      const identity = await validatePmHumanIdentity(request, dependencies);
      if (body.proposalDecision && isNativePmIdentity(identity)) {
        throw new CloudDomainError("PM_OAUTH_SCOPE_INSUFFICIENT", "a PM credential cannot approve a proposal decision", 403);
      }
      if (body.proposalDecision && request.headers["cf-access-jwt-assertion"] !== undefined && request.headers.authorization === undefined) {
        throw new CloudDomainError("PM_ACCESS_SCOPE_INSUFFICIENT", "the original MCP Access session cannot approve a proposal decision", 403);
      }
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      const revision = await runCloudCapabilityOperation({
        dependencies, identity, workspaceId: body.workspaceId, actorUserId: membership.userId,
        operationId: "pm.planloop_engineering_intent_revision_append", requestId: request.id,
        reportAnalyticsFailure: errorCode => request.log.error({ errorCode }, "failed to record Cloud capability usage event"),
        execute: () => appendEngineeringIntentRevision(dependencies.engineeringIntentPrisma!, membership.userId!, { ...body, intentId: params.intentId }),
      });
      return reply.code(201).send(revision);
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_INTENT_REVISION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { intentId: string } }>("/v1/engineering-intents/:intentId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Engineering Intent persistence is not configured", 503);
      const params = { intentId: engineeringIntentIdSchema.parse(request.params.intentId) };
      const query = engineeringIntentReadbackQuerySchema.parse(request.query);
      const identity = await validatePmHumanIdentity(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      return reply.send(await readEngineeringIntent(dependencies.engineeringIntentPrisma, params.intentId, identity.organizationId, query.workspaceId));
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_INTENT_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Bounded read-only composition of existing authoritative work facts. This
  // route does not mutate Goal, Intent, writer custody, or runtime state.
  app.get("/v1/engineering-work-status", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma || !dependencies.controlPlaneStore) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "engineering work status readback is not configured", 503);
      }
      const query = engineeringWorkStatusQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      return reply.send(await readAuthoritativeEngineeringWorkStatus(
        { organizationId: identity.organizationId, ...query },
        {
          engineeringIntentPrisma: dependencies.engineeringIntentPrisma,
          goalBindingPrisma: dependencies.goalBindingPrisma,
          controlPlaneStore: dependencies.controlPlaneStore,
          writerLeaseCustody: dependencies.writerLeaseCustody,
          orphanDispositionSupervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
          deviceStore: dependencies.deviceStore,
          authoritySnapshotStore: dependencies.authoritySnapshotStore,
        },
      ));
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_WORK_STATUS_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { intentId: string } }>("/v1/engineering-intents/:intentId/goal-link", async (request, reply) => {
    try {
      if (!dependencies.engineeringIntentPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Engineering Intent persistence is not configured", 503);
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Goal persistence is not configured", 503);
      const params = { intentId: engineeringIntentIdSchema.parse(request.params.intentId) };
      const body = engineeringIntentGoalLinkSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !membership.membershipId || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      return reply.send(await linkEngineeringIntentGoal(dependencies.engineeringIntentPrisma, membership.userId, {
        ...body,
        intentId: params.intentId,
        actorMembershipId: membership.membershipId,
      }));
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_INTENT_GOAL_LINK_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/pm/bootstrap", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Engineering Intent persistence is not configured", 503);
      const queryless = z.object({}).strict().safeParse(request.query).success;
      const workspaceMcp = z.object({ workspaceMcp: z.literal("true") }).strict().safeParse(request.query).success;
      const cloudflareAccess = z.object({ cloudflareAccess: z.literal("true") }).strict().safeParse(request.query).success;
      if (queryless || workspaceMcp || cloudflareAccess) {
        const runtime = dependencies.nativeHumanAuth;
        if (!runtime || (!cloudflareAccess && !(workspaceMcp ? runtime.config.workspaceMcpOAuthResource : runtime.config.pmOAuthResource))) {
          throw new CloudDomainError("INVALID_REQUEST", "Intent and workspace are required", 400);
        }
        if (!dependencies.resolveFreshSessionWorkspaces) throw new CloudDomainError("RUNTIME_NOT_READY", "workspace readback is not configured", 503);
        const identity = cloudflareAccess
          ? await validateOriginalMcpCloudflareIdentity(cloudflareAccessAssertion(request), dependencies)
          : await validateNativePmBearer(
            bearer(request), runtime, workspaceMcp ? WORKSPACE_MCP_OAUTH_SCOPE : NATIVE_PM_OAUTH_SCOPE,
          );
        const resolved = await dependencies.resolveFreshSessionWorkspaces(identity);
        if (resolved.identityResolution !== "NEW_ONLY" || (!cloudflareAccess && resolved.userId !== identity.claims.pl_user) || resolved.truncated) {
          throw new CloudDomainError("PM_WORKSPACE_CONTEXT_UNAVAILABLE", "a complete workspace projection is required", 403);
        }
        const workspaces = resolved.workspaces.flatMap(workspace =>
          workspace.status === "ACTIVE" && workspace.organizationId === identity.organizationId && workspace.membershipId
            ? [{
              organizationId: workspace.organizationId,
              workspaceId: workspace.workspaceId,
              membershipId: workspace.membershipId,
              role: workspace.role,
              displayName: workspace.displayName ?? null,
            }]
            : [],
        );
        if (!workspaces.length) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
        return reply.send({ authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", workspaces, executionAuthorized: false });
      }
      const query = pmBootstrapQuerySchema.parse(request.query);
      const identity = await validatePmHumanIdentity(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      const bootstrap = await runCloudCapabilityOperation({
        dependencies, identity, workspaceId: query.workspaceId, actorUserId: membership.userId ?? "",
        operationId: "pm.planloop_pm_context_get", requestId: request.id,
        reportAnalyticsFailure: errorCode => request.log.error({ errorCode }, "failed to record Cloud capability usage event"),
        execute: async () => projectPmBootstrap(await readEngineeringIntent(dependencies.engineeringIntentPrisma!, query.intentId, identity.organizationId, query.workspaceId)),
      });
      return reply.send(bootstrap);
    } catch (error) {
      const domain = asCloudError(error, "PM_BOOTSTRAP_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/workspace-mcp/repository-tool", async (request, reply) => {
    reply.header("cache-control", "no-store");
    let activeWorkspaceMembershipValidated = false;
    let managedRepositoryRequestId: string | undefined;
    try {
      const runtime = dependencies.nativeHumanAuth;
      if (!runtime?.config.workspaceMcpOAuthResource) throw new CloudDomainError("WORKSPACE_MCP_UNAVAILABLE", "workspace MCP is not configured", 404);
      const body = z.object({
        workspaceId: uuid,
        repositoryAlias: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
        tool: z.enum(MANAGED_REPOSITORY_TOOLS),
        arguments: z.record(z.string(), z.unknown()),
      }).strict().parse(request.body);
      const identity = await validateNativePmBearer(bearer(request), runtime, WORKSPACE_MCP_OAUTH_SCOPE);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.membershipId || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      }
      activeWorkspaceMembershipValidated = true;
      managedRepositoryRequestId = randomUUID();
      if (!dependencies.repoLocalAuthorityPrisma || !dependencies.controlPlaneStore || !dependencies.managedRepositoryTransport) {
        throw new CloudDomainError("MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE", "managed repository transport is unavailable", 503);
      }
      return reply.send(await callManagedRepositoryTool(
        dependencies.repoLocalAuthorityPrisma, dependencies.controlPlaneStore, dependencies.managedRepositoryTransport,
        { organizationId: identity.organizationId, workspaceId: body.workspaceId, membershipId: membership.membershipId },
        body,
      ));
    } catch (error) {
      const domain = asCloudError(error, "MANAGED_REPOSITORY_TOOL_REJECTED", 400);
      const diagnostic = activeWorkspaceMembershipValidated && managedRepositoryRequestId
        ? managedRepositoryFailureDiagnostic(error, managedRepositoryRequestId)
        : null;
      if (diagnostic) console.info(JSON.stringify({
        event: "managed_repository_tool_failure",
        route: "/v1/workspace-mcp/repository-tool",
        requestId: diagnostic.requestId,
        failureStage: diagnostic.failureStage,
        httpStatus: diagnostic.httpStatus,
        errorCode: domain.code,
      }));
      return reply.code(domain.httpStatus).send({
        error: domain.code,
        ...(diagnostic ? { diagnostic } : {}),
      });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/execution-scope-approvals", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Goal scope approval persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = executionScopeApprovalCreateSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const result = await freezeExecutionScope(dependencies.goalBindingPrisma, {
        organizationId: identity.organizationId,
        workspaceId: body.workspaceId,
        goalId: params.goalId,
        goalVersionId: body.goalVersionId,
        repositoryBindingId: body.repositoryBindingId,
        approvedByUserId: membership.userId,
        planPayload: body.planPayload,
        allowedRelativePaths: body.allowedRelativePaths,
        firstExecutionJobId: body.firstExecutionJobId,
      });
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "EXECUTION_SCOPE_APPROVAL_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { sessionId: string } }>("/v1/admin/sessions/:sessionId/goal-authority-readback", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const { sessionId } = z.object({ sessionId: uuid }).strict().parse(request.params);
      const { workspaceId, diagnostics, repositoryAlias } = z.object({
        workspaceId: uuid,
        diagnostics: z.literal("1").optional(),
        repositoryAlias: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u).optional(),
      }).strict().parse(request.query);
      if (repositoryAlias && diagnostics !== "1") throw new CloudDomainError("INVALID_REQUEST", "repositoryAlias requires diagnostics=1", 400);
      const identity = await validateHumanOrConnectorBearer(request, dependencies, WORKSPACE_MCP_OAUTH_SCOPE);
      const membership = await dependencies.resolveMembership(identity, workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Goal authority persistence is not configured", 503);
      // Preserve the existing tenant-hiding boundary before returning any
      // managed admission counts or status bits for an explicit Session.
      const scopedSession = await dependencies.goalBindingPrisma.controlSession.findFirst({
        where: { id: sessionId, organizationId: identity.organizationId, workspaceId },
        select: { id: true },
      });
      if (!scopedSession) throw new CloudDomainError("GOAL_REPO_BINDING_NOT_FOUND", "current Goal authority was not found in this workspace", 404);

      const admissionRequestId = diagnostics === "1" && repositoryAlias ? randomUUID() : undefined;
      const managedRepositoryAdmission = admissionRequestId
        ? await readManagedRepositoryAdmissionDiagnostic({
          prisma: dependencies.repoLocalAuthorityPrisma,
          store: dependencies.controlPlaneStore,
          transport: dependencies.managedRepositoryTransport,
          authority: {
            organizationId: identity.organizationId,
            workspaceId,
            membershipId: membership.membershipId ?? "",
          },
          sessionId,
          repositoryAlias: repositoryAlias!,
          requestId: admissionRequestId,
        })
        : undefined;
      if (managedRepositoryAdmission) console.info(JSON.stringify({
        event: "managed_repository_admission_diagnostic",
        route: "/v1/admin/sessions/:sessionId/goal-authority-readback",
        requestId: managedRepositoryAdmission.requestId,
        requestScope: managedRepositoryAdmission.requestScope.status,
        checks: {
          sessionSelection: managedRepositoryAdmission.checks.sessionSelection.status,
          goalRepoBinding: managedRepositoryAdmission.checks.goalRepoBinding.status,
          formalGoalAuthority: managedRepositoryAdmission.checks.formalGoalAuthority.status,
          deviceLease: managedRepositoryAdmission.checks.deviceLease.status,
          endpointRegistration: managedRepositoryAdmission.checks.endpointRegistration.status,
          repositoryAlias: managedRepositoryAdmission.checks.repositoryAlias.status,
          revisions: managedRepositoryAdmission.checks.revisions.status,
          managedTunnelBinding: managedRepositoryAdmission.checks.managedTunnelBinding.status,
          effectiveCapabilityPolicy: managedRepositoryAdmission.checks.effectiveCapabilityPolicy.status,
        },
        failureCode: managedRepositoryAdmission.failureCode ?? null,
      }));

      let readback: Awaited<ReturnType<typeof getWorkspaceAdminGoalAuthorityReadback>> | null;
      let goalAuthorityReadbackStatus: { authority: "NOT_PROVEN"; executionAuthority: false; failureCode: string } | undefined;
      try {
        readback = await getWorkspaceAdminGoalAuthorityReadback(
          dependencies.goalBindingPrisma,
          sessionId,
          identity.organizationId,
          workspaceId,
        );
      } catch (error) {
        if (!managedRepositoryAdmission || !(error instanceof CloudDomainError)) throw error;
        const safeReadbackCodes = new Set([
          "SESSION_NOT_ACTIVE",
          "GOAL_REPO_BINDING_NOT_FOUND",
          "STALE_AUTHORITY_REVISION",
          "REPOSITORY_BINDING_MISMATCH",
        ]);
        readback = null;
        goalAuthorityReadbackStatus = {
          authority: "NOT_PROVEN",
          executionAuthority: false,
          failureCode: safeReadbackCodes.has(error.code) ? error.code : "GOAL_AUTHORITY_READBACK_REJECTED",
        };
      }
      let responseReadback: unknown = readback;
      if (diagnostics === "1" && readback?.authority === "NOT_PROVEN" && readback.binding) {
        try {
          const staleBindingDiagnostics = await getWorkspaceAdminStaleBindingDiagnostics(
            dependencies.goalBindingPrisma, sessionId, identity.organizationId, workspaceId, membership.userId,
            readback.session.authorityRevision, readback.binding.bindingId,
          );
          responseReadback = { ...readback, staleBindingDiagnostics };
        } catch (error) {
          if (error instanceof CloudDomainError && (error.httpStatus === 403 || error.httpStatus === 404)) throw error;
          responseReadback = { ...readback, staleBindingDiagnostics: { authority: "NOT_PROVEN", executionAuthority: false, reason: "DIAGNOSTIC_READ_UNAVAILABLE" } };
        }
      }
      return reply.send({
        readback: responseReadback,
        ...(goalAuthorityReadbackStatus ? { goalAuthorityReadbackStatus } : {}),
        ...(managedRepositoryAdmission ? { managedRepositoryAdmission } : {}),
      });
    } catch (error) {
      const domain = asCloudError(error, "GOAL_AUTHORITY_READBACK_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { workspaceId: string; goalId: string; goalVersionId: string } }>("/v1/admin/workspaces/:workspaceId/goals/:goalId/versions/:goalVersionId/contract", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const { workspaceId, goalId, goalVersionId } = z.object({ workspaceId: uuid, goalId: uuid, goalVersionId: uuid }).strict().parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "GoalVersion persistence is not configured", 503);
      const readback = await getWorkspaceAdminGoalVersionContractReadback(
        dependencies.goalBindingPrisma,
        identity.organizationId,
        workspaceId,
        goalId,
        goalVersionId,
      );
      return reply.send({ readback });
    } catch (error) {
      const domain = asCloudError(error, "GOAL_VERSION_CONTRACT_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { sessionId: string } }>("/v1/admin/sessions/:sessionId/unstarted-writer-recovery", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma || !dependencies.writerLeaseCustody) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "Writer recovery persistence is not configured", 503);
      }
      const { sessionId } = z.object({ sessionId: uuid }).strict().parse(request.params);
      const { workspaceId, deviceId } = z.object({ workspaceId: uuid, deviceId: uuid }).strict().parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const review = await reviewUnstartedWriterRecoveryAuthorization(
        dependencies.goalBindingPrisma, dependencies.writerLeaseCustody,
        { organizationId: identity.organizationId, workspaceId, sessionId, deviceId, userId: membership.userId },
        Date.now(), dependencies.secondStageWriterRecoveryTargetDigest,
      );
      return reply.send({ review });
    } catch (error) {
      const domain = asCloudError(error, "RECOVERY_AUTHORIZATION_REVIEW_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { jobId: string } }>("/v1/engineering-execution-jobs/:jobId/unstarted-writer-recovery-authorization", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Writer recovery persistence is not configured", 503);
      const { jobId } = z.object({ jobId: uuid }).strict().parse(request.params);
      const body = unstartedWriterRecoveryAuthorizationSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const grant = await issueUnstartedWriterRecoveryAuthorization(dependencies.goalBindingPrisma, {
        ...body, jobId, organizationId: identity.organizationId, userId: membership.userId,
      }, dependencies.secondStageWriterRecoveryTargetDigest);
      return reply.send(grant);
    } catch (error) {
      const domain = asCloudError(error, "RECOVERY_AUTHORIZATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/execution-admissions", async (request, reply) => {
    reply.header("cache-control", "no-store");
    let companionDemandEvent: RecordVerifiedCompanionCapabilityEventInput | null = null;
    try {
      if (!dependencies.goalBindingPrisma || !dependencies.writerLeaseCustody) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "execution admission persistence is not configured", 503);
      }
      let signedRequest;
      try { signedRequest = parseExecutionAdmissionRequestV1(request.body); }
      catch { throw new CloudDomainError("INVALID_EXECUTION_ADMISSION_REQUEST", "execution admission request is invalid", 400); }
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, signedRequest.facts.workspaceId);
      if (!membership.membershipActive || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      }
      companionDemandEvent = {
        organizationId: identity.organizationId,
        workspaceId: signedRequest.facts.workspaceId,
        actorUserId: membership.userId,
        sessionId: signedRequest.facts.sessionId,
        repositoryId: signedRequest.facts.repositoryId,
        goalRef: signedRequest.facts.goalId,
        requestId: signedRequest.facts.requestId,
        receiptDigest: computePayloadDigest(signedRequest.facts),
        eventType: "UNMET_DEMAND",
        result: "DENIED",
      };
      const result = await admitExecutionAndIssueWriterLease({
        prisma: dependencies.goalBindingPrisma,
        writerLeaseCustody: dependencies.writerLeaseCustody,
        orphanDispositionSupervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
        organizationId: identity.organizationId,
        actorUserId: membership.userId,
        request: signedRequest,
        allowedSecondStageTargetDigest: dependencies.secondStageWriterRecoveryTargetDigest,
      });
      return reply.code(result.reused ? 200 : 201).send({
        contractVersion: 1,
        messageType: "execution.admission.result",
        requestId: result.requestId,
        executionRunId: result.executionRunId,
        ...(result.executionJobId ? { engineeringExecutionJobId: result.executionJobId } : {}),
        writerLease: result.writerLease,
        scopeApprovalId: result.scopeApprovalId,
        scopeDigest: result.scopeDigest,
        reused: result.reused,
      });
    } catch (error) {
      const domain = asCloudError(error, "EXECUTION_ADMISSION_REJECTED", 400);
      if (domain.code === "EXECUTION_SOURCE_WRITE_NOT_ALLOWED" && companionDemandEvent && dependencies.platformCapabilityUsageAnalytics) {
        try {
          await dependencies.platformCapabilityUsageAnalytics.recordVerifiedCompanionCapabilityEvent(companionDemandEvent);
        } catch {
          console.error("event=capabilityUsage.companionDemandWriteFailed");
        }
      }
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Desktop outbound pull. A claim is returned only for the exact active
  // session project and its current repository binding on the target device.
  app.post("/v1/engineering-execution-jobs/claim", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "engineering job persistence is not configured", 503);
      const body = engineeringExecutionJobClaimSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.membershipId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active membership is required to pull execution work", 403);
      const device = await dependencies.deviceStore.getDevice(body.deviceId);
      if (!device || device.status !== "ACTIVE" || device.organizationId !== identity.organizationId || device.workspaceId !== body.workspaceId || device.membershipId !== membership.membershipId) {
        throw new CloudDomainError("EXECUTION_JOB_DEVICE_BINDING_MISMATCH", "the target device is not active for this membership and workspace", 403);
      }
      await requireActiveDesktopLease(dependencies, { organizationId: identity.organizationId, workspaceId: body.workspaceId, membershipId: membership.membershipId, deviceId: body.deviceId });
      let job = await claimPendingEngineeringExecutionJob({
        prisma: dependencies.engineeringIntentPrisma,
        organizationId: identity.organizationId,
        workspaceId: body.workspaceId,
        sessionId: body.sessionId,
        deviceId: body.deviceId,
        writerLeaseCustody: dependencies.writerLeaseCustody,
        orphanDispositionSupervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
      });
      let successorDispatch: GoalContinuationSuccessorDispatchResultV1 | GoalContinuationOrphanSuccessorDispatchResultV2 | null = null;
      if (!job && body.includeUnstartedRecovery && membership.userId && ["workspace_owner", "workspace_admin"].includes(membership.role) && dependencies.writerLeaseCustody) {
        job = await readUnstartedWriterRecoveryCandidate(
          dependencies.engineeringIntentPrisma, dependencies.writerLeaseCustody,
          { organizationId: identity.organizationId, workspaceId: body.workspaceId, sessionId: body.sessionId, deviceId: body.deviceId, userId: membership.userId },
          Date.now(), dependencies.secondStageWriterRecoveryTargetDigest,
        );
      }
      if (!job && membership.userId && dependencies.goalBindingPrisma && dependencies.writerLeaseCustody) {
        successorDispatch = await createGoalContinuationSuccessorForCurrentSession({
          prisma: dependencies.goalBindingPrisma,
          writerLeaseCustody: dependencies.writerLeaseCustody,
          organizationId: identity.organizationId,
          workspaceId: body.workspaceId,
          actorUserId: membership.userId,
          actorMembershipId: membership.membershipId,
          sessionId: body.sessionId,
          deviceId: body.deviceId,
          candidateIntegrityApprovedRuntime: dependencies.candidateIntegrityApprovedRuntime ?? null,
          supervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
        });
        if (successorDispatch.state === "CREATED" || successorDispatch.state === "REUSED") {
          job = await claimPendingEngineeringExecutionJob({
            prisma: dependencies.engineeringIntentPrisma,
            organizationId: identity.organizationId,
            workspaceId: body.workspaceId,
            sessionId: body.sessionId,
            deviceId: body.deviceId,
            writerLeaseCustody: dependencies.writerLeaseCustody,
            orphanDispositionSupervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
          });
        } else if (successorDispatch.state === "NO_PREDECESSOR"
          || successorDispatch.state === "BLOCKED" && successorDispatch.reason === "SUCCESSOR_AUTHORIZATION_NOT_ACTIVE") {
          const v1DispatchResult = successorDispatch;
          const orphanDispatchResult = await createGoalContinuationOrphanSuccessorForCurrentSession({
            prisma: dependencies.goalBindingPrisma,
            writerLeaseCustody: dependencies.writerLeaseCustody,
            supervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
            organizationId: identity.organizationId,
            workspaceId: body.workspaceId,
            actorUserId: membership.userId,
            actorMembershipId: membership.membershipId,
            sessionId: body.sessionId,
            deviceId: body.deviceId,
            candidateIntegrityApprovedRuntime: dependencies.candidateIntegrityApprovedRuntime ?? null,
          });
          successorDispatch = orphanDispatchResult.state === "NO_ORPHAN_PREDECESSOR"
            ? v1DispatchResult
            : orphanDispatchResult;
          if (orphanDispatchResult.state === "CREATED" || orphanDispatchResult.state === "REUSED") {
            job = await claimPendingEngineeringExecutionJob({
              prisma: dependencies.engineeringIntentPrisma,
              organizationId: identity.organizationId,
              workspaceId: body.workspaceId,
              sessionId: body.sessionId,
              deviceId: body.deviceId,
              writerLeaseCustody: dependencies.writerLeaseCustody,
              orphanDispositionSupervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
            });
          }
        }
      }
      return reply.send({ job: job ? {
        jobId: job.id,
        intentId: job.intentId,
        ...(typeof job.successorRootIntentId === "string" ? { successorRootIntentId: job.successorRootIntentId } : {}),
        ...(typeof job.unstartedRecoveryLeaseId === "string" ? { unstartedRecoveryLeaseId: job.unstartedRecoveryLeaseId } : {}),
        intentRevisionId: job.intentRevisionId,
        goalId: job.goalId,
        goalVersionId: job.goalVersionId,
        repositoryId: job.repositoryId,
        repositoryBindingId: job.repositoryBindingId,
        deviceId: job.targetDeviceId,
        executionRunId: job.executionRunId,
        requestedPaths: job.requestedPaths,
        status: job.status,
        createdAt: new Date(job.createdAt as Date).toISOString(),
        claimedAt: new Date(job.claimedAt as Date).toISOString(),
      } : null, ...(!job && successorDispatch ? { successorDispatch: projectSuccessorDispatchDiagnostic(successorDispatch) } : {}) });
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_EXECUTION_JOB_CLAIM_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Restart recovery reads the original admission evidence for one exact
  // RUNNING Job/Run. This endpoint never claims work, creates a Run, renews a
  // Lease, or changes execution authority.
  app.get<{ Params: { jobId: string } }>("/v1/engineering-execution-jobs/:jobId/recovery-readback", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma || !dependencies.controlPlaneStore || !dependencies.writerLeaseCustody) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "execution run recovery readback is not configured", 503);
      }
      const params = z.object({ jobId: uuid }).strict().parse(request.params);
      const query = executionRunRecoveryQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !membership.membershipId || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required for execution recovery readback", 403);
      }
      if (query.mode && !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required for dispatched Run reconciliation", 403);
      }
      const session = await dependencies.controlPlaneStore.getSession(query.sessionId);
      if (!session || session.id !== query.sessionId || session.status !== "ACTIVE"
        || session.organizationId !== identity.organizationId || session.workspaceId !== query.workspaceId
        || session.membershipId !== membership.membershipId) {
        throw new CloudDomainError("RECOVERY_SESSION_BINDING_MISMATCH", "the current authenticated session does not match the persisted execution owner", 403);
      }
      const device = await dependencies.deviceStore.getDevice(session.deviceId);
      if (!device || device.status !== "ACTIVE" || device.organizationId !== identity.organizationId
        || device.workspaceId !== query.workspaceId || device.membershipId !== membership.membershipId) {
        throw new CloudDomainError("RECOVERY_DEVICE_BINDING_MISMATCH", "the current device is not active for this session and membership", 403);
      }
      await requireActiveDesktopLease(dependencies, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        membershipId: membership.membershipId,
        deviceId: device.id,
      });

      const prisma = dependencies.engineeringIntentPrisma as any;
      const job = await prisma.engineeringExecutionJob?.findUnique?.({ where: { id: params.jobId } });
      if (!job) throw new CloudDomainError("RECOVERY_JOB_NOT_FOUND", "the execution Job was not found", 404);
      if (job.executionRunId !== query.executionRunId || job.status !== "RUNNING") {
        throw new CloudDomainError("RECOVERY_JOB_RUN_NOT_ACTIVE", "the requested Job is not the exact persisted RUNNING Run", 409);
      }
      if (typeof job.repositoryObservationId !== "string" || typeof job.repositoryObservationDigest !== "string") {
        throw new CloudDomainError("RECOVERY_JOB_ADMISSION_BINDING_MISSING", "the persisted Job has no original admission request binding", 409);
      }
      if (typeof dependencies.writerLeaseCustody.findAdmissionIssue !== "function") {
        throw new CloudDomainError("RECOVERY_ADMISSION_LEDGER_UNAVAILABLE", "the append-only admission ledger cannot be queried", 503);
      }
      const admissionEvent = await dependencies.writerLeaseCustody.findAdmissionIssue({
        organizationId: identity.organizationId,
        requestId: job.repositoryObservationId,
      });
      if (!admissionEvent?.admission) {
        throw new CloudDomainError("RECOVERY_ADMISSION_RECEIPT_NOT_FOUND", "the original Admission Receipt is unavailable", 409);
      }

      const [sessionBinding, intent, intentRevision, goal, goalVersion, scopeApproval] = await Promise.all([
        prisma.goalRepoBinding?.findUnique?.({ where: { id: job.repositoryBindingId } }),
        prisma.engineeringIntent?.findUnique?.({ where: { id: job.intentId } }),
        prisma.engineeringIntentRevision?.findUnique?.({ where: { id: job.intentRevisionId } }),
        prisma.goal?.findUnique?.({ where: { id: job.goalId } }),
        prisma.goalVersion?.findUnique?.({ where: { id: job.goalVersionId } }),
        prisma.executionScopeApprovalVersion?.findUnique?.({ where: { id: admissionEvent.admission.scopeApprovalId } }),
      ]);
      if (!sessionBinding || !intent || !intentRevision || !goal || !goalVersion || !scopeApproval) {
        throw new CloudDomainError("RECOVERY_AUTHORITY_SNAPSHOT_UNAVAILABLE", "the persisted Goal, Intent, RepoBinding, Scope or Revision is unavailable", 503);
      }
      // A successor has a distinct Intent while the Session keeps its root
      // projectRef. Reuse the same Cloud lineage verifier used for claim and
      // admission; never accept a root identity from the request itself.
      let verifiedSuccessorRootIntentId: string | null = null;
      const isSuccessorIntent = intentRevision.payload && typeof intentRevision.payload === "object"
        && !Array.isArray(intentRevision.payload)
        && (Object.prototype.hasOwnProperty.call(intentRevision.payload, "successorV1")
          || Object.prototype.hasOwnProperty.call(intentRevision.payload, "orphanSuccessorV2"));
      if (isSuccessorIntent || session.projectRef !== job.intentId) {
        if (!session.projectRef || typeof prisma.$transaction !== "function") {
          throw new CloudDomainError("RECOVERY_SESSION_BINDING_MISMATCH", "successor lineage cannot be verified for this Session", 409);
        }
        verifiedSuccessorRootIntentId = await prisma.$transaction(async (tx: any) => {
          const [currentSession, currentJob, currentBinding, currentRevision] = await Promise.all([
            tx.controlSession.findUnique({ where: { id: session.id } }),
            tx.engineeringExecutionJob.findUnique({ where: { id: job.id } }),
            tx.goalRepoBinding.findUnique({ where: { id: job.repositoryBindingId } }),
            tx.engineeringIntentRevision.findUnique({ where: { id: job.intentRevisionId } }),
          ]);
          if (!currentSession || currentSession.status !== "ACTIVE" || currentSession.id !== session.id
            || currentSession.organizationId !== session.organizationId || currentSession.workspaceId !== session.workspaceId
            || currentSession.membershipId !== session.membershipId || currentSession.deviceId !== session.deviceId
            || currentSession.projectRef !== session.projectRef || currentSession.authorityRevision !== session.authorityRevision
            || currentSession.currentGoalRepoBindingId !== session.currentGoalRepoBindingId
            || !currentJob || currentJob.id !== job.id || currentJob.status !== "RUNNING"
            || currentJob.organizationId !== job.organizationId || currentJob.workspaceId !== job.workspaceId
            || currentJob.intentId !== job.intentId || currentJob.intentRevisionId !== job.intentRevisionId
            || currentJob.executionRunId !== job.executionRunId || currentJob.writerLeaseId !== job.writerLeaseId
            || currentJob.repositoryBindingId !== job.repositoryBindingId || currentJob.repositoryId !== job.repositoryId
            || currentJob.goalId !== job.goalId || currentJob.goalVersionId !== job.goalVersionId
            || currentJob.targetDeviceId !== job.targetDeviceId
            || currentJob.repositoryObservationId !== job.repositoryObservationId
            || currentJob.repositoryObservationDigest !== job.repositoryObservationDigest
            || currentJob.repositoryObservationHead !== job.repositoryObservationHead
            || currentJob.repositoryObservationBranch !== job.repositoryObservationBranch
            || !currentBinding || currentBinding.id !== sessionBinding.id
            || currentBinding.organizationId !== sessionBinding.organizationId || currentBinding.workspaceId !== sessionBinding.workspaceId
            || currentBinding.sessionId !== sessionBinding.sessionId || currentBinding.repositoryId !== sessionBinding.repositoryId
            || currentBinding.goalId !== sessionBinding.goalId || currentBinding.goalVersionId !== sessionBinding.goalVersionId
            || currentBinding.goalVersion !== sessionBinding.goalVersion || currentBinding.branch !== sessionBinding.branch
            || currentBinding.authorityRevision !== sessionBinding.authorityRevision
            || !currentRevision || currentRevision.id !== intentRevision.id || currentRevision.intentId !== intentRevision.intentId
            || currentRevision.revisionNumber !== intentRevision.revisionNumber
            || currentRevision.payloadDigest !== intentRevision.payloadDigest) return null;
          const currentPayload = parseEngineeringIntentByVersion(currentRevision.payload);
          return currentPayload.version === 3 && currentPayload.orphanSuccessorV2
            ? verifyGoalContinuationOrphanSuccessorJobLineageV2({ tx, organizationId: identity.organizationId,
              workspaceId: query.workspaceId, session: currentSession, binding: currentBinding, job: currentJob,
              revision: currentRevision, writerLeaseCustody: createWriterLeaseLedgerReaderInTransaction(tx),
              supervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null, now: new Date() })
            : verifyGoalContinuationSuccessorJobLineageV1({
              tx, organizationId: identity.organizationId, workspaceId: query.workspaceId, session: currentSession,
              binding: currentBinding, job: currentJob, revision: currentRevision,
              writerLeaseCustody: createWriterLeaseLedgerReaderInTransaction(tx),
              supervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null, now: new Date(),
            });
        }, { isolationLevel: "Serializable" });
        if (verifiedSuccessorRootIntentId !== session.projectRef) {
          throw new CloudDomainError("RECOVERY_SESSION_BINDING_MISMATCH", "the Job is not a Cloud-verified successor of this Session", 409);
        }
      }
      const activeScopes = await prisma.executionScopeApprovalVersion.findMany({
        where: { repositoryBindingId: job.repositoryBindingId, status: "ACTIVE" },
        orderBy: { scopeVersion: "desc" },
        take: 2,
        select: { id: true },
      });
      let scopeDigestIntegrityVerified = false;
      try {
        if (Array.isArray(scopeApproval.allowedRelativePaths) && scopeApproval.allowedRelativePaths.every((item: unknown) => typeof item === "string")) {
          const canonicalPlan = canonicalizeExecutionPlanPayload(scopeApproval.planPayload);
          const planDigest = executionPlanDigest(canonicalPlan.bytes);
          const allowedRelativePaths = canonicalizeApprovedRelativePaths(scopeApproval.allowedRelativePaths);
          const scopeDigest = executionScopeDigest({
            organizationId: scopeApproval.organizationId,
            workspaceId: scopeApproval.workspaceId,
            goalId: scopeApproval.goalId,
            goalVersionId: scopeApproval.goalVersionId,
            repositoryBindingId: scopeApproval.repositoryBindingId,
            planVersionId: scopeApproval.planVersionId,
            planDigest,
            scopeVersion: scopeApproval.scopeVersion,
            allowedRelativePaths,
          });
          scopeDigestIntegrityVerified = planDigest === scopeApproval.planDigest
            && JSON.stringify(allowedRelativePaths) === JSON.stringify(scopeApproval.allowedRelativePaths)
            && scopeDigest === scopeApproval.scopeDigest;
        }
      } catch {
        scopeDigestIntegrityVerified = false;
      }
      const now = Date.now();
      const leaseScope = {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        repositoryBindingId: job.repositoryBindingId,
      };
      let dispatchedRunEvidenceClear: boolean | undefined;
      const ledgerEvents = query.mode ? await dependencies.writerLeaseCustody.listEvents(leaseScope) : undefined;
      if (ledgerEvents) {
        const [evidence, competingJob] = await Promise.all([
          prisma.evidenceItem.findFirst({
            where: {
              organizationId: identity.organizationId,
              workspaceId: query.workspaceId,
              goalId: job.goalId,
              OR: [
                { scope: { path: ["jobId"], equals: job.id } },
                { scope: { path: ["executionRunId"], equals: job.executionRunId } },
              ],
            },
            select: { id: true },
          }),
          prisma.engineeringExecutionJob.findFirst({
            where: {
              organizationId: identity.organizationId,
              workspaceId: query.workspaceId,
              repositoryId: job.repositoryId,
              id: { not: job.id },
              status: "RUNNING",
            },
            select: { id: true },
          }),
        ]);
        dispatchedRunEvidenceClear = job.terminalAt === null && job.terminalResult === null
          && evidence === null && competingJob === null
          && !ledgerEvents.some(event => event.lease.executionRunId === job.executionRunId && event.terminal != null);
      }

      const custody = await readWriterLeaseCustody(
        ledgerEvents ? { listEvents: async () => ledgerEvents } : dependencies.writerLeaseCustody,
        leaseScope,
        now,
      );
      const currentEpoch = custody.currentEpoch;
      const currentFencingToken = custody.currentFencingToken;
      if (typeof currentEpoch !== "number" || !Number.isSafeInteger(currentEpoch) || currentEpoch < 1
        || typeof currentFencingToken !== "number" || !Number.isSafeInteger(currentFencingToken) || currentFencingToken < 1) {
        throw new CloudDomainError("RECOVERY_LEASE_CUSTODY_UNAVAILABLE", "the active lease custody fence cannot be proven", 409);
      }
      const recoveryCustody = { ...custody, currentEpoch, currentFencingToken };
      const snapshot: ExecutionRunRecoverySnapshot = {
        now,
        actor: {
          organizationId: identity.organizationId,
          workspaceId: query.workspaceId,
          userId: membership.userId,
          membershipId: membership.membershipId,
          active: membership.membershipActive,
        },
        session: {
          id: session.id,
          organizationId: session.organizationId,
          workspaceId: session.workspaceId,
          deviceId: session.deviceId,
          membershipId: session.membershipId,
          projectRef: session.projectRef,
          status: session.status,
          authorityRevision: session.authorityRevision,
          currentGoalRepoBindingId: session.currentGoalRepoBindingId ?? null,
        },
        device: { id: device.id, organizationId: device.organizationId, workspaceId: device.workspaceId, membershipId: device.membershipId, status: device.status },
        desktopLeaseActive: true,
        job,
        binding: {
          id: sessionBinding.id,
          organizationId: sessionBinding.organizationId,
          workspaceId: sessionBinding.workspaceId,
          sessionId: sessionBinding.sessionId,
          repositoryId: sessionBinding.repositoryId,
          goalId: sessionBinding.goalId,
          goalVersionId: sessionBinding.goalVersionId,
          goalVersion: sessionBinding.goalVersion,
          branch: sessionBinding.branch,
          authorityRevision: sessionBinding.authorityRevision,
        },
        intent,
        intentRevision,
        goal,
        goalVersion,
        scopeApproval: {
          ...scopeApproval,
          allowedRelativePaths: scopeApproval.allowedRelativePaths as string[],
        },
        latestActiveScopeId: activeScopes.length === 1 ? activeScopes[0].id : null,
        scopeDigestIntegrityVerified,
        verifiedSuccessorRootIntentId,
        admissionEvent,
        custody: recoveryCustody,
        dispatchedRunEvidenceClear,
      };
      const result = query.mode
        ? buildExecutionRunRecoveryReadback(snapshot, query.mode)
        : buildExecutionRunRecoveryReadback(snapshot);
      if (!result.ok) {
        throw new CloudDomainError(result.code, query.mode
          ? "the persisted Job, Scope, Admission Receipt and custody cannot support dispatched Run reconciliation"
          : "the persisted Job, Scope, Admission Receipt and active Lease do not prove the same recoverable Run", 409);
      }
      return reply.send(result.readback);
    } catch (error) {
      const domain = asCloudError(error, "EXECUTION_RUN_RECOVERY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { jobId: string } }>("/v1/engineering-execution-jobs/:jobId/result", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma || !dependencies.writerLeaseCustody) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "engineering job result persistence is not configured", 503);
      }
      const params = z.object({ jobId: uuid }).parse(request.params);
      const body = engineeringExecutionJobTerminalResultSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.membershipId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active membership is required to persist an execution result", 403);
      const device = await dependencies.deviceStore.getDevice(body.deviceId);
      if (!device || device.status !== "ACTIVE" || device.organizationId !== identity.organizationId || device.workspaceId !== body.workspaceId || device.membershipId !== membership.membershipId) {
        throw new CloudDomainError("EXECUTION_JOB_DEVICE_BINDING_MISMATCH", "the result device is not active for this membership and workspace", 403);
      }
      await requireActiveDesktopLease(dependencies, { organizationId: identity.organizationId, workspaceId: body.workspaceId, membershipId: membership.membershipId, deviceId: body.deviceId });
      const terminalResult = {
        ...body,
        testSummary: body.testSummary ?? null,
        buildSummary: body.buildSummary ?? null,
        failureReason: body.failureReason ?? null,
        jobId: params.jobId,
        organizationId: identity.organizationId,
      };
      const persisted = await persistEngineeringExecutionTerminalResult({
        prisma: dependencies.engineeringIntentPrisma,
        writerLeaseCustody: dependencies.writerLeaseCustody,
        result: terminalResult,
      });
      if (dependencies.platformCapabilityUsageAnalytics) {
        const companionEvent = await verifiedCompanionCapabilityEventForTerminalResult({
          prisma: dependencies.engineeringIntentPrisma,
          writerLeaseCustody: dependencies.writerLeaseCustody,
          result: terminalResult,
          persistedJob: persisted,
          actorUserId: membership.userId ?? null,
        });
        if (companionEvent) {
          try {
            await dependencies.platformCapabilityUsageAnalytics.recordVerifiedCompanionCapabilityEvent(companionEvent);
          } catch (error) {
            console.error(`event=capabilityUsage.companionUsedWriteFailed code=${error instanceof CloudDomainError ? error.code : "CAPABILITY_USAGE_EVENT_WRITE_FAILED"}`);
          }
        }
      }
      return reply.send({ jobId: persisted.id, executionRunId: persisted.executionRunId, status: persisted.status, terminalAt: persisted.terminalAt });
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_EXECUTION_JOB_RESULT_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { jobId: string } }>("/v1/engineering-execution-jobs/:jobId/pm-acceptance", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "PM acceptance persistence is not configured", 503);
      const params = z.object({ jobId: uuid }).strict().parse(request.params);
      const body = engineeringExecutionPmAcceptanceSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required for PM acceptance", 403);
      }
      const result = await recordEngineeringExecutionPmAcceptance(dependencies.goalBindingPrisma, {
        organizationId: identity.organizationId,
        workspaceId: body.workspaceId,
        goalId: body.goalId,
        jobId: params.jobId,
        executionRunId: body.executionRunId,
        terminalProofDigest: body.terminalProofDigest,
        reviewedCandidate: body.reviewedCandidate,
        decision: body.decision,
        acceptedClaimCeiling: body.acceptedClaimCeiling,
        verificationId: body.verificationId,
        evidenceItemIds: body.evidenceItemIds,
        actorUserId: membership.userId,
        idempotencyKey: body.idempotencyKey,
      });
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_EXECUTION_PM_ACCEPTANCE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { jobId: string } }>("/v1/engineering-execution-jobs/:jobId/pm-acceptance", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "PM acceptance readback is not configured", 503);
      const params = z.object({ jobId: uuid }).strict().parse(request.params);
      const query = engineeringExecutionPmAcceptanceReadbackSchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required for PM acceptance readback", 403);
      }
      return reply.send(await readEngineeringExecutionPmAcceptance(dependencies.goalBindingPrisma, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        jobId: params.jobId,
        executionRunId: query.executionRunId,
      }));
    } catch (error) {
      const domain = asCloudError(error, "ENGINEERING_EXECUTION_PM_ACCEPTANCE_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { jobId: string } }>("/v1/engineering-execution-jobs/:jobId/accepted-candidate-escrow", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma || !dependencies.writerLeaseCustody) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "accepted escrow authority composition is not configured", 503);
      }
      const params = z.object({ jobId: uuid }).strict().parse(request.params);
      const body = acceptedCandidateEscrowCompositionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required for accepted escrow composition", 403);
      }
      const result = await composeAcceptedCandidateEscrowAuthority(dependencies.goalBindingPrisma, dependencies.writerLeaseCustody, {
        organizationId: identity.organizationId,
        workspaceId: body.workspaceId,
        jobId: params.jobId,
        executionRunId: body.executionRunId,
        terminalProofDigest: body.terminalProofDigest,
        changedPaths: body.changedPaths,
        files: body.files,
        idempotencyKey: body.idempotencyKey,
        actorUserId: membership.userId,
      });
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "ACCEPTED_CANDIDATE_ESCROW_AUTHORITY_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { jobId: string } }>("/v1/engineering-execution-jobs/:jobId/accepted-candidate-escrow", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "accepted escrow authority readback is not configured", 503);
      const params = z.object({ jobId: uuid }).strict().parse(request.params);
      const query = acceptedCandidateEscrowReadbackSchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required for accepted escrow readback", 403);
      }
      const result = await readAcceptedCandidateEscrowAuthority(dependencies.goalBindingPrisma, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        jobId: params.jobId,
        executionRunId: query.executionRunId,
      });
      if (!result) throw new CloudDomainError("ACCEPTED_ESCROW_AUTHORITY_NOT_FOUND", "accepted escrow authority was not found", 404);
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "ACCEPTED_CANDIDATE_ESCROW_AUTHORITY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { jobId: string } }>("/v1/engineering-execution-jobs/:jobId/external-durable-escrow-admission", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const params = z.object({ jobId: uuid }).strict().parse(request.params);
      const body = externalDurableEscrowAdmissionCompositionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required for external escrow admission", 403);
      }
      if (!dependencies.goalBindingPrisma || !dependencies.writerLeaseCustody || !dependencies.externalDurableEscrowProviderVerifier) {
        throw new CloudDomainError("EXTERNAL_DURABLE_ESCROW_PROVIDER_NOT_CONFIGURED", "Cloud external durability verification is not configured", 503);
      }
      const result = await composeExternalDurableEscrowAdmission(
        dependencies.goalBindingPrisma,
        dependencies.writerLeaseCustody,
        dependencies.externalDurableEscrowProviderVerifier,
        {
          organizationId: identity.organizationId,
          workspaceId: body.workspaceId,
          jobId: params.jobId,
          executionRunId: body.executionRunId,
          evidence: body.evidence,
          idempotencyKey: body.idempotencyKey,
          actorUserId: membership.userId,
        },
      );
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "EXTERNAL_DURABLE_ESCROW_ADMISSION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { jobId: string } }>("/v1/engineering-execution-jobs/:jobId/external-durable-escrow-admission", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const params = z.object({ jobId: uuid }).strict().parse(request.params);
      const query = externalDurableEscrowAdmissionReadbackSchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required for external escrow admission readback", 403);
      }
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "external escrow admission readback is not configured", 503);
      const result = await readExternalDurableEscrowAdmission(dependencies.goalBindingPrisma, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        jobId: params.jobId,
        executionRunId: query.executionRunId,
      });
      if (!result) throw new CloudDomainError("EXTERNAL_DURABLE_ESCROW_ADMISSION_NOT_FOUND", "external escrow admission was not found", 404);
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "EXTERNAL_DURABLE_ESCROW_ADMISSION_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/execution-admissions/:requestId/trusted-intent", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma || !dependencies.writerLeaseCustody?.findAdmissionIssue) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "trusted execution intent readback is not configured", 503);
      }
      const { requestId } = z.object({
        requestId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u),
      }).strict().parse(request.params);
      const { requestedPaths } = z.object({
        requestedPaths: z.array(z.string().min(1).max(512)).min(1).max(MAX_REQUESTED_PATHS),
      }).strict().parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const issue = await dependencies.writerLeaseCustody.findAdmissionIssue({
        organizationId: identity.organizationId,
        requestId,
      });
      if (!issue || issue.action !== "WRITER_LEASE_ISSUED"
        || issue.organizationId !== identity.organizationId
        || issue.admission?.requestId !== requestId
        || !issue.workspaceId
        || !issue.actorUserId) {
        throw new CloudDomainError("EXECUTION_ADMISSION_RECEIPT_NOT_FOUND", "a matching execution admission is required", 404);
      }
      const sessionId = issue.admission.sessionId;
      if (!sessionId) {
        throw new CloudDomainError("EXECUTION_ADMISSION_SESSION_UNBOUND", "this historical admission does not carry an authoritative session binding", 409);
      }
      const membership = await dependencies.resolveMembership(identity, issue.workspaceId);
      if (!membership.membershipActive || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      }
      if (membership.userId !== issue.actorUserId) {
        throw new CloudDomainError("EXECUTION_ADMISSION_ACTOR_MISMATCH", "the authenticated user does not own this execution admission", 403);
      }
      const controlPlaneStore = dependencies.controlPlaneStore;
      if (!controlPlaneStore?.readCapabilityPolicyV2ForSession) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "fresh execution capability policy readback is unavailable", 503);
      }
      const session = await controlPlaneStore.getSession(sessionId);
      if (!session || session.status !== "ACTIVE"
        || session.id !== sessionId
        || session.organizationId !== identity.organizationId
        || session.workspaceId !== issue.workspaceId
        || session.deviceId !== issue.lease.ownerId
        || session.currentGoalRepoBindingId !== issue.repositoryBindingId
        || !session.repositoryId) {
        throw new CloudDomainError("EXECUTION_ADMISSION_SESSION_MISMATCH", "the receipt session is no longer the active owner of this repository binding", 409);
      }
      const workspacePolicy = parseControlAuthoritySnapshotV2(await controlPlaneStore.readCapabilityPolicyV2ForSession(sessionId, Date.now()));
      const now = Date.now();
      const capabilityPolicyV2 = await projectUnstartedWriterRecoveryCapability(dependencies.goalBindingPrisma, issue, workspacePolicy, now);
      const projection = await projectTrustedExecutionIntent({
        prisma: dependencies.goalBindingPrisma,
        ...(dependencies.engineeringIntentPrisma ? { engineeringIntentPrisma: dependencies.engineeringIntentPrisma } : {}),
        writerLeaseCustody: dependencies.writerLeaseCustody,
        orphanDispositionSupervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
        organizationId: identity.organizationId,
        actorUserId: membership.userId,
        ...(membership.membershipId ? { actorMembershipId: membership.membershipId } : {}),
        admissionRequestId: requestId,
        requestedPaths,
        capabilityPolicyV2,
        now,
      });
      if (!projection.directiveIntent) {
        throw new CloudDomainError("EXECUTION_PLAN_V2_REQUIRED", "the approved plan has no executable V2 directive intent", 409);
      }
      if (capabilityPolicyV2.sessionId !== sessionId
        || capabilityPolicyV2.workspaceId !== session.workspaceId
        || capabilityPolicyV2.deviceId !== session.deviceId
        || capabilityPolicyV2.repositoryId !== session.repositoryId
        || capabilityPolicyV2.authorityRevision !== session.authorityRevision
        || Date.parse(capabilityPolicyV2.issuedAt) > now
        || Date.parse(capabilityPolicyV2.expiresAt) <= now
        || projection.directiveIntent.organizationId !== session.organizationId
        || projection.directiveIntent.workspaceId !== session.workspaceId
        || projection.directiveIntent.repositoryBindingId !== issue.repositoryBindingId) {
        throw new CloudDomainError("EXECUTION_CAPABILITY_POLICY_BINDING_MISMATCH", "fresh capability policy does not match the execution admission owner context", 409);
      }
      let directiveIntent = projection.directiveIntent;
      if (issue.replacement) {
        // The deployed Desktop EXECUTE decoder accepts the default admission
        // wire shape. A non-default material gate cannot cross that boundary.
        const { continuationAuthority: _planner, executionRequest, ...writerDirective } = directiveIntent;
        const { materialGate, ...desktopRequest } = executionRequest;
        if (materialGate !== "NONE") {
          throw new CloudDomainError("RECOVERY_MATERIAL_GATE_UNSUPPORTED", "the recovered Writer requires a material gate the Desktop cannot represent", 409);
        }
        directiveIntent = { ...writerDirective, executionRequest: desktopRequest };
      }
      return reply.send({
        contractVersion: 1,
        messageType: "trusted.execution.intent",
        requestId,
        directiveIntent,
        capabilityPolicyV2,
      });
    } catch (error) {
      const domain = asCloudError(error, "TRUSTED_EXECUTION_INTENT_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/goal-versions", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "goal persistence is not configured", 503);
      const body = goalVersionCreateSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const version = await createGoalVersion(dependencies.goalBindingPrisma, { ...body, actorUserId: membership.userId });
      return reply.code(201).send({ goalVersionId: version.id, goalId: version.goalId, version: version.version, status: version.status, contractDigest: version.contractDigest });
    } catch (error) {
      const domain = asCloudError(error, "GOAL_VERSION_CREATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/goal-repo-bindings", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "goal binding persistence is not configured", 503);
      const body = goalBindingRequestSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const { predecessorBindingId, ...bindingInput } = body;
      const binding = await bindGoalRepository(dependencies.goalBindingPrisma, membership.userId, bindingInput, predecessorBindingId,
        dependencies.orphanDispositionSupervisorVerifier ?? null);
      return reply.code(201).send(binding);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_REPO_BINDING_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/genesis", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Genesis persistence is not configured", 503);
      const body = genesisAdmissionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || membership.membershipId !== body.membershipId || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const result = await admitGenesis(dependencies.goalBindingPrisma, membership.userId, body);
      const capabilityPolicyV2 = dependencies.controlPlaneStore?.readCapabilityPolicyV2ForSession
        ? await dependencies.controlPlaneStore.readCapabilityPolicyV2ForSession(body.sessionId, Date.now())
        : undefined;
      return reply.code(result.created ? 201 : 200).send({ ...result, ...(capabilityPolicyV2 ? { capabilityPolicyV2 } : {}) });
    } catch (error) {
      const domain = asCloudError(error, "GENESIS_ADMISSION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/lifecycle/resolver/provider-adoption", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "lifecycle resolver persistence is not configured", 503);
      const body = providerGoalAdoptionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || membership.membershipId !== body.membershipId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const result = await adoptProviderGoal(dependencies.goalBindingPrisma, membership.userId, body);
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "LIFECYCLE_RESOLVER_ADOPTION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Generic provider adoption is intentionally distinct from the frozen
  // lifecycle-resolver operation above. It only accepts an already-created
  // Genesis/Bootstrap Goal chain and derives objective authority from its
  // active GoalVersion.
  app.post("/v1/provider-goals/adoption", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "generic provider adoption persistence is not configured", 503);
      const body = genericProviderGoalAdoptionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || membership.membershipId !== body.membershipId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const { includeCapabilityPolicyV2, ...requestBody } = body;
      const result = await adoptGenericProviderGoal(dependencies.goalBindingPrisma, membership.userId, requestBody);
      const capabilityPolicyV2 = includeCapabilityPolicyV2 && dependencies.controlPlaneStore?.readCapabilityPolicyV2ForSession
        ? await dependencies.controlPlaneStore.readCapabilityPolicyV2ForSession(result.sessionId, Date.now())
        : undefined;
      return reply.code(201).send({ ...result, ...(capabilityPolicyV2 ? { capabilityPolicyV2 } : {}) });
    } catch (error) {
      const domain = asCloudError(error, "GENERIC_PROVIDER_GOAL_ADOPTION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/provider-goal-binding-attestations", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "provider Goal binding attestation persistence is not configured", 503);
      let body;
      try {
        body = parseProviderGoalBindingAttestationRequest(request.body);
      } catch {
        throw new CloudDomainError("PROVIDER_OBSERVATION_INVALID", "provider Goal binding attestation request is invalid", 400);
      }
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const attestation = await attestProviderGoalBinding(dependencies.goalBindingPrisma, membership.userId, body);
      return reply.code(attestation.created ? 201 : 200).send(attestation.readback);
    } catch (error) {
      const domain = asCloudError(error, "PROVIDER_GOAL_BINDING_ATTESTATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalVersionId: string } }>("/v1/goal-versions/:goalVersionId/transition", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "goal persistence is not configured", 503);
      const params = z.object({ goalVersionId: uuid }).strict().parse(request.params);
      const body = goalVersionTransitionSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const version = await transitionGoalVersion(dependencies.goalBindingPrisma, { ...body, goalVersionId: params.goalVersionId, actorUserId: membership.userId });
      return reply.send({ goalVersionId: version.id, status: version.status });
    } catch (error) {
      const domain = asCloudError(error, "GOAL_VERSION_TRANSITION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  const terminalizeGoalRoute = async (request: any, reply: any) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "goal lifecycle persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = goalTerminalizationSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const result = await terminalizeBlockedGoal(dependencies.goalBindingPrisma, membership.userId, params.goalId, body);
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_TERMINALIZATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  };
  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/terminal-blocked", terminalizeGoalRoute);

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/lifecycle/closeout", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "goal lifecycle persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      let body;
      try {
        body = parseGoalLifecycleCloseoutAttestationRequest(request.body);
      } catch {
        throw new CloudDomainError("GOAL_CLOSEOUT_REQUEST_INVALID", "goal lifecycle closeout request is invalid", 400);
      }
      const identity = await validateHumanBearer(request, dependencies);
      if (identity.organizationId !== body.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "closeout is outside the identity organization", 403);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const result = await createGoalLifecycleCloseout(dependencies.goalBindingPrisma, membership.userId, params.goalId, body);
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_LIFECYCLE_CLOSEOUT_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/git-custody/observations", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma || !dependencies.controlPlaneStore || !dependencies.authoritySnapshotStore || !dependencies.writerLeaseCustody) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "signed Goal Git custody observation is not configured", 503);
      }
      const params = goalLifecyclePathSchema.parse(request.params);
      const envelope = parseGoalGitCustodyObservationV1(request.body);
      const facts = envelope.facts;
      if (facts.goalId !== params.goalId.toLowerCase()) throw new CloudDomainError("GOAL_PATH_BINDING_MISMATCH", "the signed custody observation does not match the request Goal", 400);
      const session = await dependencies.controlPlaneStore.getSession(facts.sessionId);
      if (!session || session.status !== "ACTIVE") throw new CloudDomainError("CONTROL_SESSION_NOT_ACTIVE", "an active signed custody Control Session is required", 401);
      if (
        session.organizationId !== facts.organizationId
        || session.workspaceId !== facts.workspaceId
        || session.deviceId !== facts.deviceId
        || session.repositoryId !== facts.repositoryId
        || session.currentGoalRepoBindingId !== facts.repositoryBindingId
      ) {
        throw new CloudDomainError("CONTROL_SESSION_BINDING_MISMATCH", "the signed custody observation does not match the active Control Session", 401);
      }
      const device = await dependencies.deviceStore.getDevice(facts.deviceId);
      if (
        !device
        || device.status !== "ACTIVE"
        || !device.membershipId
        || device.organizationId !== facts.organizationId
        || device.workspaceId !== facts.workspaceId
        || device.membershipId !== session.membershipId
      ) {
        throw new CloudDomainError("DEVICE_NOT_ACTIVE", "the signed custody device does not have the active session membership binding", 403);
      }
      // Authenticate the exact signed request before looking up an idempotency
      // receipt. This preflight does not consume the nonce; a new write consumes
      // it only after the current Desktop lease has been revalidated.
      const preflight = await verifySignedRepositoryObservationV2({
        profile: GOAL_GIT_CUSTODY_OBSERVATION_V1_PROFILE,
        envelope,
        session,
        deviceStore: dependencies.deviceStore,
        nonceStore: dependencies.authoritySnapshotStore,
        consumeNonce: false,
        enforceFreshness: false,
      });
      const priorReceipt = await readGoalGitCustodyObservationReceipt(dependencies.goalBindingPrisma, envelope);
      if (priorReceipt) return reply.code(200).send(priorReceipt);
      await requireActiveDesktopLease(dependencies, {
        organizationId: facts.organizationId,
        workspaceId: facts.workspaceId,
        membershipId: device.membershipId,
        deviceId: facts.deviceId,
      });
      const verified = await verifySignedRepositoryObservationV2({
        profile: GOAL_GIT_CUSTODY_OBSERVATION_V1_PROFILE,
        envelope: { ...envelope, facts: preflight.facts },
        session,
        deviceStore: dependencies.deviceStore,
        nonceStore: dependencies.authoritySnapshotStore,
      });
      const result = await recordGoalGitCustodyObservation({
        prisma: dependencies.goalBindingPrisma,
        writerLeaseCustody: dependencies.writerLeaseCustody,
        envelope: { ...envelope, facts: verified.facts },
        session,
      });
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_GIT_CUSTODY_OBSERVATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v2/goals/:goalId/git-custody/observations", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma || !dependencies.controlPlaneStore || !dependencies.authoritySnapshotStore || !dependencies.writerLeaseCustody) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "signed Goal Git custody V2 observation is not configured", 503);
      }
      const params = goalLifecyclePathSchema.parse(request.params);
      const envelope = parseGoalGitCustodyObservationV2(request.body);
      const facts = envelope.facts;
      if (facts.goalId !== params.goalId.toLowerCase()) throw new CloudDomainError("GOAL_PATH_BINDING_MISMATCH", "the signed V2 custody observation does not match the request Goal", 400);
      const session = await dependencies.controlPlaneStore.getSession(facts.sessionId);
      if (!session || session.status !== "ACTIVE") throw new CloudDomainError("CONTROL_SESSION_NOT_ACTIVE", "an active signed custody Control Session is required", 401);
      if (
        session.organizationId !== facts.organizationId
        || session.workspaceId !== facts.workspaceId
        || session.deviceId !== facts.deviceId
        || session.repositoryId !== facts.repositoryId
        || session.currentGoalRepoBindingId !== facts.repositoryBindingId
      ) {
        throw new CloudDomainError("CONTROL_SESSION_BINDING_MISMATCH", "the signed V2 custody observation does not match the active Control Session", 401);
      }
      const device = await dependencies.deviceStore.getDevice(facts.deviceId);
      if (
        !device
        || device.status !== "ACTIVE"
        || !device.membershipId
        || device.organizationId !== facts.organizationId
        || device.workspaceId !== facts.workspaceId
        || device.membershipId !== session.membershipId
      ) {
        throw new CloudDomainError("DEVICE_NOT_ACTIVE", "the signed V2 custody device does not have the active session membership binding", 403);
      }
      // Authenticate the exact signed request before checking for a replayed
      // receipt. A new write consumes the nonce only after the Desktop lease
      // has been revalidated.
      const preflight = await verifySignedRepositoryObservationV2({
        profile: GOAL_GIT_CUSTODY_OBSERVATION_V2_PROFILE,
        envelope,
        session,
        deviceStore: dependencies.deviceStore,
        nonceStore: dependencies.authoritySnapshotStore,
        consumeNonce: false,
        enforceFreshness: false,
      });
      const priorReceipt = await readGoalGitCustodyObservationV2Receipt(dependencies.goalBindingPrisma, envelope);
      if (priorReceipt) return reply.code(200).send(priorReceipt);
      await requireActiveDesktopLease(dependencies, {
        organizationId: facts.organizationId,
        workspaceId: facts.workspaceId,
        membershipId: device.membershipId,
        deviceId: facts.deviceId,
      });
      const verified = await verifySignedRepositoryObservationV2({
        profile: GOAL_GIT_CUSTODY_OBSERVATION_V2_PROFILE,
        envelope: { ...envelope, facts: preflight.facts },
        session,
        deviceStore: dependencies.deviceStore,
        nonceStore: dependencies.authoritySnapshotStore,
      });
      const result = await recordGoalGitCustodyObservation({
        prisma: dependencies.goalBindingPrisma,
        writerLeaseCustody: dependencies.writerLeaseCustody,
        envelope: { ...envelope, facts: verified.facts },
        session,
      });
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_GIT_CUSTODY_V2_OBSERVATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/writer-lease/no-change-closures", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma || !dependencies.controlPlaneStore || !dependencies.authoritySnapshotStore || !dependencies.writerLeaseCustody) {
        throw new CloudDomainError("RUNTIME_NOT_READY", "signed WriterLease no-change closure is not configured", 503);
      }
      const params = goalLifecyclePathSchema.parse(request.params);
      const envelope = parseWriterLeaseNoChangeObservationV1(request.body);
      const facts = envelope.facts;
      if (facts.goalId !== params.goalId.toLowerCase()) {
        throw new CloudDomainError("GOAL_PATH_BINDING_MISMATCH", "the signed no-change observation does not match the request Goal", 400);
      }
      const session = await dependencies.controlPlaneStore.getSession(facts.sessionId);
      if (!session || session.status !== "ACTIVE") throw new CloudDomainError("CONTROL_SESSION_NOT_ACTIVE", "an active signed no-change Control Session is required", 401);
      if (session.organizationId !== facts.organizationId || session.workspaceId !== facts.workspaceId
        || session.deviceId !== facts.deviceId || session.repositoryId !== facts.repositoryId
        || session.currentGoalRepoBindingId !== facts.repositoryBindingId) {
        throw new CloudDomainError("CONTROL_SESSION_BINDING_MISMATCH", "the signed no-change observation does not match the active Control Session", 401);
      }
      const device = await dependencies.deviceStore.getDevice(facts.deviceId);
      if (!device || device.status !== "ACTIVE" || !device.membershipId
        || device.organizationId !== facts.organizationId || device.workspaceId !== facts.workspaceId
        || device.membershipId !== session.membershipId) {
        throw new CloudDomainError("DEVICE_NOT_ACTIVE", "the signed no-change device is not active for the current membership", 403);
      }
      const preflight = await verifySignedRepositoryObservationV2({
        profile: WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PROFILE,
        envelope,
        session,
        deviceStore: { getDevice: async () => device } as unknown as DeviceStore,
        nonceStore: dependencies.authoritySnapshotStore,
        consumeNonce: false,
        enforceFreshness: false,
      });
      const scope = {
        organizationId: facts.organizationId,
        workspaceId: facts.workspaceId,
        repositoryBindingId: facts.repositoryBindingId,
      };
      const priorReceipt = await readNoChangeWriterLeaseClosureReceipt(
        dependencies.writerLeaseCustody,
        scope,
        { ...envelope, facts: preflight.facts },
      );
      if (!priorReceipt) {
        await requireActiveDesktopLease(dependencies, {
          organizationId: facts.organizationId,
          workspaceId: facts.workspaceId,
          membershipId: device.membershipId,
          deviceId: facts.deviceId,
        });
      }
      if (!device.publicKeyHash) throw new CloudDomainError("DEVICE_KEY_HASH_UNAVAILABLE", "the verified Device key identity is unavailable", 503);
      const verifiedDevicePublicKeyHash = device.publicKeyHash;
      // Signature verification happens before the transaction; the transaction
      // locks the Device row and compares this exact key hash before consuming
      // the nonce and appending the closure.
      const result = await withSerializableGoalGitCustodyTransaction(dependencies.goalBindingPrisma, async tx => {
        // Closure, nonce consumption, fencing, and the exact V2 successor
        // custody revision share one database transaction. A process exit or
        // custody-write error cannot strand a committed closure without the
        // Goal record required by successor admission.
        const transactionalStore: WriterLeaseCustodyStore = {
          listEvents: scope => new PrismaWriterLeaseCustodyStore(tx as unknown as PrismaClient).listEvents(scope),
          appendEvent: event => new PrismaWriterLeaseCustodyStore(tx as unknown as PrismaClient).appendEvent(event),
          withScopeLock: (lockedScope, work) => withWriterLeaseScopeLockInTransaction(tx, lockedScope, work),
        };
        const closureReadback = await closeNoChangeWriterLease(transactionalStore, {
          observation: { ...envelope, facts: preflight.facts },
          verifiedObservationDigest: writerLeaseNoChangeObservationV1EnvelopeDigest({ ...envelope, facts: preflight.facts }),
          verifiedDevicePublicKeyHash,
        });
        const closure = closureReadback.noChangeClosure;
        if (!closure) throw new CloudDomainError("WRITER_LEASE_CLOSURE_READBACK_INVALID", "the persisted no-change closure is missing its exact event reference", 500);
        const custody = await recordGoalGitCustodyRevisionInTransaction(tx, {
          organizationId: facts.organizationId,
          workspaceId: facts.workspaceId,
          idempotencyKey: `no-change-closure-${closure.eventId}`,
          writerLeaseAuditEventId: closure.eventId,
          evaluation: {
            mode: "NO_SOURCE_CHANGE",
            schemaVersion: 2,
            repositoryBindingId: facts.repositoryBindingId,
            goalId: facts.goalId,
            goalVersionId: facts.goalVersionId,
            explicitTerminalProof: true,
            closureEventId: closure.eventId,
            closureDigest: closure.closureDigest,
            terminalAuditEventId: closure.terminalAuditEventId,
            terminalEventDigest: closure.terminalEventDigest,
            terminalProofDigest: closure.terminalProofDigest,
            observationDigest: closure.observationDigest,
            requestId: closure.requestId,
            requestDigest: closure.requestDigest,
            writerLeaseId: facts.writerLeaseId,
            writerEpoch: facts.writerEpoch,
            writerFencingToken: facts.writerFencingToken,
            writerLeaseDigest: facts.writerLeaseDigest,
            jobId: facts.engineeringExecutionJobId,
            executionRunId: facts.executionRunId,
            repositoryId: facts.repositoryId,
            baselineHead: facts.expectedHead,
          },
        });
        return { closure: closureReadback, custody };
      });
      return reply.code(priorReceipt ? 200 : 201).send(result);
    } catch (error) {
      // This route commits nonce consumption, Closure Event, fencing, and V2
      // Goal custody in one serializable transaction. An unknown transaction
      // failure rolls all of them back, so the exact signed request is safe to
      // retry as a server failure.
      const domain = asCloudError(error, "WRITER_LEASE_NO_CHANGE_CLOSURE_REJECTED", 500);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // The historical direct revision route accepted caller-supplied proof booleans.
  // Keep the route as an explicit fail-closed compatibility response; all writes
  // must pass through the purpose-bound device observation composition above.
  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/git-custody/revisions", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return reply.code(409).send({ error: "GOAL_GIT_CUSTODY_SIGNED_OBSERVATION_REQUIRED" });
  });

  app.get<{ Params: { goalId: string } }>("/v1/goals/:goalId/git-custody", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Goal Git custody persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const query = goalGitCustodyReadbackQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      const readback = await readGoalGitCustody(dependencies.goalBindingPrisma, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        goalId: params.goalId,
        custodyId: query.custodyId,
        revision: query.revision,
      });
      let expectedCommitTreeOid: string | null = null;
      if (readback.currentState === "COMMIT_ELIGIBLE" && readback.decision.state === "COMMIT_ELIGIBLE") {
        const facts = readback.signedObservationBinding?.signedObservation.facts;
        const authority = facts ? await readExpectedCommitTreeAuthority(dependencies.goalBindingPrisma, {
          jobId: facts.engineeringExecutionJobId,
          executionRunId: facts.executionRunId,
        }) : null;
        const acceptedAuthority = facts ? await readAcceptedCandidateEscrowAuthority(dependencies.goalBindingPrisma, {
          organizationId: identity.organizationId,
          workspaceId: query.workspaceId,
          jobId: facts.engineeringExecutionJobId,
          executionRunId: facts.executionRunId,
        }) : null;
        if (!facts || !acceptedAuthority || !expectedCommitTreeAuthorityMatchesFacts(
          authority,
          facts,
          undefined,
          acceptedAuthority.id,
        )) {
          throw new CloudDomainError("EXPECTED_COMMIT_TREE_AUTHORITY_NOT_FOUND", "the exact immutable expected tree authority is not available for this commit-eligible revision", 409);
        }
        expectedCommitTreeOid = authority.expectedCommitTreeOid;
      }
      return reply.send({ ...readback, expectedCommitTreeOid });
    } catch (error) {
      const domain = asCloudError(error, "GOAL_GIT_CUSTODY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { goalId: string } }>("/v1/goals/:goalId/git-custody/push-authority", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Goal Git custody persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const query = goalGitCustodyReadbackQuerySchema.parse(request.query);
      if (!query.custodyId || query.revision === undefined) {
        throw new CloudDomainError("GOAL_GIT_CUSTODY_REVISION_REQUIRED", "an exact current custody identity and revision are required", 400);
      }
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !membership.membershipId || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active exact Desktop membership is required", 403);
      }

      const readback = await readGoalGitCustody(dependencies.goalBindingPrisma, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        goalId: params.goalId,
        custodyId: query.custodyId,
        revision: query.revision,
      });
      if (readback.currentRevision !== query.revision || readback.revision !== query.revision
        || readback.currentState !== "COMMITTED" || readback.decision.state !== "COMMITTED"
        || readback.organizationId !== identity.organizationId || readback.workspaceId !== query.workspaceId
        || readback.goalId !== params.goalId) {
        throw new CloudDomainError("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY", "the exact current custody revision is not COMMITTED", 409);
      }
      const signedBinding = readback.signedObservationBinding;
      const signedFacts = signedBinding?.signedObservation.facts;
      if (!signedBinding || !signedFacts || signedFacts.organizationId !== identity.organizationId || signedFacts.workspaceId !== query.workspaceId) {
        throw new CloudDomainError("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_BINDING_INVALID", "a signed current Desktop observation is required", 409);
      }

      const prisma = dependencies.goalBindingPrisma as any;
      const binding = await prisma.goalRepoBinding.findUnique({ where: { id: readback.repositoryBindingId } });
      if (!binding || binding.organizationId !== identity.organizationId || binding.workspaceId !== query.workspaceId
        || binding.goalId !== params.goalId || binding.goalVersionId !== readback.goalVersionId
        || binding.repositoryId !== readback.repositoryId || binding.sessionId !== signedFacts.sessionId
        || typeof binding.canonicalRemoteIdentity !== "string" || typeof binding.branch !== "string") {
        throw new CloudDomainError("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_BINDING_INVALID", "the registered Goal repository binding is no longer exact", 409);
      }

      const session = await prisma.controlSession.findUnique({ where: { id: signedFacts.sessionId } });
      if (!session || session.status !== "ACTIVE" || session.organizationId !== identity.organizationId
        || session.workspaceId !== query.workspaceId || session.membershipId !== membership.membershipId
        || session.deviceId !== signedFacts.deviceId || session.repositoryId !== readback.repositoryId
        || session.currentGoalRepoBindingId !== readback.repositoryBindingId
        || session.currentGoalRepoBindingOrganizationId !== identity.organizationId
        || session.currentGoalRepoBindingWorkspaceId !== query.workspaceId) {
        throw new CloudDomainError("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_SESSION_INVALID", "the exact signed Desktop session is not current for this membership and repository", 403);
      }
      const device = await dependencies.deviceStore.getDevice(signedFacts.deviceId);
      if (!device || device.status !== "ACTIVE" || device.organizationId !== identity.organizationId
        || device.workspaceId !== query.workspaceId || device.membershipId !== membership.membershipId) {
        throw new CloudDomainError("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_DEVICE_INVALID", "the signed Desktop device is not active for this membership", 403);
      }
      await requireActiveDesktopLease(dependencies, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        membershipId: membership.membershipId,
        deviceId: signedFacts.deviceId,
      });

      if (!dependencies.writerLeaseCustody) throw new CloudDomainError("RUNTIME_NOT_READY", "WriterLease custody is not configured", 503);
      const leaseReadback = await readWriterLeaseCustody(dependencies.writerLeaseCustody, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        repositoryBindingId: readback.repositoryBindingId,
      });
      const acceptedLease = signedBinding.writerLease;
      if (leaseReadback.resolutionStatus !== "ACTIVE" || leaseReadback.writerAuthority !== "ACTIVE"
        || leaseReadback.lease?.leaseId !== acceptedLease.leaseId
        || leaseReadback.lease.epoch !== acceptedLease.epoch
        || leaseReadback.lease.fencingToken !== acceptedLease.fencingToken) {
        throw new CloudDomainError("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_WRITER_INVALID", "the exact WriterLease is no longer active", 409);
      }

      const job = await prisma.engineeringExecutionJob.findUnique({ where: { id: signedFacts.engineeringExecutionJobId } });
      const terminal = job?.terminalResult && typeof job.terminalResult === "object" && !Array.isArray(job.terminalResult)
        ? job.terminalResult as Record<string, unknown>
        : null;
      if (!job || job.status !== "COMPLETED" || job.organizationId !== identity.organizationId
        || job.workspaceId !== query.workspaceId || job.goalId !== params.goalId
        || job.goalVersionId !== readback.goalVersionId || job.repositoryBindingId !== readback.repositoryBindingId
        || job.repositoryId !== readback.repositoryId || job.targetDeviceId !== signedFacts.deviceId
        || job.executionRunId !== signedFacts.executionRunId || job.writerLeaseId !== signedFacts.writerLeaseId
        || terminal?.terminalProofDigest !== signedFacts.terminalProofDigest
        || terminal?.executionRunId !== signedFacts.executionRunId) {
        throw new CloudDomainError("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_JOB_INVALID", "the completed Job no longer matches the exact signed custody observation", 409);
      }

      return reply.send(await persistGoalGitCustodyPushAuthority({
        prisma: dependencies.goalBindingPrisma,
        readback,
        registeredRemoteIdentity: binding.canonicalRemoteIdentity,
        registeredDefaultBranch: binding.branch,
        actorUserId: membership.userId,
      }));
    } catch (error) {
      const domain = asCloudError(error, "GOAL_GIT_CUSTODY_PUSH_AUTHORITY_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Deployment custody is an evidence readback only.  The deployment/runtime
  // owner records provenance through the durable service seam; this public
  // boundary never accepts a custody write or infers missing build/runtime
  // identities from a source commit.
  app.post("/v1/runtime/deployment-custody/produce", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.deploymentCustodyProducerFactory) throw new CloudDomainError("RUNTIME_NOT_READY", "trusted deployment custody producer is not configured", 503);
      const body = z.object({
        target: z.enum(["CLOUD", "NATIVE_MCP"]),
        deploymentId: z.string().regex(/^[1-9][0-9]{0,15}$/u),
        deploymentStatusId: z.string().regex(/^[1-9][0-9]{0,15}$/u),
      }).strict().parse(request.body);
      const oidcToken = boundedCredentialHeader(request.headers["x-github-oidc-token"], "GitHub OIDC token");
      const githubApiToken = boundedCredentialHeader(request.headers["x-github-api-token"], "GitHub API token", 8_192);
      const railwayApiToken = boundedCredentialHeader(request.headers["x-railway-api-token"], "Railway API token", 8_192);
      const producer = dependencies.deploymentCustodyProducerFactory({
        target: body.target,
        githubApiToken,
        railwayApiToken,
      });
      const record = await producer.recordFromOidcToken(oidcToken, {
        deploymentId: body.deploymentId,
        deploymentStatusId: body.deploymentStatusId,
      });
      if (!record) return reply.code(204).send();
      return reply.code(201).send(record);
    } catch (error) {
      const domain = asCloudError(error, "DEPLOYMENT_CUSTODY_PRODUCTION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/runtime/deployment-custody", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.deploymentCustody) throw new CloudDomainError("RUNTIME_NOT_READY", "deployment custody persistence is not configured", 503);
      const query = deploymentCustodyReadbackQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const result = await readDeploymentCustody(dependencies.deploymentCustody, {
        organizationId: identity.organizationId,
        deploymentId: query.deploymentId,
        sourceCommit: query.sourceCommit,
      });
      if (!result) throw new CloudDomainError("DEPLOYMENT_CUSTODY_NOT_FOUND", "deployment custody evidence was not found", 404);
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "DEPLOYMENT_CUSTODY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/successor", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "goal lifecycle persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = goalSuccessorSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      const result = await createGoalSuccessor(dependencies.goalBindingPrisma, membership.userId, params.goalId, body);
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_SUCCESSOR_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Records already-verified orphan evidence on its original RUNNING Job.
  // This route does not fence/release a Writer Lease or issue execution authority.
  app.post("/v1/writer-leases/orphan-disposition", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "orphan disposition persistence is not configured", 503);
      const body = orphanDispositionApplySchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !membership.membershipId
        || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const result = await applyOrphanExecutionDispositionV1({
        prisma: dependencies.goalBindingPrisma,
        organizationId: identity.organizationId,
        workspaceId: body.workspaceId,
        actorUserId: membership.userId,
        actorMembershipId: membership.membershipId,
        evidence: body.evidence,
        supervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null,
      });
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "ORPHAN_DISPOSITION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Writer custody recovery is deliberately separate from Goal lifecycle
  // closeout. It only fences an expired audited lease projection; it never
  // rewrites or completes the predecessor Goal.
  app.get("/v1/writer-leases/recovery", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.writerLeaseCustody) throw new CloudDomainError("RUNTIME_NOT_READY", "writer lease custody is not configured", 503);
      const query = writerLeaseRecoveryQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.send(await readWriterLeaseCustody(dependencies.writerLeaseCustody, { organizationId: identity.organizationId, workspaceId: query.workspaceId, repositoryBindingId: query.repositoryBindingId }));
    } catch (error) {
      const domain = asCloudError(error, "WRITER_LEASE_RECOVERY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Managed execution consumes this steady-state authority readback. It is
  // intentionally separate from the orphan-recovery endpoint: reading an
  // active lease never performs recovery or changes custody.
  app.get("/v1/writer-leases/authority", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.writerLeaseCustody) throw new CloudDomainError("RUNTIME_NOT_READY", "writer lease custody is not configured", 503);
      const query = writerLeaseAuthorityQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.send(await readWriterLeaseCustody(dependencies.writerLeaseCustody, { organizationId: identity.organizationId, workspaceId: query.workspaceId, repositoryBindingId: query.repositoryBindingId }));
    } catch (error) {
      const domain = asCloudError(error, "WRITER_LEASE_AUTHORITY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/writer-leases/terminal", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.writerLeaseCustody) throw new CloudDomainError("RUNTIME_NOT_READY", "writer lease custody is not configured", 503);
      const body = writerLeaseReleaseSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      return reply.send(await recordWriterLeaseTerminal(dependencies.writerLeaseCustody, {
        ...body,
        organizationId: identity.organizationId,
        actorUserId: membership.userId,
      }));
    } catch (error) {
      const domain = asCloudError(error, "WRITER_LEASE_TERMINAL_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/writer-leases/release", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.writerLeaseCustody) throw new CloudDomainError("RUNTIME_NOT_READY", "writer lease custody is not configured", 503);
      const body = writerLeaseIntegrationReleaseSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const { goalId, jobId, executionRunId, integrationCustodyRevision, ...terminalFacts } = body;
      return reply.send(await releaseWriterLease(dependencies.writerLeaseCustody, {
        ...terminalFacts,
        organizationId: identity.organizationId,
        actorUserId: membership.userId,
        integrationProofRequest: {
          organizationId: identity.organizationId,
          workspaceId: body.workspaceId,
          repositoryBindingId: body.repositoryBindingId,
          goalId,
          jobId,
          executionRunId,
          leaseId: body.leaseId,
          expectedEpoch: body.expectedEpoch,
          expectedFencingToken: body.expectedFencingToken,
          expectedLeaseDigest: body.expectedLeaseDigest,
          terminalProofDigest: body.terminalProofDigest,
          candidateContentDigest: body.candidateContentDigest.toLowerCase(),
          integrationCustodyRevision,
        },
      }));
    } catch (error) {
      const domain = asCloudError(error, "WRITER_LEASE_RELEASE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/writer-leases/recovery", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.writerLeaseCustody) throw new CloudDomainError("RUNTIME_NOT_READY", "writer lease custody is not configured", 503);
      const body = writerLeaseRecoverySchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const result = await recoverOrphanedWriter(dependencies.writerLeaseCustody, { ...body, organizationId: identity.organizationId, actorUserId: membership.userId });
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "WRITER_LEASE_RECOVERY_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/goals/recovery/lifecycle", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "goal lifecycle persistence is not configured", 503);
      const query = orphanedGoalRecoveryQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !membership.membershipId || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      const result = await readGoalLifecycleByProviderIdentity(dependencies.goalBindingPrisma, {
        organizationId: identity.organizationId,
        workspaceId: query.workspaceId,
        membershipId: membership.membershipId,
        actorUserId: membership.userId,
        providerGoalId: query.providerGoalId,
        providerThreadId: query.providerThreadId,
      });
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_RECOVERY_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { goalId: string } }>("/v1/goals/:goalId/lifecycle", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "goal lifecycle persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const query = goalLifecycleQuerySchema.parse(request.query);
      const identity = await validateHumanOrConnectorBearer(request, dependencies, WORKSPACE_MCP_OAUTH_SCOPE);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      const result = await getGoalLifecycle(dependencies.goalBindingPrisma, params.goalId, query.workspaceId);
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_LIFECYCLE_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // Semantic convergence routes persist only the bounded Claim/Evidence graph
  // and Goal-scoped resource ledger. They reuse the existing Goal authority
  // Prisma seam; no second event or admission subsystem is introduced.
  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/claims", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "semantic persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = semanticGoalWriteSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      return reply.code(201).send(await createGoalClaim(dependencies.goalBindingPrisma, { ...(body as any), goalId: params.goalId, organizationId: identity.organizationId, workspaceId: body.workspaceId }));
    } catch (error) {
      const domain = asCloudError(error, "CLAIM_CREATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/candidate-integrity-evidence", { bodyLimit: 16_384 }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "candidate integrity producer is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const envelope = parseCandidateIntegrityEvidenceEnvelopeV1(request.body);
      if (envelope.facts.goalId !== params.goalId) throw new CloudDomainError("GOAL_PATH_BINDING_MISMATCH", "candidate integrity proof does not match request Goal", 400);
      return reply.code(201).send(await recordCandidateIntegrityEvidence(dependencies.goalBindingPrisma, {
        envelope, approvedRuntime: dependencies.candidateIntegrityApprovedRuntime,
      }));
    } catch (error) {
      const domain = asCloudError(error, "CANDIDATE_INTEGRITY_EVIDENCE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/evidence", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "semantic persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = semanticGoalWriteSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      return reply.code(201).send(await recordGoalEvidence(dependencies.goalBindingPrisma, { ...(body as any), goalId: params.goalId, organizationId: identity.organizationId, workspaceId: body.workspaceId }));
    } catch (error) {
      const domain = asCloudError(error, "EVIDENCE_CREATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/verifications", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "semantic persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = semanticGoalWriteSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      return reply.code(201).send(await recordGoalVerification(dependencies.goalBindingPrisma, { ...(body as any), goalId: params.goalId, organizationId: identity.organizationId, workspaceId: body.workspaceId }));
    } catch (error) {
      const domain = asCloudError(error, "VERIFICATION_CREATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/claim-evidence", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "semantic persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = semanticGoalWriteSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      return reply.code(201).send(await linkGoalClaimEvidence(dependencies.goalBindingPrisma, { ...(body as any), goalId: params.goalId, organizationId: identity.organizationId, workspaceId: body.workspaceId }));
    } catch (error) {
      const domain = asCloudError(error, "CLAIM_EVIDENCE_LINK_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/contradiction-searches/scan", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "semantic persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = attestedGoalEvidenceContextSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      if (body.sessionId && !membership.membershipId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "exact authenticated membership is required", 403);
      return reply.send(await scanGoalClaimGraphContradictions(dependencies.goalBindingPrisma, {
        organizationId: identity.organizationId,
        workspaceId: body.workspaceId,
        goalId: params.goalId,
        ...(body.sessionId ? { sessionId: body.sessionId, actorMembershipId: membership.membershipId! } : {}),
      }));
    } catch (error) {
      const domain = asCloudError(error, "CONTRADICTION_SEARCH_SCAN_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { goalId: string } }>("/v1/goals/:goalId/claim-graph", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "semantic persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const query = candidateGoalEvidenceReadbackSchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      if (query.sessionId && (!membership.userId || !membership.membershipId)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "exact authenticated membership is required", 403);
      return reply.send(await readGoalClaimGraph(dependencies.goalBindingPrisma, { organizationId: identity.organizationId, workspaceId: query.workspaceId, goalId: params.goalId,
        ...(query.sessionId ? { sessionId: query.sessionId, actorMembershipId: membership.membershipId! } : {}),
        jobId: query.jobId, executionRunId: query.executionRunId, candidateIntegrityApprovedRuntime: dependencies.candidateIntegrityApprovedRuntime }));
    } catch (error) {
      const domain = asCloudError(error, "CLAIM_GRAPH_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { goalId: string } }>("/v1/goals/:goalId/closure/evaluate", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "semantic persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = semanticGoalWriteSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "workspace authority is required", 403);
      const { admission: _mutationAdmission, closureAdmission: _callerClosureAdmission, closureAuthority: _callerClosureAuthority, ...closureBody } = body as any;
      return reply.send(await evaluateAndPersistGoalClosure(dependencies.goalBindingPrisma, { ...closureBody, goalId: params.goalId, organizationId: identity.organizationId, workspaceId: body.workspaceId, actorUserId: membership.userId, closureAuthority: { actorUserId: membership.userId, requiredCapability: "goal.close" } }));
    } catch (error) {
      const domain = asCloudError(error, "GOAL_CLOSURE_EVALUATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/goals/:goalId/resources", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "resource ledger persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const body = semanticGoalWriteSchema.parse(request.body);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      return reply.code(201).send(await appendResourceLedgerEntry(dependencies.goalBindingPrisma, { ...(body as any), goalId: params.goalId, organizationId: identity.organizationId, workspaceId: body.workspaceId }));
    } catch (error) {
      const domain = asCloudError(error, "RESOURCE_LEDGER_APPEND_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/goals/:goalId/resources", async (request, reply) => {
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "resource ledger persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const query = semanticGoalReadSchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      return reply.send({ goalId: params.goalId, balances: await readGoalResourceBalances(dependencies.goalBindingPrisma, { organizationId: identity.organizationId, workspaceId: query.workspaceId, goalId: params.goalId }) });
    } catch (error) {
      const domain = asCloudError(error, "RESOURCE_LEDGER_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  // PM consumes the same Cloud-owned lifecycle/evidence facts through a
  // readonly VCLT projection. This route never accepts a caller-supplied
  // timestamp, verdict, or acceptance decision.
  app.get<{ Params: { goalId: string } }>("/v1/goals/:goalId/vclt", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "VCLT readback persistence is not configured", 503);
      const params = goalLifecyclePathSchema.parse(request.params);
      const query = goalVcltQuerySchema.parse(request.query);
      const identity = await validateHumanBearer(request, dependencies);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      return reply.send(await getGoalVclt(dependencies.goalBindingPrisma, params.goalId, query.workspaceId, { now: Date.now(), evidenceMaxAgeMs: query.evidenceMaxAgeMs }));
    } catch (error) {
      const domain = asCloudError(error, "VCLT_READBACK_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { sessionId: string } }>("/v1/goal-repo-bindings/current/:sessionId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "goal binding persistence is not configured", 503);
      const params = controlSessionPathSchema.parse(request.params);
      const identity = await validateHumanBearer(request, dependencies);
      const binding = await getCurrentGoalRepositoryBinding(dependencies.goalBindingPrisma, params.sessionId);
      if (!binding) throw new CloudDomainError("GOAL_REPO_BINDING_NOT_FOUND", "current GoalRepoBinding was not found", 404);
      const membership = await dependencies.resolveMembership(identity, binding.workspaceId);
      if (!membership.membershipActive) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
      return reply.send(binding);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_REPO_BINDING_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { sessionId: string } }>("/v1/control-capabilities/goal-repo-bindings/current/:sessionId/candidate-verifier", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma || !dependencies.controlPlaneStore || !dependencies.writerLeaseCustody) throw new CloudDomainError("RUNTIME_NOT_READY", "candidate verifier authority readback is not configured", 503);
      const params = controlSessionPathSchema.parse(request.params);
      const query = z.object({ jobId: uuid, executionRunId: uuid }).strict().parse(request.query);
      const capability = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      if (capability.sessionId !== params.sessionId || !capability.scope.includes("readonly_filesystem")) throw new CloudDomainError("CAPABILITY_STALE", "exact readonly capability is required", 401);
      const prisma = dependencies.goalBindingPrisma;
      const { result, graph } = await prisma.$transaction(async tx => {
        const transactionLedger = createWriterLeaseLedgerReaderInTransaction(tx);
        const result = await readCandidateVerifierAuthorityInTransaction(tx, transactionLedger, { sessionId: params.sessionId, ...query });
        if (result.sessionId !== capability.sessionId || result.workspaceId !== capability.workspaceId
          || result.repositoryId !== capability.repositoryId || result.deviceId !== capability.deviceId
          || result.authorityRevision !== capability.authorityRevision) throw new CloudDomainError("CAPABILITY_STALE", "candidate verifier readback does not match the capability", 401);
        // Candidate authority and graph must see one serializable snapshot.
        // A read failure leaves the authenticated authority usable while all
        // graph-derived observations remain explicitly NOT_PROVEN.
        let graph: Awaited<ReturnType<typeof readGoalClaimGraphInTransaction>> | null = null;
        try {
          graph = await readGoalClaimGraphInTransaction(tx, {
            organizationId: result.organizationId,
            workspaceId: result.workspaceId,
            goalId: result.goalId,
            sessionId: result.sessionId,
            actorMembershipId: result.membershipId,
            goalVersionId: result.goalVersionId,
            jobId: result.jobId,
            executionRunId: result.executionRunId,
            candidateIntegrityApprovedRuntime: dependencies.candidateIntegrityApprovedRuntime ?? null,
          }, { goalVersionId: result.goalVersionId, repositoryBindingId: result.repositoryBindingId });
        } catch {
          graph = null;
        }
        return { result, graph };
      }, { isolationLevel: "Serializable" });
      let reusableCandidateIntegrityEvidence: ReturnType<typeof projectReusableCandidateIntegrityEvidenceV1> = [];
      let candidateIntegrityRunEvidenceReadbackV1 = unprovenCandidateIntegrityRunEvidenceReadbackV1(result);
      let postWriteGoalCoverageReadbackV1 = unprovenCandidateVerifierPostWriteGoalCoverageReadbackV1(result);
      let postWriteGoalDagReevaluationV1 = unprovenPostWriteGoalDagReevaluationV1(result, Date.now(), "GOAL_CLAIM_GRAPH_NOT_READ");
      try {
        // Goal coverage is a read-only post-write snapshot. It can be projected
        // even when the packaging-owned candidate verifier Runtime is absent;
        // Candidate Integrity applicability remains NOT_PROVEN in that case.
        if (!graph) throw new Error("candidate Goal graph unavailable");
        const readbackAt = Date.now();
        postWriteGoalCoverageReadbackV1 = projectCandidateVerifierPostWriteGoalCoverageReadbackV1(result, graph, readbackAt);
        postWriteGoalDagReevaluationV1 = projectPostWriteGoalDagReevaluationV1(result, result.goalContractPayload, graph, readbackAt);
        if (dependencies.candidateIntegrityApprovedRuntime) {
          reusableCandidateIntegrityEvidence = projectReusableCandidateIntegrityEvidenceV1(result, graph);
          candidateIntegrityRunEvidenceReadbackV1 = projectCandidateIntegrityRunEvidenceReadbackV1(result, graph, readbackAt);
        }
      } catch {
        // Readback failure never promotes the candidate; every evidence
        // projection remains explicitly NOT_PROVEN.
        reusableCandidateIntegrityEvidence = [];
        candidateIntegrityRunEvidenceReadbackV1 = unprovenCandidateIntegrityRunEvidenceReadbackV1(result);
        postWriteGoalCoverageReadbackV1 = unprovenCandidateVerifierPostWriteGoalCoverageReadbackV1(result);
        postWriteGoalDagReevaluationV1 = unprovenPostWriteGoalDagReevaluationV1(result, Date.now(), "GOAL_CLAIM_GRAPH_READBACK_FAILED");
      }
      const { goalContractPayload: _goalContractPayload, ...publicResult } = result;
      return reply.send({ ...publicResult, reusableCandidateIntegrityEvidence, candidateIntegrityRunEvidenceReadbackV1, postWriteGoalCoverageReadbackV1, postWriteGoalDagReevaluationV1 });
    } catch (error) {
      const domain = asCloudError(error, "CANDIDATE_VERIFIER_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { sessionId: string }; Querystring: { codexGoalId?: string; readbackVersion?: number } }>("/v1/control-capabilities/goal-repo-bindings/current/:sessionId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.goalBindingPrisma || !dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "goal binding authority is not configured", 503);
      const params = controlSessionPathSchema.parse(request.params);
      const query = goalBindingReadbackQuerySchema.parse(request.query);
      const capability = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      if (capability.sessionId !== params.sessionId) throw new CloudDomainError("CAPABILITY_STALE", "capability session does not match the requested readback", 401);
      if (!capability.scope.includes("readonly_filesystem")) throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "readonly filesystem capability scope is required", 403);
      const authoritySession = typeof dependencies.controlPlaneStore.getSession === "function" ? await dependencies.controlPlaneStore.getSession(params.sessionId) : null;
      if (authoritySession && authoritySession.deviceId !== capability.deviceId) throw new CloudDomainError("CAPABILITY_STALE", "capability device does not match the requested readback", 401);
      // Preserve the frozen V1 response for clients that do not negotiate a
      // lifecycle-aware readback. New consumers request V2 explicitly.
      const readback = await getAuthoritativeGoalRepoBindingReadback(dependencies.goalBindingPrisma, params.sessionId, query.readbackVersion ?? 1);
      if (query.codexGoalId !== undefined && readback.goal.codexGoalId !== query.codexGoalId) throw new CloudDomainError("CAPABILITY_STALE", "Goal identity does not match the requested readback", 409);
      if (readback.binding.sessionId !== capability.sessionId || readback.binding.workspaceId !== capability.workspaceId || readback.binding.repositoryId !== capability.repositoryId || readback.binding.authorityRevision !== capability.authorityRevision || readback.binding.legacyActiveGoalRef !== capability.activeGoalRef) throw new CloudDomainError("CAPABILITY_STALE", "GoalRepoBinding authority does not match the capability", 401);
      return reply.send(readback);
    } catch (error) {
      const domain = asCloudError(error, "GOAL_REPO_BINDING_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/control-capabilities/pm/bootstrap", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.engineeringIntentPrisma || !dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "PM bootstrap authority is not configured", 503);
      const query = pmBootstrapQuerySchema.parse(request.query);
      const capability = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      if (capability.workspaceId !== query.workspaceId || !capability.scope.includes("readonly_filesystem")) throw new CloudDomainError("CAPABILITY_STALE", "PM bootstrap capability is not scoped to the requested workspace", 401);
      const session = await dependencies.controlPlaneStore.getSession(capability.sessionId);
      if (!session || session.workspaceId !== query.workspaceId) throw new CloudDomainError("CAPABILITY_STALE", "PM bootstrap session is stale", 401);
      return reply.send(projectPmBootstrap(await readEngineeringIntent(dependencies.engineeringIntentPrisma, query.intentId, session.organizationId, query.workspaceId)));
    } catch (error) {
      const domain = asCloudError(error, "PM_BOOTSTRAP_READ_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/projects", async (request, reply) => {
    try {
      if (!dependencies.projectsPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Projects persistence is not configured", 503);
      const body = projectsCreateSchema.parse(request.body);
      const identity = await validateHumanOrConnectorBearer(request, dependencies, WORKSPACE_MCP_OAUTH_SCOPE);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      const project = await runCloudCapabilityOperation({
        dependencies, identity, workspaceId: body.workspaceId, actorUserId: membership.userId,
        operationId: "projects.project_create", requestId: request.id,
        reportAnalyticsFailure: errorCode => request.log.error({ errorCode }, "failed to record Cloud capability usage event"),
        execute: () => createProject(dependencies.projectsPrisma!, { organizationId: identity.organizationId, workspaceId: body.workspaceId, actorUserId: membership.userId!, name: body.name }),
      });
      return reply.code(201).send(project);
    } catch (error) {
      const domain = asCloudError(error, "PROJECT_CREATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get("/v1/projects", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.projectsPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Projects persistence is not configured", 503);
      const query = projectsQuerySchema.parse(request.query);
      const identity = await validateHumanOrConnectorBearer(request, dependencies, WORKSPACE_MCP_OAUTH_SCOPE);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      const projects = await runCloudCapabilityOperation({
        dependencies, identity, workspaceId: query.workspaceId, actorUserId: membership.userId,
        operationId: "projects.projects_list", requestId: request.id,
        reportAnalyticsFailure: errorCode => request.log.error({ errorCode }, "failed to record Cloud capability usage event"),
        execute: () => listProjects(dependencies.projectsPrisma!, { organizationId: identity.organizationId, workspaceId: query.workspaceId, actorUserId: membership.userId!, limit: query.limit }),
      });
      return reply.send({ projects });
    } catch (error) {
      const domain = asCloudError(error, "PROJECT_LIST_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { projectId: string } }>("/v1/projects/:projectId/cards", async (request, reply) => {
    try {
      if (!dependencies.projectsPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Projects persistence is not configured", 503);
      const params = projectPathSchema.parse(request.params);
      const body = projectCardCreateSchema.parse(request.body);
      const identity = await validateHumanOrConnectorBearer(request, dependencies, WORKSPACE_MCP_OAUTH_SCOPE);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      const card = await runCloudCapabilityOperation({
        dependencies, identity, workspaceId: body.workspaceId, actorUserId: membership.userId,
        operationId: "projects.project_card_create", requestId: request.id,
        reportAnalyticsFailure: errorCode => request.log.error({ errorCode }, "failed to record Cloud capability usage event"),
        execute: () => createProjectCard(dependencies.projectsPrisma!, { organizationId: identity.organizationId, workspaceId: body.workspaceId, actorUserId: membership.userId!, projectId: params.projectId, title: body.title }),
      });
      return reply.code(201).send(card);
    } catch (error) {
      const domain = asCloudError(error, "PROJECT_CARD_CREATE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.get<{ Params: { projectId: string } }>("/v1/projects/:projectId/cards", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      if (!dependencies.projectsPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Projects persistence is not configured", 503);
      const params = projectPathSchema.parse(request.params);
      const query = projectsQuerySchema.parse(request.query);
      const identity = await validateHumanOrConnectorBearer(request, dependencies, WORKSPACE_MCP_OAUTH_SCOPE);
      const membership = await dependencies.resolveMembership(identity, query.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      const cards = await runCloudCapabilityOperation({
        dependencies, identity, workspaceId: query.workspaceId, actorUserId: membership.userId,
        operationId: "projects.project_cards_list", requestId: request.id,
        reportAnalyticsFailure: errorCode => request.log.error({ errorCode }, "failed to record Cloud capability usage event"),
        execute: () => listProjectCards(dependencies.projectsPrisma!, { organizationId: identity.organizationId, workspaceId: query.workspaceId, actorUserId: membership.userId!, projectId: params.projectId, limit: query.limit }),
      });
      return reply.send({ cards });
    } catch (error) {
      const domain = asCloudError(error, "PROJECT_CARD_LIST_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { projectId: string } }>("/v1/projects/:projectId/cards/batch-delete", async (request, reply) => {
    try {
      if (!dependencies.projectsPrisma) throw new CloudDomainError("RUNTIME_NOT_READY", "Projects persistence is not configured", 503);
      const params = projectPathSchema.parse(request.params);
      const body = projectCardBatchDeleteSchema.parse(request.body);
      const identity = await validateHumanOrConnectorBearer(request, dependencies, WORKSPACE_MCP_OAUTH_SCOPE);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
      const result = await runCloudCapabilityOperation({
        dependencies, identity, workspaceId: body.workspaceId, actorUserId: membership.userId,
        operationId: "projects.project_cards_batch_delete", requestId: request.id,
        reportAnalyticsFailure: errorCode => request.log.error({ errorCode }, "failed to record Cloud capability usage event"),
        execute: () => batchDeleteProjectCards(dependencies.projectsPrisma!, { organizationId: identity.organizationId, workspaceId: body.workspaceId, actorUserId: membership.userId!, projectId: params.projectId, cardIds: body.cardIds }),
      });
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "PROJECT_CARD_BATCH_DELETE_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  return app;
}
