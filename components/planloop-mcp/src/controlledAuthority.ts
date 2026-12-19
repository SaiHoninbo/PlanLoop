import { parseControlAuthoritySnapshot, type ControlAuthoritySnapshot } from "@planloop/shared-contracts";
import { appendFile, chmod, mkdir, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

const TRACE_ERROR_CODES = new Set([
  "ACCESS_ASSERTION_INVALID",
  "ACCESS_ASSERTION_ISSUER_INVALID",
  "ACCESS_ASSERTION_REQUIRED",
  "ACCESS_ASSERTION_TOKEN_TYPE_INVALID",
  "ACCESS_TOKEN_NOT_AUTHORIZED",
  "AUTHORITY_EXCHANGE_REJECTED",
  "AUTHORITY_REJECTED",
  "AUTHORITY_RESPONSE_INVALID",
  "AUTHORITY_SESSION_NOT_FOUND",
  "AUTHORITY_SNAPSHOT_REJECTED",
  "CAPABILITY_CONFLICT",
  "CAPABILITY_EXPIRED",
  "CAPABILITY_INTROSPECTION_REJECTED",
  "CAPABILITY_INVALID",
  "CAPABILITY_NOT_FOUND",
  "CAPABILITY_REQUIRED",
  "CAPABILITY_REVOKED",
  "CAPABILITY_SCOPE_INVALID",
  "CAPABILITY_STALE",
  "CONTROL_ACCESS_EXCHANGE_REJECTED",
  "CONTROL_PLANE_TIMEOUT",
  "CONTROL_PLANE_UNAVAILABLE",
  "CONTROL_SESSION_AMBIGUOUS",
  "CONTROL_SESSION_BINDING_INVALID",
  "CONTROL_SESSION_NOT_FOUND",
  "DEVICE_BINDING_MISMATCH",
  "DEVICE_NOT_ACTIVE",
  "DEVICE_NOT_FOUND",
  "DESKTOP_LEASE_REQUIRED",
  "ENDPOINT_IDENTITY_CONFLICT",
  "ENDPOINT_NOT_FOUND",
  "ENDPOINT_REGISTRATION_REJECTED",
  "INVALID_ACCESS_ASSERTION",
  "INVALID_ACCESS_TOKEN",
  "INVALID_CAPABILITY_HEADER",
  "INVALID_CONTROL_ACCESS_EXCHANGE_REQUEST",
  "INVALID_ENDPOINT_IDENTITY",
  "MEMBERSHIP_NOT_AUTHORIZED",
  "ORGANIZATION_MISMATCH",
  "GOAL_REPO_BINDING_NOT_FOUND",
  "GOAL_REPO_BINDING_READ_REJECTED",
  "REPOSITORY_BINDING_MISMATCH",
  "REPOSITORY_AUTHORITY_INVALID",
  "REPOSITORY_AUTHORITY_MISMATCH",
  "REPOSITORY_CONTEXT_REQUIRED",
  "REPOSITORY_MAPPING_AMBIGUOUS",
  "REPOSITORY_MAPPING_UNAVAILABLE",
  "REPOSITORY_NOT_ACTIVE",
  "REPOSITORY_ALIAS_NOT_FOUND",
  "REPOSITORY_ALIAS_INVALID",
  "REPOSITORY_ALIAS_NOT_FOUND",
  "REPOSITORY_ALIAS_AMBIGUOUS",
  "REPOSITORY_ALIAS_MISMATCH",
  "REPOSITORY_DECLARATION_REQUIRED",
  "REPOSITORY_DISCOVERY_EXCHANGE_REJECTED",
  "REPOSITORY_DISCOVERY_REQUIRED",
  "REPOSITORY_DISCOVERY_REJECTED",
  "REPOSITORY_DISCOVERY_EXPIRED",
  "REPOSITORY_SELECTION_REQUIRED",
  "REPOSITORY_SELECTION_UNAVAILABLE",
  "SESSION_CLOSED",
  "SESSION_NOT_ACTIVE",
  "SESSION_NOT_FOUND",
  "STALE_AUTHORITY_REVISION",
  "WORKSPACE_ORGANIZATION_MISMATCH",
  "ENGINEERING_WORK_STATUS_REJECTED",
  "ENGINEERING_WORK_STATUS_RESPONSE_INVALID",
  "ENGINEERING_WORK_STATUS_UNAVAILABLE",
  "FRESH_SESSION_WORK_CONTEXT_REJECTED",
  "FRESH_SESSION_WORK_CONTEXT_RESPONSE_INVALID",
  "FRESH_SESSION_WORK_CONTEXT_UNAVAILABLE",
  "ENGINEERING_WORK_STATUS_AUTHORITY_CONTEXT_UNAVAILABLE",
  "ENGINEERING_WORK_STATUS_CAPABILITY_UNAVAILABLE",
  "ENGINEERING_WORK_STATUS_CLIENT_UNAVAILABLE",
  "ENGINEERING_WORK_STATUS_TRANSPORT_UNAVAILABLE",
]);

const TRACE_STAGES = new Set([
  "request.received",
  "authority.exchange.attempted",
  "authority.exchange.result",
  "authority.introspection.attempted",
  "authority.introspection.result",
  "discovery.exchange.result",
  "discovery.policy.created",
  "controlled.policy.created",
  "mcp.transport.entered",
  "mcp.transport.response",
  "goal.readback.attempted",
  "goal.readback.result",
  "pm.bootstrap.readback",
  "engineering.work-status.attempted",
  "engineering.work-status.result",
  "work-context.resolution.attempted",
  "work-context.resolution.result",
  "tool.call.result",
]);

const TRACE_FILE_MAX_BYTES = 8 * 1024 * 1024;
const TRACE_FILE_ROTATED_SUFFIX = ".1";

export function sanitizeTraceErrorCode(value: unknown): string {
  return typeof value === "string" && TRACE_ERROR_CODES.has(value) ? value : "UNPARSEABLE";
}

export type McpTraceEvent = {
  request_id: string;
  requested_intent_id_sha256?: string;
  requested_run_id_sha256?: string;
  stage: string;
  route?: "/mcp";
  method?: "POST";
  assertion_present?: boolean;
  assertion_three_segment_shape?: boolean;
  attempted?: boolean;
  http_status?: number | null;
  error_code?: string | null;
  elapsed_ms?: number;
  policy_created?: boolean;
  mapping_count?: number;
  unique_mapping?: boolean;
  authority_fields_complete?: boolean;
  pm_bootstrap_available?: boolean;
  workspace_id_present?: boolean;
  repository_id_present?: boolean;
  readback_valid?: boolean;
  candidate_count?: number;
  resolution?: string;
  response_status?: number;
  response_completed?: boolean;
  request_content_length_bytes?: number;
  request_body_bytes_basis?: "CONTENT_LENGTH_HEADER";
  request_body_normalized_json_bytes?: number;
  request_body_normalized_json_basis?: "JSON_STRINGIFY_PARSED_BODY_UTF8";
  response_body_bytes?: number;
  response_body_bytes_basis?: "NODE_HTTP_RESPONSE_CHUNKS";
  mcp_request_json_token_estimate?: number;
  mcp_result_content_text_bytes?: number;
  mcp_result_content_token_estimate?: number;
  mcp_content_token_estimate_basis?: "ESTIMATED_UTF8_BYTES_DIV_4";
  mcp_result_truncated?: boolean;
  mcp_result_scope_complete?: boolean;
  mcp_dedup_reference_count?: number;
  mcp_dedup_content_bytes_saved?: number;
  mcp_read_mode_full_requested_count?: number;
  mcp_read_mode_targeted_requested_count?: number;
  mcp_read_mode_digest_requested_count?: number;
  mcp_read_mode_summary_requested_count?: number;
  mcp_read_mode_metadata_requested_count?: number;
  duration_scope?: "MCP_HTTP_REQUEST";
  tool_call_count?: number;
  tool_name?: string;
  result_kind?: "success" | "error";
};

export interface McpTraceChannel {
  write(event: McpTraceEvent): void;
  flush(): Promise<void>;
  close(): Promise<void>;
}

const NOOP_TRACE_CHANNEL: McpTraceChannel = {
  write: () => undefined,
  flush: async () => undefined,
  close: async () => undefined,
};

function sanitizeTraceEvent(event: McpTraceEvent): McpTraceEvent | undefined {
  if (!TRACE_STAGES.has(event.stage) || !/^[0-9a-f-]{36}$/.test(event.request_id)) {
    return undefined;
  }

  const safe: McpTraceEvent = { request_id: event.request_id, stage: event.stage };
  const isTransportResponse = event.stage === "mcp.transport.response";
  const isToolCallResult = event.stage === "tool.call.result";
  if (typeof event.requested_intent_id_sha256 === "string" && /^[a-f0-9]{64}$/u.test(event.requested_intent_id_sha256)) {
    safe.requested_intent_id_sha256 = event.requested_intent_id_sha256;
  }
  if (typeof event.requested_run_id_sha256 === "string" && /^[a-f0-9]{64}$/u.test(event.requested_run_id_sha256)) {
    safe.requested_run_id_sha256 = event.requested_run_id_sha256;
  }
  if (event.route === "/mcp") safe.route = "/mcp";
  if (event.method === "POST") safe.method = "POST";
  if (typeof event.assertion_present === "boolean") safe.assertion_present = event.assertion_present;
  if (typeof event.assertion_three_segment_shape === "boolean") safe.assertion_three_segment_shape = event.assertion_three_segment_shape;
  if (typeof event.attempted === "boolean") safe.attempted = event.attempted;
  if (event.http_status === null || (typeof event.http_status === "number" && Number.isInteger(event.http_status))) {
    safe.http_status = event.http_status;
  }
  if (event.error_code === null) safe.error_code = null;
  else if (event.error_code !== undefined) safe.error_code = sanitizeTraceErrorCode(event.error_code);
  if (!isToolCallResult && typeof event.elapsed_ms === "number" && Number.isFinite(event.elapsed_ms) && event.elapsed_ms >= 0) {
    safe.elapsed_ms = Math.round(event.elapsed_ms);
  }
  if (typeof event.policy_created === "boolean") safe.policy_created = event.policy_created;
  if (typeof event.mapping_count === "number" && Number.isInteger(event.mapping_count) && event.mapping_count >= 0) {
    safe.mapping_count = event.mapping_count;
  }
  if (typeof event.unique_mapping === "boolean") safe.unique_mapping = event.unique_mapping;
  if (typeof event.authority_fields_complete === "boolean") safe.authority_fields_complete = event.authority_fields_complete;
  if (typeof event.pm_bootstrap_available === "boolean") safe.pm_bootstrap_available = event.pm_bootstrap_available;
  if (typeof event.workspace_id_present === "boolean") safe.workspace_id_present = event.workspace_id_present;
  if (typeof event.repository_id_present === "boolean") safe.repository_id_present = event.repository_id_present;
  if (typeof event.readback_valid === "boolean") safe.readback_valid = event.readback_valid;
  if (typeof event.candidate_count === "number" && Number.isSafeInteger(event.candidate_count) && event.candidate_count >= 0) safe.candidate_count = event.candidate_count;
  if (typeof event.resolution === "string" && /^[A-Z_]{1,64}$/u.test(event.resolution)) safe.resolution = event.resolution;
  if (!isToolCallResult && typeof event.response_status === "number" && Number.isInteger(event.response_status)) safe.response_status = event.response_status;
  if (isTransportResponse && typeof event.response_completed === "boolean") safe.response_completed = event.response_completed;
  if (isTransportResponse && typeof event.request_content_length_bytes === "number" && Number.isSafeInteger(event.request_content_length_bytes) && event.request_content_length_bytes >= 0) {
    safe.request_content_length_bytes = event.request_content_length_bytes;
  }
  if (isTransportResponse && event.request_body_bytes_basis === "CONTENT_LENGTH_HEADER") safe.request_body_bytes_basis = event.request_body_bytes_basis;
  if (isTransportResponse && typeof event.request_body_normalized_json_bytes === "number" && Number.isSafeInteger(event.request_body_normalized_json_bytes) && event.request_body_normalized_json_bytes >= 0) {
    safe.request_body_normalized_json_bytes = event.request_body_normalized_json_bytes;
  }
  if (isTransportResponse && event.request_body_normalized_json_basis === "JSON_STRINGIFY_PARSED_BODY_UTF8") {
    safe.request_body_normalized_json_basis = event.request_body_normalized_json_basis;
  }
  if (isTransportResponse && typeof event.response_body_bytes === "number" && Number.isSafeInteger(event.response_body_bytes) && event.response_body_bytes >= 0) {
    safe.response_body_bytes = event.response_body_bytes;
  }
  if (isTransportResponse && event.response_body_bytes_basis === "NODE_HTTP_RESPONSE_CHUNKS") safe.response_body_bytes_basis = event.response_body_bytes_basis;
  for (const key of [
    "mcp_request_json_token_estimate",
    "mcp_result_content_text_bytes",
    "mcp_result_content_token_estimate",
    "mcp_dedup_reference_count",
    "mcp_dedup_content_bytes_saved",
    "mcp_read_mode_full_requested_count",
    "mcp_read_mode_targeted_requested_count",
    "mcp_read_mode_digest_requested_count",
    "mcp_read_mode_summary_requested_count",
    "mcp_read_mode_metadata_requested_count",
  ] as const) {
    if (key === "mcp_request_json_token_estimate" && !isTransportResponse) continue;
    if (key !== "mcp_request_json_token_estimate" && !isToolCallResult) continue;
    const value = event[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) safe[key] = value;
  }
  if (isToolCallResult && event.mcp_content_token_estimate_basis === "ESTIMATED_UTF8_BYTES_DIV_4") {
    safe.mcp_content_token_estimate_basis = event.mcp_content_token_estimate_basis;
  }
  if (isToolCallResult && typeof event.mcp_result_truncated === "boolean") safe.mcp_result_truncated = event.mcp_result_truncated;
  if (isToolCallResult && typeof event.mcp_result_scope_complete === "boolean") safe.mcp_result_scope_complete = event.mcp_result_scope_complete;
  if (isTransportResponse && event.duration_scope === "MCP_HTTP_REQUEST") safe.duration_scope = event.duration_scope;
  if (isToolCallResult && typeof event.tool_call_count === "number" && Number.isSafeInteger(event.tool_call_count) && event.tool_call_count >= 0) {
    safe.tool_call_count = event.tool_call_count;
  }
  if (typeof event.tool_name === "string" && /^[a-z][a-z0-9_]{0,63}$/u.test(event.tool_name)) safe.tool_name = event.tool_name;
  if (isToolCallResult && (event.result_kind === "success" || event.result_kind === "error")) safe.result_kind = event.result_kind;
  return safe;
}

class FileMcpTraceChannel implements McpTraceChannel {
  private queue: Promise<void> = Promise.resolve();
  private ready: Promise<void> | undefined;

  constructor(private readonly filePath: string) {}

  write(event: McpTraceEvent): void {
    const safe = sanitizeTraceEvent(event);
    if (!safe) return;
    const line = `${JSON.stringify(safe)}\n`;
    if (Buffer.byteLength(line, "utf8") > TRACE_FILE_MAX_BYTES) return;
    this.queue = this.queue.then(async () => {
      await this.ensureReady();
      await this.rotateIfNeeded(Buffer.byteLength(line, "utf8"));
      await appendFile(this.filePath, line, { encoding: "utf8", mode: 0o600 });
      await chmod(this.filePath, 0o600);
    }).catch(() => undefined);
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  async close(): Promise<void> {
    await this.flush();
  }

  private async ensureReady(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        const directory = path.dirname(this.filePath);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await chmod(directory, 0o700);
        const handle = await open(this.filePath, "a", 0o600);
        await handle.close();
        await chmod(this.filePath, 0o600);
      })();
    }
    await this.ready;
  }

  private async rotateIfNeeded(nextRecordBytes: number): Promise<void> {
    const currentSize = (await stat(this.filePath)).size;
    if (currentSize + nextRecordBytes <= TRACE_FILE_MAX_BYTES) return;

    const rotatedPath = `${this.filePath}${TRACE_FILE_ROTATED_SUFFIX}`;
    // Keep at most the active file and one previous bounded trace. A legacy
    // file that already exceeds the cap is discarded rather than copied into
    // an unbounded backup; traces contain diagnostics, not authority evidence.
    await rm(rotatedPath, { force: true });
    if (currentSize <= TRACE_FILE_MAX_BYTES) {
      await rename(this.filePath, rotatedPath);
    } else {
      await rm(this.filePath, { force: true });
    }
    this.ready = undefined;
    await this.ensureReady();
  }
}

