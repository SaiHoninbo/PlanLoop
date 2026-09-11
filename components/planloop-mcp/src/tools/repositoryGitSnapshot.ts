import * as z from "zod";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PolicyContext } from "../policy.js";
import { PolicyError, requireRepositoryAlias } from "../policy.js";
import {
  assertSourceAvailable,
  sourceAuthorityFor,
  sourceAuthoritySchema,
} from "../repositorySourceAuthority.js";
import { observeReadonlyGit, type CommandProjection } from "../orchestrator/readonlyGitObservation.js";
import { projectReadonlyGitSnapshot, type ProjectedSection } from "../orchestrator/readonlyGitMarkdownProjection.js";
import { localRepositories } from "./repositorySelection.js";
import { projectGoalWorktreeBinding, type WorktreeIdentityProjection } from "@planloop/shared-contracts";

const inputSchema = z.object({
  repository_alias: z.string().trim().min(1).max(64),
  comparison_ref: z.string().trim().min(1).max(256),
}).strict();

const sectionSchema = z.object({
  state: z.enum(["COMPLETE_EMPTY", "COMPLETE_WITH_RECORDS", "INCOMPLETE", "INVALID"]),
  paths: z.array(z.string()),
  command_status: z.array(z.string()),
});

const outputSchema = z.object({
  tool: z.literal("repo_git_snapshot_get"),
  repository_alias: z.string(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  comparison_ref: z.string(),
  comparison_commit: z.string().nullable(),
  completeness: z.enum(["COMPLETE", "PARTIAL"]),
  cleanliness: z.enum(["CLEAN", "DIRTY", "UNKNOWN"]),
  head_stability: z.enum(["STABLE", "CHANGED", "UNKNOWN"]),
  comparison_ref_stability: z.enum(["STABLE", "CHANGED", "UNKNOWN"]),
  alignment: z.enum(["EQUAL", "DIFFERENT", "UNKNOWN"]),
  repository_identity: z.object({
    status: z.enum(["PROVEN", "PARTIAL", "NOT_PROVEN"]),
    repository_id: z.string().nullable(),
    canonical_remote_identity: z.null(),
    provenance: z.enum(["CONTROLLED_BOUND_AUTHORITY", "LOCAL_REPOSITORY_METADATA", "NOT_PROVEN"]),
  }),
  observation_id: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
  observed_at: z.string().datetime({ offset: true }).nullable(),
  observation_source: z.literal("LOCAL_READONLY_GIT"),
  observation_coherence: z.enum(["COHERENT", "PARTIAL", "NOT_PROVEN"]),
  status_digest: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
  comparison_ref_kind: z.enum(["LOCAL_TRACKING_REF", "LOCAL_REF"]),
  tracking_ref: z.object({
    kind: z.enum(["LOCAL_TRACKING_REF", "LOCAL_REF"]),
    revision: z.string().nullable(),
    observed_at: z.string().datetime({ offset: true }).nullable(),
    freshness: z.literal("NOT_PROVEN"),
    provenance: z.literal("LOCAL_GIT_REF"),
  }),
  local_vs_tracking_ref: z.enum(["ALIGNED", "AHEAD", "BEHIND", "DIVERGED", "NOT_PROVEN"]),
  local_vs_live_remote: z.literal("NOT_PROVEN"),
  worktree_identity: z.object({
    status: z.enum(["PROVEN", "PARTIAL", "NOT_PROVEN"]),
    path_digest: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
    device: z.string().nullable(),
    inode: z.string().nullable(),
    location_revision: z.number().int().positive().nullable(),
  }),
  goal_worktree_binding: z.object({
    status: z.enum(["PROVEN", "PARTIAL", "NOT_PROVEN", "STALE", "MISMATCH"]),
    freshness: z.enum(["FRESH", "STALE", "NOT_PROVEN"]),
    provenance: z.enum(["CLOUD_CONTROL_PLANE", "LOCAL_READONLY_GIT_OBSERVATION", "DESKTOP_ATTESTED_OBSERVATION", "COMPOSED"]),
    goal_id: z.string().nullable(),
    repository_id: z.string().nullable(),
    binding_id: z.string().nullable(),
    worktree_identity: z.object({
      status: z.enum(["PROVEN", "PARTIAL", "NOT_PROVEN"]),
      path_digest: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
      device: z.string().nullable(),
      inode: z.string().nullable(),
      location_revision: z.number().int().positive().nullable(),
    }),
    reason: z.string(),
  }),
  live_remote: z.object({
    status: z.literal("NOT_PROVEN"),
    revision: z.null(),
    observed_at: z.null(),
    freshness: z.literal("NOT_PROVEN"),
    provenance: z.literal("NO_LIVE_REMOTE_READBACK"),
    reason: z.string(),
  }),
  truncated: z.boolean(),
  status: sectionSchema,
  unstaged_diff: sectionSchema,
  staged_diff: sectionSchema,
  network_refresh_performed: z.literal(false),
  source_authority: sourceAuthoritySchema,
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
});

type SnapshotOutput = z.infer<typeof outputSchema>;

function scalar(result: CommandProjection): string | null {
  if (!result.semanticOutputUsable) return null;
  const value = result.stdout.toString("utf8").trim();
  if (!value || value.includes("\0") || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  return value;
}

function section(value: ProjectedSection, maxItems: number): SnapshotOutput["status"] {
  return {
    state: value.state,
    paths: value.lines.slice(0, maxItems),
    command_status: value.commandStatus,
  };
}

function failureCode(error: unknown): { code: string; message: string } {
  if (error instanceof PolicyError) return { code: error.code, message: error.message };
  return {
    code: "REPOSITORY_GIT_OBSERVATION_UNAVAILABLE",
    message: "Readonly repository Git observation is unavailable.",
  };
}

function emptySection(): SnapshotOutput["status"] {
  return { state: "INCOMPLETE", paths: [], command_status: [] };
}

function validateComparisonRef(value: string): string {
  const comparisonRef = value.trim();
  if (path.isAbsolute(comparisonRef) || comparisonRef.startsWith("-") || /[\u0000-\u001f\u007f]/u.test(comparisonRef)) {
    throw new PolicyError("COMPARISON_REF_INVALID", "comparison_ref must be a local Git ref, not a path or command option.");
  }
  return comparisonRef;
}

function safeComparisonRefForOutput(value: string): string {
  const comparisonRef = value.trim();
  if (path.isAbsolute(comparisonRef) || comparisonRef.startsWith("-") || /[\u0000-\u001f\u007f]/u.test(comparisonRef)) {
    return "[invalid]";
  }
  return comparisonRef;
}

function comparisonRefKind(value: string): "LOCAL_TRACKING_REF" | "LOCAL_REF" {
  return /^(?:origin\/|refs\/remotes\/)/u.test(value) ? "LOCAL_TRACKING_REF" : "LOCAL_REF";
}

function goalWorktreeBindingOutput(
  context: PolicyContext,
  observedWorktreeIdentity: WorktreeIdentityProjection | null,
): SnapshotOutput["goal_worktree_binding"] {
  const projection = projectGoalWorktreeBinding({
    // A local snapshot does not carry an authoritative Cloud Goal→worktree
    // binding.  Keep this NOT_PROVEN until both sides are supplied by an
    // existing trusted binding seam; repository aliases and HEADs are not
    // sufficient evidence.
    goalId: context.authority?.activeGoalRef ?? null,
    repositoryId: context.authority?.repositoryId ?? null,
    observedWorktreeIdentity,
    freshness: "NOT_PROVEN",
    provenance: context.serverMode === "controlled_readonly" ? "COMPOSED" : "LOCAL_READONLY_GIT_OBSERVATION",
  });
  return {
    status: projection.status,
    freshness: projection.freshness,
    provenance: projection.provenance,
    goal_id: projection.goalId,
    repository_id: projection.repositoryId,
    binding_id: projection.bindingId,
    worktree_identity: {
      status: projection.worktreeIdentity.status,
      path_digest: projection.worktreeIdentity.pathDigest,
      device: projection.worktreeIdentity.device,
      inode: projection.worktreeIdentity.inode,
      location_revision: projection.worktreeIdentity.locationRevision ?? null,
    },
    reason: projection.reason,
  };
}

function repositoryIdentityOutput(
  context: PolicyContext,
  repositoryId: string | null,
): SnapshotOutput["repository_identity"] {
  if (context.serverMode === "controlled_readonly" && context.authority?.repositoryId) {
    return { status: "PROVEN", repository_id: context.authority.repositoryId, canonical_remote_identity: null, provenance: "CONTROLLED_BOUND_AUTHORITY" };
  }
  if (repositoryId) {
    return { status: "PROVEN", repository_id: repositoryId, canonical_remote_identity: null, provenance: "LOCAL_REPOSITORY_METADATA" };
  }
  return { status: "NOT_PROVEN", repository_id: null, canonical_remote_identity: null, provenance: "NOT_PROVEN" };
}

const STRUCTURED_CONTENT_WARNING = {
  code: "structured_content_budget",
  message: "Repository snapshot output was truncated to the configured structured-content byte budget.",
};

function utf8Bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/**
 * Keep the structured response itself within the configured byte budget.
 * Entries are removed as whole UTF-8-safe strings and the response explicitly
 * advertises truncation, so callers cannot mistake a bounded view for full
 * repository coverage.
 */
function fitStructuredOutput(output: SnapshotOutput, budget: number): SnapshotOutput {
  if (utf8Bytes(output) <= budget) return output;

  const candidate: SnapshotOutput = {
    ...output,
    truncated: true,
    completeness: "PARTIAL",
    warnings: [...output.warnings, STRUCTURED_CONTENT_WARNING],
    status: { ...output.status, paths: [...output.status.paths], command_status: [...output.status.command_status] },
    unstaged_diff: { ...output.unstaged_diff, paths: [...output.unstaged_diff.paths], command_status: [...output.unstaged_diff.command_status] },
    staged_diff: { ...output.staged_diff, paths: [...output.staged_diff.paths], command_status: [...output.staged_diff.command_status] },
  };

  const sections = [candidate.status, candidate.unstaged_diff, candidate.staged_diff];
  while (utf8Bytes(candidate) > budget) {
    const largest = sections
      .filter(sectionValue => sectionValue.paths.length > 0)
      .sort((left, right) => right.paths.length - left.paths.length)[0];
    if (largest) {
      largest.paths.pop();
      continue;
    }
    const commandStatus = sections
      .filter(sectionValue => sectionValue.command_status.length > 0)
      .sort((left, right) => right.command_status.length - left.command_status.length)[0];
    if (commandStatus) {
      commandStatus.command_status.pop();
      continue;
    }
    break;
  }

  // The provenance envelope is intentionally rich.  When a caller chooses a
  // very small structured-content budget, preserve the schema and the
  // fail-closed state but drop optional identity payloads before giving up on
  // the byte bound.  A bounded response remains explicitly truncated, so
  // consumers must not treat the redacted fields as unknown proof.
  if (utf8Bytes(candidate) > budget) {
    candidate.observation_id = null;
    candidate.observed_at = null;
    candidate.status_digest = null;
    candidate.tracking_ref = { ...candidate.tracking_ref, revision: null, observed_at: null };
    candidate.worktree_identity = { ...candidate.worktree_identity, path_digest: null, device: null, inode: null };
    candidate.goal_worktree_binding = {
      ...candidate.goal_worktree_binding,
      goal_id: null,
      repository_id: null,
      binding_id: null,
      worktree_identity: { ...candidate.goal_worktree_binding.worktree_identity, path_digest: null, device: null, inode: null },
      reason: "NOT_PROVEN",
    };
    candidate.live_remote = { ...candidate.live_remote, reason: "NOT_PROVEN" };
    candidate.warnings = candidate.warnings.map(warning => ({ ...warning, message: "Output bounded." }));
  }
  // At the configured lower bound the fixed contract envelope itself must
  // still fit.  Remove non-essential human text and optional scalar facts in
  // a deterministic final pass; enum/authority fields remain explicit.
  if (utf8Bytes(candidate) > budget) {
    candidate.branch = null;
    candidate.head = null;
    candidate.comparison_ref = "[bounded]";
    candidate.comparison_commit = null;
    candidate.repository_identity = { ...candidate.repository_identity, repository_id: null };
    candidate.tracking_ref = { ...candidate.tracking_ref, revision: null, observed_at: null };
    candidate.goal_worktree_binding = {
      ...candidate.goal_worktree_binding,
      goal_id: null,
      repository_id: null,
      binding_id: null,
      reason: "NOT_PROVEN",
    };
    candidate.live_remote = { ...candidate.live_remote, reason: "NOT_PROVEN" };
    candidate.source_authority = {
      ...candidate.source_authority,
      resolution: "PARTIAL",
      authority_class: "NONE",
      cloud_authoritative: false,
      goal_binding_proven: false,
      fallback_used: false,
      cross_source_substitution: false,
      requested_sources_satisfied: false,
      available_sources: [],
    };
    candidate.warnings = [{ code: "structured_content_budget", message: "" }];
    candidate.errors = candidate.errors.length > 0 ? [{ code: "BOUNDED", message: "Output bounded." }] : [];
  }
  return candidate;
}

/** Expose the existing bounded Git observation as repository-scoped metadata. */
export function registerRepositoryGitSnapshotTool(server: McpServer, context: PolicyContext): void {
  server.registerTool(
    "repo_git_snapshot_get",
    {
      description: "Read a bounded local Git snapshot for an explicitly selected repository and comparison ref. No Git writes, shell commands, absolute paths, or remote refresh are performed.",
      inputSchema,
      outputSchema,
    },
    async ({ repository_alias, comparison_ref }) => {
      const sourceAuthority = sourceAuthorityFor(context, { requestedScope: "LOCAL_ONLY" });
      let alias = repository_alias;
      try {
        assertSourceAvailable(sourceAuthority);
        alias = requireRepositoryAlias(context, repository_alias) ?? repository_alias.trim().toLowerCase();
        // Controlled contexts intentionally expose the scoped root as `bound`,
        // while callers still address it by the externally authorized alias.
        const rootAlias = context.serverMode === "controlled_readonly" ? "bound" : alias;
        const root = context.rootByAlias.get(rootAlias);
        if (!root) throw new PolicyError("REPOSITORY_ALIAS_NOT_FOUND", "repository_alias does not match a configured repository.");
        const eligible = localRepositories(context).filter(repository => repository.repository_alias.toLowerCase() === alias.toLowerCase());
        if (eligible.length === 0) throw new PolicyError("REPOSITORY_NOT_ELIGIBLE", "repository_alias is not an active classified local repository.");
        if (eligible.length !== 1) throw new PolicyError("REPOSITORY_ALIAS_AMBIGUOUS", "repository_alias does not identify a unique local repository.");
        const ref = validateComparisonRef(comparison_ref);
        const snapshot = await observeReadonlyGit({ rootPath: root.rootRealPath, comparisonRef: ref });
        const projection = projectReadonlyGitSnapshot(snapshot);
        const maxItems = Math.min(context.config.maxSearchResults, 100);
        const observedAt = snapshot.observedAt ?? null;
        const refKind = comparisonRefKind(ref);
        const worktreeIdentity = snapshot.worktreeIdentity ?? { status: "NOT_PROVEN" as const, pathDigest: null, device: null, inode: null, locationRevision: null };
        const observedWorktreeIdentity = context.authority?.locationRevision !== undefined
          ? { ...worktreeIdentity, locationRevision: context.authority.locationRevision }
          : worktreeIdentity;
        const output: SnapshotOutput = {
          tool: "repo_git_snapshot_get",
          repository_alias: alias,
          branch: scalar(snapshot.branch),
          head: scalar(snapshot.headBefore),
          comparison_ref: ref,
          comparison_commit: scalar(snapshot.comparisonBefore),
          completeness: snapshot.completeness,
          cleanliness: snapshot.cleanliness,
          head_stability: snapshot.headStability,
          comparison_ref_stability: snapshot.comparisonRefStability,
          alignment: snapshot.alignment,
          repository_identity: repositoryIdentityOutput(context, eligible[0]?.logical_repository_id ?? context.authority?.repositoryId ?? null),
          observation_id: snapshot.observationId ?? null,
          observed_at: observedAt,
          observation_source: "LOCAL_READONLY_GIT",
          observation_coherence: snapshot.observationCoherence ?? "NOT_PROVEN",
          status_digest: snapshot.statusDigest ?? null,
          comparison_ref_kind: refKind,
          tracking_ref: { kind: refKind, revision: scalar(snapshot.comparisonBefore), observed_at: observedAt, freshness: "NOT_PROVEN", provenance: "LOCAL_GIT_REF" },
          local_vs_tracking_ref: refKind === "LOCAL_TRACKING_REF" ? (snapshot.localVsComparisonRef ?? "NOT_PROVEN") : "NOT_PROVEN",
          local_vs_live_remote: "NOT_PROVEN",
          worktree_identity: { status: observedWorktreeIdentity.status, path_digest: observedWorktreeIdentity.pathDigest, device: observedWorktreeIdentity.device, inode: observedWorktreeIdentity.inode, location_revision: observedWorktreeIdentity.locationRevision ?? null },
          goal_worktree_binding: goalWorktreeBindingOutput(context, observedWorktreeIdentity),
          live_remote: { status: "NOT_PROVEN", revision: null, observed_at: null, freshness: "NOT_PROVEN", provenance: "NO_LIVE_REMOTE_READBACK", reason: "No live remote readback or network refresh was performed." },
          truncated: false,
          status: section(projection.status, maxItems),
          unstaged_diff: section(projection.unstagedDiff, maxItems),
          staged_diff: section(projection.stagedDiff, maxItems),
          network_refresh_performed: false,
          source_authority: sourceAuthority,
          warnings: [],
          errors: [],
        };
        const bounded = fitStructuredOutput(output, context.config.maxStructuredContentBytes);
        return { content: [{ type: "text", text: JSON.stringify(bounded, null, 2) }], structuredContent: bounded };
      } catch (error) {
        const output: SnapshotOutput = {
          tool: "repo_git_snapshot_get",
          repository_alias: alias,
          branch: null,
          head: null,
          comparison_ref: safeComparisonRefForOutput(comparison_ref),
          comparison_commit: null,
          completeness: "PARTIAL",
          cleanliness: "UNKNOWN",
          head_stability: "UNKNOWN",
          comparison_ref_stability: "UNKNOWN",
          alignment: "UNKNOWN",
          repository_identity: repositoryIdentityOutput(context, null),
          observation_id: null,
          observed_at: null,
          observation_source: "LOCAL_READONLY_GIT",
          observation_coherence: "NOT_PROVEN",
          status_digest: null,
          comparison_ref_kind: comparisonRefKind(safeComparisonRefForOutput(comparison_ref)),
          tracking_ref: { kind: comparisonRefKind(safeComparisonRefForOutput(comparison_ref)), revision: null, observed_at: null, freshness: "NOT_PROVEN", provenance: "LOCAL_GIT_REF" },
          local_vs_tracking_ref: "NOT_PROVEN",
          local_vs_live_remote: "NOT_PROVEN",
          worktree_identity: { status: "NOT_PROVEN", path_digest: null, device: null, inode: null, location_revision: null },
          goal_worktree_binding: goalWorktreeBindingOutput(context, null),
          live_remote: { status: "NOT_PROVEN", revision: null, observed_at: null, freshness: "NOT_PROVEN", provenance: "NO_LIVE_REMOTE_READBACK", reason: "No live remote readback or network refresh was performed." },
          truncated: false,
          status: emptySection(),
          unstaged_diff: emptySection(),
          staged_diff: emptySection(),
          network_refresh_performed: false,
          source_authority: sourceAuthority,
          warnings: [],
          errors: [failureCode(error)],
        };
        const bounded = fitStructuredOutput(output, context.config.maxStructuredContentBytes);
        return { content: [{ type: "text", text: JSON.stringify(bounded, null, 2) }], structuredContent: bounded, isError: true };
      }
    },
  );
}
