import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

const runId = `gate2-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const runRoot = path.resolve("benchmark-results", runId);
const conditions = [
  ["retained_20", "20"],
  ["retained_40", "40"],
  ["retained_80", "80"],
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
for (const [condition, retained] of conditions) {
  await run("node_modules/.bin/vite", ["build"], {
    ...process.env,
    PLANLOOP_BENCHMARK: "1",
    PLANLOOP_RETAINED_MESSAGES: retained,
  });
  await run(process.execPath, ["scripts/build-manifest.mts"], process.env);
  await copyDirectory("dist", path.join(runRoot, "builds", condition));
}

await run("node_modules/.bin/playwright", ["test", "tests/e2e/benchmark.spec.ts", "--reporter=line", "--timeout=1200000"], {
  ...process.env,
  PLANLOOP_BENCHMARK: "1",
  PLANLOOP_BENCHMARK_RUN_ID: runId,
});

console.log(JSON.stringify({ result: "BENCHMARK_RUN_COMPLETE", runId, runRoot }));
