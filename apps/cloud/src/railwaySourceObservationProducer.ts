import { createHash, randomUUID } from "node:crypto";
import type { ObservationFactV1, ObservationV1 } from "@planloop/shared-contracts";
import {
  sourceObservationFactsDigestV1,
  type SourceObservationAcceptanceContextV1,
  type SourceObservationAcceptanceRequestV1,
  type SourceObservationAcceptanceResultV1,
} from "./sourceObservationAcceptanceService.js";

const RAILWAY_GRAPHQL_ENDPOINT = "https://backboard.railway.com/graphql/v2";
const RAILWAY_RESPONSE_LIMIT_BYTES = 128 * 1024;
const RAILWAY_REQUEST_TIMEOUT_MS = 5_000;
const RAILWAY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** Only non-secret deployment and resource metadata is requested. */
const RAILWAY_READBACK_QUERY = `query PlanLoopSourcesRailwayReadback(
  $projectId: String!
  $serviceId: String!
  $environmentId: String!
) {
  project(id: $projectId) {
    id
    name
    environments(first: 100) {
      edges {
        node { id name }
      }
    }
  }
  service(id: $serviceId) {
    id
    name
    projectId
  }
  serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
    id
    serviceName
    region
    latestDeployment {
      id
      status
      createdAt
    }
  }
}`;

export interface RailwaySourceObservationRuntime {
  loadProducerContext(bindingId: string): Promise<SourceObservationAcceptanceContextV1 | null>;
  acceptObservation(input: SourceObservationAcceptanceRequestV1): Promise<SourceObservationAcceptanceResultV1>;
}

export interface RailwaySourceObservationProducerOptions {
  /** Railway OAuth access token with project:viewer scope; never persisted in Sources rows. */
  accessToken: string;
  bindingId: string;
  runtime: RailwaySourceObservationRuntime;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export class RailwaySourceObservationProducerError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "RailwaySourceObservationProducerError";
  }
}

interface RailwayDeploymentSnapshot {
  project: { id: string; name: string };
  environment: { id: string; name: string };
  service: { id: string; name: string; projectId: string };
  instance: {
    id: string;
    serviceName: string;
    region: string | null;
    latestDeployment: { id: string; status: string; createdAt: string } | null;
  };
}

function fail(code: string): never {
  throw new RailwaySourceObservationProducerError(code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 512) fail(code);
  return value;
}

function parseRailwayIdentity(externalIdentity: string): { projectId: string; environmentId: string; serviceId?: string } {
  const scopedMatch = /^railway:\/\/project\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/environment\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/service\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/u.exec(externalIdentity);
  if (scopedMatch) {
    return { projectId: scopedMatch[1]!, environmentId: scopedMatch[2]!, serviceId: scopedMatch[3]! };
  }

  // Keep compatibility with the earlier project/environment-only identity.
  const match = /^railway:\/\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/u.exec(externalIdentity);
  if (!match) fail("RAILWAY_SOURCE_IDENTITY_INVALID");
  return { projectId: match[1]!, environmentId: match[2]! };
}

