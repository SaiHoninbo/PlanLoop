import { createHash } from "node:crypto";
import { PM_INTERACTIVE_SURFACE_URI } from "./apps/pmInteractiveSurface.js";
import { PLUGIN_PM_DRAFT_CREATE_METADATA, PLUGIN_PM_DRAFT_CREATE_INPUT_SCHEMA, PLUGIN_PM_DRAFT_CREATE_OUTPUT_SCHEMA } from "./pm/engineeringIntentMcp.js";

/** The descriptor fingerprint is deliberately independent of transport. */
export const TOOL_SURFACE_ALGORITHM = "PLANLOOP_MCP_TOOL_SURFACE_V1" as const;
export const FROZEN_TOOL_NAMES = [
  "list_dir", "list_repositories", "planloop_context_get", "planloop_engineering_work_status_get", "planloop_genesis_admission_intent_prepare", "planloop_goal_state_get",
  "planloop_implementation_gap_get", "planloop_project_state_get", "planloop_review_packet_get",
  "planloop_run_get", "planloop_runs_list", "planloop_source_change_summary_get", "read_file",
  "read_files", "repo_git_snapshot_get", "resolve_repository", "review_skills_list", "review_skills_resolve",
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
  planloop_context_get: "Use for bounded local PlanLoop context, or provide intent_id and workspace_id for an explicitly nested Cloud PM bootstrap. The correlated nested response may include cloud_acc2_shadow_attempt_history_v1 as NOT_PROVEN read-only context; neither path grants execution authority.",
  planloop_engineering_work_status_get: "Use to read authoritative engineering work status and bounded ACC-2 Shadow history for the bound session and repository. Set acc2_history_before_sequence from nextBeforeSequence to page older history. History is NOT_PROVEN context only; it never grants execution or approval authority.",
  planloop_genesis_admission_intent_prepare: "Use only after the caller supplies an explicit Goal contract; it prepares a non-authoritative Desktop handoff and never calls Cloud or creates a Goal.",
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
  repo_git_snapshot_get: "Use to read current local Git branch, HEAD, comparison ref, cleanliness, and bounded changed-path metadata for an explicit repository alias. It never writes, refreshes remotes, or exposes absolute paths.",
});

export type FrozenToolName = typeof FROZEN_TOOL_NAMES[number];

/** Status-only metadata algorithm.  It is intentionally separate from the
 * wire descriptor fingerprint because the latter is a compatibility key. */
export const HUMAN_TOOL_SURFACE_METADATA_ALGORITHM =
  "PLANLOOP_MCP_HUMAN_TOOL_SURFACE_METADATA_V1" as const;

export const HUMAN_TOOL_TITLES: Readonly<Record<FrozenToolName, string>> = Object.freeze({
  list_dir: "List Directory",
  list_repositories: "List Repositories",
  planloop_context_get: "Get PlanLoop Context",
  planloop_engineering_work_status_get: "Get Engineering Work Status",
  planloop_genesis_admission_intent_prepare: "Prepare Genesis Intent",
  planloop_goal_state_get: "Get PlanLoop Goal State",
  planloop_implementation_gap_get: "Get Implementation Gaps",
  planloop_project_state_get: "Get PlanLoop Project State",
  planloop_review_packet_get: "Get Review Packet",
  planloop_run_get: "Get Run",
  planloop_runs_list: "List Runs",
  planloop_source_change_summary_get: "Get Source Change Summary",
  read_file: "Read File",
  read_files: "Read Files",
  resolve_repository: "Resolve Repository",
  review_skills_list: "List Review Skills",
  review_skills_resolve: "Resolve Review Skill",
  review_skills_validate: "Validate Review Skill",
  repo_git_snapshot_get: "Get Repository Git Snapshot",
  search_text: "Search Text",
});

