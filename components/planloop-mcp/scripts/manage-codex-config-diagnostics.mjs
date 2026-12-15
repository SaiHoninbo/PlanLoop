#!/usr/bin/env node

// The only Codex settings-file grant is an exact, masked config.toml view.
// This helper never reads or prints file contents.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendRootAuditEvents,
  digest,
} from "./mcp-root-materialization.mjs";

const [operation, bindingArg, rootsConfigArg, metadataArg, requestedTarget] = process.argv.slice(2);
if (!operation || !["inspect", "grant", "revoke"].includes(operation)) {
  console.error("usage: manage-codex-config-diagnostics.mjs inspect | grant BINDING_FILE ROOTS_CONFIG METADATA CANONICAL_TARGET | revoke BINDING_FILE ROOTS_CONFIG METADATA");
  process.exit(2);
}

const inspectTarget = () => {
  const codexHomeInput = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex");
  const codexHome = fs.realpathSync.native(path.resolve(codexHomeInput));
  const candidatePath = path.join(codexHome, "config.toml");
  const linkStat = fs.lstatSync(candidatePath, { bigint: true });
  if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.size > BigInt(64 * 1024)) throw new Error("CODEX_CONFIG_FILE_UNAVAILABLE");
  const canonicalPath = fs.realpathSync.native(candidatePath);
  if (path.dirname(canonicalPath) !== codexHome || path.basename(canonicalPath) !== "config.toml") throw new Error("CODEX_CONFIG_FILE_SCOPE_INVALID");
  const finalStat = fs.lstatSync(candidatePath, { bigint: true });
  if (finalStat.isSymbolicLink() || finalStat.dev !== linkStat.dev || finalStat.ino !== linkStat.ino ||
    finalStat.size !== linkStat.size || finalStat.mtimeNs !== linkStat.mtimeNs) throw new Error("CODEX_CONFIG_FILE_UNAVAILABLE");
  return {
    canonicalPath,
    pathDigest: digest(canonicalPath),
    filesystemDeviceId: linkStat.dev.toString(),
    filesystemInode: linkStat.ino.toString(),
    byteLength: Number(linkStat.size),
  };
};

if (operation === "inspect") {
  try {
    const target = inspectTarget();
    process.stdout.write(`${JSON.stringify(target)}\n`);
    process.exit(0);
  } catch {
    console.error("CODEX_CONFIG_DIAGNOSTICS=UNAVAILABLE");
    process.exit(1);
  }
}

if (!bindingArg || !rootsConfigArg || !metadataArg || !path.isAbsolute(bindingArg) || !path.isAbsolute(rootsConfigArg) || !path.isAbsolute(metadataArg)) {
  console.error("binding, roots config, and metadata paths must be absolute.");
  process.exit(2);
}

const bindingPath = path.resolve(bindingArg);
const rootsConfigPath = path.resolve(rootsConfigArg);
const metadataPath = path.resolve(metadataArg);
const expectedBindingPath = path.join(path.dirname(rootsConfigPath), "mcp-codex-config-diagnostics.json");
if (bindingPath !== expectedBindingPath) {
  console.error("The masked Codex file grant must be stored beside the owner-managed roots config.");
  process.exit(1);
}
const readBinding = () => {
  let stat;
  try { stat = fs.lstatSync(bindingPath, { bigint: true }); } catch { return undefined; }
  if (stat.isSymbolicLink() || !stat.isFile() || (stat.mode & 0o077n) !== 0n || stat.size > 4n * 1024n) return undefined;
  let descriptor;
  try {
    descriptor = fs.openSync(bindingPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(descriptor, { bigint: true });
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size || opened.mtimeNs !== stat.mtimeNs) return undefined;
    const buffer = Buffer.alloc(4 * 1024 + 1);
    let byteLength = 0;
    while (byteLength < buffer.length) {
      const bytesRead = fs.readSync(descriptor, buffer, byteLength, buffer.length - byteLength, byteLength);
      if (bytesRead === 0) break;
      byteLength += bytesRead;
    }
    const afterRead = fs.fstatSync(descriptor, { bigint: true });
    const pathAfterRead = fs.lstatSync(bindingPath, { bigint: true });
    if (byteLength > 4 * 1024 || afterRead.dev !== opened.dev || afterRead.ino !== opened.ino ||
      afterRead.size !== opened.size || afterRead.mtimeNs !== opened.mtimeNs ||
      pathAfterRead.isSymbolicLink() || pathAfterRead.dev !== opened.dev || pathAfterRead.ino !== opened.ino || byteLength !== Number(opened.size)) return undefined;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, byteLength));
    const value = JSON.parse(text);
    return value?.schemaVersion === 1 && value?.kind === "CODEX_CONFIG_MASKED_DIAGNOSTIC_FILE" ? value : undefined;
  } catch { return undefined; }
  finally { if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch {} } }
};

