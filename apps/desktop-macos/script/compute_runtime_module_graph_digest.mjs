#!/usr/bin/env node

import path from "node:path";
import { pathToFileURL } from "node:url";

const [rootDir, entrypoint] = process.argv.slice(2);
if (!rootDir || !entrypoint || process.argv.length !== 4) {
  console.error("usage: compute_runtime_module_graph_digest.mjs <root-dir> <entrypoint>");
  process.exit(2);
}

const utilityPath = path.join(rootDir, "dist", "orchestrator", "runtimeModuleGraphDigest.js");
const { computeRuntimeModuleGraphDigest } = await import(pathToFileURL(utilityPath).href);
const result = await computeRuntimeModuleGraphDigest({ rootDir, entrypoint });
process.stdout.write(`${result.digest}\n`);
