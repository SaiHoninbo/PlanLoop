import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTokenSavingsSummary } from "../src/orchestrator/tokenSavings.js";
import { runTokenSavingsCli } from "../src/orchestrator/tokenSavingsCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-token-savings-"));

  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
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

async function writeMarkdown(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, "utf8");
}

function buildCloseout(sectionBody: string): string {
  return [
    "# Final Report",
    "",
    "result: PASS",
    "",
    "## Token / Efficiency Evidence",
    sectionBody.trim(),
    "",
    "## Boundary",
    "final report remains evidence only",
    "",
  ].join("\n");
}

test("parses one markdown file with a valid Token / Efficiency Evidence section", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    await writeMarkdown(
      reportPath,
      buildCloseout(`
lane_type: docs_governance
actual_codex_total_tokens: 100
estimated_codex_only_tokens_expected: 320
estimated_saved_codex_tokens_expected: 220
codex_token_saving_ratio_expected: 0.6875
elapsed_minutes: 45
human_rework_rounds: 1
codex_rework_rounds: 0
blocked_count: 0
scope_drift_count: 0
validation_failure_count: 0
handoff_ready_first_pass: true
allowed_files_pass: true
remote_aligned_after_closeout: true
confidence: high
notes: bounded docs-only lane
      `),
    );

    const result = await createTokenSavingsSummary({ inputPath: reportPath });

    assert.equal(result.records.length, 1);
    assert.equal(result.records[0].includedInTokenSummary, true);
    assert.match(result.markdown, /files_scanned: 1/);
    assert.match(result.markdown, /records_with_token_efficiency_section: 1/);
  });
});

test("computes expected Codex-only tokens from actual tokens and expected multiplier", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    await writeMarkdown(
      reportPath,
      buildCloseout(`
lane_type: code_impl_small
actual_codex_total_tokens: 100
codex_only_multiplier_expected: 3
confidence: medium
      `),
    );

    const result = await createTokenSavingsSummary({ inputPath: reportPath });

    assert.match(result.markdown, /total_estimated_codex_only_tokens_expected: 300/);
  });
});

test("computes saved tokens and saving ratio when not declared", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    await writeMarkdown(
      reportPath,
      buildCloseout(`
lane_type: closeout
actual_codex_total_tokens: 100
codex_only_multiplier_expected: 4
confidence: low
      `),
    );

    const result = await createTokenSavingsSummary({ inputPath: reportPath });

    assert.match(result.markdown, /total_estimated_saved_codex_tokens_expected: 300/);
    assert.match(result.markdown, /portfolio_token_saving_ratio_expected: 75\.0%/);
  });
});

test("uses declared expected totals when present", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    await writeMarkdown(
      reportPath,
      buildCloseout(`
lane_type: closeout
actual_codex_total_tokens: 100
codex_only_multiplier_expected: 3
estimated_codex_only_tokens_expected: 500
estimated_saved_codex_tokens_expected: 400
codex_token_saving_ratio_expected: 0.8
confidence: high
      `),
    );

    const result = await createTokenSavingsSummary({ inputPath: reportPath });

    assert.match(result.markdown, /total_estimated_codex_only_tokens_expected: 500/);
    assert.match(result.markdown, /total_estimated_saved_codex_tokens_expected: 400/);
    assert.match(result.markdown, /portfolio_token_saving_ratio_expected: 80\.0%/);
  });
});

test("treats missing fields as not declared", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    await writeMarkdown(
      reportPath,
      buildCloseout(`
lane_type: docs_governance
actual_codex_total_tokens: 100
codex_only_multiplier_expected: 3
confidence: medium
      `),
    );

    const result = await createTokenSavingsSummary({ inputPath: reportPath });

    assert.match(result.markdown, /average_elapsed_minutes: not declared/);
    assert.match(result.markdown, /allowed_files_pass_rate: not declared/);
  });
});

test("excludes records missing actual token data from token summary", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    await writeMarkdown(
      reportPath,
      buildCloseout(`
lane_type: docs_governance
codex_only_multiplier_expected: 3
confidence: medium
      `),
    );

    const result = await createTokenSavingsSummary({ inputPath: reportPath });

    assert.equal(result.records[0].includedInTokenSummary, false);
    assert.match(result.markdown, /records_excluded_from_token_summary: 1/);
    assert.match(result.markdown, /missing actual_codex_total_tokens/);
  });
});

