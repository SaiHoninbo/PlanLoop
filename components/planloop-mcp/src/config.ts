import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { currentSystemDataVolumeIdentitySync } from "./apfsVolumeIdentity.js";
import {
  CLOUDFLARE_ACCESS_AUDIENCE_ENV,
  CLOUDFLARE_ACCESS_MODE,
  CLOUDFLARE_ACCESS_TEAM_DOMAIN_ENV,
  MCP_OAUTH_SCOPES_ENV,
  MCP_PUBLIC_ORIGIN_ENV,
  type CloudflareAccessAuthConfig,
} from "./cloudflareAccessAuth.js";
import {
  LOCAL_AUTH_TOKEN_ENV,
  LOCAL_AUTH_TOKEN_FILE_ENV,
  validateLocalAuthToken,
} from "./localAuth.js";
import { resolvePluginMcpOAuth, type PluginMcpOAuthConfig } from "./pluginAuth.js";
import { parseControlAuthoritySnapshotV2, type ControlAuthoritySnapshotV2 } from "@planloop/shared-contracts";

export type LocalAuthMode = "bearer" | typeof CLOUDFLARE_ACCESS_MODE;

export interface AppConfig {
  profileName: string;
  root: string;
  rootLabel: string;
  roots: RootConfig[];
  explicitConfiguredRoots: RootConfig[];
  fallbackRoot: RootConfig;
  activeStartupRoots: RootConfig[];
  deviceRepoMappingsFile?: string;
  localRootApprovalsFile?: string;
  projectTargetsFile?: string;
  /** Optional owner-confirmed one-file Codex config diagnostics binding. */
  codexConfigDiagnosticsFile?: string;
  explicitRootMappingsConfigured: boolean;
  port: number;
  host: string;
  allowedHosts: string[];
  allowPublicBind: boolean;
  mcpPath: string;
  maxFileBytes: number;
  maxOutputBytes: number;
  maxSearchResults: number;
  maxQueryLength: number;
  readPreviewBytes: number;
  maxPreviewBytesPerMatch: number;
  maxStructuredContentBytes: number;
  controlledMode: boolean;
  accessExchangeMode: boolean;
  /**
   * Optional authentication guard for the temporary 8787 mcp-local lane.
   * This is intentionally not part of the managed 8888 authority model.
   */
  localAuthMode?: LocalAuthMode;
  localAuthToken?: string;
  cloudflareAccessAuth?: CloudflareAccessAuthConfig;
  /** Optional external-OIDC bearer mode for the Plugin-facing MCP route. */
  pluginMcpOAuth?: PluginMcpOAuthConfig;
  endpointIdentity?: string;
  controlPlaneUrl?: string;
  controlPlaneTimeoutMs: number;
  projectsCloudUrl?: string;
  projectsCloudTimeoutMs: number;
  /** Desktop-owned, token-free Google account binding readback. */
  googleAccountBindingFile?: string;
  /** Immutable Cloud-authoritative V2 policy carried by formal managed 8888. */
  capabilityPolicyV2?: ControlAuthoritySnapshotV2;
}

export interface RootConfig {
  alias: string;
  path: string;
  rootLabel: string;
}

const DEFAULT_ROOT = "~/mcp-test";
const DEFAULT_PROFILE_NAME = "default";
const DEFAULT_ROOT_LABEL = "MCP_TEST";
const DEFAULT_ROOT_ALIAS = "default";
const MULTI_ROOT_LABEL = "MULTI_ROOT";
export const LEGACY_LOCAL_PORT = 8787;
export const MANAGED_RUNTIME_PORT = 8888;
const DEFAULT_PORT = LEGACY_LOCAL_PORT;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_MCP_PATH = "/mcp";
const DANGEROUS_BASENAMES = new Set(["desktop", "downloads"]);
const DANGEROUS_EXACT_ROOTS = new Set(["/private", "/etc", "/var", "/system", "/library"]);

function expandHome(input: string): string {
  if (input === "~") {
    return os.homedir();
  }

  if (input.startsWith("~/")) {
    return path.join(os.homedir(), input.slice(2));
  }

  return input;
}

