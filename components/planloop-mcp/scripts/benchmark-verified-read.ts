import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { parseConfig } from "../src/config.js";
import { createPolicyContext, readTextFile, resolveScopedPath } from "../src/policy.js";
import { registerReadFileTool } from "../src/tools/readFile.js";
import { registerReadFilesTool } from "../src/tools/readFiles.js";
import { observeReadAnchors } from "../src/orchestrator/readonlyGitObservation.js";
import { registerSearchTextTool } from "../src/tools/searchText.js";
import { createReadonlyApp } from "../src/index.js";

type ToolResult = { isError?: boolean; structuredContent: any };
type ToolHandler = (input: Record<string, unknown>) => Promise<ToolResult>;

const ITERATIONS = 8;
const MAX_CONCURRENT_READS = 4;
// The scheduler's effective default is max(32 KiB baseline, maxFileBytes),
// which is 256 KiB for the default policy. This accommodates one complete
// source buffer while still limiting ordinary files by the smaller baseline.
const MAX_IN_FLIGHT_BYTES = 256 * 1024;
const ITEM_MAX_BYTES = 16 * 1024;

function readGitOutput(args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 2_000,
      maxBuffer: 16 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    }).trimEnd();
  } catch {
    return null;
  }
}

function captureRepositoryState(): { head: string | null; trackedStatusEntries: number | null } {
  const head = readGitOutput(["rev-parse", "--verify", "HEAD"]);
  const trackedStatus = readGitOutput(["status", "--porcelain=v1", "--untracked-files=no"]);
  return {
    head: head?.trim() || null,
    trackedStatusEntries: trackedStatus === null
      ? null
      : trackedStatus.trim().length === 0
        ? 0
        : trackedStatus.trimEnd().split(/\r?\n/).length,
  };
}

function capture(register: (server: never, context: any) => void, context: any): ToolHandler {
  let handler: ToolHandler | undefined;
  const server = {
    registerTool(_name: string, _definition: unknown, callback: ToolHandler): void {
      handler = callback;
    },
  };
  register(server as never, context);
  if (!handler) throw new Error("tool handler was not registered");
  return handler;
}

function initializeGitFixture(root: string): void {
  const git = (args: string[]) => execFileSync("git", args, {
    cwd: root,
    timeout: 5_000,
    stdio: ["ignore", "pipe", "ignore"],
  });
  git(["init", "--quiet"]);
  git(["-c", "user.name=PlanLoop Benchmark", "-c", "user.email=benchmark@example.invalid", "add", "-A"]);
  git(["-c", "user.name=PlanLoop Benchmark", "-c", "user.email=benchmark@example.invalid", "commit", "--quiet", "-m", "fixture"]);
}

function percentile(values: number[], fraction: number): number {
  const ordered = [...values].sort((left, right) => left - right);
  if (!ordered.length) return 0;
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * fraction) - 1));
  return ordered[index] ?? 0;
}

function formatMs(value: number): number {
  return Number(value.toFixed(3));
}

function sourceBytesFrom(result: ToolResult, batch: boolean): number {
  if (batch) {
    return (result.structuredContent.data.items as Array<{ byte_length: number }>).reduce((total, item) => total + item.byte_length, 0);
  }
  return result.structuredContent.data.byte_length;
}

function serializedHandlerResultBytes(result: unknown): number {
  return Buffer.byteLength(JSON.stringify(result), "utf8");
}

function estimatedByteTokens(bytes: number): { value: number; status: "ESTIMATED"; basis: "SERIALIZED_HANDLER_RESULT_BYTES_DIV_4" } {
  return { value: Math.ceil(bytes / 4), status: "ESTIMATED", basis: "SERIALIZED_HANDLER_RESULT_BYTES_DIV_4" };
}

function assertSuccess(result: ToolResult): void {
  if (result.isError || result.structuredContent.errors?.length) {
    throw new Error(`benchmark read failed: ${JSON.stringify(result.structuredContent.errors)}`);
  }
}

function isSandboxPermissionError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    if ((current as NodeJS.ErrnoException).code === "EPERM") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function projectionIdentity(result: ToolResult, batch: boolean): Array<{ digest: string | null; projection: string | null; content: string }> {
  if (batch) {
    return result.structuredContent.data.items.map((item: any) => ({
      digest: item.full_source_content_digest,
      projection: item.returned_projection_digest,
      content: item.content,
    }));
  }
  const item = result.structuredContent.data;
  return [{ digest: item.full_source_content_digest, projection: item.returned_projection_digest, content: item.content }];
}

