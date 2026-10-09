import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCrossRepoAccelerationCandidatePackCli } from "../src/orchestrator/crossRepoAccelerationCandidatePackCli.js";
import { CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1 } from "../../../packages/shared-contracts/tests/fixtures/codexUsageStatusProvenDonorProfileV1.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-cross-repo-pack-"));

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

test("runCrossRepoAccelerationCandidatePackCli creates an acceleration candidate pack and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(
        path.join(tempDir, "request.md"),
        "# Objective\n\nShip a bounded product slice in the right repo.\n",
        "utf8",
      );
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(
        [
          "--request",
          "request.md",
          "--preferred-target-repo",
          "FoodTruck",
          "--target-repo-candidate",
          "FoodTruck",
          "--target-repo-candidate",
          "Pixiu",
          "--known-baseline",
          "main == origin/main",
          "--candidate-scope",
          "src/orders.ts",
          "--negative-scope",
          "docs/governance/**",
          "--evidence-default",
          "typecheck",
          "--evidence-default",
          "relevant tests",
        ],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        result: "PASS",
        request: "request.md",
        output: "cross-repo-acceleration-candidate-pack.md",
        preferred_target_repo: "FoodTruck",
      });

      const generated = await fs.readFile(
        path.join(tempDir, "cross-repo-acceleration-candidate-pack.md"),
        "utf8",
      );
      assert.match(generated, /# Cross-Repo Acceleration Candidate Pack/);
      assert.match(generated, /GPT attacks by expanding plausible acceleration paths\./);
      assert.match(generated, /Codex defends by enforcing repo-local constraints inside one validated target repo\./);
      assert.match(generated, /FoodTruck/);
      assert.match(generated, /Pixiu/);
      assert.match(generated, /docs\/governance\/\*\*/);
      assert.match(generated, /typecheck/);
      assert.match(generated, /relevant tests/);
      assert.match(generated, /Codex should not block merely because governance exists\./);
      assert.match(generated, /selected_mode/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli consumes a pinned donor profile as provenance-only semantic candidates", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nUse verified donor capability provenance.\n", "utf8");
      await fs.writeFile(
        path.join(tempDir, "donor-profile.json"),
        JSON.stringify(CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1, null, 2),
        "utf8",
      );
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(
        ["--request", "request.md", "--proven-donor-profile", "donor-profile.json"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.proven_donor_profile_digest, CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1.profileDigest);

      const generated = await fs.readFile(path.join(tempDir, "cross-repo-acceleration-candidate-pack.md"), "utf8");
      assert.match(generated, /CodexUsageStatus \(CodexUsageStatus\) at 74ec461e69769da1d235b5d4e94cede7d74f8050/);
      assert.match(generated, /Evidence role: capability provenance only/);
      assert.match(generated, /donor evidence is not target closure evidence, evidence applicability, or acceptance/);
      assert.match(generated, /\[ADAPT\]/);
      assert.match(generated, /\[REJECT\]/);
      assert.match(generated, /HUD_PANEL_MECHANICS/);
      assert.match(generated, /HUD_GEOMETRY_RETENTION/);
      assert.match(generated, /Handoff requires explicit EngineeringIntent V2 admission/);

      const targetCandidateSection = generated.split("### Target Semantic Candidates")[1]?.split("## Evidence Ladder")[0] ?? "";
      assert.match(targetCandidateSection, /DONOR_HUD_FOCUS_VISIBILITY/);
      assert.match(targetCandidateSection, /DONOR_HUD_GEOMETRY_RETENTION/);
      assert.doesNotMatch(targetCandidateSection, /DONOR_MENU_BAR_APP_OWNERSHIP/);
      assert.match(targetCandidateSection, /targetClosureEvidence=false/);
      assert.match(generated, /MENU_BAR_DETAILED_EXECUTION_OWNERSHIP \[REJECT\]/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli rejects invalid donor profile input before writing a pack", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nUse donor provenance.\n", "utf8");
      await fs.writeFile(path.join(tempDir, "donor-profile.json"), JSON.stringify({ kind: "wrong" }), "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(
        ["--request", "request.md", "--proven-donor-profile", "donor-profile.json"],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Invalid ProvenDonorProfileV1/);
      await assert.rejects(fs.stat(path.join(tempDir, "cross-repo-acceleration-candidate-pack.md")), { code: "ENOENT" });
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli preserves the no-donor output contract", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nKeep the existing flow.\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(["--request", "request.md"], capture.io);

      assert.equal(exitCode, 0);
      assert.deepEqual(JSON.parse(capture.stdout.join("")), {
        result: "PASS",
        request: "request.md",
        output: "cross-repo-acceleration-candidate-pack.md",
        preferred_target_repo: null,
      });
      const generated = await fs.readFile(path.join(tempDir, "cross-repo-acceleration-candidate-pack.md"), "utf8");
      assert.doesNotMatch(generated, /Verified Donor Capability Provenance/);
      assert.match(generated, /## Evidence Ladder/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli supports explicit output path", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nRefine a product slice.\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(
        ["--request", "request.md", "--output", "artifacts/candidate-pack.md"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.output, "artifacts/candidate-pack.md");
      const generated = await fs.readFile(path.join(tempDir, "artifacts", "candidate-pack.md"), "utf8");
      assert.match(generated, /# Cross-Repo Acceleration Candidate Pack/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli fails when --request is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runCrossRepoAccelerationCandidatePackCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --request/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runCrossRepoAccelerationCandidatePackCli fails when request markdown does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runCrossRepoAccelerationCandidatePackCli(["--request", "missing.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Request markdown does not exist/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli fails closed when output artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nRefine a product slice.\n", "utf8");
      await fs.writeFile(path.join(tempDir, "cross-repo-acceleration-candidate-pack.md"), "existing\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(["--request", "request.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Output artifact already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli fails when a repeated flag is missing a value", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nRefine a product slice.\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(
        ["--request", "request.md", "--negative-scope"],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required value for --negative-scope/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
