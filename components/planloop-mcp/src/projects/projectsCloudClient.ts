const PROJECT_LIST_DEFAULT_SIZE = 50;
const PROJECT_LIST_MAX_SIZE = 100;
const PROJECT_CARD_BATCH_MAX_SIZE = 100;

export interface ProjectRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectCardRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  projectId: string;
  title: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ProjectBatchDeleteRecord {
  projectId: string;
  workspaceId: string;
  deletedCount: number;
  cardIds: string[];
}

export type ProjectsCloudErrorCode =
  | "AUTH_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CLOUD_UNAVAILABLE"
  | "CLOUD_REQUEST_FAILED"
  | "CLOUD_TIMEOUT"
  | "CLOUD_RESPONSE_INVALID";

export class ProjectsCloudError extends Error {
  readonly code: ProjectsCloudErrorCode;
  readonly httpStatus: number;

  constructor(code: ProjectsCloudErrorCode, message: string, httpStatus = 502) {
    super(message);
    this.name = "ProjectsCloudError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface ProjectsCloudClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_BEARER_BYTES = 8_192;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function boundedLimit(value: number | undefined): number {
  if (value === undefined) return PROJECT_LIST_DEFAULT_SIZE;
  if (!Number.isInteger(value) || value < 1 || value > PROJECT_LIST_MAX_SIZE) {
    throw new ProjectsCloudError("CLOUD_REQUEST_FAILED", "Projects list limit is outside the supported range.", 400);
  }
  return value;
}

function validateBearer(bearer: string): string {
  if (typeof bearer !== "string" || !/^Bearer\s+\S+$/u.test(bearer) || Buffer.byteLength(bearer, "utf8") > MAX_BEARER_BYTES) {
    throw new ProjectsCloudError("AUTH_REQUIRED", "A human bearer token is required.", 401);
  }
  return bearer;
}

function validateId(value: string, field: string): void {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new ProjectsCloudError("CLOUD_REQUEST_FAILED", `${field} is invalid.`, 400);
  }
}

function validateText(value: string, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 120) {
    throw new ProjectsCloudError("CLOUD_REQUEST_FAILED", `${field} is invalid.`, 400);
  }
}

function validateIso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function projectRecord(value: unknown): ProjectRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" || typeof candidate.organizationId !== "string" ||
    typeof candidate.workspaceId !== "string" || typeof candidate.name !== "string" ||
    typeof candidate.createdByUserId !== "string" || !validateIso(candidate.createdAt) ||
    !validateIso(candidate.updatedAt)
  ) return undefined;
  if (![candidate.id, candidate.organizationId, candidate.workspaceId, candidate.createdByUserId].every(item => UUID.test(item as string))) return undefined;
  if (candidate.name.length === 0 || candidate.name.length > 120) return undefined;
  return candidate as unknown as ProjectRecord;
}

function cardRecord(value: unknown): ProjectCardRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" || typeof candidate.organizationId !== "string" ||
    typeof candidate.workspaceId !== "string" || typeof candidate.projectId !== "string" ||
    typeof candidate.title !== "string" || typeof candidate.createdByUserId !== "string" ||
    !validateIso(candidate.createdAt) || !validateIso(candidate.updatedAt) ||
    (candidate.deletedAt !== null && !validateIso(candidate.deletedAt))
  ) return undefined;
  if (![candidate.id, candidate.organizationId, candidate.workspaceId, candidate.projectId, candidate.createdByUserId].every(item => UUID.test(item as string))) return undefined;
  if (candidate.title.length === 0 || candidate.title.length > 120) return undefined;
  return candidate as unknown as ProjectCardRecord;
}

