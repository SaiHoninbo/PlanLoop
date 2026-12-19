import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpServer as ModernMcpServer } from "@modelcontextprotocol/server";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import type { IncomingHttpHeaders, Server as HttpServer } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { evaluateCapabilityPolicyV2, isManagedRepositoryTool, MANAGED_REPOSITORY_CAPABILITY_HEADER, requiredCapabilitiesForOperation, type ControlAuthoritySnapshot, type FormalRuntimeObservation } from "@planloop/shared-contracts";
import { LEGACY_LOCAL_PORT, MANAGED_RUNTIME_PORT, parseConfig, type AppConfig } from "./config.js";
import { MCP_EXPRESS_JSON_LIMIT, MCP_MAX_REQUEST_BODY_BYTES, MCP_MAX_TOOL_INPUT_ELEMENTS } from "./mcpRequestLimits.js";
import {
  buildSafeDeviceRepoMappingsOverview,
} from "./deviceRepoMappings.js";
import { createControlledPolicyContext, createPolicyContext, PolicyError, type PolicyContext } from "./policy.js";
import {
  ControlledAuthorityError,
  createMcpTraceChannel,
  parseCapabilityBearer,
  parseCloudflareAccessAssertion,
  type McpTraceChannel,
} from "./controlledAuthority.js";
import { HttpControlPlaneClient, type ControlPlaneClient, type McpTraceContext } from "./controlPlaneClient.js";
import {
  buildHealthPayload,
  buildStatusPayload,
  SERVER_NAME,
  SERVER_VERSION,
} from "./status.js";
import { activateApprovedStartupRoots } from "./startupRootActivation.js";
import {
  renderArtifactsPage,
  renderDecisionDebtPage,
  renderEvidencePage,
  renderGatesPage,
  renderRunDetailPage,
  renderRunsPage,
} from "./console/level1ReadonlyViewer.js";
import { registerListDirTool } from "./tools/listDir.js";
import { registerReadFileTool } from "./tools/readFile.js";
import { registerReadFilesTool } from "./tools/readFiles.js";
import { registerReviewSkillsTools } from "./tools/reviewSkills.js";
import { registerSearchTextTool } from "./tools/searchText.js";
import { registerRepositorySelectionTools } from "./tools/repositorySelection.js";
import { registerRepositoryGitSnapshotTool } from "./tools/repositoryGitSnapshot.js";
import { observeDesktopRootReadAnchors, observeReadAnchors, observeRegisteredWriterReadAnchors, type ReadObservationAnchors } from "./orchestrator/readonlyGitObservation.js";
import { registerPlanloopSemanticTools } from "./tools/planloopSemantic.js";
import { registerPmInteractiveSurface } from "./apps/pmInteractiveSurface.js";
import { registerGenesisAdmissionHandoff } from "./apps/genesisAdmissionHandoff.js";
import { registerGenesisAdmissionIntentTool } from "./tools/genesisAdmissionIntent.js";
import { registerEngineeringWorkStatusTool } from "./tools/engineeringWorkStatus.js";
import { buildProjectsMcpServer, parseProjectsBearer, PROJECTS_MCP_PATH } from "./projects/projectsMcp.js";
import { ProjectsCloudClient, ProjectsCloudError } from "./projects/projectsCloudClient.js";
import { EngineeringIntentCloudClient, EngineeringIntentCloudError } from "./pm/engineeringIntentCloudClient.js";
import { createCloudflareAccessEngineeringIntentClient } from "./pm/cloudflareAccessEngineeringIntentClient.js";
import { ENGINEERING_INTENT_TOOL_NAMES, PLUGIN_PM_DRAFT_CREATE_OPERATION, PLUGIN_PM_DRAFT_CREATE_TOOL_NAME, registerEngineeringIntentTools, registerPluginPmDraftCreateTool, type EngineeringIntentMcpContext, type PluginPmDraftCreateContext } from "./pm/engineeringIntentMcp.js";
import { mountEngineeringIntentRoutes } from "./pm/engineeringIntentHttp.js";
import { resolveEngineeringIntentMcpOAuth, type EngineeringIntentMcpOAuthConfig } from "./pm/engineeringIntentOAuth.js";
import { createLegacyProtocolAdapter } from "./protocolAdapter.js";
import { requestedReadModeCounts, requestedTaskCorrelationDigests, summarizeMcpToolResponsePayload, type McpReadModeCounts, type McpToolResponseMetrics, type RequestedTaskCorrelationDigests } from "./mcpTraceMetrics.js";
import {
  createModernProtocolHandler,
  isModernProtocolRequest,
  isModernRuntimeEnabled,
  validateProtocolVersionHeader,
  writeProtocolVersionHeaderError,
  writeModernRuntimeDisabled,
} from "./modernProtocolAdapter.js";
import {
  applyReadonlyToolContract,
  buildToolSurfaceStatusReadback,
  FROZEN_TOOL_NAMES,
  type ToolSurfaceStatusReadback,
} from "./toolSurface.js";
import { localAuthTokenMatches } from "./localAuth.js";
import {
  buildCloudflareResourceMetadata,
  buildCloudflareResourceMetadataUri,
  buildCloudflareWwwAuthenticate,
  cloudflareAccessAssertionMatches,
} from "./cloudflareAccessAuth.js";
import {
  buildPluginResourceMetadata,
  buildPluginWwwAuthenticate,
  parsePluginHumanBearer,
} from "./pluginAuth.js";

const LOCALHOST_CONSOLE_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const REPOSITORY_ALIAS_HEADER = "x-planloop-repository-alias";
const DESKTOP_ANCHOR_BRIDGE_PATH = "/internal/readonly-observation-anchors";
const DESKTOP_ANCHOR_BRIDGE_TOKEN_ENV = "PLANLOOP_MCP_DESKTOP_ANCHOR_BRIDGE_TOKEN";
// Capture the Desktop-only bearer before starting any child process. Keeping
// it out of process.env prevents Git and other subprocesses from inheriting it.
const desktopAnchorBridgeBearer = process.env[DESKTOP_ANCHOR_BRIDGE_TOKEN_ENV];
delete process.env[DESKTOP_ANCHOR_BRIDGE_TOKEN_ENV];
const DESKTOP_ANCHOR_BRIDGE_MAX_REQUEST_BYTES = 4 * 1024;
const DESKTOP_ANCHOR_BRIDGE_MAX_RESPONSE_BYTES = 8 * 1024;

function parseRequestedRepositoryAlias(value: string | string[] | undefined): string {
  if (typeof value !== "string") {
    throw new ControlledAuthorityError("REPOSITORY_SELECTION_REQUIRED", "An explicit repository alias is required.", 403);
  }
  const alias = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(alias)) {
    throw new ControlledAuthorityError("REPOSITORY_ALIAS_INVALID", "Repository alias is invalid.", 400);
  }
  return alias;
}

function extractToolRepositoryAlias(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const request = body as { method?: unknown; params?: unknown };
  if (request.method !== "tools/call" || !request.params || typeof request.params !== "object") return undefined;
  const params = request.params as { arguments?: unknown };
  if (!params.arguments || typeof params.arguments !== "object" || Array.isArray(params.arguments)) return undefined;
  const raw = (params.arguments as Record<string, unknown>).repository_alias;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw new ControlledAuthorityError("REPOSITORY_ALIAS_INVALID", "repository_alias must be a string.", 400);
  }
  return parseRequestedRepositoryAlias(raw);
}

function extractToolCallTraceContext(body: unknown): { callId?: string; toolName?: string; readModeCounts?: McpReadModeCounts } & RequestedTaskCorrelationDigests {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const request = body as { id?: unknown; method?: unknown; params?: unknown };
  if (request.method !== "tools/call" || !request.params || typeof request.params !== "object" || Array.isArray(request.params)) return {};
  const callId = typeof request.id === "string" && /^[A-Za-z0-9._:-]{1,128}$/u.test(request.id)
    ? request.id
    : typeof request.id === "number" && Number.isFinite(request.id)
      ? String(request.id)
      : undefined;
  const params = request.params as { name?: unknown; arguments?: unknown };
  const rawName = params.name;
  const toolName = typeof rawName === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(rawName)
    ? rawName
    : undefined;
  const readModeCounts = requestedReadModeCounts(toolName, params.arguments);
  const correlationDigests = requestedTaskCorrelationDigests(params.arguments);
  return { callId, toolName, ...(readModeCounts ? { readModeCounts } : {}), ...correlationDigests };
}

function responseChunkByteLength(chunk: unknown, encoding: unknown): number {
  if (typeof chunk === "string") {
    const selectedEncoding = typeof encoding === "string" ? encoding as BufferEncoding : "utf8";
    return Buffer.byteLength(chunk, selectedEncoding);
  }
  if (Buffer.isBuffer(chunk)) return chunk.byteLength;
  if (ArrayBuffer.isView(chunk)) return chunk.byteLength;
  return 0;
}

