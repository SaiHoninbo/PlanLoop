#!/usr/bin/env node

// User-session supervisor for the legacy loopback 8787 service. The Root Gate
// checks the complete approved Repository + Evidence registry; the server gets
// only the validated Repository mapping projection.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseConfig } from "../mcp-root-materialization.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_ROOT = path.resolve(process.env.PLANLOOP_8787_RUNTIME_ROOT || path.resolve(SCRIPT_DIR, "../.."));
const AUTOSTART_DIR = process.env.PLANLOOP_8787_AUTOSTART_DIR || SCRIPT_DIR;
const CHECKER = path.join(AUTOSTART_DIR, "check-roots.mjs");
const START_SCRIPT = path.join(RUNTIME_ROOT, "scripts/start-mcp-local.sh");
const CONFIG_PATH = process.env.MCP_ROOTS_FILE || path.join(RUNTIME_ROOT, "mcp-roots.conf");
const SIDECAR_PATH = process.env.MCP_PROJECT_TARGETS_FILE || path.join(path.dirname(CONFIG_PATH), "mcp-project-targets.json");
const NODE_BIN = process.env.NODE_BIN || process.execPath;
const PORT = process.env.PLANLOOP_8787_PORT || "8787";
const HOST = process.env.PLANLOOP_8787_HOST || "127.0.0.1";
const SCOPE_SUFFIX = crypto.createHash("sha256").update(RUNTIME_ROOT).digest("hex").slice(0, 12);
const SERVER_LABEL = `tech.foodiebro.readonly-filesystem-mcp.${SCOPE_SUFFIX}.server`;
const UNHEALTHY_GRACE_MS = 120_000;
const HEALTH_CHECK_MS = 3_000;
const ROOT_RECHECK_READY_MS = 300_000;
const ROOT_RECHECK_BLOCKED_MS = 30_000;
const ROOT_RECHECK_TRANSIENT_MS = 5_000;
// A retryable HEAD probe can reuse a just-verified mapping only while mount,
// Registry, and Sidecar are byte-observation stable. Requests still recheck
// Root authority in policy.ts; any explicit identity mismatch bypasses grace.
const ROOT_TRANSIENT_PROBE_GRACE_MS = 30_000;
const HEALTHY_POLL_MS = 15_000;
const ROOT_OBSERVATION_RESTART_RETRY_MS = 30_000;
const WAIT_POLL_MS = 15_000;
const STARTUP_POLL_MS = 5_000;
const COLLISION_POLL_MS = 30_000;

export function decideAction(state) {
  if (!state.mountReady) {
    if (state.jobState === "active" && state.jobOwned) return "STOP_OWNED_SERVER_FOR_MISSING_SMB";
    if (state.jobState === "active") return "WAIT_FOR_UNEXPECTED_SERVER_JOB";
    return "WAIT_FOR_SMB";
  }
  if (!state.rootsReady) {
    // A probe failure is not an identity mismatch. Keep the owned listener only
    // for the bounded, same-context retry window; all other Gate failures fail closed.
    if (state.rootProbeTransient && state.rootProbeWithinGrace) {
      if (state.jobState === "active" && !state.jobOwned) return "WAIT_FOR_UNEXPECTED_SERVER_JOB";
      return "WAIT_FOR_TRANSIENT_ROOT_PROBE";
    }
    if (state.jobState === "active" && state.jobOwned) return "STOP_OWNED_SERVER_FOR_ROOT_IDENTITY";
    if (state.jobState === "active") return "WAIT_FOR_UNEXPECTED_SERVER_JOB";
    return "WAIT_FOR_ROOT_IDENTITY";
  }
  if (state.listenerPids === null) return "WAIT_FOR_LISTENER_STATE";
  if (state.jobState === "unknown") return "WAIT_FOR_LAUNCHD_STATE";
  if (state.jobState === "active") {
    if (!state.jobOwned) return "WAIT_FOR_UNEXPECTED_SERVER_JOB";
    if (state.listenerPids.length > 0 &&
        (state.listenerPids.length !== 1 || !state.listenerPids.includes(String(state.jobPid)))) return "WAIT_FOR_PORT_CONFLICT";
    if (state.healthy && state.listenerPids.length === 1 && state.listenerPids.includes(String(state.jobPid)) && state.rootObservationChanged) {
      return "RESTART_OWNED_SERVER_AFTER_ROOT_OBSERVATION_CHANGE";
    }
    if (state.healthy && state.listenerPids.length === 1 && state.listenerPids.includes(String(state.jobPid))) return "HEALTHY";
    return state.unhealthyMs < UNHEALTHY_GRACE_MS ? "WAIT_FOR_STARTUP_GRACE" : "RESTART_OWNED_SERVER";
  }
  if (state.listenerPids.length > 0) return "WAIT_FOR_PORT_CONFLICT";
  return "START_SERVER";
}

