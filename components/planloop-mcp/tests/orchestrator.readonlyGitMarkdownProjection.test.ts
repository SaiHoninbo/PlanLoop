import test from "node:test";
import assert from "node:assert/strict";
import { projectReadonlyGitSnapshot, renderDiffRecord, renderStatusRecord } from "../src/orchestrator/readonlyGitMarkdownProjection.js";
import type { CommandProjection, ReadonlyGitSnapshot } from "../src/orchestrator/readonlyGitObservation.js";

const success=(stdout=Buffer.alloc(0)):CommandProjection=>({primaryOutcome:"SUCCESS",semanticOutcome:"RESOLVED",elapsedMs:1,stdout,stderr:Buffer.alloc(0),exitCode:0,terminationSignal:null,stdoutLimitExceeded:false,stderrLimitExceeded:false,timeoutTriggered:false,semanticOutputUsable:true});
function snapshot(paths:Buffer[]):ReadonlyGitSnapshot { const base=success(Buffer.from("abc\n")); return {rootPath:"/repo",comparisonRef:"origin/main",branch:base,headBefore:base,comparisonBefore:base,status:{...success(),source:"GIT_STATUS_AND_LS_FILES",records:paths.map(pathBytes=>({kind:"STATUS" as const,indexStatus:"?",worktreeStatus:"?",pathBytes}))},unstagedDiff:{...success(),source:"STATUS_DERIVED",records:[]},stagedDiff:{...success(),source:"STATUS_DERIVED",records:[]},headAfter:base,comparisonAfter:base,completeness:"COMPLETE",cleanliness:paths.length?"DIRTY":"CLEAN",headStability:"STABLE",comparisonRefStability:"STABLE",alignment:"EQUAL"}; }

test("renders control bytes with a role-specific reversible tag", () => {
  assert.equal(renderStatusRecord({ kind: "STATUS", indexStatus: "?", worktreeStatus: "?", pathBytes: Buffer.from([0x61, 0x0a]) }), "?? `a\\n` [path-bytes-hex:610a]");
});

test("uses source and destination labels for rename records", () => {
  assert.match(renderDiffRecord({ kind: "DIFF", status: "R", score: 100, sourcePathBytes: Buffer.from("old"), destinationPathBytes: Buffer.from([0x6e, 0xff]) }), /source=`old` destination=`n\\u\{FFFD\}` \[destination-bytes-hex:6eff\]/);
});

test("preserves readable UTF-8 and escapes Unicode format characters", () => {
  assert.equal(renderStatusRecord({kind:"STATUS",indexStatus:"?",worktreeStatus:"?",pathBytes:Buffer.from("中文.md")}),"?? `中文.md`");
  assert.match(renderStatusRecord({kind:"STATUS",indexStatus:"?",worktreeStatus:"?",pathBytes:Buffer.from("a\u200Bb")}),/\\u\{200B\}.*path-bytes-hex/);
});

test("snapshot collision registry tags every distinct raw member sharing display", () => {
  const projection=projectReadonlyGitSnapshot(snapshot([Buffer.from([0xff]),Buffer.from([0xfe])]));
  assert.equal(projection.status.lines.length,2);
  assert.match(projection.status.lines[0]!,/path-bytes-hex:ff/);
  assert.match(projection.status.lines[1]!,/path-bytes-hex:fe/);
});

test("partial and invalid sections retain command facts instead of legacy empty wording", () => {
  const value=snapshot([]); value.unstagedDiff={...success(),source:"GIT_DIFF",semanticOutcome:"INVALID_OUTPUT",semanticOutputUsable:false,records:null}; value.stagedDiff={...success(),source:"GIT_DIFF",primaryOutcome:"TIMED_OUT",semanticOutcome:"COMMAND_TIMED_OUT",timeoutTriggered:true,semanticOutputUsable:false,records:null};
  const projection=projectReadonlyGitSnapshot(value);
  assert.equal(projection.unstagedDiff.state,"INVALID"); assert.equal(projection.stagedDiff.state,"INCOMPLETE");
  assert.equal(projection.unstagedDiff.lines.length,0); assert.ok(projection.stagedDiff.commandStatus.includes("timeout_triggered: true"));
});
