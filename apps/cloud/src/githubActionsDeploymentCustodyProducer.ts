import { createHash } from "node:crypto";
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import {
  parseRuntimeDeploymentIdentityV1,
  type DeploymentCustodyRecord,
  type RuntimeDeploymentIdentityV1,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { DeploymentCustodyStore, RecordDeploymentCustodyInput } from "./deploymentCustodyService.js";
import type { GitHubDeploymentStatusEvidence, GitHubDeploymentStatusResolver } from "./githubDeploymentStatusResolver.js";
import { PLANLOOP_CLOUD_RUNTIME_ID, PLANLOOP_CLOUD_STAGING_BRANCH, PLANLOOP_CLOUD_STAGING_SERVICE_NAME } from "./runtimeDeploymentIdentity.js";

export const GITHUB_ACTIONS_OIDC_ISSUER = "https://token.actions.githubusercontent.com" as const;
export const GITHUB_ACTIONS_OIDC_JWKS_URI = "https://token.actions.githubusercontent.com/.well-known/jwks" as const;

const TRUST_CONFIG_ENV = {
  audience: "PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE",
  workflowRef: "PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_WORKFLOW_REF",
  environment: "PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_ENVIRONMENT",
  organizationId: "PLANLOOP_DEPLOYMENT_CUSTODY_ORGANIZATION_ID",
  railwayProjectId: "PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_PROJECT_ID",
  railwayEnvironmentId: "PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_ENVIRONMENT_ID",
  railwayServiceId: "PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_SERVICE_ID",
} as const;

export const TRUSTED_GITHUB_REPOSITORY = "SaiHoninbo/PlanLoop" as const;
// This repository was created after GitHub's immutable OIDC subject rollout.
// Pin its stable owner/repository IDs so a renamed or transferred repository
// cannot inherit this deployment trust by name alone.
const TRUSTED_GITHUB_OWNER_ID = "240328136" as const;
const TRUSTED_GITHUB_REPOSITORY_ID = "1302331945" as const;
const TRUSTED_PRODUCTION_GITHUB_REF = "refs/heads/main" as const;
const TRUSTED_STAGING_GITHUB_REF = `refs/heads/${PLANLOOP_CLOUD_STAGING_BRANCH}` as const;

export interface GitHubActionsDeploymentCustodyTrust {
  audience: string;
  repository: string;
  ref: string;
  workflowRef: string;
  environment: "production" | "staging";
  organizationId: string;
  railwayProjectId: string;
  railwayEnvironmentId: string;
  railwayServiceId: string;
}

export interface DeploymentCustodyJwksResolver {
  resolve(jwksUri: string, kid?: string): Promise<readonly JWK[]>;
}

export interface GitHubCommitTreeResolver {
  resolve(commitSha: string): Promise<{ commitSha: string; treeSha: string }>;
}

export type GitHubCommitTreeResolutionDiagnosticCode =
  | "GITHUB_AUTH_FAILED"
  | "GITHUB_NOT_FOUND"
  | "GITHUB_HTTP_FAILED"
  | "GITHUB_NETWORK_FAILED"
  | "GITHUB_RESPONSE_INVALID"
  | "GITHUB_IDENTITY_MISMATCH";

export type DeploymentCustodySourceTreeDiagnosticCode =
  | "TOKEN_NOT_CONFIGURED"
  | GitHubCommitTreeResolutionDiagnosticCode
  | "GITHUB_LOOKUP_FAILED";

export class DeploymentCustodySourceTreeFailure extends CloudDomainError {
  readonly upstreamStatus: number | undefined;

  constructor(
    readonly diagnosticCode: DeploymentCustodySourceTreeDiagnosticCode,
    upstreamStatus?: number,
  ) {
    super("DEPLOYMENT_CUSTODY_SOURCE_TREE_UNPROVEN", "the verified GitHub commit tree is unavailable", 503);
    this.name = "DeploymentCustodySourceTreeFailure";
    this.upstreamStatus = Number.isInteger(upstreamStatus) && upstreamStatus! >= 100 && upstreamStatus! <= 599
      ? upstreamStatus
      : undefined;
  }
}

export interface DeploymentCustodyProducer {
  recordFromOidcToken(token: string, evidence?: GitHubDeploymentStatusEvidence): Promise<DeploymentCustodyRecord>;
}

export function githubActionsDeploymentCustodyTrustFromEnvironment(
  env: Record<string, string | undefined>,
): GitHubActionsDeploymentCustodyTrust | null {
  const configured = Object.fromEntries(Object.entries(TRUST_CONFIG_ENV).map(([key, envName]) => [key, env[envName]?.trim() ?? ""]));
  const environment = configured.environment;
  const configuredStagingRef = env.PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_REF?.trim() ?? "";
  const ref = environment === "production"
    ? TRUSTED_PRODUCTION_GITHUB_REF
    : environment === "staging"
      ? configuredStagingRef
      : "";
  const values = {
    ...configured,
    repository: TRUSTED_GITHUB_REPOSITORY,
    ref,
  };
  if (Object.values(configured).every(value => value.length === 0)) return null;
  if (Object.values(configured).some(value => value.length === 0)) return null;

  const trust = values as unknown as GitHubActionsDeploymentCustodyTrust;
  if (
    trust.audience.length > 256
    || trust.repository.length > 200
    || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trust.repository)
    || !trust.ref.startsWith("refs/heads/")
    || trust.ref.length > 256
    || !trust.workflowRef.startsWith(`${trust.repository}/.github/workflows/`)
    || !trust.workflowRef.endsWith(`@${trust.ref}`)
    || trust.workflowRef.length > 512
    || !["production", "staging"].includes(trust.environment)
    || (trust.environment === "staging" && trust.ref !== TRUSTED_STAGING_GITHUB_REF)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(trust.organizationId)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(trust.railwayProjectId)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(trust.railwayEnvironmentId)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(trust.railwayServiceId)
  ) {
    return null;
  }
  return trust;
}