function parseSnapshot(
  value: unknown,
  expected: { projectId: string; environmentId: string; serviceId: string },
): RailwayDeploymentSnapshot {
  if (!isRecord(value)) fail("RAILWAY_RESPONSE_INVALID");
  if (Array.isArray(value.errors) && value.errors.length > 0) fail("RAILWAY_GRAPHQL_QUERY_FAILED");
  if (!isRecord(value.data)) fail("RAILWAY_RESPONSE_INVALID");

  const data = value.data;
  if (!isRecord(data.project) || !isRecord(data.project.environments) || !Array.isArray(data.project.environments.edges)) {
    fail("RAILWAY_PROJECT_NOT_FOUND");
  }
  const projectId = readString(data.project.id, "RAILWAY_PROJECT_NOT_FOUND");
  const projectName = readString(data.project.name, "RAILWAY_RESPONSE_INVALID");
  if (projectId !== expected.projectId) fail("RAILWAY_PROJECT_IDENTITY_MISMATCH");

  const environments = data.project.environments.edges
    .map(edge => isRecord(edge) && isRecord(edge.node) ? edge.node : null)
    .filter((node): node is Record<string, unknown> => node !== null);
  const environment = environments.find(node => node.id === expected.environmentId);
  if (!environment) fail("RAILWAY_ENVIRONMENT_NOT_IN_PROJECT");

  if (!isRecord(data.service)) fail("RAILWAY_SERVICE_NOT_FOUND");
  const serviceId = readString(data.service.id, "RAILWAY_SERVICE_NOT_FOUND");
  const serviceName = readString(data.service.name, "RAILWAY_RESPONSE_INVALID");
  const serviceProjectId = readString(data.service.projectId, "RAILWAY_RESPONSE_INVALID");
  if (serviceId !== expected.serviceId || serviceProjectId !== projectId) fail("RAILWAY_SERVICE_SCOPE_MISMATCH");

  if (!isRecord(data.serviceInstance)) fail("RAILWAY_SERVICE_INSTANCE_NOT_FOUND");
  const instanceId = readString(data.serviceInstance.id, "RAILWAY_SERVICE_INSTANCE_NOT_FOUND");
  const instanceServiceName = readString(data.serviceInstance.serviceName, "RAILWAY_RESPONSE_INVALID");
  const region = data.serviceInstance.region === null ? null : readString(data.serviceInstance.region, "RAILWAY_RESPONSE_INVALID");
  if (instanceServiceName !== serviceName) fail("RAILWAY_SERVICE_INSTANCE_MISMATCH");

  let latestDeployment: RailwayDeploymentSnapshot["instance"]["latestDeployment"] = null;
  if (data.serviceInstance.latestDeployment !== null) {
    if (!isRecord(data.serviceInstance.latestDeployment)) fail("RAILWAY_RESPONSE_INVALID");
    const id = readString(data.serviceInstance.latestDeployment.id, "RAILWAY_RESPONSE_INVALID");
    const status = readString(data.serviceInstance.latestDeployment.status, "RAILWAY_RESPONSE_INVALID");
    const createdAt = readString(data.serviceInstance.latestDeployment.createdAt, "RAILWAY_RESPONSE_INVALID");
    if (!Number.isFinite(Date.parse(createdAt))) fail("RAILWAY_RESPONSE_INVALID");
    latestDeployment = { id, status, createdAt };
  }

  return {
    project: { id: projectId, name: projectName },
    environment: {
      id: readString(environment.id, "RAILWAY_ENVIRONMENT_NOT_IN_PROJECT"),
      name: readString(environment.name, "RAILWAY_RESPONSE_INVALID"),
    },
    service: { id: serviceId, name: serviceName, projectId: serviceProjectId },
    instance: { id: instanceId, serviceName: instanceServiceName, region, latestDeployment },
  };
}

async function readBoundedBody(response: Response): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > RAILWAY_RESPONSE_LIMIT_BYTES) {
    await response.body?.cancel();
    fail("RAILWAY_RESPONSE_TOO_LARGE");
  }
  if (!response.body) fail("RAILWAY_RESPONSE_INVALID");

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > RAILWAY_RESPONSE_LIMIT_BYTES) {
      await reader.cancel();
      fail("RAILWAY_RESPONSE_TOO_LARGE");
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))));
}

async function fetchRailwaySnapshot(
  accessToken: string,
  identity: { projectId: string; environmentId: string },
  serviceId: string,
  fetchImpl: typeof fetch,
): Promise<RailwayDeploymentSnapshot> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RAILWAY_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(RAILWAY_GRAPHQL_ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        query: RAILWAY_READBACK_QUERY,
        variables: { projectId: identity.projectId, environmentId: identity.environmentId, serviceId },
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      fail(`RAILWAY_HTTP_${response.status}`);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(await readBoundedBody(response)) as unknown;
    } catch (error) {
      if (error instanceof RailwaySourceObservationProducerError) throw error;
      fail("RAILWAY_RESPONSE_INVALID");
    }
    return parseSnapshot(payload, { ...identity, serviceId });
  } catch (error) {
    if (error instanceof RailwaySourceObservationProducerError) throw error;
    fail(controller.signal.aborted ? "RAILWAY_REQUEST_TIMEOUT" : "RAILWAY_REQUEST_FAILED");
  } finally {
    clearTimeout(timeout);
  }
}

