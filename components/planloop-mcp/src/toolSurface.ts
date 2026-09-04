import { createHash } from "node:crypto";

/** The descriptor fingerprint is deliberately independent of transport. */
export const TOOL_SURFACE_ALGORITHM = "PLANLOOP_MCP_TOOL_SURFACE_V1" as const;
export const FROZEN_TOOL_NAMES = [
  "list_dir", "list_repositories", "planloop_context_get", "planloop_goal_state_get",
  "planloop_implementation_gap_get", "planloop_project_state_get", "planloop_review_packet_get",
  "planloop_run_get", "planloop_runs_list", "planloop_source_change_summary_get", "read_file",
  "read_files", "resolve_repository", "review_skills_list", "review_skills_resolve",
  "review_skills_validate", "search_text",
] as const;

/** Frozen read-only hints restored on every legacy and modern tool descriptor. */
export const READONLY_TOOL_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

/** Host-facing routing copy; guidance is descriptive only and grants no authority. */
export const PHASE2_TOOL_ROUTING_GUIDANCE: Readonly<Record<string, string>> = Object.freeze({
  list_dir: "Use for bounded directory names and safe root metadata after selecting repository_alias. Next best tool: search_text for a scoped name/content lookup.",
  list_repositories: "Use to discover repository metadata; omit source_scope for Cloud-validated discovery or use LOCAL_ONLY for explicitly classified local repositories. Next best tool: resolve_repository once an alias or display name is known.",
  planloop_context_get: "Use for the current bounded local PlanLoop context; it never substitutes for Cloud Goal authority.",
  planloop_goal_state_get: "Use to inspect a locally projected Goal state; do not treat it as an execution or acceptance decision.",
  planloop_implementation_gap_get: "Use for evidence-backed implementation gaps in local artifacts; it does not infer failure or authorize repair.",
  planloop_project_state_get: "Use for bounded project state derived from local PlanLoop artifacts only.",
  planloop_review_packet_get: "Use to read a bounded review packet projection; it does not approve or execute work.",
  planloop_run_get: "Use to inspect one bounded local orchestrator run and its redacted evidence.",
  planloop_runs_list: "Use to list bounded local orchestrator run summaries.",
  planloop_source_change_summary_get: "Use to compare source only when an explicit baseline and comparison ref are supplied.",
  read_file: "Use for one bounded safe text file under an explicitly selected allowlisted root after a search hit. Next best tool: read_files for known related files.",
  read_files: "Use for a bounded batch of known related safe text files from one explicitly selected repository root. Next best tool: search_text only for a scoped follow-up; broaden a zero-hit search at most once.",
  resolve_repository: "Use to resolve an explicit repository alias or safe metadata query once; do not guess among ambiguous matches. Next best tool: list_dir, search_text, or read_file with the resolved alias.",
  review_skills_list: "Use to list the frozen local Review Skills registry; this is routing-only and read-only.",
  review_skills_resolve: "Use to resolve a caller-provided Review Skills request; it does not execute a skill.",
  review_skills_validate: "Use to validate a Review Skills request or registry projection without making an acceptance decision.",
  search_text: "Use for bounded literal text search under an explicitly selected allowlisted root after repository resolution. Next best tool: read_file for a hit, then read_files for known related files; broaden a zero-hit search at most once.",
});

type ToolRegistryEntry = {
  description?: string;
  annotations?: Record<string, unknown>;
  execution?: Record<string, unknown>;
};

/**
 * Apply the accepted read-only contract after all tool modules register. This
 * keeps the 17 existing registrations unchanged while making both protocol
 * lanes expose the same annotations and host routing guidance.
 */
