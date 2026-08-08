import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { CloudDomainError } from "./errors.js";
import { validateCloudAccessToken, validateCloudflareAccessAssertion, type ProviderCandidateStore, type ValidatedCloudIdentity } from "./providerBinding.js";
import { executeOwnerSubjectReadback, executeOwnerSubjectRebind, type OwnerSubjectReadbackRuntime, type OwnerSubjectRebindRuntime } from "./ownerSubjectRebindService.js";
import { approveEnrollmentRequest, requestDeviceEnrollment, recordHeartbeat, type DeviceStore } from "./deviceService.js";
import { issueAuthoritySnapshot, type AuthoritySnapshotStore } from "./authoritySnapshotService.js";
import { parseAuthoritySnapshotRequest, parseControlAccessExchangeRequest } from "@planloop/shared-contracts";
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
import { AuthenticatedPMDecisionCommandSurface, type CompletionEvaluationSnapshot, type InMemoryGoalExecutionService } from "./goalExecutionService.js";
import { parseCriterionEvaluation } from "@planloop/shared-contracts";

const uuid = z.string().uuid();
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

const revokeSchema = z.object({
  reason: z.enum(["ADMIN_REQUEST", "DEVICE_LOST", "DEVICE_REPLACED", "SECURITY_RESPONSE"]).nullable().optional(),
}).strict();

const devicePathSchema = z.object({ deviceId: uuid }).strict();
const enrollmentRequestPathSchema = z.object({ requestId: uuid }).strict();
const controlSessionPathSchema = z.object({ sessionId: uuid }).strict();
const capabilityPathSchema = z.object({ capabilityId: uuid }).strict();
const controlSessionCreateSchema = z.object({ deviceId: uuid, workspaceId: uuid, projectRef: z.string().trim().min(1).max(256) }).strict();
const projectRefSchema = z.object({ projectRef: z.string().trim().min(1).max(256) }).strict();
const repositoryBindSchema = z.object({ repositoryId: uuid }).strict();
const activeGoalSchema = z.object({ activeGoalRef: z.string().trim().min(1).max(256) }).strict();
const capabilityIssueSchema = z.object({ ttlSeconds: z.number().int().min(1).max(900).optional() }).strict();
const endpointSchema = z.object({ endpointIdentity: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/) }).strict();
const ownerSubjectRebindSchema = z.object({ operationId: uuid }).strict();
const pmDecisionBodySchema = z.object({
  command: z.literal("REQUEST_COMPLETION_EVALUATION"), completionRequestId: z.string().trim().min(1).max(256), workspaceId: uuid,
  goalId: z.string().trim().min(1).max(256), goalVersionId: z.string().trim().min(1).max(256), planVersionId: z.string().trim().min(1).max(256), goalBindingId: z.string().trim().min(1).max(256),
  expectedGoalProjectionRevision: z.number().int().min(1), expectedPlanProjectionRevision: z.number().int().min(1), expectedAuthorityRevision: z.number().int().min(1), evaluationInputDigest: z.string().trim().min(1).max(256),
  snapshot: z.object({ goalId: z.string().trim().min(1).max(256), goalVersionId: z.string().trim().min(1).max(256), planVersionId: z.string().trim().min(1).max(256), criterionEvaluations: z.array(z.record(z.string(), z.unknown())).max(256), requiredCriterionIds: z.array(z.string().trim().min(1).max(256)).max(256), unresolvedBlocker: z.boolean().optional(), constraintViolation: z.boolean().optional(), planInvalidated: z.boolean().optional(), retryable: z.boolean().optional() }).strict(),
}).strict();

export interface MembershipResolutionDiagnostic { identityOrganizationMatchesRequest: boolean; userResolved: boolean; membershipActive: boolean; membershipIdPresent: boolean; requestedMembershipMatches: boolean; }
export interface MembershipRecoveryRequest { organizationId: string; workspaceId: string; membershipId: string; }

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

function asCloudError(error: unknown, fallbackCode: string, fallbackStatus = 400): CloudDomainError {
  if (error instanceof CloudDomainError) return error;
  if (error instanceof z.ZodError) return new CloudDomainError("INVALID_REQUEST", "request validation failed", 400);
  return new CloudDomainError(fallbackCode, "cloud operation failed", fallbackStatus);
}