function batchDeleteRecord(value: unknown): ProjectBatchDeleteRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.projectId !== "string" || typeof candidate.workspaceId !== "string" ||
    !UUID.test(candidate.projectId) || !UUID.test(candidate.workspaceId) ||
    !Number.isInteger(candidate.deletedCount) || (candidate.deletedCount as number) < 1 || (candidate.deletedCount as number) > PROJECT_CARD_BATCH_MAX_SIZE ||
    !Array.isArray(candidate.cardIds) || candidate.cardIds.length !== candidate.deletedCount ||
    candidate.cardIds.some(id => typeof id !== "string" || !UUID.test(id))
  ) return undefined;
  return candidate as unknown as ProjectBatchDeleteRecord;
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (declared && Number.isFinite(Number(declared)) && Number(declared) > maxBytes) {
    throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud response exceeds the bounded response size.", 502);
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud response exceeds the bounded response size.", 502);
    try { return JSON.parse(text); } catch { throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud response is not valid JSON.", 502); }
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud response exceeds the bounded response size.", 502);
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud response is not valid JSON.", 502); }
}

function mapHttpError(status: number): ProjectsCloudError {
  if (status === 401) return new ProjectsCloudError("AUTH_REQUIRED", "Cloud authentication was rejected.", 401);
  if (status === 403) return new ProjectsCloudError("FORBIDDEN", "Cloud authorization was rejected.", 403);
  if (status === 404) return new ProjectsCloudError("NOT_FOUND", "The requested Projects resource was not found.", 404);
  if (status === 409) return new ProjectsCloudError("CONFLICT", "The Projects operation conflicted with current state.", 409);
  if (status >= 500) return new ProjectsCloudError("CLOUD_UNAVAILABLE", "Projects Cloud is unavailable.", 503);
  return new ProjectsCloudError("CLOUD_REQUEST_FAILED", "Projects Cloud rejected the request.", status >= 400 ? status : 502);
}

export class ProjectsCloudClient {
  private readonly baseUrl: URL;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(options: ProjectsCloudClientOptions) {
    let parsed: URL;
    try { parsed = new URL(options.baseUrl); } catch { throw new Error("Projects Cloud URL must be an absolute credential-free origin."); }
    const loopbackHttp = parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
    if ((parsed.protocol !== "https:" && !loopbackHttp) || parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== "" && parsed.pathname !== "/")) {
      throw new Error("Projects Cloud URL must be a credential-free HTTPS origin (or loopback HTTP origin).");
    }
    parsed.pathname = "/";
    this.baseUrl = parsed;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 30_000) throw new Error("Projects Cloud timeout must be between 100 and 30000 ms.");
    if (!Number.isInteger(this.maxResponseBytes) || this.maxResponseBytes < 1_024 || this.maxResponseBytes > 4 * 1024 * 1024) throw new Error("Projects Cloud response bound is invalid.");
  }

  private async request<T>(bearer: string, path: string, init: RequestInit, parse: (value: unknown) => T): Promise<T> {
    validateBearer(bearer);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(new URL(path, this.baseUrl), {
          ...init,
          redirect: "error",
          signal: controller.signal,
          credentials: "omit",
          headers: {
            accept: "application/json",
            ...(init.body ? { "content-type": "application/json" } : {}),
            ...(init.headers ?? {}),
            authorization: bearer,
          },
        });
      } catch (error) {
        if (controller.signal.aborted) throw new ProjectsCloudError("CLOUD_TIMEOUT", "Projects Cloud request timed out.", 504);
        throw new ProjectsCloudError("CLOUD_UNAVAILABLE", "Projects Cloud could not be reached.", 503);
      }
      if (!response.ok) throw mapHttpError(response.status);
      try {
        return parse(await readBoundedJson(response, this.maxResponseBytes));
      } catch (error) {
        if (error instanceof ProjectsCloudError) throw error;
        if (controller.signal.aborted) throw new ProjectsCloudError("CLOUD_TIMEOUT", "Projects Cloud request timed out.", 504);
        throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud response could not be read.", 502);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Validate the human bearer before a Projects MCP transport is opened. */
  async validateHumanIdentity(bearer: string): Promise<void> {
    await this.request(bearer, "/v1/identity/validate", { method: "POST" }, value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud identity response is malformed.", 502);
      }
      const identity = (value as Record<string, unknown>).identity;
      if (!identity || typeof identity !== "object" || Array.isArray(identity)) {
        throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud identity response is malformed.", 502);
      }
      return undefined;
    });
  }

  listProjects(bearer: string, workspaceId: string, limit?: number): Promise<ProjectRecord[]> {
    validateId(workspaceId, "workspaceId");
    const bounded = boundedLimit(limit);
    return this.request(bearer, `/v1/projects?workspaceId=${encodeURIComponent(workspaceId)}&limit=${bounded}`, { method: "GET" }, value => {
      const rows = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>).projects : undefined;
      if (!Array.isArray(rows) || rows.length > bounded) throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud projects response is malformed.", 502);
      const parsed = rows.map(projectRecord);
      if (parsed.some(row => !row)) throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud projects response is malformed.", 502);
      return parsed as ProjectRecord[];
    });
  }

  createProject(bearer: string, workspaceId: string, name: string): Promise<ProjectRecord> {
    validateId(workspaceId, "workspaceId"); validateText(name, "name");
    return this.request(bearer, "/v1/projects", { method: "POST", body: JSON.stringify({ workspaceId, name }) }, value => {
      const parsed = projectRecord(value); if (!parsed) throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud project response is malformed.", 502); return parsed;
    });
  }

  listProjectCards(bearer: string, projectId: string, workspaceId: string, limit?: number): Promise<ProjectCardRecord[]> {
    validateId(projectId, "projectId"); validateId(workspaceId, "workspaceId");
    const bounded = boundedLimit(limit);
    return this.request(bearer, `/v1/projects/${encodeURIComponent(projectId)}/cards?workspaceId=${encodeURIComponent(workspaceId)}&limit=${bounded}`, { method: "GET" }, value => {
      const rows = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>).cards : undefined;
      if (!Array.isArray(rows) || rows.length > bounded) throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud cards response is malformed.", 502);
      const parsed = rows.map(cardRecord);
      if (parsed.some(row => !row)) throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud cards response is malformed.", 502);
      return parsed as ProjectCardRecord[];
    });
  }

  createProjectCard(bearer: string, projectId: string, workspaceId: string, title: string): Promise<ProjectCardRecord> {
    validateId(projectId, "projectId"); validateId(workspaceId, "workspaceId"); validateText(title, "title");
    return this.request(bearer, `/v1/projects/${encodeURIComponent(projectId)}/cards`, { method: "POST", body: JSON.stringify({ workspaceId, title }) }, value => {
      const parsed = cardRecord(value); if (!parsed) throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud card response is malformed.", 502); return parsed;
    });
  }

  batchDeleteProjectCards(bearer: string, projectId: string, workspaceId: string, cardIds: string[]): Promise<ProjectBatchDeleteRecord> {
    validateId(projectId, "projectId"); validateId(workspaceId, "workspaceId");
    if (!Array.isArray(cardIds) || cardIds.length < 1 || cardIds.length > PROJECT_CARD_BATCH_MAX_SIZE || new Set(cardIds).size !== cardIds.length || cardIds.some(id => !UUID.test(id))) {
      throw new ProjectsCloudError("CLOUD_REQUEST_FAILED", "cardIds are invalid.", 400);
    }
    return this.request(bearer, `/v1/projects/${encodeURIComponent(projectId)}/cards/batch-delete`, { method: "POST", body: JSON.stringify({ workspaceId, cardIds }) }, value => {
      const parsed = batchDeleteRecord(value); if (!parsed) throw new ProjectsCloudError("CLOUD_RESPONSE_INVALID", "Cloud delete response is malformed.", 502); return parsed;
    });
  }
}

export function createProjectsCloudClient(baseUrl: string, timeoutMs?: number): ProjectsCloudClient {
  return new ProjectsCloudClient({ baseUrl, timeoutMs });
}
