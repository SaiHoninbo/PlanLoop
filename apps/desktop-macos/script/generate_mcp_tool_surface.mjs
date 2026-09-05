#!/usr/bin/env node
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, chmod, mkdir, writeFile, rename, stat } from "node:fs/promises";
import { join, dirname, resolve, isAbsolute } from "node:path";

const LEGACY = "2025-11-25";
const MODERN = "2026-07-28";
const CANONICALIZATION = "planloop-mcp-tool-surface-v1";
const ALGORITHM = "PLANLOOP_MCP_TOOL_SURFACE_V1";
const NAMES = ["list_dir", "read_file", "read_files", "review_skills_list", "review_skills_validate", "review_skills_resolve", "search_text", "list_repositories", "resolve_repository", "planloop_context_get", "planloop_runs_list", "planloop_run_get", "planloop_review_packet_get", "planloop_goal_state_get", "planloop_project_state_get", "planloop_implementation_gap_get", "planloop_source_change_summary_get"].sort();
const hash = value => createHash("sha256").update(value).digest("hex");
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => { if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error(`reserved descriptor key: ${key}`); return [key, canonical(value[key])]; })) : value;
const canonicalJSON = value => JSON.stringify(canonical(value));
// The legacy and modern MCP SDKs emit equivalent schemas with different
// dialect URI spellings.  Compare the protocol lanes after normalising only
// that SDK-owned metadata; every tool field, property, constraint, and
// execution annotation remains part of the parity check.
const protocolParityCanonical = value => Array.isArray(value)
  ? value.map(protocolParityCanonical)
  : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, protocolParityCanonical(value[key])]))
    : value === "http://json-schema.org/draft-07/schema#" || value === "https://json-schema.org/draft/2020-12/schema"
      ? "planloop-json-schema"
      : value;
const protocolParityJSON = value => JSON.stringify(protocolParityCanonical(value));
const reservedPorts = new Set();

function parseArgs(args) {
  if (args[0] !== "--source" || args[2] !== "--output" || !args[1] || !args[3] || !isAbsolute(args[1]) || !isAbsolute(args[3])) throw new Error("usage: generate_mcp_tool_surface.mjs --source <dir> --output <path>");
  return { source: resolve(args[1]), output: resolve(args[3]) };
}

async function freePort() {
  for (let port = 20000 + Math.floor(Math.random() * 30000); port < 60000; port++) {
    if (port === 8787 || port === 8788 || reservedPorts.has(port)) continue;
    reservedPorts.add(port);
    try {
      await new Promise((resolvePort, rejectPort) => { const server = createServer(); server.once("error", rejectPort); server.listen(port, "127.0.0.1", () => server.close(error => error ? rejectPort(error) : resolvePort())); });
      return port;
    } catch { reservedPorts.delete(port); /* collision; try the next bounded port */ }
  }
  throw new Error("unable to allocate disposable loopback port");
}

async function request(port, payload, headers, timeout = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...headers }, body: JSON.stringify(payload), signal: controller.signal });
    const reader = response.body?.getReader();
    if (!reader) throw new Error("tools/list response has no body");
    const chunks = [];
    let size = 0;
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 512 * 1024) {
        await reader.cancel();
        throw new Error("tools/list response exceeds bounded size");
      }
      chunks.push(Buffer.from(next.value));
    }
    const body = Buffer.concat(chunks).toString("utf8");
    return { status: response.status, body };
  } finally { clearTimeout(timer); }
}

function decode(body) {
  try { return JSON.parse(body); } catch { /* legacy SSE */ }
  let first;
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    try {
      const parsed = JSON.parse(line.slice(5).trim());
      if (first === undefined) first = parsed;
      if (Array.isArray(parsed?.tools) || Array.isArray(parsed?.result?.tools)) return parsed;
    } catch { /* continue */ }
  }
  if (first !== undefined) return first;
  throw new Error("tools/list response is malformed");
}

