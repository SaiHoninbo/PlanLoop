import crypto from "node:crypto";
import { constants as fsConstants, type BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const CODEX_CONFIG_DIAGNOSTICS_ALIAS = "codex_config_diagnostics";
export const CODEX_CONFIG_DIAGNOSTICS_FILE_NAME = "config.toml";
export const MAX_CODEX_CONFIG_DIAGNOSTICS_BYTES = 64 * 1024;
const MAX_BINDING_BYTES = 4 * 1024;

export function isCodexDiagnosticsReference(repositoryAlias: string | undefined, relativePath: string): boolean {
  const alias = repositoryAlias?.trim().toLowerCase();
  const normalized = relativePath.trim().replaceAll("\\", "/").toLowerCase();
  return alias === CODEX_CONFIG_DIAGNOSTICS_ALIAS || normalized === CODEX_CONFIG_DIAGNOSTICS_ALIAS || normalized.startsWith(`${CODEX_CONFIG_DIAGNOSTICS_ALIAS}/`);
}

export interface CodexConfigDiagnosticBinding {
  canonicalPath: string;
  pathDigest: string;
  filesystemDeviceId: string;
  filesystemInode: string;
  approvedAt: string;
}

export type CodexConfigDiagnosticBindingState = "ABSENT" | "VALID" | "INVALID";

export interface CodexConfigDiagnosticBindingResult {
  state: CodexConfigDiagnosticBindingState;
  binding?: CodexConfigDiagnosticBinding;
}

export interface CodexConfigDiagnosticProjection {
  content: string;
  byteLength: number;
  returnedProjectionDigest: string;
  observedAt: string;
  observationId: string;
  pathDigest: string;
  filesystemDeviceId: string;
  filesystemInode: string;
}

export interface CodexConfigDiagnosticTarget {
  canonicalPath: string;
  pathDigest: string;
  filesystemDeviceId: string;
  filesystemInode: string;
  byteLength: number;
}

const sha256 = (value: Uint8Array | string): string => crypto.createHash("sha256").update(value).digest("hex");
const isDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/iu.test(value);

export function effectiveCodexHome(): string {
  return path.resolve(process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex"));
}

export async function inspectCodexConfigDiagnosticTarget(codexHomePath = effectiveCodexHome()): Promise<CodexConfigDiagnosticTarget> {
  const codexHome = await fs.realpath(path.resolve(codexHomePath));
  const lexicalPath = path.join(codexHome, CODEX_CONFIG_DIAGNOSTICS_FILE_NAME);
  const linkStat = await fs.lstat(lexicalPath, { bigint: true });
  if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.size > BigInt(MAX_CODEX_CONFIG_DIAGNOSTICS_BYTES)) {
    throw new Error("CODEX_CONFIG_FILE_UNAVAILABLE");
  }
  const canonicalPath = await fs.realpath(lexicalPath);
  if (path.dirname(canonicalPath) !== codexHome || path.basename(canonicalPath) !== CODEX_CONFIG_DIAGNOSTICS_FILE_NAME) {
    throw new Error("CODEX_CONFIG_FILE_SCOPE_INVALID");
  }
  const finalStat = await fs.lstat(lexicalPath, { bigint: true });
  if (finalStat.isSymbolicLink() || finalStat.dev !== linkStat.dev || finalStat.ino !== linkStat.ino ||
    finalStat.size !== linkStat.size || finalStat.mtimeNs !== linkStat.mtimeNs) {
    throw new Error("CODEX_CONFIG_FILE_UNAVAILABLE");
  }
  return {
    canonicalPath,
    pathDigest: sha256(canonicalPath),
    filesystemDeviceId: linkStat.dev.toString(),
    filesystemInode: linkStat.ino.toString(),
    byteLength: Number(linkStat.size),
  };
}

function isBindingRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some(key => !["schemaVersion", "kind", "canonicalPath", "pathDigest", "filesystemDeviceId", "filesystemInode", "approvedAt", "approval"].includes(key))) return false;
  return item.schemaVersion === 1 &&
    item.kind === "CODEX_CONFIG_MASKED_DIAGNOSTIC_FILE" &&
    typeof item.canonicalPath === "string" && path.isAbsolute(item.canonicalPath) && path.resolve(item.canonicalPath) === item.canonicalPath &&
    isDigest(item.pathDigest) &&
    typeof item.filesystemDeviceId === "string" && /^[1-9][0-9]*$/u.test(item.filesystemDeviceId) &&
    typeof item.filesystemInode === "string" && /^[1-9][0-9]*$/u.test(item.filesystemInode) &&
    typeof item.approvedAt === "string" && !Number.isNaN(Date.parse(item.approvedAt)) &&
    item.approval === "EXPLICIT_LOCAL_ROOT_MANAGER_CONFIRMATION";
}

