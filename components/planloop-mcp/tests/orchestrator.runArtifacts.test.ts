import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createOrchestratorRunArtifacts } from "../src/orchestrator/runArtifacts.js";

const FIXED_DATE = new Date("2026-07-07T12:34:56.000Z");
const FIXED_DATE_WITH_MS = new Date("2026-07-07T12:34:56.842Z");
const FIXED_SUFFIX = "deadbeef";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-orchestrator-"));

  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

test("createOrchestratorRunArtifacts creates the expected run layout under the default baseDir", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const result = await createOrchestratorRunArtifacts({
        requestMarkdown: "# Request\n",
        repoContextPackMarkdown: "# Repo Context\n",
        planDraftMarkdown: "# Plan Draft\n",
        now: () => FIXED_DATE,
        randomHex: () => FIXED_SUFFIX,
      });

      assert.match(result.runId, /^20260707T123456Z-deadbeef$/);
      assert.equal(
        await fs.realpath(result.runDir),
        await fs.realpath(
          path.join(tempDir, ".orchestrator", "runs", "20260707T123456Z-deadbeef"),
        ),
      );

      assert.deepEqual(
        Object.keys(result.filePaths).sort(),
        ["executionHandoff", "planDraft", "repoContextPack", "request"],
      );

      const runEntries = (await fs.readdir(result.runDir)).sort();
      assert.deepEqual(runEntries, [
        "execution-handoff.md",
        "plan-draft.md",
        "repo-context-pack.md",
        "request.md",
      ]);

      assert.equal(await fs.readFile(result.filePaths.request, "utf8"), "# Request\n");
      assert.equal(
        await fs.readFile(result.filePaths.repoContextPack, "utf8"),
        "# Repo Context\n",
      );
      assert.equal(await fs.readFile(result.filePaths.planDraft, "utf8"), "# Plan Draft\n");

      const handoff = await fs.readFile(result.filePaths.executionHandoff, "utf8");
      assert.match(handoff, /execution is blocked/i);
      assert.match(handoff, /codex execution has not been approved/i);
      assert.match(handoff, /explicit approval is required/i);
      assert.match(handoff, /not proof of execution/i);
      assert.match(handoff, /no executor has been invoked/i);

      for (const filePath of Object.values(result.filePaths)) {
        assert.equal(path.dirname(filePath), result.runDir);
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("createOrchestratorRunArtifacts fails clearly when the target run directory already exists", async () => {
  await withTempDir(async tempDir => {
    const baseDir = path.join(tempDir, ".orchestrator", "runs");

    await createOrchestratorRunArtifacts({
      requestMarkdown: "request",
      repoContextPackMarkdown: "context",
      planDraftMarkdown: "plan",
      baseDir,
      now: () => FIXED_DATE,
      randomHex: () => FIXED_SUFFIX,
    });

    await assert.rejects(
      () =>
        createOrchestratorRunArtifacts({
          requestMarkdown: "request-2",
          repoContextPackMarkdown: "context-2",
          planDraftMarkdown: "plan-2",
          baseDir,
          now: () => FIXED_DATE,
          randomHex: () => FIXED_SUFFIX,
        }),
      /already exists/i,
    );

    assert.equal(
      await fs.readFile(
        path.join(baseDir, "20260707T123456Z-deadbeef", "request.md"),
        "utf8",
      ),
      "request",
    );
  });
});

test("createOrchestratorRunArtifacts normalizes non-zero milliseconds out of the run id", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const result = await createOrchestratorRunArtifacts({
        requestMarkdown: "# Request\n",
        repoContextPackMarkdown: "# Repo Context\n",
        planDraftMarkdown: "# Plan Draft\n",
        now: () => FIXED_DATE_WITH_MS,
        randomHex: () => FIXED_SUFFIX,
      });

      assert.equal(result.runId, "20260707T123456Z-deadbeef");
      assert.equal(path.basename(result.runDir), "20260707T123456Z-deadbeef");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
