import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { observeDesktopRootReadAnchors, observeRegisteredWriterReadAnchors } from "../src/orchestrator/readonlyGitObservation.js";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

async function identity(directory: string) {
  const canonical = await fs.realpath(directory);
  const stat = await fs.stat(canonical, { bigint: true });
  return {
    pathDigest: createHash("sha256").update(canonical, "utf8").digest("hex"),
    device: String(stat.dev),
    inode: String(stat.ino),
  };
}

test("only the identified registered writer at the expected HEAD is observed", async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "pl-writer-anchors-"));
  try {
    const root = await fs.realpath(temporary);
    const repository = path.join(root, "repository");
    const writer = path.join(root, "writer");
    const other = path.join(root, "other");
    await fs.mkdir(repository);
    await fs.mkdir(other);
    for (const dir of [repository, other]) {
      git(dir, "init", "-q", "-b", "main");
      git(dir, "config", "user.name", "Fixture");
      git(dir, "config", "user.email", "fixture@example.invalid");
      git(dir, "commit", "-q", "--allow-empty", "-m", "fixture");
    }
    const head = git(repository, "rev-parse", "HEAD");
    git(repository, "worktree", "add", "--detach", writer, head);
    const writerIdentity = await identity(writer);
    await fs.writeFile(path.join(writer, "changed.txt"), "fixture");
    const observed = await observeRegisteredWriterReadAnchors({ repositoryRoot: repository, writerIdentity, expectedHead: head });
    assert.equal(observed?.observationCoherence, "COHERENT");
    assert.equal(observed?.headAnchor, head);
    assert.deepEqual(observed?.worktreeIdentity, { status: "PROVEN", ...writerIdentity });
    assert.equal(await observeRegisteredWriterReadAnchors({ repositoryRoot: other, writerIdentity, expectedHead: head }), null);
    assert.equal(await observeRegisteredWriterReadAnchors({ repositoryRoot: repository, writerIdentity, expectedHead: "f".repeat(40) }), null);
    assert.equal(await observeRegisteredWriterReadAnchors({ repositoryRoot: repository, writerIdentity: { ...writerIdentity, inode: "0" }, expectedHead: head }), null);
    assert.equal(await observeRegisteredWriterReadAnchors({ repositoryRoot: repository, writerIdentity: await identity(repository), expectedHead: head }), null);
    git(repository, "worktree", "lock", writer);
    assert.equal(await observeRegisteredWriterReadAnchors({ repositoryRoot: repository, writerIdentity, expectedHead: head }), null);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
});

async function makeWriterFixture(root: string, filterAttribute = "filter=fixture") {
  const repository = path.join(root, "repository");
  const writer = path.join(root, "writer");
  await fs.mkdir(repository);
  git(repository, "init", "-q", "-b", "main");
  git(repository, "config", "user.name", "Fixture");
  git(repository, "config", "user.email", "fixture@example.invalid");
  await fs.writeFile(path.join(repository, "tracked.txt"), "initial\n");
  await fs.writeFile(path.join(repository, ".gitattributes"), `tracked.txt ${filterAttribute}\n`);
  git(repository, "add", "tracked.txt", ".gitattributes");
  git(repository, "commit", "-q", "-m", "fixture");
  const head = git(repository, "rev-parse", "HEAD");
  git(repository, "worktree", "add", "--detach", writer, head);
  return { repository, writer, head, writerIdentity: await identity(writer) };
}

test("Desktop observation rejects configured clean filters before running status", { skip: process.platform === "win32" }, async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "pl-writer-filter-"));
  try {
    const root = await fs.realpath(temporary);
    const { repository, writer, head, writerIdentity } = await makeWriterFixture(root);
    const marker = path.join(root, "filter-ran");
    const script = path.join(root, "filter.cjs");
    await fs.writeFile(script, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); process.stdin.pipe(process.stdout);\n`);
    const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    git(repository, "config", "filter.fixture.clean", `${shellQuote(process.execPath)} ${shellQuote(script)}`);
    await fs.writeFile(path.join(writer, "tracked.txt"), "modified content\n");

    assert.equal(await observeRegisteredWriterReadAnchors({ repositoryRoot: repository, writerIdentity, expectedHead: head }), null);
    assert.equal(await observeDesktopRootReadAnchors(repository), null);
    await assert.rejects(fs.stat(marker), { code: "ENOENT" });

    // Positive control proves the fixture would actually execute the filter.
    git(writer, "hash-object", "--path=tracked.txt", "tracked.txt");
    assert.equal(await fs.readFile(marker, "utf8"), "ran");
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
});

test("Desktop observation rejects gitlinks in the index", async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "pl-writer-gitlink-"));
  try {
    const root = await fs.realpath(temporary);
    const { repository } = await makeWriterFixture(root);
    const head = git(repository, "rev-parse", "HEAD");
    git(repository, "update-index", "--add", "--cacheinfo", `160000,${head},nested-module`);
    git(repository, "commit", "-q", "-m", "gitlink");
    const writerHead = git(repository, "rev-parse", "HEAD");
    const writer = path.join(root, "gitlink-writer");
    git(repository, "worktree", "add", "--detach", writer, writerHead);
    assert.equal(await observeRegisteredWriterReadAnchors({
      repositoryRoot: repository, writerIdentity: await identity(writer), expectedHead: writerHead,
    }), null);
    assert.equal(await observeDesktopRootReadAnchors(repository), null);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
});

test("Desktop observation permits unused filter configuration and rejects applied filters", { skip: process.platform === "win32" }, async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "pl-writer-unused-filter-"));
  const previousHome = process.env.HOME;
  const previousXdg = process.env.XDG_CONFIG_HOME;
  try {
    const root = await fs.realpath(temporary);
    const home = path.join(root, "home");
    await fs.mkdir(home);
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = path.join(home, ".config");
    const { repository, writer, head, writerIdentity } = await makeWriterFixture(root, "-filter");
    const marker = path.join(root, "filter-ran");
    const script = path.join(root, "filter.cjs");
    await fs.writeFile(script, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); process.stdin.pipe(process.stdout);\n`);
    const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    git(repository, "config", "--file", path.join(home, ".gitconfig"), "filter.fixture.clean", `${shellQuote(process.execPath)} ${shellQuote(script)}`);
    git(repository, "config", "filter.unused.clean", "false");

    const rootObservation = await observeDesktopRootReadAnchors(repository);
    assert.equal(rootObservation?.observationCoherence, "COHERENT");
    const writerObservation = await observeRegisteredWriterReadAnchors({ repositoryRoot: repository, writerIdentity, expectedHead: head });
    assert.equal(writerObservation?.observationCoherence, "COHERENT");
    await assert.rejects(fs.stat(marker), { code: "ENOENT" });

    await fs.writeFile(path.join(writer, ".gitattributes"), "tracked.txt filter=fixture\n");
    assert.equal(await observeRegisteredWriterReadAnchors({ repositoryRoot: repository, writerIdentity, expectedHead: head }), null);
    await fs.writeFile(path.join(repository, ".gitattributes"), "tracked.txt filter=fixture\n");
    assert.equal(await observeDesktopRootReadAnchors(repository), null);
    await assert.rejects(fs.stat(marker), { code: "ENOENT" });
  } finally {
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previousXdg;
    await fs.rm(temporary, { recursive: true, force: true });
  }
});