function normalizedRequestJsonByteLength(body: unknown): number | undefined {
  try {
    const serialized = JSON.stringify(body);
    return typeof serialized === "string" ? Buffer.byteLength(serialized, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

function extractPmBootstrapRequest(body: unknown): { intentId: string; workspaceId: string } | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const request = body as { method?: unknown; params?: unknown };
  if (request.method !== "tools/call" || !request.params || typeof request.params !== "object" || Array.isArray(request.params)) return undefined;
  const params = request.params as { name?: unknown; arguments?: unknown };
  if (params.name !== "planloop_context_get" || !params.arguments || typeof params.arguments !== "object" || Array.isArray(params.arguments)) return undefined;
  const args = params.arguments as Record<string, unknown>;
  if (typeof args.intent_id !== "string" || typeof args.workspace_id !== "string") return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(args.intent_id) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(args.workspace_id)) return undefined;
  return { intentId: args.intent_id, workspaceId: args.workspace_id };
}

export type RequestPolicyContext = Awaited<ReturnType<typeof createPolicyContext>>;

export interface DesktopAnchorBridgeResult {
  readonly httpStatus: number;
  readonly body: ReadObservationAnchors | { readonly error: string };
}

function isLoopbackPeer(value: string | undefined): boolean {
  return value === "127.0.0.1" || value === "::1" || value === "::ffff:127.0.0.1" || value === "[::1]";
}

function isLoopbackHost(value: string | undefined, port: number): boolean {
  if (!value) return false;
  const host = value.trim().toLowerCase();
  return host === "127.0.0.1" || host === `127.0.0.1:${port}`
    || host === "localhost" || host === `localhost:${port}`
    || host === "[::1]" || host === `[::1]:${port}`;
}

function notProvenReadObservationAnchors(observedAt = new Date().toISOString()): ReadObservationAnchors {
  return {
    observedAt,
    scope: "FILE_AFTER_READ",
    headAnchor: null,
    statusDigest: null,
    statusDigestScope: "UNAVAILABLE",
    observationId: null,
    observationCoherence: "NOT_PROVEN",
    gitProbeStatus: "FAILED",
    worktreeIdentity: { status: "NOT_PROVEN", pathDigest: null, device: null, inode: null },
  };
}

function validBridgeBearerToken(value: string | undefined): value is string {
  return typeof value === "string" && value.length >= 32 && value.length <= 256 && /^[A-Za-z0-9_-]+$/u.test(value);
}

/**
 * Desktop-only bridge for one configured managed root and, when bound to an
 * active writer lease by Desktop, its registered writer worktree. The caller
 * can never supply a path. The short-lived bearer is passed in process environment by Desktop
 * for this managed runtime only and is not the 8787 local-auth token.
 */
export async function resolveDesktopReadObservationAnchorsBridge(input: {
  readonly config: AppConfig;
  readonly context: PolicyContext;
  readonly body: unknown;
  readonly host: string | undefined;
  readonly remoteAddress: string | undefined;
  readonly authorization: string | string[] | undefined;
  readonly bearerToken: string | undefined;
  readonly observe?: typeof observeReadAnchors;
}): Promise<DesktopAnchorBridgeResult> {
  const reject = (httpStatus: number, error: string): DesktopAnchorBridgeResult => ({ httpStatus, body: { error } });
  const token = input.bearerToken;
  if (input.config.port !== MANAGED_RUNTIME_PORT || input.config.host !== "127.0.0.1"
    || input.context.serverMode !== "controlled_readonly" || input.context.roots.length !== 1
    || !validBridgeBearerToken(token)) {
    return reject(404, "READ_OBSERVATION_BRIDGE_UNAVAILABLE");
  }
  if (!isLoopbackPeer(input.remoteAddress) || !isLoopbackHost(input.host, MANAGED_RUNTIME_PORT)) {
    return reject(403, "READ_OBSERVATION_BRIDGE_LOOPBACK_REQUIRED");
  }
  const authHeaders: IncomingHttpHeaders = { authorization: Array.isArray(input.authorization) ? input.authorization[0] : input.authorization };
  if (!localAuthTokenMatches(authHeaders, token)) return reject(401, "READ_OBSERVATION_BRIDGE_AUTH_REQUIRED");

  let bodySize: number;
  try {
    bodySize = Buffer.byteLength(JSON.stringify(input.body), "utf8");
  } catch {
    return reject(400, "READ_OBSERVATION_BRIDGE_REQUEST_INVALID");
  }
  if (bodySize > DESKTOP_ANCHOR_BRIDGE_MAX_REQUEST_BYTES) return reject(413, "READ_OBSERVATION_BRIDGE_REQUEST_TOO_LARGE");
  if (!input.body || typeof input.body !== "object" || Array.isArray(input.body)) return reject(400, "READ_OBSERVATION_BRIDGE_REQUEST_INVALID");
  const body = input.body as Record<string, unknown>;
  if ("writerWorktreeIdentity" in body || "writerLease" in body || "expectedHead" in body) {
    const exactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
      Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
    const identity = body.writerWorktreeIdentity;
    const lease = body.writerLease;
    if (!exactKeys(body, ["repositoryAlias", "writerWorktreeIdentity", "expectedHead", "writerLease"])
      || !identity || typeof identity !== "object" || Array.isArray(identity)
      || !lease || typeof lease !== "object" || Array.isArray(lease)
      || !exactKeys(identity as Record<string, unknown>, ["pathDigest", "device", "inode"])
      || !exactKeys(lease as Record<string, unknown>, ["id", "epoch", "fencingToken"])) {
      return reject(400, "READ_OBSERVATION_BRIDGE_REQUEST_INVALID");
    }
    const writer = identity as Record<string, unknown>;
    const authority = lease as Record<string, unknown>;
    if (typeof writer.pathDigest !== "string" || !/^[a-f0-9]{64}$/u.test(writer.pathDigest)
      || typeof writer.device !== "string" || !/^\d{1,32}$/u.test(writer.device)
      || typeof writer.inode !== "string" || !/^\d{1,32}$/u.test(writer.inode)
      || typeof body.expectedHead !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(body.expectedHead)
      || typeof authority.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(authority.id)
      || typeof authority.epoch !== "number" || !Number.isSafeInteger(authority.epoch) || authority.epoch < 1
      || typeof authority.fencingToken !== "number" || !Number.isSafeInteger(authority.fencingToken) || authority.fencingToken < 1) {
      return reject(400, "READ_OBSERVATION_BRIDGE_IDENTITY_INVALID");
    }
    let alias: string;
    try {
      alias = parseRequestedRepositoryAlias(typeof body.repositoryAlias === "string" ? body.repositoryAlias : undefined);
    } catch {
      return reject(400, "READ_OBSERVATION_BRIDGE_REPOSITORY_INVALID");
    }
    const root = input.context.rootByAlias.get(alias);
    if (!root || root.alias !== alias || !path.isAbsolute(root.rootRealPath)) {
      return reject(403, "READ_OBSERVATION_BRIDGE_ROOT_NOT_CONFIGURED");
    }
    // The authenticated Desktop checks its active lease before and after this
    // request. MCP verifies repository membership, identity and HEAD itself.
    const observed = await observeRegisteredWriterReadAnchors({
      repositoryRoot: root.rootRealPath,
      writerIdentity: { pathDigest: writer.pathDigest, device: writer.device, inode: writer.inode },
      expectedHead: body.expectedHead,
    });
    return { httpStatus: 200, body: observed ?? notProvenReadObservationAnchors() };
  }
  if (Object.keys(body).length !== 4 || Object.keys(body).some(key => !["repository_alias", "expected_path_digest", "expected_device", "expected_inode"].includes(key))) {
    return reject(400, "READ_OBSERVATION_BRIDGE_REQUEST_INVALID");
  }
  let alias: string;
  try {
    alias = parseRequestedRepositoryAlias(typeof body.repository_alias === "string" ? body.repository_alias : undefined);
  } catch {
    return reject(400, "READ_OBSERVATION_BRIDGE_REPOSITORY_INVALID");
  }
  if (typeof body.expected_path_digest !== "string" || !/^[a-f0-9]{64}$/u.test(body.expected_path_digest)
    || typeof body.expected_device !== "string" || !/^\d{1,32}$/u.test(body.expected_device)
    || typeof body.expected_inode !== "string" || !/^\d{1,32}$/u.test(body.expected_inode)) {
    return reject(400, "READ_OBSERVATION_BRIDGE_IDENTITY_INVALID");
  }
  const configuredRoot = input.context.rootByAlias.get(alias);
  if (!configuredRoot || configuredRoot.alias !== alias || !path.isAbsolute(configuredRoot.rootRealPath)) {
    return reject(403, "READ_OBSERVATION_BRIDGE_ROOT_NOT_CONFIGURED");
  }

  let anchors: ReadObservationAnchors;
  try {
    anchors = (await (input.observe ?? observeDesktopRootReadAnchors)(configuredRoot.rootRealPath))
      ?? notProvenReadObservationAnchors();
  } catch {
    return { httpStatus: 200, body: notProvenReadObservationAnchors() };
  }
  const identity = anchors.worktreeIdentity;
  if (identity.status !== "PROVEN"
    || identity.pathDigest?.toLowerCase() !== body.expected_path_digest
    || identity.device !== body.expected_device
    || identity.inode !== body.expected_inode) {
    anchors = notProvenReadObservationAnchors(anchors.observedAt);
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(anchors);
  } catch {
    return reject(500, "READ_OBSERVATION_BRIDGE_RESULT_INVALID");
  }
  if (Buffer.byteLength(encoded, "utf8") > DESKTOP_ANCHOR_BRIDGE_MAX_RESPONSE_BYTES) {
    return reject(413, "READ_OBSERVATION_BRIDGE_RESULT_TOO_LARGE");
  }
  return { httpStatus: 200, body: anchors };
}

/**
 * Enforce the Cloud-issued V2 policy at the formal managed request boundary.
 * The policy is deliberately checked only for tools/call on the formal 8888
 * plugin lane; legacy 8787 and discovery/bootstrap requests retain their
 * existing compatibility semantics and can never satisfy this gate.
 */
export function enforceFormalCapabilityPolicy(
  body: unknown,
  context: RequestPolicyContext,
  toolName: string | undefined,
): void {
  if (
    context.config.port !== MANAGED_RUNTIME_PORT ||
    !context.config.pluginMcpOAuth ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    (body as { method?: unknown }).method !== "tools/call"
  ) {
    return;
  }
  if (!toolName) throw new PolicyError("CAPABILITY_OPERATION_UNMAPPED", "Formal managed MCP requests require a valid mapped operation.");
  const operation = toolName === PLUGIN_PM_DRAFT_CREATE_TOOL_NAME
    ? PLUGIN_PM_DRAFT_CREATE_OPERATION
    : `mcp.${toolName}`;
  const requiredCapabilities = requiredCapabilitiesForOperation(operation);
  if (!requiredCapabilities) {
    throw new PolicyError("CAPABILITY_OPERATION_UNMAPPED", `Formal managed MCP operation is not mapped: ${toolName}.`);
  }
  const policy = context.capabilityPolicyV2;
  if (!policy) {
    throw new PolicyError(
      "CAPABILITY_POLICY_REQUIRED",
      "Formal managed MCP requests require an authoritative V2 capability policy.",
    );
  }
  const authority = context.authority;
  if (!authority) {
    throw new PolicyError(
      "CAPABILITY_AUTHORITY_REQUIRED",
      "Formal managed MCP requests require a request-scoped Cloud authority.",
    );
  }
  const requestIdentity = {
    workspaceId: authority.workspaceId,
    sessionId: authority.sessionId,
    deviceId: authority.deviceId,
    repositoryId: authority.repositoryId,
    goalRef: authority.activeGoalRef,
    authorityRevision: authority.authorityRevision,
  };
  const denied = requiredCapabilities
    .map(capabilityId => evaluateCapabilityPolicyV2(policy, { capabilityId, ...requestIdentity }))
    .find(decision => !decision.allowed);
  if (denied) {
    throw new PolicyError(
      "CAPABILITY_POLICY_DENIED",
      `Formal managed MCP request denied by authoritative capability policy (${denied.reason}).`,
    );
  }
}

function requestCapabilityAllows(context: RequestPolicyContext, operation: string): boolean {
  const requiredCapabilities = requiredCapabilitiesForOperation(operation);
  const policy = context.capabilityPolicyV2;
  const authority = context.authority;
  if (!requiredCapabilities || !policy || !authority) return false;
  const requestIdentity = {
    workspaceId: authority.workspaceId,
    sessionId: authority.sessionId,
    deviceId: authority.deviceId,
    repositoryId: authority.repositoryId,
    goalRef: authority.activeGoalRef,
    authorityRevision: authority.authorityRevision,
  };
  return requiredCapabilities.every(capabilityId => evaluateCapabilityPolicyV2(policy, { capabilityId, ...requestIdentity }).allowed);
}

/**
 * Attach a verified Cloud Goal/repository binding only to the current semantic
 * request.  The capability and readback never enter persistent policy state;
 * failures deliberately leave the semantic provider in its conservative
 * NOT_MATERIALIZED / NOT_PROVEN state.
 */
async function attachAuthoritativeGoalReadback(
  context: RequestPolicyContext,
  controlPlaneClient: ControlPlaneClient,
  capabilityToken: string,
  authority: ControlAuthoritySnapshot,
  toolName: string | undefined,
  traceContext: McpTraceContext,
): Promise<RequestPolicyContext> {
  // The semantic Goal readback and the PM delivery readback both need the
  // same request-scoped Cloud binding proof.  Do not infer it from local
  // process state; only the validated control-plane readback can make the
  // formal runtime projection coherent.
  if (toolName !== "planloop_goal_state_get" && toolName !== "planloop_context_get") return context;
  // Older embedded clients may not expose the optional readback route yet.
  // Preserve their existing fail-closed behavior instead of turning a
  // missing adapter method into a transport error.
  if (typeof controlPlaneClient.getAuthoritativeGoalRepoBindingReadback !== "function") return context;
  try {
    const readback = await controlPlaneClient.getAuthoritativeGoalRepoBindingReadback(
      capabilityToken,
      authority.sessionId,
      traceContext,
    );
    // Cloud validates these identities before issuing the response. Keep the
    // same request-local guard here so a mismatched response can never be
    // projected even if a dependency is replaced or a transport is faulty.
    if (
      readback.binding.sessionId !== authority.sessionId ||
      readback.binding.workspaceId !== authority.workspaceId ||
      readback.binding.repositoryId !== authority.repositoryId ||
      readback.binding.authorityRevision !== authority.authorityRevision ||
      readback.binding.legacyActiveGoalRef !== authority.activeGoalRef
    ) {
      throw new ControlledAuthorityError("CAPABILITY_STALE", "Authoritative Goal readback does not match the verified capability.", 401);
    }
    return { ...context, authoritativeGoalReadback: readback };
  } catch (error) {
    // A missing, stale, rejected, malformed, or unavailable Cloud binding is
    // not a reason to fail the readonly semantic request.  Without a valid
    // request-scoped readback the provider must remain non-authoritative.
    if (error instanceof ControlledAuthorityError) return context;
    throw error;
  }
}

function isRepositoryDiscoveryRequest(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const request = body as { method?: unknown; params?: unknown };
  if (request.method === "initialize" || request.method === "tools/list" || request.method === "notifications/initialized") return true;
  if (request.method !== "tools/call" || !request.params || typeof request.params !== "object") return false;
  const name = (request.params as { name?: unknown }).name;
  return name === "list_repositories" || name === "resolve_repository";
}

function parsePmCloudOrigin(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("MCP_LOCAL_PM_CLOUD_ORIGIN must be an absolute HTTPS origin"); }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash || url.origin !== raw) {
    throw new Error("MCP_LOCAL_PM_CLOUD_ORIGIN must be a credential-free canonical HTTPS origin");
  }
  return url.origin;
}