function surface(body) {
  const payload = decode(body);
  const tools = payload?.result?.tools ?? payload?.tools;
  if (!Array.isArray(tools)) throw new Error("tools/list response is missing tools[]");
  const normalized = tools.map(tool => {
    if (!tool || typeof tool !== "object" || Array.isArray(tool) || typeof tool.name !== "string" || !tool.name.trim()) throw new Error("invalid tool descriptor");
    const descriptor = { ...canonical(tool), name: tool.name.trim() };
    // `execution.taskSupport` is a legacy-only wire field removed by the 2026
    // protocol codec. Preserve any additional client-visible execution data.
    if (descriptor.execution && typeof descriptor.execution === "object" && !Array.isArray(descriptor.execution) && Object.keys(descriptor.execution).every(key => key === "taskSupport")) delete descriptor.execution;
    return descriptor;
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (normalized.length !== NAMES.length || JSON.stringify(normalized.map(tool => tool.name)) !== JSON.stringify(NAMES) || new Set(normalized.map(tool => tool.name)).size !== normalized.length) throw new Error("MCP tool contract is not exactly the frozen 17-tool set");
  const per = normalized.map(tool => ({ name: tool.name, digest: hash(canonicalJSON(tool)) }));
  return { tools: normalized, digest: hash(canonicalJSON(normalized)), per };
}

async function lane(source, root, modern) {
  const laneRoot = join(root, modern ? "modern" : "legacy");
  const laneHome = join(root, modern ? "modern-home" : "legacy-home");
  await mkdir(laneRoot, { recursive: false, mode: 0o700 });
  await mkdir(laneHome, { recursive: false, mode: 0o700 });
  await chmod(laneRoot, 0o700);
  await chmod(laneHome, 0o700);
  const port = await freePort();
  const child = spawn(process.execPath, [join(source, "dist/index.js"), "--root-map", `planloop=${laneRoot}`, "--port", String(port), "--host", "127.0.0.1"], { cwd: source, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: laneHome, TMPDIR: laneHome, ...(modern ? { PLANLOOP_MCP_MODERN_RUNTIME_ENABLED: "true" } : {}) }, stdio: ["ignore", "pipe", "pipe"] });
  let spawnError;
  child.once("error", error => { spawnError = error; });
  const terminal = new Promise(resolveTerminal => {
    child.once("exit", resolveTerminal);
    child.once("error", resolveTerminal);
  });
  let output = "";
  child.stderr.on("data", chunk => { output += String(chunk).slice(-2000); });
  try {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`lane exited ${child.exitCode ?? child.signalCode}`);
      try { const health = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(300) }); if (health.status === 200) break; } catch { /* wait */ }
      await new Promise(resolveWait => setTimeout(resolveWait, 100));
    }
    if (Date.now() >= deadline) throw new Error("lane startup timeout");
    const headers = modern ? { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" } : { "mcp-protocol-version": LEGACY };
    const payload = modern ? { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} } } } : { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const response = await request(port, payload, headers);
    if (response.status !== 200) throw new Error(`lane returned HTTP ${response.status}`);
    return surface(response.body);
  } catch (error) { throw new Error(`${modern ? "modern" : "legacy"} lane failed: ${error instanceof Error ? error.message : String(error)}${output ? ` (${output})` : ""}`); }
  finally {
    await stopChild(child, terminal);
    reservedPorts.delete(port);
  }
}

async function stopChild(child, terminal) {
  const terminated = () => child.exitCode !== null || child.signalCode !== null;
  if (terminated()) return;
  child.kill("SIGTERM");
  await Promise.race([
    terminal,
    new Promise(resolveTimeout => setTimeout(resolveTimeout, 1000)),
  ]);
  if (!terminated()) child.kill("SIGKILL");
  if (!terminated()) await Promise.race([
    terminal,
    new Promise(resolveTimeout => setTimeout(resolveTimeout, 1000)),
  ]);
}

