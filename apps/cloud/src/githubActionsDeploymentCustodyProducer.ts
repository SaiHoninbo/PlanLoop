import { createHash } from "node:crypto";
import { decodeJwt, decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import {
  createDeploymentTargetBindingsV1,
  type DeploymentCustodyRecord,
  type DeploymentCustodyTrustEvidenceV1,
  type DeploymentTargetBindingV1,
  type DeploymentTargetBindingsV1,
  type DeploymentTargetV1,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { DeploymentCustodyStore, RecordDeploymentCustodyInput } from "./deploymentCustodyService.js";
import type { GitHubDeploymentStatusEvidence, GitHubDeploymentStatusResolver } from "./githubDeploymentStatusResolver.js";
import type { RailwayDeploymentIdentityResolution } from "./railwayDeploymentIdentityResolver.js";

export const GITHUB_ACTIONS_OIDC_ISSUER = "https://token.actions.githubusercontent.com" as const;
export const GITHUB_ACTIONS_OIDC_JWKS_URI = "https://token.actions.githubusercontent.com/.well-known/jwks" as const;
export const TRUSTED_GITHUB_REPOSITORY = "SaiHoninbo/PlanLoop" as const;
export const TRUSTED_GITHUB_OWNER_ID = "240328136" as const;
export const TRUSTED_GITHUB_REPOSITORY_ID = "1302331945" as const;
export const TRUSTED_GITHUB_REF = "refs/heads/main" as const;
export const TRUSTED_GITHUB_WORKFLOW_REF = `${TRUSTED_GITHUB_REPOSITORY}/.github/workflows/record-deployment-custody.yml@${TRUSTED_GITHUB_REF}` as const;
export const TRUSTED_GITHUB_ENVIRONMENT = "planloop-deployment-custody-production" as const;
export const TRUSTED_GITHUB_OIDC_AUDIENCE: Readonly<Record<DeploymentTargetV1, string>> = Object.freeze({
  CLOUD: "planloop.deployment-custody.cloud",
  NATIVE_MCP: "planloop.deployment-custody.native_mcp",
});

export interface GitHubActionsDeploymentCustodyTrust {
  target: DeploymentTargetV1;
  audience: string;
  repository: string;
  ref: typeof TRUSTED_GITHUB_REF;
  workflowRef: string;
  githubEnvironment: string;
  organizationId: string;
  deploymentCreatorId: string;
  binding: DeploymentTargetBindingV1;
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

  constructor(readonly diagnosticCode: DeploymentCustodySourceTreeDiagnosticCode, upstreamStatus?: number) {
    super("DEPLOYMENT_CUSTODY_SOURCE_TREE_UNPROVEN", "the verified GitHub commit tree is unavailable", 503);
    this.name = "DeploymentCustodySourceTreeFailure";
    this.upstreamStatus = Number.isInteger(upstreamStatus) && upstreamStatus! >= 100 && upstreamStatus! <= 599
      ? upstreamStatus
      : undefined;
  }
}

export interface DeploymentCustodyProducer {
  recordFromOidcToken(token: string, evidence: GitHubDeploymentStatusEvidence): Promise<DeploymentCustodyRecord | null>;
}

export type DeploymentCustodyProducerFactory = (input: {
  target: DeploymentTargetV1;
  githubApiToken: string;
  railwayApiToken: string;
}) => DeploymentCustodyProducer;

export interface RailwayDeploymentIdentityResolver {
  resolve(input: {
    binding: DeploymentTargetBindingV1;
    commitSha: string;
    branch: string;
    sourceTree: string;
    railwayApiToken: string;
  }): Promise<RailwayDeploymentIdentityResolution | null>;
}

const TRUST_ENV = {
  audience: {
    CLOUD: "PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE_CLOUD",
    NATIVE_MCP: "PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE_NATIVE_MCP",
  },
  workflowRef: "PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_WORKFLOW_REF",
  githubEnvironment: {
    CLOUD: "PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_ENVIRONMENT_CLOUD",
    NATIVE_MCP: "PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_ENVIRONMENT_NATIVE_MCP",
  },
  organizationId: "PLANLOOP_DEPLOYMENT_CUSTODY_ORGANIZATION_ID",
  bindings: "PLANLOOP_DEPLOYMENT_TARGET_BINDINGS_JSON",
  deploymentCreatorId: {
    CLOUD: "PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_DEPLOYMENT_CREATOR_ID_CLOUD",
    NATIVE_MCP: "PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_DEPLOYMENT_CREATOR_ID_NATIVE_MCP",
  },
} as const;

function uuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
}

function positiveRunNumber(value: unknown): string | null {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== "string" || !/^[1-9][0-9]{0,19}$/u.test(text)) return null;
  return text;
}

function positiveGitHubDeploymentId(value: unknown): string | null {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof text === "string" && /^[1-9][0-9]{0,15}$/u.test(text) ? text : null;
}

