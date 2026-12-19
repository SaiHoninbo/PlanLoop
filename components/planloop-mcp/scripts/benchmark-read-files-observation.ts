import { createHash } from "node:crypto";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { performance } from "node:perf_hooks";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { observeReadAnchors } from "../src/orchestrator/readonlyGitObservation.js";
import { registerReadFilesTool } from "../src/tools/readFiles.js";

type ToolResult = { isError?: boolean; structuredContent: any };
type ToolHandler = (input: Record<string, unknown>) => Promise<ToolResult>;

const execFile = promisify(execFileCallback);
const DEFAULT_PATHS = [
  "components/planloop-mcp/src/policy.ts",
  "components/planloop-mcp/src/tools/readFile.ts",
  "components/planloop-mcp/src/tools/readFiles.ts",
  "components/planloop-mcp/src/orchestrator/readonlyGitObservation.ts",
  "components/planloop-mcp/src/types.ts",
  "components/planloop-mcp/tests/readFiles.test.ts",
  "components/planloop-mcp/scripts/benchmark-verified-read.ts",
  "components/planloop-mcp/src/readResponseMode.ts",
];
const MAX_BENCHMARK_FILE_BYTES = 256 * 1024;
const MAX_BENCHMARK_TOTAL_BYTES = 2 * 1024 * 1024;

function capture(register: (server: never, context: any) => void, context: any): ToolHandler {
  let handler: ToolHandler | undefined;
  const server = {
    registerTool(_name: string, _definition: unknown, callback: ToolHandler): void {
      handler = callback;
    },
  };
  register(server as never, context);
  if (!handler) throw new Error("read_files handler was not registered");
  return handler;
}

function percentile(values: number[], fraction: number): number {
  const ordered = [...values].sort((left, right) => left - right);
  if (ordered.length === 0) return 0;
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * fraction) - 1));
  return Number((ordered[index] ?? 0).toFixed(3));
}

function validateRelativePath(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.trim() === "" || path.isAbsolute(value)) {
    throw new Error("Every benchmark path must be a non-empty relative path.");
  }
  const normalized = path.normalize(value);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    throw new Error("Benchmark paths cannot escape the selected root.");
  }
}

async function createGitFixture(root: string): Promise<void> {
  await execFile("git", ["init", "--quiet"], { cwd: root });
  await execFile("git", ["-c", "user.name=PlanLoop Benchmark", "-c", "user.email=benchmark@example.invalid", "add", "-A"], { cwd: root });
  await execFile("git", ["-c", "user.name=PlanLoop Benchmark", "-c", "user.email=benchmark@example.invalid", "commit", "--quiet", "-m", "read files observation fixture"], { cwd: root });
}