export function applyReadonlyToolContract(server: unknown): void {
  const registry = (server as { _registeredTools?: Record<string, ToolRegistryEntry> })._registeredTools;
  if (!registry || typeof registry !== "object") throw new Error("MCP tool registry is unavailable for readonly contract application");
  const names = Object.keys(registry).sort();
  if (names.length !== FROZEN_TOOL_NAMES.length || names.some((name, index) => name !== FROZEN_TOOL_NAMES[index])) {
    throw new Error("MCP tool registry does not expose the frozen seventeen-tool contract");
  }
  for (const [name, tool] of Object.entries(registry)) {
    tool.annotations = { ...READONLY_TOOL_ANNOTATIONS };
    tool.execution = { taskSupport: "forbidden" };
    const guidance = PHASE2_TOOL_ROUTING_GUIDANCE[name];
    if (guidance) {
      const description = tool.description?.trim() || "Read-only PlanLoop MCP tool.";
      tool.description = `${description}\n\nWhen to use: ${guidance}`;
    }
  }
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface NormalizedToolDescriptor {
  readonly name: string;
  readonly descriptor: Record<string, JsonValue>;
  readonly digest: string;
}

export interface ToolSurfaceFingerprint {
  readonly algorithm: typeof TOOL_SURFACE_ALGORITHM;
  readonly digest: string;
  readonly toolCount: number;
  readonly toolNames: string[];
  readonly perToolDigest: Record<string, string>;
  readonly tools: NormalizedToolDescriptor[];
}

function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("tool descriptor must be a plain object");
    }
    const result: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw new Error(`descriptor contains reserved key: ${key}`);
      }
      result[key] = toJsonValue((value as Record<string, unknown>)[key]);
    }
    return result;
  }
  throw new Error("tool descriptor contains a non-JSON value");
}

export function canonicalizeToolDescriptor(value: unknown): Record<string, JsonValue> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("tool descriptor must be an object");
  const normalized = toJsonValue(value);
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) throw new Error("tool descriptor must be an object");
  return normalized as Record<string, JsonValue>;
}

function canonicalJson(value: JsonValue): string {
  return JSON.stringify(value);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function extractToolsListPayload(payload: unknown): unknown[] {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.tools)) return record.tools;
    if (record.result && typeof record.result === "object" && !Array.isArray(record.result)) {
      const tools = (record.result as Record<string, unknown>).tools;
      if (Array.isArray(tools)) return tools;
    }
  }
  throw new Error("tools/list payload is missing a tools array");
}

export function fingerprintToolSurface(payload: unknown): ToolSurfaceFingerprint {
  const tools = extractToolsListPayload(payload).map(raw => {
    const descriptor = canonicalizeToolDescriptor(raw);
    const rawName = descriptor.name;
    if (typeof rawName !== "string" || !rawName.trim()) throw new Error("tool descriptor is missing a name");
    const name = rawName.trim();
    const canonicalDescriptor: Record<string, JsonValue> = { ...descriptor, name };
    // The legacy SDK advertises execution.taskSupport, while the modern
    // 2026 codec removes that deprecated protocol-owned field.  Remove the
    // field only when it contains that protocol metadata exclusively; any
    // additional execution fields remain client-visible and are fingerprinted.
    const execution = canonicalDescriptor["execution"];
    if (execution && typeof execution === "object" && !Array.isArray(execution)) {
      const executionKeys = Object.keys(execution);
      if (executionKeys.every(key => key === "taskSupport")) delete canonicalDescriptor["execution"];
    }
    return { name, descriptor: canonicalDescriptor, digest: sha256(canonicalJson(canonicalDescriptor)) };
  }).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

  const seen = new Set<string>();
  for (const tool of tools) {
    if (seen.has(tool.name)) throw new Error(`duplicate tool name: ${tool.name}`);
    seen.add(tool.name);
  }
  if (tools.length === FROZEN_TOOL_NAMES.length &&
      JSON.stringify(tools.map(tool => tool.name)) !== JSON.stringify(FROZEN_TOOL_NAMES)) {
    throw new Error("tool surface does not match the frozen seventeen-tool contract");
  }
  const canonicalTools = tools.map(tool => tool.descriptor);
  const perToolDigest: Record<string, string> = {};
  for (const tool of tools) perToolDigest[tool.name] = tool.digest;
  return {
    algorithm: TOOL_SURFACE_ALGORITHM,
    digest: sha256(canonicalJson(canonicalTools)),
    toolCount: tools.length,
    toolNames: tools.map(tool => tool.name),
    perToolDigest,
    tools,
  };
}
