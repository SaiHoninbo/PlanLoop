import type { PolicyContext } from "./policy.js";
import { canonicalPathDigest, type ProjectTargetsState } from "./projectDiscovery.js";
import { FROZEN_TOOL_NAMES, READONLY_TOOL_ANNOTATIONS, TOOL_SURFACE_ALGORITHM, type ToolSurfaceStatusReadback } from "./toolSurface.js";
import { D11_DIAGNOSTIC_ALGORITHM, d11Digest } from "./d11Diagnostics.js";
import { classifyFormalRuntime } from "@planloop/shared-contracts";

export const SERVER_NAME = "readonly-filesystem-mcp";
export const SERVER_VERSION = "0.1.0";

export interface HealthPayload {
  status: "ok";
  mode: "readonly" | "controlled_readonly";
  root_label: string;
}

export interface StatusPayload {
  status: "ok";
  mode: "readonly" | "controlled_readonly";
  server: {
    name: string;
    version: string;
  };
  active_profile: {
    name: string;
    root_label: string;
    root_count: number;
  };
  transport: {
    host: string;
    port: number;
    mcp_path: string;
  };
  runtime: {
    search_engine: "ripgrep" | "filesystem_fallback";
    formal_runtime: ReturnType<typeof classifyFormalRuntime>;
  };
  limits: {
    max_file_bytes: number;
    max_output_bytes: number;
    max_search_results: number;
    max_query_length: number;
  };
  audit: {
    deny_pattern_count: number;
    root_exists: boolean;
    root_is_directory: boolean;
    root_realpath_resolved: boolean;
  };
  tool_surface: ToolSurfaceStatusReadback;
  runtime_diagnosis: {
    d11_algorithm: typeof D11_DIAGNOSTIC_ALGORITHM;
    host_observation: "NOT_OBSERVABLE";
    runtime_identity: string;
    start_identity: string;
    config_digest: string;
    sidecar_digest?: string;
    root_set_digest: string;
    classified_active_target_set_digest: string;
    active_alias_canary: string[];
    project_targets_state: ProjectTargetsState;
    project_targets_configured: boolean;
    active_project_target_count: number;
    pending_project_target_count: number;
    rejected_project_target_count: number;
    repository_discovery_available: boolean;
    diagnosis_codes: string[];
  };
}

const UNAVAILABLE_TOOL_SURFACE: ToolSurfaceStatusReadback = {
  descriptor_fingerprint: {
    algorithm: TOOL_SURFACE_ALGORITHM,
    digest: "",
    tool_count: 0,
    tool_names: [],
    per_tool_digest: {},
  },
  human_metadata_fingerprint: {
    algorithm: "PLANLOOP_MCP_HUMAN_TOOL_SURFACE_METADATA_V1",
    digest: "",
  },
  readonly_annotations: READONLY_TOOL_ANNOTATIONS,
  tools: [],
  pm_write_surface: {
    configured: false,
    authorization: "request_bound_CLOUD_SYNC_capability_and_native_human_workspace_membership",
    grants_execution: false,
    tools: [],
  },
};