async function compareRoot(input: { label: string; root: string; paths: string[]; rounds: number }): Promise<Record<string, unknown>> {
  const context = await createPolicyContext(parseConfig(["--root", input.root]));
  let batchObservationCalls = 0;
  const batchObservationDurations: number[] = [];
  const batchHandler = capture((server, policyContext) => registerReadFilesTool(server, policyContext, async (rootPath, scope) => {
    batchObservationCalls += 1;
    const startedAt = performance.now();
    try {
      return await observeReadAnchors(rootPath, scope);
    } finally {
      batchObservationDurations.push(performance.now() - startedAt);
    }
  }, "BATCH_AFTER_READ"), context);
  const perFileHandler = capture((server, policyContext) => registerReadFilesTool(
    server,
    policyContext,
    observeReadAnchors,
    "FILE_AFTER_READ",
  ), context);

  const rows: Array<Record<string, unknown>> = [];
  for (const fileCount of [1, 2, 4, 8]) {
    if (input.paths.length < fileCount) continue;
    const selected = input.paths.slice(0, fileCount);
    const samples = {
      FILE_AFTER_READ: [] as Array<Record<string, any>>,
      BATCH_AFTER_READ: [] as Array<Record<string, any>>,
    };
    let evidenceEquivalent = true;

    for (let round = 0; round < input.rounds; round += 1) {
      const order: Array<"FILE_AFTER_READ" | "BATCH_AFTER_READ"> = round % 2 === 0
        ? ["FILE_AFTER_READ", "BATCH_AFTER_READ"]
        : ["BATCH_AFTER_READ", "FILE_AFTER_READ"];
      const pairedResults: Partial<Record<typeof order[number], Array<string | null>>> = {};

      for (const mode of order) {
        const handler = mode === "FILE_AFTER_READ" ? perFileHandler : batchHandler;
        const observationsBefore = batchObservationCalls;
        const observationDurationIndex = batchObservationDurations.length;
        const startedAt = performance.now();
        const result = await handler({
          requests: selected.map(relative_path => ({ relative_path, response_mode: "digest" })),
        });
        const elapsedMs = performance.now() - startedAt;
        const items = Array.isArray(result.structuredContent?.data?.items) ? result.structuredContent.data.items : [];
        const observationCalls = mode === "BATCH_AFTER_READ"
          ? batchObservationCalls - observationsBefore
          : items.filter((item: any) => item.read_observation?.scope === "FILE_AFTER_READ").length;
        const observationDurations = batchObservationDurations.slice(observationDurationIndex);
        const sourceDigests = items.map((item: any) => item.full_source_content_digest ?? null) as Array<string | null>;
        pairedResults[mode] = sourceDigests;
        samples[mode].push({
          elapsed_ms: elapsedMs,
          observation_calls: observationCalls,
          observation_elapsed_ms: mode === "BATCH_AFTER_READ" && observationDurations.length > 0
            ? observationDurations.reduce((sum, value) => sum + value, 0)
            : null,
          failed_items: items.filter((item: any) => (item.errors?.length ?? 0) > 0).length,
          incomplete_observations: items.filter((item: any) => item.read_observation?.observation_coherence !== "COHERENT").length,
          source_bytes: items.reduce((sum: number, item: any) => sum + Number(item.byte_length ?? 0), 0),
          returned_content_bytes: items.reduce((sum: number, item: any) => sum + Number(item.returned_byte_length ?? 0), 0),
          response_json_bytes: Buffer.byteLength(JSON.stringify(result.structuredContent), "utf8"),
          observation_scopes: [...new Set(items.map((item: any) => item.read_observation?.scope).filter(Boolean))],
        source_authority: result.structuredContent?.source_authority?.resolution ?? "UNAVAILABLE",
        tool_error: result.isError === true,
          top_level_error_count: result.structuredContent?.errors?.length ?? 0,
          item_count: items.length,
        });
      }
      evidenceEquivalent = evidenceEquivalent && JSON.stringify(pairedResults.FILE_AFTER_READ) === JSON.stringify(pairedResults.BATCH_AFTER_READ);
    }

    const summarize = (mode: "FILE_AFTER_READ" | "BATCH_AFTER_READ") => {
      const modeSamples = samples[mode];
      const observations = modeSamples.map(sample => Number(sample.observation_calls));
      const observerDurations = modeSamples.map(sample => sample.observation_elapsed_ms).filter((value): value is number => typeof value === "number");
      return {
        p50_ms: percentile(modeSamples.map(sample => Number(sample.elapsed_ms)), 0.5),
        p95_ms: percentile(modeSamples.map(sample => Number(sample.elapsed_ms)), 0.95),
        observations_per_batch: observations,
        observer_elapsed_ms_p50: observerDurations.length > 0 ? percentile(observerDurations, 0.5) : null,
        failed_items: modeSamples.map(sample => sample.failed_items),
        incomplete_observations: modeSamples.map(sample => sample.incomplete_observations),
        response_json_bytes_p50: percentile(modeSamples.map(sample => Number(sample.response_json_bytes)), 0.5),
        source_bytes_p50: percentile(modeSamples.map(sample => Number(sample.source_bytes)), 0.5),
        returned_content_bytes_p50: percentile(modeSamples.map(sample => Number(sample.returned_content_bytes)), 0.5),
      };
    };

    rows.push({
      files: fileCount,
      rounds_interleaved: input.rounds,
      digest_equivalent_across_strategies: evidenceEquivalent,
      FILE_AFTER_READ: summarize("FILE_AFTER_READ"),
      BATCH_AFTER_READ: summarize("BATCH_AFTER_READ"),
    });
  }

  return { label: input.label, root: input.root, shapes: rows };
}