function resolveTransportRepositoryAlias(body: unknown, header: string | string[] | undefined): string | undefined {
  const bodyAlias = extractToolRepositoryAlias(body);
  const headerAlias = header === undefined ? undefined : parseRequestedRepositoryAlias(header);
  if (bodyAlias && headerAlias && bodyAlias !== headerAlias) {
    throw new ControlledAuthorityError("REPOSITORY_ALIAS_MISMATCH", "Repository alias header and tool argument do not match.", 400);
  }
  return bodyAlias ?? headerAlias;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderMappingDetails(overview: Awaited<ReturnType<typeof buildSafeDeviceRepoMappingsOverview>>): string {
  if (!overview.configured) {
    return [
      '<aside class="detail-panel">',
      "  <h3>Local Device Repo Mappings</h3>",
      "  <p>Not configured. Device-local mapping metadata is currently unset.</p>",
      "</aside>",
    ].join("\n");
  }

  const metrics = [
    ["Configured", "yes"],
    ["Schema version", String(overview.schemaVersion ?? 1)],
    ["Total mappings", String(overview.totalMappings)],
    ["Active mappings", String(overview.activeMappings)],
    ["Issue mappings", String(overview.issueMappings)],
  ]
    .map(([label, value]) => `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</li>`)
    .join("");

  const mappingRows =
    overview.mappings.length === 0
      ? "<li>No mappings declared.</li>"
      : overview.mappings
          .map(summary => {
            return [
              "<li>",
              `<strong>${escapeHtml(summary.alias)}</strong>`,
              `<div>logical repo: ${escapeHtml(summary.logicalRepoId)}</div>`,
              `<div>workspace: ${escapeHtml(summary.workspaceId)}</div>`,
              `<div>device: ${escapeHtml(summary.deviceId)}</div>`,
              `<div>effective status: ${escapeHtml(summary.status)}</div>`,
              `<div>path configured: ${escapeHtml(String(summary.pathConfigured))}</div>`,
              `<div>updated: ${escapeHtml(summary.updatedAt)}</div>`,
              "</li>",
            ].join("");
          })
          .join("");

  return [
    '<aside class="detail-panel">',
    "  <h3>Local Device Repo Mappings</h3>",
    "  <p>Safe local metadata only. Absolute paths and mapping-file paths remain hidden.</p>",
    `  <ul>${metrics}</ul>`,
    "  <h3>Declared Mappings</h3>",
    `  <ul>${mappingRows}</ul>`,
    "</aside>",
  ].join("\n");
}

async function renderReadonlyConsole(
  policyContext: Awaited<ReturnType<typeof createPolicyContext>>,
  toolSurface: ToolSurfaceStatusReadback,
): Promise<string> {
  const status = buildStatusPayload(policyContext, toolSurface);
  const deviceRepoMappings = await buildSafeDeviceRepoMappingsOverview(
    policyContext.config.deviceRepoMappingsFile,
  );
  const modePills = [
    "Local only",
    "Readonly",
    "Metadata only",
  ];
  const routeItems = [
    ["Canonical route", "/console"],
    ["Compatibility route", "/"],
    ["Machine-readable status", "/status"],
    ["Liveness check", "/health"],
  ];
  const boundaryItems = [
    "Localhost-only surface",
    "Filesystem and context tools remain readonly",
    "The optional Cloud PM tool creates INTENT_DRAFT only",
    "No Writer or execution authority",
    "No approval authority",
    "No root management controls",
  ];
  const nextGateItems = [
    "Use /status for machine-readable metadata",
    "Use /health for liveness checks",
    "Human approval remains required for mutating work",
    "A separate execution gate remains required before any file changes",
  ];
  const summaryItems = [
    ["Mode", status.mode],
    ["Server", `${status.server.name} ${status.server.version}`],
    ["Active profile", status.active_profile.name],
    ["Root label", status.active_profile.root_label],
  ];
  const telemetryItems = [
    ["MCP path", status.transport.mcp_path],
    ["Max file bytes", String(status.limits.max_file_bytes)],
    ["Max output bytes", String(status.limits.max_output_bytes)],
    ["Max search results", String(status.limits.max_search_results)],
    ["Max query length", String(status.limits.max_query_length)],
    ["Root exists", String(status.audit.root_exists)],
    ["Root is directory", String(status.audit.root_is_directory)],
    ["Realpath resolved", String(status.audit.root_realpath_resolved)],
    ["Deny pattern count", String(status.audit.deny_pattern_count)],
  ];
  const toolSurfaceItems = [
    ["Algorithm", status.tool_surface.descriptor_fingerprint.algorithm],
    ["Descriptor digest", status.tool_surface.descriptor_fingerprint.digest],
    ["Tool count", String(status.tool_surface.descriptor_fingerprint.tool_count)],
    ["Readonly annotations", "read-only / non-destructive / idempotent / closed-world"],
    ["Cloud PM draft tool", status.tool_surface.pm_write_surface.configured ? PLUGIN_PM_DRAFT_CREATE_TOOL_NAME : "not configured"],
    ["PM draft grants execution", String(status.tool_surface.pm_write_surface.grants_execution)],
    ["Project targets", status.runtime_diagnosis.project_targets_state],
  ];
  const modePillMarkup = modePills
    .map(item => `<li>${escapeHtml(item)}</li>`)
    .join("");
  const summaryCards = summaryItems
    .map(([label, value]) => {
      return `          <div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
    })
    .join("\n");
  const telemetryList = telemetryItems
    .map(([label, value]) => {
      return `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</li>`;
    })
    .join("");
  const toolSurfaceList = toolSurfaceItems
    .map(([label, value]) => {
      return `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</li>`;
    })
    .join("");
  const routeList = routeItems
    .map(([label, value]) => {
      return `<li><strong>${escapeHtml(label)}:</strong> <code>${escapeHtml(value)}</code></li>`;
    })
    .join("");
  const boundaryList = boundaryItems
    .map(item => `<li>${escapeHtml(item)}</li>`)
    .join("");
  const nextGateList = nextGateItems
    .map(item => `<li>${escapeHtml(item)}</li>`)
    .join("");

  const mappingPanel = renderMappingDetails(deviceRepoMappings);

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    "  <title>Readonly Operator Console</title>",
    "  <style>",
    "    :root { color-scheme: light; }",
    "    * { box-sizing: border-box; }",
    "    body { font-family: \"Iowan Old Style\", \"Palatino Linotype\", serif; margin: 0; background: radial-gradient(circle at top, rgba(197, 167, 107, 0.18), transparent 32%), linear-gradient(180deg, #f6f2e9 0%, #ece3d2 100%); color: #1c1917; }",
    "    main { max-width: 1040px; margin: 0 auto; padding: 48px 24px 64px; }",
    "    .hero { display: grid; gap: 14px; margin-bottom: 24px; }",
    "    .eyebrow { margin: 0; font-size: 0.78rem; letter-spacing: 0.14em; text-transform: uppercase; color: #78716c; }",
    "    h1 { font-size: clamp(2.3rem, 4vw, 3.4rem); line-height: 1; margin: 0; }",
    "    .lede { max-width: 66ch; margin: 0; font-size: 1.04rem; line-height: 1.7; color: #44403c; }",
    "    .mode-pills { display: flex; flex-wrap: wrap; gap: 10px; padding: 0; margin: 0; list-style: none; }",
    "    .mode-pills li { margin: 0; padding: 8px 12px; border: 1px solid #d9ccb3; border-radius: 999px; background: rgba(255, 251, 242, 0.85); font-size: 0.9rem; color: #6b5c45; }",
    "    .notice { display: grid; gap: 8px; padding: 16px 18px; border-radius: 16px; border: 1px solid #dfd1b1; background: linear-gradient(180deg, rgba(255, 250, 240, 0.96) 0%, rgba(251, 243, 222, 0.96) 100%); box-shadow: 0 10px 24px rgba(120, 84, 24, 0.08); }",
    "    .notice strong { font-size: 0.98rem; color: #6b4f1d; }",
    "    .notice p { margin: 0; line-height: 1.6; color: #5b4c36; }",
    "    .layout { display: grid; gap: 20px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); align-items: start; }",
    "    .panel { background: rgba(255, 253, 248, 0.94); border: 1px solid #d6d3d1; border-radius: 18px; padding: 22px; box-shadow: 0 14px 34px rgba(28, 25, 23, 0.08); }",
    "    .panel h2 { margin-top: 0; margin-bottom: 12px; font-size: 1.2rem; }",
    "    .panel p { margin: 0 0 12px; line-height: 1.65; }",
    "    ul { padding-left: 20px; margin: 0; }",
    "    li { margin: 8px 0; line-height: 1.5; }",
    "    .summary { grid-column: 1 / -1; }",
    "    .summary-layout { display: grid; gap: 18px; grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.95fr); align-items: start; }",
    "    .status-grid { display: grid; gap: 14px 20px; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); margin: 0; }",
    "    .status-grid div { padding: 14px 15px; background: linear-gradient(180deg, #faf6ee 0%, #f6f0e2 100%); border-radius: 12px; border: 1px solid #e7e0d0; }",
    "    .status-grid dt { font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.08em; color: #78716c; margin-bottom: 6px; }",
    "    .status-grid dd { margin: 0; font-size: 1.04rem; font-weight: 600; color: #1c1917; }",
    "    .detail-panel { padding: 16px 18px; border-radius: 14px; background: #f8f4eb; border: 1px solid #e6dcc9; }",
    "    .detail-panel h3 { margin: 0 0 10px; font-size: 0.98rem; text-transform: uppercase; letter-spacing: 0.08em; color: #6b5c45; }",
    "    .detail-panel ul { padding-left: 18px; }",
    "    .detail-panel li { margin: 7px 0; }",
    "    .checklist { list-style: none; padding-left: 0; }",
    "    .checklist li { position: relative; padding-left: 18px; }",
    "    .checklist li::before { content: ''; position: absolute; left: 0; top: 0.62em; width: 8px; height: 8px; border-radius: 50%; background: #b7791f; box-shadow: 0 0 0 3px rgba(183, 121, 31, 0.12); }",
    "    code { background: #292524; color: #fafaf9; padding: 2px 6px; border-radius: 6px; font-size: 0.92em; }",
    "    @media (max-width: 760px) { .summary-layout { grid-template-columns: 1fr; } }",
    "    @media (max-width: 640px) { main { padding: 32px 18px 44px; } .mode-pills li { width: 100%; text-align: center; } }",
    "  </style>",
    "</head>",
    "<body>",
    "  <main>",
    '    <section class="hero">',
    "      <p class=\"eyebrow\">Level 0 personal local console</p>",
    "      <h1>Readonly Operator Console</h1>",
    "      <p class=\"lede\">A localhost-only, metadata-only operator surface for reviewing current readonly server context. This page summarizes existing state without adding execution authority, approval authority, or root-management capability.</p>",
    `      <ul class="mode-pills">${modePillMarkup}</ul>`,
    '      <div class="notice">',
    "        <strong>Localhost-only review surface</strong>",
    "        <p><code>/console</code> is the canonical Level 0 route. <code>/</code> remains a compatibility route for the same readonly surface. Neither route adds control actions, root switching, or secret exposure.</p>",
    "      </div>",
    "    </section>",
    '    <div class="layout">',
    '      <section class="panel summary">',
    "        <h2>Status Summary</h2>",
    "        <p>Machine-readable metadata continues to come from <code>/status</code>. This page translates the same readonly context into an operator-readable review surface.</p>",
    '        <div class="summary-layout">',
    '          <dl class="status-grid">',
    summaryCards,
    "          </dl>",
    '          <aside class="detail-panel">',
    "            <h3>Transport and Limits</h3>",
    `            <ul>${telemetryList}</ul>`,
    "            <h3>Tool Surface</h3>",
    "            <p>Human-readable guidance is metadata-only; the machine surface remains the frozen readonly tool surface.</p>",
    `            <ul>${toolSurfaceList}</ul>`,
    "          </aside>",
    mappingPanel,
    "        </div>",
    "      </section>",
    '      <section class="panel">',
    "        <h2>Route Map</h2>",
    "        <p>The Level 0 operator surface stays intentionally narrow. Use the canonical route for direct review and the compatibility route only when older bookmarks or local habits still point to it.</p>",
    `        <ul>${routeList}</ul>`,
    "      </section>",
    '      <section class="panel">',
    "        <h2>Safety Boundary</h2>",
    "        <p>The current Level 0 boundary stays strictly readonly and localhost-only. This surface must not reveal raw root paths, realpath strings, mutable config, secrets, or root-management controls.</p>",
    `        <ul class="checklist">${boundaryList}</ul>`,
    "      </section>",
    '      <section class="panel">',
    "        <h2>Next Gate Guidance</h2>",
    "        <p>Operationally, this page is a handoff and review surface rather than a control plane.</p>",
    `        <ul class="checklist">${nextGateList}</ul>`,
    "      </section>",
    "    </div>",
    "  </main>",
    "</body>",
    "</html>",
  ].join("\n");
}

function isLocalConsoleRequest(req: Request): boolean {
  return LOCALHOST_CONSOLE_HOSTS.has(req.hostname.toLowerCase());
}

async function sendReadonlyConsole(
  req: Request,
  res: Response,
  policyContext: Awaited<ReturnType<typeof createPolicyContext>>,
  toolSurface: ToolSurfaceStatusReadback,
): Promise<void> {
  if (policyContext.config.accessExchangeMode || !isLocalConsoleRequest(req)) {
    res.status(404).type("text/plain").send("Not found.");
    return;
  }

  res.type("html").send(await renderReadonlyConsole(policyContext, toolSurface));
}

async function sendRenderedViewerPage(
  req: Request,
  res: Response,
  renderPage: () => Promise<{ statusCode: number; html: string }>,
  publicControlledMode: boolean,
): Promise<void> {
  if (publicControlledMode || !isLocalConsoleRequest(req)) {
    res.status(404).type("text/plain").send("Not found.");
    return;
  }

  const rendered = await renderPage();
  res.status(rendered.statusCode).type("html").send(rendered.html);
}

function runtimeObservationForContext(policyContext: RequestPolicyContext): {
  formal: FormalRuntimeObservation;
  legacyDiagnostic: FormalRuntimeObservation;
} {
  const isManaged = policyContext.config.port === MANAGED_RUNTIME_PORT;
  return {
    formal: isManaged
      ? {
          port: MANAGED_RUNTIME_PORT,
          present: true,
          health: "PASS",
          managedRuntime: policyContext.config.controlledMode,
          pluginAuthMode: policyContext.config.pluginMcpOAuth ? "human_bearer" : undefined,
          oauthIssuer: policyContext.config.pluginMcpOAuth?.oauthIssuer,
          managedAuthority: policyContext.authority ? "PROVEN" : undefined,
          bindingCoherent: policyContext.authoritativeGoalReadback ? true : undefined,
        }
      : { port: MANAGED_RUNTIME_PORT, present: false, health: "NOT_PROVEN" },
    legacyDiagnostic: policyContext.config.port === LEGACY_LOCAL_PORT
      ? {
          port: LEGACY_LOCAL_PORT,
          present: true,
          health: "PASS",
          pluginAuthMode: policyContext.config.localAuthMode ?? "NONE",
        }
      : { port: LEGACY_LOCAL_PORT, present: false, health: "NOT_PROVEN" },
  };
}

function buildMcpServer(
  policyContext: RequestPolicyContext,
  controlPlaneClient?: ControlPlaneClient,
  traceContext?: McpTraceContext,
  localPm?: EngineeringIntentMcpContext,
  pmDraftCreate?: PluginPmDraftCreateContext,
): McpServer {
  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        logging: {},
      },
      maxToolInputElements: MCP_MAX_TOOL_INPUT_ELEMENTS,
    },
  );

  registerListDirTool(server, policyContext);
  registerReadFileTool(server, policyContext);
  registerReadFilesTool(server, policyContext);
  registerReviewSkillsTools(server);
  registerSearchTextTool(server, policyContext);
  registerRepositorySelectionTools(server, policyContext);
  registerRepositoryGitSnapshotTool(server, policyContext);
  registerPlanloopSemanticTools(server, policyContext, {
    controlPlaneClient,
    capabilityToken: (policyContext as typeof policyContext & { capabilityToken?: string }).capabilityToken,
    traceContext,
    mcpRuntime: runtimeObservationForContext(policyContext),
  });
  registerGenesisAdmissionIntentTool(server, policyContext);
  registerEngineeringWorkStatusTool(server, policyContext, controlPlaneClient, traceContext);
  registerPmInteractiveSurface(server);
  applyReadonlyToolContract(server);
  if (localPm) registerEngineeringIntentTools(server, localPm);
  if (pmDraftCreate && !localPm) registerPluginPmDraftCreateTool(server, pmDraftCreate);

  return server;
}

function buildModernMcpServer(
  policyContext: RequestPolicyContext,
  controlPlaneClient?: ControlPlaneClient,
  traceContext?: McpTraceContext,
  localPm?: EngineeringIntentMcpContext,
  pmDraftCreate?: PluginPmDraftCreateContext,
): ModernMcpServer {
  const server = new ModernMcpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        logging: {},
      },
      maxToolInputElements: MCP_MAX_TOOL_INPUT_ELEMENTS,
    },
  );

  // The tool registrations are transport-neutral.  The v2 server's
  // registerTool surface is intentionally compatible at runtime, while the
  // cast keeps the legacy helper modules independent from v2 internals.
  const compatibleServer = server as unknown as McpServer;
  registerListDirTool(compatibleServer, policyContext);
  registerReadFileTool(compatibleServer, policyContext);
  registerReadFilesTool(compatibleServer, policyContext);
  registerReviewSkillsTools(compatibleServer);
  registerSearchTextTool(compatibleServer, policyContext);
  registerRepositorySelectionTools(compatibleServer, policyContext);
  registerRepositoryGitSnapshotTool(compatibleServer, policyContext);
  registerPlanloopSemanticTools(compatibleServer, policyContext, {
    controlPlaneClient,
    capabilityToken: (policyContext as typeof policyContext & { capabilityToken?: string }).capabilityToken,
    traceContext,
    mcpRuntime: runtimeObservationForContext(policyContext),
  });
  registerGenesisAdmissionIntentTool(compatibleServer, policyContext);
  registerEngineeringWorkStatusTool(compatibleServer, policyContext, controlPlaneClient, traceContext);
  registerPmInteractiveSurface(compatibleServer);
  applyReadonlyToolContract(server);

  // The legacy SDK advertises draft-07 JSON Schema while the 2026 SDK defaults
  // to draft-2020-12. Keep the client-visible descriptor byte-identical across
  // protocol lanes by giving the modern registry the same explicit conversion
  // target. Validation still delegates to the original Zod Standard Schema.
  const internals = server as unknown as {
    _registeredTools?: Record<string, {
      inputSchema?: unknown;
      outputSchema?: unknown;
      outputSchemaJson?: Record<string, unknown>;
      execution?: { taskSupport?: string };
      _meta?: Record<string, unknown>;
    }>;
    _toolInputSchemaJson?: Record<string, Record<string, unknown>>;
  };
  if (!internals._registeredTools || !internals._toolInputSchemaJson || typeof internals._registeredTools !== "object" || typeof internals._toolInputSchemaJson !== "object") {
    throw new Error("modern MCP SDK tool registry internals are unsupported; refusing protocol parity downgrade");
  }
  const registeredNames = Object.keys(internals._registeredTools).sort();
  if (registeredNames.length !== FROZEN_TOOL_NAMES.length || registeredNames.some((name, index) => name !== FROZEN_TOOL_NAMES[index])) {
    throw new Error("modern MCP SDK tool registry does not expose the frozen readonly tool contract");
  }
  for (const [name, tool] of Object.entries(internals._registeredTools)) {
    if (tool.inputSchema) {
      tool.inputSchema = draft07ParitySchema(tool.inputSchema);
      const schema = schemaJSON(tool.inputSchema, "input");
      if (Object.keys(schema).length === 0) throw new Error(`modern MCP tool ${name} has no JSON input schema`);
      internals._toolInputSchemaJson[name] = schema;
    }
    if (tool.outputSchema) {
      tool.outputSchema = draft07ParitySchema(tool.outputSchema);
      tool.outputSchemaJson = schemaJSON(tool.outputSchema, "output");
    }
    // Legacy SDK exposes this read-only execution annotation for every tool;
    // retain it in the modern lane so parity covers all client-visible fields.
    tool.execution = { taskSupport: "forbidden" };
  }
  if (localPm) registerEngineeringIntentTools(compatibleServer, localPm);
  if (pmDraftCreate && !localPm) registerPluginPmDraftCreateTool(compatibleServer, pmDraftCreate);

  return server;
}

type StandardSchemaLike = {
  "~standard"?: {
    version: number;
    vendor: string;
    validate: (value: unknown) => unknown;
  };
  toJSONSchema?: (options: { target: "draft-07"; io: "input" | "output" }) => Record<string, unknown>;
};

function draft07ParitySchema(schema: unknown): unknown {
  const candidate = schema as StandardSchemaLike;
  const standard = candidate?.["~standard"];
  if (!standard || typeof candidate.toJSONSchema !== "function") return schema;
  return {
    "~standard": {
      version: standard.version,
      vendor: standard.vendor,
      validate: standard.validate,
      jsonSchema: {
        input: () => candidate.toJSONSchema!({ target: "draft-07", io: "input" }),
        output: () => candidate.toJSONSchema!({ target: "draft-07", io: "output" }),
      },
    },
  };
}

function schemaJSON(schema: unknown, io: "input" | "output"): Record<string, unknown> {
  const standard = (schema as StandardSchemaLike)?.["~standard"];
  if (!standard || typeof standard.validate !== "function") return {};
  const schemaWithJSON = schema as { "~standard": { jsonSchema?: { input?: (options: { target: "draft-07" }) => Record<string, unknown>; output?: (options: { target: "draft-07" }) => Record<string, unknown> } } };
  const converter = io === "input" ? schemaWithJSON["~standard"].jsonSchema?.input : schemaWithJSON["~standard"].jsonSchema?.output;
  return converter ? converter({ target: "draft-07" }) : {};
}

export interface ReadonlyAppDependencies {
  controlPlaneClient?: ControlPlaneClient;
  projectsCloudClient?: ProjectsCloudClient;
  engineeringIntentCloudClient?: EngineeringIntentCloudClient;
  engineeringIntentMcpOAuth?: EngineeringIntentMcpOAuthConfig;
  /** Internal Cloud/fetch overrides for isolated integration tests. Production resolves the configured origin. */
  localPmCloudOrigin?: string;
  localPmFetchImpl?: typeof fetch;
  /** Optional request-scoped admission for the independent Cloud/PM lanes. */
  authorizeOperation?: (operation: string) => Promise<boolean> | boolean;
  modernRuntimeEnabled?: boolean;
  traceChannel?: McpTraceChannel;
}

export function createReadonlyApp(
  policyContext: Awaited<ReturnType<typeof createPolicyContext>>,
  dependencies: ReadonlyAppDependencies = {},
) {
  const { config } = policyContext;
  const controlPlaneClient = dependencies.controlPlaneClient ?? (
    config.controlPlaneUrl
      ? new HttpControlPlaneClient(config.controlPlaneUrl, config.controlPlaneTimeoutMs)
      : undefined
  );
  const projectsCloudClient = dependencies.projectsCloudClient ?? (
    config.projectsCloudUrl
      ? new ProjectsCloudClient({ baseUrl: config.projectsCloudUrl, timeoutMs: config.projectsCloudTimeoutMs })
      : undefined
  );
  const engineeringIntentCloudClient = dependencies.engineeringIntentCloudClient ?? (
    config.controlPlaneUrl
      ? new EngineeringIntentCloudClient({ baseUrl: config.controlPlaneUrl, timeoutMs: config.controlPlaneTimeoutMs })
      : undefined
  );
  // Build one disconnected readonly registry solely for status/console readback.
  // PM draft creation is a separate write surface and is excluded from the frozen readonly fingerprint.
  const statusToolSurface = buildToolSurfaceStatusReadback(buildMcpServer(policyContext), {
    includePluginPmDraftCreate: Boolean(config.pluginMcpOAuth && engineeringIntentCloudClient),
  });
  const engineeringIntentMcpOAuth = dependencies.engineeringIntentMcpOAuth ?? resolveEngineeringIntentMcpOAuth(config);
  const modernRuntimeEnabled = dependencies.modernRuntimeEnabled ?? isModernRuntimeEnabled();
  // The independent Projects/PM routes do not share the formal /mcp
  // transport's request-scoped authority exchange.  On the formal managed
  // port they therefore fail closed unless a caller supplies an explicit
  // request-scoped admission callback.  Legacy/non-formal lanes preserve
  // their existing bearer-only compatibility behavior.
  const authorizeIndependentOperation = dependencies.authorizeOperation ?? (
    config.port === MANAGED_RUNTIME_PORT
      ? (operation: string): boolean => {
        const requiredCapabilities = requiredCapabilitiesForOperation(operation);
        if (!requiredCapabilities || !policyContext.capabilityPolicyV2 || !policyContext.authority) return false;
        const authority = policyContext.authority;
        const requestIdentity = {
          workspaceId: authority.workspaceId,
          sessionId: authority.sessionId,
          deviceId: authority.deviceId,
          repositoryId: authority.repositoryId,
          goalRef: authority.activeGoalRef,
          authorityRevision: authority.authorityRevision,
        };
        return requiredCapabilities.every(capabilityId => evaluateCapabilityPolicyV2(policyContext.capabilityPolicyV2, { capabilityId, ...requestIdentity }).allowed);
      }
      : undefined
  );
  const localhostHosts = ["127.0.0.1", "localhost", "[::1]"];
  const allowedHosts = [...new Set([...localhostHosts, ...config.allowedHosts])];
  const app = createMcpExpressApp({ host: config.host, allowedHosts, jsonLimit: MCP_EXPRESS_JSON_LIMIT });
  const traceChannel = dependencies.traceChannel ?? createMcpTraceChannel();

  // mcp-local is intentionally a separate security lane from the managed
  // 8888 access-exchange runtime.  When explicitly configured, protect every
  // route except the deliberately minimal liveness check.  Do not accept a
  // loopback bypass here: a Cloudflare tunnel process also connects through
  // loopback, so a source-address exception would defeat the guard.
  // `localAuthMode` is populated by parseConfig. Keep the token-only fallback
  // for callers that construct an AppConfig directly (including older tests and
  // embedded users) so adding the explicit mode does not silently remove an
  // already-configured bearer guard.
  const localAuthMode = config.localAuthMode ?? (config.localAuthToken ? "bearer" : undefined);
  const localPmCloudOrigin = config.port === LEGACY_LOCAL_PORT && localAuthMode === "cloudflare_access" && config.cloudflareAccessAuth
    ? parsePmCloudOrigin(dependencies.localPmCloudOrigin ?? process.env.MCP_LOCAL_PM_CLOUD_ORIGIN ?? "https://planloop-cloud.up.railway.app")
    : undefined;
  if (config.port === LEGACY_LOCAL_PORT && localAuthMode) {
    app.use(async (req: Request, res: Response, next) => {
      const isResourceMetadata = req.path === "/.well-known/oauth-protected-resource" || req.path === "/.well-known/oauth-protected-resource/mcp";
      if (req.path === "/health" || isResourceMetadata) {
        next();
        return;
      }

      const authenticated = localAuthMode === "bearer"
        ? Boolean(config.localAuthToken && localAuthTokenMatches(req.headers, config.localAuthToken))
        : Boolean(config.cloudflareAccessAuth && await cloudflareAccessAssertionMatches(req.headers, config.cloudflareAccessAuth));
      if (!authenticated) {
        if (localAuthMode === "cloudflare_access" && config.cloudflareAccessAuth) {
          res.setHeader("www-authenticate", buildCloudflareWwwAuthenticate(config.cloudflareAccessAuth, config.mcpPath));
        } else {
          res.setHeader("www-authenticate", 'Bearer realm="mcp-local"');
        }
        res.status(401).json({ error: "LOCAL_AUTH_REQUIRED" });
        return;
      }
      if (localPmCloudOrigin && localAuthMode === "cloudflare_access" && req.method === "POST" && req.path === config.mcpPath) {
        const mcpMethod = (req.body as { method?: unknown } | undefined)?.method;
        const toolName = extractToolCallTraceContext(req.body).toolName;
        const isPmToolCall = typeof toolName === "string"
          && ENGINEERING_INTENT_TOOL_NAMES.includes(toolName as typeof ENGINEERING_INTENT_TOOL_NAMES[number]);
        const needsPmWorkspaceContext = mcpMethod === "tools/list" || (mcpMethod === "tools/call" && isPmToolCall);
        if (!needsPmWorkspaceContext) {
          next();
          return;
        }
        const rawAssertion = req.headers["cf-access-jwt-assertion"];
        if (typeof rawAssertion !== "string") {
          res.status(401).json({ error: "CLOUDFLARE_ACCESS_ASSERTION_REQUIRED" });
          return;
        }
        try {
          const cloudClient = createCloudflareAccessEngineeringIntentClient(localPmCloudOrigin, rawAssertion, dependencies.localPmFetchImpl ?? fetch);
          const bearer = "Bearer local-cloudflare-access-request";
          const workspaceContext = await cloudClient.readWorkspaceContext(bearer, "cloudflareAccess");
          res.locals.localWorkspacePm = {
            cloudClient, bearer, workspaceContext,
            oauthScopes: config.cloudflareAccessAuth!.oauthScopes,
            resourceMetadataUri: buildCloudflareResourceMetadataUri(config.cloudflareAccessAuth!, config.mcpPath),
          };
        } catch (error) {
          if (isPmToolCall) {
            const known = error instanceof EngineeringIntentCloudError;
            res.status(known ? error.httpStatus : 503).json({ error: known ? error.code : "PM_WORKSPACE_CONTEXT_UNAVAILABLE" });
            return;
          }
        }
      }
      next();
    });
  }

  // This one-route bridge is available only to the Desktop child process on
  // the managed loopback listener. It carries a per-runtime secret through
  // memory/environment only and delegates to the existing readonly anchor
  // observer. It never exposes the generic MCP tools/call surface.
  app.post(DESKTOP_ANCHOR_BRIDGE_PATH, async (req: Request, res: Response) => {
    const result = await resolveDesktopReadObservationAnchorsBridge({
      config,
      context: policyContext,
      body: req.body,
      host: req.headers.host,
      remoteAddress: req.socket.remoteAddress,
      authorization: req.headers.authorization,
      bearerToken: desktopAnchorBridgeBearer,
    });
    res.setHeader("cache-control", "no-store");
    return res.status(result.httpStatus).json(result.body);
  });

  // Stateless carrier page for the explicit Desktop Genesis handoff.  This is
  // a GET-only presentation route; it does not grant authority or mutate MCP,
  // repository, Cloud, or runtime state.
  registerGenesisAdmissionHandoff(app);

  app.get("/", async (req: Request, res: Response) => {
    await sendReadonlyConsole(req, res, policyContext, statusToolSurface);
  });

  app.get("/console", async (req: Request, res: Response) => {
    await sendReadonlyConsole(req, res, policyContext, statusToolSurface);
  });

  app.get("/console/runs", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderRunsPage(), config.accessExchangeMode);
  });

  app.get("/console/runs/:id", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(
      req,
      res,
      async () => await renderRunDetailPage(String(req.params.id ?? "")),
      config.accessExchangeMode,
    );
  });

  app.get("/console/gates", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderGatesPage(), config.accessExchangeMode);
  });

  app.get("/console/artifacts", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderArtifactsPage(), config.accessExchangeMode);
  });

  app.get("/console/evidence", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderEvidencePage(), config.accessExchangeMode);
  });

  app.get("/console/decision-debt", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderDecisionDebtPage(), config.accessExchangeMode);
  });

  app.get("/health", (_req: Request, res: Response) => {
    res.json(buildHealthPayload(policyContext, statusToolSurface));
  });

  if (config.pluginMcpOAuth) {
    const metadata = buildPluginResourceMetadata(config.pluginMcpOAuth, config.mcpPath);
    app.get("/.well-known/oauth-protected-resource", (_req: Request, res: Response) => {
      res.json(metadata);
    });
    app.get("/.well-known/oauth-protected-resource/mcp", (_req: Request, res: Response) => {
      res.json(metadata);
    });
  } else if (config.cloudflareAccessAuth) {
    const metadata = buildCloudflareResourceMetadata(config.cloudflareAccessAuth, config.mcpPath);
    app.get("/.well-known/oauth-protected-resource", (_req: Request, res: Response) => {
      res.json(metadata);
    });
    app.get("/.well-known/oauth-protected-resource/mcp", (_req: Request, res: Response) => {
      res.json(metadata);
    });
  }

  app.get("/status", (_req: Request, res: Response) => {
    res.json(buildStatusPayload(policyContext, statusToolSurface));
  });

  // Projects is an independent Apps SDK lane. It deliberately does not enter
  // the engineering policy/authority pipeline or share the frozen /mcp
  // server registry. A request-scoped human bearer is captured only in the
  // closure for this transport and is never returned or logged.
  app.post(PROJECTS_MCP_PATH, async (req: Request, res: Response) => {
    try {
      const bearer = parseProjectsBearer(req.headers.authorization);
      const server = buildProjectsMcpServer({ cloudClient: projectsCloudClient, bearer, authorizeOperation: authorizeIndependentOperation });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES,
      });
      res.on("close", () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (res.headersSent) return;
      const status = error instanceof ProjectsCloudError ? error.httpStatus : 500;
      const code = error instanceof ProjectsCloudError ? error.code : "PROJECTS_MCP_UNAVAILABLE";
      res.status(status).json({ error: code });
    }
  });

  app.options(PROJECTS_MCP_PATH, (_req: Request, res: Response) => {
    res.status(204).end();
  });

  app.get(PROJECTS_MCP_PATH, (_req: Request, res: Response) => {
    res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
  });

  app.delete(PROJECTS_MCP_PATH, (_req: Request, res: Response) => {
    res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
  });

  mountEngineeringIntentRoutes(app, {
    cloudClient: engineeringIntentCloudClient,
    oauth: engineeringIntentMcpOAuth,
    authorizeOperation: authorizeIndependentOperation,
  });

  app.post(config.mcpPath, async (req: Request, res: Response) => {
    let requestPolicyContext = policyContext;
    const localPm = res.locals.localWorkspacePm as EngineeringIntentMcpContext | undefined;
    let requestPmDraftCreateContext: PluginPmDraftCreateContext | undefined;
    const requestId = randomUUID();
    const requestStartedAt = process.hrtime.bigint();
    const contentLengthHeader = req.headers["content-length"];
    const requestContentLengthBytes = typeof contentLengthHeader === "string" && /^\d+$/u.test(contentLengthHeader) && Number.isSafeInteger(Number(contentLengthHeader))
      ? Number(contentLengthHeader)
      : undefined;
    const requestBodyNormalizedJsonBytes = normalizedRequestJsonByteLength(req.body);
    let responseBodyBytes = 0;
    const toolCallTrace = extractToolCallTraceContext(req.body);
    const pmBootstrapRequest = extractPmBootstrapRequest(req.body);
    const traceContextChannel = {
      write: (event: Parameters<typeof traceChannel.write>[0]) => traceChannel.write({
        ...event,
        ...(toolCallTrace.callId ? { call_id: toolCallTrace.callId } : {}),
        ...(toolCallTrace.toolName ? { tool_name: toolCallTrace.toolName } : {}),
        ...(toolCallTrace.requestedIntentIdSha256 ? { requested_intent_id_sha256: toolCallTrace.requestedIntentIdSha256 } : {}),
        ...(toolCallTrace.requestedRunIdSha256 ? { requested_run_id_sha256: toolCallTrace.requestedRunIdSha256 } : {}),
      }),
      flush: traceChannel.flush.bind(traceChannel),
      close: traceChannel.close.bind(traceChannel),
    };
    const traceContext = { requestId, channel: traceContextChannel, ...toolCallTrace };
    let observedToolResultKind: "success" | "error" | undefined;
    let observedToolResultMetrics: McpToolResponseMetrics | undefined;
    const observeToolResultChunk = (chunk: unknown): void => {
      if (!toolCallTrace.callId || chunk === undefined || chunk === null) return;
      let text: string | undefined;
      if (typeof chunk === "string") text = chunk;
      else if (Buffer.isBuffer(chunk)) text = chunk.toString("utf8");
      else if (chunk instanceof Uint8Array) text = Buffer.from(chunk).toString("utf8");
      if (!text) return;
      const candidates = [text];
      for (const match of text.matchAll(/^data:\s*(\{.*\})\s*$/gmu)) candidates.push(match[1]);
      for (const candidate of candidates) {
        try {
          const payload = JSON.parse(candidate) as { id?: unknown; error?: unknown; result?: { isError?: unknown } };
          if (payload && typeof payload === "object" && payload.error !== undefined) observedToolResultKind = "error";
          else if (payload?.result && typeof payload.result === "object") {
            observedToolResultKind = payload.result.isError === true ? "error" : "success";
            const responseCallId = typeof payload.id === "string" && /^[A-Za-z0-9._:-]{1,128}$/u.test(payload.id)
              ? payload.id
              : typeof payload.id === "number" && Number.isFinite(payload.id)
                ? String(payload.id)
                : undefined;
            if (toolCallTrace.callId && responseCallId === toolCallTrace.callId) {
              observedToolResultMetrics = summarizeMcpToolResponsePayload(payload, toolCallTrace.toolName);
            }
          }
        } catch {
          // Streaming chunks may be partial; the HTTP status remains the fallback.
        }
      }
    };
    const originalResponseWrite = res.write.bind(res);
    res.write = ((...args: Parameters<typeof res.write>) => {
      responseBodyBytes += responseChunkByteLength(args[0], args[1]);
      observeToolResultChunk(args[0]);
      return originalResponseWrite(...args);
    }) as typeof res.write;
    const originalResponseEnd = res.end.bind(res);
    res.end = ((...args: Parameters<typeof res.end>) => {
      responseBodyBytes += responseChunkByteLength(args[0], args[1]);
      observeToolResultChunk(args[0]);
      return originalResponseEnd(...args);
    }) as typeof res.end;
    const rawAssertion = req.headers["cf-access-jwt-assertion"];
    const assertionPresent = typeof rawAssertion === "string" && rawAssertion.length > 0;
    const assertionThreeSegmentShape = typeof rawAssertion === "string" && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(rawAssertion);
    traceChannel.write({
      request_id: requestId,
      stage: "request.received",
      route: "/mcp",
      method: "POST",
      ...(toolCallTrace.callId ? { call_id: toolCallTrace.callId } : {}),
      ...(toolCallTrace.toolName ? { tool_name: toolCallTrace.toolName } : {}),
      ...(toolCallTrace.requestedIntentIdSha256 ? { requested_intent_id_sha256: toolCallTrace.requestedIntentIdSha256 } : {}),
      ...(toolCallTrace.requestedRunIdSha256 ? { requested_run_id_sha256: toolCallTrace.requestedRunIdSha256 } : {}),
      assertion_present: assertionPresent,
      assertion_three_segment_shape: assertionThreeSegmentShape,
    });
    res.once("finish", () => {
      const measured = {
        ...(requestContentLengthBytes !== undefined ? {
          request_content_length_bytes: requestContentLengthBytes,
          request_body_bytes_basis: "CONTENT_LENGTH_HEADER" as const,
        } : {}),
        ...(requestBodyNormalizedJsonBytes !== undefined ? {
          request_body_normalized_json_bytes: requestBodyNormalizedJsonBytes,
          request_body_normalized_json_basis: "JSON_STRINGIFY_PARSED_BODY_UTF8" as const,
          mcp_request_json_token_estimate: Math.ceil(requestBodyNormalizedJsonBytes / 4),
        } : {}),
        response_body_bytes: responseBodyBytes,
        response_body_bytes_basis: "NODE_HTTP_RESPONSE_CHUNKS" as const,
        elapsed_ms: Number(process.hrtime.bigint() - requestStartedAt) / 1e6,
        duration_scope: "MCP_HTTP_REQUEST" as const,
        ...(toolCallTrace.callId && toolCallTrace.toolName ? { tool_call_count: 1 } : {}),
        ...(toolCallTrace.readModeCounts ? {
          mcp_read_mode_full_requested_count: toolCallTrace.readModeCounts.full,
          mcp_read_mode_targeted_requested_count: toolCallTrace.readModeCounts.targeted,
          mcp_read_mode_digest_requested_count: toolCallTrace.readModeCounts.digest,
          mcp_read_mode_summary_requested_count: toolCallTrace.readModeCounts.summary,
          mcp_read_mode_metadata_requested_count: toolCallTrace.readModeCounts.metadata,
        } : {}),
        ...(observedToolResultMetrics ? {
          mcp_result_content_text_bytes: observedToolResultMetrics.contentTextBytes,
          mcp_result_content_token_estimate: observedToolResultMetrics.contentTokenEstimate,
          mcp_content_token_estimate_basis: "ESTIMATED_UTF8_BYTES_DIV_4" as const,
          ...(observedToolResultMetrics.truncated !== undefined ? { mcp_result_truncated: observedToolResultMetrics.truncated } : {}),
          ...(observedToolResultMetrics.scopeComplete !== undefined ? { mcp_result_scope_complete: observedToolResultMetrics.scopeComplete } : {}),
          ...(observedToolResultMetrics.deduplicatedReferenceCount !== undefined ? {
            mcp_dedup_reference_count: observedToolResultMetrics.deduplicatedReferenceCount,
            mcp_dedup_content_bytes_saved: observedToolResultMetrics.deduplicatedContentBytesSaved ?? 0,
          } : {}),
        } : {}),
      };
      traceChannel.write({
        request_id: requestId,
        stage: "mcp.transport.response",
        ...(toolCallTrace.callId ? { call_id: toolCallTrace.callId } : {}),
        ...(toolCallTrace.requestedIntentIdSha256 ? { requested_intent_id_sha256: toolCallTrace.requestedIntentIdSha256 } : {}),
        ...(toolCallTrace.requestedRunIdSha256 ? { requested_run_id_sha256: toolCallTrace.requestedRunIdSha256 } : {}),
        response_status: res.statusCode,
        response_completed: true,
        ...measured,
      });
      if (toolCallTrace.callId) {
        traceChannel.write({
          request_id: requestId,
          call_id: toolCallTrace.callId,
          stage: "tool.call.result",
          ...(toolCallTrace.toolName ? { tool_name: toolCallTrace.toolName } : {}),
          ...(toolCallTrace.requestedIntentIdSha256 ? { requested_intent_id_sha256: toolCallTrace.requestedIntentIdSha256 } : {}),
          ...(toolCallTrace.requestedRunIdSha256 ? { requested_run_id_sha256: toolCallTrace.requestedRunIdSha256 } : {}),
          result_kind: observedToolResultKind ?? (res.statusCode >= 400 ? "error" : "success"),
          response_status: res.statusCode,
          ...measured,
        });
      }
    });

    try {
      const relayCapability = req.headers[MANAGED_REPOSITORY_CAPABILITY_HEADER];
      if (relayCapability !== undefined) {
        if (config.port !== MANAGED_RUNTIME_PORT || !config.pluginMcpOAuth || !config.endpointIdentity
            || !controlPlaneClient?.introspectManagedEndpointCapability
            || req.headers.authorization !== undefined || req.headers[REPOSITORY_ALIAS_HEADER] !== undefined
            || req.body?.params?.arguments?.source_scope !== undefined
            || !isManagedRepositoryTool(toolCallTrace.toolName)) {
          throw new ControlledAuthorityError("MANAGED_REPOSITORY_CALL_REQUIRED", "Only an authorized managed repository call is accepted.", 403);
        }
        const capability = typeof relayCapability === "string" ? parseCapabilityBearer({ authorization: `Bearer ${relayCapability}` })
          : parseCapabilityBearer({});
        const alias = resolveTransportRepositoryAlias(req.body, undefined);
        const { snapshot, capabilityPolicyV2 } = await controlPlaneClient.introspectManagedEndpointCapability(capability, config.endpointIdentity, traceContext);
        if (!alias || alias !== snapshot.canonicalAlias) {
          throw new ControlledAuthorityError("REPOSITORY_ALIAS_MISMATCH", "The request must name the repository authorized by Cloud.", 403);
        }
        const context = await createControlledPolicyContext({ ...config, capabilityPolicyV2 }, snapshot, policyContext.searchEngine);
        requestPolicyContext = { ...context, capabilityToken: capability };
      } else if (config.pluginMcpOAuth) {
        if (!controlPlaneClient) {
          throw new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
        }
        const getPmBootstrap = controlPlaneClient.getPmBootstrap;
        if (pmBootstrapRequest && typeof getPmBootstrap !== "function") {
          throw new ControlledAuthorityError("PM_BOOTSTRAP_UNAVAILABLE", "Cloud PM bootstrap readback is unavailable.", 503);
        }
        if (!config.endpointIdentity) {
          throw new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
        }
        const exchangePluginHumanBearer = controlPlaneClient.exchangePluginHumanBearer;
        if (typeof exchangePluginHumanBearer !== "function") {
          throw new ControlledAuthorityError("PLUGIN_AUTH_EXCHANGE_UNAVAILABLE", "Plugin human-bearer exchange is unavailable.", 503);
        }
        const bearer = parsePluginHumanBearer(req.headers);
        const repositoryAlias = resolveTransportRepositoryAlias(req.body, req.headers[REPOSITORY_ALIAS_HEADER]);
        if (repositoryAlias === undefined) {
          throw new ControlledAuthorityError("REPOSITORY_SELECTION_REQUIRED", "An explicit repository_alias is required for Plugin filesystem calls.", 403);
        }
        const exchange = await exchangePluginHumanBearer.call(
          controlPlaneClient,
          bearer,
          config.endpointIdentity,
          repositoryAlias,
          traceContext,
          config.port === MANAGED_RUNTIME_PORT,
        );
        const authority = await controlPlaneClient.introspectCapability(exchange.capabilityToken, traceContext);
        try {
          // Managed requests must use the policy returned by this Cloud
          // exchange. Never let a process-wide snapshot authorize a newer
          // request when Cloud omits the request-scoped policy.
          const policyConfig = config.port === MANAGED_RUNTIME_PORT
            ? { ...config, capabilityPolicyV2: exchange.capabilityPolicyV2 }
            : config;
          requestPolicyContext = await createControlledPolicyContext(policyConfig, authority, policyContext.searchEngine);
          requestPolicyContext = { ...requestPolicyContext, capabilityToken: exchange.capabilityToken };
          if (engineeringIntentCloudClient && requestCapabilityAllows(requestPolicyContext, PLUGIN_PM_DRAFT_CREATE_OPERATION)) {
            requestPmDraftCreateContext = {
              cloudClient: engineeringIntentCloudClient,
              bearer,
              authorizeDraftCreate: ({ repositoryAlias: requestedAlias, workspaceId: requestedWorkspaceId }) => {
                const currentAuthority = requestPolicyContext.authority;
                return Boolean(
                  currentAuthority &&
                  currentAuthority.workspaceId === requestedWorkspaceId &&
                  currentAuthority.canonicalAlias.toLowerCase() === requestedAlias.trim().toLowerCase() &&
                  requestCapabilityAllows(requestPolicyContext, PLUGIN_PM_DRAFT_CREATE_OPERATION)
                );
              },
            };
          }
          if (pmBootstrapRequest) {
            if (authority.workspaceId !== pmBootstrapRequest.workspaceId) {
              throw new ControlledAuthorityError("CAPABILITY_STALE", "PM bootstrap workspace does not match the exchanged capability.", 401);
            }
            // Authorize the existing readonly MCP operation before asking Cloud
            // for PM data. Cloud independently checks that this capability is
            // live, workspace-scoped, and carries readonly_filesystem scope.
            enforceFormalCapabilityPolicy(req.body, requestPolicyContext, toolCallTrace.toolName);
            const bootstrap = await getPmBootstrap!.call(
              controlPlaneClient,
              exchange.capabilityToken,
              pmBootstrapRequest.intentId,
              pmBootstrapRequest.workspaceId,
              traceContext,
            );
            if (bootstrap.intent.id !== pmBootstrapRequest.intentId) {
              throw new ControlledAuthorityError("PM_BOOTSTRAP_RESPONSE_INVALID", "Cloud PM bootstrap returned a different Intent.", 503);
            }
            requestPolicyContext = { ...requestPolicyContext, authoritativePmBootstrap: bootstrap };
            traceChannel.write({ request_id: requestId, stage: "pm.bootstrap.readback", pm_bootstrap_available: true, authority_fields_complete: true });
          }
          requestPolicyContext = await attachAuthoritativeGoalReadback(
            requestPolicyContext,
            controlPlaneClient,
            exchange.capabilityToken,
            authority,
            toolCallTrace.toolName,
            traceContext,
          );
          traceChannel.write({
            request_id: requestId,
            stage: "controlled.policy.created",
            policy_created: true,
            mapping_count: requestPolicyContext.roots.length,
            unique_mapping: requestPolicyContext.roots.length === 1,
            authority_fields_complete: Boolean(
              authority.sessionId && authority.workspaceId && authority.deviceId && authority.repositoryId &&
              authority.canonicalAlias && authority.canonicalRepoPathHash && authority.locationRevision > 0 &&
              authority.registryRevision > 0 && authority.activeGoalRef && authority.expiresAt,
            ),
          });
        } catch (error) {
          traceChannel.write({
            request_id: requestId,
            stage: "controlled.policy.created",
            policy_created: false,
            mapping_count: 0,
            unique_mapping: false,
            authority_fields_complete: false,
          });
          throw error;
        }
      } else if (config.accessExchangeMode) {
        if (!controlPlaneClient) {
          throw new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
        }
        const assertion = parseCloudflareAccessAssertion(req.headers);
        if (pmBootstrapRequest) {
          if (!controlPlaneClient.getPmBootstrapFromAccessAssertion) throw new ControlledAuthorityError("PM_BOOTSTRAP_UNAVAILABLE", "Cloud PM bootstrap is unavailable.", 503);
          const bootstrap = await controlPlaneClient.getPmBootstrapFromAccessAssertion(assertion, pmBootstrapRequest.intentId, pmBootstrapRequest.workspaceId, traceContext);
          requestPolicyContext = { ...policyContext, authoritativePmBootstrap: bootstrap };
          traceChannel.write({ request_id: requestId, stage: "pm.bootstrap.readback", pm_bootstrap_available: true, authority_fields_complete: true });
        } else {
          if (!config.endpointIdentity) {
            throw new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
          }
          const repositoryAlias = resolveTransportRepositoryAlias(req.body, req.headers[REPOSITORY_ALIAS_HEADER]);
          if (repositoryAlias === undefined && !isRepositoryDiscoveryRequest(req.body)) {
            throw new ControlledAuthorityError("REPOSITORY_SELECTION_REQUIRED", "An explicit repository_alias is required for filesystem calls.", 403);
          }
          if (repositoryAlias !== undefined) {
          const exchange = await controlPlaneClient.exchangeAccessAssertion(assertion, config.endpointIdentity, repositoryAlias, traceContext);
          const authority = await controlPlaneClient.introspectCapability(exchange.capabilityToken, traceContext);
          try {
            requestPolicyContext = await createControlledPolicyContext(
              config,
              authority,
              policyContext.searchEngine,
            );
            requestPolicyContext = { ...requestPolicyContext, capabilityToken: exchange.capabilityToken };
            requestPolicyContext = await attachAuthoritativeGoalReadback(
              requestPolicyContext,
              controlPlaneClient,
              exchange.capabilityToken,
              authority,
              toolCallTrace.toolName,
              traceContext,
            );
            traceChannel.write({
              request_id: requestId,
              stage: "controlled.policy.created",
              policy_created: true,
              mapping_count: requestPolicyContext.roots.length,
              unique_mapping: requestPolicyContext.roots.length === 1,
              authority_fields_complete: Boolean(
                authority.sessionId && authority.workspaceId && authority.deviceId && authority.repositoryId &&
                authority.canonicalAlias && authority.canonicalRepoPathHash && authority.locationRevision > 0 &&
                authority.registryRevision > 0 && authority.activeGoalRef && authority.expiresAt,
              ),
            });
          } catch (error) {
            traceChannel.write({
              request_id: requestId,
              stage: "controlled.policy.created",
              policy_created: false,
              mapping_count: 0,
              unique_mapping: false,
              authority_fields_complete: false,
            });
            throw error;
          }
          } else if (isRepositoryDiscoveryRequest(req.body)) {
            const discoveryExchange = await controlPlaneClient.exchangeDiscoveryAssertion(assertion, config.endpointIdentity, traceContext);
            requestPolicyContext = { ...policyContext, discoveryExchange };
            traceChannel.write({
              request_id: requestId,
              stage: "discovery.policy.created",
              policy_created: true,
              mapping_count: discoveryExchange.projection.repositories.length,
              unique_mapping: false,
            });
          } else {
            traceChannel.write({
              request_id: requestId,
              stage: "controlled.policy.created",
              policy_created: false,
              mapping_count: 0,
              unique_mapping: false,
              authority_fields_complete: false,
            });
          }
        }
      } else if (config.controlledMode) {
        if (!controlPlaneClient) {
          throw new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
        }
        const capability = parseCapabilityBearer(req.headers);
        if (pmBootstrapRequest && controlPlaneClient.getPmBootstrap) {
          const bootstrap = await controlPlaneClient.getPmBootstrap(capability, pmBootstrapRequest.intentId, pmBootstrapRequest.workspaceId, traceContext);
          requestPolicyContext = { ...policyContext, authoritativePmBootstrap: bootstrap };
          traceChannel.write({ request_id: requestId, stage: "pm.bootstrap.readback", pm_bootstrap_available: true, authority_fields_complete: true });
        } else {
        const authority = await controlPlaneClient.introspectCapability(capability, traceContext);
        try {
          requestPolicyContext = await createControlledPolicyContext(
            config,
            authority,
            policyContext.searchEngine,
          );
          requestPolicyContext = { ...requestPolicyContext, capabilityToken: capability };
          requestPolicyContext = await attachAuthoritativeGoalReadback(
            requestPolicyContext,
            controlPlaneClient,
            capability,
            authority,
            toolCallTrace.toolName,
            traceContext,
          );
          traceChannel.write({
            request_id: requestId,
            stage: "controlled.policy.created",
            policy_created: true,
            mapping_count: requestPolicyContext.roots.length,
            unique_mapping: requestPolicyContext.roots.length === 1,
            authority_fields_complete: Boolean(
              authority.sessionId && authority.workspaceId && authority.deviceId && authority.repositoryId &&
              authority.canonicalAlias && authority.canonicalRepoPathHash && authority.locationRevision > 0 &&
              authority.registryRevision > 0 && authority.activeGoalRef && authority.expiresAt,
            ),
          });
        } catch (error) {
          traceChannel.write({
            request_id: requestId,
            stage: "controlled.policy.created",
            policy_created: false,
            mapping_count: 0,
            unique_mapping: false,
            authority_fields_complete: false,
          });
          throw error;
        }
        }
      }

      traceChannel.write({ request_id: requestId, stage: "mcp.transport.entered" });
      // Validate protocol metadata before selecting a transport.  In particular,
      // an unknown, malformed, duplicate, or comma-joined version must never
      // fall through to the legacy adapter.
      const protocolHeaderValidation = validateProtocolVersionHeader(
        req.headers["mcp-protocol-version"],
      );
      if (!protocolHeaderValidation.valid) {
        writeProtocolVersionHeaderError(res, protocolHeaderValidation);
        return;
      }

      // The modern lane is request-scoped and has no protocol session.  A
      // session identifier therefore represents stale/invalid transport state
      // and must not be silently ignored by the v2 handler.
      if (
        protocolHeaderValidation.value === "2026-07-28" &&
        req.headers["mcp-session-id"] !== undefined
      ) {
        writeProtocolVersionHeaderError(res, {
          valid: false,
          code: -32602,
          reason: "malformed",
          message: "MCP 2026-07-28 requests must not carry a protocol session identifier.",
        });
        return;
      }

      let modernRequest: boolean;
      try {
        modernRequest = await isModernProtocolRequest(req, req.body);
      } catch {
        // Classification failures are client-envelope failures, not server
        // faults.  Keep the response deterministic and fail closed.
        writeProtocolVersionHeaderError(res, {
          valid: false,
          code: -32602,
          reason: "malformed",
          message: "MCP request envelope is invalid.",
        });
        return;
      }
      if (modernRequest) {
        if (!modernRuntimeEnabled) {
          writeModernRuntimeDisabled(res);
          return;
        }

        enforceFormalCapabilityPolicy(req.body, requestPolicyContext, toolCallTrace.toolName);

        const modernHandler = createModernProtocolHandler(
          requestPolicyContext,
          context => buildModernMcpServer(context, controlPlaneClient, traceContext, localPm, requestPmDraftCreateContext),
        );
        await modernHandler.handle(req, res, req.body);
        return;
      }

      enforceFormalCapabilityPolicy(req.body, requestPolicyContext, toolCallTrace.toolName);
      const server = buildMcpServer(requestPolicyContext, controlPlaneClient, traceContext, localPm, requestPmDraftCreateContext);
      const protocolAdapter = createLegacyProtocolAdapter();
      const protocolHeader = req.headers["mcp-protocol-version"];
      const protocolVersion = Array.isArray(protocolHeader) ? protocolHeader[0] : protocolHeader;
      const transport = protocolAdapter.createTransport(protocolVersion);
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
    } catch (error) {
      if (!res.headersSent) {
        if (error instanceof ControlledAuthorityError) {
          if (config.pluginMcpOAuth && error.httpStatus === 401) {
            res.setHeader("www-authenticate", buildPluginWwwAuthenticate(config.pluginMcpOAuth, config.mcpPath));
          }
          res.status(error.httpStatus).json({ error: error.code });
        } else if (error instanceof PolicyError) {
          const status = error.code === "CAPABILITY_EXPIRED" ? 401
            : error.code === "REPOSITORY_MAPPING_AMBIGUOUS" ? 409
              : error.code === "REPOSITORY_MAPPING_UNAVAILABLE" || error.code === "CONTROLLED_MODE_REQUIRED" ? 503
                : 403;
          res.status(status).json({ error: error.code });
        } else {
          res.status(500).json({
            jsonrpc: "2.0",
            error: {
              code: -32603,
              message: "Internal server error",
            },
            id: null,
          });
        }
      }
    }
  });

  app.get(config.mcpPath, (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed.",
      },
      id: null,
    });
  });

  app.delete(config.mcpPath, (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed.",
      },
      id: null,
    });
  });

  return app;
}

export function assertPublicRuntimeAdmission(config: AppConfig): void {
  const loopbackHost = config.host === "127.0.0.1" || config.host === "localhost" || config.host === "::1" || config.host === "[::1]";
  if (config.port === MANAGED_RUNTIME_PORT && !loopbackHost) {
    throw new Error(`Port ${MANAGED_RUNTIME_PORT} is reserved for a loopback-only managed runtime.`);
  }
  if (
    config.port === LEGACY_LOCAL_PORT &&
    (config.accessExchangeMode || config.controlledMode || Boolean(config.controlPlaneUrl) ||
      Boolean(config.endpointIdentity) || Boolean(config.deviceRepoMappingsFile) ||
      Boolean(config.localRootApprovalsFile) || process.env.MCP_REQUIRE_REPO_PROVENANCE === "true")
  ) {
    throw new Error(
      `Port ${LEGACY_LOCAL_PORT} is reserved for the temporary loopback mcp-local runtime; managed authority belongs on port ${MANAGED_RUNTIME_PORT}.`,
    );
  }
  if (config.port !== MANAGED_RUNTIME_PORT) return;

  const bootstrapRoot = config.explicitConfiguredRoots[0];
  let bootstrapIsCanonical = false;
  if (bootstrapRoot?.path) {
    try {
      const lexical = path.resolve(bootstrapRoot.path);
      bootstrapIsCanonical = lexical === fs.realpathSync.native(lexical);
    } catch {
      // A missing path is rejected later by policy-context startup. Keep the
      // admission helper deterministic for dry-run/unit-test configurations;
      // an existing symlink must never pass as the managed bootstrap root.
      bootstrapIsCanonical = true;
    }
  }
  const hasExactPlanLoopBootstrap =
    config.explicitConfiguredRoots.length === 1 &&
    config.roots.length === 1 &&
    bootstrapRoot?.alias === "planloop" &&
    bootstrapRoot.rootLabel === "PLANLOOP" &&
    config.roots[0]?.alias === "planloop" &&
    config.rootLabel === "PLANLOOP" &&
    bootstrapIsCanonical;
  const admitted = (config.accessExchangeMode || Boolean(config.pluginMcpOAuth)) &&
    config.controlledMode &&
    Boolean(config.deviceRepoMappingsFile) &&
    Boolean(config.localRootApprovalsFile) &&
    Boolean(config.endpointIdentity) &&
    Boolean(config.controlPlaneUrl?.startsWith("https://")) &&
    process.env.MCP_REQUIRE_REPO_PROVENANCE === "true" &&
    hasExactPlanLoopBootstrap;
  if (!admitted) {
    throw new Error(
      `Port ${MANAGED_RUNTIME_PORT} is reserved for the managed access-exchange runtime with repository provenance.`,
    );
  }
}

async function main(): Promise<void> {
  const parsedConfig = parseConfig(process.argv.slice(2));
  assertPublicRuntimeAdmission(parsedConfig);
  const config = await activateApprovedStartupRoots(parsedConfig);
  const policyContext = await createPolicyContext(config);
  const app = createReadonlyApp(policyContext);

  const httpServer = await new Promise<HttpServer>((resolve, reject) => {
    const server = app.listen(config.port, config.host, () => {
      console.log(
        `readonly-filesystem-mcp listening on http://${config.host}:${config.port}${config.mcpPath}`,
      );
      console.log(`health endpoint: http://${config.host}:${config.port}/health`);
      console.log(`root: ${policyContext.rootPath}`);
      resolve(server);
    });

    server.once("error", reject);
  });

  const shutdown = () => {
    httpServer.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
