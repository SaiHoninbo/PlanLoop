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
import { GitObservationPhaseError, observeReadonlyGit, type CommandProjection, type GitSnapshotPhaseName, type ReadonlyGitSnapshot, type RecordsProjection } from "../orchestrator/readonlyGitObservation.js";
import { projectReadonlyGitSnapshot, type ProjectedSection } from "../orchestrator/readonlyGitMarkdownProjection.js";
import { localRepositories } from "./repositorySelection.js";

const inputSchema = z.object({
  repository_alias: z.string().trim().min(1).max(64),
  comparison_ref: z.string().trim().min(1).max(256),
}).strict();

export { inputSchema as repoGitSnapshotInputSchema };

const sectionSchema = z.object({
  state: z.enum(["COMPLETE_EMPTY", "COMPLETE_WITH_RECORDS", "INCOMPLETE", "INVALID"]),
  paths: z.array(z.string()),
  command_status: z.array(z.string()),
  total_count: z.number().int().nonnegative().nullable().describe("Observed records in this section, or null when the source did not produce a complete record set. A directory rollup counts as one observed record; it does not count its child files."),
  returned_count: z.number().int().nonnegative(),
  omitted_count: z.number().int().nonnegative().nullable().describe("Known observed records omitted by response limits, or null when the source count is unknown."),
  truncated: z.boolean(),
  has_more: z.boolean().nullable().describe("True when observed records remain beyond the response cap; this does not expand untracked directory rollups. Null when the source is incomplete."),
});

const warningSchema = z.object({
  code: z.string(),
  message: z.string(),
  phase: z.string().optional(),
});

const gitPhaseTimingSchema = z.object({
  phase: z.enum(["git_worktree_check", "git_top_level", "branch", "head_before", "comparison_ref_before", "head_after", "comparison_ref_after", "commit_relationship"]),
  primary_outcome: z.enum(["SUCCESS", "NONZERO_EXIT", "SPAWN_FAILED", "TIMED_OUT", "STDOUT_LIMIT_EXCEEDED", "STDERR_LIMIT_EXCEEDED", "TERMINATED_BY_SIGNAL"]),
  semantic_outcome: z.enum(["RESOLVED", "UNRESOLVED", "INVALID_OUTPUT", "COMMAND_FAILED", "COMMAND_TIMED_OUT", "OUTPUT_LIMIT_EXCEEDED"]),
  elapsed_ms: z.number().int().nonnegative(),
  timeout_triggered: z.boolean(),
  termination_signal: z.string().nullable(),
  semantic_output_usable: z.boolean(),
});