async function main(): Promise<void> {
  const inputRoot = process.argv[2];
  const rounds = Number(process.argv[4] ?? 3);
  if (!inputRoot || !Number.isSafeInteger(rounds) || rounds < 2 || rounds > 8) {
    throw new Error("Usage: node --import tsx/esm scripts/benchmark-read-files-observation.ts <read-only-root> [paths-json] [rounds=3, range 2..8]");
  }
  const paths = process.argv[3] ? JSON.parse(process.argv[3]) as unknown : DEFAULT_PATHS;
  if (!Array.isArray(paths) || paths.length < 8) throw new Error("Provide at least eight relative file paths as a JSON array.");
  for (const relativePath of paths) validateRelativePath(relativePath);
  const sourceRoot = await fs.realpath(inputRoot);
  const sourceFiles = await Promise.all(paths.map(async relativePath => {
    const lexicalPath = path.resolve(sourceRoot, relativePath);
    const realPath = await fs.realpath(lexicalPath);
    const relativeReal = path.relative(sourceRoot, realPath);
    if (!relativeReal || relativeReal === ".." || relativeReal.startsWith(`..${path.sep}`)) {
      throw new Error(`Benchmark file resolves outside selected root: ${relativePath}`);
    }
    const stats = await fs.stat(realPath);
    if (!stats.isFile() || stats.size > MAX_BENCHMARK_FILE_BYTES) throw new Error(`Benchmark path is not a bounded regular file: ${relativePath}`);
    const bytes = await fs.readFile(realPath);
    return { relativePath, bytes, digest: createHash("sha256").update(bytes).digest("hex") };
  }));
  if (sourceFiles.reduce((total, file) => total + file.bytes.byteLength, 0) > MAX_BENCHMARK_TOTAL_BYTES) {
    throw new Error(`Benchmark source total exceeds ${MAX_BENCHMARK_TOTAL_BYTES} bytes.`);
  }

  const apfsRoot = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-observation-apfs-mirror-"));
  try {
    for (const source of sourceFiles) {
      const destination = path.join(apfsRoot, source.relativePath);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, source.bytes);
    }
    await createGitFixture(apfsRoot);
    const sourceHashesAfter = await Promise.all(sourceFiles.map(async source => createHash("sha256").update(await fs.readFile(path.join(sourceRoot, source.relativePath))).digest("hex")));
    const apfsHashes = await Promise.all(sourceFiles.map(async source => createHash("sha256").update(await fs.readFile(path.join(apfsRoot, source.relativePath))).digest("hex")));
    const sourceComparison = await compareRoot({ label: "INPUT_ROOT", root: sourceRoot, paths: paths as string[], rounds });
    const apfsComparison = await compareRoot({ label: "APFS_BYTE_IDENTICAL_MIRROR", root: apfsRoot, paths: paths as string[], rounds });
    console.log(JSON.stringify({
      benchmark: "PLANLOOP_READ_FILES_OBSERVATION_PAIRED_V1",
      generated_at: new Date().toISOString(),
      rounds_interleaved: rounds,
      shape_order: [1, 2, 4, 8],
      source_root: sourceRoot,
      apfs_mirror: apfsRoot,
      source_files: sourceFiles.map(({ relativePath, bytes, digest }) => ({ path: relativePath, byte_length: bytes.byteLength, sha256: digest })),
      bytes_unchanged_during_run: JSON.stringify(sourceFiles.map(file => file.digest)) === JSON.stringify(sourceHashesAfter),
      apfs_fixture_matches_source_bytes: JSON.stringify(sourceHashesAfter) === JSON.stringify(apfsHashes),
      comparison: { source_root: sourceComparison, apfs_mirror: apfsComparison },
      model_tokens: "UNAVAILABLE_NOT_MEASURED_BY_LOCAL_MCP_HANDLER_BENCHMARK",
    }, null, 2));
  } finally {
    await fs.rm(apfsRoot, { recursive: true, force: true });
  }
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