function reject(code: string, message: string, status = 401): CloudDomainError {
  return new CloudDomainError(code, message, status);
}

const GITHUB_COMMIT_TREE_DIAGNOSTIC_CODES: readonly GitHubCommitTreeResolutionDiagnosticCode[] = [
  "GITHUB_AUTH_FAILED",
  "GITHUB_NOT_FOUND",
  "GITHUB_HTTP_FAILED",
  "GITHUB_NETWORK_FAILED",
  "GITHUB_RESPONSE_INVALID",
  "GITHUB_IDENTITY_MISMATCH",
];

function sourceTreeFailureFromResolverError(error: unknown): DeploymentCustodySourceTreeFailure {
  if (!error || typeof error !== "object") return new DeploymentCustodySourceTreeFailure("GITHUB_LOOKUP_FAILED");
  const diagnostic = error as { name?: unknown; diagnosticCode?: unknown; upstreamStatus?: unknown };
  if (
    diagnostic.name !== "GitHubCommitTreeResolutionError"
    || typeof diagnostic.diagnosticCode !== "string"
    || !GITHUB_COMMIT_TREE_DIAGNOSTIC_CODES.includes(diagnostic.diagnosticCode as GitHubCommitTreeResolutionDiagnosticCode)
  ) {
    return new DeploymentCustodySourceTreeFailure("GITHUB_LOOKUP_FAILED");
  }
  return new DeploymentCustodySourceTreeFailure(
    diagnostic.diagnosticCode as GitHubCommitTreeResolutionDiagnosticCode,
    typeof diagnostic.upstreamStatus === "number" ? diagnostic.upstreamStatus : undefined,
  );
}

function boundedClaimText(value: unknown, maxLength: number): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength ? value : null;
}

function positiveRunNumber(value: unknown): string | null {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== "string" || !/^[1-9][0-9]{0,19}$/.test(text)) return null;
  return text;
}

function deploymentCustodyIdempotencyKey(input: {
  repository: string;
  workflowRef: string;
  environment: string;
  runId: string;
  runAttempt: string;
  deploymentId: string;
  githubDeploymentEvidence: GitHubDeploymentStatusEvidence | null;
  sourceCommit: string;
}): string {
  const digest = createHash("sha256").update(JSON.stringify({ schemaVersion: 1, ...input })).digest("hex");
  return `github-actions-oidc-v1:${digest}`;
}

/**
 * Records only evidence from a signature-verified GitHub Actions OIDC token,
 * a current matching Cloud runtime deployment, and a configured trusted
 * source-tree resolver. Production additionally requires independently
 * read-back GitHub deployment status evidence. Staging binds the signed push
 * directly to the live Railway runtime identity, because Railway does not
 * publish GitHub deployment records for this service. Build artifacts, image
 * digests, diffs, and manifests stay absent until authoritative producers for
 * those values are connected.
 */