export function createMcpTraceChannel(filePath = process.env.PLANLOOP_MCP_TRACE_PATH): McpTraceChannel {
  if (!filePath || !path.isAbsolute(filePath)) return NOOP_TRACE_CHANNEL;
  return new FileMcpTraceChannel(filePath);
}

export class ControlledAuthorityError extends Error {
  constructor(readonly code: string, message: string, readonly httpStatus = 401) {
    super(message);
    this.name = "ControlledAuthorityError";
  }
}

export function parseCapabilityBearer(headers: { authorization?: unknown }): string {
  const raw = headers.authorization;
  if (typeof raw !== "string") {
    throw new ControlledAuthorityError("CAPABILITY_REQUIRED", "Readonly capability is required.");
  }
  const match = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(raw);
  if (!match) {
    throw new ControlledAuthorityError("INVALID_CAPABILITY_HEADER", "Readonly capability header is invalid.");
  }
  return match[1];
}

export function parseCloudflareAccessAssertion(headers: { [key: string]: unknown }): string {
  const raw = headers["cf-access-jwt-assertion"];
  if (typeof raw !== "string" || raw.length === 0) {
    throw new ControlledAuthorityError("ACCESS_ASSERTION_REQUIRED", "Cloudflare Access assertion is required.");
  }
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(raw)) {
    throw new ControlledAuthorityError("INVALID_ACCESS_ASSERTION", "Cloudflare Access assertion is invalid.");
  }
  return raw;
}

export function parseAuthorityResponse(input: unknown): ControlAuthoritySnapshot {
  try {
    return parseControlAuthoritySnapshot(input);
  } catch {
    throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Control authority response is invalid.", 503);
  }
}