export function sameRootContext(previous, current) {
  return Boolean(previous && current && current.mount &&
    previous.mount === current.mount &&
    previous.configSig === current.configSig &&
    previous.sidecarSig === current.sidecarSig);
}

export function classifyRootCheckerResult(result) {
  let parsed;
  try { parsed = JSON.parse((result.stdout || "").trim()); }
  catch { return { ready: false, transient: false, reason: "ROOT_GATE=WAIT reason=INVALID_CHECKER_OUTPUT" }; }
  const hasReadableRoots = (Array.isArray(parsed.repository_mappings) && parsed.repository_mappings.length > 0) ||
    (Array.isArray(parsed.directory_read_roots) && parsed.directory_read_roots.length > 0);
  if (result.status === 0 && parsed.result === "PASS" && hasReadableRoots) {
    return { ready: true, transient: false, reason: `ROOT_GATE=PASS roots=${parsed.root_count} repositories=${parsed.repository_count} evidence=${parsed.evidence_count} directories=${parsed.directory_count || 0}`, data: parsed };
  }
  const baseReason = parsed.reason || (result.stderr || "").trim().split(/\r?\n/u).filter(Boolean).at(-1) || "ROOT_CHECK_FAILED";
  const reason = String(baseReason).replace(/\s+/gu, "_");
  const alias = typeof parsed.alias === "string" && /^[a-z0-9_-]{1,64}$/iu.test(parsed.alias) ? parsed.alias : null;
  const gitHeadProbe = parsed.git_head_probe && typeof parsed.git_head_probe === "object" ? parsed.git_head_probe : null;
  const probe = gitHeadProbe || (parsed.transient_probe && typeof parsed.transient_probe === "object" ? parsed.transient_probe : null);
  const transientProbeReasons = new Set([
    "GIT_HEAD_UNAVAILABLE",
    "ROOT_STAT_UNAVAILABLE",
    "SMB_MOUNT_OBSERVATION_UNAVAILABLE",
    "IDENTITY_INSPECTION_UNAVAILABLE",
  ]);
  const transient = transientProbeReasons.has(reason) && probe?.retryable === true &&
    ["TIMEOUT", "SPAWN_ERROR", "TRANSIENT_IO"].includes(probe.category);
  const probeLabel = gitHeadProbe ? "git_head" : "root_probe";
  const probeCategory = ["TIMEOUT", "SPAWN_ERROR", "TRANSIENT_IO", "NONZERO_EXIT", "INVALID_OUTPUT", "PROBE_ERROR"].includes(probe?.category) ? probe.category : "UNKNOWN";
  const probeErrorCode = typeof probe?.error_code === "string" && /^[A-Z0-9_]+$/u.test(probe.error_code) ? probe.error_code : null;
  const probeSignal = typeof probe?.signal === "string" && /^SIG[A-Z0-9]+$/u.test(probe.signal) ? probe.signal : null;
  const probeDetails = probe
    ? ` ${probeLabel}_category=${probeCategory} ${probeLabel}_retryable=${Boolean(probe.retryable)} ${probeLabel}_elapsed_ms=${Number.isFinite(probe.elapsed_ms) ? probe.elapsed_ms : "unknown"} ${probeLabel}_timeout_ms=${Number.isFinite(probe.timeout_ms) ? probe.timeout_ms : "unknown"} ${probeLabel}_exit_code=${Number.isInteger(probe.exit_code) ? probe.exit_code : "none"} ${probeLabel}_signal=${probeSignal || "none"}${probeErrorCode ? ` ${probeLabel}_error_code=${probeErrorCode}` : ""}`
    : "";
  return {
    ready: false,
    transient,
    reason: `ROOT_GATE=WAIT reason=${reason}${alias ? ` alias=${alias}` : ""}${probeDetails}`,
    data: parsed,
  };
}

