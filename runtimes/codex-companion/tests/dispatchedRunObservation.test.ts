import assert from "node:assert/strict";
import test from "node:test";
import { readFailedToolAttempts } from "../src/dispatchedRunObservation.js";

const worktreePath = "/private/tmp/planloop-dispatched-worktree";
const threadId = "11111111-1111-4111-8111-111111111111";
const turnId = "22222222-2222-4222-8222-222222222222";
const toolFailure = "failed to spawn code-mode host /private/tmp/fixture/codex-code-mode-host: No such file or directory (os error 2)";

function rollout(result = toolFailure, extraEvent: Record<string, unknown> | null = null) {
  return Buffer.from([
    { type: "session_meta", payload: { id: threadId, cwd: worktreePath, cli_version: "0.157.1" } },
    { type: "event_msg", payload: { type: "task_started", turn_id: turnId } },
    { type: "world_state", payload: { full: true, state: { model: "fixture" } } },
    { type: "turn_context", payload: { turn_id: turnId } },
    { type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "call-1" } },
    { type: "token_usage_record", payload: { thread_id: threadId, turn_id: turnId, usage: { total_tokens: 120 } } },
    { type: "response_item", payload: { type: "custom_tool_call_output", call_id: "call-1", output: result } },
    ...(extraEvent ? [{ type: "event_msg", payload: extraEvent }] : []),
    { type: "event_msg", payload: { type: "task_complete", turn_id: turnId } },
  ].map(row => JSON.stringify(row)).join("\n"));
}

test("accepts the saved turn's configuration and usage records with a code-mode startup failure", () => {
  assert.equal(readFailedToolAttempts(rollout(), worktreePath, threadId, turnId), 1);
});

test("rejects a started command or an unverified tool outcome", () => {
  assert.throws(
    () => readFailedToolAttempts(rollout(toolFailure, { type: "exec_command_begin", turn_id: turnId }), worktreePath, threadId, turnId),
    /COMPANION_DISPATCHED_RUN_ROLLOUT_ACTION_UNPROVEN/u,
  );
  assert.throws(
    () => readFailedToolAttempts(rollout("process exited with status 0"), worktreePath, threadId, turnId),
    /COMPANION_DISPATCHED_RUN_ROLLOUT_ACTION_UNPROVEN/u,
  );
});

test("binds the saved rollout to the same thread, turn and worktree", () => {
  assert.throws(() => readFailedToolAttempts(rollout(), worktreePath + "-other", threadId, turnId), /ROLLOUT_SESSION_MISMATCH/u);
  assert.throws(() => readFailedToolAttempts(rollout(), worktreePath, threadId, "different-turn"), /ROLLOUT_TURN_MISMATCH/u);
});