function valueForFact(factType: string, snapshot: RailwayDeploymentSnapshot): string | null {
  const deployment = snapshot.instance.latestDeployment;
  switch (factType) {
    case "railway.project.id": return snapshot.project.id;
    case "railway.project.name": return snapshot.project.name;
    case "railway.environment.id": return snapshot.environment.id;
    case "railway.environment.name": return snapshot.environment.name;
    case "railway.service.id": return snapshot.service.id;
    case "railway.service.name": return snapshot.service.name;
    case "railway.service.region": return snapshot.instance.region;
    case "railway.deployment.id": return deployment?.id ?? null;
    case "railway.deployment.status": return deployment?.status ?? null;
    case "railway.deployment.createdAt": return deployment?.createdAt ?? null;
    default: fail("RAILWAY_FACT_CAPABILITY_UNSUPPORTED");
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function deterministicUuid(identity: string): string {
  const bytes = createHash("sha256").update(identity, "utf8").digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createRailwaySourceObservationProducer(options: RailwaySourceObservationProducerOptions): {
  runOnce(): Promise<SourceObservationAcceptanceResultV1>;
} {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof options.accessToken !== "string" || options.accessToken.trim().length < 1) fail("RAILWAY_VIEWER_TOKEN_REQUIRED");
  if (!RAILWAY_ID.test(options.bindingId)) fail("RAILWAY_BINDING_ID_INVALID");

  return {
    async runOnce(): Promise<SourceObservationAcceptanceResultV1> {
      const context = await options.runtime.loadProducerContext(options.bindingId);
      if (!context) fail("RAILWAY_SOURCE_BINDING_NOT_FOUND");
      if (context.connection.provider !== "RAILWAY") fail("RAILWAY_SOURCE_PROVIDER_MISMATCH");
      if (!context.membershipActive || !context.workspaceActive || !context.organizationActive) fail("RAILWAY_SOURCE_AUTHORITY_INACTIVE");
      const identity = parseRailwayIdentity(context.connection.externalIdentity);
      const serviceId = context.resource.externalResourceId;
      if (!RAILWAY_ID.test(serviceId)) fail("RAILWAY_SERVICE_ID_INVALID");
      if (identity.serviceId !== undefined && identity.serviceId !== serviceId) fail("RAILWAY_SERVICE_IDENTITY_MISMATCH");

      const snapshot = await fetchRailwaySnapshot(options.accessToken, identity, serviceId, fetchImpl);
      const capabilities = [...context.factCapabilities].sort((a, b) => a.sourceFactCapabilityId.localeCompare(b.sourceFactCapabilityId));
      if (capabilities.length === 0) fail("RAILWAY_SOURCE_FACT_CAPABILITIES_REQUIRED");
      const facts: ObservationFactV1[] = capabilities.map(capability => ({
        sourceFactCapabilityId: capability.sourceFactCapabilityId,
        factType: capability.factType,
        value: valueForFact(capability.factType, snapshot),
      }));

      const observedAt = new Date((options.now ?? Date.now)()).toISOString();
      const contentDigest = sourceObservationFactsDigestV1(facts);
      const sourceRevision = sha256(JSON.stringify(snapshot));
      const observationId = deterministicUuid(`${options.bindingId}\n${sourceRevision}\n${observedAt}`);
      const evidenceId = deterministicUuid(`${observationId}\nevidence`);
      const observation: ObservationV1 = {
        version: 1,
        observationId,
        bindingId: context.binding.bindingId,
        realitySourceId: context.realitySource.realitySourceId,
        observedAt,
        evidence: { id: evidenceId, payloadDigest: contentDigest, observedAt, sourceRef: context.realitySource.realitySourceId },
        facts,
      };
      return options.runtime.acceptObservation({
        workspaceId: context.workspaceId,
        bindingId: context.binding.bindingId,
        producerIdentity: context.producerIdentity,
        policyRevision: context.policyRevision,
        sourceRevision,
        contentDigest,
        informationPolicyRevision: context.informationPolicyRevision,
        observation,
      });
    },
  };
}