export function buildStatusPayload(context: PolicyContext, toolSurface: ToolSurfaceStatusReadback = UNAVAILABLE_TOOL_SURFACE): StatusPayload {
  const { config } = context;
  const targets = context.projectTargets?.targets ?? [];
  const projectTargetsState = context.projectTargetsState;
  const diagnosisCodes = [
    projectTargetsState === "ABSENT" ? "PROJECT_TARGETS_ABSENT" : `PROJECT_TARGETS_${projectTargetsState}`,
    toolSurface.descriptor_fingerprint.tool_count === FROZEN_TOOL_NAMES.length
      ? "TOOL_SURFACE_READY"
      : toolSurface.descriptor_fingerprint.tool_count === 0
        ? "TOOL_SURFACE_UNOBSERVED"
        : "TOOL_SURFACE_CONTRACT_MISMATCH",
    "HOST_NOT_OBSERVABLE",
  ];
  const rootSetProjection = context.roots
    .map(root => ({ alias: root.alias, root_label: root.rootLabel, path_digest: canonicalPathDigest(root.rootRealPath) }))
    .sort((left, right) => left.alias.localeCompare(right.alias));
  const activeTargets = targets
    .filter(target => target.status === "ACTIVE")
    .map(target => ({
      alias: target.alias ?? null,
      display_name: target.display_name,
      kind: target.kind,
      status: target.status,
      project_identity: target.project_identity,
      canonical_path_digest: target.canonical_path_digest,
      classification_basis: target.classification_basis ?? null,
    }))
    .sort((left, right) => String(left.alias).localeCompare(String(right.alias)));
  const configDigest = d11Digest(config.roots.map(root => ({ alias: root.alias, root_label: root.rootLabel, path_digest: canonicalPathDigest(root.path) })));
  const sidecarDigest = context.projectTargets ? d11Digest(context.projectTargets) : undefined;
  const formalRuntime = classifyFormalRuntime({
    port: config.port,
    present: true,
    health: "PASS",
    managedRuntime: config.port === 8888 ? config.controlledMode : false,
    pluginAuthMode: config.pluginMcpOAuth ? "human_bearer" : config.localAuthMode,
    oauthIssuer: config.pluginMcpOAuth?.oauthIssuer,
    // Authority and binding are Cloud-owned and are intentionally not
    // inferred from local process configuration.
  });

  return {
    status: "ok",
    mode: context.serverMode,
    server: {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    active_profile: {
      name: config.profileName,
      root_label: config.rootLabel,
      root_count: config.roots.length,
    },
    transport: {
      host: config.host,
      port: config.port,
      mcp_path: config.mcpPath,
    },
    runtime: {
      search_engine: context.searchEngine.kind,
      formal_runtime: formalRuntime,
    },
    limits: {
      max_file_bytes: config.maxFileBytes,
      max_output_bytes: config.maxOutputBytes,
      max_search_results: config.maxSearchResults,
      max_query_length: config.maxQueryLength,
    },
    audit: {
      deny_pattern_count: context.denyPatternCount,
      root_exists: context.rootExists,
      root_is_directory: context.rootIsDirectory,
      root_realpath_resolved: context.rootRealpathResolved,
    },
    tool_surface: toolSurface,
    runtime_diagnosis: {
      d11_algorithm: D11_DIAGNOSTIC_ALGORITHM,
      host_observation: "NOT_OBSERVABLE",
      runtime_identity: `${SERVER_NAME}@${SERVER_VERSION}:${config.host}:${config.port}${config.mcpPath}`,
      start_identity: `${SERVER_NAME}/${SERVER_VERSION}`,
      config_digest: configDigest,
      ...(sidecarDigest ? { sidecar_digest: sidecarDigest } : {}),
      root_set_digest: d11Digest(rootSetProjection),
      classified_active_target_set_digest: d11Digest(activeTargets),
      active_alias_canary: activeTargets.filter(target => target.kind === "repository" && typeof target.alias === "string").map(target => target.alias as string),
      project_targets_state: projectTargetsState,
      project_targets_configured: config.projectTargetsFile !== undefined,
      active_project_target_count: targets.filter(target => target.status === "ACTIVE").length,
      pending_project_target_count: targets.filter(target => target.status === "PENDING").length,
      rejected_project_target_count: targets.filter(target => target.status === "REJECTED").length,
      repository_discovery_available: projectTargetsState !== "INVALID",
      diagnosis_codes: diagnosisCodes,
    },
  };
}

export function buildHealthPayload(context: PolicyContext, toolSurface: ToolSurfaceStatusReadback = UNAVAILABLE_TOOL_SURFACE): HealthPayload {
  const status = buildStatusPayload(context, toolSurface);

  return {
    status: status.status,
    mode: status.mode,
    root_label: status.active_profile.root_label,
  };
}
