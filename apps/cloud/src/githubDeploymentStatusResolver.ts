import { TRUSTED_GITHUB_REPOSITORY } from "./githubActionsDeploymentCustodyProducer.js";

export const GITHUB_DEPLOYMENT_STATUS_READ_TOKEN_ENV = "PLANLOOP_GITHUB_DEPLOYMENT_READ_TOKEN" as const;
export const GITHUB_DEPLOYMENT_STATUS_CREATOR_ID_ENV = "PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_DEPLOYMENT_CREATOR_ID" as const;

const GITHUB_API_URL = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const MAX_RESPONSE_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 5_000;

type GitHubFetch = (input: string, init?: RequestInit) => Promise<Response>;

interface GitHubDeploymentResponse {
  id?: unknown;
  sha?: unknown;
  ref?: unknown;
  environment?: unknown;
  payload?: unknown;
  creator?: { id?: unknown } | null;
}

interface GitHubDeploymentStatusResponse {
  id?: unknown;
  state?: unknown;
  environment?: unknown;
  creator?: { id?: unknown } | null;
  deployment_url?: unknown;
}

export interface GitHubDeploymentStatusEvidence {
  deploymentId: string;
  deploymentStatusId: string;
}

export interface GitHubDeploymentStatusResolver {
  verify(input: GitHubDeploymentStatusEvidence & {
    sourceCommit: string;
    ref: string;
    environment: "production" | "staging";
    environmentId: string;
    serviceId: string;
  }): Promise<void>;
}

export class GitHubDeploymentStatusResolutionError extends Error {
  constructor(readonly kind: "UNAVAILABLE" | "MISMATCH" | "TARGET_MISMATCH", message: string) {
    super(message);
    this.name = "GitHubDeploymentStatusResolutionError";
  }
}

function isCanonicalGitHubId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,15}$/.test(value);
}

function apiId(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && isCanonicalGitHubId(value)) return value;
  return null;
}

async function readBoundedResponseText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("GitHub deployment status response is empty");

  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("GitHub deployment status response exceeds its size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/**
 * Reads a GitHub deployment and its status from the fixed PlanLoop repository.
 * The caller's IDs are lookup keys only; the returned objects are independently
 * checked before they can authorize a custody write.
 */
export class GitHubApiDeploymentStatusResolver implements GitHubDeploymentStatusResolver {
  constructor(
    private readonly readToken: string,
    private readonly trustedCreatorId: string,
    private readonly fetchImpl: GitHubFetch = fetch,
  ) {
    if (
      readToken.length === 0
      || readToken.length > 8_192
      || /\s/.test(readToken)
      || !isCanonicalGitHubId(trustedCreatorId)
    ) {
      throw new Error("PlanLoop GitHub deployment read configuration is invalid");
    }
  }

  async verify(input: GitHubDeploymentStatusEvidence & {
    sourceCommit: string;
    ref: string;
    environment: "production" | "staging";
    environmentId: string;
    serviceId: string;
  }): Promise<void> {
    if (
      !isCanonicalGitHubId(input.deploymentId)
      || !isCanonicalGitHubId(input.deploymentStatusId)
      || !/^[a-f0-9]{40}$/i.test(input.sourceCommit)
      || !input.ref.startsWith("refs/heads/")
    ) {
      throw new GitHubDeploymentStatusResolutionError("MISMATCH", "GitHub deployment status lookup identity is invalid");
    }

    const deploymentPath = `/repos/${TRUSTED_GITHUB_REPOSITORY}/deployments/${input.deploymentId}`;
    const expectedBranch = input.ref.slice("refs/heads/".length);
    const deploymentUrl = `${GITHUB_API_URL}${deploymentPath}`;
    let deployment: GitHubDeploymentResponse;
    let statuses: unknown;
    try {
      [deployment, statuses] = await Promise.all([
        this.getJson<GitHubDeploymentResponse>(deploymentUrl),
        this.getJson<unknown>(`${deploymentUrl}/statuses?sort=created&direction=desc&per_page=1`),
      ]);
    } catch {
      throw new GitHubDeploymentStatusResolutionError("UNAVAILABLE", "GitHub deployment status evidence could not be read");
    }

    if (!Array.isArray(statuses) || statuses.length !== 1 || !statuses[0] || typeof statuses[0] !== "object") {
      throw new GitHubDeploymentStatusResolutionError("UNAVAILABLE", "GitHub returned no current deployment status");
    }
    const status = statuses[0] as GitHubDeploymentStatusResponse;
    const deploymentPayload = deployment.payload && typeof deployment.payload === "object" && !Array.isArray(deployment.payload)
      ? deployment.payload as Record<string, unknown>
      : {};
    const deploymentId = apiId(deployment.id);
    const deploymentCreatorId = apiId(deployment.creator?.id);
    const statusId = apiId(status.id);
    const creatorId = apiId(status.creator?.id);
    const normalizedCommit = input.sourceCommit.toLowerCase();
    const returnedCommit = typeof deployment.sha === "string" ? deployment.sha.toLowerCase() : "";
    if (
      deploymentId !== input.deploymentId
      || deploymentCreatorId !== this.trustedCreatorId
      || returnedCommit !== normalizedCommit
      || deployment.ref !== expectedBranch
      || deployment.environment !== input.environment
      || statusId !== input.deploymentStatusId
      || status.state !== "success"
      || status.environment !== input.environment
      || creatorId !== this.trustedCreatorId
      || status.deployment_url !== deploymentUrl
    ) {
      throw new GitHubDeploymentStatusResolutionError("MISMATCH", "GitHub deployment status does not match the trusted successful deployment");
    }
    if (deploymentPayload.environmentId !== input.environmentId || deploymentPayload.serviceId !== input.serviceId) {
      throw new GitHubDeploymentStatusResolutionError("TARGET_MISMATCH", "GitHub deployment payload is not bound to the selected Railway service and environment");
    }
  }

  private async getJson<T>(url: string): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(url, {
        method: "GET",
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.readToken}`,
          "User-Agent": "PlanLoop-Cloud-Capability-Custody",
          "X-GitHub-Api-Version": GITHUB_API_VERSION,
        },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("GitHub deployment status lookup failed");
      const contentLength = response.headers.get("content-length");
      if (contentLength && Number(contentLength) > MAX_RESPONSE_BYTES) {
        throw new Error("GitHub deployment status response exceeds its size limit");
      }
      return JSON.parse(await readBoundedResponseText(response)) as T;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export function githubDeploymentStatusResolverFromEnvironment(
  env: Record<string, string | undefined>,
  fetchImpl?: GitHubFetch,
): GitHubDeploymentStatusResolver | undefined {
  const readToken = env[GITHUB_DEPLOYMENT_STATUS_READ_TOKEN_ENV]?.trim();
  const creatorId = env[GITHUB_DEPLOYMENT_STATUS_CREATOR_ID_ENV]?.trim();
  if (!readToken && !creatorId) return undefined;
  if (!readToken || !creatorId || !isCanonicalGitHubId(creatorId)) return undefined;
  return new GitHubApiDeploymentStatusResolver(readToken, creatorId, fetchImpl);
}
