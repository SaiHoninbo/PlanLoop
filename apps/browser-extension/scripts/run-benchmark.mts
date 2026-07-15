import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

const runId = `gate2-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const runRoot = path.resolve("benchmark-results", runId);
const conditions = [
  // Keep the safe-collapse pipeline enabled in the control build, but retain
  // all fixture messages so the control performs the same selector/index/
  // observer work without actually collapsing any targets.
  ["extension_no_collapse_control", { PLANLOOP_ENABLE_SAFE_COLLAPSE: "1", PLANLOOP_RETAINED_MESSAGES: "200", PLANLOOP_COLLAPSE_THRESHOLD: "321" }],
  ["retained_40_current_strategy", { PLANLOOP_ENABLE_SAFE_COLLAPSE: "1", PLANLOOP_RETAINED_MESSAGES: "40", PLANLOOP_COLLAPSE_THRESHOLD: "41" }],
] as const;

function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", env });
    child.on("exit", code => code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} exited ${code}`)));
    child.on("error", reject);
  });
}

async function copyDirectory(source: string, destination: string): Promise<void> {
  await fs.rm(destination, { recursive: true, force: true });
  await fs.mkdir(destination, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) await copyDirectory(from, to);
    else if (entry.isFile()) await fs.copyFile(from, to);
  }
}

await fs.mkdir(path.join(runRoot, "builds"), { recursive: true });
for (const [condition, settings] of conditions) {
  const buildEnvironment = {
    ...process.env,
    ...settings,
    PLANLOOP_BENCHMARK: "1",
    PLANLOOP_BUILD_ID: `${condition}-${runId}`,
  };
  await run("node_modules/.bin/vite", ["build", "--config", "vite.content.config.ts"], buildEnvironment);
  await run("node_modules/.bin/vite", ["build", "--config", "vite.options.config.ts"], buildEnvironment);
  await run("node_modules/.bin/vite", ["build", "--config", "vite.config.ts"], buildEnvironment);
  await run(process.execPath, ["scripts/build-manifest.mts"], buildEnvironment);
  await copyDirectory("dist", path.join(runRoot, "builds", condition));
}

const benchmarkEnvironment = {
  ...process.env,
  PLANLOOP_MEASUREMENT_RELOCK: "1",
  PLANLOOP_FROZEN_BUILD_ROOT: path.join(runRoot, "builds"),
  PLANLOOP_BENCHMARK_BACKGROUND: "1",
};
const smokeRunId = `${runId}-smoke`;
await run("node_modules/.bin/playwright", ["test", "tests/e2e/benchmark.spec.ts", "--reporter=line", "--timeout=1200000"], {
  ...benchmarkEnvironment,
  PLANLOOP_MEASUREMENT_RELOCK_RUN_ID: smokeRunId,
  PLANLOOP_MEASUREMENT_RELOCK_SMOKE: "1",
});
const smokePreflight = JSON.parse(await fs.readFile(path.join("benchmark-results", smokeRunId, "marker-integrity-preflight.json"), "utf8")) as { result?: string };
if (smokePreflight.result !== "PASS") throw new Error(`Benchmark marker smoke preflight failed: ${smokePreflight.result ?? "UNKNOWN"}`);

await run("node_modules/.bin/playwright", ["test", "tests/e2e/benchmark.spec.ts", "--reporter=line", "--timeout=1200000"], {
  ...benchmarkEnvironment,
  PLANLOOP_MEASUREMENT_RELOCK_RUN_ID: runId,
});

const summary = JSON.parse(await fs.readFile(path.join(runRoot, "summary.json"), "utf8")) as {
  strategyClassification?: string;
  publicationReadiness?: string;
};
console.log(JSON.stringify({ result: "BENCHMARK_RUN_COMPLETE", runId, runRoot, strategyClassification: summary.strategyClassification, publicationReadiness: summary.publicationReadiness }));
