import test from "node:test";
import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createOrchestratorRunArtifacts } from "../src/orchestrator/runArtifacts.js";
import { createCodexPlanReviewRequest } from "../src/orchestrator/reviewRequest.js";
import { importCodexPlanReview } from "../src/orchestrator/reviewImport.js";
import { normalizeCodexPlanReviewDecision } from "../src/orchestrator/decisionNormalize.js";
import { routeDecisionToHandoff } from "../src/orchestrator/handoffRouter.js";
import { consumeHandoffToDownstreamArtifact } from "../src/orchestrator/handoffConsumer.js";
import { runReviewPackExportCli } from "../src/orchestrator/reviewPackExportCli.js";

const execFile = promisify(execFileCallback);

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-review-pack-export-"));

  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function initGitRepo(tempDir: string): Promise<void> {
  await execFile("git", ["init", "-b", "main"], { cwd: tempDir });
  await execFile("git", ["config", "user.name", "Codex Test"], { cwd: tempDir });
  await execFile("git", ["config", "user.email", "codex@example.com"], { cwd: tempDir });
  await fs.writeFile(path.join(tempDir, "README.md"), "# temp\n", "utf8");
  await execFile("git", ["add", "README.md"], { cwd: tempDir });
  await execFile("git", ["commit", "-m", "init"], { cwd: tempDir });
}

