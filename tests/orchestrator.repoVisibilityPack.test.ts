import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRepoVisibilityPack } from "../src/orchestrator/repoVisibilityPack.js";
import { runRepoVisibilityPackCli } from "../src/orchestrator/repoVisibilityPackCli.js";

const execFileAsync = promisify(execFile);

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-repo-visibility-pack-"));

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

async function setupSampleRepo(rootDir: string): Promise<void> {
  await fs.mkdir(path.join(rootDir, "src"), { recursive: true });
  await fs.mkdir(path.join(rootDir, "docs"), { recursive: true });
  await fs.mkdir(path.join(rootDir, "scripts"), { recursive: true });
  await fs.mkdir(path.join(rootDir, "node_modules", "left-pad"), { recursive: true });
  await fs.mkdir(path.join(rootDir, ".mcp-runtime"), { recursive: true });
  await fs.mkdir(path.join(rootDir, ".superpowers"), { recursive: true });
  await fs.mkdir(path.join(rootDir, "cloudflared"), { recursive: true });
  await fs.mkdir(path.join(rootDir, ".orchestrator", "repo-visibility", "old-pack"), { recursive: true });

  await Promise.all([
    fs.writeFile(path.join(rootDir, "package.json"), '{ "name": "sample" }\n', "utf8"),
    fs.writeFile(path.join(rootDir, "tsconfig.json"), '{ "compilerOptions": {} }\n', "utf8"),
    fs.writeFile(path.join(rootDir, "README.md"), "# Sample Repo\n", "utf8"),
    fs.writeFile(path.join(rootDir, "src", "index.ts"), "export const ready = true;\n", "utf8"),
    fs.writeFile(path.join(rootDir, "docs", "guide.md"), "# Guide\n", "utf8"),
    fs.writeFile(path.join(rootDir, "scripts", "start.sh"), "#!/usr/bin/env bash\necho start\n", "utf8"),
    fs.writeFile(path.join(rootDir, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n", "utf8"),
    fs.writeFile(path.join(rootDir, ".mcp-runtime", "state.txt"), "runtime\n", "utf8"),
    fs.writeFile(path.join(rootDir, ".superpowers", "notes.txt"), "helper\n", "utf8"),
    fs.writeFile(path.join(rootDir, "cloudflared", "tunnel-token.txt"), "secret-token\n", "utf8"),
    fs.writeFile(path.join(rootDir, "cloudflared", "credentials.json"), '{ "AccountTag": "secret" }\n', "utf8"),
    fs.writeFile(path.join(rootDir, "cloudflared", "config.yml"), "credentials-file: /tmp/secret\n", "utf8"),
    fs.writeFile(path.join(rootDir, ".env.local"), "SECRET=1\n", "utf8"),
    fs.writeFile(path.join(rootDir, ".npmrc"), "//registry.npmjs.org/:_authToken=secret\n", "utf8"),
    fs.writeFile(path.join(rootDir, "id_ed25519"), "PRIVATE KEY\n", "utf8"),
    fs.writeFile(path.join(rootDir, "binary.txt"), Buffer.from([0, 1, 2, 3])),
    fs.writeFile(path.join(rootDir, "large.md"), "A".repeat(220 * 1024), "utf8"),
    fs.writeFile(path.join(rootDir, ".orchestrator", "repo-visibility", "old-pack", "context.md"), "old\n", "utf8"),
  ]);

  const outsidePath = path.join(path.dirname(rootDir), "outside.txt");
  await fs.writeFile(outsidePath, "outside\n", "utf8");
  await fs.symlink(outsidePath, path.join(rootDir, "escape-link"));

  await execFileAsync("git", ["init", "-b", "main"], { cwd: rootDir });
  await execFileAsync("git", ["add", "package.json", "tsconfig.json", "README.md", "src/index.ts"], {
    cwd: rootDir,
  });
  await execFileAsync("git", ["commit", "-m", "init"], {
    cwd: rootDir,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Codex",
      GIT_AUTHOR_EMAIL: "codex@example.com",
      GIT_COMMITTER_NAME: "Codex",
      GIT_COMMITTER_EMAIL: "codex@example.com",
    },
  });
}

test("runRepoVisibilityPackCli creates a pack dir and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const repoDir = path.join(tempDir, "repo");
    await fs.mkdir(repoDir, { recursive: true });
    await setupSampleRepo(repoDir);

    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runRepoVisibilityPackCli(
        ["--root", "repo", "--mode", "personal-full", "--output", "pack-output"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.result, "PASS");
      assert.equal(payload.root, "repo");
      assert.equal(payload.mode, "personal-full");
      assert.equal(payload.output_dir, "pack-output");

      const repoTruth = await fs.readFile(path.join(tempDir, "pack-output", "repo-truth.md"), "utf8");
      assert.match(repoTruth, /branch: main/);
      assert.match(repoTruth, /HEAD: [0-9a-f]{40}/);
      assert.match(repoTruth, /origin\/main: UNAVAILABLE/);
      assert.doesNotMatch(repoTruth, /pack-output/);

      const excluded = await fs.readFile(path.join(tempDir, "pack-output", "excluded-files.md"), "utf8");
      assert.match(excluded, /node_modules\/ — excluded: dependency directory/);
      assert.match(excluded, /\.orchestrator\/repo-visibility\/ — excluded: visibility pack output directory/);
      assert.match(excluded, /binary\.txt — excluded: binary file/);
      assert.match(excluded, /large\.md — excluded: oversized file exceeds/);

      const blocked = await fs.readFile(
        path.join(tempDir, "pack-output", "sensitive-paths-blocked.md"),
        "utf8",
      );
      assert.match(blocked, /cloudflared\/tunnel-token\.txt — blocked: secret path/);
      assert.match(blocked, /cloudflared\/credentials\.json — blocked: secret path/);
      assert.match(blocked, /\.env\.local — blocked: secret path/);
      assert.match(blocked, /\.npmrc — blocked: secret path/);
      assert.match(blocked, /id_ed25519 — blocked: secret path/);
      assert.match(blocked, /escape-link — blocked: symlink escapes repo root/);

      const part = await fs.readFile(
        path.join(tempDir, "pack-output", "full-repo-context-part-001.md"),
        "utf8",
      );
      assert.match(part, /## File: README\.md/);
      assert.match(part, /## File: package\.json/);
      assert.match(part, /## File: src\/index\.ts/);
      assert.doesNotMatch(part, /node_modules/);
      assert.doesNotMatch(part, /secret-token/);
      assert.doesNotMatch(part, /_authToken/);
      assert.doesNotMatch(part, /credentials-file/);

      const index = JSON.parse(
        await fs.readFile(path.join(tempDir, "pack-output", "safe-files-index.json"), "utf8"),
      );
      const includedPaths = index.files
        .filter((entry: { kind: string }) => entry.kind === "included")
        .map((entry: { path: string }) => entry.path);
      assert.ok(includedPaths.includes("src/index.ts"));
      assert.ok(includedPaths.includes("package.json"));
      const blockedPaths = index.files
        .filter((entry: { kind: string }) => entry.kind === "blocked")
        .map((entry: { path: string }) => entry.path);
      assert.ok(blockedPaths.includes(".npmrc"));
      assert.ok(blockedPaths.includes("cloudflared/credentials.json"));
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runRepoVisibilityPackCli fails when --root is missing", async () => {
  const capture = createIoCapture();
  const exitCode = await runRepoVisibilityPackCli(["--mode", "personal-full"], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --root/i);
});

test("runRepoVisibilityPackCli fails when mode is unsupported", async () => {
  await withTempDir(async tempDir => {
    const repoDir = path.join(tempDir, "repo");
    await fs.mkdir(repoDir, { recursive: true });
    await fs.writeFile(path.join(repoDir, "package.json"), "{}\n", "utf8");

    const capture = createIoCapture();
    const exitCode = await runRepoVisibilityPackCli(
      ["--root", repoDir, "--mode", "team-shared"],
      capture.io,
    );

    assert.equal(exitCode, 1);
    assert.match(capture.stderr.join(""), /Unsupported mode/i);
  });
});

test("runRepoVisibilityPackCli fails closed when output dir already exists", async () => {
  await withTempDir(async tempDir => {
    const repoDir = path.join(tempDir, "repo");
    await fs.mkdir(repoDir, { recursive: true });
    await fs.writeFile(path.join(repoDir, "package.json"), "{}\n", "utf8");
    await fs.mkdir(path.join(tempDir, "output"), { recursive: true });

    const capture = createIoCapture();
    const exitCode = await runRepoVisibilityPackCli(
      ["--root", repoDir, "--mode", "personal-full", "--output", path.join(tempDir, "output")],
      capture.io,
    );

    assert.equal(exitCode, 1);
    assert.match(capture.stderr.join(""), /Output artifact already exists/i);
  });
});

test("createRepoVisibilityPack chunking is deterministic", async () => {
  await withTempDir(async tempDir => {
    const repoDir = path.join(tempDir, "repo");
    await fs.mkdir(repoDir, { recursive: true });
    await setupSampleRepo(repoDir);

    const first = await createRepoVisibilityPack({
      rootPath: repoDir,
      mode: "personal-full",
      outputPath: path.join(tempDir, "out-1"),
    });
    const second = await createRepoVisibilityPack({
      rootPath: repoDir,
      mode: "personal-full",
      outputPath: path.join(tempDir, "out-2"),
    });

    const firstIndex = await fs.readFile(first.artifacts.safeFilesIndex, "utf8");
    const secondIndex = await fs.readFile(second.artifacts.safeFilesIndex, "utf8");
    assert.equal(firstIndex, secondIndex);

    const firstPart = await fs.readFile(first.artifacts.contextParts[0], "utf8");
    const secondPart = await fs.readFile(second.artifacts.contextParts[0], "utf8");
    assert.equal(firstPart, secondPart);
  });
});
