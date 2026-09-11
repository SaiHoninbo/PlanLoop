import test from "node:test";
import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  acceptsNativeGitBinaryHeader,
  clearCapabilityProbeCacheForTests,
  ensureGitCapability,
  observeReadonlyGit,
  REMOVED_GIT_ENVIRONMENT_NAMES,
  runBoundedProcess,
  parseNameStatusZ,
  parsePorcelainStatusV1Z,
  sanitizedEnvironment,
} from "../src/orchestrator/readonlyGitObservation.js";

const execFile=promisify(execFileCallback);

function fakeChild(options: {
  onStart?: (child: ChildProcess & { stdout: EventEmitter; stderr: EventEmitter }) => void;
  onTerminate?: (child: ChildProcess & { stdout: EventEmitter; stderr: EventEmitter }) => void;
} = {}): ChildProcess {
  const child = new EventEmitter() as ChildProcess & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    killed: boolean;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = ((signal?: NodeJS.Signals | number) => {
    child.killed = true;
    if (signal === "SIGTERM") options.onTerminate?.(child);
    setTimeout(() => child.emit("close", signal === "SIGTERM" ? 0 : null, signal === "SIGTERM" ? null : signal === undefined ? "SIGKILL" : signal), 5);
    return true;
  }) as ChildProcess["kill"];
  queueMicrotask(() => options.onStart?.(child));
  return child;
}

test("parses porcelain v1 NUL records without decoding pathname bytes", () => {
  const records = parsePorcelainStatusV1Z(Buffer.concat([
    Buffer.from(" M "),
    Buffer.from([0xff, 0x0a]),
    Buffer.from([0]),
  ]));

  assert.equal(records.length, 1);
  assert.deepEqual(records[0]?.pathBytes, Buffer.from([0xff, 0x0a]));
});

test("sanitizes inherited Git overrides without mutating the parent environment", () => {
  const parent = { PATH: `/usr/bin${process.platform === "win32" ? ";" : ":"}.:relative`, HOME: "/home/test", XDG_CONFIG_HOME: "/config", GIT_DIR: "/wrong", GIT_TRACE: "1", GIT_TERMINAL_PROMPT: "1" };
  const sanitized = sanitizedEnvironment(parent);
  assert.equal(sanitized.GIT_DIR, undefined);
  assert.equal(sanitized.GIT_TRACE, undefined);
  assert.equal(sanitized.HOME, "/home/test");
  assert.equal(sanitized.XDG_CONFIG_HOME, "/config");
  assert.equal(sanitized.GIT_TERMINAL_PROMPT, "0");
  assert.equal(parent.GIT_DIR, "/wrong");
});

test("rejects an impossible porcelain XY pair", () => {
  assert.throws(() => parsePorcelainStatusV1Z(Buffer.from("?M path\0")), /INVALID_OUTPUT/);
});

test("rejects ignored status because the fixed command does not request ignored files", () => {
  assert.throws(() => parsePorcelainStatusV1Z(Buffer.from("!! ignored\0")), /INVALID_OUTPUT/);
});

test("rejects B because it is a diff-filter category, not a name-status record", () => {
  assert.throws(() => parseNameStatusZ(Buffer.from("B\0path\0")), /INVALID_OUTPUT/);
});

test("removes all exact and prefixed inherited overrides while preserving intended home variables", () => {
  const parent: NodeJS.ProcessEnv = { PATH: `/usr/bin${process.platform === "win32" ? ";" : ":"}relative${process.platform === "win32" ? ";" : ":"}/bin`, HOME:"/home", XDG_CONFIG_HOME:"/xdg", GIT_TRACE2:"1", DYLD_TEST:"x", LD_PRELOAD:"x" };
  for (const name of REMOVED_GIT_ENVIRONMENT_NAMES) parent[name] = "unsafe";
  const result = sanitizedEnvironment(parent);
  for (const name of REMOVED_GIT_ENVIRONMENT_NAMES) if (name !== "GIT_TERMINAL_PROMPT") assert.equal(result[name],undefined,name);
  assert.equal(result.GIT_TRACE2,undefined); assert.equal(result.DYLD_TEST,undefined); assert.equal(result.LD_PRELOAD,undefined);
  assert.equal(result.HOME,"/home"); assert.equal(result.XDG_CONFIG_HOME,"/xdg"); assert.equal(result.GIT_TERMINAL_PROMPT,"0"); assert.equal(result.LC_ALL,"C");
  assert.equal(result.PATH,process.platform === "win32" ? "/usr/bin;/bin" : "/usr/bin:/bin");
});