function parsePort(raw: string | undefined): number {
  if (!raw) {
    return DEFAULT_PORT;
  }

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid --port value: ${raw}`);
  }

  return port;
}

function parseAllowedHosts(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }

  return raw
    .split(",")
    .map(hostname => hostname.trim())
    .filter(Boolean);
}

function parseControlPlaneUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    const loopbackHttp = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
    if (
      (url.protocol !== "https:" && !loopbackHttp) ||
      url.username || url.password || url.search || url.hash ||
      (url.pathname !== "" && url.pathname !== "/")
    ) throw new Error();
    return url.origin;
  } catch {
    throw new Error("HTTPS control-plane URL must be a credential-free origin (or disposable loopback HTTP origin).");
  }
}

function parseControlPlaneTimeout(raw: string | undefined): number {
  if (!raw) return 5_000;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 100 || value > 30_000) {
    throw new Error("MCP_CONTROL_PLANE_TIMEOUT_MS must be between 100 and 30000.");
  }
  return value;
}

function parseProjectsCloudUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    const loopbackHttp = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
    if ((url.protocol !== "https:" && !loopbackHttp) || url.username || url.password || url.search || url.hash || (url.pathname !== "" && url.pathname !== "/")) throw new Error();
    return url.origin;
  } catch {
    throw new Error("Projects Cloud URL must be a credential-free HTTPS origin (or disposable loopback HTTP origin).");
  }
}

function parseProjectsCloudTimeout(raw: string | undefined): number {
  if (!raw) return 5_000;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 100 || value > 30_000) throw new Error("MCP_PROJECTS_CLOUD_TIMEOUT_MS must be between 100 and 30000.");
  return value;
}

export function normalizeRootAlias(input: string): string {
  const alias = input.trim().normalize("NFKC").toLowerCase();
  if (!/^[a-zA-Z0-9_-]+$/.test(alias)) {
    throw new Error(
      `Invalid root alias: ${input}. Use only letters, numbers, "_" or "-".`,
    );
  }

  return alias;
}

export function buildRootLabelFromAlias(alias: string): string {
  return alias.replaceAll("-", "_").toUpperCase();
}

function parseRootMapping(raw: string): RootConfig {
  const separatorIndex = raw.indexOf("=");
  if (separatorIndex <= 0 || separatorIndex === raw.length - 1) {
    throw new Error(
      `Invalid --root-map value: ${raw}. Expected alias=/absolute/path/to/repo`,
    );
  }

  const alias = normalizeRootAlias(raw.slice(0, separatorIndex));
  const rootPath = expandHome(raw.slice(separatorIndex + 1));
  if (!path.isAbsolute(rootPath) || /[\u0000-\u001f\u007f]/u.test(rootPath)) {
    throw new Error(`Invalid --root-map value: ${raw}. Expected an absolute path.`);
  }

  return {
    alias,
    path: rootPath,
    rootLabel: buildRootLabelFromAlias(alias),
  };
}

function parseRootMappings(raw: string | undefined): RootConfig[] {
  if (!raw) {
    return [];
  }

  const mappings = raw
    .split(",")
    .map(item => item.trim())
    .filter(Boolean)
    .map(parseRootMapping);
  const seenPaths = new Set<string>();
  for (const mapping of mappings) {
    let identity = path.resolve(mapping.path);
    try { identity = fs.realpathSync.native(identity); } catch { /* retain normalized path for missing roots */ }
    if (seenPaths.has(identity)) {
      throw new Error(`Duplicate root path: ${mapping.path}`);
    }
    seenPaths.add(identity);
  }
  return mappings;
}

function parseAbsoluteLocalJsonPath(
  raw: string | undefined,
  optionName: string,
): string | undefined {
  if (!raw) {
    return undefined;
  }

  const expanded = expandHome(raw.trim());
  if (!path.isAbsolute(expanded)) {
    throw new Error(`${optionName} must be an absolute local path.`);
  }

  return expanded;
}

function parseLocalAuthTokenFile(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const expanded = expandHome(raw.trim());
  if (!path.isAbsolute(expanded)) {
    throw new Error(`${LOCAL_AUTH_TOKEN_FILE_ENV} must be an absolute local path.`);
  }

  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(expanded);
  } catch {
    throw new Error(`${LOCAL_AUTH_TOKEN_FILE_ENV} does not exist: ${expanded}`);
  }
  if (!stats.isFile()) {
    throw new Error(`${LOCAL_AUTH_TOKEN_FILE_ENV} must point to a regular file.`);
  }
  // A token file must not be readable by group/other users.  Reject rather
  // than silently chmod an existing file so launch configuration stays
  // explicit and fail-closed.
  if ((stats.mode & 0o077) !== 0) {
    throw new Error(`${LOCAL_AUTH_TOKEN_FILE_ENV} must be owner-only (chmod 600 or stricter).`);
  }

  let content: string;
  try {
    content = fs.readFileSync(expanded, "utf8");
  } catch {
    throw new Error(`${LOCAL_AUTH_TOKEN_FILE_ENV} could not be read: ${expanded}`);
  }
  return validateLocalAuthToken(content, LOCAL_AUTH_TOKEN_FILE_ENV);
}

function parseLocalAuthToken(rawToken: string | undefined, rawTokenFile: string | undefined): string | undefined {
  if (rawToken && rawTokenFile) {
    throw new Error(`Set only one of ${LOCAL_AUTH_TOKEN_ENV} or ${LOCAL_AUTH_TOKEN_FILE_ENV}.`);
  }
  if (rawToken) return validateLocalAuthToken(rawToken);
  return parseLocalAuthTokenFile(rawTokenFile);
}

function parseHttpsOrigin(raw: string | undefined, name: string): string | undefined {
  if (!raw?.trim()) return undefined;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`${name} must be an absolute HTTPS origin.`);
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || (url.pathname !== "" && url.pathname !== "/")) {
    throw new Error(`${name} must be a credential-free HTTPS origin.`);
  }
  return url.origin;
}

function parseCloudflareAccessAudience(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (value.length > 64 || !/^[A-Za-z0-9._:-]+$/u.test(value)) {
    throw new Error(`${CLOUDFLARE_ACCESS_AUDIENCE_ENV} must be a bounded audience tag.`);
  }
  return value;
}

function parseOAuthScopes(raw: string | undefined): string[] {
  const scopes = (raw?.trim() || "openid profile")
    .split(/\s+/u)
    .filter(Boolean);
  if (scopes.length === 0 || scopes.length > 32 || scopes.some(scope => scope.length > 128 || !/^[A-Za-z0-9._:-]+$/u.test(scope))) {
    throw new Error(`${MCP_OAUTH_SCOPES_ENV} must contain bounded OAuth scope tokens.`);
  }
  return [...new Set(scopes)];
}

function parseLocalAuthMode(raw: string | undefined, localAuthToken: string | undefined): LocalAuthMode | undefined {
  const configured = raw?.trim();
  if (!configured) return localAuthToken ? "bearer" : undefined;
  if (configured === "bearer") return "bearer";
  if (configured === CLOUDFLARE_ACCESS_MODE) return CLOUDFLARE_ACCESS_MODE;
  throw new Error(`MCP_LOCAL_AUTH_MODE must be bearer or ${CLOUDFLARE_ACCESS_MODE}.`);
}

function parseCloudflareAccessAuth(
  mode: LocalAuthMode | undefined,
  localAuthToken: string | undefined,
  pluginMcpOAuthConfigured = false,
): CloudflareAccessAuthConfig | undefined {
  const teamDomain = parseHttpsOrigin(process.env[CLOUDFLARE_ACCESS_TEAM_DOMAIN_ENV], CLOUDFLARE_ACCESS_TEAM_DOMAIN_ENV);
  const audience = parseCloudflareAccessAudience(process.env[CLOUDFLARE_ACCESS_AUDIENCE_ENV]);
  const publicOrigin = parseHttpsOrigin(process.env[MCP_PUBLIC_ORIGIN_ENV], MCP_PUBLIC_ORIGIN_ENV);
  const hasAnyCloudflareSetting = Boolean(teamDomain || audience || (!pluginMcpOAuthConfigured && publicOrigin) || (!pluginMcpOAuthConfigured && process.env[MCP_OAUTH_SCOPES_ENV]));

  if (mode !== CLOUDFLARE_ACCESS_MODE) {
    if (hasAnyCloudflareSetting) {
      throw new Error(`Cloudflare Access settings require MCP_LOCAL_AUTH_MODE=${CLOUDFLARE_ACCESS_MODE}.`);
    }
    return undefined;
  }
  if (localAuthToken) {
    throw new Error("Cloudflare Access mode cannot be combined with a local bearer token.");
  }
  if (!teamDomain || !audience || !publicOrigin) {
    throw new Error(
      `${CLOUDFLARE_ACCESS_TEAM_DOMAIN_ENV}, ${CLOUDFLARE_ACCESS_AUDIENCE_ENV}, and ${MCP_PUBLIC_ORIGIN_ENV} are required for Cloudflare Access mode.`,
    );
  }
  return {
    teamDomain,
    audience,
    publicOrigin,
    oauthScopes: parseOAuthScopes(process.env[MCP_OAUTH_SCOPES_ENV]),
  };
}

export function isDangerousRootCandidate(rootPath: string): boolean {
  const normalized = path.resolve(rootPath);
  const home = path.resolve(os.homedir());
  const candidates = [normalized];
  try {
    const real = fs.realpathSync.native(normalized);
    if (!candidates.includes(real)) candidates.push(real);
  } catch {
    // Missing roots are validated by startup; retain lexical checks here.
  }

  return candidates.some(candidate => {
    if (candidate === "/" || candidate === home || candidate === "/Users/md") return true;
    const exactCandidate = candidate.startsWith("/private/") ? candidate.slice("/private".length) : candidate;
    if (DANGEROUS_EXACT_ROOTS.has(candidate.toLowerCase()) || DANGEROUS_EXACT_ROOTS.has(exactCandidate.toLowerCase())) return true;
    if (candidate === path.resolve(home, ".codex")) return true;
    return DANGEROUS_BASENAMES.has(path.basename(candidate).toLowerCase());
  });
}

function hasExplicitPrivateDirectoryReadScope(root: RootConfig, projectTargetsFile: string | undefined): boolean {
  if (root.alias !== "private" || root.path !== "/private" || !projectTargetsFile) return false;
  let realPath: string;
  let rootStat: ReturnType<typeof fs.statSync>;
  let sidecar: unknown;
  try {
    realPath = fs.realpathSync.native(root.path);
    if (realPath !== "/private") return false;
    rootStat = fs.statSync(realPath, { bigint: true });
    if (!rootStat.isDirectory()) return false;
    const sidecarStat = fs.lstatSync(projectTargetsFile);
    if (
      !sidecarStat.isFile() ||
      sidecarStat.isSymbolicLink() ||
      (sidecarStat.mode & 0o077) !== 0 ||
      sidecarStat.size > 8 * 1024 * 1024
    ) {
      return false;
    }
    sidecar = JSON.parse(fs.readFileSync(projectTargetsFile, "utf8"));
  } catch {
    return false;
  }
  if (!sidecar || typeof sidecar !== "object" || Array.isArray(sidecar)) return false;
  const metadata = sidecar as { schemaVersion?: unknown; targets?: unknown };
  if (metadata.schemaVersion !== 1 || !Array.isArray(metadata.targets)) return false;
  const matchingTargets = metadata.targets.filter((target: unknown): target is Record<string, unknown> =>
    Boolean(target) && typeof target === "object" && !Array.isArray(target) &&
    ((target as Record<string, unknown>).alias === root.alias ||
      (target as Record<string, unknown>).canonical_path === realPath),
  );
  if (matchingTargets.length !== 1) return false;
  const target = matchingTargets[0];
  const identityValue = target.identity;
  if (!identityValue || typeof identityValue !== "object" || Array.isArray(identityValue)) return false;
  const identity = identityValue as Record<string, unknown>;
  const pathDigest = createHash("sha256").update(realPath, "utf8").digest("hex");
  const approved = target.alias === root.alias &&
    target.kind === "directory" &&
    target.status === "ACTIVE" &&
    target.canonical_path === realPath &&
    target.canonical_path_digest === pathDigest &&
    target.project_identity === `path:${pathDigest}` &&
    target.classification_basis === "explicit_directory_scope" &&
    target.reason === "EXPLICIT_DIRECTORY_SCOPE" &&
    typeof identity.filesystem_device === "string" &&
    /^[1-9][0-9]*$/u.test(identity.filesystem_device) &&
    identity.filesystem_inode === rootStat.ino.toString() &&
    typeof identity.filesystem_volume_uuid === "string" &&
    identity.filesystem_mount === undefined &&
    identity.remote === undefined &&
    identity.default_branch === undefined &&
    identity.git_dir_digest === undefined &&
    identity.git_common_dir_digest === undefined;
  if (!approved) return false;
  const systemDataIdentity = currentSystemDataVolumeIdentitySync();
  return systemDataIdentity !== undefined &&
    rootStat.dev.toString() === systemDataIdentity.filesystem_device &&
    identity.filesystem_volume_uuid === systemDataIdentity.filesystem_volume_uuid;
}

export function parseConfig(argv: string[]): AppConfig {
  let root = DEFAULT_ROOT;
  let port = DEFAULT_PORT;
  let host = DEFAULT_HOST;
  const allowedHosts = parseAllowedHosts(process.env.MCP_ALLOWED_HOSTS);
  const configuredRoots = parseRootMappings(process.env.MCP_ROOTS);
  let deviceRepoMappingsFile = parseAbsoluteLocalJsonPath(
    process.env.MCP_DEVICE_REPO_MAPPINGS_FILE,
    "MCP_DEVICE_REPO_MAPPINGS_FILE",
  );
  let localRootApprovalsFile = parseAbsoluteLocalJsonPath(
    process.env.MCP_LOCAL_ROOT_APPROVALS_FILE,
    "MCP_LOCAL_ROOT_APPROVALS_FILE",
  );
  let projectTargetsFile = parseAbsoluteLocalJsonPath(
    process.env.MCP_PROJECT_TARGETS_FILE,
    "MCP_PROJECT_TARGETS_FILE",
  );
  if (!projectTargetsFile && process.env.MCP_ROOTS_FILE) {
    const rootsFile = expandHome(process.env.MCP_ROOTS_FILE.trim());
    if (path.isAbsolute(rootsFile)) {
      projectTargetsFile = path.join(path.dirname(rootsFile), "mcp-project-targets.json");
    }
  }
  const rootsFileForDiagnostics = process.env.MCP_ROOTS_FILE ? expandHome(process.env.MCP_ROOTS_FILE.trim()) : undefined;
  let codexConfigDiagnosticsFile = parseAbsoluteLocalJsonPath(
    process.env.MCP_CODEX_CONFIG_DIAGNOSTICS_FILE,
    "MCP_CODEX_CONFIG_DIAGNOSTICS_FILE",
  );
  if (codexConfigDiagnosticsFile) {
    if (!rootsFileForDiagnostics || !path.isAbsolute(rootsFileForDiagnostics)) {
      throw new Error("MCP_CODEX_CONFIG_DIAGNOSTICS_FILE requires the local MCP_ROOTS_FILE manager boundary.");
    }
    const expectedBindingPath = path.join(path.dirname(rootsFileForDiagnostics), "mcp-codex-config-diagnostics.json");
    if (path.resolve(codexConfigDiagnosticsFile) !== path.resolve(expectedBindingPath)) {
      throw new Error("MCP_CODEX_CONFIG_DIAGNOSTICS_FILE must use the owner-managed file beside MCP_ROOTS_FILE.");
    }
  } else if (rootsFileForDiagnostics && path.isAbsolute(rootsFileForDiagnostics)) {
    codexConfigDiagnosticsFile = path.join(path.dirname(rootsFileForDiagnostics), "mcp-codex-config-diagnostics.json");
  }
  let allowPublicBind = false;
  let controlledMode = process.env.MCP_CONTROLLED_MODE === "true";
  let accessExchangeMode = process.env.MCP_ACCESS_EXCHANGE_MODE === "true";
  let localAuthToken = parseLocalAuthToken(
    process.env[LOCAL_AUTH_TOKEN_ENV],
    process.env[LOCAL_AUTH_TOKEN_FILE_ENV],
  );
  const localAuthMode = parseLocalAuthMode(process.env.MCP_LOCAL_AUTH_MODE, localAuthToken);
  let endpointIdentity = process.env.MCP_ENDPOINT_IDENTITY?.trim() || undefined;
  let controlPlaneUrl = parseControlPlaneUrl(process.env.MCP_CONTROL_PLANE_URL);
  const controlPlaneTimeoutMs = parseControlPlaneTimeout(process.env.MCP_CONTROL_PLANE_TIMEOUT_MS);
  let projectsCloudUrl = parseProjectsCloudUrl(process.env.MCP_PROJECTS_CLOUD_URL);
  const projectsCloudTimeoutMs = parseProjectsCloudTimeout(process.env.MCP_PROJECTS_CLOUD_TIMEOUT_MS);
  let googleAccountBindingFile = parseAbsoluteLocalJsonPath(
    process.env.MCP_GOOGLE_ACCOUNT_BINDING_FILE,
    "MCP_GOOGLE_ACCOUNT_BINDING_FILE",
  );
  let capabilityPolicyV2: ControlAuthoritySnapshotV2 | undefined;
  const rawCapabilityPolicyV2 = process.env.MCP_CAPABILITY_POLICY_V2_JSON?.trim();
  if (rawCapabilityPolicyV2) {
    try {
      capabilityPolicyV2 = parseControlAuthoritySnapshotV2(JSON.parse(rawCapabilityPolicyV2));
    } catch {
      throw new Error("MCP_CAPABILITY_POLICY_V2_JSON must be a valid authoritative V2 policy.");
    }
  }

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    switch (token) {
      case "--root":
        root = argv[index + 1] ?? "";
        index += 1;
        break;
      case "--port":
        port = parsePort(argv[index + 1]);
        index += 1;
        break;
      case "--host":
        host = argv[index + 1] ?? "";
        index += 1;
        break;
      case "--allowed-host":
        allowedHosts.push(argv[index + 1] ?? "");
        index += 1;
        break;
      case "--root-map":
        configuredRoots.push(parseRootMapping(argv[index + 1] ?? ""));
        index += 1;
        break;
      case "--device-repo-mappings-file":
        deviceRepoMappingsFile = parseAbsoluteLocalJsonPath(
          argv[index + 1] ?? "",
          "--device-repo-mappings-file",
        );
        index += 1;
        break;
      case "--local-root-approvals-file":
        localRootApprovalsFile = parseAbsoluteLocalJsonPath(
          argv[index + 1] ?? "",
          "--local-root-approvals-file",
        );
        index += 1;
        break;
      case "--project-targets-file":
        projectTargetsFile = parseAbsoluteLocalJsonPath(
          argv[index + 1] ?? "",
          "--project-targets-file",
        );
        index += 1;
        break;
      case "--codex-config-diagnostics-file":
        codexConfigDiagnosticsFile = parseAbsoluteLocalJsonPath(
          argv[index + 1] ?? "",
          "--codex-config-diagnostics-file",
        );
        index += 1;
        break;
      case "--unsafe-allow-public-bind":
        allowPublicBind = true;
        break;
      case "--controlled":
        controlledMode = true;
        break;
      case "--cloudflare-access-exchange":
        accessExchangeMode = true;
        break;
      case "--local-auth-token-file":
        if (!argv[index + 1]?.trim()) {
          throw new Error("Missing value for --local-auth-token-file.");
        }
        localAuthToken = parseLocalAuthToken(undefined, argv[index + 1]);
        index += 1;
        break;
      case "--endpoint-identity":
        endpointIdentity = (argv[index + 1] ?? "").trim();
        index += 1;
        break;
      case "--control-plane-url":
        controlPlaneUrl = parseControlPlaneUrl(argv[index + 1] ?? "");
        index += 1;
        break;
      case "--projects-cloud-url":
        projectsCloudUrl = parseProjectsCloudUrl(argv[index + 1] ?? "");
        index += 1;
        break;
      case "--google-account-binding-file":
        googleAccountBindingFile = parseAbsoluteLocalJsonPath(
          argv[index + 1] ?? "",
          "--google-account-binding-file",
        );
        index += 1;
        break;
      default:
        throw new Error(`Unknown argument: ${token}`);
    }
  }

  if (!host) {
    throw new Error("Missing value for --host");
  }

  const loopbackHost = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (!loopbackHost && (port === MANAGED_RUNTIME_PORT || !allowPublicBind)) {
    throw new Error(
      `Refusing to bind to ${host} without --unsafe-allow-public-bind. Managed runtime is always loopback-only.`,
    );
  }

  if (accessExchangeMode) {
    controlledMode = true;
    if (!endpointIdentity || !/^[A-Za-z0-9_-]{16,256}$/.test(endpointIdentity)) {
      throw new Error("Access exchange mode requires a valid --endpoint-identity or MCP_ENDPOINT_IDENTITY.");
    }
    if (!controlPlaneUrl) {
      throw new Error("Access exchange mode requires --control-plane-url or MCP_CONTROL_PLANE_URL.");
    }
    if (!controlPlaneUrl.startsWith("https://")) {
      throw new Error("Access exchange mode requires an HTTPS control-plane URL.");
    }
  }

  if (controlledMode && !controlPlaneUrl) {
    throw new Error("Controlled mode requires --control-plane-url or MCP_CONTROL_PLANE_URL.");
  }

  // Resolve this after CLI parsing so a token supplied by
  // `--local-auth-token-file` cannot be combined with Cloudflare Access mode.
  const pluginMcpOAuth = resolvePluginMcpOAuth({ host, port });
  if (pluginMcpOAuth) {
    if (port !== MANAGED_RUNTIME_PORT) {
      throw new Error(`Plugin human-bearer mode is only valid on the managed MCP port ${MANAGED_RUNTIME_PORT}.`);
    }
    if (accessExchangeMode) {
      throw new Error("Plugin human-bearer mode cannot be combined with Cloudflare access-exchange mode.");
    }
    controlledMode = true;
  }
  const cloudflareAccessAuth = parseCloudflareAccessAuth(localAuthMode, localAuthToken, Boolean(pluginMcpOAuth));

  if ((localAuthToken || localAuthMode === CLOUDFLARE_ACCESS_MODE) && port !== LEGACY_LOCAL_PORT) {
    throw new Error(
      `Local mcp-local authentication is only valid on port ${LEGACY_LOCAL_PORT}; managed authority belongs on port ${MANAGED_RUNTIME_PORT}.`,
    );
  }

  const expandedRoot = expandHome(root);
  const fallbackRoot = {
    alias: DEFAULT_ROOT_ALIAS,
    path: expandedRoot,
    rootLabel: DEFAULT_ROOT_LABEL,
  };
  const roots =
    configuredRoots.length > 0
      ? configuredRoots
      : [fallbackRoot];

  const seenAliases = new Set<string>();
  const seenCanonicalPaths = new Set<string>();
  for (const configuredRoot of roots) {
    if (seenAliases.has(configuredRoot.alias)) {
      throw new Error(`Duplicate root alias: ${configuredRoot.alias}`);
    }
    seenAliases.add(configuredRoot.alias);
    let canonicalConfiguredPath = path.resolve(configuredRoot.path);
    try { canonicalConfiguredPath = fs.realpathSync.native(canonicalConfiguredPath); } catch { /* startup reports missing roots separately */ }
    if (seenCanonicalPaths.has(canonicalConfiguredPath)) {
      throw new Error(`Duplicate root path: ${configuredRoot.path}`);
    }
    seenCanonicalPaths.add(canonicalConfiguredPath);

    if (
      isDangerousRootCandidate(configuredRoot.path) &&
      !(port === LEGACY_LOCAL_PORT && hasExplicitPrivateDirectoryReadScope(configuredRoot, projectTargetsFile))
    ) {
      throw new Error(
        `Refusing to use dangerous root path: ${path.resolve(configuredRoot.path)}`,
      );
    }
  }

  return {
    profileName: DEFAULT_PROFILE_NAME,
    root: roots[0].path,
    rootLabel: roots.length > 1 ? MULTI_ROOT_LABEL : roots[0].rootLabel,
    roots,
    explicitConfiguredRoots: [...configuredRoots],
    fallbackRoot,
    activeStartupRoots: roots,
    deviceRepoMappingsFile,
    localRootApprovalsFile,
    projectTargetsFile,
    codexConfigDiagnosticsFile,
    explicitRootMappingsConfigured: configuredRoots.length > 0,
    port,
    host,
    allowedHosts: allowedHosts
      .map(hostname => hostname.trim())
      .filter(Boolean),
    allowPublicBind,
    mcpPath: DEFAULT_MCP_PATH,
    maxFileBytes: 256 * 1024,
    maxOutputBytes: 64 * 1024,
    maxSearchResults: 50,
    maxQueryLength: 256,
    readPreviewBytes: 8 * 1024,
    maxPreviewBytesPerMatch: 512,
    maxStructuredContentBytes: 64 * 1024,
    controlledMode,
    accessExchangeMode,
    localAuthMode,
    localAuthToken,
    cloudflareAccessAuth,
    pluginMcpOAuth,
    endpointIdentity,
    controlPlaneUrl,
    controlPlaneTimeoutMs,
    projectsCloudUrl,
    projectsCloudTimeoutMs,
    googleAccountBindingFile,
    capabilityPolicyV2,
  };
}
