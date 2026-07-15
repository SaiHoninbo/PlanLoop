import { TextDecoder } from "node:util";
import type { CommandProjection, DiffPathRecord, ReadonlyGitSnapshot, StatusPathRecord } from "./readonlyGitObservation.js";

export type SectionPresentationState = "COMPLETE_EMPTY" | "COMPLETE_WITH_RECORDS" | "INCOMPLETE" | "INVALID";
export interface ProjectedSection { state: SectionPresentationState; lines: string[]; commandStatus: string[]; }
export interface ReadonlyGitMarkdownProjection {
  status: ProjectedSection;
  unstagedDiff: ProjectedSection;
  stagedDiff: ProjectedSection;
  observationStatus: string[];
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
const unicodeControlOrFormat = /[\p{Cc}\p{Cf}]/u;

function displayPath(bytes: Buffer): { text: string; intrinsicallyTagged: boolean } {
  let decoded: string;
  try { decoded = strictUtf8.decode(bytes); }
  catch {
    decoded = bytes.toString("utf8");
    let text = "";
    for (const character of decoded) text += character === "�" ? "\\u{FFFD}" : character === "\\" ? "\\\\" : character === "`" ? "\\x60" : character;
    return { text, intrinsicallyTagged:true };
  }
  let text = "", tagged = false;
  for (const character of decoded) {
    const codePoint = character.codePointAt(0)!;
    if (character === "\\") text += "\\\\";
    else if (character === "`") text += "\\x60";
    else if (character === "\t") { text += "\\t"; tagged = true; }
    else if (character === "\n") { text += "\\n"; tagged = true; }
    else if (character === "\r") { text += "\\r"; tagged = true; }
    else if (unicodeControlOrFormat.test(character)) { text += codePoint <= 0xff ? `\\x${codePoint.toString(16).padStart(2,"0").toUpperCase()}` : `\\u{${codePoint.toString(16).toUpperCase()}}`; tagged = true; }
    else text += character;
  }
  return { text, intrinsicallyTagged:tagged };
}

type PathEntry = { bytes: Buffer; role: "CURRENT" | "SOURCE" | "DESTINATION" };
function pathEntries(snapshot: ReadonlyGitSnapshot): PathEntry[] {
  const result: PathEntry[] = [];
  for (const record of snapshot.status.records ?? []) {
    if (record.sourcePathBytes) result.push({bytes:record.sourcePathBytes,role:"SOURCE"},{bytes:record.pathBytes,role:"DESTINATION"});
    else result.push({bytes:record.pathBytes,role:"CURRENT"});
  }
  for (const records of [snapshot.unstagedDiff.records,snapshot.stagedDiff.records]) for (const record of records ?? []) {
    if (record.sourcePathBytes && record.destinationPathBytes) result.push({bytes:record.sourcePathBytes,role:"SOURCE"},{bytes:record.destinationPathBytes,role:"DESTINATION"});
    else if (record.pathBytes) result.push({bytes:record.pathBytes,role:"CURRENT"});
  }
  return result;
}

function collisionHexes(snapshot: ReadonlyGitSnapshot): Set<string> {
  const byDisplay = new Map<string,Set<string>>();
  for (const entry of pathEntries(snapshot)) {
    const text=displayPath(entry.bytes).text, hex=entry.bytes.toString("hex");
    const values=byDisplay.get(text) ?? new Set<string>(); values.add(hex); byDisplay.set(text,values);
  }
  const collisions=new Set<string>();
  for (const values of byDisplay.values()) if (values.size>1) for (const value of values) collisions.add(value);
  return collisions;
}

function renderPath(bytes: Buffer, role: PathEntry["role"], collisions: Set<string>): string {
  const value=displayPath(bytes), hex=bytes.toString("hex");
  const label=role==="CURRENT"?"path-bytes-hex":role==="SOURCE"?"source-bytes-hex":"destination-bytes-hex";
  return `\`${value.text}\`${value.intrinsicallyTagged||collisions.has(hex)?` [${label}:${hex}]`:""}`;
}

export function renderStatusRecord(record: StatusPathRecord, collisions: Set<string> = new Set()): string {
  const status=`${record.indexStatus}${record.worktreeStatus}`;
  return record.sourcePathBytes ? `${status} source=${renderPath(record.sourcePathBytes,"SOURCE",collisions)} destination=${renderPath(record.pathBytes,"DESTINATION",collisions)}` : `${status} ${renderPath(record.pathBytes,"CURRENT",collisions)}`;
}
export function renderDiffRecord(record: DiffPathRecord, collisions: Set<string> = new Set()): string {
  const prefix=`${record.status}${record.score??""}`;
  return record.sourcePathBytes&&record.destinationPathBytes ? `${prefix} source=${renderPath(record.sourcePathBytes,"SOURCE",collisions)} destination=${renderPath(record.destinationPathBytes,"DESTINATION",collisions)}` : `${prefix} ${renderPath(record.pathBytes!,"CURRENT",collisions)}`;
}

function commandStatus(result: CommandProjection): string[] {
  return [
    `primary_outcome: ${result.primaryOutcome}`,
    `semantic_outcome: ${result.semanticOutcome}`,
    `stdout_limit_exceeded: ${result.stdoutLimitExceeded}`,
    `stderr_limit_exceeded: ${result.stderrLimitExceeded}`,
    `timeout_triggered: ${result.timeoutTriggered}`,
    `termination_signal: ${result.terminationSignal ?? "NONE"}`,
  ];
}
function section<T>(command: CommandProjection & { records:T[]|null }, render:(record:T)=>string): ProjectedSection {
  const state: SectionPresentationState = command.semanticOutcome==="INVALID_OUTPUT"?"INVALID":command.records===null?"INCOMPLETE":command.records.length===0?"COMPLETE_EMPTY":"COMPLETE_WITH_RECORDS";
  return { state,lines:command.records?.map(render)??[],commandStatus:commandStatus(command) };
}
export function observationStatusLines(snapshot: ReadonlyGitSnapshot): string[] {
  return ["## Observation Status",`repository_observation_completeness: ${snapshot.completeness}`,`repository_cleanliness: ${snapshot.cleanliness}`,`commit_anchor_stability: ${snapshot.headStability}`,`comparison_ref_stability: ${snapshot.comparisonRefStability}`,`alignment: ${snapshot.alignment}`];
}
export function projectReadonlyGitSnapshot(snapshot: ReadonlyGitSnapshot): ReadonlyGitMarkdownProjection {
  const collisions=collisionHexes(snapshot);
  return {
    status:section(snapshot.status,record=>renderStatusRecord(record,collisions)),
    unstagedDiff:section(snapshot.unstagedDiff,record=>renderDiffRecord(record,collisions)),
    stagedDiff:section(snapshot.stagedDiff,record=>renderDiffRecord(record,collisions)),
    observationStatus:observationStatusLines(snapshot),
  };
}
