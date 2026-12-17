import {
  createDeploymentIdentityV1,
  type DeploymentIdentityV1,
  type DeploymentTargetBindingV1,
} from "@planloop/shared-contracts";

const RAILWAY_GRAPHQL_URL = "https://backboard.railway.com/graphql/v2";
const MAX_RESPONSE_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 5_000;
const SHA1 = /^[a-f0-9]{40}$/u;
const SHA256_IMAGE = /^sha256:[a-f0-9]{64}$/u;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class RailwayDeploymentIdentityResolutionError extends Error {
  constructor(readonly reason: "UNAVAILABLE" | "MISMATCH" | "INVALID" | "TARGET_NOT_CURRENT") {
    super("Railway deployment identity could not be proven");
    this.name = "RailwayDeploymentIdentityResolutionError";
  }
}

export interface RailwayDeploymentIdentityResolution {
  identity: DeploymentIdentityV1;
  imageDigest: string | null;
}

export interface CurrentDeploymentIdentityLookup {
  (input: {
    binding: DeploymentTargetBindingV1;
    commitSha: string;
    branch: string;
    sourceTree: string;
  }): Promise<DeploymentIdentityV1 | null>;
}

interface RailwayDeploymentNode {
  id?: unknown;
  status?: unknown;
  createdAt?: unknown;
  serviceId?: unknown;
  environmentId?: unknown;
  meta?: unknown;
}

interface RailwayServiceInstance {
  serviceName?: unknown;
  latestDeployment?: { id?: unknown; status?: unknown; createdAt?: unknown } | null;
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new RailwayDeploymentIdentityResolutionError("INVALID");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new RailwayDeploymentIdentityResolutionError("INVALID");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new RailwayDeploymentIdentityResolutionError("INVALID");
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * Reads deployments through Railway's service-filtered public API. The token is
 * supplied per request by the protected GitHub environment and is never kept
 * on the Cloud service or written to evidence.
 */
export class RailwayApiDeploymentIdentityResolver {
  constructor(private readonly fetchImpl: Fetch = fetch) {}

  async resolve(input: {
    binding: DeploymentTargetBindingV1;
    commitSha: string;
    branch: string;
    sourceTree: string;
    railwayApiToken: string;
  }): Promise<RailwayDeploymentIdentityResolution | null> {
    if (!SHA1.test(input.commitSha) || !SHA1.test(input.sourceTree)
      || input.branch !== input.binding.branch
      || input.railwayApiToken.trim().length === 0
      || input.railwayApiToken.length > 8_192
      || /[\r\n\s]/u.test(input.railwayApiToken)) {
      throw new RailwayDeploymentIdentityResolutionError("INVALID");
    }
    const query = `query PlanLoopDeploymentCustodyLiveDeployment($serviceId: String!, $environmentId: String!, $input: DeploymentListInput!, $first: Int!) {
      serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
        serviceName
        latestDeployment { id status createdAt }
      }
      deployments(input: $input, first: $first) {
        edges { node { id status createdAt serviceId environmentId meta } }
      }
    }`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(RAILWAY_GRAPHQL_URL, {
          method: "POST",
          redirect: "error",
          headers: {
            "Project-Access-Token": input.railwayApiToken,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            query,
            variables: {
              serviceId: input.binding.serviceId,
              environmentId: input.binding.environmentId,
              input: {
                projectId: input.binding.projectId,
                environmentId: input.binding.environmentId,
                serviceId: input.binding.serviceId,
              },
              first: 50,
            },
          }),
          signal: controller.signal,
        });
      } catch {
        throw new RailwayDeploymentIdentityResolutionError("UNAVAILABLE");
      }
      if (!response.ok) throw new RailwayDeploymentIdentityResolutionError("UNAVAILABLE");
      const payload = record(await readBoundedJson(response));
      if (!payload || Array.isArray(payload.errors)) throw new RailwayDeploymentIdentityResolutionError("UNAVAILABLE");
      const data = record(payload.data);
      const serviceInstance = record(data?.serviceInstance) as RailwayServiceInstance | null;
      const active = record(serviceInstance?.latestDeployment);
      if (!serviceInstance || serviceInstance.serviceName !== input.binding.serviceName || !active) return null;
      const activeId = typeof active.id === "string" ? active.id.toLowerCase() : "";
      const activeStatus = typeof active.status === "string" ? active.status : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(activeId)) {
        throw new RailwayDeploymentIdentityResolutionError("INVALID");
      }
      if (activeStatus !== "SUCCESS") return null;
      const deployments = record(data?.deployments);
      const edges = deployments?.edges;
      if (!Array.isArray(edges) || edges.length === 0) throw new RailwayDeploymentIdentityResolutionError("UNAVAILABLE");
      const nodes = edges.map(edge => record(record(edge)?.node)).filter((value): value is Record<string, unknown> => value !== null)
        .sort((left, right) => Date.parse(String(right.createdAt ?? "")) - Date.parse(String(left.createdAt ?? "")));
      const latest = nodes.find(node => typeof node.id === "string" && node.id.toLowerCase() === activeId) as RailwayDeploymentNode | undefined;
      if (!latest) throw new RailwayDeploymentIdentityResolutionError("UNAVAILABLE");
      const meta = record(latest.meta);
      const deploymentId = typeof latest.id === "string" ? latest.id.toLowerCase() : "";
      const status = typeof latest.status === "string" ? latest.status : "";
      const serviceId = typeof latest.serviceId === "string" ? latest.serviceId.toLowerCase() : "";
      const environmentId = typeof latest.environmentId === "string" ? latest.environmentId.toLowerCase() : "";
      const commitSha = typeof meta?.commitHash === "string" ? meta.commitHash.toLowerCase() : "";
      const branch = typeof meta?.branch === "string" ? meta.branch : "";
      if (serviceId !== input.binding.serviceId.toLowerCase() || environmentId !== input.binding.environmentId.toLowerCase()
        || deploymentId !== activeId) throw new RailwayDeploymentIdentityResolutionError("MISMATCH");
      if (!SHA1.test(commitSha) || !branch) throw new RailwayDeploymentIdentityResolutionError("MISMATCH");
      if (status !== "SUCCESS" || commitSha !== input.commitSha || branch !== input.branch) return null;
      const identity = createDeploymentIdentityV1({
        ...input.binding,
        deploymentId,
        commitSha,
        sourceTree: input.sourceTree,
      }, input.binding);
      const reportedImage = typeof meta?.image === "string" ? meta.image : "";
      return {
        identity,
        imageDigest: SHA256_IMAGE.test(reportedImage) ? reportedImage : null,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
