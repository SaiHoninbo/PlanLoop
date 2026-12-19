import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const execFile = promisify(execFileCallback);
const helperPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/autostart-8787/launch-agent-transaction.sh");

async function runTransactionFixture(options: {
  priorPlist?: boolean;
  priorLoaded?: boolean;
  failCandidateBootstrap?: boolean;
  failPriorBootstrap?: boolean;
  rollbackAfterSuccess?: boolean;
} = {}): Promise<{ trace: string; active: string; plist: string | null; rollbackResult: string }> {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-server-only-transaction-"));
  const serverPlist = path.join(tempRoot, "server.plist");
  const candidatePlist = `${serverPlist}.candidate`;
  const activeStateFile = path.join(tempRoot, "active-service.txt");
  const traceFile = path.join(tempRoot, "launchctl.log");
  const transactionDir = path.join(tempRoot, "transaction");
  const shell = `
set -euo pipefail
source "$1"
DOMAIN="gui/501"
SERVER_LABEL="tech.test.supervisor"
PREVIOUS_SERVER_JOB_LABEL="tech.test.supervisor.previous"
NEXT_SERVER_JOB_LABEL="tech.test.supervisor.next"
SERVER_PLIST="$2"
CANDIDATE_PLIST="$3"
ACTIVE_STATE_FILE="$4"
TRACE_FILE="$5"
TRANSACTION_DIR="$6"
FAIL_CANDIDATE_BOOTSTRAP="$7"
FAIL_PRIOR_BOOTSTRAP="$8"
ROLLBACK_AFTER_SUCCESS="$9"
launchctl() {
  printf '%s\\n' "$*" >> "$TRACE_FILE"
  case "$1" in
    print)
      [[ -s "$ACTIVE_STATE_FILE" ]]
      ;;
    bootout)
      [[ "$2" == "$DOMAIN/$SERVER_LABEL" ]] || return 90
      : > "$ACTIVE_STATE_FILE"
      ;;
    remove)
      [[ "$2" == "$PREVIOUS_SERVER_JOB_LABEL" || "$2" == "$NEXT_SERVER_JOB_LABEL" ]] || return 91
      ;;
    bootstrap)
      [[ "$2" == "$DOMAIN" ]] || return 92
      if [[ "$FAIL_CANDIDATE_BOOTSTRAP" == "1" && "$(cat "$3")" == "candidate-supervisor-plist" ]]; then return 1; fi
      if [[ "$FAIL_PRIOR_BOOTSTRAP" == "1" && "$(cat "$3")" == "prior-supervisor-plist" ]]; then return 1; fi
      printf '%s' "$3" > "$ACTIVE_STATE_FILE"
      ;;
    *) return 93 ;;
  esac
}
launchctl_service_matches_plist() {
  [[ -s "$ACTIVE_STATE_FILE" && "$(cat "$ACTIVE_STATE_FILE")" == "$2" ]]
}
launchctl_bootstrap_verified() {
  LAUNCH_AGENT_BOOTSTRAP_ERROR_DETAIL=""
  if ! launchctl bootstrap "$1" "$2"; then
    LAUNCH_AGENT_BOOTSTRAP_ERROR_DETAIL="stubbed bootstrap failure"
    return 1
  fi
  launchctl_service_matches_plist "$1" "$2"
}
if launch_agent_server_install_transaction \\
  "$DOMAIN" "$SERVER_LABEL" "$PREVIOUS_SERVER_JOB_LABEL" "$NEXT_SERVER_JOB_LABEL" \\
  "$SERVER_PLIST" "$CANDIDATE_PLIST" "$TRANSACTION_DIR"; then
  [[ "$FAIL_CANDIDATE_BOOTSTRAP" != "1" ]]
  if [[ "$ROLLBACK_AFTER_SUCCESS" == "1" ]]; then
    launch_agent_server_rollback_transaction "$DOMAIN" "$SERVER_LABEL" "$SERVER_PLIST" "$TRANSACTION_DIR"
  fi
else
  [[ "$FAIL_CANDIDATE_BOOTSTRAP" == "1" ]]
fi
printf 'ACTIVE=%s\\n' "$(cat "$ACTIVE_STATE_FILE" 2>/dev/null || true)"
printf 'ROLLBACK=%s\\n' "$LAUNCH_AGENT_ROLLBACK_RESULT"
`;

  try {
    if (options.priorPlist) await fs.writeFile(serverPlist, "prior-supervisor-plist\n", "utf8");
    await fs.writeFile(candidatePlist, "candidate-supervisor-plist\n", "utf8");
    if (options.priorLoaded) await fs.writeFile(activeStateFile, serverPlist, "utf8");
    const { stdout } = await execFile("/bin/bash", [
      "-c", shell, "server-only-transaction-test", helperPath, serverPlist, candidatePlist,
      activeStateFile, traceFile, transactionDir,
      options.failCandidateBootstrap ? "1" : "0",
      options.failPriorBootstrap ? "1" : "0",
      options.rollbackAfterSuccess ? "1" : "0",
    ], { encoding: "utf8", timeout: 10_000, maxBuffer: 32 * 1024 });
    const trace = await fs.readFile(traceFile, "utf8");
    const active = (await fs.readFile(activeStateFile, "utf8").catch(() => "")).trim();
    const finalPlist = await fs.readFile(serverPlist, "utf8").catch(() => null);
    const rollbackResult = /^ROLLBACK=(.*)$/m.exec(stdout)?.[1] ?? "UNAVAILABLE";
    return { trace, active, plist: finalPlist, rollbackResult };
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

test("Supervisor-only transaction installs and rolls back without any Tunnel operations", async () => {
  const result = await runTransactionFixture({ priorPlist: true, priorLoaded: true, rollbackAfterSuccess: true });
  assert.equal(result.rollbackResult, "PASS", result.trace);
  assert.match(result.active, /server\.plist$/);
  assert.equal(result.plist, "prior-supervisor-plist\n");
  assert.equal(/tunnel/i.test(result.trace), false);
  assert.equal((result.trace.match(/bootout/g) ?? []).length, 2);
  assert.equal((result.trace.match(/bootstrap/g) ?? []).length, 2);
});

test("Supervisor bootstrap failure restores a loaded prior Supervisor only", async () => {
  const result = await runTransactionFixture({ priorPlist: true, priorLoaded: true, failCandidateBootstrap: true });
  assert.equal(result.rollbackResult, "PASS", result.trace);
  assert.match(result.active, /server\.plist$/);
  assert.equal(result.plist, "prior-supervisor-plist\n");
  assert.equal(/tunnel/i.test(result.trace), false);
});

test("Supervisor-only rollback preserves an initially unloaded absent agent", async () => {
  const result = await runTransactionFixture({ rollbackAfterSuccess: true });
  assert.equal(result.rollbackResult, "PASS");
  assert.equal(result.active, "");
  assert.equal(result.plist, null);
  assert.equal(/tunnel/i.test(result.trace), false);
});

test("Supervisor rollback failure preserves its transaction backup", async () => {
  const result = await runTransactionFixture({
    priorPlist: true,
    priorLoaded: true,
    failCandidateBootstrap: true,
    failPriorBootstrap: true,
  });
  assert.equal(result.rollbackResult, "FAIL");
  assert.equal(result.plist, "prior-supervisor-plist\n");
  assert.equal(result.active, "");
  assert.equal(/tunnel/i.test(result.trace), false);
});
