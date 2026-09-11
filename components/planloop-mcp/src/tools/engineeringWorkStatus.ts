import * as z from "zod";
import { createHash } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ControlPlaneClient, McpTraceContext } from "../controlPlaneClient.js";
import { ControlledAuthorityError } from "../controlledAuthority.js";
import type { PolicyContext } from "../policy.js";
import { PolicyError, requireRepositoryAlias } from "../policy.js";
import { parseEngineeringWorkStatusReadback } from "../engineeringWorkStatusContract.js";
import type { FreshSessionWorkContextReadback } from "@planloop/shared-contracts";

const inputSchema = z.object({
  repository_alias: z.string().trim().min(1).max(64),
  intent_id: z.string().trim().min(1).max(128).optional(),
}).strict();

const outputSchema = z.object({
  tool: z.literal("planloop_engineering_work_status_get"),
  authority: z.literal("CLOUD_AUTHORITATIVE"),
  source: z.literal("CLOUD_CONTROL_PLANE"),
  data: z.unknown(),
  sourceContentDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
}).passthrough();

type Envelope = {
  tool: "planloop_engineering_work_status_get";
  authority: "CLOUD_AUTHORITATIVE";
  source: "CLOUD_CONTROL_PLANE";
  data: Record<string, unknown> | null;
  warnings: { code: string; message: string }[];
  errors: { code: string; message: string }[];
  sourceContentDigest?: string;
  workContext?: FreshSessionWorkContextReadback;
};

const STRUCTURED_CONTENT_WARNING = {
  code: "structured_content_budget",
  message: "Engineering work-status output was truncated to the configured structured-content byte budget.",
};

function utf8Bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function projectDigest(data: Record<string, unknown>): Record<string, unknown> {
  const { contentDigest: _sourceDigest, ...withoutDigest } = data;
  return { ...withoutDigest, contentDigest: createHash("sha256").update(JSON.stringify(withoutDigest)).digest("hex") };
}

export function fitEngineeringWorkStatusOutput(envelope: Envelope, budget: number): Envelope {
  if (utf8Bytes(envelope) <= budget || !envelope.data) return envelope;
  const data = { ...envelope.data };
  const sourceContentDigest = typeof data.contentDigest === "string" ? data.contentDigest : undefined;
  const executions = Array.isArray(data.repositoryExecutions) ? [...data.repositoryExecutions] : [];
  const coverage = data.repositoryExecutionCoverage && typeof data.repositoryExecutionCoverage === "object"
    ? { ...(data.repositoryExecutionCoverage as Record<string, unknown>) }
    : { completeness: "PARTIAL", returnedCount: executions.length, truncated: true };
  const candidate: Envelope = {
    ...envelope,
    ...(sourceContentDigest ? { sourceContentDigest } : {}),
    data: { ...data, repositoryExecutions: executions, repositoryExecutionCoverage: coverage },
    warnings: [...envelope.warnings, STRUCTURED_CONTENT_WARNING],
  };
  coverage.completeness = "PARTIAL";
  coverage.truncated = true;
  while (utf8Bytes(candidate) > budget && executions.length > 0) {
    executions.pop();
    coverage.returnedCount = executions.length;
  }
  if (candidate.data && typeof candidate.data === "object" && !Array.isArray(candidate.data)) candidate.data = projectDigest(candidate.data as Record<string, unknown>);
  if (utf8Bytes(candidate) > budget) candidate.data = null;
  return candidate;
}

export function registerEngineeringWorkStatusTool(server: McpServer, context: PolicyContext, client?: ControlPlaneClient, traceContext?: McpTraceContext): void {
  server.registerTool("planloop_engineering_work_status_get", {
    description: "Read the authoritative engineering work-status composition for the bound session and repository, including current Goal, provider thread, repo-wide executions, coverage, freshness, and evidence ceiling. Read-only; it never grants execution or approval authority.",
    inputSchema,
    outputSchema,
  }, async ({ repository_alias, intent_id }) => {
    let workContext: FreshSessionWorkContextReadback | undefined;
    try {
      const authority = context.authority;
      if (!authority || !context.capabilityToken || !client?.getEngineeringWorkStatus) throw new PolicyError("ENGINEERING_WORK_STATUS_UNAVAILABLE", "The request-scoped Cloud engineering work-status projection is unavailable.");
      const alias = requireRepositoryAlias(context, repository_alias);
      if (!alias) throw new PolicyError("REPOSITORY_SELECTION_REQUIRED", "repository_alias is required.");
      let resolvedIntentId = intent_id;
      if (resolvedIntentId === undefined) {
        if (!client.resolveFreshSessionWorkContext) throw new PolicyError("WORK_CONTEXT_RESOLUTION_UNAVAILABLE", "A fresh-session work context could not be resolved.");
        workContext = await client.resolveFreshSessionWorkContext(context.capabilityToken, {
          workspaceId: authority.workspaceId,
          sessionId: authority.sessionId,
          deviceId: authority.deviceId,
        }, traceContext);
        if (workContext.resolution !== "AUTO_BOUND" || !workContext.selectedIntentId) {
          throw new PolicyError(workContext.resolution, workContext.resolution === "FIRST_USE_ZERO_INTENT"
            ? "No Engineering Intent exists for this workspace."
            : workContext.resolution === "AMBIGUOUS"
              ? "Multiple Engineering Intents match this workspace; an explicit work context is required."
              : "The control session project reference does not resolve to an Engineering Intent.");
        }
        resolvedIntentId = workContext.selectedIntentId;
      }
      const data = parseEngineeringWorkStatusReadback(await client.getEngineeringWorkStatus(context.capabilityToken, {
        workspaceId: authority.workspaceId,
        sessionId: authority.sessionId,
        intentId: resolvedIntentId,
        deviceId: authority.deviceId,
      }, traceContext));
      const readbackRepository = data.repository && typeof data.repository === "object" ? (data.repository as Record<string, unknown>).repositoryId : undefined;
      if (readbackRepository !== authority.repositoryId) throw new PolicyError("REPOSITORY_AUTHORITY_MISMATCH", "engineering work status is outside the bound repository.");
      const envelope: Envelope = { tool: "planloop_engineering_work_status_get", authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", data, warnings: [], errors: [], ...(workContext ? { workContext } : {}) };
      const bounded = fitEngineeringWorkStatusOutput(envelope, context.config.maxStructuredContentBytes);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(bounded, null, 2) }],
        structuredContent: bounded,
      };
    } catch (error) {
      // Preserve the bounded upstream authority classification.  The client
      // only constructs ControlledAuthorityError from allowlisted/sanitized
      // response codes, so this does not expose response bodies or secrets.
      const code = error instanceof PolicyError || error instanceof ControlledAuthorityError
        ? error.code
        : "ENGINEERING_WORK_STATUS_UNAVAILABLE";
      const payload = { tool: "planloop_engineering_work_status_get" as const, authority: "CLOUD_AUTHORITATIVE" as const, source: "CLOUD_CONTROL_PLANE" as const, data: null, warnings: [], errors: [{ code, message: "Engineering work-status readback is unavailable." }], ...(workContext ? { workContext } : {}) };
      return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }], structuredContent: payload, isError: true };
    }
  });
}
