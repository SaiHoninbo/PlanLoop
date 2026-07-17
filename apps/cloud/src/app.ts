import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { CloudDomainError } from "./errors.js";
import { validateCloudAccessToken, type ProviderCandidateStore, type ValidatedCloudIdentity } from "./providerBinding.js";
import { enrollDevice, recordHeartbeat, type DeviceStore } from "./deviceService.js";

const uuid = z.string().uuid();
const enrollmentSchema = z.object({
  deviceId: uuid,
  organizationId: uuid,
  workspaceId: uuid,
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
}).strict();

const discoverySchema = z.object({
  organizationSlug: z.string().trim().min(1).transform((value) => value.toLowerCase()),
}).strict();

const revokeSchema = z.object({
  reason: z.enum(["ADMIN_REQUEST", "DEVICE_LOST", "DEVICE_REPLACED", "SECURITY_RESPONSE"]).nullable().optional(),
}).strict();

const devicePathSchema = z.object({ deviceId: uuid }).strict();

function bearer(request: { headers: { authorization?: unknown } }): string {
  const raw = request.headers.authorization;
  if (typeof raw !== "string" || !raw.startsWith("Bearer ") || raw.slice("Bearer ".length).length === 0) {
    throw new CloudDomainError("MISSING_BEARER_TOKEN", "bearer access token is required", 401);
  }
  return raw.slice("Bearer ".length);
}

function asCloudError(error: unknown, fallbackCode: string, fallbackStatus = 400): CloudDomainError {
  if (error instanceof CloudDomainError) return error;
  if (error instanceof z.ZodError) return new CloudDomainError("INVALID_REQUEST", "request validation failed", 400);
  return new CloudDomainError(fallbackCode, "cloud operation failed", fallbackStatus);
}

export interface CloudAppDependencies {
  providerStore: ProviderCandidateStore;
  deviceStore: DeviceStore;
  resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<{ membershipActive: boolean; role: string; userId?: string | null }>;
  readiness?: () => Promise<void>;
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

  app.post("/v1/devices/enrollment-challenges", async (request, reply) => {
    try {
      const body = challengeSchema.parse(request.body);
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
      const membership = await dependencies.resolveMembership(identity, body.workspaceId);
      if (!membership.membershipActive || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
        throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      }
      if (identity.organizationId !== body.organizationId) {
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
      const device = await enrollDevice({ ...identity, ...membership }, body, dependencies.deviceStore);
      return reply.code(201).send({ deviceId: device.id, status: device.status });
    } catch (error) {
      const domain = asCloudError(error, "ENROLLMENT_REJECTED", 400);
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
  return app;
}