test("accepts Linux ET_EXEC and rejects scripts and generic ET_DYN", () => {
  const exec=Buffer.alloc(64); exec.set([0x7f,0x45,0x4c,0x46,2,1]); exec.writeUInt16LE(2,16);
  assert.equal(acceptsNativeGitBinaryHeader(exec,"linux"),true);
  assert.equal(acceptsNativeGitBinaryHeader(Buffer.from("#!/bin/sh\n"),"linux"),false);
  const dyn=Buffer.from(exec); dyn.writeUInt16LE(3,16); dyn.writeBigUInt64LE(1n,24); dyn.writeBigUInt64LE(0n,32); dyn.writeUInt16LE(56,54); dyn.writeUInt16LE(0,56);
  assert.equal(acceptsNativeGitBinaryHeader(dyn,"linux"),false);
  const pie=Buffer.alloc(128); pie.set(exec.subarray(0,64)); pie.writeUInt16LE(3,16); pie.writeBigUInt64LE(1n,24); pie.writeBigUInt64LE(64n,32); pie.writeUInt16LE(56,54); pie.writeUInt16LE(1,56); pie.writeUInt32LE(3,64);
  assert.equal(acceptsNativeGitBinaryHeader(pie,"linux"),true);
});

test("accepts Darwin thin MH_EXECUTE and rejects malformed Mach-O", () => {
  const executable=Buffer.alloc(32); executable.writeUInt32BE(0xfeedfacf,0); executable.writeUInt32BE(2,12);
  assert.equal(acceptsNativeGitBinaryHeader(executable,"darwin"),true);
  assert.equal(acceptsNativeGitBinaryHeader(executable.subarray(0,8),"darwin"),false);
  const universal=Buffer.alloc(96); universal.writeUInt32BE(0xcafebabe,0); universal.writeUInt32BE(1,4); universal.writeUInt32BE(64,16); universal.writeUInt32BE(32,20); executable.copy(universal,64);
  assert.equal(acceptsNativeGitBinaryHeader(universal,"darwin"),true);
});

test("bounded runner preserves stdout-first limit and independent stderr fact", async () => {
  // Keep the child alive beyond the generous deadline. The assertion is about
  // output-limit precedence, not a sub-second process-launch SLA while the
  // full suite is contending for CPU.
  const result=await runBoundedProcess({executable:process.execPath,argv:["-e","process.stdout.write('a'.repeat(20));process.stderr.write('b'.repeat(20));setTimeout(()=>{},10000)"],env:process.env,budget:{timeoutMs:5000,stdoutBytes:8,stderrBytes:8,killGraceMs:50}});
  assert.equal(result.primaryOutcome,"STDOUT_LIMIT_EXCEEDED");
  assert.equal(result.stdoutLimitExceeded,true); assert.equal(result.stderrLimitExceeded,true);
  assert.equal(result.semanticOutputUsable,false); assert.equal(result.semanticOutcome,"OUTPUT_LIMIT_EXCEEDED");
});

test("bounded runner times out and never exposes semantic output", async () => {
  const result=await runBoundedProcess({executable:process.execPath,argv:["-e","setTimeout(()=>{},1000)"],env:process.env,budget:{timeoutMs:20,stdoutBytes:64,stderrBytes:64,killGraceMs:20}});
  assert.equal(result.primaryOutcome,"TIMED_OUT"); assert.equal(result.timeoutTriggered,true); assert.equal(result.semanticOutputUsable,false);
});

test("bounded runner preserves stderr-first terminal cause", async () => {
  const result=await runBoundedProcess({
    executable: process.execPath,
    argv: [],
    env: process.env,
    budget: { timeoutMs: 5000, stdoutBytes: 8, stderrBytes: 8, killGraceMs: 50 },
    spawnProcess: () => fakeChild({
      onStart: child => {
        child.stderr.emit("data", Buffer.from("b".repeat(20)));
        setTimeout(() => child.stdout.emit("data", Buffer.from("a".repeat(20))), 5);
      },
    }),
  });
  assert.equal(result.primaryOutcome,"STDERR_LIMIT_EXCEEDED"); assert.equal(result.stderrLimitExceeded,true);
});