export interface CloudAppDependencies {
  providerStore: ProviderCandidateStore;
  deviceStore: DeviceStore;
  controlPlaneStore?: ControlPlaneStore;
  authoritySnapshotStore?: AuthoritySnapshotStore;
  ownerSubjectRebind?: OwnerSubjectRebindRuntime;
  ownerSubjectReadback?: OwnerSubjectReadbackRuntime;
  resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<{ membershipActive: boolean; role: string; membershipId?: string | null; userId?: string | null }>;
  recoverMembership?: (identity: ValidatedCloudIdentity, request: MembershipRecoveryRequest, recoveryHeader: string) => Promise<{ membershipActive: boolean; role: string; membershipId?: string | null; userId?: string | null } | null>;
  onMembershipResolutionRejected?: (diagnostic: MembershipResolutionDiagnostic) => void;
  readiness?: () => Promise<void>;
  goalExecutionService?: InMemoryGoalExecutionService;
}

export function buildCloudApp(dependencies: CloudAppDependencies): FastifyInstance {
  const app = Fastify({ logger: false });
  app.get("/healthz", async () => ({ status: "ok", service: "planloop-cloud", contractVersion: "1.1" }));

  app.get("/readyz", async (_request, reply) => {
    try {
      await dependencies.readiness?.();
      return reply.send({ status: "ready", service: "planloop-cloud", contractVersion: "1.1" });
    } catch {
      return reply.code(503).send({ error: "NOT_READY" });
    }
  });

  app.post("/v1/identity/providers/discovery", async (request, reply) => {
    try {
      const body = discoverySchema.parse(request.body);
      const store = dependencies.providerStore;
      if (!store.findPublicProviders) {
        throw new CloudDomainError("PROVIDER_DISCOVERY_UNAVAILABLE", "provider discovery is not configured", 503);
      }
      const result = await store.findPublicProviders(body.organizationSlug);
      if (!result || result.providers.length === 0) {
        throw new CloudDomainError("ORGANIZATION_NOT_FOUND", "organization was not found", 404);
      }
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "PROVIDER_DISCOVERY_UNAVAILABLE", 503);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post("/v1/identity/validate", async (request, reply) => {
    try {
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
        const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
        const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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

  app.post("/v1/devices/enrollment-challenges", async (request, reply) => {
    try {
      const body = challengeSchema.parse(request.body);
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
      const identityOrganizationMatchesRequest = identity.organizationId === body.organizationId;
      let membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (identityOrganizationMatchesRequest && !membership.membershipActive && !membership.membershipId && !membership.userId && dependencies.recoverMembership) {
        const recoveryHeader = request.headers["x-planloop-internal-beta-recovery"];
        if (typeof recoveryHeader === "string" && recoveryHeader.length > 0) {
          const recovered = await dependencies.recoverMembership(identity, body, recoveryHeader);
          if (recovered) membership = recovered;
        }
      }
      const diagnostic: MembershipResolutionDiagnostic = {
        identityOrganizationMatchesRequest,
        userResolved: Boolean(membership.userId),
        membershipActive: membership.membershipActive === true,
        membershipIdPresent: Boolean(membership.membershipId),
        requestedMembershipMatches: Boolean(membership.membershipId) && membership.membershipId === body.membershipId,
      };
      if (!membership.membershipActive || !membership.membershipId || membership.membershipId !== body.membershipId) {
        dependencies.onMembershipResolutionRejected?.(diagnostic);
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "the requesting active membership is required", 403);
      }
      if (!identityOrganizationMatchesRequest) {
        dependencies.onMembershipResolutionRejected?.(diagnostic);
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
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "HEARTBEAT_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { deviceId: string } }>("/v1/devices/:deviceId/revoke", async (request, reply) => {
    try {
      const params = devicePathSchema.parse(request.params);
      const body = revokeSchema.parse(request.body ?? {});
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
      const device = await dependencies.deviceStore.getDevice(params.deviceId);
      if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
      const membership = await dependencies.resolveMembership(identity, device.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      if (identity.organizationId !== device.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "device does not belong to this organization", 403);
      if (!dependencies.deviceStore.registerEndpointAtomically) throw new CloudDomainError("RUNTIME_NOT_READY", "endpoint registration is not configured", 503);
      const endpoint = await dependencies.deviceStore.registerEndpointAtomically({ deviceId: device.id, organizationId: device.organizationId, workspaceId: device.workspaceId, endpointIdentity: body.endpointIdentity });
      return reply.send(endpoint);
    } catch (error) {
      const domain = asCloudError(error, "ENDPOINT_REGISTRATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });
  app.post("/v1/control-sessions", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const body = controlSessionCreateSchema.parse(request.body);
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role) || !membership.userId) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      if (!membership.membershipId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "membership authority is required", 403);
      const session = await createControlSession({ ...identity, userId: membership.userId, membershipId: membership.membershipId, membershipActive: membership.membershipActive }, { ...body, membershipId: membership.membershipId }, dependencies.controlPlaneStore, dependencies.deviceStore);
      return reply.code(201).send({ sessionId: session.id, workspaceId: session.workspaceId, deviceId: session.deviceId, projectRef: session.projectRef, repositoryId: session.repositoryId, activeGoalRef: session.activeGoalRef, authorityRevision: session.authorityRevision, status: session.status });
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
      } catch {
        throw new CloudDomainError("INVALID_CONTROL_ACCESS_EXCHANGE_REQUEST", "control access exchange request is invalid", 400);
      }
      const identity = await validateCloudflareAccessAssertion(cloudflareAccessAssertion(request), dependencies.providerStore);
      const result = await exchangeCloudflareAccessAssertion(
        identity,
        body.endpointIdentity,
        dependencies.deviceStore,
        dependencies.controlPlaneStore,
        async (workspaceId) => {
          const membership = await dependencies.resolveMembership(identity, workspaceId);
          return { membershipActive: membership.membershipActive, membershipId: membership.membershipId };
        },
      );
      return reply.code(201).send(result);
    } catch (error) {
      const domain = asCloudError(error, "CONTROL_ACCESS_EXCHANGE_REJECTED", 403);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.put<{ Params: { sessionId: string } }>("/v1/control-sessions/:sessionId/project-ref", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const params = controlSessionPathSchema.parse(request.params);
      const body = projectRefSchema.parse(request.body);
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
      const session = await dependencies.controlPlaneStore.getSession(params.sessionId);
      if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      if (dependencies.goalExecutionService?.isG2Session(session.id)) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "G2 sessions must mutate the canonical GoalBinding", 409);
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
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const snapshot = await introspectReadonlyCapability(capabilityBearer(request), dependencies.controlPlaneStore);
      return reply.send({ ...snapshot, scope: [...snapshot.scope] });
    } catch (error) {
      const domain = asCloudError(error, "CAPABILITY_INTROSPECTION_REJECTED", 401);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { capabilityId: string } }>("/v1/control-capabilities/:capabilityId/revoke", async (request, reply) => {
    try {
      if (!dependencies.controlPlaneStore) throw new CloudDomainError("RUNTIME_NOT_READY", "control-plane persistence is not configured", 503);
      const params = capabilityPathSchema.parse(request.params);
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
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

  app.post("/v1/goals/completion-evaluation", async (request, reply) => {
    try {
      const body = pmDecisionBodySchema.parse(request.body);
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !membership.userId) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active human PM membership is required", 403);
      if (!dependencies.goalExecutionService) throw new CloudDomainError("RUNTIME_NOT_READY", "G2 completion authority is not configured", 503);
      const surface = new AuthenticatedPMDecisionCommandSurface(dependencies.goalExecutionService);
      const result = surface.requestCompletionEvaluation({ userId: membership.userId, workspaceId: body.workspaceId, membershipActive: membership.membershipActive, channel: "WEB_UI" }, {
        command: body.command, completionRequestId: body.completionRequestId, workspaceId: body.workspaceId, goalId: body.goalId, goalVersionId: body.goalVersionId, planVersionId: body.planVersionId, goalBindingId: body.goalBindingId,
        expectedGoalProjectionRevision: body.expectedGoalProjectionRevision, expectedPlanProjectionRevision: body.expectedPlanProjectionRevision, expectedAuthorityRevision: body.expectedAuthorityRevision, evaluationInputDigest: body.evaluationInputDigest,
        actor: { kind: "HUMAN_PRINCIPAL", principalId: membership.userId, executorId: null, delegatedByUserId: null, channel: "WEB_UI" },
      }, {
        goalId: body.snapshot.goalId, goalVersionId: body.snapshot.goalVersionId, planVersionId: body.snapshot.planVersionId,
        criterionEvaluations: body.snapshot.criterionEvaluations.map((evaluation) => parseCriterionEvaluation(evaluation)), requiredCriterionIds: body.snapshot.requiredCriterionIds,
        unresolvedBlocker: body.snapshot.unresolvedBlocker, constraintViolation: body.snapshot.constraintViolation, planInvalidated: body.snapshot.planInvalidated, retryable: body.snapshot.retryable,
      } satisfies CompletionEvaluationSnapshot);
      return reply.send(result);
    } catch (error) {
      const domain = asCloudError(error, "PM_COMPLETION_EVALUATION_REJECTED", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  return app;
}
