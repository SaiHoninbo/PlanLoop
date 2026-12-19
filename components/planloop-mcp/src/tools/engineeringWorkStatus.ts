import * as z from "zod";
import { createHash } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ControlPlaneClient, McpTraceContext } from "../controlPlaneClient.js";
import { ControlledAuthorityError } from "../controlledAuthority.js";
import type { PolicyContext } from "../policy.js";
import { PolicyError, requireRepositoryAlias } from "../policy.js";
import { parseEngineeringWorkStatusReadback } from "../engineeringWorkStatusContract.js";
import type { Acc2ShadowAttemptHistoryReadbackV1, FreshSessionWorkContextReadback } from "@planloop/shared-contracts";

const inputSchema = z.object({
  repository_alias: z.string().trim().min(1).max(64),
  workspace_id: z.string().trim().uuid(),
  intent_id: z.string().trim().min(1).max(128).optional(),
  acc2_history_before_sequence: z.number().int().positive().max(4_096)
    .optional()
    .describe("Optional cursor from acc2ShadowAttemptHistoryV1.reportedAttemptHistoryV1.nextBeforeSequence to read an older bounded page."),
}).strict();
export { inputSchema as engineeringWorkStatusInputSchema };
const outputSchema = z.object({
  tool: z.literal("planloop_engineering_work_status_get"),
  authority: z.literal("CLOUD_AUTHORITATIVE"),
  source: z.literal("CLOUD_CONTROL_PLANE"),
  data: z.unknown(),
  sourceContentDigest: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  acc2ShadowAttemptHistoryV1: z.unknown().optional(),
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
  acc2ShadowAttemptHistoryV1?: Acc2ShadowAttemptHistoryReadbackV1;
};
const STRUCTURED_CONTENT_WARNING = { code: "structured_content_budget", message: "Engineering work-status output was truncated to the configured structured-content byte budget." };
const ACC2_HISTORY_BUDGET_WARNING = { code: "acc2_history_budget", message: "ACC-2 historical attempt context was omitted to preserve the work-status output budget." };
function utf8Bytes(value: unknown): number { return Buffer.byteLength(JSON.stringify(value), "utf8"); }
function projectDigest(data: Record<string, unknown>): Record<string, unknown> { const { contentDigest: _sourceDigest, ...withoutDigest } = data; return { ...withoutDigest, contentDigest: createHash("sha256").update(JSON.stringify(withoutDigest)).digest("hex") }; }

export function fitEngineeringWorkStatusOutput(envelope: Envelope, budget: number): Envelope {
  let base = envelope;
  if (utf8Bytes(base) > budget && base.acc2ShadowAttemptHistoryV1) {
    const { acc2ShadowAttemptHistoryV1: _history, ...withoutHistory } = base;
    base = { ...withoutHistory, warnings: [...withoutHistory.warnings, ACC2_HISTORY_BUDGET_WARNING] };
  }
  if (utf8Bytes(base) <= budget || !base.data) return base;
  const data = { ...base.data };
  const sourceContentDigest = typeof data.contentDigest === "string" ? data.contentDigest : undefined;
  const executions = Array.isArray(data.repositoryExecutions) ? [...data.repositoryExecutions] : [];
  const coverage = data.repositoryExecutionCoverage && typeof data.repositoryExecutionCoverage === "object" ? { ...(data.repositoryExecutionCoverage as Record<string, unknown>) } : { completeness: "PARTIAL", returnedCount: executions.length, truncated: true };
  const candidate: Envelope = { ...base, ...(sourceContentDigest ? { sourceContentDigest } : {}), data: { ...data, repositoryExecutions: executions, repositoryExecutionCoverage: coverage }, warnings: [...base.warnings, STRUCTURED_CONTENT_WARNING] };
  coverage.completeness = "PARTIAL"; coverage.truncated = true;
  while (utf8Bytes(candidate) > budget && executions.length > 0) { executions.pop(); coverage.returnedCount = executions.length; }
  if (candidate.data) candidate.data = projectDigest(candidate.data);
  if (utf8Bytes(candidate) > budget) candidate.data = null;
  return candidate;
}

export function registerEngineeringWorkStatusTool(server: McpServer, context: PolicyContext, client?: ControlPlaneClient, traceContext?: McpTraceContext): void {
  server.registerTool("planloop_engineering_work_status_get", {
    description: "Read authoritative engineering work status and bounded ACC-2 Shadow history for the bound session and repository. Use acc2_history_before_sequence from nextBeforeSequence to page older context. History is NOT_PROVEN context only and grants no execution or approval authority.",
    inputSchema,
    outputSchema,
  }, async ({ repository_alias, workspace_id, intent_id, acc2_history_before_sequence }) => {
    let workContext: FreshSessionWorkContextReadback | undefined;
    let acc2ShadowAttemptHistoryV1: Acc2ShadowAttemptHistoryReadbackV1 | undefined;
    const warnings: { code: string; message: string }[] = [];
    try {
      const authority = context.authority;
      if (!authority) throw new PolicyError("ENGINEERING_WORK_STATUS_AUTHORITY_CONTEXT_UNAVAILABLE", "The request-scoped Cloud authority context is unavailable.");
      if (!context.capabilityToken) throw new PolicyError("ENGINEERING_WORK_STATUS_CAPABILITY_UNAVAILABLE", "The request-scoped Cloud capability is unavailable.");
      if (workspace_id.toLowerCase() !== authority.workspaceId.toLowerCase()) {
        throw new PolicyError("WORKSPACE_AUTHORITY_MISMATCH", "workspace_id must match the bound Cloud workspace.");
      }
      if (!client?.getEngineeringWorkStatus) throw new PolicyError("ENGINEERING_WORK_STATUS_CLIENT_UNAVAILABLE", "The Cloud work-status client is unavailable.");
      const alias = requireRepositoryAlias(context, repository_alias);
      if (!alias) throw new PolicyError("REPOSITORY_SELECTION_REQUIRED", "repository_alias is required.");
      let resolvedIntentId = intent_id;
      if (resolvedIntentId === undefined) {
        if (!client.resolveFreshSessionWorkContext) throw new PolicyError("WORK_CONTEXT_RESOLUTION_UNAVAILABLE", "A fresh-session work context could not be resolved.");
        workContext = await client.resolveFreshSessionWorkContext(context.capabilityToken, { workspaceId: authority.workspaceId, sessionId: authority.sessionId, deviceId: authority.deviceId }, traceContext);
        if (workContext.resolution !== "AUTO_BOUND" || !workContext.selectedIntentId) throw new PolicyError(workContext.resolution, "A unique fresh-session Engineering Intent is required.");
        resolvedIntentId = workContext.selectedIntentId;
      }
      const data = parseEngineeringWorkStatusReadback(await client.getEngineeringWorkStatus(context.capabilityToken, { workspaceId: authority.workspaceId, sessionId: authority.sessionId, intentId: resolvedIntentId, deviceId: authority.deviceId }, traceContext));
      const readbackRepository = data.repository && typeof data.repository === "object" ? (data.repository as Record<string, unknown>).repositoryId : undefined;
      if (readbackRepository !== authority.repositoryId) throw new PolicyError("REPOSITORY_AUTHORITY_MISMATCH", "engineering work status is outside the bound repository.");
      const goal = data.goal && typeof data.goal === "object" ? data.goal as Record<string, unknown> : null;
      const goalId = typeof goal?.goalId === "string" ? goal.goalId : null;
      if (goalId && client.getAcc2ShadowAttemptHistory) {
        try {
          const history = await client.getAcc2ShadowAttemptHistory(context.capabilityToken, {
            workspaceId: authority.workspaceId,
            sessionId: authority.sessionId,
            deviceId: authority.deviceId,
            goalId,
            limit: 64,
            ...(acc2_history_before_sequence === undefined ? {} : { beforeSequence: acc2_history_before_sequence }),
          }, traceContext);
          const identity = data.identity && typeof data.identity === "object" ? data.identity as Record<string, unknown> : null;
          const repository = data.repository && typeof data.repository === "object" ? data.repository as Record<string, unknown> : null;
          const exact = identity?.organizationId === history.scope.organizationId
            && identity.workspaceId === history.scope.workspaceId
            && identity.sessionId === history.scope.sessionId
            && identity.membershipId === history.scope.membershipId
            && identity.deviceId === history.scope.deviceId
            && identity.authorityRevision === history.scope.authorityRevision
            && goal !== null
            && goal.goalId === history.scope.goalId
            && goal.goalVersionId === history.scope.goalVersionId
            && repository?.repositoryId === history.scope.repositoryId
            && repository.repositoryBindingId === history.scope.repositoryBindingId;
          if (exact) acc2ShadowAttemptHistoryV1 = history;
          else warnings.push({ code: "ACC2_SHADOW_HISTORY_SCOPE_MISMATCH", message: "ACC-2 attempt history did not match the current work-status authority." });
        } catch {
          // Historical context is optional; failure does not suppress current work status.
          warnings.push({ code: "ACC2_SHADOW_HISTORY_UNAVAILABLE", message: "ACC-2 historical attempt context is unavailable." });
        }
      }
      const envelope: Envelope = { tool: "planloop_engineering_work_status_get", authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", data, warnings, errors: [], ...(workContext ? { workContext } : {}), ...(acc2ShadowAttemptHistoryV1 ? { acc2ShadowAttemptHistoryV1 } : {}) };
      const bounded = fitEngineeringWorkStatusOutput(envelope, context.config.maxStructuredContentBytes);
      return { content: [{ type: "text" as const, text: JSON.stringify(bounded, null, 2) }], structuredContent: bounded };
    } catch (error) {
      const knownFailure = error instanceof PolicyError || error instanceof ControlledAuthorityError;
      const code = knownFailure ? error.code : "ENGINEERING_WORK_STATUS_UNAVAILABLE";
      if (!knownFailure) {
        try {
          traceContext?.channel.write({
            request_id: traceContext.requestId,
            stage: "engineering.work-status.result",
            http_status: null,
            error_code: code,
            readback_valid: false,
          });
        } catch {
          // Diagnostic sink failures must not replace the safe readback fallback.
        }
      }
      const payload: Envelope = { tool: "planloop_engineering_work_status_get", authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", data: null, warnings, errors: [{ code, message: "Engineering work-status readback is unavailable." }], ...(workContext ? { workContext } : {}), ...(acc2ShadowAttemptHistoryV1 ? { acc2ShadowAttemptHistoryV1 } : {}) };
      return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }], structuredContent: payload, isError: true };
    }
  });
}