function selfTest() {
  const common = { mountReady: true, rootsReady: true, jobState: "missing", jobOwned: false, jobPid: null, listenerPids: [], healthy: false, unhealthyMs: 0 };
  const cases = [
    ["NAS absent waits", { ...common, mountReady: false }, "WAIT_FOR_SMB"],
    ["Root identity mismatch waits", { ...common, rootsReady: false }, "WAIT_FOR_ROOT_IDENTITY"],
    ["retryable Root probe keeps an already-owned service during bounded recovery", { ...common, rootsReady: false, rootProbeTransient: true, rootProbeWithinGrace: true, jobState: "active", jobOwned: true, jobPid: "101", listenerPids: ["101"], healthy: true }, "WAIT_FOR_TRANSIENT_ROOT_PROBE"],
    ["retryable Root probe cannot start a service without a previously verified one", { ...common, rootsReady: false, rootProbeTransient: true, rootProbeWithinGrace: false, jobState: "missing" }, "WAIT_FOR_ROOT_IDENTITY"],
    ["expired transient Root probe stops the owned service", { ...common, rootsReady: false, rootProbeTransient: true, rootProbeWithinGrace: false, jobState: "active", jobOwned: true, jobPid: "101", listenerPids: ["101"], healthy: true }, "STOP_OWNED_SERVER_FOR_ROOT_IDENTITY"],
    ["missing NAS stops the owned server", { ...common, mountReady: false, jobState: "active", jobOwned: true, jobPid: "101", listenerPids: ["101"], healthy: true }, "STOP_OWNED_SERVER_FOR_MISSING_SMB"],
    ["Root identity loss stops the owned server", { ...common, rootsReady: false, jobState: "active", jobOwned: true, jobPid: "101", listenerPids: ["101"], healthy: true }, "STOP_OWNED_SERVER_FOR_ROOT_IDENTITY"],
    ["Root identity loss never stops an unowned server", { ...common, rootsReady: false, jobState: "active", jobOwned: false, jobPid: "909", listenerPids: ["909"], healthy: true }, "WAIT_FOR_UNEXPECTED_SERVER_JOB"],
    ["slow startup stays in grace", { ...common, jobState: "active", jobOwned: true, jobPid: "101", unhealthyMs: 110_000 }, "WAIT_FOR_STARTUP_GRACE"],
    ["stuck owned server restarts after grace", { ...common, jobState: "active", jobOwned: true, jobPid: "101", unhealthyMs: 121_000 }, "RESTART_OWNED_SERVER"],
    ["healthy owned listener is retained", { ...common, jobState: "active", jobOwned: true, jobPid: "101", listenerPids: ["101"], healthy: true }, "HEALTHY"],
    ["validated root observation refresh restarts only the owned listener", { ...common, jobState: "active", jobOwned: true, jobPid: "101", listenerPids: ["101"], healthy: true, rootObservationChanged: true }, "RESTART_OWNED_SERVER_AFTER_ROOT_OBSERVATION_CHANGE"],
    ["unowned listener is never restarted for root observation changes", { ...common, jobState: "active", jobOwned: false, jobPid: "909", listenerPids: ["909"], healthy: true, rootObservationChanged: true }, "WAIT_FOR_UNEXPECTED_SERVER_JOB"],
    ["foreign listener is never replaced", { ...common, listenerPids: ["909"] }, "WAIT_FOR_PORT_CONFLICT"],
    ["validated registry starts one server", { ...common }, "START_SERVER"],
  ];
  for (const [name, state, expected] of cases) assert.equal(decideAction(state), expected, name);
  const healthyOwned = { ...common, jobState: "active", jobOwned: true, jobPid: "101", listenerPids: ["101"], healthy: true };
  const recoverySequence = [
    decideAction(healthyOwned),
    decideAction({ ...healthyOwned, rootsReady: false, rootProbeTransient: true, rootProbeWithinGrace: true }),
    decideAction(healthyOwned),
  ];
  assert.deepEqual(recoverySequence, ["HEALTHY", "WAIT_FOR_TRANSIENT_ROOT_PROBE", "HEALTHY"], "same-context transient probe recovers without taking the verified listener offline");
  assert.equal(decideAction({ ...healthyOwned, rootsReady: false, rootProbeTransient: false }), "STOP_OWNED_SERVER_FOR_ROOT_IDENTITY",
    "identity and non-retryable Gate failures stop the managed listener immediately");
  const verifiedContext = { mount: "smb-mount-a", configSig: "config-a", sidecarSig: "sidecar-a" };
  assert.equal(sameRootContext(verifiedContext, verifiedContext), true, "transient recovery requires the previously verified source context");
  assert.equal(sameRootContext(verifiedContext, { ...verifiedContext, mount: "smb-mount-b" }), false, "a changed SMB mount cannot use stale verification");
  assert.equal(sameRootContext(verifiedContext, { ...verifiedContext, configSig: "config-b" }), false, "a changed Root Registry cannot use stale verification");
  assert.equal(sameRootContext(verifiedContext, { ...verifiedContext, sidecarSig: "sidecar-b" }), false, "a changed Sidecar cannot use stale verification");
  const timeoutGate = classifyRootCheckerResult({
    status: 2,
    stderr: "",
    stdout: JSON.stringify({ result: "WAIT", reason: "GIT_HEAD_UNAVAILABLE", alias: "idin_admin", git_head_probe: { category: "TIMEOUT", retryable: true, elapsed_ms: 2000, timeout_ms: 2000, exit_code: null, signal: "SIGTERM" } }),
  });
  assert.equal(timeoutGate.transient, true);
  assert.match(timeoutGate.reason, /alias=idin_admin git_head_category=TIMEOUT/u);
  const nonzeroGate = classifyRootCheckerResult({
    status: 2,
    stderr: "",
    stdout: JSON.stringify({ result: "WAIT", reason: "GIT_HEAD_UNAVAILABLE", alias: "idin_admin", git_head_probe: { category: "NONZERO_EXIT", retryable: false, elapsed_ms: 4, timeout_ms: 2000, exit_code: 128, signal: null } }),
  });
  assert.equal(nonzeroGate.transient, false);
  const mountTimeoutGate = classifyRootCheckerResult({
    status: 2,
    stderr: "",
    stdout: JSON.stringify({ result: "WAIT", reason: "SMB_MOUNT_OBSERVATION_UNAVAILABLE", alias: "idin_admin", transient_probe: { category: "TIMEOUT", retryable: true, elapsed_ms: 5000, timeout_ms: 5000, exit_code: null, signal: "SIGTERM" } }),
  });
  assert.equal(mountTimeoutGate.transient, true);
  const changedSourceGate = classifyRootCheckerResult({
    status: 2,
    stderr: "",
    stdout: JSON.stringify({ result: "WAIT", reason: "SMB_SOURCE_MISMATCH", alias: "idin_admin", transient_probe: { category: "TIMEOUT", retryable: true } }),
  });
  assert.equal(changedSourceGate.transient, false, "a source mismatch must never be downgraded to a transient probe");
  const mappingObjects = [{ alias: "planloop", path: "/Volumes/Home/CodexRepo/PlanLoop" }];
  const launchdInfo = ["/Users/boss/runtime/dist/index.js", "--port\n\t\t8787", "--host\n\t\t127.0.0.1", "--root-map\n\t\tplanloop=/Volumes/Home/CodexRepo/PlanLoop"].join("\n");
  assert.equal(launchdServerOwnershipMatches(launchdInfo, { runtimeRoot: "/Users/boss/runtime", port: "8787", host: "127.0.0.1", expectedMappings: mappingObjects }), true,
    "checker mapping objects must match launchd's --root-map alias=path arguments");
  assert.equal(launchdServerOwnershipMatches(launchdInfo, { runtimeRoot: "/Users/boss/other", port: "8787", host: "127.0.0.1", expectedMappings: mappingObjects }), false,
    "a different bundle path must not be treated as owned");
  process.stdout.write(`SUPERVISOR_SELF_TEST=PASS scenarios=${cases.length} recovery_sequences=1 root_context_checks=4 ownership_checks=2 startup_grace_ms=${UNHEALTHY_GRACE_MS} transient_root_grace_ms=${ROOT_TRANSIENT_PROBE_GRACE_MS}\n`);
}