function peakReservation(fileSizes: number[]): number {
  let activeCount = 0;
  let inFlight = 0;
  let peak = 0;
  for (const size of fileSizes) {
    const reservation = Math.max(1, Math.min(256 * 1024, size));
    if (activeCount > 0 && (activeCount >= MAX_CONCURRENT_READS || inFlight + reservation > MAX_IN_FLIGHT_BYTES)) {
      activeCount = 0;
      inFlight = 0;
    }
    activeCount += 1;
    inFlight += reservation;
    peak = Math.max(peak, inFlight);
    if (reservation > MAX_IN_FLIGHT_BYTES || activeCount >= MAX_CONCURRENT_READS || inFlight >= MAX_IN_FLIGHT_BYTES) {
      activeCount = 0;
      inFlight = 0;
    }
  }
  return peak;
}

async function main(): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-verified-read-benchmark-"));
  try {
    const fileSizes = [128, 4 * 1024, 16 * 1024, 64 * 1024, 256 * 1024, 8 * 1024, 32 * 1024, 2 * 1024];
    const paths = fileSizes.map((_, index) => `fixture-${index}.txt`);
    for (const [index, size] of fileSizes.entries()) {
      const prefix = `fixture-${index} needle\n`;
      const repeated = prefix.repeat(Math.ceil(size / Buffer.byteLength(prefix, "utf8")));
      await fs.writeFile(path.join(root, paths[index]!), Buffer.from(repeated, "utf8").subarray(0, size));
    }
    initializeGitFixture(root);

    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = capture(registerReadFileTool, context);
    let batchGitObservationCalls = 0;
    const batchGitObservationDurationsMs: number[] = [];
    const readFiles = capture((server, policyContext) => registerReadFilesTool(server, policyContext, async (rootPath, scope) => {
      batchGitObservationCalls += 1;
      const startedAt = performance.now();
      try {
        return await observeReadAnchors(rootPath, scope);
      } finally {
        batchGitObservationDurationsMs.push(performance.now() - startedAt);
      }
    }), context);
    const searchText = capture(registerSearchTextTool, context);
    const toolCallCounts = { read_file: 0, read_files: 0, search_text: 0 };
    const batchGitObservationCallsPerBatch: number[] = [];
    const bounded = { max_bytes: 8 * 1024 };

    const serial = async (selected: string[], options: Record<string, unknown> = bounded): Promise<ToolResult[]> => {
      const results: ToolResult[] = [];
      for (const relativePath of selected) {
        toolCallCounts.read_file += 1;
        const result = await readFile({ relative_path: relativePath, ...options });
        assertSuccess(result);
        results.push(result);
      }
      return results;
    };
    const batch = async (selected: string[], options: Record<string, unknown> = bounded): Promise<ToolResult> => {
      toolCallCounts.read_files += 1;
      const observationsBefore = batchGitObservationCalls;
      const result = await readFiles({ requests: selected.map(relative_path => ({ relative_path, ...options })) });
      assertSuccess(result);
      batchGitObservationCallsPerBatch.push(batchGitObservationCalls - observationsBefore);
      return result;
    };

    // Warm both paths once so the reported samples are not dominated by
    // tsx/module and first-call filesystem setup.
    await serial([paths[0]!]);
    await batch([paths[0]!]);

    const shapes: Array<{ name: string; selected: string[]; canonical: "serial" | "batch" }> = [
      // Keep this fixture below the output cap so the full-read comparison is
      // genuinely unprojected in both handlers; the max-file shape below
      // exercises the large-source bounded projection separately.
      { name: "single_full", selected: [paths[0]!], canonical: "serial" },
      { name: "single_bounded", selected: [paths[0]!], canonical: "serial" },
      { name: "2_file_batch", selected: paths.slice(0, 2), canonical: "batch" },
      { name: "2_file_duplicate_same_chain", selected: [paths[0]!, paths[0]!], canonical: "batch" },
      { name: "4_file_batch", selected: paths.slice(0, 4), canonical: "batch" },
      { name: "8_file_batch_mixed_sizes", selected: paths, canonical: "batch" },
      { name: "max_allowed_file", selected: [paths[4]!], canonical: "batch" },
    ];
    const benchmark: Record<string, unknown>[] = [];
    const eventLoop = monitorEventLoopDelay({ resolution: 10 });
    eventLoop.enable();

    for (const shape of shapes) {
      const observationIndexBeforeShape = batchGitObservationCallsPerBatch.length;
      const observationDurationIndexBeforeShape = batchGitObservationDurationsMs.length;
      const serialTimes: number[] = [];
      const batchTimes: number[] = [];
      let serialBytes = 0;
      let batchBytes = 0;
      let lastSerial: ToolResult[] = [];
      let lastBatch: ToolResult | undefined;
      for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
        const serialStarted = performance.now();
        const options = shape.name === "single_full" ? {} : bounded;
        lastSerial = await serial(shape.selected, options);
        serialTimes.push(performance.now() - serialStarted);
        serialBytes = lastSerial.reduce((total, result) => total + sourceBytesFrom(result, false), 0);

        const batchStarted = performance.now();
        lastBatch = await batch(shape.selected, options);
        batchTimes.push(performance.now() - batchStarted);
        batchBytes = sourceBytesFrom(lastBatch, true);
      }

      const serialized = lastSerial.map(result => projectionIdentity(result, false)[0]);
      const batched = projectionIdentity(lastBatch!, true);
      const equivalent = serialized.length === batched.length && serialized.every((item, index) => {
        const other = batched[index];
        return item?.digest === other?.digest && item?.projection === other?.projection && item?.content === other?.content;
      });
      const batchTruncated = lastBatch!.structuredContent.truncated === true;
      const resolvedSizes = shape.selected.map(relativePath => fileSizes[paths.indexOf(relativePath)] ?? 0);
      const hashProbe = await Promise.all([...new Set(shape.selected)].map(async relativePath => {
        const resolved = await resolveScopedPath(context, relativePath);
        return readTextFile(context, resolved);
      }));
      const serialHandlerResultBytes = lastSerial.reduce((total, result) => total + serializedHandlerResultBytes(result), 0);
      const batchHandlerResultBytes = serializedHandlerResultBytes(lastBatch);
      benchmark.push({
        shape: shape.name,
        files: shape.selected.length,
        source_bytes: serialBytes,
        bytes_match_between_paths: serialBytes === batchBytes,
        evidence_detail_equivalent: equivalent,
        evidence_comparison: equivalent
          ? "FULL_CONTENT_AND_DIGESTS_EQUIVALENT"
          : batchTruncated
            ? "NOT_FULL_EQUIVALENT_AGGREGATE_BUDGET_TRUNCATED"
            : "CONTENT_OR_DIGEST_MISMATCH",
        batch_truncated: batchTruncated,
        handler_result_json_bytes: {
          canonical_serial_sum: serialHandlerResultBytes,
          batch: batchHandlerResultBytes,
          delta_batch_minus_serial: batchHandlerResultBytes - serialHandlerResultBytes,
          token_estimate: estimatedByteTokens(batchHandlerResultBytes),
          basis_note: "Exact UTF-8 JSON bytes of returned tool-handler objects; not HTTP wire bytes or model tokens.",
        },
        canonical_serial: {
          p50_ms: formatMs(percentile(serialTimes, 0.5)),
          p95_ms: formatMs(percentile(serialTimes, 0.95)),
          wall_ms_total: formatMs(serialTimes.reduce((total, value) => total + value, 0)),
        },
        verified_fast_path: {
          p50_ms: formatMs(percentile(batchTimes, 0.5)),
          p95_ms: formatMs(percentile(batchTimes, 0.95)),
          wall_ms_total: formatMs(batchTimes.reduce((total, value) => total + value, 0)),
        },
        batch_git_observation_calls_per_iteration: batchGitObservationCallsPerBatch.slice(observationIndexBeforeShape),
        batch_git_observation_time_ms: {
          p50: formatMs(percentile(batchGitObservationDurationsMs.slice(observationDurationIndexBeforeShape), 0.5)),
          p95: formatMs(percentile(batchGitObservationDurationsMs.slice(observationDurationIndexBeforeShape), 0.95)),
        },
        hash_time_ms_exact_buffer_probe: formatMs(hashProbe.reduce((total, value) => total + value.hashDurationMs, 0)),
        peak_bytes_in_flight_bound: peakReservation(resolvedSizes),
      });
    }

    // Compare delivery modes over the same eight-file local fixture. The
    // default full-content request matches the pre-change read_files default;
    // digest mode retains complete source hashes while omitting source text.
    // Metadata mode intentionally does not read/hash source bytes and is not
    // an integrity-equivalent substitute for digest/full modes.
    const responseModeIterations = 8;
    const modeDefinitions: Array<{ name: string; mode?: "digest" | "summary" | "metadata" }> = [
      { name: "full_default" },
      { name: "digest_only", mode: "digest" },
      { name: "structured_summary", mode: "summary" },
      { name: "metadata_only", mode: "metadata" },
    ];
    const responseModes: Record<string, unknown>[] = [];
    const fullDigests: string[] = [];
    let fullSourceBytes = 0;
    for (const definition of modeDefinitions) {
      const timings: number[] = [];
      const cpuUsage = process.cpuUsage();
      const rssBefore = process.memoryUsage().rss;
      let lastResult: ToolResult | undefined;
      for (let iteration = 0; iteration < responseModeIterations; iteration += 1) {
        const started = performance.now();
        toolCallCounts.read_files += 1;
        lastResult = await readFiles({ requests: paths.map(relative_path => ({
          relative_path,
          ...(definition.mode ? { response_mode: definition.mode } : {}),
        })) });
        assertSuccess(lastResult);
        timings.push(performance.now() - started);
      }
      if (!lastResult) throw new Error("response-mode benchmark produced no result");
      const items = lastResult.structuredContent.data.items as Array<Record<string, any>>;
      const responseBytes = serializedHandlerResultBytes(lastResult);
      const returnedContentBytes = items.reduce((total, item) => total + Number(item.returned_byte_length ?? 0), 0);
      const sourceBytes = items.reduce((total, item) => total + Number(item.byte_length ?? 0), 0);
      if (definition.name === "full_default") {
        fullSourceBytes = sourceBytes;
        fullDigests.push(...items.map(item => String(item.full_source_content_digest)));
      }
      const digestsMatchFull = definition.name === "metadata_only"
        ? "NOT_APPLICABLE_NO_CONTENT_HASH"
        : items.length === fullDigests.length && items.every((item, index) => item.full_source_content_digest === fullDigests[index]);
      const cpuDelta = process.cpuUsage(cpuUsage);
      responseModes.push({
        mode: definition.name,
        iterations: responseModeIterations,
        reported_source_length_bytes: sourceBytes,
        source_length_basis: definition.name === "metadata_only" ? "STAT_METADATA_NO_FILE_BYTES_READ" : "COMPLETE_FILE_BYTES_READ",
        actual_source_bytes_read: definition.name === "metadata_only" ? 0 : sourceBytes,
        reported_source_lengths_match_full: sourceBytes === fullSourceBytes,
        returned_content_bytes: returnedContentBytes,
        last_handler_result_json_bytes: responseBytes,
        bytes_saved_vs_full: null,
        token_estimate: estimatedByteTokens(responseBytes),
        digest_equivalent_to_full: digestsMatchFull,
        integrity_scope: definition.name === "metadata_only" ? "METADATA_ONLY_DIGEST_UNAVAILABLE" : "COMPLETE_SOURCE_DIGESTS",
        p50_ms: formatMs(percentile(timings, 0.5)),
        p95_ms: formatMs(percentile(timings, 0.95)),
        total_cpu_user_us: cpuDelta.user,
        total_cpu_system_us: cpuDelta.system,
        rss_before_bytes: rssBefore,
        rss_after_bytes: process.memoryUsage().rss,
      });
    }
    const fullModeBytes = Number(responseModes.find(mode => mode.mode === "full_default")?.last_handler_result_json_bytes ?? 0);
    for (const mode of responseModes) {
      mode.bytes_saved_vs_full = fullModeBytes - Number(mode.last_handler_result_json_bytes ?? 0);
    }
    const duplicateRequests = [paths[4]!, paths[4]!].map(relative_path => ({ relative_path }));
    toolCallCounts.read_files += 1;
    const duplicateFull = await readFiles({ requests: duplicateRequests });
    assertSuccess(duplicateFull);
    toolCallCounts.read_files += 1;
    const duplicateDeduplicated = await readFiles({ requests: duplicateRequests, deduplicate_content: true });
    assertSuccess(duplicateDeduplicated);
    const duplicateFullItems = duplicateFull.structuredContent.data.items as Array<Record<string, any>>;
    const duplicateDeduplicatedItems = duplicateDeduplicated.structuredContent.data.items as Array<Record<string, any>>;
    const duplicateFullBytes = serializedHandlerResultBytes(duplicateFull);
    const duplicateDeduplicatedBytes = serializedHandlerResultBytes(duplicateDeduplicated);
    const duplicateProjectionEquivalent = duplicateFullItems.every((item, index) =>
      item.full_source_content_digest === duplicateDeduplicatedItems[index]?.full_source_content_digest &&
      item.returned_projection_digest === duplicateDeduplicatedItems[index]?.returned_projection_digest,
    );
    const duplicateContentSavings = {
      same_two_path_requests: true,
      source_digest_and_projection_digest_equivalent: duplicateProjectionEquivalent,
      full_response_json_bytes: duplicateFullBytes,
      deduplicated_response_json_bytes: duplicateDeduplicatedBytes,
      response_json_bytes_saved: duplicateFullBytes - duplicateDeduplicatedBytes,
      second_item_mode: duplicateDeduplicatedItems[1]?.content_mode ?? "UNAVAILABLE",
      reference_index: duplicateDeduplicatedItems[1]?.content_reference_index ?? null,
      returned_content_bytes_before: duplicateFullItems.reduce((total, item) => total + Number(item.returned_byte_length ?? 0), 0),
      returned_content_bytes_after: duplicateDeduplicatedItems.reduce((total, item) => total + Number(item.returned_byte_length ?? 0), 0),
    };

    const localRuntime = await verifyLocalMcpRuntime(root, paths[0]!);
    const localRuntimeCalls = (localRuntime.handler_tool_invocations ?? {}) as Partial<typeof toolCallCounts>;
    const localRuntimeToolCalls = {
      read_file: Number(localRuntimeCalls.read_file ?? 0),
      read_files: Number(localRuntimeCalls.read_files ?? 0),
      search_text: Number(localRuntimeCalls.search_text ?? 0),
    };
    const loopDelay = {
      mean_ms: formatMs(Number(eventLoop.mean) / 1e6),
      p95_ms: formatMs(Number(eventLoop.percentile(95)) / 1e6),
      max_ms: formatMs(Number(eventLoop.max) / 1e6),
    };
    eventLoop.disable();

    // A reproducible cold-ish path: each iteration uses a fresh directory and
    // fresh pathnames. This does not promise an OS page-cache eviction, so it
    // is reported as cold-ish/fresh-path rather than a true cold-cache claim.
    const coldishTimes: number[] = [];
    for (let iteration = 0; iteration < 4; iteration += 1) {
      const coldRoot = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-verified-read-coldish-"));
      try {
        const coldPaths = paths.slice(0, 4).map(relativePath => `cold-${iteration}-${relativePath}`);
        for (const [index, coldPath] of coldPaths.entries()) {
          await fs.copyFile(path.join(root, paths[index]!), path.join(coldRoot, coldPath));
        }
        initializeGitFixture(coldRoot);
        const coldContext = await createPolicyContext(parseConfig(["--root", coldRoot]));
        const coldReadFiles = capture(registerReadFilesTool, coldContext);
        const started = performance.now();
        toolCallCounts.read_files += 1;
        const result = await coldReadFiles({ requests: coldPaths.map(relative_path => ({ relative_path, max_bytes: 8 * 1024 })) });
        assertSuccess(result);
        coldishTimes.push(performance.now() - started);
      } finally {
        await fs.rm(coldRoot, { recursive: true, force: true });
      }
    }

    // Same-chain selective final revalidation: a proven single-file search
    // digest is fed into the read gate; a changed file is rejected before its
    // content can be consumed.
    toolCallCounts.search_text += 1;
    const search = await searchText({ query: "needle", relative_path: paths[0] });
    assertSuccess(search);
    const match = search.structuredContent.data.matches[0];
    toolCallCounts.read_file += 1;
    const finalRevalidation = await readFile({
      relative_path: paths[0],
      expected_content_digest: match?.content_digest,
      max_bytes: 8 * 1024,
    });
    assertSuccess(finalRevalidation);

    const reportedToolCalls = {
      read_file: toolCallCounts.read_file + localRuntimeToolCalls.read_file,
      read_files: toolCallCounts.read_files + localRuntimeToolCalls.read_files,
      search_text: toolCallCounts.search_text + localRuntimeToolCalls.search_text,
    };

    const report: Record<string, unknown> = {
      benchmark: "PLANLOOP_MCP_VERIFIED_READ_V1",
      generated_at: new Date().toISOString(),
      root_fixture: "ephemeral",
      iterations: ITERATIONS,
      file_sizes: fileSizes,
      max_concurrent_reads: MAX_CONCURRENT_READS,
      max_in_flight_bytes: MAX_IN_FLIGHT_BYTES,
      item_max_bytes: ITEM_MAX_BYTES,
      cache_profiles: {
        warm_filesystem_iterations: ITERATIONS,
        coldish_fresh_path_iterations: coldishTimes.length,
        coldish_is_not_os_cache_eviction: true,
        coldish_fresh_path_p50_ms: formatMs(percentile(coldishTimes, 0.5)),
        coldish_fresh_path_p95_ms: formatMs(percentile(coldishTimes, 0.95)),
      },
      event_loop_delay_ms: loopDelay,
      tool_call_counts: {
        per_tool: reportedToolCalls,
        benchmark_script_calls: toolCallCounts,
        local_runtime_smoke_calls: localRuntimeToolCalls,
        total: reportedToolCalls.read_file + reportedToolCalls.read_files + reportedToolCalls.search_text,
        status: "MEASURED_HANDLER_INVOCATIONS_INCLUDING_LOCAL_RUNTIME_SMOKE",
      },
      shapes: benchmark,
      response_modes: {
        scope: paths.length,
        source_bytes_per_complete_scope: fullSourceBytes,
        iterations: responseModeIterations,
        comparisons: responseModes,
        duplicate_content_deduplication: duplicateContentSavings,
      },
      local_runtime: localRuntime,
      selective_final_revalidation: {
        search_scope_identity: search.structuredContent.data.scope_content_identity,
        match_digest_basis: match?.digest_basis ?? "UNAVAILABLE",
        result: finalRevalidation.structuredContent.data.full_source_content_digest === match?.content_digest ? "PASS" : "FAIL",
      },
      claims: {
        second_disk_read_for_hash: "ZERO_IN_READ_PRIMITIVE",
        hash_source: "EXACT_ACTUAL_BUFFER",
        read_window_drift: "FAIL_CLOSED",
        parallel_output_order: "ORIGINAL_REQUEST_ORDER",
        aggregate_budget: "DETERMINISTIC",
        host_reported_model_tokens: "UNAVAILABLE",
        reasoning_tokens: "UNAVAILABLE",
        subscription_quota: "UNAVAILABLE",
      },
    };
    const baselinePath = process.env.PLANLOOP_MCP_BENCHMARK_BASELINE_PATH;
    if (baselinePath) {
      if (!path.isAbsolute(baselinePath)) throw new Error("benchmark baseline path must be absolute");
      const baseline = JSON.parse(await fs.readFile(baselinePath, "utf8")) as {
        captured_at?: string;
        repository?: { head?: string; tracked_worktree?: string };
        harness?: { shapes?: Array<Record<string, any>> };
      };
      const currentRepository = captureRepositoryState();
      const baselineHead = baseline.repository?.head ?? null;
      const currentTrackedWorktree = currentRepository.trackedStatusEntries === null
        ? "UNAVAILABLE"
        : currentRepository.trackedStatusEntries === 0
          ? "clean"
          : "dirty";
      const baselineTrackedWorktree = baseline.repository?.tracked_worktree?.startsWith("clean")
        ? "clean"
        : baseline.repository?.tracked_worktree?.startsWith("dirty")
          ? "dirty"
          : "UNAVAILABLE";
      const sourceStateAfter = !baselineHead || !currentRepository.head
        ? "HEAD_COMPARISON_UNAVAILABLE"
        : baselineHead !== currentRepository.head
          ? baselineTrackedWorktree === "UNAVAILABLE" || currentTrackedWorktree === "UNAVAILABLE"
            ? "HEAD_CHANGED_TRACKED_WORKTREE_COMPARISON_UNAVAILABLE"
            : "HEAD_CHANGED_TRACKED_WORKTREE_STATE_CAPTURED"
          : baselineTrackedWorktree === "UNAVAILABLE" || currentTrackedWorktree === "UNAVAILABLE"
            ? "HEAD_MATCHED_TRACKED_WORKTREE_COMPARISON_UNAVAILABLE"
            : baselineTrackedWorktree !== currentTrackedWorktree
              ? "HEAD_MATCHED_TRACKED_WORKTREE_STATE_DIFFERS"
              : "HEAD_AND_TRACKED_WORKTREE_MATCH_BASELINE";
      const before = baseline.harness?.shapes?.find(shape => shape.name === "8_file_batch_mixed_sizes")?.batch;
      const after = benchmark.find(shape => shape.shape === "8_file_batch_mixed_sizes")?.verified_fast_path as Record<string, number> | undefined;
      const full = responseModes.find(mode => mode.mode === "full_default");
      const digest = responseModes.find(mode => mode.mode === "digest_only");
      const summary = responseModes.find(mode => mode.mode === "structured_summary");
      const metadata = responseModes.find(mode => mode.mode === "metadata_only");
      const fullBytes = Number(full?.last_handler_result_json_bytes ?? 0);
      const reduction = (mode: Record<string, unknown> | undefined) => mode && fullBytes > 0
        ? Number(((fullBytes - Number(mode.last_handler_result_json_bytes ?? 0)) / fullBytes * 100).toFixed(2))
        : null;
      report.before_after = {
        source_head_before: baselineHead ?? "UNAVAILABLE",
        source_head_after: currentRepository.head ?? "UNAVAILABLE",
        source_tracked_worktree_before: baselineTrackedWorktree,
        source_tracked_worktree_after: currentTrackedWorktree,
        source_tracked_status_entries_after: currentRepository.trackedStatusEntries ?? "UNAVAILABLE",
        source_state_after: sourceStateAfter,
        before_captured_at: baseline.captured_at ?? "UNAVAILABLE",
        same_synthetic_scope_bytes: fullSourceBytes,
        baseline_batch_p50_ms: before?.p50_ms ?? null,
        current_full_batch_p50_ms: after?.p50_ms ?? null,
        baseline_batch_p95_ms: before?.p95_ms ?? null,
        current_full_batch_p95_ms: after?.p95_ms ?? null,
        baseline_serialized_handler_result_bytes: "NOT_MEASURED",
        current_full_serialized_handler_result_bytes: fullBytes,
        current_digest_mode_bytes_saved_vs_full: digest?.bytes_saved_vs_full ?? null,
        current_digest_mode_payload_reduction_percent: reduction(digest),
        current_summary_mode_payload_reduction_percent: reduction(summary),
        current_metadata_mode_payload_reduction_percent: reduction(metadata),
        current_duplicate_content_bytes_saved: duplicateContentSavings.response_json_bytes_saved,
        source_digest_equivalence_full_vs_digest: digest?.digest_equivalent_to_full ?? "NOT_PROVEN",
        metadata_integrity_equivalent_to_full: "NO_METADATA_MODE_EXPLICITLY_HAS_NO_CONTENT_HASH",
        interpretation: "Timing compares the same existing eight-file synthetic handler workload across separate runs; treat small timing deltas as observational, not a causal speedup claim. Response-mode byte reductions are measured within the same after run.",
      };
    } else {
      report.before_after = { status: "NOT_COMPUTED_BASELINE_PATH_UNAVAILABLE" };
    }
    const reportPath = process.env.PLANLOOP_MCP_BENCHMARK_REPORT_PATH;
    const reportJson = `${JSON.stringify(report, null, 2)}\n`;
    if (reportPath) {
      if (!path.isAbsolute(reportPath)) throw new Error("benchmark report path must be absolute");
      await fs.writeFile(reportPath, reportJson, { encoding: "utf8", flag: "wx", mode: 0o600 });
    }
    console.log(reportJson.trimEnd());
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function verifyLocalMcpRuntime(root: string, relativePath: string): Promise<Record<string, unknown>> {
  const context = await createPolicyContext(parseConfig(["--root", root]));
  const app = createReadonlyApp(context);
  let server: ReturnType<typeof app.listen>;
  try {
    server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
      const candidate = app.listen(0, "127.0.0.1");
      candidate.once("listening", () => resolve(candidate));
      candidate.once("error", reject);
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      return {
        status: "NOT_PROVEN",
        blocker: "SANDBOX_DENIED_LOOPBACK_LISTENER",
        no_external_service_or_existing_listener_touched: true,
      };
    }
    throw error;
  }
  const protocolMethodCalls = { health: 0, tools_list: 0, tools_call: 0 };
  const handlerToolInvocations = { read_file: 0, read_files: 0, search_text: 0 };
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("benchmark MCP listener address was unavailable");
    const endpoint = `http://127.0.0.1:${address.port}/mcp`;
    const healthResponse = await fetch(`http://127.0.0.1:${address.port}/health`);
    protocolMethodCalls.health += 1;
    const health = await healthResponse.json() as Record<string, unknown>;
    const post = async (body: Record<string, unknown>): Promise<{ payload: any; bytes: number; status: number }> => {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const responseText = await response.text();
      const dataLine = responseText.split(/\r?\n/u).find(line => line.startsWith("data: "));
      if (!dataLine) throw new Error("benchmark MCP response did not contain an SSE data frame");
      return { payload: JSON.parse(dataLine.slice("data: ".length)), bytes: Buffer.byteLength(responseText, "utf8"), status: response.status };
    };
    const toolList = await post({ jsonrpc: "2.0", id: "benchmark-tools-list", method: "tools/list", params: {} });
    protocolMethodCalls.tools_list += 1;
    const tools = toolList.payload?.result?.tools;
    if (!Array.isArray(tools)) throw new Error("benchmark MCP tools/list did not return a tools array");
    const digestRead = await post({
      jsonrpc: "2.0",
      id: "benchmark-digest-read",
      method: "tools/call",
      params: { name: "read_file", arguments: { relative_path: relativePath, response_mode: "digest" } },
    });
    protocolMethodCalls.tools_call += 1;
    handlerToolInvocations.read_file += 1;
    const duplicateRead = await post({
      jsonrpc: "2.0",
      id: "benchmark-deduplicated-batch-read",
      method: "tools/call",
      params: {
        name: "read_files",
        arguments: {
          deduplicate_content: true,
          requests: [{ relative_path: relativePath }, { relative_path: relativePath }],
        },
      },
    });
    protocolMethodCalls.tools_call += 1;
    handlerToolInvocations.read_files += 1;
    const result = digestRead.payload?.result;
    const data = result?.structuredContent?.data;
    if (result?.isError === true || data?.content_mode !== "DIGEST_ONLY" || data?.content !== "" || data?.digest_basis !== "COMPLETE_SOURCE_BYTES") {
      throw new Error("benchmark MCP digest-mode runtime read did not preserve digest-only semantics");
    }
    const duplicateItems = duplicateRead.payload?.result?.structuredContent?.data?.items as Array<Record<string, any>> | undefined;
    if (duplicateRead.status !== 200 || duplicateRead.payload?.result?.isError === true || duplicateItems?.[1]?.content_mode !== "CONTENT_REFERENCE" || duplicateItems[1]?.content_reference_index !== 0) {
      throw new Error("benchmark MCP deduplicated batch runtime read did not preserve its content reference");
    }
    return {
      status: healthResponse.status === 200 && health.status === "ok" && toolList.status === 200 && digestRead.status === 200 && duplicateRead.status === 200 ? "PASS" : "FAIL",
      health_status: healthResponse.status,
      health_mode: health.mode,
      endpoint_scope: "ephemeral loopback listener on synthetic fixture",
      protocol_method_responses: protocolMethodCalls,
      handler_tool_invocations: handlerToolInvocations,
      tools_list_status: toolList.status,
      tool_count: tools.length,
      tool_definition_serialized_bytes: Buffer.byteLength(JSON.stringify(tools), "utf8"),
      tools_list_response_body_bytes: toolList.bytes,
      digest_read_status: digestRead.status,
      digest_read_response_body_bytes: digestRead.bytes,
      digest_mode_content_included: data.content_included,
      digest_mode_content_bytes: Buffer.byteLength(data.content, "utf8"),
      digest_mode_basis: data.digest_basis,
      deduplicated_batch_read_status: duplicateRead.status,
      deduplicated_batch_read_response_body_bytes: duplicateRead.bytes,
      deduplicated_second_item_mode: duplicateItems[1]?.content_mode,
      deduplicated_second_item_reference_index: duplicateItems[1]?.content_reference_index,
      no_external_service_or_existing_listener_touched: true,
    };
  } catch (error) {
    if (isSandboxPermissionError(error)) {
      return {
        status: "NOT_PROVEN",
        blocker: "SANDBOX_DENIED_LOOPBACK_REQUEST",
        endpoint_scope: "ephemeral loopback listener on synthetic fixture",
        protocol_method_responses: protocolMethodCalls,
        handler_tool_invocations: handlerToolInvocations,
        no_external_service_or_existing_listener_touched: true,
      };
    }
    throw error;
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

await main();
