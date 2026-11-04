#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import {
  canonical,
  inspectFilesystemIdentity,
  loadSidecar,
  parseConfig,
  readRootAuditSummary,
} from "./mcp-root-materialization.mjs";

const [configArg, metadataArg] = process.argv.slice(2);
if (!configArg) {
  console.error("usage: list-mcp-roots.mjs CONFIG [METADATA]");
  process.exit(2);
}

const configPath = path.resolve(configArg);
const metadataPath = path.resolve(metadataArg || path.join(path.dirname(configPath), "mcp-project-targets.json"));
let entries;
try {
  entries = parseConfig(fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "");
} catch {
  console.error("ROOT_LIST=INVALID_CONFIG");
  process.exit(4);
}
const sidecar = loadSidecar(metadataPath);
if (sidecar.state === "INVALID") {
  console.error("ROOT_LIST=INVALID_METADATA");
  process.exit(4);
}

const validateIdentity = (target, inspected, metadataState, realPath) => {
  if (metadataState === "VALID" && !target) return "FAIL";
  if (!target) return "UNVERIFIED";
  if (target.canonical_path !== realPath) return "FAIL";
  const expectedDevice = target.identity?.filesystem_device;
  const expectedInode = target.identity?.filesystem_inode;
  if (!expectedDevice || !expectedInode) return "FAIL";
  if (expectedDevice !== inspected.stat.dev.toString() || expectedInode !== inspected.stat.ino.toString()) return "FAIL";
  if (target.kind === "repository" && !inspected.isRepository) return "FAIL";
  if (target.kind === "repository" && inspected.gitRemoteStatus !== "AVAILABLE") return "FAIL";
  if (target.kind === "repository" && target.identity?.remote !== inspected.identity.remote) return "FAIL";
  if ((target.kind === "directory" || target.kind === "evidence") && inspected.isRepository) return "FAIL";
  if ((target.kind === "directory" || target.kind === "evidence") && target.identity?.remote !== undefined) return "FAIL";
  return "PASS";
};

const now = new Date().toISOString();
console.log(`ROOT_LIST=VALIDATED_AT:${now}`);
const audit = readRootAuditSummary(configPath);
console.log(`ROOT_AUDIT=${audit.state} count=${audit.count}${audit.last_action ? ` last_action=${audit.last_action} last_occurred_at=${audit.last_occurred_at}` : ""}`);
if (entries.length === 0) console.log("(empty)");
for (const entry of entries) {
  let realPath;
  let inspected;
  try {
    realPath = canonical(entry.path);
    const stat = fs.statSync(realPath);
    if (!stat.isDirectory()) throw new Error("not-directory");
    inspected = inspectFilesystemIdentity(realPath);
  } catch {
    const target = sidecar.state === "VALID" ? sidecar.targets.find(candidate => candidate.alias === entry.alias) : undefined;
    const kind = target?.kind?.toUpperCase() ?? "UNKNOWN";
    const git = "UNAVAILABLE";
    console.log(`${entry.alias}\t${kind}\t${target?.canonical_path ?? path.resolve(entry.path)}\tUNAVAILABLE\tUNAVAILABLE\t${git}\tFAIL`);
    continue;
  }
  const target = sidecar.state === "VALID"
    ? sidecar.targets.find(candidate => candidate.alias === entry.alias && candidate.status === "ACTIVE")
    : undefined;
  const fallbackKind = inspected.isRepository ? "repository" : "unknown";
  const kind = target?.kind ?? fallbackKind;
  const validation = validateIdentity(target, inspected, sidecar.state, realPath);
  const status = validation === "FAIL" ? "STALE" : "ACTIVE";
  const read = status === "ACTIVE" ? "AVAILABLE" : "UNAVAILABLE";
  const git = kind === "repository"
    ? inspected.isRepository && status === "ACTIVE" ? "AVAILABLE" : "UNAVAILABLE"
    : kind === "evidence" || kind === "directory" || (kind === "unknown" && !inspected.isRepository) ? "NOT_APPLICABLE" : "UNAVAILABLE";
  console.log(`${entry.alias}\t${kind.toUpperCase()}\t${realPath}\t${status}\t${read}\t${git}\t${validation}`);
}