function run(command, args, timeout = 5_000) {
  try {
    const result = spawnSync(command, args, { encoding: "utf8", timeout, env: process.env, maxBuffer: 1024 * 1024 });
    return { status: result.status, stdout: result.stdout || "", stderr: result.stderr || "", error: result.error?.message || "" };
  } catch (error) {
    return { status: null, stdout: "", stderr: "", error: String(error) };
  }
}

function mountSignature() {
  const result = run("mount", [], 5_000);
  if (result.status !== 0) return null;
  let entries;
  try { entries = parseConfig(fs.readFileSync(CONFIG_PATH, "utf8")); }
  catch { return null; }
  const decodeMountEscapes = value => value.replace(/\\([0-7]{3})/gu, (_match, octal) => String.fromCharCode(Number.parseInt(octal, 8)));
  const smbRows = result.stdout.split(/\r?\n/u).flatMap(line => {
    const separator = line.lastIndexOf(" on ");
    if (separator < 0) return [];
    const rest = line.slice(separator + 4);
    const optionsIndex = rest.lastIndexOf(" (");
    if (optionsIndex < 0 || !rest.endsWith(")")) return [];
    const options = rest.slice(optionsIndex + 2, -1).split(",").map(item => item.trim());
    if (!options.includes("smbfs")) return [];
    return [{ mountPoint: decodeMountEscapes(rest.slice(0, optionsIndex)), row: line }];
  });
  const relevant = smbRows.filter(mount => entries.some(entry => {
    const root = path.resolve(entry.path);
    const point = path.resolve(mount.mountPoint);
    return root === point || root.startsWith(`${point.replace(/\/$/u, "")}/`);
  }));
  const expectedVolumeRoot = entries.some(entry => path.resolve(entry.path).startsWith("/Volumes/"));
  if (expectedVolumeRoot && relevant.length === 0) return null;
  return crypto.createHash("sha256").update(relevant.map(item => item.row).sort().join("\n") || "NO_SMB_ROOTS").digest("hex");
}

