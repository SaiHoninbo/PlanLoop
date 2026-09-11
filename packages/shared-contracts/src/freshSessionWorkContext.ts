import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import { ENGINEERING_INTENT_STATES, type EngineeringIntentState } from "./engineeringIntent.js";

/** Read-only, Cloud-authoritative discovery for a new Desktop/GPT session. */
export const FRESH_SESSION_WORK_CONTEXT_KIND = "planloop.fresh-session-work-context-resolution" as const;
export const FRESH_SESSION_WORK_CONTEXT_VERSION = 1 as const;
export const FRESH_SESSION_WORK_CONTEXT_RESOLUTIONS = [
  "FIRST_USE_ZERO_WORKSPACE",
  "FIRST_USE_ZERO_INTENT",
  "AUTO_BOUND",
  "AMBIGUOUS",
  "SESSION_PROJECT_REF_UNRESOLVED",
  "CONFLICT",
  "NOT_PROVEN",
] as const;
export type FreshSessionWorkContextResolution = typeof FRESH_SESSION_WORK_CONTEXT_RESOLUTIONS[number];
export const FRESH_SESSION_IDENTITY_CLASSIFICATIONS = ["NONE", "NEW_ONLY", "OLD_ONLY", "SAME_USER_DUAL_MATCH", "AMBIGUOUS", "NOT_PROVEN"] as const;
export type FreshSessionIdentityClassification = typeof FRESH_SESSION_IDENTITY_CLASSIFICATIONS[number];
export type FreshSessionScopeCompleteness = "COMPLETE" | "PARTIAL";

export interface FreshSessionIntentCandidate {
  readonly intentId: string;
  readonly revision: number;
  readonly state: EngineeringIntentState;
  readonly goalLinked: boolean;
  readonly updatedAt: string;
}

export interface FreshSessionIntentScope {
  readonly completeness: FreshSessionScopeCompleteness;
  readonly returnedCount: number;
  readonly truncated: boolean;
}

export interface FreshSessionWorkspaceCandidate {
  readonly workspaceId: string;
  readonly displayName: string;
  readonly intentScope: FreshSessionIntentScope;
  readonly candidates: readonly FreshSessionIntentCandidate[];
}

