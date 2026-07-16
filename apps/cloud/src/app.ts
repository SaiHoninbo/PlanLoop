import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { CloudDomainError } from "./errors.js";
import { validateCloudAccessToken, type ProviderCandidateStore, type ValidatedCloudIdentity } from "./providerBinding.js";
import { enrollDevice, recordHeartbeat, type DeviceStore } from "./deviceService.js";

const enrollmentSchema = z.object({
  deviceId: z.string().min(1),
  organizationId: z.string().min(1),
  workspaceId: z.string().min(1),
  challengeId: z.string().min(1),
  nonce: z.string().min(1),
  issuedAt: z.string().datetime({ offset: true }),
  publicKeyPem: z.string().min(1),
  deviceKeySignature: z.string().min(1),
});

const heartbeatSchema = z.object({
  organizationId: z.string().min(1),
  issuedAt: z.string().datetime({ offset: true }),
  nonce: z.string().min(1),
  status: z.enum(["ONLINE", "DEGRADED", "OFFLINE"]),
  runtimeVersion: z.string().min(1),
  deviceKeySignature: z.string().min(1),
});

function bearer(request: { headers: { authorization?: unknown } }): string {
  const raw = request.headers.authorization;
  if (typeof raw !== "string" || !raw.startsWith("Bearer ")) {
    throw new CloudDomainError("MISSING_BEARER_TOKEN", "bearer access token is required", 401);
  }
  return raw.slice("Bearer ".length);
}

export interface CloudAppDependencies {
  providerStore: ProviderCandidateStore;
  deviceStore: DeviceStore;
  resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<{ membershipActive: boolean; role: string }>;
}

export function buildCloudApp(dependencies: CloudAppDependencies): FastifyInstance {
  const app = Fastify({ logger: false });
  app.get("/healthz", async () => ({ status: "ok", service: "planloop-cloud", contractVersion: "1.1" }));

  app.post("/v1/identity/validate", async (request, reply) => {
    try {
      const identity = await validateCloudAccessToken(bearer(request), dependencies.providerStore);
      return reply.send({ identity });
    } catch (error) {
      const domain = error instanceof CloudDomainError ? error : new CloudDomainError("IDENTITY_REJECTED", "identity validation failed", 401);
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
      const domain = error instanceof CloudDomainError ? error : new CloudDomainError("ENROLLMENT_REJECTED", "enrollment rejected", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });

  app.post<{ Params: { deviceId: string } }>("/v1/devices/:deviceId/heartbeat", async (request, reply) => {
    try {
      const body = heartbeatSchema.parse(request.body);
      const result = await recordHeartbeat({ ...body, deviceId: request.params.deviceId }, dependencies.deviceStore);
      return reply.send(result);
    } catch (error) {
      const domain = error instanceof CloudDomainError ? error : new CloudDomainError("HEARTBEAT_REJECTED", "heartbeat rejected", 400);
      return reply.code(domain.httpStatus).send({ error: domain.code });
    }
  });
  return app;
}