function fileSignature(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return "MISSING";
  }
}

function inspectRoots() {
  const result = run(NODE_BIN, [CHECKER, "--format", "json"], 60_000);
  return classifyRootCheckerResult(result);
}

function launchdService(expectedMappings = []) {
  const label = `gui/${process.getuid()}/${SERVER_LABEL}`;
  const result = run("launchctl", ["print", label], 5_000);
  if (result.status !== 0) {
    const combined = result.stdout + result.stderr;
    if (combined.includes("Could not find service") || combined.includes("No such process")) return { state: "missing", pid: null, owned: false };
    return { state: "unknown", pid: null, owned: false };
  }
  const info = result.stdout;
  const pidMatch = info.match(/^\s*pid = (\d+)\s*$/mu);
  const stateMatch = info.match(/^\s*state = ([^\r\n]+)\s*$/mu);
  const pid = pidMatch ? pidMatch[1] : null;
  const state = pid || (stateMatch && stateMatch[1].trim() === "running") ? "active" : "inactive";
  const owned = launchdServerOwnershipMatches(info, { runtimeRoot: RUNTIME_ROOT, port: PORT, host: HOST, expectedMappings });
  return { state, pid, owned };
}

function listenerPids() {
  const result = run("lsof", ["-nP", "-t", `-iTCP:${PORT}`, "-sTCP:LISTEN"], 5_000);
  if (result.error || result.status === null) return null;
  if (result.status !== 0 && result.stdout.trim() === "") return [];
  return [...new Set(result.stdout.split(/\r?\n/u).map(value => value.trim()).filter(value => /^\d+$/u.test(value)))];
}