test("timeout remains primary when termination handler later exceeds output limit", async () => {
  // Inject the already-running child state so this ordering assertion cannot
  // race with Node process startup under the full test-suite scheduler.
  const result=await runBoundedProcess({
    executable: process.execPath,
    argv: [],
    env: process.env,
    budget: { timeoutMs: 100, stdoutBytes: 8, stderrBytes: 64, killGraceMs: 100 },
    spawnProcess: () => fakeChild({
      onTerminate: child => child.stdout.emit("data", Buffer.from("x".repeat(100))),
    }),
  });
  assert.equal(result.primaryOutcome,"TIMED_OUT"); assert.equal(result.timeoutTriggered,true); assert.equal(result.stdoutLimitExceeded,true); assert.equal(result.semanticOutcome,"OUTPUT_LIMIT_EXCEEDED");
});

test("natural signal is retained when no policy trigger fired", async () => {
  const result=await runBoundedProcess({executable:process.execPath,argv:["-e","process.kill(process.pid,'SIGTERM')"],env:process.env,budget:{timeoutMs:5000,stdoutBytes:64,stderrBytes:64,killGraceMs:50}});
  assert.equal(result.primaryOutcome,"TERMINATED_BY_SIGNAL"); assert.equal(result.timeoutTriggered,false); assert.equal(result.terminationSignal,"SIGTERM");
});

test("capability probe caches only success and keys by contract version", async () => {
  clearCapabilityProbeCacheForTests(); let calls=0;
  const success=async ():Promise<any>=>{calls+=1;return {primaryOutcome:"SUCCESS",semanticOutcome:"RESOLVED",stdout:Buffer.from("git version 2.54.0\n"),stderr:Buffer.alloc(0),exitCode:0,terminationSignal:null,stdoutLimitExceeded:false,stderrLimitExceeded:false,timeoutTriggered:false,semanticOutputUsable:true};};
  await ensureGitCapability({executable:"/git",env:{},version:"v1",run:success});
  await ensureGitCapability({executable:"/git",env:{},version:"v1",run:success}); assert.equal(calls,1);
  await ensureGitCapability({executable:"/git",env:{},version:"v2",run:success}); assert.equal(calls,2);
  clearCapabilityProbeCacheForTests(); let failures=0;
  const fail=async ():Promise<any>=>{failures+=1;return {...await success(),stdout:Buffer.alloc(0),semanticOutputUsable:true};};
  await assert.rejects(()=>ensureGitCapability({executable:"/bad",env:{},run:fail}),/CAPABILITY/);
  await assert.rejects(()=>ensureGitCapability({executable:"/bad",env:{},run:fail}),/CAPABILITY/); assert.equal(failures,2);
});

test("raw parsers reject incomplete and invalid records atomically", () => {
  assert.throws(()=>parsePorcelainStatusV1Z(Buffer.from("R  destination\0")),/INVALID_OUTPUT/);
  assert.throws(()=>parseNameStatusZ(Buffer.from("R101\0old\0new\0")),/INVALID_OUTPUT/);
  assert.throws(()=>parseNameStatusZ(Buffer.from("M\0path")),/INVALID_OUTPUT/);
});

test("root preflight accepts exact top-level and symlink but rejects nested roots", async () => {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"readonly-git-root-"));
  try {
    const repo=path.join(temp,"repo"); await fs.mkdir(path.join(repo,"nested"),{recursive:true});
    await execFile("git",["init","-b","main"],{cwd:repo}); await execFile("git",["config","user.name","Test"],{cwd:repo}); await execFile("git",["config","user.email","test@example.com"],{cwd:repo});
    await fs.writeFile(path.join(repo,"README.md"),"ok\n"); await execFile("git",["add","README.md"],{cwd:repo}); await execFile("git",["commit","-m","init"],{cwd:repo});
    const exact=await observeReadonlyGit({rootPath:repo,comparisonRef:"origin/main"}); assert.equal(exact.completeness,"PARTIAL"); assert.equal(exact.cleanliness,"UNKNOWN"); assert.equal(exact.alignment,"UNKNOWN");
    await assert.rejects(()=>observeReadonlyGit({rootPath:path.join(repo,"nested"),comparisonRef:"origin/main"}),/REQUESTED_ROOT_NOT_GIT_TOP_LEVEL/);
    const link=path.join(temp,"link"); await fs.symlink(repo,link); const linked=await observeReadonlyGit({rootPath:link,comparisonRef:"origin/main"}); assert.equal(linked.rootPath,await fs.realpath(repo));
  } finally { await fs.rm(temp,{recursive:true,force:true}); }
});

