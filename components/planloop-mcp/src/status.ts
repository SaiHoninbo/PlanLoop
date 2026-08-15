import type { PolicyContext } from "./policy.js";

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
}

export function buildStatusPayload(context: PolicyContext): StatusPayload {
  const { config } = context;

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
  };
}

export function buildHealthPayload(context: PolicyContext): HealthPayload {
  const status = buildStatusPayload(context);

  return {
    status: status.status,
    mode: status.mode,
    root_label: status.active_profile.root_label,
  };
}