function healthCheck() {
  const result = run("curl", ["-fsS", "--max-time", "2", `http://${HOST}:${PORT}/health`], HEALTH_CHECK_MS);
  if (result.status !== 0) return false;
  try {
    const body = JSON.parse(result.stdout);
    return body.status === "ok" && body.mode === "readonly" && body.root_label === "MULTI_ROOT";
  } catch {
    return false;
  }
}

export function launchdServerOwnershipMatches(info, { runtimeRoot, port, host, expectedMappings }) {
  if (typeof info !== "string" || !Array.isArray(expectedMappings)) return false;
  const hasBinary = info.includes(path.join(runtimeRoot, "dist/index.js"));
  const hasPort = new RegExp(`--port\\s*[\\r\\n]+\\s*${String(port)}(?:\\s|$)`, "u").test(info);
  const hasHost = info.includes(`--host\n\t\t${host}`) || info.includes(`--host ${host}`);
  const hasRoots = expectedMappings.every(mapping => {
    const normalized = typeof mapping === "string"
      ? mapping
      : mapping && typeof mapping.alias === "string" && typeof mapping.path === "string"
        ? `${mapping.alias}=${mapping.path}`
        : null;
    return normalized !== null && (info.includes(`--root-map\n\t\t${normalized}`) || info.includes(normalized));
  });
  return hasBinary && hasPort && hasHost && hasRoots;
}

function stateSnapshot(mountReady, rootsReady, service, pids, healthy, unhealthyMs, rootObservationChanged = false, rootProbeTransient = false, rootProbeWithinGrace = false) {
  return { mountReady, rootsReady, jobState: service.state, jobOwned: service.owned, jobPid: service.pid, listenerPids: pids, healthy, unhealthyMs, rootObservationChanged, rootProbeTransient, rootProbeWithinGrace };
}

function rootObservationSignature(rootData) {
  if (!rootData || !Array.isArray(rootData.roots)) return null;
  return crypto.createHash("sha256").update(JSON.stringify(rootData.roots.map(root => ({
    alias: root.alias,
    kind: root.kind,
    device: root.device,
    inode: root.inode,
    filesystem_mount: root.filesystem_mount || null,
  }))), "utf8").digest("hex");
}

function timestamp() { return new Date().toISOString(); }
let lastLoggedAction = "";
let lastLogAt = 0;
let currentChild = null;
let stopping = false;

function logState(action, detail = "") {
  const now = Date.now();
  if (action !== lastLoggedAction || now - lastLogAt >= 300_000) {
    process.stdout.write(`${timestamp()} action=${action}${detail ? ` detail=${detail}` : ""}\n`);
    lastLoggedAction = action;
    lastLogAt = now;
  }
}

function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function runStart(reason, repositoryMappings) {
  process.stdout.write(`${timestamp()} start_attempt reason=${reason} label=${SERVER_LABEL} repository_count=${repositoryMappings.length}\n`);
  const env = {
    ...process.env,
    MCP_ROOTS_FILE: CONFIG_PATH,
    MCP_PROJECT_TARGETS_FILE: SIDECAR_PATH,
    PLANLOOP_8787_ROOTS_CONFIG: CONFIG_PATH,
    PLANLOOP_MCP_LOCAL_START_TUNNEL: "false",
  };
  const exit = await new Promise(resolve => {
    const child = spawn("/bin/bash", [START_SCRIPT], { env, stdio: "inherit" });
    currentChild = child;
    child.once("error", error => resolve({ code: 127, signal: "", error: error.message }));
    child.once("close", (code, signal) => resolve({ code: code === null ? 128 : code, signal: signal || "", error: "" }));
  });
  currentChild = null;
  process.stdout.write(`${timestamp()} start_attempt_exit code=${exit.code}${exit.signal ? ` signal=${exit.signal}` : ""}${exit.error ? ` error=${exit.error}` : ""}\n`);
  return exit.code;
}

process.on("SIGTERM", () => { stopping = true; if (currentChild && !currentChild.killed) currentChild.kill("SIGTERM"); });
process.on("SIGINT", () => { stopping = true; if (currentChild && !currentChild.killed) currentChild.kill("SIGINT"); });