export interface FreshSessionWorkContextReadback {
  readonly kind: typeof FRESH_SESSION_WORK_CONTEXT_KIND;
  readonly version: typeof FRESH_SESSION_WORK_CONTEXT_VERSION;
  readonly authority: "CLOUD_AUTHORITATIVE";
  readonly source: "CLOUD_CONTROL_PLANE";
  readonly observedAt: string;
  readonly sessionId: string | null;
  readonly repositoryId: string | null;
  /** Exact caller/session binding used to constrain selection, if present. */
  readonly projectRef: string | null;
  readonly identityClassification: FreshSessionIdentityClassification;
  readonly workspaceScope: FreshSessionIntentScope;
  readonly workspaces: readonly FreshSessionWorkspaceCandidate[];
  readonly resolution: FreshSessionWorkContextResolution;
  readonly selected: { readonly workspaceId: string; readonly intentId: string } | null;
  readonly workspaceId: string | null;
  readonly selectedIntentId: string | null;
  readonly executionAuthorized: false;
  readonly contentDigest: string;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DIGEST = /^[a-f0-9]{64}$/iu;
const DISPLAY = /^[^\u0000-\u001f\u007f]{1,256}$/u;

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) if (!expected.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}
function text(value: unknown, name: string, pattern = ID): string {
  if (typeof value !== "string" || !pattern.test(value) || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`${name} is invalid`);
  return value;
}
function timestamp(value: unknown, name: string): string {
  if (typeof value !== "string" || !/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${name} is invalid`);
  return value;
}
function nonNegativeInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error(`${name} is invalid`);
  return value;
}
function parseScope(value: unknown, name: string): FreshSessionIntentScope {
  const scope = record(value, name);
  exact(scope, ["completeness", "returnedCount", "truncated"], name);
  if (scope.completeness !== "COMPLETE" && scope.completeness !== "PARTIAL") throw new Error(`${name}.completeness is invalid`);
  const returnedCount = nonNegativeInteger(scope.returnedCount, `${name}.returnedCount`);
  if (typeof scope.truncated !== "boolean") throw new Error(`${name}.truncated is invalid`);
  if (scope.completeness === "COMPLETE" && scope.truncated) throw new Error(`${name} truncation is inconsistent`);
  if (scope.completeness === "PARTIAL" && !scope.truncated) throw new Error(`${name} partial scope must be truncated`);
  return { completeness: scope.completeness, returnedCount, truncated: scope.truncated };
}
function digestFor(value: Omit<FreshSessionWorkContextReadback, "contentDigest">): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

export function createFreshSessionWorkContextReadback(input: Omit<FreshSessionWorkContextReadback, "contentDigest">): FreshSessionWorkContextReadback {
  const parsed = parseFreshSessionWorkContextReadback({ ...input, contentDigest: "0".repeat(64) }, false);
  const { contentDigest: _ignored, ...withoutDigest } = parsed;
  return { ...parsed, contentDigest: digestFor(withoutDigest) };
}

export function parseFreshSessionWorkContextReadback(input: unknown, verifyDigest = true): FreshSessionWorkContextReadback {
  const root = record(input, "FreshSessionWorkContextReadback");
  exact(root, ["kind", "version", "authority", "source", "observedAt", "sessionId", "repositoryId", "projectRef", "identityClassification", "workspaceScope", "workspaces", "resolution", "selected", "workspaceId", "selectedIntentId", "executionAuthorized", "contentDigest"], "FreshSessionWorkContextReadback");
  if (root.kind !== FRESH_SESSION_WORK_CONTEXT_KIND || root.version !== FRESH_SESSION_WORK_CONTEXT_VERSION || root.authority !== "CLOUD_AUTHORITATIVE" || root.source !== "CLOUD_CONTROL_PLANE") throw new Error("invalid fresh-session work-context authority");
  const observedAt = timestamp(root.observedAt, "observedAt");
  const sessionId = root.sessionId === null ? null : text(root.sessionId, "sessionId", UUID);
  const repositoryId = root.repositoryId === null ? null : text(root.repositoryId, "repositoryId", UUID);
  const projectRef = root.projectRef === null ? null : text(root.projectRef, "projectRef");
  if (!(FRESH_SESSION_IDENTITY_CLASSIFICATIONS as readonly string[]).includes(String(root.identityClassification))) throw new Error("invalid identity classification");
  if (!(FRESH_SESSION_WORK_CONTEXT_RESOLUTIONS as readonly string[]).includes(String(root.resolution))) throw new Error("invalid resolution");
  const workspaceScope = parseScope(root.workspaceScope, "workspaceScope");
  if (!Array.isArray(root.workspaces) || root.workspaces.length > 32 || workspaceScope.returnedCount !== root.workspaces.length) throw new Error("invalid fresh-session workspace candidates");
  const workspaces = root.workspaces.map((raw, index): FreshSessionWorkspaceCandidate => {
    const workspace = record(raw, `workspaces[${index}]`);
    exact(workspace, ["workspaceId", "displayName", "intentScope", "candidates"], `workspaces[${index}]`);
    const workspaceId = text(workspace.workspaceId, `workspaces[${index}].workspaceId`, UUID);
    const displayName = text(workspace.displayName, `workspaces[${index}].displayName`, DISPLAY);
    const intentScope = parseScope(workspace.intentScope, `workspaces[${index}].intentScope`);
    if (!Array.isArray(workspace.candidates) || workspace.candidates.length > 32 || intentScope.returnedCount !== workspace.candidates.length) throw new Error(`workspaces[${index}].candidates are invalid`);
    const candidates = workspace.candidates.map((rawCandidate, candidateIndex): FreshSessionIntentCandidate => {
      const candidate = record(rawCandidate, `workspaces[${index}].candidates[${candidateIndex}]`);
      exact(candidate, ["intentId", "revision", "state", "goalLinked", "updatedAt"], `workspaces[${index}].candidates[${candidateIndex}]`);
      const intentId = text(candidate.intentId, `workspaces[${index}].candidates[${candidateIndex}].intentId`);
      if (typeof candidate.revision !== "number" || !Number.isSafeInteger(candidate.revision) || candidate.revision < 1) throw new Error("intent revision is invalid");
      if (!(ENGINEERING_INTENT_STATES as readonly string[]).includes(String(candidate.state))) throw new Error("intent state is invalid");
      if (typeof candidate.goalLinked !== "boolean") throw new Error("goalLinked is invalid");
      return { intentId, revision: candidate.revision, state: candidate.state as EngineeringIntentState, goalLinked: candidate.goalLinked, updatedAt: timestamp(candidate.updatedAt, "updatedAt") };
    });
    return { workspaceId, displayName, intentScope, candidates };
  });
  const selected = root.selected === null ? null : (() => { const value = record(root.selected, "selected"); exact(value, ["workspaceId", "intentId"], "selected"); return { workspaceId: text(value.workspaceId, "selected.workspaceId", UUID), intentId: text(value.intentId, "selected.intentId") }; })();
  const workspaceId = root.workspaceId === null ? null : text(root.workspaceId, "workspaceId", UUID);
  const selectedIntentId = root.selectedIntentId === null ? null : text(root.selectedIntentId, "selectedIntentId");
  if ((selected === null) !== (workspaceId === null && selectedIntentId === null)) throw new Error("selected compatibility projection is inconsistent");
  if (selected && (workspaceId !== selected.workspaceId || selectedIntentId !== selected.intentId)) throw new Error("selected compatibility projection does not match selected context");
  if (root.executionAuthorized !== false) throw new Error("fresh-session readback cannot authorize execution");
  const allCandidates = workspaces.flatMap(workspace => workspace.candidates);
  if (root.resolution === "AUTO_BOUND") {
    const projectRefBound = projectRef !== null && selected !== null && selected.intentId === projectRef;
    if (!selected || (allCandidates.length !== 1 && !projectRefBound) || (projectRef !== null && !projectRefBound) || workspaceScope.completeness !== "COMPLETE" || workspaces.some(workspace => workspace.intentScope.completeness !== "COMPLETE") || !workspaces.some(workspace => workspace.workspaceId === selected.workspaceId && workspace.candidates.some(candidate => candidate.intentId === selected.intentId))) throw new Error("AUTO_BOUND requires one complete selected WorkContext or an exact projectRef binding");
  } else if (selected !== null) throw new Error("non-AUTO_BOUND resolution cannot select a WorkContext");
  if (root.resolution === "FIRST_USE_ZERO_WORKSPACE" && (workspaces.length !== 0 || workspaceScope.completeness !== "COMPLETE")) throw new Error("zero-workspace resolution requires complete empty discovery");
  if (root.resolution === "FIRST_USE_ZERO_INTENT" && (workspaces.length !== 1 || workspaces[0]!.candidates.length !== 0 || workspaces[0]!.intentScope.completeness !== "COMPLETE")) throw new Error("zero-intent resolution requires one complete empty Intent scope");
  if (root.resolution === "AMBIGUOUS" && allCandidates.length < 2) throw new Error("ambiguous resolution requires multiple candidates");
  if (root.resolution === "CONFLICT" && root.identityClassification !== "SAME_USER_DUAL_MATCH" && root.identityClassification !== "AMBIGUOUS") throw new Error("identity conflict requires an ambiguous identity classification");
  if (typeof root.contentDigest !== "string" || !DIGEST.test(root.contentDigest)) throw new Error("contentDigest is invalid");
  const parsed: FreshSessionWorkContextReadback = { kind: FRESH_SESSION_WORK_CONTEXT_KIND, version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId, repositoryId, projectRef, identityClassification: root.identityClassification as FreshSessionIdentityClassification, workspaceScope, workspaces, resolution: root.resolution as FreshSessionWorkContextResolution, selected, workspaceId, selectedIntentId, executionAuthorized: false, contentDigest: String(root.contentDigest).toLowerCase() };
  const { contentDigest: _ignored, ...withoutDigest } = parsed;
  if (verifyDigest && digestFor(withoutDigest) !== parsed.contentDigest) throw new Error("fresh-session work-context contentDigest mismatch");
  return parsed;
}