const outputSchema = z.object({
  tool: z.literal("repo_git_snapshot_get"),
  repository_alias: z.string(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  comparison_ref: z.string(),
  comparison_commit: z.string().nullable(),
  completeness: z.enum(["COMPLETE", "PARTIAL"]).describe("Complete only when the observation and all returned path sections are complete."),
  observation_completeness: z.enum(["COMPLETE", "PARTIAL"]).describe("Completeness of the underlying Git observation before response path or byte limits."),
  git_observation_elapsed_ms: z.number().int().nonnegative().nullable(),
  git_phase_timings: z.array(gitPhaseTimingSchema).describe("Bounded Git subprocess timings outside the per-section status/diff commands; excludes HTTP transport time."),
  untracked_status_granularity: z.enum(["FILE_LEVEL", "DIRECTORY_ROLLUP", "UNAVAILABLE"]),
  cleanliness: z.enum(["CLEAN", "DIRTY", "UNKNOWN"]),
  head_stability: z.enum(["STABLE", "CHANGED", "UNKNOWN"]),
  comparison_ref_stability: z.enum(["STABLE", "CHANGED", "UNKNOWN"]),
  alignment: z.enum(["EQUAL", "DIFFERENT", "UNKNOWN"]),
  truncated: z.boolean(),
  status: sectionSchema,
  unstaged_diff: sectionSchema,
  staged_diff: sectionSchema,
  network_refresh_performed: z.literal(false),
  source_authority: sourceAuthoritySchema,
  warnings: z.array(warningSchema),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
});

type SnapshotOutput = z.infer<typeof outputSchema>;

function scalar(result: CommandProjection): string | null {
  if (!result.semanticOutputUsable) return null;
  const value = result.stdout.toString("utf8").trim();
  if (!value || value.includes("\0") || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  return value;
}

function section(value: ProjectedSection, maxItems: number, diagnostics: string[] = []): SnapshotOutput["status"] {
  const totalCount = value.state === "COMPLETE_EMPTY" || value.state === "COMPLETE_WITH_RECORDS" ? value.lines.length : null;
  const paths = value.lines.slice(0, maxItems);
  const omittedCount = totalCount === null ? null : Math.max(0, totalCount - paths.length);
  const truncated = omittedCount !== null && omittedCount > 0;
  return {
    state: value.state,
    paths,
    command_status: [...value.commandStatus, ...diagnostics],
    total_count: totalCount,
    returned_count: paths.length,
    omitted_count: omittedCount,
    truncated,
    has_more: omittedCount === null ? null : omittedCount > 0,
  };
}

function gitCommandDiagnostics(result: RecordsProjection<unknown>, phase: string): string[] {
  const diagnostics = [
    `source: ${result.source}`,
    `phase: ${phase}`,
    `primary_outcome: ${result.primaryOutcome}`,
    `semantic_outcome: ${result.semanticOutcome}`,
    `elapsed_ms: ${result.elapsedMs}`,
    `timeout_triggered: ${result.timeoutTriggered}`,
    `termination_signal: ${result.terminationSignal ?? "NONE"}`,
  ];
  if (result.source !== "STATUS_DERIVED") {
    diagnostics.push(...(result.componentOutcomes ?? []).map(component =>
      `component ${component.phase}: primary=${component.primaryOutcome}, semantic=${component.semanticOutcome}, elapsed_ms=${component.elapsedMs}, timeout=${component.timeoutTriggered}, signal=${component.terminationSignal ?? "NONE"}`,
    ));
  }
  return diagnostics;
}

function recountSection(sectionValue: SnapshotOutput["status"], outputOmission = false): void {
  sectionValue.returned_count = sectionValue.paths.length;
  sectionValue.omitted_count = sectionValue.total_count === null
    ? null
    : Math.max(0, sectionValue.total_count - sectionValue.returned_count);
  const countOmission = sectionValue.omitted_count !== null && sectionValue.omitted_count > 0;
  sectionValue.truncated = countOmission || outputOmission || sectionValue.truncated;
  sectionValue.has_more = sectionValue.omitted_count === null
    ? sectionValue.truncated ? true : null
    : sectionValue.omitted_count > 0;
}

function failureCode(error: unknown): { code: string; message: string } {
  if (error instanceof PolicyError) return { code: error.code, message: error.message };
  return {
    code: "REPOSITORY_GIT_OBSERVATION_UNAVAILABLE",
    message: "Readonly repository Git observation is unavailable.",
  };
}

function emptySection(): SnapshotOutput["status"] {
  return { state: "INCOMPLETE", paths: [], command_status: [], total_count: null, returned_count: 0, omitted_count: null, truncated: false, has_more: null };
}

type GitPhaseResult = Pick<CommandProjection, "primaryOutcome" | "semanticOutcome" | "elapsedMs" | "timeoutTriggered" | "terminationSignal" | "semanticOutputUsable">;

function phaseTiming(phase: GitSnapshotPhaseName, result: GitPhaseResult): SnapshotOutput["git_phase_timings"][number] {
  return {
    phase,
    primary_outcome: result.primaryOutcome,
    semantic_outcome: result.semanticOutcome,
    elapsed_ms: result.elapsedMs,
    timeout_triggered: result.timeoutTriggered,
    termination_signal: result.terminationSignal,
    semantic_output_usable: result.semanticOutputUsable,
  };
}

function warningForGitPhase(phase: string, result: GitPhaseResult): SnapshotOutput["warnings"][number] | null {
  if (result.semanticOutputUsable && result.semanticOutcome === "RESOLVED" && result.primaryOutcome === "SUCCESS") return null;
  const timedOut = result.timeoutTriggered || result.primaryOutcome === "TIMED_OUT" || result.semanticOutcome === "COMMAND_TIMED_OUT";
  const signal = result.terminationSignal ? `, termination_signal=${result.terminationSignal}` : "";
  return {
    code: timedOut ? "git_command_timeout" : "git_observation_incomplete",
    phase,
    message: `${phase} did not produce a complete Git result (primary_outcome=${result.primaryOutcome}, semantic_outcome=${result.semanticOutcome}, elapsed_ms=${result.elapsedMs}${signal}).`,
  };
}

export function warningsForReadonlyGitSnapshot(snapshot: ReadonlyGitSnapshot): SnapshotOutput["warnings"] {
  const warnings: SnapshotOutput["warnings"] = [];
  const add = (phase: string, result: GitPhaseResult): void => {
    const warning = warningForGitPhase(phase, result);
    if (warning) warnings.push(warning);
  };

  add("branch", snapshot.branch);
  add("head_before", snapshot.headBefore);
  if (snapshot.comparisonRef !== "HEAD") add("comparison_ref_before", snapshot.comparisonBefore);

  const statusComponents = snapshot.status.componentOutcomes ?? [];
  if (statusComponents.length > 0) {
    for (const component of statusComponents) add(component.phase, component);
    if (snapshot.status.records === null && statusComponents.every(component => component.semanticOutputUsable && component.semanticOutcome === "RESOLVED")) {
      add("status_aggregation", snapshot.status);
    }
  } else if (snapshot.status.records === null) {
    add("git_status", snapshot.status);
  }

  if (snapshot.unstagedDiff.source === "GIT_DIFF" && snapshot.unstagedDiff.records === null) add("unstaged_diff", snapshot.unstagedDiff);
  if (snapshot.stagedDiff.source === "GIT_DIFF" && snapshot.stagedDiff.records === null) add("staged_diff", snapshot.stagedDiff);
  if (snapshot.status.records !== null && snapshot.unstagedDiff.source === "STATUS_DERIVED" && snapshot.unstagedDiff.records === null) add("unstaged_diff_derivation", snapshot.unstagedDiff);
  if (snapshot.status.records !== null && snapshot.stagedDiff.source === "STATUS_DERIVED" && snapshot.stagedDiff.records === null) add("staged_diff_derivation", snapshot.stagedDiff);
  if (snapshot.relationship) add("commit_relationship", snapshot.relationship);
  add("head_after", snapshot.headAfter);
  if (snapshot.comparisonRef !== "HEAD") add("comparison_ref_after", snapshot.comparisonAfter);
  return warnings;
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

const STRUCTURED_CONTENT_WARNING = {
  code: "structured_content_budget",
  message: "Repository snapshot output was truncated to the configured structured-content byte budget.",
};
const PATH_COUNT_WARNING = {
  code: "path_count_limit",
  message: "One or more Git snapshot sections omit observed paths; per-section counts identify the omitted records.",
  phase: "response_limit",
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
    git_phase_timings: [...output.git_phase_timings],
  };

  const sections = [candidate.status, candidate.unstaged_diff, candidate.staged_diff];
  while (utf8Bytes(candidate) > budget) {
    const largest = sections
      .filter(sectionValue => sectionValue.paths.length > 0)
      .sort((left, right) => right.paths.length - left.paths.length)[0];
    if (largest) {
      largest.paths.pop();
      recountSection(largest, true);
      continue;
    }
    const commandStatus = sections
      .filter(sectionValue => sectionValue.command_status.length > 0)
      .sort((left, right) => right.command_status.length - left.command_status.length)[0];
    if (commandStatus) {
      commandStatus.command_status.pop();
      continue;
    }
    if (candidate.git_phase_timings.length > 0) {
      candidate.git_phase_timings.pop();
      continue;
    }
    break;
  }
  return candidate;
}

/** Expose the existing bounded Git observation as repository-scoped metadata. */
export function registerRepositoryGitSnapshotTool(
  server: McpServer,
  context: PolicyContext,
  observe: typeof observeReadonlyGit = observeReadonlyGit,
): void {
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
        const snapshot = await observe({ rootPath: root.rootRealPath, comparisonRef: ref });
        const projection = projectReadonlyGitSnapshot(snapshot);
        const maxItems = Math.min(context.config.maxSearchResults, 100);
        const status = section(projection.status, maxItems, gitCommandDiagnostics(snapshot.status, "git_status"));
        const unstagedDiff = section(projection.unstagedDiff, maxItems, gitCommandDiagnostics(snapshot.unstagedDiff, "unstaged_diff"));
        const stagedDiff = section(projection.stagedDiff, maxItems, gitCommandDiagnostics(snapshot.stagedDiff, "staged_diff"));
        const hasPathLimitTruncation = [status, unstagedDiff, stagedDiff].some(item => item.truncated);
        const output: SnapshotOutput = {
          tool: "repo_git_snapshot_get",
          repository_alias: alias,
          branch: scalar(snapshot.branch),
          head: scalar(snapshot.headBefore),
          comparison_ref: ref,
          comparison_commit: scalar(snapshot.comparisonBefore),
          completeness: snapshot.completeness === "COMPLETE" && !hasPathLimitTruncation ? "COMPLETE" : "PARTIAL",
          observation_completeness: snapshot.completeness,
          git_observation_elapsed_ms: snapshot.observationElapsedMs ?? null,
          git_phase_timings: (snapshot.gitPhaseTimings ?? []).map(item => phaseTiming(item.phase, item)),
          untracked_status_granularity: snapshot.untrackedStatusGranularity,
          cleanliness: snapshot.cleanliness,
          head_stability: snapshot.headStability,
          comparison_ref_stability: snapshot.comparisonRefStability,
          alignment: snapshot.alignment,
          truncated: hasPathLimitTruncation,
          status,
          unstaged_diff: unstagedDiff,
          staged_diff: stagedDiff,
          network_refresh_performed: false,
          source_authority: sourceAuthority,
          warnings: [
            ...warningsForReadonlyGitSnapshot(snapshot),
            ...(snapshot.untrackedStatusGranularity === "DIRECTORY_ROLLUP"
              ? [{ code: "untracked_directory_rollup", message: "Git summarized one or more untracked directories; child paths are not enumerated, so this snapshot is partial." }]
              : []),
            ...(hasPathLimitTruncation
              ? [PATH_COUNT_WARNING]
              : []),
          ],
          errors: [],
        };
        const bounded = fitStructuredOutput(output, context.config.maxStructuredContentBytes);
        return { content: [{ type: "text", text: JSON.stringify(bounded, null, 2) }], structuredContent: bounded };
      } catch (error) {
        const phaseWarning = error instanceof GitObservationPhaseError
          ? warningForGitPhase(error.phase, error.result)
          : null;
        const output: SnapshotOutput = {
          tool: "repo_git_snapshot_get",
          repository_alias: alias,
          branch: null,
          head: null,
          comparison_ref: safeComparisonRefForOutput(comparison_ref),
          comparison_commit: null,
          completeness: "PARTIAL",
          observation_completeness: "PARTIAL",
          git_observation_elapsed_ms: error instanceof GitObservationPhaseError ? error.observationElapsedMs ?? null : null,
          git_phase_timings: error instanceof GitObservationPhaseError ? [phaseTiming(error.phase, error.result)] : [],
          untracked_status_granularity: "UNAVAILABLE",
          cleanliness: "UNKNOWN",
          head_stability: "UNKNOWN",
          comparison_ref_stability: "UNKNOWN",
          alignment: "UNKNOWN",
          truncated: false,
          status: emptySection(),
          unstaged_diff: emptySection(),
          staged_diff: emptySection(),
          network_refresh_performed: false,
          source_authority: sourceAuthority,
          warnings: phaseWarning ? [phaseWarning] : [],
          errors: [failureCode(error)],
        };
        const bounded = fitStructuredOutput(output, context.config.maxStructuredContentBytes);
        return { content: [{ type: "text", text: JSON.stringify(bounded, null, 2) }], structuredContent: bounded, isError: true };
      }
    },
  );
}
