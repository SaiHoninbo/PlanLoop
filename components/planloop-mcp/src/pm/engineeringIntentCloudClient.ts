import {
  engineeringIntentDigest,
  parseEngineeringIntentByVersion,
  parseEngineeringIntentBootstrap,
  type EngineeringIntentPayload,
  type EngineeringIntentBootstrapContext,
  type ProvenDonorEngineeringIntentAdmissionRequestV1,
} from "@planloop/shared-contracts";

const MAX_BEARER_BYTES = 8_192;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RESPONSE_BYTES = 512 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const INTENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/iu;

export interface EngineeringIntentCreateRequest {
  organizationId: string;
  workspaceId: string;
  payload: unknown;
  payloadDigest: string;
}
export interface EngineeringIntentRevisionAppendRequest {
  intentId: string;
  organizationId: string;
  workspaceId: string;
  expectedCurrentRevision: number;
  payload: unknown;
  payloadDigest: string;
  provenDonorAdmission?: ProvenDonorEngineeringIntentAdmissionRequestV1;
}
export interface EngineeringIntentGoalVersionCreateRequest {
  intentId: string;
  organizationId: string;
  workspaceId: string;
  expectedCurrentRevision: number;
  goalId: string;
}
export interface EngineeringIntentGoalLinkRequest extends EngineeringIntentGoalVersionCreateRequest {}
export interface EngineeringIntentGoalLinkForExecutionRequest extends EngineeringIntentGoalLinkRequest {
  requestedPaths: readonly string[];
}
export interface EngineeringIntentExecutionJobReadback {
  jobId: string;
  organizationId: string;
  workspaceId: string;
  intentId: string;
  intentRevisionId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  repositoryId: string;
  targetDeviceId: string;
  status: string;
}
export interface EngineeringIntentGoalVersionActivateRequest {
  intentId: string;
  workspaceId: string;
  expectedCurrentRevision: number;
  goalId: string;
  goalVersionId: string;
  changeReason: string;
  diffDigest: string;
  evidenceValidityImpact: string;
  planInvalidationAssessment: string;
}
export interface EngineeringIntentGoalVersionReadback {
  authority: "CLOUD_AUTHORITATIVE";
  intentId: string;
  intentRevision: number;
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  version: number;
  status: "DRAFT" | "ACTIVE" | "SUPERSEDED" | "ARCHIVED";
  contractSchemaVersion: number;
  contractDigest: string;
  created: boolean;
}
export interface EngineeringIntentGoalVersionTransitionReadback {
  goalVersionId: string;
  status: "ACTIVE";
}

export type EngineeringIntentCloudErrorCode =
  | "AUTH_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CLOUD_UNAVAILABLE"
  | "CLOUD_TIMEOUT"
  | "CLOUD_RESPONSE_INVALID"
  | "CLOUD_REQUEST_FAILED"
  | "INTENT_PAYLOAD_INVALID"
  | "INTENT_DIGEST_MISMATCH";

export class EngineeringIntentCloudError extends Error {
  readonly code: EngineeringIntentCloudErrorCode;
  readonly httpStatus: number;

  constructor(code: EngineeringIntentCloudErrorCode, message: string, httpStatus = 502) {
    super(message);
    this.name = "EngineeringIntentCloudError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface EngineeringIntentCloudClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

function validateBearer(value: string): string {
  if (typeof value !== "string" || !/^Bearer\s+\S+$/u.test(value) || Buffer.byteLength(value, "utf8") > MAX_BEARER_BYTES) {
    throw new EngineeringIntentCloudError("AUTH_REQUIRED", "A human bearer token is required.", 401);
  }
  return value;
}

function validateUuid(value: string, field: string): void {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", `${field} is invalid.`, 400);
  }
}

function validateIntentId(value: string): void {
  if (typeof value !== "string" || !INTENT_ID.test(value)) {
    throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "intentId is invalid.", 400);
  }
}

function validateDigest(value: string, field: string): void {
  if (typeof value !== "string" || !DIGEST.test(value)) {
    throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", `${field} is invalid.`, 400);
  }
}