test("aggregates multiple records under a temp runs directory", async () => {
  await withTempDir(async tempDir => {
    const runsDir = path.join(tempDir, "runs");
    await writeMarkdown(
      path.join(runsDir, "a.md"),
      buildCloseout(`
lane_type: docs_governance
actual_codex_total_tokens: 100
estimated_codex_only_tokens_expected: 300
estimated_saved_codex_tokens_expected: 200
elapsed_minutes: 40
confidence: high
      `),
    );
    await writeMarkdown(
      path.join(runsDir, "nested", "b.md"),
      buildCloseout(`
lane_type: code_impl_small
actual_codex_total_tokens: 50
codex_only_multiplier_expected: 2
elapsed_minutes: 20
confidence: medium
      `),
    );

    const result = await createTokenSavingsSummary({ runsPath: runsDir });

    assert.match(result.markdown, /files_scanned: 2/);
    assert.match(result.markdown, /records_included_in_token_summary: 2/);
    assert.match(result.markdown, /total_actual_codex_tokens: 150/);
    assert.match(result.markdown, /total_estimated_codex_only_tokens_expected: 400/);
  });
});

test("produces confidence breakdown", async () => {
  await withTempDir(async tempDir => {
    const runsDir = path.join(tempDir, "runs");
    await writeMarkdown(path.join(runsDir, "a.md"), buildCloseout("confidence: high\nactual_codex_total_tokens: 1\nestimated_codex_only_tokens_expected: 2"));
    await writeMarkdown(path.join(runsDir, "b.md"), buildCloseout("confidence: medium\nactual_codex_total_tokens: 1\nestimated_codex_only_tokens_expected: 2"));
    await writeMarkdown(path.join(runsDir, "c.md"), buildCloseout("confidence: low\nactual_codex_total_tokens: 1\nestimated_codex_only_tokens_expected: 2"));
    await writeMarkdown(path.join(runsDir, "d.md"), buildCloseout("actual_codex_total_tokens: 1\nestimated_codex_only_tokens_expected: 2"));

    const result = await createTokenSavingsSummary({ runsPath: runsDir });

    assert.match(result.markdown, /high: 1/);
    assert.match(result.markdown, /medium: 1/);
    assert.match(result.markdown, /low: 1/);
    assert.match(result.markdown, /not_declared: 1/);
  });
});

test("fails when both --runs and --input are provided", async () => {
  const capture = createIoCapture();

  const exitCode = await runTokenSavingsCli(["--runs", "runs", "--input", "file.md"], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /either --runs .* or --input .* not both/i);
});

test("fails when neither --runs nor --input is provided", async () => {
  const capture = createIoCapture();

  const exitCode = await runTokenSavingsCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --runs .* or --input/i);
});

test("fails when --output already exists", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    const outputPath = path.join(tempDir, "summary.md");
    await writeMarkdown(reportPath, buildCloseout("actual_codex_total_tokens: 1\nestimated_codex_only_tokens_expected: 2"));
    await writeMarkdown(outputPath, "existing");
    const capture = createIoCapture();

    const exitCode = await runTokenSavingsCli(["--input", reportPath, "--output", outputPath], capture.io);

    assert.equal(exitCode, 1);
    assert.match(capture.stderr.join(""), /Output artifact already exists/i);
  });
});

test("does not mutate source markdown files", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    const original = buildCloseout(`
lane_type: docs_governance
actual_codex_total_tokens: 100
codex_only_multiplier_expected: 3
      `);
    await writeMarkdown(reportPath, original);

    await createTokenSavingsSummary({ inputPath: reportPath });
    const after = await fs.readFile(reportPath, "utf8");

    assert.equal(after, original);
  });
});

test("includes the non-authorization / non-pricing / non-billing boundary statement", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    await writeMarkdown(reportPath, buildCloseout("actual_codex_total_tokens: 1\nestimated_codex_only_tokens_expected: 2"));

    const result = await createTokenSavingsSummary({ inputPath: reportPath });

    assert.match(result.markdown, /This summary is aggregate evidence only\./);
    assert.match(result.markdown, /Estimated Codex-only tokens are estimates, not actual usage\./);
    assert.match(result.markdown, /not pricing truth or billing truth\./);
  });
});

test("writes summary to explicit output path and prints the output path", async () => {
  await withTempDir(async tempDir => {
    const reportPath = path.join(tempDir, "closure.md");
    const outputPath = path.join(tempDir, "artifacts", "summary.md");
    await writeMarkdown(reportPath, buildCloseout("actual_codex_total_tokens: 1\nestimated_codex_only_tokens_expected: 2"));
    const capture = createIoCapture();

    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const exitCode = await runTokenSavingsCli(["--input", "closure.md", "--output", "artifacts/summary.md"], capture.io);
      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");
      assert.equal(capture.stdout.join(""), "artifacts/summary.md\n");
      const generated = await fs.readFile(outputPath, "utf8");
      assert.match(generated, /# Token Savings Summary/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});