const HUMAN_TOOL_DESCRIPTIONS: Readonly<Record<FrozenToolName, string>> = Object.freeze({
  list_dir: "List safe names and metadata within an allowlisted repository root.",
  list_repositories: "List safe metadata for repositories available to this readonly session.",
  planloop_context_get: "Read bounded local context or an explicitly nested Cloud PM bootstrap; the correlated nested response may include NOT_PROVEN ACC-2 Shadow history without execution authority.",
  planloop_engineering_work_status_get: "Read authoritative engineering work status and bounded ACC-2 Shadow history for the bound session and repository.",
  planloop_genesis_admission_intent_prepare: "Prepare a readonly Genesis intent for explicit Desktop confirmation.",
  planloop_goal_state_get: "Read a locally projected PlanLoop Goal state.",
  planloop_implementation_gap_get: "Read evidence-backed implementation gaps from local artifacts.",
  planloop_project_state_get: "Read bounded project state from local PlanLoop artifacts.",
  planloop_review_packet_get: "Read a bounded local review packet projection.",
  planloop_run_get: "Read one bounded local orchestrator run and its redacted evidence.",
  planloop_runs_list: "List bounded local orchestrator run summaries.",
  planloop_source_change_summary_get: "Read a source-only change summary for an explicit comparison.",
  read_file: "Read one bounded safe text file beneath an allowlisted repository root.",
  read_files: "Read a bounded batch of known safe text files from one repository root.",
  resolve_repository: "Resolve an explicit repository alias or safe metadata query.",
  review_skills_list: "List the frozen local Review Skills registry.",
  review_skills_resolve: "Resolve a caller-provided Review Skills request without executing it.",
  review_skills_validate: "Validate a Review Skills request or registry projection.",
  search_text: "Search bounded literal text beneath an allowlisted repository root.",
  repo_git_snapshot_get: "Read a bounded local Git snapshot for an explicit repository and local comparison ref.",
});

type ToolRegistryEntry = {
  title?: string;
  description?: string;
  annotations?: Record<string, unknown>;
  execution?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
  inputSchema?: unknown;
  outputSchema?: unknown;
};

type JsonSchema = Record<string, unknown>;