export async function loadCodexConfigDiagnosticBinding(bindingFile: string | undefined): Promise<CodexConfigDiagnosticBindingResult> {
  if (!bindingFile) return { state: "ABSENT" };
  let bindingStat: BigIntStats;
  try {
    bindingStat = await fs.lstat(bindingFile, { bigint: true });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { state: "ABSENT" } : { state: "INVALID" };
  }
  if (bindingStat.isSymbolicLink() || !bindingStat.isFile() || (bindingStat.mode & 0o077n) !== 0n || bindingStat.size > BigInt(MAX_BINDING_BYTES)) return { state: "INVALID" };
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(bindingFile, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const openStat = await handle.stat({ bigint: true });
    if (!openStat.isFile() || openStat.dev !== bindingStat.dev || openStat.ino !== bindingStat.ino ||
      openStat.size !== bindingStat.size || openStat.mtimeNs !== bindingStat.mtimeNs || openStat.size > BigInt(MAX_BINDING_BYTES)) return { state: "INVALID" };
    const buffer = Buffer.alloc(MAX_BINDING_BYTES + 1);
    let byteLength = 0;
    while (byteLength < buffer.length) {
      const { bytesRead } = await handle.read(buffer, byteLength, buffer.length - byteLength, byteLength);
      if (bytesRead === 0) break;
      byteLength += bytesRead;
    }
    if (byteLength > MAX_BINDING_BYTES) return { state: "INVALID" };
    const afterReadStat = await handle.stat({ bigint: true });
    const pathStatAfterRead = await fs.lstat(bindingFile, { bigint: true });
    if (pathStatAfterRead.isSymbolicLink() || afterReadStat.dev !== openStat.dev || afterReadStat.ino !== openStat.ino ||
      afterReadStat.size !== openStat.size || afterReadStat.mtimeNs !== openStat.mtimeNs ||
      pathStatAfterRead.dev !== openStat.dev || pathStatAfterRead.ino !== openStat.ino || byteLength !== Number(openStat.size)) return { state: "INVALID" };
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, byteLength));
    const parsed: unknown = JSON.parse(text);
    if (!isBindingRecord(parsed)) return { state: "INVALID" };
    const record = parsed as { canonicalPath: string; pathDigest: string; filesystemDeviceId: string; filesystemInode: string; approvedAt: string };
    const expectedTarget = await inspectCodexConfigDiagnosticTarget();
    if (record.canonicalPath !== expectedTarget.canonicalPath || record.pathDigest !== expectedTarget.pathDigest ||
      record.filesystemDeviceId !== expectedTarget.filesystemDeviceId || record.filesystemInode !== expectedTarget.filesystemInode) return { state: "INVALID" };
    return {
      state: "VALID",
      binding: {
        canonicalPath: record.canonicalPath,
        pathDigest: record.pathDigest.toLowerCase(),
        filesystemDeviceId: record.filesystemDeviceId,
        filesystemInode: record.filesystemInode,
        approvedAt: record.approvedAt,
      },
    };
  } catch {
    return { state: "INVALID" };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function maskedProjection(buffer: Buffer): string {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
  catch { throw new Error("CODEX_CONFIG_NOT_VALID_UTF8"); }

  const knownTopLevel = new Set([
    "model", "model_provider", "approval_policy", "sandbox_mode", "web_search", "personality",
    "project_doc_max_bytes", "disable_response_storage",
  ]);
  const present = new Set<string>();
  let section = "";
  let projectOverrideCount = 0;
  let modelProviderCount = 0;
  let mcpServerCount = 0;
  let secretLikeKeyCount = 0;
  let unrecognizedAssignmentCount = 0;
  let unparsedLineCount = 0;
  let lineCount = 0;

  for (const rawLine of text.replace(/^\uFEFF/u, "").split(/\r?\n/u)) {
    lineCount += 1;
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const table = line.match(/^\[\[?(.+?)\]\]?\s*(?:#.*)?$/u);
    if (table) {
      section = table[1]!.trim().replace(/^['"]|['"]$/gu, "").toLowerCase();
      if (section.startsWith("projects.")) projectOverrideCount += 1;
      else if (section.startsWith("model_providers.")) modelProviderCount += 1;
      else if (section.startsWith("mcp_servers.")) mcpServerCount += 1;
      continue;
    }
    const assignment = line.match(/^([A-Za-z0-9_-]+)\s*=/u);
    if (!assignment) { unparsedLineCount += 1; continue; }
    const key = assignment[1]!.toLowerCase();
    if (/(?:token|secret|password|credential|api[_-]?key|private[_-]?key)/u.test(key)) secretLikeKeyCount += 1;
    const fullKey = section ? `${section}.${key}` : key;
    if (!section && knownTopLevel.has(key)) present.add(key);
    else if (section === "history" && key === "persistence") present.add(fullKey);
    else if (section.startsWith("projects.") && key === "trust_level") present.add("project_trust_level");
    else unrecognizedAssignmentCount += 1;
  }

  const projection = {
    schema_version: 1,
    diagnostic_scope: "CODEX_CONFIG_TOML",
    raw_values_exposed: false,
    raw_contents_exposed: false,
    toml_syntax_validation: "NOT_PERFORMED",
    summary: {
      line_count: lineCount,
      recognized_setting_presence: Object.fromEntries([...knownTopLevel, "history.persistence", "project_trust_level"].sort().map(key => [key, present.has(key)])),
      project_override_count: projectOverrideCount,
      model_provider_count: modelProviderCount,
      mcp_server_count: mcpServerCount,
      secret_like_key_count: secretLikeKeyCount,
      unrecognized_assignment_count: unrecognizedAssignmentCount,
      unparsed_line_count: unparsedLineCount,
    },
  };
  return `${JSON.stringify(projection, null, 2)}\n`;
}

export async function readMaskedCodexConfig(binding: CodexConfigDiagnosticBinding): Promise<CodexConfigDiagnosticProjection> {
  try {
    const currentTarget = await inspectCodexConfigDiagnosticTarget();
    if (currentTarget.canonicalPath !== binding.canonicalPath || currentTarget.pathDigest !== binding.pathDigest ||
      currentTarget.filesystemDeviceId !== binding.filesystemDeviceId || currentTarget.filesystemInode !== binding.filesystemInode) throw new Error("CODEX_CONFIG_IDENTITY_CHANGED");
  const pathStatBeforeOpen = await fs.lstat(currentTarget.canonicalPath, { bigint: true });
    if (pathStatBeforeOpen.isSymbolicLink() || pathStatBeforeOpen.dev.toString() !== binding.filesystemDeviceId || pathStatBeforeOpen.ino.toString() !== binding.filesystemInode) throw new Error("CODEX_CONFIG_IDENTITY_CHANGED");
    const handle = await fs.open(currentTarget.canonicalPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.size > BigInt(MAX_CODEX_CONFIG_DIAGNOSTICS_BYTES) ||
        before.dev.toString() !== binding.filesystemDeviceId || before.ino.toString() !== binding.filesystemInode) throw new Error("CODEX_CONFIG_IDENTITY_CHANGED");
      const buffer = await handle.readFile();
      const after = await handle.stat({ bigint: true });
      const pathStatAfterRead = await fs.lstat(currentTarget.canonicalPath, { bigint: true });
      if (pathStatAfterRead.isSymbolicLink() || pathStatAfterRead.dev.toString() !== after.dev.toString() || pathStatAfterRead.ino.toString() !== after.ino.toString() ||
        before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || buffer.byteLength !== Number(before.size)) throw new Error("CODEX_CONFIG_CHANGED_DURING_READ");
      const content = maskedProjection(buffer);
      const observedAt = new Date().toISOString();
      const returnedProjectionDigest = sha256(content);
      const observationId = sha256(`${binding.pathDigest}\0${binding.filesystemDeviceId}\0${binding.filesystemInode}\0${returnedProjectionDigest}\0${observedAt}`);
      return { content, byteLength: buffer.byteLength, returnedProjectionDigest, observedAt, observationId, pathDigest: binding.pathDigest, filesystemDeviceId: binding.filesystemDeviceId, filesystemInode: binding.filesystemInode };
    } finally {
      await handle.close();
    }
  } catch (error) {
    const pathFreeCodes = new Set(["CODEX_CONFIG_FILE_UNAVAILABLE", "CODEX_CONFIG_FILE_SCOPE_INVALID", "CODEX_CONFIG_IDENTITY_CHANGED", "CODEX_CONFIG_CHANGED_DURING_READ", "CODEX_CONFIG_NOT_VALID_UTF8"]);
    if (error instanceof Error && pathFreeCodes.has(error.message)) throw error;
    // Node filesystem errors include the absolute path. Never return those
    // messages through the MCP diagnostic envelope.
    throw new Error("CODEX_CONFIG_DIAGNOSTIC_READ_UNAVAILABLE");
  }
}