export function githubActionsDeploymentCustodyEventAudience(input: {
  target: DeploymentTargetV1;
  runId: string;
  runAttempt: string;
  deploymentId: string;
  deploymentStatusId: string;
}): string {
  return `${TRUSTED_GITHUB_OIDC_AUDIENCE[input.target]}:run:${input.runId}:attempt:${input.runAttempt}:deployment:${input.deploymentId}:status:${input.deploymentStatusId}`;
}

function boundedClaimText(value: unknown, maxLength: number): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength ? value : null;
}

function deploymentCustodyIdempotencyKey(input: {
  target: DeploymentTargetV1;
  workflowRef: string;
  githubEnvironment: string;
  runId: string;
  runAttempt: string;
  deploymentId: string;
  githubDeploymentEvidence: GitHubDeploymentStatusEvidence;
  sourceCommit: string;
  sourceTree: string;
}): string {
  return `github-actions-oidc-v2:${createHash("sha256").update(JSON.stringify({ schemaVersion: 2, ...input })).digest("hex")}`;
}

export function githubActionsDeploymentCustodyTrustFromEnvironment(
  env: Record<string, string | undefined>,
  target: DeploymentTargetV1,
): GitHubActionsDeploymentCustodyTrust | null {
  const rawBindings = env[TRUST_ENV.bindings]?.trim();
  if (!rawBindings) return null;
  let bindings: DeploymentTargetBindingsV1;
  try {
    bindings = createDeploymentTargetBindingsV1(JSON.parse(rawBindings));
  } catch {
    return null;
  }
  const binding = bindings[target];
  const audience = env[TRUST_ENV.audience[target]]?.trim() ?? "";
  const workflowRef = env[TRUST_ENV.workflowRef]?.trim() ?? "";
  const githubEnvironment = env[TRUST_ENV.githubEnvironment[target]]?.trim() ?? "";
  const explicitOrganizationId = env[TRUST_ENV.organizationId]?.trim().toLowerCase() ?? "";
  const nativeAuthOrganizationId = env.PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID?.trim().toLowerCase() ?? "";
  if (explicitOrganizationId && nativeAuthOrganizationId && explicitOrganizationId !== nativeAuthOrganizationId) return null;
  const organizationId = explicitOrganizationId || nativeAuthOrganizationId;
  const deploymentCreatorId = env[TRUST_ENV.deploymentCreatorId[target]]?.trim() ?? "";
  if (audience !== TRUSTED_GITHUB_OIDC_AUDIENCE[target]
    || workflowRef !== TRUSTED_GITHUB_WORKFLOW_REF
    || githubEnvironment !== TRUSTED_GITHUB_ENVIRONMENT
    || !uuid(organizationId) || !/^[1-9][0-9]{0,15}$/u.test(deploymentCreatorId)) return null;
  if (binding.environmentName !== "production" || binding.branch !== "main"
    || binding.repository.toLowerCase() !== TRUSTED_GITHUB_REPOSITORY.toLowerCase()) return null;
  return {
    target,
    audience,
    repository: TRUSTED_GITHUB_REPOSITORY,
    ref: TRUSTED_GITHUB_REF,
    workflowRef,
    githubEnvironment,
    organizationId,
    deploymentCreatorId,
    binding,
  };
}

function reject(code: string, message: string, status = 401): CloudDomainError {
  return new CloudDomainError(code, message, status);
}

const GITHUB_COMMIT_TREE_DIAGNOSTIC_CODES: readonly GitHubCommitTreeResolutionDiagnosticCode[] = [
  "GITHUB_AUTH_FAILED", "GITHUB_NOT_FOUND", "GITHUB_HTTP_FAILED", "GITHUB_NETWORK_FAILED", "GITHUB_RESPONSE_INVALID", "GITHUB_IDENTITY_MISMATCH",
];

function sourceTreeFailureFromResolverError(error: unknown): DeploymentCustodySourceTreeFailure {
  if (!error || typeof error !== "object") return new DeploymentCustodySourceTreeFailure("GITHUB_LOOKUP_FAILED");
  const diagnostic = error as { name?: unknown; diagnosticCode?: unknown; upstreamStatus?: unknown };
  if (diagnostic.name !== "GitHubCommitTreeResolutionError"
    || typeof diagnostic.diagnosticCode !== "string"
    || !GITHUB_COMMIT_TREE_DIAGNOSTIC_CODES.includes(diagnostic.diagnosticCode as GitHubCommitTreeResolutionDiagnosticCode)) {
    return new DeploymentCustodySourceTreeFailure("GITHUB_LOOKUP_FAILED");
  }
  return new DeploymentCustodySourceTreeFailure(
    diagnostic.diagnosticCode as GitHubCommitTreeResolutionDiagnosticCode,
    typeof diagnostic.upstreamStatus === "number" ? diagnostic.upstreamStatus : undefined,
  );
}

