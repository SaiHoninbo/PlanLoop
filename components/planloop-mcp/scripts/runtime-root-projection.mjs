#!/usr/bin/env node

// Derive the roots a local runtime may activate from the user's binding
// inventory and the classified project-target sidecar.  Configured bindings
// are intentionally not treated as ambient filesystem authority: only a
// VALID sidecar target that is ACTIVE, safe, and path/alias aligned may be
// projected into the runtime.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadSidecar, parseConfig, canonical } from "./mcp-root-materialization.mjs";

const DANGEROUS_EXACT = new Set(["/private", "/tmp", "/private/tmp", "/etc", "/private/etc", "/var", "/private/var", "/system", "/library"]);
const DANGEROUS_BASENAMES = new Set(["desktop", "downloads"]);

function isDangerousPath(value) {
  const candidates = [path.resolve(value)];
  try {
    const real = fs.realpathSync.native(value);
    if (!candidates.includes(real)) candidates.push(real);
  } catch {}
  const home = path.resolve(os.homedir());
  const homeCandidates = new Set([home]);
  const codexCandidates = new Set([path.resolve(home, ".codex")]);
  try {
    const realHome = fs.realpathSync.native(home);
    homeCandidates.add(realHome);
    codexCandidates.add(path.resolve(realHome, ".codex"));
  } catch {}
  for (const codexPath of [...codexCandidates]) {
    try { codexCandidates.add(fs.realpathSync.native(codexPath)); } catch {}
  }
  return candidates.some(candidate => {
    if (candidate === "/" || homeCandidates.has(candidate) || candidate === "/Users/md") return true;
    const exact = candidate.startsWith("/private/") ? candidate.slice("/private".length) : candidate;
    if (DANGEROUS_EXACT.has(candidate.toLowerCase()) || DANGEROUS_EXACT.has(exact.toLowerCase())) return true;
    if (codexCandidates.has(candidate)) return true;
    return DANGEROUS_BASENAMES.has(path.basename(candidate).toLowerCase());
  });
}

function parseArgs(argv) {
  const result = { config: undefined, sidecar: undefined, format: "lines" };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--config") result.config = argv[++index];
    else if (flag === "--sidecar") result.sidecar = argv[++index];
    else if (flag === "--format") result.format = argv[++index];
    else if (flag === "--help" || flag === "-h") return { ...result, help: true };
    else throw new Error("RUNTIME_ROOT_PROJECTION_ARGUMENT_INVALID");
  }
  if (!result.config || !path.isAbsolute(result.config) || (result.sidecar && !path.isAbsolute(result.sidecar)) || !["lines", "json"].includes(result.format)) {
    throw new Error("RUNTIME_ROOT_PROJECTION_ARGUMENT_INVALID");
  }
  return result;
}

function usage() {
  return "usage: runtime-root-projection.mjs --config <absolute-path> [--sidecar <absolute-path>] [--format lines|json]";
}

function project({ configPath, sidecarPath }) {
  const configText = fs.readFileSync(configPath, "utf8");
  const entries = parseConfig(configText);
  const resolvedSidecarPath = sidecarPath ?? path.join(path.dirname(configPath), "mcp-project-targets.json");
  const sidecar = loadSidecar(resolvedSidecarPath);
  const targets = sidecar.targets ?? [];
  const byAlias = new Map(targets.filter(target => typeof target.alias === "string").map(target => [target.alias, target]));
  const byPath = new Map(targets.map(target => [target.canonical_path, target]));
  const activated = [];
  const excluded = [];
  for (const entry of entries) {
    let real;
    try {
      real = canonical(entry.path);
    } catch {
      excluded.push({ alias: entry.alias, reason: "PATH_MISSING" });
      continue;
    }
    if (isDangerousPath(real)) {
      excluded.push({ alias: entry.alias, reason: "UNSAFE_ROOT" });
      continue;
    }
    const target = byAlias.get(entry.alias) ?? byPath.get(real);
    if (!target) {
      excluded.push({ alias: entry.alias, reason: "CONFIG_ONLY" });
      continue;
    }
    if (target.alias !== entry.alias || target.canonical_path !== real) {
      excluded.push({ alias: entry.alias, reason: "ALIAS_PATH_MISMATCH" });
      continue;
    }
    if (target.status !== "ACTIVE") {
      excluded.push({ alias: entry.alias, reason: `TARGET_${target.status}` });
      continue;
    }
    if (target.kind !== "repository" && target.kind !== "evidence" && target.kind !== "directory") {
      excluded.push({ alias: entry.alias, reason: "TARGET_KIND_NOT_RUNTIME" });
      continue;
    }
    activated.push({ alias: entry.alias, path: real, kind: target.kind, reason: "ACTIVE_SAFE_TARGET" });
  }
  activated.sort((left, right) => left.alias.localeCompare(right.alias));
  excluded.sort((left, right) => left.alias.localeCompare(right.alias));
  return {
    schema_version: 1,
    config_alias_count: entries.length,
    sidecar_state: sidecar.state,
    activated,
    excluded,
    activated_root_count: activated.length,
  };
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    process.exit(0);
  }
  const projection = project({ configPath: args.config, sidecarPath: args.sidecar });
  if (args.format === "json") {
    process.stdout.write(`${JSON.stringify(projection, null, 2)}\n`);
  } else {
    if (projection.sidecar_state !== "VALID") throw new Error(`PROJECT_TARGETS_${projection.sidecar_state}`);
    if (projection.activated.length === 0) throw new Error("RUNTIME_ROOT_PROJECTION_EMPTY");
    for (const item of projection.excluded) console.error(`runtime root excluded: ${item.alias} (${item.reason})`);
    process.stdout.write(projection.activated.map(item => `${item.alias}=${item.path}`).join("\n") + "\n");
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "RUNTIME_ROOT_PROJECTION_FAILED"}\n`);
  process.stderr.write(`${usage()}\n`);
  process.exit(1);
}