const INPUT_FIELD_DESCRIPTIONS: Readonly<Record<string, string>> = Object.freeze({
  repository_alias: "Repository alias returned by list_repositories or resolve_repository.",
  relative_path: "Path relative to the selected repository root; use . for its root.",
  source_scope: "Source scope: LOCAL_ONLY uses classified local repositories; omit for the default discovery route.",
  query: "Explicit repository alias or safe metadata query; ambiguous matches fail closed.",
  start_line: "Optional one-based starting line for a bounded read.",
  max_lines: "Optional positive line limit for a bounded read.",
  max_bytes: "Optional positive byte limit for a bounded read.",
  preview: "Return a bounded preview instead of the full safe text value.",
  requests: "Known related file requests, limited to one repository and the bounded batch size.",
  limit: "Maximum number of local records to return.",
  run_id: "Explicit local orchestrator run identifier.",
  baseline_head: "Optional baseline commit identifier for a source-only comparison.",
  comparison_ref: "Optional Git comparison ref for a source-only summary.",
  goal_ref: "Caller-provided Goal reference; it is not inferred from prompt or branch text.",
  goal_contract_payload: "Caller-provided typed Goal contract payload; malformed contracts fail closed.",
  contract_schema_version: "Positive Goal contract schema version supplied by the caller.",
  kind: "Review Skills document kind to list or validate.",
  document: "Caller-provided Review Skills document for validation.",
  request: "Caller-provided Review Skills request for resolution.",
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function schemaToJson(schema: unknown, io: "input" | "output"): JsonSchema | undefined {
  if (!schema || typeof schema !== "object") return undefined;
  const candidate = schema as {
    toJSONSchema?: (options: { target: "draft-07"; io: "input" | "output" }) => unknown;
    [key: string]: unknown;
  };
  if (typeof candidate.toJSONSchema === "function") {
    const result = candidate.toJSONSchema({ target: "draft-07", io });
    return isRecord(result) ? result : undefined;
  }
  const standard = candidate["~standard"];
  if (isRecord(standard)) {
    const jsonSchema = standard.jsonSchema;
    if (isRecord(jsonSchema)) {
      const converter = jsonSchema[io];
      if (typeof converter === "function") {
        const result = (converter as (options: { target: "draft-07" }) => unknown)({ target: "draft-07" });
        return isRecord(result) ? result : undefined;
      }
    }
  }
  return undefined;
}

function humanizeFieldName(value: string): string {
  return value
    .split(/[_-]+/u)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Add field-level titles/descriptions without changing validation semantics. */
function enrichInputSchema(schema: unknown): unknown {
  if (!isRecord(schema)) return schema;
  const shape = (schema as { shape?: unknown }).shape;
  const extend = (schema as { extend?: unknown }).extend;
  if (!isRecord(shape) || typeof extend !== "function") return schema;
  const additions: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(shape)) {
    if (!field || typeof field !== "object") continue;
    const meta = (field as { meta?: unknown }).meta;
    if (typeof meta !== "function") continue;
    const description = INPUT_FIELD_DESCRIPTIONS[name] ?? `Input value for ${humanizeFieldName(name)}.`;
    additions[name] = (meta as (value: Record<string, string>) => unknown).call(field, {
      title: humanizeFieldName(name),
      description,
    });
  }
  if (Object.keys(additions).length === 0) return schema;
  return (extend as (value: Record<string, unknown>) => unknown).call(schema, additions);
}

function boundedString(value: unknown, maxLength: number): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength ? value : undefined;
}

/**
 * Only the two supported UI binding keys participate in the descriptor
 * fingerprint.  Host/client metadata is otherwise intentionally ignored so
 * an unbounded or unrelated `_meta` field cannot silently become part of the
 * compatibility contract.
 */
function boundedUiToolMetadata(meta: unknown): Record<string, unknown> | undefined {
  if (!isRecord(meta)) return undefined;
  const result: Record<string, unknown> = {};
  const ui = isRecord(meta.ui) ? meta.ui : undefined;
  if (ui?.resourceUri === PM_INTERACTIVE_SURFACE_URI) {
    result.ui = { resourceUri: PM_INTERACTIVE_SURFACE_URI };
  }
  if (meta["openai/outputTemplate"] === PM_INTERACTIVE_SURFACE_URI) {
    result["openai/outputTemplate"] = PM_INTERACTIVE_SURFACE_URI;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function summarizeInputSchema(schema: unknown): {
  schema_digest: string;
  required: string[];
  properties: Array<{ name: string; type?: string; title?: string; description?: string; required: boolean; enum?: Array<string | number | boolean>; default?: string | number | boolean | null }>;
} | undefined {
  const json = schemaToJson(schema, "input");
  if (!json) return undefined;
  const properties = isRecord(json.properties) ? json.properties : {};
  const requiredSet = new Set(Array.isArray(json.required) ? json.required.filter((value): value is string => typeof value === "string") : []);
  const summaryProperties = Object.entries(properties).slice(0, 32).map(([name, raw]) => {
    const property = isRecord(raw) ? raw : {};
    const entry: { name: string; type?: string; title?: string; description?: string; required: boolean; enum?: Array<string | number | boolean>; default?: string | number | boolean | null } = {
      name,
      required: requiredSet.has(name),
    };
    if (typeof property.type === "string" && property.type.length <= 32) entry.type = property.type;
    const title = boundedString(property.title, 96);
    if (title) entry.title = title;
    const description = boundedString(property.description, 240);
    if (description) entry.description = description;
    if (Array.isArray(property.enum) && property.enum.length <= 16 && property.enum.every(value => value === null || ["string", "number", "boolean"].includes(typeof value))) {
      entry.enum = property.enum.filter((value): value is string | number | boolean => value !== null && ["string", "number", "boolean"].includes(typeof value));
    }
    if (property.default === null || ["string", "number", "boolean"].includes(typeof property.default)) entry.default = property.default as string | number | boolean | null;
    return entry;
  });
  return {
    schema_digest: sha256(canonicalJson(canonicalizeToolDescriptor(json))),
    required: [...requiredSet].slice(0, 32),
    properties: summaryProperties,
  };
}

function summarizeOutputSchema(schema: unknown): {
  schema_digest: string;
  type?: string;
  properties: string[];
  required: string[];
} | undefined {
  const json = schemaToJson(schema, "output");
  if (!json) return undefined;
  const properties = isRecord(json.properties) ? Object.keys(json.properties).slice(0, 32) : [];
  const required = Array.isArray(json.required)
    ? json.required.filter((value): value is string => typeof value === "string").slice(0, 32)
    : [];
  return {
    schema_digest: sha256(canonicalJson(canonicalizeToolDescriptor(json))),
    ...(typeof json.type === "string" && json.type.length <= 32 ? { type: json.type } : {}),
    properties,
    required,
  };
}

export interface HumanReadableToolMetadata {
  readonly name: FrozenToolName;
  readonly title: string;
  readonly description: string;
  readonly when_to_use: string;
  readonly input?: ReturnType<typeof summarizeInputSchema>;
  readonly output?: ReturnType<typeof summarizeOutputSchema>;
}

export interface SupplementalPmWriteToolMetadata {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly when_to_use: string;
  readonly annotations: typeof PLUGIN_PM_DRAFT_CREATE_METADATA.annotations;
  readonly input?: ReturnType<typeof summarizeInputSchema>;
  readonly output?: ReturnType<typeof summarizeOutputSchema>;
}

export interface ToolSurfaceStatusReadback {
  readonly descriptor_fingerprint: {
    readonly algorithm: typeof TOOL_SURFACE_ALGORITHM;
    readonly digest: string;
    readonly tool_count: number;
    readonly tool_names: string[];
    readonly per_tool_digest: Record<string, string>;
  };
  readonly human_metadata_fingerprint: { algorithm: typeof HUMAN_TOOL_SURFACE_METADATA_ALGORITHM; digest: string };
  readonly readonly_annotations: typeof READONLY_TOOL_ANNOTATIONS;
  readonly tools: HumanReadableToolMetadata[];
  /** Supplemental write lane; intentionally excluded from the frozen readonly fingerprint. */
  readonly pm_write_surface: {
    readonly configured: boolean;
    readonly authorization: "request_bound_CLOUD_SYNC_capability_and_native_human_workspace_membership";
    readonly grants_execution: false;
    readonly tools: SupplementalPmWriteToolMetadata[];
  };
}

function registryFor(server: unknown): Record<string, ToolRegistryEntry> {
  const registry = (server as { _registeredTools?: Record<string, ToolRegistryEntry> })._registeredTools;
  if (!registry || typeof registry !== "object") throw new Error("MCP tool registry is unavailable for tool surface readback");
  const names = Object.keys(registry).sort();
  if (names.length !== FROZEN_TOOL_NAMES.length || names.some((name, index) => name !== FROZEN_TOOL_NAMES[index])) {
    throw new Error("MCP tool registry does not expose the frozen readonly tool contract");
  }
  return registry;
}

function descriptorFor(name: FrozenToolName, tool: ToolRegistryEntry): Record<string, unknown> {
  const descriptor: Record<string, unknown> = {
    name,
    inputSchema: schemaToJson(tool.inputSchema, "input") ?? { type: "object", properties: {}, additionalProperties: false },
  };
  if (tool.title !== undefined) descriptor.title = tool.title;
  if (tool.description !== undefined) descriptor.description = tool.description;
  if (tool.annotations !== undefined) descriptor.annotations = tool.annotations;
  const uiMetadata = boundedUiToolMetadata(tool._meta);
  if (uiMetadata) descriptor._meta = uiMetadata;
  const outputSchema = schemaToJson(tool.outputSchema, "output");
  if (outputSchema) descriptor.outputSchema = outputSchema;
  if (tool.execution) descriptor.execution = tool.execution;
  return descriptor;
}

/** Build bounded human metadata and the actual wire descriptor fingerprint. */
export function buildToolSurfaceStatusReadback(
  server: unknown,
  options: { includePluginPmDraftCreate?: boolean } = {},
): ToolSurfaceStatusReadback {
  const registry = registryFor(server);
  const descriptors = FROZEN_TOOL_NAMES.map(name => descriptorFor(name, registry[name]));
  const descriptorFingerprint = fingerprintToolSurface({ tools: descriptors });
  const tools = FROZEN_TOOL_NAMES.map(name => {
    const entry = registry[name];
    const title = boundedString(entry.title, 96);
    if (!title) throw new Error(`MCP tool ${name} is missing a bounded human title`);
    const description = boundedString(entry.description, 512);
    if (!description) throw new Error(`MCP tool ${name} is missing a bounded human description`);
    const whenToUse = PHASE2_TOOL_ROUTING_GUIDANCE[name];
    if (!whenToUse) throw new Error(`MCP tool ${name} is missing routing guidance`);
    const input = entry.inputSchema ? summarizeInputSchema(entry.inputSchema) : undefined;
    const output = entry.outputSchema ? summarizeOutputSchema(entry.outputSchema) : undefined;
    return {
      name,
      title,
      description,
      when_to_use: whenToUse,
      ...(input ? { input } : {}),
      ...(output ? { output } : {}),
    } satisfies HumanReadableToolMetadata;
  });
  const humanProjection = tools.map(tool => ({ ...tool }));
  const pmWriteTools: SupplementalPmWriteToolMetadata[] = options.includePluginPmDraftCreate ? [{
    name: PLUGIN_PM_DRAFT_CREATE_METADATA.name,
    title: PLUGIN_PM_DRAFT_CREATE_METADATA.title,
    description: PLUGIN_PM_DRAFT_CREATE_METADATA.description,
    when_to_use: PLUGIN_PM_DRAFT_CREATE_METADATA.when_to_use,
    annotations: PLUGIN_PM_DRAFT_CREATE_METADATA.annotations,
    input: summarizeInputSchema(PLUGIN_PM_DRAFT_CREATE_INPUT_SCHEMA),
    output: summarizeOutputSchema(PLUGIN_PM_DRAFT_CREATE_OUTPUT_SCHEMA),
  }] : [];
  return {
    descriptor_fingerprint: {
      algorithm: descriptorFingerprint.algorithm,
      digest: descriptorFingerprint.digest,
      tool_count: descriptorFingerprint.toolCount,
      tool_names: descriptorFingerprint.toolNames,
      per_tool_digest: descriptorFingerprint.perToolDigest,
    },
    human_metadata_fingerprint: {
      algorithm: HUMAN_TOOL_SURFACE_METADATA_ALGORITHM,
      digest: sha256(canonicalJson(canonicalizeToolDescriptor({ tools: humanProjection }))),
    },
    readonly_annotations: READONLY_TOOL_ANNOTATIONS,
    tools,
    pm_write_surface: {
      configured: pmWriteTools.length > 0,
      authorization: "request_bound_CLOUD_SYNC_capability_and_native_human_workspace_membership",
      grants_execution: false,
      tools: pmWriteTools,
    },
  };
}

/**
 * Apply the accepted read-only contract after all tool modules register. This
 * keeps the existing registrations and machine names stable while making
 * both protocol lanes expose the same annotations and human routing metadata.
 */
export function applyReadonlyToolContract(server: unknown): void {
  const registry = registryFor(server);
  for (const [name, tool] of Object.entries(registry)) {
    tool.annotations = { ...READONLY_TOOL_ANNOTATIONS };
    tool.execution = { taskSupport: "forbidden" };
    const frozenName = name as FrozenToolName;
    tool.title = HUMAN_TOOL_TITLES[frozenName];
    tool.inputSchema = enrichInputSchema(tool.inputSchema);
    const guidance = PHASE2_TOOL_ROUTING_GUIDANCE[name];
    if (guidance) {
      tool.description = `${HUMAN_TOOL_DESCRIPTIONS[frozenName]}\n\nWhen to use: ${guidance}`;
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
    const uiMetadata = boundedUiToolMetadata(canonicalDescriptor["_meta"]);
    if (uiMetadata) canonicalDescriptor["_meta"] = uiMetadata as JsonValue;
    else delete canonicalDescriptor["_meta"];
    return { name, descriptor: canonicalDescriptor, digest: sha256(canonicalJson(canonicalDescriptor)) };
  }).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

  const seen = new Set<string>();
  for (const tool of tools) {
    if (seen.has(tool.name)) throw new Error(`duplicate tool name: ${tool.name}`);
    seen.add(tool.name);
  }
  if (tools.length === FROZEN_TOOL_NAMES.length &&
      JSON.stringify(tools.map(tool => tool.name)) !== JSON.stringify(FROZEN_TOOL_NAMES)) {
    throw new Error("tool surface does not match the frozen readonly tool contract");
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
