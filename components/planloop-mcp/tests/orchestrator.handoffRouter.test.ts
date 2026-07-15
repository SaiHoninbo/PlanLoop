import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runHandoffRouterCli } from "../src/orchestrator/handoffRouterCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-handoff-router-"));

  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function createRunDir(
  tempDir: string,
  decision: Record<string, unknown>,
  runId = "20260707T123456Z-deadbeef",
) {
  const runDir = path.join(tempDir, ".orchestrator", "runs", runId);
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(
    path.join(runDir, "codex-plan-review-decision.json"),
    `${JSON.stringify(decision, null, 2)}\n`,
    "utf8",
  );
  return { runId, runDir };
}

function baseDecision(runId: string) {
  return {
    decision_artifact_version: 1,
    decision_source: "CODEX_PLAN_REVIEW_SUMMARY",
    run_id: runId,
    run_dir: `.orchestrator/runs/${runId}`,
    review_summary: `.orchestrator/runs/${runId}/codex-plan-review-summary.json`,
    review_result_artifact: `.orchestrator/runs/${runId}/codex-plan-review-result.md`,
    review_result: "PASS_WITH_NOTES",
    decision_outcome: "PROCEED",
    safe_to_proceed: true,
    recommended_next_gate: "PLANLOOP_IMPLEMENTATION_GATE",
    review_transport: "GPT_MAC_APP_MANUAL_PASTE",
    codex_invocation: "MANUAL_EXTERNAL_CHAT",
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

test("runHandoffRouterCli creates handoff artifact and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(tempDir, baseDecision(runId), runId);
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        route_result: "PASS",
        run_id: runId,
        run_dir: `.orchestrator/runs/${runId}`,
        decision_artifact: `.orchestrator/runs/${runId}/codex-plan-review-decision.json`,
        handoff_artifact: `.orchestrator/runs/${runId}/codex-plan-review-handoff.json`,
        decision_outcome: "PROCEED",
        route_type: "EXECUTION_HANDOFF",
        recommended_next_gate: "PLANLOOP_IMPLEMENTATION_GATE",
      });

      const handoff = JSON.parse(
        await fs.readFile(path.join(runDir, "codex-plan-review-handoff.json"), "utf8"),
      );
      assert.equal(handoff.handoff_artifact_version, 1);
      assert.equal(handoff.handoff_source, "CODEX_PLAN_REVIEW_DECISION");
      assert.equal(handoff.created_by, "PLANLOOP_DECISION_HANDOFF_ROUTER_MVP");
      assert.equal(handoff.run_id, runId);
      assert.equal(handoff.route_type, "EXECUTION_HANDOFF");
      assert.equal(
        handoff.route_reason,
        "Decision outcome PROCEED maps to EXECUTION_HANDOFF",
      );
      assert.equal(handoff.safe_to_proceed, true);
      assert.equal(handoff.recommended_next_gate, "PLANLOOP_IMPLEMENTATION_GATE");
      assert.equal(handoff.human_decision_required, true);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli maps HOLD to HOLD_PATH", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseDecision(runId),
          decision_outcome: "HOLD",
          safe_to_proceed: false,
          recommended_next_gate: null,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.route_type, "HOLD_PATH");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli maps BLOCKED to BLOCKED_PATH", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseDecision(runId),
          decision_outcome: "BLOCKED",
          safe_to_proceed: false,
          recommended_next_gate: null,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.route_type, "BLOCKED_PATH");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli maps REVISE to REVISION_PATH", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseDecision(runId),
          decision_outcome: "REVISE",
          safe_to_proceed: false,
          recommended_next_gate: null,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.route_type, "REVISION_PATH");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli maps REJECT to REJECTED_PATH", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseDecision(runId),
          decision_outcome: "REJECT",
          safe_to_proceed: false,
          recommended_next_gate: null,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.route_type, "REJECTED_PATH");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli fails when --run is missing", async () => {
  const capture = createIoCapture();
  const exitCode = await runHandoffRouterCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --run/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runHandoffRouterCli fails when run directory does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runHandoffRouterCli(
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

test("runHandoffRouterCli fails when decision artifact is missing", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runDir = path.join(tempDir, ".orchestrator", "runs", "20260707T123456Z-deadbeef");
      await fs.mkdir(runDir, { recursive: true });
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required artifact:/);
      assert.match(capture.stderr.join(""), /codex-plan-review-decision\.json/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli fails when decision artifact JSON is invalid", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runDir = path.join(tempDir, ".orchestrator", "runs", "20260707T123456Z-deadbeef");
      await fs.mkdir(runDir, { recursive: true });
      await fs.writeFile(path.join(runDir, "codex-plan-review-decision.json"), "{bad-json}\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Invalid decision artifact JSON/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli fails on unsupported decision_outcome", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseDecision(runId),
          decision_outcome: "SURPRISE",
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /unsupported decision_outcome/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli fails on PROCEED + safe_to_proceed=false", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseDecision(runId),
          safe_to_proceed: false,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /PROCEED requires safe_to_proceed=true/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli fails on PROCEED + recommended_next_gate=null", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseDecision(runId),
          recommended_next_gate: null,
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /PROCEED requires recommended_next_gate/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli fails on BLOCKED + safe_to_proceed=true", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(
        tempDir,
        {
          ...baseDecision(runId),
          decision_outcome: "BLOCKED",
        },
        runId,
      );
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /BLOCKED requires safe_to_proceed=false/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runHandoffRouterCli fails closed when handoff artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(tempDir, baseDecision(runId), runId);
      await fs.writeFile(path.join(runDir, "codex-plan-review-handoff.json"), "{}\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runHandoffRouterCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Handoff artifact already exists:/);
      assert.match(capture.stderr.join(""), /codex-plan-review-handoff\.json/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