const { source, output } = parseArgs(process.argv.slice(2));
const sourceReal = await realpath(source);
if (!(await stat(sourceReal)).isDirectory()) throw new Error("MCP_BUILD_SOURCE_DIR is not a directory");
if (output === sourceReal || output.startsWith(`${sourceReal}/`)) throw new Error("MCP descriptor output must not be inside the MCP source tree");
const sourceHeadContext = process.env.PLANLOOP_SOURCE_HEAD_CONTEXT ?? "";
const sourceCommit = process.env.PLANLOOP_SOURCE_COMMIT ?? "";
const sourceTree = process.env.PLANLOOP_SOURCE_TREE ?? "";
const sourceSnapshotDigest = process.env.PLANLOOP_SOURCE_SNAPSHOT_DIGEST ?? "";
if (!/^[0-9a-f]{40}$/i.test(sourceHeadContext) || !/^[0-9a-f]{40}$/i.test(sourceCommit) || !/^[0-9a-f]{40}$/i.test(sourceTree) || (sourceSnapshotDigest && !/^[0-9a-f]{64}$/i.test(sourceSnapshotDigest))) {
  throw new Error("exact MCP source provenance environment is required");
}
const fixtureParent = await mkdtemp("/private/tmp/planloop-mcp-tool-surface-");
const fixture = join(fixtureParent, "repo");
await mkdir(fixture, { recursive: false, mode: 0o700 });
await chmod(fixtureParent, 0o700);
try {
  // Always await both disposable lanes before the outer cleanup removes the
  // fixture.  Promise.all would tear down the fixture as soon as one lane
  // failed while the other child could still be alive.
  const laneResults = await Promise.allSettled([
    lane(sourceReal, fixture, false),
    lane(sourceReal, fixture, true),
  ]);
  for (const result of laneResults) {
    if (result.status === "rejected") throw result.reason;
  }
  const legacy = laneResults[0].value;
  const modern = laneResults[1].value;
  if (protocolParityJSON(legacy.tools) !== protocolParityJSON(modern.tools) || hash(protocolParityJSON(legacy.tools)) !== hash(protocolParityJSON(modern.tools))) throw new Error("legacy and modern descriptors differ");
  const packageJSON = JSON.parse(await readFile(join(sourceReal, "package.json"), "utf8"));
  const lock = await readFile(join(sourceReal, "package-lock.json"));
  const artifact = await readFile(join(sourceReal, "dist/index.js"));
  const builtArtifactSHA256 = hash(artifact);
  const packageLockSHA256 = hash(lock);
  const sourceIdentity = hash(Buffer.concat([Buffer.from(canonicalJSON(packageJSON)), Buffer.from("\n"), lock, Buffer.from("\n"), artifact]));
  const appVersion = process.env.PLANLOOP_APP_VERSION ?? "0.1.0";
  const runtimeIdentity = `${packageJSON.name ?? "readonly-filesystem-mcp"}@${appVersion}:${builtArtifactSHA256}`;
  const releaseKey = hash(`${appVersion}|${runtimeIdentity}|${sourceIdentity}|${CANONICALIZATION}|${legacy.digest}`);
  const serverVersion = packageJSON.version ?? appVersion;
  const descriptor = { schema_version: 1, algorithm: ALGORITHM, canonicalization: CANONICALIZATION, app_version: appVersion, minimum_supported_runtime: serverVersion, maximum_tested_runtime: serverVersion, server_name: packageJSON.name ?? "readonly-filesystem-mcp", server_version: serverVersion, source_identity: sourceIdentity, source_head_context: sourceHeadContext, source_commit: sourceCommit, source_tree: sourceTree, ...(sourceSnapshotDigest ? { source_snapshot_digest: sourceSnapshotDigest } : {}), built_artifact_sha256: builtArtifactSHA256, package_lock_sha256: packageLockSHA256, runtime_identity: runtimeIdentity, release_key: releaseKey, protocol_parity: { legacy_modern_exact: true }, tool_count: legacy.tools.length, tool_names: legacy.tools.map(tool => tool.name), per_tool_digests: legacy.per, tool_surface_digest: legacy.digest, tools: legacy.tools };
  await mkdir(dirname(output), { recursive: true });
  const temporary = `${output}.tmp-${process.pid}-${Date.now()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(canonical(descriptor), null, 2)}\n`, { flag: "wx", mode: 0o644 });
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
} finally { await rm(fixtureParent, { recursive: true, force: true }); }