export async function checkOnce() {
  const mount = mountSignature();
  const rootResult = mount ? inspectRoots() : { ready: false, reason: "ROOT_GATE=WAIT reason=SMB_NOT_MOUNTED" };
  const mappings = rootResult.data?.repository_mappings || [];
  const service = launchdService(mappings);
  const pids = listenerPids();
  const healthy = healthCheck();
  const action = decideAction(stateSnapshot(Boolean(mount), rootResult.ready, service, pids, healthy, 0));
  process.stdout.write(`CHECK_ONCE action=${action} mount=${mount ? "READY" : "NOT_READY"} roots=${rootResult.reason} server=${service.state} pid=${service.pid || "none"} health=${healthy ? "200" : "not_ready"} listener_pids=${pids === null ? "unknown" : pids.join(",")}\n`);
  return action;
}

async function supervise() {
  let cachedMount = null;
  let cachedConfig = null;
  let cachedSidecar = null;
  let rootCheck = { ready: false, reason: "NOT_CHECKED", data: undefined };
  let rootCheckedAt = 0;
  let lastValidRootContext = null;
  let transientRootProbeSince = null;
  let observedPid = null;
  let unhealthySince = null;
  let lastServedRootObservation = null;
  let rootObservationRestartPending = null;
  let retryDelay = 5_000;
  process.stdout.write(`${timestamp()} supervisor_started label=${SERVER_LABEL} run_at_load=true keepalive=successful_exit_false\n`);

  while (!stopping) {
    try {
      const now = Date.now();
      const mount = mountSignature();
      const configSig = fileSignature(CONFIG_PATH);
      const sidecarSig = fileSignature(SIDECAR_PATH);
      if (!mount) {
        lastValidRootContext = null;
        transientRootProbeSince = null;
      }
      const sameAsLastValidRootContext = sameRootContext(lastValidRootContext, { mount, configSig, sidecarSig });
      const retryMs = rootCheck.ready ? ROOT_RECHECK_READY_MS
        : rootCheck.transient && sameAsLastValidRootContext ? ROOT_RECHECK_TRANSIENT_MS
          : ROOT_RECHECK_BLOCKED_MS;
      const shouldCheckRoots = Boolean(mount) &&
        (mount !== cachedMount || configSig !== cachedConfig || sidecarSig !== cachedSidecar || now - rootCheckedAt >= retryMs);

      if (!mount) rootCheck = { ready: false, transient: false, reason: "ROOT_GATE=WAIT reason=SMB_NOT_MOUNTED", data: undefined };
      else if (shouldCheckRoots) {
        rootCheck = inspectRoots();
        cachedMount = mount;
        cachedConfig = configSig;
        cachedSidecar = sidecarSig;
        rootCheckedAt = now;
        if (rootCheck.ready) {
          lastValidRootContext = { mount, configSig, sidecarSig, data: rootCheck.data };
          transientRootProbeSince = null;
        } else if (!rootCheck.transient || !sameAsLastValidRootContext) {
          if (!rootCheck.transient) lastValidRootContext = null;
          transientRootProbeSince = null;
        } else if (transientRootProbeSince === null) {
          transientRootProbeSince = now;
        }
      }

      const rootProbeEligible = Boolean(rootCheck.transient && sameAsLastValidRootContext && transientRootProbeSince !== null);
      const rootProbeWithinGrace = rootProbeEligible && now - transientRootProbeSince < ROOT_TRANSIENT_PROBE_GRACE_MS;
      const mappings = rootCheck.ready
        ? rootCheck.data?.repository_mappings || []
        : rootProbeEligible
          ? lastValidRootContext?.data?.repository_mappings || []
          : rootCheck.data?.repository_mappings || [];
      const service = launchdService(mappings);
      const pids = listenerPids();
      const healthy = healthCheck();
      const currentRootObservation = rootCheck.ready ? rootObservationSignature(rootCheck.data) : null;
      const pendingObservationMatches = Boolean(rootObservationRestartPending && currentRootObservation === rootObservationRestartPending.signature);
      const pendingRestartObserved = pendingObservationMatches && service.pid !== rootObservationRestartPending.pidBefore;
      const pendingRestartRetryDue = pendingObservationMatches && !pendingRestartObserved &&
        now - rootObservationRestartPending.attemptedAt >= ROOT_OBSERVATION_RESTART_RETRY_MS;
      const rootObservationChanged = Boolean(currentRootObservation && lastServedRootObservation && currentRootObservation !== lastServedRootObservation &&
        (!pendingObservationMatches || pendingRestartRetryDue));
      if (service.state === "active") {
        if (service.pid !== observedPid) { observedPid = service.pid; unhealthySince = now; }
        if (healthy && pids && pids.length === 1 && pids.includes(String(service.pid))) unhealthySince = null;
        else if (unhealthySince === null) unhealthySince = now;
      } else { observedPid = null; unhealthySince = null; }

      const unhealthyMs = unhealthySince === null ? 0 : now - unhealthySince;
      const action = decideAction(stateSnapshot(Boolean(mount), rootCheck.ready, service, pids, healthy, unhealthyMs, rootObservationChanged, rootProbeEligible, rootProbeWithinGrace));
      logState(action, action.includes("ROOT_IDENTITY") || action === "WAIT_FOR_TRANSIENT_ROOT_PROBE" ? rootCheck.reason : "");

      if (action === "STOP_OWNED_SERVER_FOR_MISSING_SMB" || action === "STOP_OWNED_SERVER_FOR_ROOT_IDENTITY") {
        const stop = run("launchctl", ["remove", SERVER_LABEL], 5_000);
        const listenerAfterStop = listenerPids();
        process.stdout.write(`${timestamp()} root_gate_fail_closed reason=${action} launchctl_remove=${stop.status === 0 ? "OK" : "FAILED"} listeners=${listenerAfterStop === null ? "unknown" : listenerAfterStop.join(",")}\n`);
        observedPid = null;
        unhealthySince = null;
        await wait(WAIT_POLL_MS);
      } else if (action === "HEALTHY") {
        if (currentRootObservation && (!pendingObservationMatches || pendingRestartObserved)) {
          lastServedRootObservation = currentRootObservation;
          rootObservationRestartPending = null;
        }
        retryDelay = 5_000;
        await wait(HEALTHY_POLL_MS);
      } else if (action === "WAIT_FOR_TRANSIENT_ROOT_PROBE") {
        await wait(1_000);
      } else if (action === "START_SERVER" || action === "RESTART_OWNED_SERVER" || action === "RESTART_OWNED_SERVER_AFTER_ROOT_OBSERVATION_CHANGE") {
        const reason = action === "START_SERVER" ? "launchd_recovery"
          : action === "RESTART_OWNED_SERVER_AFTER_ROOT_OBSERVATION_CHANGE" ? "validated_root_observation_change"
            : "unhealthy_owned_service";
        if (action === "RESTART_OWNED_SERVER_AFTER_ROOT_OBSERVATION_CHANGE") {
          rootObservationRestartPending = { signature: currentRootObservation, pidBefore: service.pid, attemptedAt: now };
        }
        const code = await runStart(reason, mappings);
        if (stopping) break;
        if (action === "RESTART_OWNED_SERVER_AFTER_ROOT_OBSERVATION_CHANGE" && code !== 0) rootObservationRestartPending = null;
        retryDelay = code === 0 ? 5_000 : Math.min(30_000, Math.max(5_000, retryDelay * 2));
        observedPid = null;
        unhealthySince = Date.now();
        await wait(retryDelay);
      } else if (action === "WAIT_FOR_STARTUP_GRACE") await wait(STARTUP_POLL_MS);
      else if (action === "WAIT_FOR_PORT_CONFLICT" || action === "WAIT_FOR_UNEXPECTED_SERVER_JOB") await wait(COLLISION_POLL_MS);
      else await wait(WAIT_POLL_MS);
    } catch (error) {
      logState("SUPERVISOR_EXCEPTION", error && error.name ? error.name : "UNKNOWN");
      await wait(COLLISION_POLL_MS);
    }
  }
  process.stdout.write(`${timestamp()} supervisor_stopped\n`);
}

const invokedDirectly = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (invokedDirectly) {
  if (process.argv[2] === "--self-test") selfTest();
  else if (process.argv[2] === "--check-once") await checkOnce();
  else await supervise();
}