function validatePayload(payload: unknown, expectedDigest: string): EngineeringIntentPayload {
  let parsed: EngineeringIntentPayload;
  try {
    parsed = parseEngineeringIntentByVersion(payload);
  } catch {
    throw new EngineeringIntentCloudError("INTENT_PAYLOAD_INVALID", "Engineering Intent payload is invalid.", 400);
  }
  validateDigest(expectedDigest, "payloadDigest");
  if (engineeringIntentDigest(parsed) !== expectedDigest.toLowerCase()) {
    throw new EngineeringIntentCloudError("INTENT_DIGEST_MISMATCH", "payloadDigest does not match the canonical Engineering Intent payload.", 409);
  }
  return parsed;
}

function mapHttpError(status: number): EngineeringIntentCloudError {
  if (status === 401) return new EngineeringIntentCloudError("AUTH_REQUIRED", "Cloud authentication was rejected.", 401);
  if (status === 403) return new EngineeringIntentCloudError("FORBIDDEN", "Cloud authorization was rejected.", 403);
  if (status === 404) return new EngineeringIntentCloudError("NOT_FOUND", "The requested Engineering Intent was not found.", 404);
  if (status === 409) return new EngineeringIntentCloudError("CONFLICT", "The Engineering Intent operation conflicted with current state.", 409);
  if (status >= 500) return new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "Engineering Intent Cloud is unavailable.", 503);
  return new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "Engineering Intent Cloud rejected the request.", status >= 400 ? status : 502);
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (declared && Number.isFinite(Number(declared)) && Number(declared) > maxBytes) {
    throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud response exceeds the bounded response size.", 502);
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud response exceeds the bounded response size.", 502);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud response is not valid JSON.", 502);
  }
}

function assertObject(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud response is malformed.", 502);
  }
}

function parseGoalVersionReadback(value: unknown, input: EngineeringIntentGoalVersionCreateRequest): EngineeringIntentGoalVersionReadback {
  assertObject(value);
  const item = value as Record<string, unknown>;
  if (
    item.authority !== "CLOUD_AUTHORITATIVE"
    || item.intentId !== input.intentId
    || item.intentRevision !== input.expectedCurrentRevision
    || item.organizationId !== input.organizationId
    || item.workspaceId !== input.workspaceId
    || item.goalId !== input.goalId
    || typeof item.goalVersionId !== "string" || !UUID.test(item.goalVersionId)
    || !Number.isInteger(item.version) || (item.version as number) < 1
    || !["DRAFT", "ACTIVE", "SUPERSEDED", "ARCHIVED"].includes(String(item.status))
    || item.contractSchemaVersion !== 2
    || typeof item.contractDigest !== "string" || !DIGEST.test(item.contractDigest)
    || typeof item.created !== "boolean"
  ) {
    throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud GoalVersion readback is malformed or does not match the requested Intent and Goal.", 502);
  }
  return item as unknown as EngineeringIntentGoalVersionReadback;
}

function assertReadyIntentContext(context: EngineeringIntentBootstrapContext, input: Pick<EngineeringIntentGoalVersionCreateRequest, "intentId" | "expectedCurrentRevision">): void {
  if (context.intent.id !== input.intentId || context.intent.revision !== input.expectedCurrentRevision || context.intent.state !== "INTENT_READY") {
    throw new EngineeringIntentCloudError("CONFLICT", "Cloud Intent readback does not match the requested ready revision.", 409);
  }
}

function assertGoalVersionIntentScope(context: EngineeringIntentBootstrapContext, input: Pick<EngineeringIntentGoalVersionActivateRequest, "goalId">): void {
  if (context.goal.id !== null && context.goal.id !== input.goalId) {
    throw new EngineeringIntentCloudError("CONFLICT", "Cloud Intent is already linked to a different Goal.", 409);
  }
}

