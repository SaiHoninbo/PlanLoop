import {
  TRUSTED_GITHUB_REPOSITORY,
  type GitHubCommitTreeResolver,
  type GitHubCommitTreeResolutionDiagnosticCode,
} from "./githubActionsDeploymentCustodyProducer.js";

export const GITHUB_COMMIT_TREE_READ_TOKEN_ENV = "PLANLOOP_GITHUB_READ_TOKEN" as const;
const GITHUB_API_URL = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const MAX_RESPONSE_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 5_000;

type GitHubFetch = (input: string, init?: RequestInit) => Promise<Response>;

interface GitHubCommitResponse {
  sha?: unknown;
  tree?: { sha?: unknown };
}

export class GitHubCommitTreeResolutionError extends Error {
  constructor(
    readonly diagnosticCode: GitHubCommitTreeResolutionDiagnosticCode,
    readonly upstreamStatus?: number,
  ) {
    super("GitHub commit tree resolution failed");
    this.name = "GitHubCommitTreeResolutionError";
  }
}

function responseInvalid(): GitHubCommitTreeResolutionError {
  return new GitHubCommitTreeResolutionError("GITHUB_RESPONSE_INVALID");
}

async function readBoundedResponseText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw responseInvalid();

  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw responseInvalid();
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
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw responseInvalid();
  }
}

/**
 * Resolves only commits in the fixed PlanLoop repository. The supplied token
 * is a separate GitHub API read credential; GitHub Actions OIDC is never used
 * for this request. Callers must provide a repository-scoped read-only token.
 */
export class GitHubApiCommitTreeResolver implements GitHubCommitTreeResolver {
  constructor(
    private readonly readToken: string,
    private readonly fetchImpl: GitHubFetch = fetch,
  ) {
    if (
      readToken.length === 0
      || readToken.length > 8_192
      || /\s/.test(readToken)
      || /[\r\n]/.test(readToken)
    ) {
      throw new Error("PlanLoop GitHub read token is invalid");
    }
  }

  async resolve(commitSha: string): Promise<{ commitSha: string; treeSha: string }> {
    const normalizedCommitSha = typeof commitSha === "string" ? commitSha.toLowerCase() : "";
    if (!/^[a-f0-9]{40}$/.test(normalizedCommitSha)) {
      throw new GitHubCommitTreeResolutionError("GITHUB_IDENTITY_MISMATCH");
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(
          `${GITHUB_API_URL}/repos/${TRUSTED_GITHUB_REPOSITORY}/git/commits/${normalizedCommitSha}`,
          {
            method: "GET",
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: `Bearer ${this.readToken}`,
              "User-Agent": "PlanLoop-Cloud-Capability-Custody",
              "X-GitHub-Api-Version": GITHUB_API_VERSION,
            },
            signal: controller.signal,
          },
        );
      } catch {
        throw new GitHubCommitTreeResolutionError("GITHUB_NETWORK_FAILED");
      }
      if (!response.ok) {
        const diagnosticCode = response.status === 401 || response.status === 403
          ? "GITHUB_AUTH_FAILED"
          : response.status === 404
            ? "GITHUB_NOT_FOUND"
            : "GITHUB_HTTP_FAILED";
        throw new GitHubCommitTreeResolutionError(diagnosticCode, response.status);
      }

      const contentLength = response.headers.get("content-length");
      if (contentLength && Number(contentLength) > MAX_RESPONSE_BYTES) {
        throw responseInvalid();
      }
      let body: string;
      try {
        body = await readBoundedResponseText(response);
      } catch (error) {
        if (error instanceof GitHubCommitTreeResolutionError) throw error;
        throw new GitHubCommitTreeResolutionError("GITHUB_NETWORK_FAILED");
      }

      let payload: GitHubCommitResponse;
      try {
        payload = JSON.parse(body) as GitHubCommitResponse;
      } catch {
        throw responseInvalid();
      }

      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw responseInvalid();
      }
      const resolvedCommitSha = typeof payload.sha === "string" ? payload.sha.toLowerCase() : "";
      if (!resolvedCommitSha) throw responseInvalid();
      if (resolvedCommitSha !== normalizedCommitSha) {
        throw new GitHubCommitTreeResolutionError("GITHUB_IDENTITY_MISMATCH");
      }
      const treeSha = typeof payload.tree?.sha === "string" ? payload.tree.sha.toLowerCase() : "";
      if (!/^[a-f0-9]{40}$/.test(treeSha)) {
        throw responseInvalid();
      }

      return { commitSha: resolvedCommitSha, treeSha };
    } finally {
      clearTimeout(timeout);
    }
  }
}

/**
 * Production wiring remains fail-closed when no separately authorized GitHub
 * read token is configured. This factory never logs or returns the token.
 */
export function githubCommitTreeResolverFromEnvironment(
  env: Record<string, string | undefined>,
  fetchImpl?: GitHubFetch,
): GitHubCommitTreeResolver | undefined {
  const readToken = env[GITHUB_COMMIT_TREE_READ_TOKEN_ENV]?.trim();
  if (!readToken) return undefined;
  return new GitHubApiCommitTreeResolver(readToken, fetchImpl);
}
