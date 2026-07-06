import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runDecisionNormalizeCli } from "../src/orchestrator/decisionNormalizeCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-decision-normalize-"));

  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function createRunDir(
  tempDir: string,
  summary: Record<string, unknown>,
  runId = "20260707T123456Z-deadbeef",
) {
  const runDir = path.join(tempDir, ".orchestrator", "runs", runId);
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(
    path.join(runDir, "codex-plan-review-summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
    "utf8",
  );
  return { runId, runDir };
}

function baseSummary(runId: string) {
  return {
    run_id: runId,
    run_dir: `.orchestrator/runs/${runId}`,
    review_request: `.orchestrator/runs/${runId}/codex-plan-review-request.md`,
    review_result_artifact: `.orchestrator/runs/${runId}/codex-plan-review-result.md`,
    review_summary_artifact: `.orchestrator/runs/${runId}/codex-plan-review-summary.json`,
    imported_from: "codex-review.md",
    review_result: "PASS_WITH_NOTES",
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

test("runDecisionNormalizeCli creates a decision artifact and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const { runDir } = await createRunDir(tempDir, baseSummary(runId), runId);
      const capture = createIoCapture();

      const exitCode = await runDecisionNormalizeCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        normalize_result: "PASS",
        run_id: runId,
        run_dir: `.orchestrator/runs/${runId}`,
        review_summary: `.orchestrator/runs/${runId}/codex-plan-review-summary.json`,
        decision_artifact: `.orchestrator/runs/${runId}/codex-plan-review-decision.json`,
        review_result: "PASS_WITH_NOTES",
        decision_outcome: "PROCEED",
        safe_to_proceed: true,
        recommended_next_gate: "PLANLOOP_IMPLEMENTATION_GATE",
      });

      const decision = JSON.parse(
        await fs.readFile(path.join(runDir, "codex-plan-review-decision.json"), "utf8"),
      );
      assert.equal(decision.decision_artifact_version, 1);
      assert.equal(decision.decision_source, "CODEX_PLAN_REVIEW_SUMMARY");
      assert.equal(decision.run_id, runId);
      assert.equal(decision.review_result, "PASS_WITH_NOTES");
      assert.equal(decision.decision_outcome, "PROCEED");
      assert.equal(decision.safe_to_proceed, true);
      assert.equal(decision.recommended_next_gate, "PLANLOOP_IMPLEMENTATION_GATE");
      assert.equal(decision.review_transport, "GPT_MAC_APP_MANUAL_PASTE");
      assert.equal(decision.codex_invocation, "MANUAL_EXTERNAL_CHAT");
      assert.equal(decision.human_decision_required, true);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runDecisionNormalizeCli maps PASS_WITH_NOTES + safe=false to HOLD", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const summary = {
        ...baseSummary(runId),
        safe_to_proceed: false,
        recommended_next_gate: null,
      };
      const { runDir } = await createRunDir(tempDir, summary, runId);
      const capture = createIoCapture();

      const exitCode = await runDecisionNormalizeCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.decision_outcome, "HOLD");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runDecisionNormalizeCli maps BLOCKED to BLOCKED", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const summary = {
        ...baseSummary(runId),
        review_result: "BLOCKED",
        safe_to_proceed: false,
        recommended_next_gate: null,
      };
      const { runDir } = await createRunDir(tempDir, summary, runId);
      const capture = createIoCapture();

      const exitCode = await runDecisionNormalizeCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.decision_outcome, "BLOCKED");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runDecisionNormalizeCli maps NEEDS_REVISION to REVISE", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const summary = {
        ...baseSummary(runId),
        review_result: "NEEDS_REVISION",
        safe_to_proceed: false,
        recommended_next_gate: null,
      };
      const { runDir } = await createRunDir(tempDir, summary, runId);
      const capture = createIoCapture();

      const exitCode = await runDecisionNormalizeCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.decision_outcome, "REVISE");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runDecisionNormalizeCli maps REJECTED to REJECT", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const summary = {
        ...baseSummary(runId),
        review_result: "REJECTED",
        safe_to_proceed: false,
        recommended_next_gate: null,
      };
      const { runDir } = await createRunDir(tempDir, summary, runId);
      const capture = createIoCapture();

      const exitCode = await runDecisionNormalizeCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.decision_outcome, "REJECT");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runDecisionNormalizeCli fails when --run is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runDecisionNormalizeCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --run/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runDecisionNormalizeCli fails when the run directory does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runDecisionNormalizeCli(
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

test("runDecisionNormalizeCli fails when review summary is missing", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runDir = path.join(tempDir, ".orchestrator", "runs", "20260707T123456Z-deadbeef");
      await fs.mkdir(runDir, { recursive: true });
      const capture = createIoCapture();

      const exitCode = await runDecisionNormalizeCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required artifact:/);
      assert.match(capture.stderr.join(""), /codex-plan-review-summary\.json/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runDecisionNormalizeCli fails when review summary JSON is invalid", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runDir = path.join(tempDir, ".orchestrator", "runs", "20260707T123456Z-deadbeef");
      await fs.mkdir(runDir, { recursive: true });
      await fs.writeFile(path.join(runDir, "codex-plan-review-summary.json"), "{not-json}\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runDecisionNormalizeCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Invalid review summary JSON/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runDecisionNormalizeCli fails when safe_to_proceed true lacks next gate", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const summary = {
        ...baseSummary(runId),
        recommended_next_gate: null,
      };
      const { runDir } = await createRunDir(tempDir, summary, runId);
      const capture = createIoCapture();

      const exitCode = await runDecisionNormalizeCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /recommended_next_gate is required/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runDecisionNormalizeCli fails on inconsistent BLOCKED + safe_to_proceed=true", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const runId = "20260707T123456Z-deadbeef";
      const summary = {
        ...baseSummary(runId),
        review_result: "BLOCKED",
      };
      const { runDir } = await createRunDir(tempDir, summary, runId);
      const capture = createIoCapture();

      const exitCode = await runDecisionNormalizeCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /BLOCKED cannot set safe_to_proceed=true/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
