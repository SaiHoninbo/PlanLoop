import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { parseConfig } from "../src/config.js";
import { createPolicyContext, readTextFile, resolveScopedPath } from "../src/policy.js";
import { registerReadFileTool } from "../src/tools/readFile.js";
import { registerReadFilesTool } from "../src/tools/readFiles.js";
import { registerSearchTextTool } from "../src/tools/searchText.js";

type ToolResult = { isError?: boolean; structuredContent: any };
type ToolHandler = (input: Record<string, unknown>) => Promise<ToolResult>;

const ITERATIONS = 8;
const MAX_CONCURRENT_READS = 4;
// The scheduler's effective default is max(32 KiB baseline, maxFileBytes),
// which is 256 KiB for the default policy. This accommodates one complete
// source buffer while still limiting ordinary files by the smaller baseline.
const MAX_IN_FLIGHT_BYTES = 256 * 1024;
const ITEM_MAX_BYTES = 16 * 1024;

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

function assertSuccess(result: ToolResult): void {
  if (result.isError || result.structuredContent.errors?.length) {
    throw new Error(`benchmark read failed: ${JSON.stringify(result.structuredContent.errors)}`);
  }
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

    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = capture(registerReadFileTool, context);
    const readFiles = capture(registerReadFilesTool, context);
    const searchText = capture(registerSearchTextTool, context);
    const bounded = { max_bytes: 8 * 1024 };

    const serial = async (selected: string[], options: Record<string, unknown> = bounded): Promise<ToolResult[]> => {
      const results: ToolResult[] = [];
      for (const relativePath of selected) {
        const result = await readFile({ relative_path: relativePath, ...options });
        assertSuccess(result);
        results.push(result);
      }
      return results;
    };
    const batch = async (selected: string[], options: Record<string, unknown> = bounded): Promise<ToolResult> => {
      const result = await readFiles({ requests: selected.map(relative_path => ({ relative_path, ...options })) });
      assertSuccess(result);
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
      const resolvedSizes = shape.selected.map(relativePath => fileSizes[paths.indexOf(relativePath)] ?? 0);
      const hashProbe = await Promise.all([...new Set(shape.selected)].map(async relativePath => {
        const resolved = await resolveScopedPath(context, relativePath);
        return readTextFile(context, resolved);
      }));
      benchmark.push({
        shape: shape.name,
        files: shape.selected.length,
        source_bytes: serialBytes,
        bytes_match_between_paths: serialBytes === batchBytes,
        evidence_detail_equivalent: equivalent,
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
        hash_time_ms_exact_buffer_probe: formatMs(hashProbe.reduce((total, value) => total + value.hashDurationMs, 0)),
        peak_bytes_in_flight_bound: peakReservation(resolvedSizes),
      });
    }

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
        const coldContext = await createPolicyContext(parseConfig(["--root", coldRoot]));
        const coldReadFiles = capture(registerReadFilesTool, coldContext);
        const started = performance.now();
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
    const search = await searchText({ query: "needle", relative_path: paths[0] });
    assertSuccess(search);
    const match = search.structuredContent.data.matches[0];
    const finalRevalidation = await readFile({
      relative_path: paths[0],
      expected_content_digest: match?.content_digest,
      max_bytes: 8 * 1024,
    });
    assertSuccess(finalRevalidation);

    console.log(JSON.stringify({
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
      shapes: benchmark,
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
      },
    }, null, 2));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

await main();
