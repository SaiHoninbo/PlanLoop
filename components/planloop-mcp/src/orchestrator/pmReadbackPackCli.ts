#!/usr/bin/env node

import fs from "node:fs/promises";
import process from "node:process";
import { buildPmReadbackPack } from "./pmReadbackPack.js";

const MAX_INPUT_BYTES = 256 * 1024;

function usage(): string {
  return "usage: pm-readback-pack <input.json>";
}

async function main(): Promise<void> {
  const [inputPath] = process.argv.slice(2);
  if (!inputPath || inputPath === "--help" || inputPath === "-h") {
    process.stdout.write(`${usage()}\n`);
    if (!inputPath || inputPath.startsWith("-")) process.exitCode = inputPath ? 0 : 2;
    return;
  }
  let stat;
  try {
    stat = await fs.stat(inputPath);
    if (!stat.isFile() || stat.size > MAX_INPUT_BYTES) throw new Error("PM_READBACK_INPUT_BOUNDED");
  } catch {
    process.stderr.write("PM_READBACK_INPUT_INVALID\n");
    process.exitCode = 1;
    return;
  }
  try {
    const raw = JSON.parse(await fs.readFile(inputPath, "utf8"));
    const pack = buildPmReadbackPack(raw);
    process.stdout.write(`${JSON.stringify(pack, null, 2)}\n`);
  } catch {
    process.stderr.write("PM_READBACK_INPUT_INVALID\n");
    process.exitCode = 1;
  }
}

await main();