if (operation === "grant") {
  if (!requestedTarget || fs.existsSync(bindingPath)) {
    console.error("A file grant already exists or the exact inspected target is missing.");
    process.exit(1);
  }
  let target;
  try { target = inspectTarget(); }
  catch { console.error("CODEX_CONFIG_DIAGNOSTICS=UNAVAILABLE"); process.exit(1); }
  if (target.canonicalPath !== requestedTarget) {
    console.error("CODEX_CONFIG_DIAGNOSTICS=TARGET_CHANGED");
    process.exit(1);
  }
  const record = {
    schemaVersion: 1,
    kind: "CODEX_CONFIG_MASKED_DIAGNOSTIC_FILE",
    canonicalPath: target.canonicalPath,
    pathDigest: target.pathDigest,
    filesystemDeviceId: target.filesystemDeviceId,
    filesystemInode: target.filesystemInode,
    approvedAt: new Date().toISOString(),
    approval: "EXPLICIT_LOCAL_ROOT_MANAGER_CONFIRMATION",
  };
  fs.mkdirSync(path.dirname(bindingPath), { recursive: true });
  const temporary = `${bindingPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    appendRootAuditEvents(rootsConfigPath, metadataPath, [{
      action: "CODEX_CONFIG_DIAGNOSTIC_GRANT",
      alias: null,
      root_type: null,
      root_path_digest: target.pathDigest,
      root_identity_digest: null,
      filesystem_device: target.filesystemDeviceId,
      filesystem_inode: target.filesystemInode,
      git_capability: "NOT_APPLICABLE",
    }]);
    fs.renameSync(temporary, bindingPath);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch {}
    console.error(error instanceof Error ? error.message : "CODEX_CONFIG_DIAGNOSTICS_GRANT_FAILED");
    process.exit(1);
  }
  console.log("CODEX_CONFIG_DIAGNOSTICS=AUTHORIZED_MASKED_ONLY");
  process.exit(0);
}

const previous = readBinding();
if (!previous) {
  console.error("CODEX_CONFIG_DIAGNOSTICS=NO_VALID_GRANT");
  process.exit(1);
}
try {
  appendRootAuditEvents(rootsConfigPath, metadataPath, [{
    action: "CODEX_CONFIG_DIAGNOSTIC_REVOKE",
    alias: null,
    root_type: null,
    root_path_digest: previous.pathDigest,
    root_identity_digest: null,
    filesystem_device: previous.filesystemDeviceId,
    filesystem_inode: previous.filesystemInode,
    git_capability: "NOT_APPLICABLE",
  }]);
  fs.unlinkSync(bindingPath);
  console.log("CODEX_CONFIG_DIAGNOSTICS=REVOKED");
} catch (error) {
  console.error(error instanceof Error ? error.message : "CODEX_CONFIG_DIAGNOSTICS_REVOKE_FAILED");
  process.exit(1);
}