test("readonly observation records coherent worktree identity and tracking provenance", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "readonly-git-identity-"));
  try {
    await execFile("git", ["init", "-q", "-b", "main"], { cwd: root });
    await execFile("git", ["config", "user.name", "PlanLoop Test"], { cwd: root });
    await execFile("git", ["config", "user.email", "test@example.invalid"], { cwd: root });
    await fs.writeFile(path.join(root, "README.md"), "fixture\n", "utf8");
    await execFile("git", ["add", "README.md"], { cwd: root });
    await execFile("git", ["commit", "-q", "-m", "fixture"], { cwd: root });
    await execFile("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: root });

    const aligned = await observeReadonlyGit({ rootPath: root, comparisonRef: "origin/main" });
    assert.equal(aligned.completeness, "COMPLETE");
    assert.equal(aligned.observationSource, "LOCAL_READONLY_GIT");
    assert.equal(aligned.observationCoherence, "COHERENT");
    assert.match(aligned.observationId ?? "", /^[a-f0-9]{64}$/u);
    assert.ok(aligned.observedAt && Number.isFinite(Date.parse(aligned.observedAt)));
    assert.match(aligned.statusDigest ?? "", /^[a-f0-9]{64}$/u);
    assert.equal(aligned.localVsComparisonRef, "ALIGNED");
    assert.equal(aligned.worktreeIdentity?.status, "PROVEN");
    assert.match(aligned.worktreeIdentity?.pathDigest ?? "", /^[a-f0-9]{64}$/u);
    assert.ok(aligned.worktreeIdentity?.device);
    assert.ok(aligned.worktreeIdentity?.inode);

    await fs.writeFile(path.join(root, "local.txt"), "local\n", "utf8");
    await execFile("git", ["add", "local.txt"], { cwd: root });
    await execFile("git", ["commit", "-q", "-m", "local"], { cwd: root });
    const ahead = await observeReadonlyGit({ rootPath: root, comparisonRef: "origin/main" });
    assert.equal(ahead.localVsComparisonRef, "AHEAD");
    assert.equal(ahead.cleanliness, "CLEAN");
    assert.equal(ahead.observationCoherence, "COHERENT");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("readonly observation keeps directional tracking-ref relations distinct", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "readonly-git-divergence-"));
  try {
    await execFile("git", ["init", "-q", "-b", "main"], { cwd: root });
    await execFile("git", ["config", "user.name", "PlanLoop Test"], { cwd: root });
    await execFile("git", ["config", "user.email", "test@example.invalid"], { cwd: root });
    await fs.writeFile(path.join(root, "README.md"), "base\n", "utf8");
    await execFile("git", ["add", "README.md"], { cwd: root });
    await execFile("git", ["commit", "-q", "-m", "base"], { cwd: root });
    const base = (await execFile("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
    await execFile("git", ["update-ref", "refs/remotes/origin/main", base], { cwd: root });

    await fs.writeFile(path.join(root, "local.txt"), "local\n", "utf8");
    await execFile("git", ["add", "local.txt"], { cwd: root });
    await execFile("git", ["commit", "-q", "-m", "local"], { cwd: root });
    assert.equal((await observeReadonlyGit({ rootPath: root, comparisonRef: "origin/main" })).localVsComparisonRef, "AHEAD");

    const localHead = (await execFile("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
    await execFile("git", ["update-ref", "refs/remotes/origin/main", localHead], { cwd: root });
    await execFile("git", ["checkout", "-q", "-b", "behind", base], { cwd: root });
    assert.equal((await observeReadonlyGit({ rootPath: root, comparisonRef: "origin/main" })).localVsComparisonRef, "BEHIND");

    await execFile("git", ["checkout", "-q", "-b", "remote-sim", base], { cwd: root });
    await fs.writeFile(path.join(root, "remote.txt"), "remote\n", "utf8");
    await execFile("git", ["add", "remote.txt"], { cwd: root });
    await execFile("git", ["commit", "-q", "-m", "remote"], { cwd: root });
    const remoteHead = (await execFile("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
    await execFile("git", ["checkout", "-q", "-b", "divergent", base], { cwd: root });
    await fs.writeFile(path.join(root, "other-local.txt"), "other\n", "utf8");
    await execFile("git", ["add", "other-local.txt"], { cwd: root });
    await execFile("git", ["commit", "-q", "-m", "other local"], { cwd: root });
    await execFile("git", ["update-ref", "refs/remotes/origin/main", remoteHead], { cwd: root });
    assert.equal((await observeReadonlyGit({ rootPath: root, comparisonRef: "origin/main" })).localVsComparisonRef, "DIVERGED");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
