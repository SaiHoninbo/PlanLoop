import {
  TRUSTED_GITHUB_REPOSITORY,
  type GitHubCommitTreeResolver,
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

async function readBoundedResponseText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("GitHub commit tree response is empty");

  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("GitHub commit tree response exceeds its size limit");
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
    throw new Error("GitHub commit tree response is not valid UTF-8");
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
      throw new Error("GitHub commit tree lookup requires a full commit SHA");
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(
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
      if (!response.ok) throw new Error("GitHub commit tree lookup failed");

      const contentLength = response.headers.get("content-length");
      if (contentLength && Number(contentLength) > MAX_RESPONSE_BYTES) {
        throw new Error("GitHub commit tree response exceeds its size limit");
      }
      const body = await readBoundedResponseText(response);

      let payload: GitHubCommitResponse;
      try {
        payload = JSON.parse(body) as GitHubCommitResponse;
      } catch {
        throw new Error("GitHub commit tree response is invalid");
      }

      const resolvedCommitSha = typeof payload.sha === "string" ? payload.sha.toLowerCase() : "";
      const treeSha = typeof payload.tree?.sha === "string" ? payload.tree.sha.toLowerCase() : "";
      if (
        resolvedCommitSha !== normalizedCommitSha
        || !/^[a-f0-9]{40}$/.test(treeSha)
      ) {
        throw new Error("GitHub commit tree response does not match the requested commit");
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