/** Verifies GitHub OIDC + deployment status + the matching live Railway service before writing V2 custody. */
export class GitHubActionsDeploymentCustodyProducer implements DeploymentCustodyProducer {
  constructor(private readonly options: {
    trust: GitHubActionsDeploymentCustodyTrust;
    keyResolver: DeploymentCustodyJwksResolver;
    sourceTreeResolver: GitHubCommitTreeResolver;
    deploymentStatusResolver: GitHubDeploymentStatusResolver;
    railwayDeploymentResolver: RailwayDeploymentIdentityResolver;
    railwayApiToken: string;
    custodyStore: DeploymentCustodyStore;
    now?: () => number;
  }) {}

  async recordFromOidcToken(token: string, evidence: GitHubDeploymentStatusEvidence): Promise<DeploymentCustodyRecord | null> {
    if (typeof token !== "string" || token.length === 0 || token.length > 16_384) {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "a bounded GitHub Actions OIDC token is required");
    }
    let header: ReturnType<typeof decodeProtectedHeader>;
    try { header = decodeProtectedHeader(token); } catch {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment identity token is invalid");
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string" || header.kid.length === 0 || header.kid.length > 256) {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment identity token uses an unsupported signing key");
    }
    // Use the unverified run claims only to construct the event-specific audience;
    // jwtVerify below authenticates those claims and the exact audience together.
    let unverifiedPayload: ReturnType<typeof decodeJwt>;
    try { unverifiedPayload = decodeJwt(token); } catch {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment identity token payload is invalid");
    }
    const eventRunId = positiveRunNumber(unverifiedPayload.run_id);
    const eventRunAttempt = positiveRunNumber(unverifiedPayload.run_attempt);
    const deploymentId = positiveGitHubDeploymentId(evidence.deploymentId);
    const deploymentStatusId = positiveGitHubDeploymentId(evidence.deploymentStatusId);
    if (!eventRunId || !eventRunAttempt || !deploymentId || !deploymentStatusId) {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment event identity is invalid");
    }
    const eventEvidence: GitHubDeploymentStatusEvidence = { deploymentId, deploymentStatusId };
    const eventAudience = githubActionsDeploymentCustodyEventAudience({
      target: this.options.trust.target,
      runId: eventRunId,
      runAttempt: eventRunAttempt,
      deploymentId,
      deploymentStatusId,
    });
    let keys: readonly JWK[];
    try { keys = await this.options.keyResolver.resolve(GITHUB_ACTIONS_OIDC_JWKS_URI, header.kid); } catch {
      throw reject("DEPLOYMENT_CUSTODY_VERIFIER_UNAVAILABLE", "the GitHub Actions signing keys are unavailable", 503);
    }
    const matchingKeys = keys.filter(key => key.kid === header.kid && key.kty === "RSA"
      && (key.use === undefined || key.use === "sig") && (key.alg === undefined || key.alg === "RS256")
      && (key.key_ops === undefined || key.key_ops.includes("verify")));
    if (matchingKeys.length !== 1) throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment token signing key is not uniquely trusted");

    let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"];
    try {
      const key = await importJWK(matchingKeys[0], "RS256");
      payload = (await jwtVerify(token, key, {
        algorithms: ["RS256"],
        issuer: GITHUB_ACTIONS_OIDC_ISSUER,
        audience: eventAudience,
        maxTokenAge: 300,
        currentDate: new Date((this.options.now ?? Date.now)()),
      })).payload;
    } catch {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the deployment token signature or standard claims are invalid");
    }

    const expectedSubjects = [
      `repo:${TRUSTED_GITHUB_REPOSITORY}:environment:${this.options.trust.githubEnvironment}`,
      `repo:SaiHoninbo@${TRUSTED_GITHUB_OWNER_ID}/PlanLoop@${TRUSTED_GITHUB_REPOSITORY_ID}:environment:${this.options.trust.githubEnvironment}`,
    ];
    const runId = positiveRunNumber(payload.run_id);
    const runAttempt = positiveRunNumber(payload.run_attempt);
    const sourceCommit = boundedClaimText(payload.sha, 64)?.toLowerCase() ?? null;
    if (!expectedSubjects.includes(boundedClaimText(payload.sub, 512) ?? "")
      || boundedClaimText(payload.repository, 200)?.toLowerCase() !== this.options.trust.repository.toLowerCase()
      || boundedClaimText(payload.repository_id, 32) !== TRUSTED_GITHUB_REPOSITORY_ID
      || boundedClaimText(payload.repository_owner_id, 32) !== TRUSTED_GITHUB_OWNER_ID
      || boundedClaimText(payload.ref, 256) !== this.options.trust.ref
      || boundedClaimText(payload.workflow_ref, 512) !== this.options.trust.workflowRef
      || boundedClaimText(payload.environment, 128) !== this.options.trust.githubEnvironment
      || boundedClaimText(payload.event_name, 128) !== "deployment_status"
      || !sourceCommit || !/^[a-f0-9]{40}$/u.test(sourceCommit) || !runId || !runAttempt
      || runId !== eventRunId || runAttempt !== eventRunAttempt
      || !boundedClaimText(payload.jti, 512) || typeof payload.iat !== "number" || typeof payload.exp !== "number") {
      throw reject("DEPLOYMENT_CUSTODY_OIDC_REJECTED", "the verified token does not match the target-specific production workflow");
    }
    const branch = this.options.trust.ref.slice("refs/heads/".length);

    try {
      await this.options.deploymentStatusResolver.verify({
        ...eventEvidence,
        sourceCommit,
        ref: this.options.trust.ref,
        environment: this.options.trust.binding.environmentName as "production",
        environmentId: this.options.trust.binding.environmentId,
        serviceId: this.options.trust.binding.serviceId,
      });
    } catch (error) {
      if (error && typeof error === "object" && (error as { kind?: unknown }).kind === "TARGET_MISMATCH") {
        throw reject("DEPLOYMENT_CUSTODY_GITHUB_TARGET_MISMATCH", "the GitHub deployment event does not match the configured Railway service and environment", 409);
      }
      if (error && typeof error === "object" && (error as { kind?: unknown }).kind === "MISMATCH") {
        throw reject("DEPLOYMENT_CUSTODY_GITHUB_STATUS_MISMATCH", "the GitHub deployment status does not match the signed workflow", 409);
      }
      throw reject("DEPLOYMENT_CUSTODY_GITHUB_STATUS_UNPROVEN", "the trusted GitHub deployment status is unavailable", 503);
    }

    let sourceTree: string;
    try {
      const resolved = await this.options.sourceTreeResolver.resolve(sourceCommit);
      if (!resolved || resolved.commitSha.toLowerCase() !== sourceCommit || !/^[a-f0-9]{40}$/u.test(resolved.treeSha.toLowerCase())) {
        throw new DeploymentCustodySourceTreeFailure("GITHUB_IDENTITY_MISMATCH");
      }
      sourceTree = resolved.treeSha.toLowerCase();
    } catch (error) {
      if (error instanceof DeploymentCustodySourceTreeFailure) throw error;
      throw sourceTreeFailureFromResolverError(error);
    }

    let live: RailwayDeploymentIdentityResolution | null;
    try {
      live = await this.options.railwayDeploymentResolver.resolve({
        binding: this.options.trust.binding,
        commitSha: sourceCommit,
        branch,
        sourceTree,
        railwayApiToken: this.options.railwayApiToken,
      });
    } catch {
      throw reject("DEPLOYMENT_CUSTODY_RAILWAY_IDENTITY_UNPROVEN", "the target Railway service identity could not be independently verified", 503);
    }

    if (!live) return null;
    const identity = live.identity;
    const input: RecordDeploymentCustodyInput = {
      organizationId: this.options.trust.organizationId,
      recordedByUserId: null,
      idempotencyKey: deploymentCustodyIdempotencyKey({
        target: this.options.trust.target,
        workflowRef: this.options.trust.workflowRef,
        githubEnvironment: this.options.trust.githubEnvironment,
        runId,
        runAttempt,
        deploymentId: identity.deploymentId,
        githubDeploymentEvidence: eventEvidence,
        sourceCommit,
        sourceTree,
      }),
      deploymentId: identity.deploymentId,
      environment: identity.environmentName,
      service: identity.serviceName,
      sourceCommit,
      sourceTree,
      sourceDiffDigest: null,
      buildContextDigest: null,
      imageDigest: live.imageDigest,
      runtimeManifestDigest: null,
      targetIdentity: identity,
      trustEvidence: {
        issuer: GITHUB_ACTIONS_OIDC_ISSUER,
        repository: this.options.trust.repository.toLowerCase(),
        repositoryId: TRUSTED_GITHUB_REPOSITORY_ID,
        repositoryOwnerId: TRUSTED_GITHUB_OWNER_ID,
        ref: this.options.trust.ref,
        workflowRef: this.options.trust.workflowRef.toLowerCase(),
        environment: this.options.trust.githubEnvironment,
        audience: eventAudience,
        runId,
        runAttempt,
        statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
        targetServiceId: identity.serviceId,
        targetEnvironmentId: identity.environmentId,
        githubDeploymentId: eventEvidence.deploymentId,
        githubDeploymentStatusId: eventEvidence.deploymentStatusId,
      } satisfies DeploymentCustodyTrustEvidenceV1,
    };
    return this.options.custodyStore.record(input);
  }
}