async function createCompletedRun(tempDir: string, runId = "20260707T123456Z-deadbeef") {
  const [timestampPart, randomHex] = runId.split("-");
  if (!timestampPart || !randomHex) {
    throw new Error(`Invalid test run id: ${runId}`);
  }

  const runArtifacts = await createOrchestratorRunArtifacts({
    baseDir: path.join(tempDir, ".orchestrator", "runs"),
    now: () => new Date(`${timestampPart.slice(0, 4)}-${timestampPart.slice(4, 6)}-${timestampPart.slice(6, 8)}T${timestampPart.slice(9, 11)}:${timestampPart.slice(11, 13)}:${timestampPart.slice(13, 15)}.000Z`),
    randomHex: () => randomHex,
    requestMarkdown: "# Request\n\nShip a bounded review-pack export MVP.\n",
    repoContextPackMarkdown: "# Repo Context\n\nCurrent orchestrator chain exists.\n",
    planDraftMarkdown: "# Plan Draft\n\n1. Export repo truth.\n2. Export reviewer bundle.\n",
  });

  const runDir = runArtifacts.runDir;
  await createCodexPlanReviewRequest({ runDir });

  const reviewPath = path.join(tempDir, "codex-review.md");
  await fs.writeFile(
    reviewPath,
    "# Codex Review\n\nPASS. Proceed with bounded reviewer bundle export.\n",
    "utf8",
  );

  await importCodexPlanReview({
    runDir,
    reviewPath,
    reviewResult: "PASS",
    safeToProceed: true,
    recommendedNextGate: "PLANLOOP_REVIEW_PACK_EXPORT_MVP_GATE",
  });
  await normalizeCodexPlanReviewDecision({ runDir });
  await routeDecisionToHandoff({ runDir });
  await consumeHandoffToDownstreamArtifact({ runDir });

  const finalReportPath = path.join(tempDir, "closure.md");
  await fs.writeFile(
    finalReportPath,
    [
      "result: PASS",
      "formal_state: REVIEW_PACK_EXPORT_MVP_CLOSED_REMOTE_ALIGNED",
      "changed_files:",
      "  - src/orchestrator/reviewPackExport.ts",
      "  - src/orchestrator/reviewPackExportCli.ts",
      "verification:",
      "  git_diff_check: PASS",
      "  npm_test: PASS",
      "",
    ].join("\n"),
    "utf8",
  );

  return { runId, runDir, finalReportPath };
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

test("runReviewPackExportCli creates a reviewer bundle and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    await initGitRepo(tempDir);
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runId, runDir, finalReportPath } = await createCompletedRun(tempDir);
      const capture = createIoCapture();

      const originalExecutionPrep = await fs.readFile(
        path.join(runDir, "execution-prep-handoff.md"),
        "utf8",
      );

      const exitCode = await runReviewPackExportCli(
        ["--root", tempDir, "--run", path.relative(tempDir, runDir), "--final-report", path.relative(tempDir, finalReportPath)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.result, "PASS");
      assert.equal(payload.run_id, runId);
      assert.equal(payload.run_dir, `.orchestrator/runs/${runId}`);
      assert.equal(payload.output_dir, `.orchestrator/review-packs/${runId}`);

      const outputDir = path.join(tempDir, ".orchestrator", "review-packs", runId);
      const repoTruth = await fs.readFile(path.join(outputDir, "repo-truth.md"), "utf8");
      assert.match(repoTruth, /# Repo Truth/);
      assert.match(repoTruth, /branch: main/);
      assert.match(repoTruth, /head:/);
      assert.match(repoTruth, /origin_main: UNAVAILABLE/);

      const gateSummary = await fs.readFile(path.join(outputDir, "gate-summary.md"), "utf8");
      assert.match(gateSummary, /# Gate Summary/);
      assert.match(gateSummary, /PLANLOOP_REVIEW_PACK_EXPORT_MVP_GATE/);
      assert.match(gateSummary, /EXECUTION_HANDOFF/);

      const verification = await fs.readFile(path.join(outputDir, "verification.md"), "utf8");
      assert.match(verification, /# Verification/);
      assert.match(verification, /artifact_presence/);
      assert.match(verification, /execution_boundary/);

      const changedFiles = await fs.readFile(path.join(outputDir, "changed-files.md"), "utf8");
      assert.match(changedFiles, /src\/orchestrator\/reviewPackExport\.ts/);
      assert.match(changedFiles, /src\/orchestrator\/reviewPackExportCli\.ts/);
      assert.match(changedFiles, /git_diff_check/);
      assert.match(changedFiles, /npm_test/);

      const handoffSnapshot = await fs.readFile(path.join(outputDir, "handoff-snapshot.md"), "utf8");
      assert.match(handoffSnapshot, /# Handoff Snapshot/);
      assert.match(handoffSnapshot, /This artifact is an execution-prep handoff only\./);
      assert.match(handoffSnapshot, /It does not authorize execution\./);

      const finalReportReference = await fs.readFile(
        path.join(outputDir, "final-report-reference.md"),
        "utf8",
      );
      assert.match(finalReportReference, /REVIEW_PACK_EXPORT_MVP_CLOSED_REMOTE_ALIGNED/);
      assert.match(finalReportReference, /A final report remains evidence only\./);

      const manifest = JSON.parse(
        await fs.readFile(path.join(outputDir, "review-pack-manifest.json"), "utf8"),
      );
      assert.equal(manifest.review_pack_version, 1);
      assert.equal(manifest.run_id, runId);
      assert.equal(
        manifest.source_artifacts.execution_prep_handoff,
        `.orchestrator/runs/${runId}/execution-prep-handoff.md`,
      );

      assert.equal(
        await fs.readFile(path.join(runDir, "execution-prep-handoff.md"), "utf8"),
        originalExecutionPrep,
      );
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewPackExportCli supports explicit output path and no final report", async () => {
  await withTempDir(async tempDir => {
    await initGitRepo(tempDir);
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createCompletedRun(tempDir, "20260707T123456Z-beadfeed");
      const capture = createIoCapture();

      const exitCode = await runReviewPackExportCli(
        ["--root", tempDir, "--run", path.relative(tempDir, runDir), "--output", "artifacts/review-pack"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.output_dir, "artifacts/review-pack");

      const changedFiles = await fs.readFile(
        path.join(tempDir, "artifacts", "review-pack", "changed-files.md"),
        "utf8",
      );
      assert.match(changedFiles, /No final report was supplied/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewPackExportCli fails when --run is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runReviewPackExportCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --root/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runReviewPackExportCli fails when run directory does not exist", async () => {
  await withTempDir(async tempDir => {
    await initGitRepo(tempDir);
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runReviewPackExportCli(
        ["--root", tempDir, "--run", ".orchestrator/runs/missing"],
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

test("runReviewPackExportCli fails closed when output directory already exists", async () => {
  await withTempDir(async tempDir => {
    await initGitRepo(tempDir);
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir, runId } = await createCompletedRun(tempDir, "20260707T123456Z-cafefeed");
      await fs.mkdir(path.join(tempDir, ".orchestrator", "review-packs", runId), { recursive: true });
      const capture = createIoCapture();

      const exitCode = await runReviewPackExportCli(
        ["--root", tempDir, "--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /output directory already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewPackExportCli fails when final report path does not exist", async () => {
  await withTempDir(async tempDir => {
    await initGitRepo(tempDir);
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createCompletedRun(tempDir, "20260707T123456Z-facefeed");
      const capture = createIoCapture();

      const exitCode = await runReviewPackExportCli(
        ["--root", tempDir, "--run", path.relative(tempDir, runDir), "--final-report", "missing.md"],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Final report markdown does not exist/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
