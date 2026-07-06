import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runHandoffConsumerCli } from "../src/orchestrator/handoffConsumerCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-handoff-consumer-"));

  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function createRunDir(
  tempDir: string,
  handoff: Record<string, unknown>,
  runId = "20260707T123456Z-deadbeef",
) {
  const runDir = path.join(tempDir, ".orchestrator", "runs", runId);
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(
    path.join(runDir, "codex-plan-review-handoff.json"),
    `${JSON.stringify(handoff, null, 2)}\n`,
    "utf8",
  );

  const upstreamArtifacts = [
    "request.md",
    "repo-context-pack.md",
    "plan-draft.md",
    "codex-plan-review-request.md",
    "codex-plan-review-result.md",
    "codex-plan-review-summary.json",
    "codex-plan-review-decision.json",
    "execution-handoff.md",
  ] as const;

  for (const artifact of upstreamArtifacts) {
    await fs.writeFile(path.join(runDir, artifact), `${artifact}\n`, "utf8");
  }

  return { runId, runDir };
}

function baseHandoff(runId: string) {
  return {
    handoff_artifact_version: 1,
    handoff_source: "CODEX_PLAN_REVIEW_DECISION",
    created_by: "PLANLOOP_DECISION_HANDOFF_ROUTER_MVP",
    run_id: runId,
    run_dir: `.orchestrator/runs/${runId}`,
    decision_artifact: `.orchestrator/runs/${runId}/codex-plan-review-decision.json`,
    review_result: "PASS_WITH_NOTES",
    decision_outcome: "PROCEED",
    route_type: "EXECUTION_HANDOFF",
    route_reason: "Decision outcome PROCEED maps to EXECUTION_HANDOFF",
    safe_to_proceed: true,
    recommended_next_gate: "PLANLOOP_IMPLEMENTATION_GATE",
    human_decision_required: true,
  };
}

function createIoCapture() {
  const stdout: string[] = [];
  const stderr: string[] = [];

  return {
    stdout,
    stderr,
    io: {
      stdout: (chunk: string) => {
        stdout.push(chunk);
      },
      stderr: (chunk: string) => {
        stderr.push(chunk);
      },
    },
  };
}

test("runHandoffConsumerCli creates execution-prep-handoff.md and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(tempDir, baseHandoff(runId), runId);
      const capture = createIoCapture();
      const upstreamExecutionHandoffBefore = await fs.readFile(
        path.join(runDir, "execution-handoff.md"),
        "utf8",
      );

      const exitCode = await runHandoffConsumerCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        consume_result: "PASS",
        run_id: runId,
        run_dir: `.orchestrator/runs/${runId}`,
        handoff_artifact: `.orchestrator/runs/${runId}/codex-plan-review-handoff.json`,
        downstream_artifact: `.orchestrator/runs/${runId}/execution-prep-handoff.md`,
        decision_outcome: "PROCEED",
        route_type: "EXECUTION_HANDOFF",
        recommended_next_gate: "PLANLOOP_IMPLEMENTATION_GATE",
      });

      const downstream = await fs.readFile(
        path.join(runDir, "execution-prep-handoff.md"),
        "utf8",
      );
      assert.match(downstream, /# Execution Prep Handoff/);
      assert.match(downstream, /## Source Handoff Snapshot/);
      assert.match(downstream, /handoff_source: CODEX_PLAN_REVIEW_DECISION/);
      assert.match(downstream, /source_created_by: PLANLOOP_DECISION_HANDOFF_ROUTER_MVP/);
      assert.match(downstream, /review_result: PASS_WITH_NOTES/);
      assert.match(downstream, /safe_to_proceed: true/);
      assert.match(downstream, /route_reason: Decision outcome PROCEED maps to EXECUTION_HANDOFF/);
      assert.match(downstream, /This artifact is an execution-prep handoff only\./);
      assert.match(downstream, /It does not authorize execution\./);
      assert.match(
        downstream,
        /Human approval and a separate execution gate are required before any file edits, commits, pushes, PRs, merges, deployments, or destructive operations\./,
      );

      assert.equal(
        await fs.readFile(path.join(runDir, "execution-handoff.md"), "utf8"),
        upstreamExecutionHandoffBefore,
      );
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffConsumerCli creates hold-path.md", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseHandoff(runId),
          decision_outcome: "HOLD",
          route_type: "HOLD_PATH",
          route_reason: "Decision outcome HOLD maps to HOLD_PATH",
          safe_to_proceed: false,
          recommended_next_gate: null,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffConsumerCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.downstream_artifact, `.orchestrator/runs/${runId}/hold-path.md`);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffConsumerCli creates blocked-path.md", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseHandoff(runId),
          decision_outcome: "BLOCKED",
          route_type: "BLOCKED_PATH",
          route_reason: "Decision outcome BLOCKED maps to BLOCKED_PATH",
          safe_to_proceed: false,
          recommended_next_gate: null,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffConsumerCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.downstream_artifact, `.orchestrator/runs/${runId}/blocked-path.md`);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffConsumerCli creates revision-request.md", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseHandoff(runId),
          decision_outcome: "REVISE",
          route_type: "REVISION_PATH",
          route_reason: "Decision outcome REVISE maps to REVISION_PATH",
          safe_to_proceed: false,
          recommended_next_gate: null,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffConsumerCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(
        payload.downstream_artifact,
        `.orchestrator/runs/${runId}/revision-request.md`,
      );
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffConsumerCli creates rejected-path.md", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseHandoff(runId),
          decision_outcome: "REJECT",
          route_type: "REJECTED_PATH",
          route_reason: "Decision outcome REJECT maps to REJECTED_PATH",
          safe_to_proceed: false,
          recommended_next_gate: null,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffConsumerCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.downstream_artifact, `.orchestrator/runs/${runId}/rejected-path.md`);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffConsumerCli fails when --run is missing", async () => {
  const capture = createIoCapture();
  const exitCode = await runHandoffConsumerCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --run/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runHandoffConsumerCli fails when run directory does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runHandoffConsumerCli(
        ["--run", ".orchestrator/runs/does-not-exist"],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Run directory does not exist/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffConsumerCli fails when handoff artifact is missing", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runDir = path.join(tempDir, ".orchestrator", "runs", "20260707T123456Z-deadbeef");
      await fs.mkdir(runDir, { recursive: true });
      const capture = createIoCapture();

      const exitCode = await runHandoffConsumerCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required artifact:/);
      assert.match(capture.stderr.join(""), /codex-plan-review-handoff\.json/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffConsumerCli fails when handoff artifact JSON is invalid", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runDir = path.join(tempDir, ".orchestrator", "runs", "20260707T123456Z-deadbeef");
      await fs.mkdir(runDir, { recursive: true });
      await fs.writeFile(path.join(runDir, "codex-plan-review-handoff.json"), "{bad-json}\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runHandoffConsumerCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Invalid handoff artifact JSON/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffConsumerCli fails on unsupported route_type", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseHandoff(runId),
          route_type: "SURPRISE_PATH",
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffConsumerCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /unsupported route_type/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffConsumerCli fails closed when downstream artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(tempDir, baseHandoff(runId), runId);
      await fs.writeFile(path.join(runDir, "execution-prep-handoff.md"), "existing\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runHandoffConsumerCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Downstream artifact already exists:/);
      assert.match(capture.stderr.join(""), /execution-prep-handoff\.md/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