export class EngineeringIntentCloudClient {
  private readonly baseUrl: URL;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(options: EngineeringIntentCloudClientOptions) {
    let parsed: URL;
    try { parsed = new URL(options.baseUrl); } catch { throw new Error("Engineering Intent Cloud URL must be an absolute credential-free origin."); }
    const loopbackHttp = parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
    if ((parsed.protocol !== "https:" && !loopbackHttp) || parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== "" && parsed.pathname !== "/")) {
      throw new Error("Engineering Intent Cloud URL must be a credential-free HTTPS origin (or loopback HTTP origin).");
    }
    parsed.pathname = "/";
    this.baseUrl = parsed;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 30_000) throw new Error("Engineering Intent Cloud timeout must be between 100 and 30000 ms.");
    if (!Number.isInteger(this.maxResponseBytes) || this.maxResponseBytes < 1_024 || this.maxResponseBytes > 4 * 1024 * 1024) throw new Error("Engineering Intent Cloud response bound is invalid.");
  }

  private async request(bearer: string, path: string, init: RequestInit): Promise<unknown> {
    validateBearer(bearer);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(new URL(path, this.baseUrl), {
          ...init,
          redirect: "error",
          credentials: "omit",
          signal: controller.signal,
          headers: {
            accept: "application/json",
            ...(init.body ? { "content-type": "application/json" } : {}),
            ...(init.headers ?? {}),
            authorization: bearer,
          },
        });
      } catch {
        if (controller.signal.aborted) throw new EngineeringIntentCloudError("CLOUD_TIMEOUT", "Engineering Intent Cloud request timed out.", 504);
        throw new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "Engineering Intent Cloud could not be reached.", 503);
      }
      if (!response.ok) throw mapHttpError(response.status);
      return await readBoundedJson(response, this.maxResponseBytes);
    } finally {
      clearTimeout(timer);
    }
  }

  async readBootstrap(bearer: string, intentId: string, workspaceId: string): Promise<EngineeringIntentBootstrapContext> {
    validateIntentId(intentId);
    validateUuid(workspaceId, "workspaceId");
    const query = new URLSearchParams({ intentId, workspaceId });
    const payload = await this.request(bearer, `/v1/pm/bootstrap?${query.toString()}`, { method: "GET" });
    try {
      return parseEngineeringIntentBootstrap(payload);
    } catch {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud PM bootstrap response is malformed.", 502);
    }
  }

  async createIntent(bearer: string, input: EngineeringIntentCreateRequest): Promise<EngineeringIntentBootstrapContext> {
    validateUuid(input.organizationId, "organizationId");
    validateUuid(input.workspaceId, "workspaceId");
    const payload = validatePayload(input.payload, input.payloadDigest);
    const response = await this.request(bearer, "/v1/engineering-intents", {
      method: "POST",
      body: JSON.stringify({ organizationId: input.organizationId, workspaceId: input.workspaceId, payload, payloadDigest: input.payloadDigest.toLowerCase() }),
    });
    assertObject(response);
    return this.readBootstrap(bearer, payload.intentId, input.workspaceId);
  }

  async appendRevision(bearer: string, input: EngineeringIntentRevisionAppendRequest): Promise<EngineeringIntentBootstrapContext> {
    validateUuid(input.organizationId, "organizationId");
    validateUuid(input.workspaceId, "workspaceId");
    validateIntentId(input.intentId);
    if (!Number.isInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 1) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "expectedCurrentRevision must be positive.", 400);
    }
    const payload = validatePayload(input.payload, input.payloadDigest);
    if (payload.intentId !== input.intentId) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "revision payload intentId does not match the requested Intent.", 400);
    }
    const response = await this.request(bearer, `/v1/engineering-intents/${encodeURIComponent(input.intentId)}/revisions`, {
      method: "POST",
      body: JSON.stringify({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        expectedCurrentRevision: input.expectedCurrentRevision,
        payload,
        payloadDigest: input.payloadDigest.toLowerCase(),
        ...(input.provenDonorAdmission === undefined ? {} : { provenDonorAdmission: input.provenDonorAdmission }),
      }),
    });
    assertObject(response);
    return this.readBootstrap(bearer, input.intentId, input.workspaceId);
  }

  async createGoalVersionFromIntent(bearer: string, input: EngineeringIntentGoalVersionCreateRequest): Promise<{ goalVersion: EngineeringIntentGoalVersionReadback; pmContext: EngineeringIntentBootstrapContext }> {
    validateUuid(input.organizationId, "organizationId");
    validateUuid(input.workspaceId, "workspaceId");
    validateUuid(input.goalId, "goalId");
    validateIntentId(input.intentId);
    if (!Number.isInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 1) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "expectedCurrentRevision must be positive.", 400);
    }
    const response = await this.request(bearer, `/v1/engineering-intents/${encodeURIComponent(input.intentId)}/goal-versions`, {
      method: "POST",
      body: JSON.stringify({ organizationId: input.organizationId, workspaceId: input.workspaceId, expectedCurrentRevision: input.expectedCurrentRevision, goalId: input.goalId }),
    });
    const goalVersion = parseGoalVersionReadback(response, input);
    const pmContext = await this.readBootstrap(bearer, input.intentId, input.workspaceId);
    assertReadyIntentContext(pmContext, input);
    return { goalVersion, pmContext };
  }

  async activateGoalVersion(bearer: string, input: EngineeringIntentGoalVersionActivateRequest): Promise<{ transition: EngineeringIntentGoalVersionTransitionReadback; pmContext: EngineeringIntentBootstrapContext }> {
    validateUuid(input.workspaceId, "workspaceId");
    validateUuid(input.goalId, "goalId");
    validateUuid(input.goalVersionId, "goalVersionId");
    validateIntentId(input.intentId);
    if (!Number.isInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 1) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "expectedCurrentRevision must be positive.", 400);
    }
    for (const [field, value] of [
      ["changeReason", input.changeReason],
      ["evidenceValidityImpact", input.evidenceValidityImpact],
      ["planInvalidationAssessment", input.planInvalidationAssessment],
    ] as const) {
      if (typeof value !== "string" || value.trim().length === 0) {
        throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", `${field} is required.`, 400);
      }
    }
    validateDigest(input.diffDigest, "diffDigest");

    const before = await this.readBootstrap(bearer, input.intentId, input.workspaceId);
    assertReadyIntentContext(before, input);
    assertGoalVersionIntentScope(before, input);

    const response = await this.request(bearer, `/v1/goal-versions/${encodeURIComponent(input.goalVersionId)}/transition`, {
      method: "POST",
      body: JSON.stringify({
        workspaceId: input.workspaceId,
        toStatus: "ACTIVE",
        changeReason: input.changeReason,
        diffDigest: input.diffDigest,
        evidenceValidityImpact: input.evidenceValidityImpact,
        planInvalidationAssessment: input.planInvalidationAssessment,
      }),
    });
    assertObject(response);
    const transition = response as Record<string, unknown>;
    if (transition.goalVersionId !== input.goalVersionId || transition.status !== "ACTIVE") {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud did not confirm activation of the requested GoalVersion.", 502);
    }

    const pmContext = await this.readBootstrap(bearer, input.intentId, input.workspaceId);
    assertReadyIntentContext(pmContext, input);
    assertGoalVersionIntentScope(pmContext, input);
    return { transition: { goalVersionId: input.goalVersionId, status: "ACTIVE" }, pmContext };
  }

  async linkGoalFromIntent(bearer: string, input: EngineeringIntentGoalLinkRequest): Promise<EngineeringIntentBootstrapContext> {
    validateUuid(input.organizationId, "organizationId");
    validateUuid(input.workspaceId, "workspaceId");
    validateUuid(input.goalId, "goalId");
    validateIntentId(input.intentId);
    if (!Number.isInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 1) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "expectedCurrentRevision must be positive.", 400);
    }
    const response = await this.request(bearer, `/v1/engineering-intents/${encodeURIComponent(input.intentId)}/goal-admission`, {
      method: "POST",
      body: JSON.stringify({ organizationId: input.organizationId, workspaceId: input.workspaceId, expectedCurrentRevision: input.expectedCurrentRevision, goalId: input.goalId }),
    });
    assertObject(response);
    const readback = response as Record<string, any>;
    if (
      readback.authority !== "CLOUD_AUTHORITATIVE"
      || readback.intent?.id !== input.intentId
      || readback.intent?.revision !== input.expectedCurrentRevision
      || readback.goal?.linkedGoalId !== input.goalId
      || readback.goal?.relationship !== "LINKED_FROM_INTENT_REVISION"
      || readback.goal?.authority !== "CLOUD_AUTHORITATIVE"
    ) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud Goal admission readback does not confirm the requested authoritative linkage.", 502);
    }
    const pmContext = await this.readBootstrap(bearer, input.intentId, input.workspaceId);
    if (
      pmContext.intent.id !== input.intentId
      || pmContext.intent.revision !== input.expectedCurrentRevision
      || pmContext.goal.id !== input.goalId
      || pmContext.goal.relationship !== "LINKED_FROM_INTENT_REVISION"
      || pmContext.goal.authority !== "CLOUD_AUTHORITATIVE"
    ) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud PM bootstrap did not confirm the authoritative Goal linkage.", 502);
    }
    return pmContext;
  }

  async linkGoalForExecution(bearer: string, input: EngineeringIntentGoalLinkForExecutionRequest): Promise<{
    executionJob: EngineeringIntentExecutionJobReadback;
    pmContext: EngineeringIntentBootstrapContext;
  }> {
    validateUuid(input.organizationId, "organizationId");
    validateUuid(input.workspaceId, "workspaceId");
    validateUuid(input.goalId, "goalId");
    validateIntentId(input.intentId);
    if (!Number.isInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 1) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "expectedCurrentRevision must be positive.", 400);
    }
    if (!Array.isArray(input.requestedPaths) || input.requestedPaths.length === 0 || input.requestedPaths.length > 64
      || input.requestedPaths.some(path => typeof path !== "string" || path.length === 0 || path.length > 4_096)) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "requestedPaths must contain between 1 and 64 non-empty repository-relative paths.", 400);
    }
    const response = await this.request(bearer, `/v1/engineering-intents/${encodeURIComponent(input.intentId)}/goal-link`, {
      method: "POST",
      body: JSON.stringify({ organizationId: input.organizationId, workspaceId: input.workspaceId, expectedCurrentRevision: input.expectedCurrentRevision, goalId: input.goalId, requestedPaths: input.requestedPaths }),
    });
    assertObject(response);
    const readback = response as Record<string, any>;
    const job = readback.executionJob;
    if (
      readback.authority !== "CLOUD_AUTHORITATIVE"
      || readback.intent?.id !== input.intentId
      || readback.intent?.revision !== input.expectedCurrentRevision
      || typeof readback.intent?.revisionId !== "string"
      || readback.goal?.linkedGoalId !== input.goalId
      || readback.goal?.relationship !== "LINKED_FROM_INTENT_REVISION"
      || readback.goal?.authority !== "CLOUD_AUTHORITATIVE"
      || !job || typeof job !== "object" || Array.isArray(job)
      || typeof job.jobId !== "string" || !UUID.test(job.jobId)
      || job.organizationId !== input.organizationId
      || job.workspaceId !== input.workspaceId
      || job.intentId !== input.intentId
      || job.intentRevisionId !== readback.intent.revisionId
      || job.goalId !== input.goalId
      || typeof job.goalVersionId !== "string" || !UUID.test(job.goalVersionId)
      || typeof job.repositoryBindingId !== "string" || !UUID.test(job.repositoryBindingId)
      || typeof job.repositoryId !== "string" || !UUID.test(job.repositoryId)
      || typeof job.targetDeviceId !== "string" || !UUID.test(job.targetDeviceId)
      || typeof job.status !== "string" || job.status.trim().length === 0
    ) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud did not confirm a matching execution job for the authoritative Goal link.", 502);
    }
    const pmContext = await this.readBootstrap(bearer, input.intentId, input.workspaceId);
    if (
      pmContext.intent.id !== input.intentId
      || pmContext.intent.revision !== input.expectedCurrentRevision
      || pmContext.goal.id !== input.goalId
      || pmContext.goal.relationship !== "LINKED_FROM_INTENT_REVISION"
      || pmContext.goal.authority !== "CLOUD_AUTHORITATIVE"
    ) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud PM bootstrap did not confirm the authoritative Goal linkage.", 502);
    }
    return {
      executionJob: {
        jobId: job.jobId,
        organizationId: job.organizationId,
        workspaceId: job.workspaceId,
        intentId: job.intentId,
        intentRevisionId: job.intentRevisionId,
        goalId: job.goalId,
        goalVersionId: job.goalVersionId,
        repositoryBindingId: job.repositoryBindingId,
        repositoryId: job.repositoryId,
        targetDeviceId: job.targetDeviceId,
        status: job.status,
      },
      pmContext,
    };
  }
}