export class GitHubActionsDeploymentCustodyProducer implements DeploymentCustodyProducer {
  constructor(private readonly options: {
    trust: GitHubActionsDeploymentCustodyTrust;
    keyResolver: DeploymentCustodyJwksResolver;
    sourceTreeResolver?: GitHubCommitTreeResolver;
    deploymentStatusResolver?: GitHubDeploymentStatusResolver;
    runtimeDeploymentIdentity: unknown;
    custodyStore: DeploymentCustodyStore;
    now?: () => number;
  }) {}

  async recordFromOidcToken(token: string, evidence?: GitHubDeploymentStatusEvidence): Promise<DeploymentCustodyRecord> {
    if (typeof token !== "string" || token.length === 0 || token.length > 16_384) {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "a bounded GitHub Actions OIDC token is required");
    }

    let header: ReturnType<typeof decodeProtectedHeader>;
    try {
      header = decodeProtectedHeader(token);
    } catch {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment identity token is invalid");
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string" || header.kid.length === 0 || header.kid.length > 256) {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment identity token uses an unsupported signing key");
    }

    let keys: readonly JWK[];
    try {
      keys = await this.options.keyResolver.resolve(GITHUB_ACTIONS_OIDC_JWKS_URI, header.kid);
    } catch {
      throw reject("DEPLOYMENT_CUSTODY_VERIFIER_UNAVAILABLE", "the GitHub Actions signing keys are unavailable", 503);
    }
    const matchingKeys = keys.filter(key =>
      key.kid === header.kid
      && key.kty === "RSA"
      && (key.use === undefined || key.use === "sig")
      && (key.alg === undefined || key.alg === "RS256")
      && (key.key_ops === undefined || key.key_ops.includes("verify")),
    );
    if (matchingKeys.length !== 1) {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment token signing key is not uniquely trusted");
    }

    let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"];
    try {
      const key = await importJWK(matchingKeys[0], "RS256");
      const verified = await jwtVerify(token, key, {
        algorithms: ["RS256"],
        issuer: GITHUB_ACTIONS_OIDC_ISSUER,
        audience: this.options.trust.audience,
        maxTokenAge: 300,
        currentDate: new Date((this.options.now ?? Date.now)()),
      });
      payload = verified.payload;
    } catch {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment token signature or standard claims are invalid");
    }

    const expectedSubject = `repo:SaiHoninbo@${TRUSTED_GITHUB_OWNER_ID}/PlanLoop@${TRUSTED_GITHUB_REPOSITORY_ID}:environment:${this.options.trust.environment}`;
    const runId = positiveRunNumber(payload.run_id);
    const runAttempt = positiveRunNumber(payload.run_attempt);
    const sourceCommit = boundedClaimText(payload.sha, 64)?.toLowerCase() ?? null;
    if (
      boundedClaimText(payload.sub, 512) !== expectedSubject
      || boundedClaimText(payload.repository, 200) !== this.options.trust.repository
      || boundedClaimText(payload.repository_id, 32) !== TRUSTED_GITHUB_REPOSITORY_ID
      || boundedClaimText(payload.repository_owner_id, 32) !== TRUSTED_GITHUB_OWNER_ID
      || boundedClaimText(payload.ref, 256) !== this.options.trust.ref
      || boundedClaimText(payload.workflow_ref, 512) !== this.options.trust.workflowRef
      || boundedClaimText(payload.environment, 128) !== this.options.trust.environment
      // Staging uses a push workflow and binds it to the current Railway
      // runtime identity. Production uses deployment_status and independently
      // reads the successful GitHub deployment status below.
      || boundedClaimText(payload.event_name, 128) !== (this.options.trust.environment === "staging" ? "push" : "deployment_status")
      || !sourceCommit
      || !/^[a-f0-9]{40}$/.test(sourceCommit)
      || !runId
      || !runAttempt
      || !boundedClaimText(payload.jti, 512)
      || typeof payload.iat !== "number"
      || typeof payload.exp !== "number"
    ) {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the verified token does not match the configured post-deployment workflow");
    }

    let runtime: ReturnType<typeof parseRuntimeDeploymentIdentityV1>;
    try {
      runtime = parseRuntimeDeploymentIdentityV1(this.options.runtimeDeploymentIdentity);
    } catch {
      throw reject("DEPLOYMENT_CUSTODY_RUNTIME_IDENTITY_UNPROVEN", "the Cloud runtime deployment identity is not proven", 409);
    }
    const identity = runtime.identity;
    const branch = this.options.trust.ref.slice("refs/heads/".length);
    const expectedServiceName = this.options.trust.environment === "staging"
      ? PLANLOOP_CLOUD_STAGING_SERVICE_NAME
      : PLANLOOP_CLOUD_RUNTIME_ID;
    if (
      runtime.status !== "PROVEN"
      || !identity
      || identity.providerId !== "RAILWAY"
      || identity.projectId !== this.options.trust.railwayProjectId
      || identity.projectName !== "PlanLoop-Cloud"
      || identity.environmentId !== this.options.trust.railwayEnvironmentId
      || identity.environmentName !== this.options.trust.environment
      || identity.serviceId !== this.options.trust.railwayServiceId
      || identity.serviceName !== expectedServiceName
      || identity.branch !== branch
      || identity.commitSha.toLowerCase() !== sourceCommit
      || !identity.deploymentId
    ) {
      throw reject("DEPLOYMENT_CUSTODY_RUNTIME_IDENTITY_MISMATCH", "the running Cloud deployment does not match the verified GitHub Actions job", 409);
    }

    if (this.options.trust.environment === "production") {
      try {
        if (!evidence || !this.options.deploymentStatusResolver) throw new Error("trusted GitHub deployment status resolver is not configured");
        await this.options.deploymentStatusResolver.verify({
          ...evidence,
          sourceCommit,
          ref: this.options.trust.ref,
          environment: this.options.trust.environment,
        });
      } catch (error) {
        if (error && typeof error === "object" && (error as { kind?: unknown }).kind === "MISMATCH") {
          throw reject("DEPLOYMENT_CUSTODY_GITHUB_STATUS_MISMATCH", "the GitHub deployment status does not match the running Cloud deployment", 409);
        }
        throw reject("DEPLOYMENT_CUSTODY_GITHUB_STATUS_UNPROVEN", "the trusted GitHub deployment status is unavailable", 503);
      }
    } else if (evidence) {
      throw reject("DEPLOYMENT_CUSTODY_GITHUB_STATUS_UNEXPECTED", "staging deployment status is derived from the verified live Railway runtime", 400);
    }

    let sourceTree: string;
    if (!this.options.sourceTreeResolver) {
      throw new DeploymentCustodySourceTreeFailure("TOKEN_NOT_CONFIGURED");
    }
    try {
      const resolvedSource = await this.options.sourceTreeResolver.resolve(sourceCommit);
      if (
        !resolvedSource
        || typeof resolvedSource !== "object"
        || typeof resolvedSource.commitSha !== "string"
        || typeof resolvedSource.treeSha !== "string"
      ) {
        throw new DeploymentCustodySourceTreeFailure("GITHUB_RESPONSE_INVALID");
      }
      if (resolvedSource.commitSha.toLowerCase() !== sourceCommit) {
        throw new DeploymentCustodySourceTreeFailure("GITHUB_IDENTITY_MISMATCH");
      }
      sourceTree = resolvedSource.treeSha.toLowerCase();
      if (!/^[a-f0-9]{40}$/.test(sourceTree)) {
        throw new DeploymentCustodySourceTreeFailure("GITHUB_RESPONSE_INVALID");
      }
    } catch (error) {
      if (error instanceof DeploymentCustodySourceTreeFailure) throw error;
      throw sourceTreeFailureFromResolverError(error);
    }

    const input: RecordDeploymentCustodyInput = {
      organizationId: this.options.trust.organizationId,
      idempotencyKey: deploymentCustodyIdempotencyKey({
        repository: this.options.trust.repository,
        workflowRef: this.options.trust.workflowRef,
        environment: this.options.trust.environment,
        runId,
        runAttempt,
        deploymentId: identity.deploymentId,
        githubDeploymentEvidence: evidence ?? null,
        sourceCommit,
      }),
      deploymentId: identity.deploymentId,
      environment: identity.environmentName,
      service: identity.serviceName,
      sourceCommit,
      sourceTree,
      sourceDiffDigest: null,
      buildContextDigest: null,
      imageDigest: null,
      runtimeManifestDigest: null,
    };
    return this.options.custodyStore.record(input);
  }
}
