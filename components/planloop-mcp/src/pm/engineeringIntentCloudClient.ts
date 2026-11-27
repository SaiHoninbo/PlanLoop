import {
  GOAL_LIFECYCLE_STATUSES,
  GOAL_RUNTIME_DISPOSITIONS,
  PROVIDER_GOAL_STATES,
  engineeringIntentDigest,
  parseEngineeringIntentByVersion,
  parseEngineeringIntentBootstrap,
  type GoalLifecycleStatus,
  type GoalRuntimeDisposition,
  type ProviderGoalState,
  type EngineeringIntentPayload,
  type EngineeringIntentBootstrapContext,
  type ManagedRepositoryTool,
} from "@planloop/shared-contracts";
import * as z from "zod";

const MAX_BEARER_BYTES = 8_192;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RESPONSE_BYTES = 512 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const INTENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/iu;

const workspaceContextSchema = z.object({
  authority: z.literal("CLOUD_AUTHORITATIVE"),
  source: z.literal("CLOUD_CONTROL_PLANE"),
  workspaces: z.array(z.object({
    organizationId: z.string().regex(UUID),
    workspaceId: z.string().regex(UUID),
    membershipId: z.string().regex(UUID),
    role: z.string().regex(/^.{1,64}$/u),
    displayName: z.string().regex(/^.{1,256}$/u).nullable(),
  })),
  executionAuthorized: z.literal(false),
});

export type EngineeringIntentWorkspaceContext = z.infer<typeof workspaceContextSchema>;

const managedRepositoryToolResult = z.object({
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  isError: z.boolean().optional(),
}).strict();

const goalLifecycleStatusReadbackSchema = z.object({
  goalId: z.string().regex(UUID),
  workspaceId: z.string().regex(UUID),
  organizationId: z.string().regex(UUID),
  codexGoalId: z.string().max(256).nullable(),
  goalStatus: z.enum(GOAL_LIFECYCLE_STATUSES),
  planloopDisposition: z.enum(GOAL_RUNTIME_DISPOSITIONS).nullable(),
  providerState: z.enum(PROVIDER_GOAL_STATES).nullable(),
}).strip();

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
}

export interface GoalLifecycleStatusReadback {
  goalId: string;
  workspaceId: string;
  organizationId: string;
  codexGoalId: string | null;
  goalStatus: GoalLifecycleStatus;
  planloopDisposition: GoalRuntimeDisposition | null;
  providerState: ProviderGoalState | null;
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

  private async request(
    bearer: string, path: string, init: RequestInit,
    limits = { timeoutMs: this.timeoutMs, maxResponseBytes: this.maxResponseBytes },
  ): Promise<unknown> {
    validateBearer(bearer);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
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
      return await readBoundedJson(response, limits.maxResponseBytes);
    } finally {
      clearTimeout(timer);
    }
  }

  async readWorkspaceContext(bearer: string, workspaceMcp: boolean | "cloudflareAccess" = false): Promise<EngineeringIntentWorkspaceContext> {
    const path = workspaceMcp === "cloudflareAccess" ? "/v1/pm/bootstrap?cloudflareAccess=true"
      : workspaceMcp ? "/v1/pm/bootstrap?workspaceMcp=true" : "/v1/pm/bootstrap";
    const payload = await this.request(bearer, path, { method: "GET" });
    const context = workspaceContextSchema.safeParse(payload);
    if (!context.success) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud PM workspace context is malformed.", 502);
    }
    return context.data;
  }

  async callManagedRepositoryTool(bearer: string, input: {
    workspaceId: string; repositoryAlias: string; tool: ManagedRepositoryTool; arguments: Record<string, unknown>;
  }) {
    const value = await this.request(bearer, "/v1/workspace-mcp/repository-tool", {
      method: "POST", body: JSON.stringify(input),
    }, { timeoutMs: 22_000, maxResponseBytes: 2 * 1024 * 1024 });
    const parsed = managedRepositoryToolResult.safeParse(value);
    if (!parsed.success) throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Managed repository tool response is malformed.", 502);
    return parsed.data;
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

  async readGoalLifecycle(bearer: string, goalId: string, workspaceId: string): Promise<GoalLifecycleStatusReadback> {
    validateUuid(goalId, "goalId");
    validateUuid(workspaceId, "workspaceId");
    const query = new URLSearchParams({ workspaceId });
    const payload = await this.request(
      bearer,
      `/v1/goals/${encodeURIComponent(goalId)}/lifecycle?${query.toString()}`,
      { method: "GET" },
    );
    const parsed = goalLifecycleStatusReadbackSchema.safeParse(payload);
    if (!parsed.success || parsed.data.goalId !== goalId || parsed.data.workspaceId !== workspaceId) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud Goal lifecycle readback is malformed or mismatched.", 502);
    }
    return parsed.data;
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
      body: JSON.stringify({ organizationId: input.organizationId, workspaceId: input.workspaceId, expectedCurrentRevision: input.expectedCurrentRevision, payload, payloadDigest: input.payloadDigest.toLowerCase() }),
    });
    assertObject(response);
    return this.readBootstrap(bearer, input.intentId, input.workspaceId);
  }
}
