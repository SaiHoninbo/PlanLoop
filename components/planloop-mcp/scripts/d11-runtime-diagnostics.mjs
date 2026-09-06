#!/usr/bin/env node

import fs from "node:fs/promises";
import process from "node:process";
import { classifyD11Continuity, classifyD11Observations, D11_DIAGNOSTIC_ALGORITHM } from "../dist/d11Diagnostics.js";

const MAX_INPUT_BYTES = 256 * 1024;

async function readJson(filePath) {
  const stat = await fs.stat(filePath);
  if (!stat.isFile() || stat.size > MAX_INPUT_BYTES) throw new Error("D11 snapshot is missing or exceeds the bounded input size");
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

const [sourcePath, runtimePath, hostPath, continuityPath] = process.argv.slice(2);
if (!sourcePath || !runtimePath) {
  console.error("usage: d11-runtime-diagnostics.mjs <source.json> <runtime.json> [host.json] [continuity.json]");
  process.exit(2);
}

try {
  const source = await readJson(sourcePath);
  const runtime = await readJson(runtimePath);
  const host = hostPath
    ? await readJson(hostPath)
    : { availability: "NOT_OBSERVABLE" };
  const diagnosis = classifyD11Observations({ source, runtime, host });
  if (continuityPath) diagnosis.continuity = classifyD11Continuity(await readJson(continuityPath));
  process.stdout.write(`${JSON.stringify({ algorithm: D11_DIAGNOSTIC_ALGORITHM, diagnosis }, null, 2)}\n`);
} catch {
  process.stdout.write(`${JSON.stringify({
    algorithm: D11_DIAGNOSTIC_ALGORITHM,
    diagnosis: {
      algorithm: D11_DIAGNOSTIC_ALGORITHM,
      primary: "NOT_OBSERVABLE",
      codes: ["NOT_OBSERVABLE"],
      mismatches: ["input"],
    },
  }, null, 2)}\n`);
  process.exit(1);
}
