import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import {
  type AuthoritativeGoalRepoBindingReadback,
  ENGINEERING_INTENT_STATES,
  ENGINEERING_READONLY_CONSULT_KIND,
  ENGINEERING_READONLY_CONSULT_TOOLS,
  buildEngineeringContextMatrix,
  projectGoalWorktreeBinding,
  resolveExistingDesignGuard,
  getPmOperatingContract,
  pmOperatingContractDigest,
  type ExistingDesignGuardReadback,
  type EngineeringContextMatrix,
  type PmOperatingContract,
  resolveProductReality,
  type ProductRealityReadback,
} from "@planloop/shared-contracts";
import { observeReadonlyGit, type ReadonlyGitSnapshot } from "../orchestrator/readonlyGitObservation.js";
import { projectReadonlyGitSnapshot } from "../orchestrator/readonlyGitMarkdownProjection.js";

export type EvidenceState = "PROVEN" | "UNPROVEN" | "NOT_FOUND" | "NOT_MATERIALIZED";

export interface LocalArtifactSemanticProviderOptions {
  artifactRoot: string;
  /**
   * The repository root whose Git state is observed.  This is intentionally
   * separate from artifactRoot: a PlanLoop MCP checkout is a component inside
   * the wider PlanLoop repository, while local semantic artifacts live in the
   * component directory.
   */
  repositoryRoot?: string;
  /**
   * Request-scoped, already-validated Cloud readback. This is intentionally
   * an input from the controlled transport path; no local artifact is trusted
   * to populate it.
   */
  authoritativeGoalReadback?: AuthoritativeGoalRepoBindingReadback;
  rootLabel?: string;
  maxOutputBytes?: number;
  maxItems?: number;
}

export interface SemanticProviderContext {
  provider: "LocalArtifactSemanticProvider";
  source: "local_artifact_only";
  root_label: string;
  cloud_authoritative: false;
  execution_authority: false;
  approval_authority: false;
  pm_acceptance_authority: false;
  authority: "NOT_PROVEN";
  pm_operating_contract: PmOperatingContract;
  pm_operating_contract_digest: string;
  engineering_intent_boundary: {
    states: typeof ENGINEERING_INTENT_STATES;
    ready_gate: "INTENT_READY";
    readonly_consult_kind: typeof ENGINEERING_READONLY_CONSULT_KIND;
    readonly_consult_tools: typeof ENGINEERING_READONLY_CONSULT_TOOLS;
    execution_allowed_before_ready: false;
  };
  /** Read-only product/source reality; never an authority or Goal decision. */
  product_reality: ProductRealityReadback;
  /** Evidence-backed design reality; unknown visual/runtime claims stay unknown. */
  existing_design_guard: ExistingDesignGuardReadback;
  /**
   * Bounded composition of existing local observations and optional,
   * request-scoped Cloud Goal readback.  This is a projection only: it never
   * grants execution, approval, continuation, or writer authority.
   */
  engineering_context_matrix: EngineeringContextMatrix;
}

export interface RunSummaryProjection {
  run_id: string;
  created_at: string;
  review_result: string;
  decision_outcome: string;
  route_type: string;
  recommended_next_gate: string;
  artifact_availability: string;
  handoff_footer: HandoffFooterProjection;
  source: "local_artifact_only";
  authority: "NOT_PROVEN";
}

/**
 * Existing run-artifact truth projected for Desktop / Plugin consumers. This
 * deliberately reports Chat/Turn fields as unavailable until a real provider
 * supplies them; it is not a second execution lifecycle.
 */
export interface HandoffFooterProjection {
  schema_version: 1;
  authority: "OBSERVATION_ONLY";
  role: "READONLY_OBSERVER";
  state: string;
  next_actor: string;
  goal_identity: { run_id: string };
  summary: string;
  temporal_provenance: {
    observed_at: string;
    timezone: "UTC";
    freshness_basis: "RUN_ID_CREATED_AT";
    freshness: "NOT_OBSERVABLE";
  };
  execution_surface: {
    repository: string;
    chats: readonly unknown[];
    active_chat: null;
    progress: "NOT_PROVEN";
    terminal_state: "NOT_PROVEN";
    termination_notification: "NOT_PROVEN";
  };
}

export interface RunDetailProjection extends RunSummaryProjection {
  request_summary: string;
  boundary_summary: string;
}

export interface ReviewPacketProjection {
  run_id: string;
  manifest_available: boolean;
  verification_result: string;
  checks: string[];
  final_report: string;
  handoff: string;
  bounded_summary: string;
  source: "local_artifact_only";
  authority: "NOT_PROVEN";
}

export interface GoalStateProjection {
  state: EvidenceState;
  authority: "NOT_PROVEN";
  goal_id: string | null;
  plan_id: string | null;
  slice_id: string | null;
  source: "local_artifact_only";
  note: string;
  authoritative_readback: AuthoritativeGoalReadbackProjection | null;
}

export interface AuthoritativeGoalReadbackProjection {
  authority: "CLOUD_AUTHORITATIVE";
  source: "cloud_control_plane";
  goal_id: string;
  goal_version_id: string;
  goal_version: number;
  repository_id: string;
  canonical_remote_identity: string;
  provider_state: "ACTIVE" | "BLOCKED" | "COMPLETE" | null;
  planloop_disposition: "BLOCKED_MATERIAL" | null;
  binding_id: string;
  authority_revision: number;
  bound_at: string;
  contract_digest: string;
  contract_schema_version: number;
  provider_thread: {
    provider_goal_id: string;
    provider_thread_id: string;
    reusable: boolean;
    execution_state: "ACTIVE_ATTESTED" | "TERMINAL" | "BOUND_NOT_PROVEN";
    objective: string | null;
    observed_at: string | null;
    expires_at: string | null;
    terminal_disposition: string | null;
    terminal_at: string | null;
  } | null;
}

export interface ProjectStateProjection {
  state: EvidenceState;
  source: "local_artifact_only";
  root_label: string;
  run_count: number;
  review_pack_count: number;
  latest_run_id: string | null;
  authority: "NOT_PROVEN";
  note: string;
}

export interface ImplementationGapProjection {
  chain: Array<{
    stage: "contract" | "implementation" | "consumer" | "tests" | "runtime_evidence";
    state: EvidenceState;
    evidence: string;
  }>;
  source: "local_artifact_only";
  authority: "NOT_PROVEN";
}

export interface SourceChangeSummaryProjection {
  state: EvidenceState;
  source: "local_artifact_only";
  authority: "NOT_PROVEN";
  comparison_ref: string | null;
  baseline_head: string | null;
  observed_head: string | null;
  alignment: "EQUAL" | "DIFFERENT" | "UNKNOWN";
  changed_paths: string[];
  note: string;
}

const RUN_ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{8}$/i;
const MAX_RUN_ID_LENGTH = 80;
const DEFAULT_MAX_OUTPUT_BYTES = 65_536;
const DEFAULT_MAX_ITEMS = 50;
const SAFE_STRING_LIMIT = 1_024;
const VALIDATING_TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const SENSITIVE_PATTERNS = [
  /(?:file:\/\/)?\/(?:Users|private|tmp|var\/folders|Volumes)\/[^\s<]*/i,
  /(?:^|[\s=:])\/[^\s<]+\/\.orchestrator(?:\/|\s|$)/i,
  /(?:[A-Za-z]:\\\\|\\\\\\\\)[^\s<]*/i,
  /\bsk-[a-z0-9_-]+\b/i,
  /\b(?:ghp|gho|github_pat)_[a-z0-9_]+\b/i,
  /\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+\b/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/i,
  /-----BEGIN\s+(?:RSA|OPENSSH|EC|PGP)?\s*PRIVATE KEY-----/i,
  /OPENAI_API_KEY=[^\s<]+/i,
  /(?:AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_ACCESS_KEY_ID|(?:NPM|PIP|GITLAB)_TOKEN)=[^\s<]+/i,
  /trycloudflare\.com/i,
  /\bhunter2\b/i,
  /git status --short/i,
  /(?:^|[\/\s`'\"(),;:=])(?:\.env(?:\.[^\/\s`'\"(),;]+)?|(?:credentials?|secrets?|tokens?|.*-token)\.(?:json|ya?ml|txt)|id_(?:rsa|ed25519)[^\/\s`'\"(),;]*|[^\/\s`'\"(),;]+\.(?:pem|key|p12|pfx|jks|keystore))(?:$|[\/\s`'\"(),;])/i,
] as const;

function safeText(value: unknown, fallback = "unavailable"): string {
  if (typeof value !== "string") return fallback;
  const normalized = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  if (!normalized) return fallback;
  for (const pattern of SENSITIVE_PATTERNS) {
    if (pattern.test(normalized)) return "redacted";
  }
  return normalized.slice(0, SAFE_STRING_LIMIT);
}

function safeEvidenceText(value: unknown): string {
  const text = safeText(value);
  if (/\b(?:PM_ACCEPTED|PM_PASS|AUTHORIZED|APPROVED|PROCEED|EXECUTION_READY|COMPLETE)\b/i.test(text)) {
    return "evidence-status-redacted";
  }
  return text;
}

function safeRunId(value: string): boolean {
  return value.length > 0 && value.length <= MAX_RUN_ID_LENGTH && RUN_ID_PATTERN.test(value);
}

function runTimestamp(runId: string): string {
  const iso = runObservedAt(runId);
  return iso === "unavailable" ? iso : iso.replace("T", " ").replace("Z", " UTC");
}

function runObservedAt(runId: string): string {
  if (!RUN_ID_PATTERN.test(runId)) return "unavailable";
  return `${runId.slice(0, 4)}-${runId.slice(4, 6)}-${runId.slice(6, 8)}T${runId.slice(9, 11)}:${runId.slice(11, 13)}:${runId.slice(13, 15)}Z`;
}

function handoffFooter(
  runId: string,
  reviewResult: string,
  recommendedNextGate: string,
): HandoffFooterProjection {
  return {
    schema_version: 1,
    authority: "OBSERVATION_ONLY",
    role: "READONLY_OBSERVER",
    state: reviewResult,
    next_actor: recommendedNextGate,
    goal_identity: { run_id: runId },
    summary: safeEvidenceText(`${reviewResult} / ${recommendedNextGate}`),
    temporal_provenance: {
      observed_at: runObservedAt(runId),
      timezone: "UTC",
      freshness_basis: "RUN_ID_CREATED_AT",
      freshness: "NOT_OBSERVABLE",
    },
    execution_surface: {
      repository: "local_artifact_only",
      chats: [],
      active_chat: null,
      progress: "NOT_PROVEN",
      terminal_state: "NOT_PROVEN",
      termination_notification: "NOT_PROVEN",
    },
  };
}

async function readText(filePath: string, maxBytes: number): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    if (typeof fsConstants.O_NOFOLLOW !== "number") return null;
    handle = await fs.open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > maxBytes) return null;
    const text = VALIDATING_TEXT_DECODER.decode(buffer.subarray(0, bytesRead));
    if (text.includes("\u0000") || /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return null;
    return text;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readJson(filePath: string, maxBytes: number): Promise<Record<string, unknown> | null> {
  const text = await readText(filePath, maxBytes);
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isDirectory();
  } catch {
    return false;
  }
}

const SOURCE_MANIFEST_MARKERS = new Set([
  "package.json", "pyproject.toml", "Cargo.toml", "go.mod", "composer.json",
  "pom.xml", "build.gradle", "Package.swift", "pubspec.yaml", "mix.exs",
]);
const SOURCE_DIRECTORY_MARKERS = new Set([
  "src", "app", "apps", "packages", "lib", "cmd", "server", "client",
  "backend", "frontend", "web", "ios", "android", "components",
]);
const DESIGN_MARKERS = new Set(["docs", "design", "product", "spec", "specs", "README.md"]);

/**
 * Inspect only bounded root-level names.  This deliberately avoids reading
 * source contents, recursively walking the tree, or treating an empty root
 * as greenfield proof.
 */
async function boundedRootReality(root: string): Promise<{ sourceMarkers: string[]; designMarkers: string[] }> {
  let handle: Awaited<ReturnType<typeof fs.opendir>> | undefined;
  try {
    handle = await fs.opendir(root);
    const entries: string[] = [];
    for await (const entry of handle) {
      if (entries.length >= 128) break;
      if (/^[^\u0000-\u001f\u007f]{1,256}$/u.test(entry.name)) entries.push(entry.name);
    }
    const sourceMarkers = entries.filter(name => SOURCE_MANIFEST_MARKERS.has(name) || SOURCE_DIRECTORY_MARKERS.has(name)).sort();
    const designMarkers = entries.filter(name => DESIGN_MARKERS.has(name)).sort();
    return { sourceMarkers, designMarkers };
  } catch {
    return { sourceMarkers: [], designMarkers: [] };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function directoryNames(directory: string | null, maxItems: number): Promise<string[]> {
  if (!directory) return [];
  let handle: Awaited<ReturnType<typeof fs.opendir>> | undefined;
  try {
    handle = await fs.opendir(directory);
    const names: string[] = [];
    for await (const entry of handle) {
      if (entry.isDirectory() && safeRunId(entry.name)) names.push(entry.name);
      if (names.length >= maxItems) break;
    }
    return names.sort((left, right) => right.localeCompare(left)).slice(0, maxItems);
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function scalar(record: Record<string, unknown> | null, key: string): string {
  return safeText(record?.[key]);
}

function firstHeading(text: string | null): string {
  if (!text) return "unavailable";
  const heading = text.split("\n").map(line => line.trim()).find(line => /^#+\s+/.test(line));
  return safeText(heading?.replace(/^#+\s+/, ""));
}

function boundedLines(text: string | null, prefixes: readonly string[]): string {
  if (!text) return "unavailable";
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean)
    .filter(line => prefixes.some(prefix => line.startsWith(prefix))).slice(0, 2);
  return safeText(lines.join(" "));
}

function boundedBullets(text: string | null, heading: string, maxItems: number): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  const start = lines.findIndex(line => line.trim() === heading);
  if (start < 0) return [];
  const result: string[] = [];
  for (let index = start + 1; index < lines.length && result.length < maxItems; index += 1) {
    const line = lines[index]?.trim() ?? "";
    if (line.startsWith("#")) break;
    if (line.startsWith("- ")) result.push(safeText(line.slice(2)));
  }
  return result;
}

function commandOutput(command: { semanticOutputUsable: boolean; stdout: Buffer }): string | null {
  if (!command.semanticOutputUsable) return null;
  const value = command.stdout.toString("utf8").trim();
  return value.length > 0 && !value.includes("\0") && !value.includes("�") ? value : null;
}

function localObservationProvenance(snapshot: ReadonlyGitSnapshot | null) {
  if (!snapshot) return null;
  return {
    sourceReference: "local.readonly.git.observation",
    sourceRevision: commandOutput(snapshot.headBefore),
    // The observation itself carries a wall-clock timestamp, but including it
    // in the matrix would make an otherwise identical projection change its
    // digest on every read.  Stable revision/status evidence is sufficient for
    // this deterministic projection; callers can use the surrounding tool
    // observation metadata when they need the exact observation time.
    observedAt: null,
    payloadDigest: snapshot.statusDigest ?? null,
  };
}

function cloudReadbackProvenance(readback: AuthoritativeGoalRepoBindingReadback) {
  return {
    sourceReference: "cloud.control_plane.goal-repository-binding-readback",
    sourceRevision: readback.binding.authorityRevision,
    observedAt: readback.binding.boundAt,
    payloadDigest: readback.goalVersion.contractDigest,
  };
}

export class LocalArtifactSemanticProvider {
  readonly artifactRoot: string;
  readonly repositoryRoot: string;
  readonly authoritativeGoalReadback?: AuthoritativeGoalRepoBindingReadback;
  readonly rootLabel: string;
  readonly maxOutputBytes: number;
  readonly maxItems: number;

  constructor(options: LocalArtifactSemanticProviderOptions) {
    if (!options.artifactRoot || !path.isAbsolute(options.artifactRoot)) {
      throw new Error("artifactRoot must be an absolute path");
    }
    const repositoryRoot = options.repositoryRoot ?? options.artifactRoot;
    if (!repositoryRoot || !path.isAbsolute(repositoryRoot)) {
      throw new Error("repositoryRoot must be an absolute path");
    }
    this.artifactRoot = path.resolve(options.artifactRoot);
    this.repositoryRoot = path.resolve(repositoryRoot);
    this.authoritativeGoalReadback = options.authoritativeGoalReadback;
    const relativeArtifactRoot = path.relative(this.repositoryRoot, this.artifactRoot);
    if (
      relativeArtifactRoot === ".." ||
      relativeArtifactRoot.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativeArtifactRoot)
    ) {
      throw new Error("artifactRoot must be within repositoryRoot");
    }
    this.rootLabel = safeText(options.rootLabel, "PLANLOOP").slice(0, 128);
    const requestedOutput = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const requestedItems = options.maxItems ?? DEFAULT_MAX_ITEMS;
    this.maxOutputBytes = Number.isFinite(requestedOutput) ? Math.max(1_024, Math.floor(requestedOutput)) : DEFAULT_MAX_OUTPUT_BYTES;
    this.maxItems = Number.isFinite(requestedItems) ? Math.max(1, Math.min(Math.floor(requestedItems), 100)) : DEFAULT_MAX_ITEMS;
  }

  private runsRoot(): string { return path.join(this.artifactRoot, ".orchestrator", "runs"); }
  private reviewPacksRoot(): string { return path.join(this.artifactRoot, ".orchestrator", "review-packs"); }

  private async safeExists(relativePath: string): Promise<boolean> {
    const file = await this.safePath(relativePath);
    return file ? exists(file) : false;
  }

  private async canonicalRoots(): Promise<{ artifactRoot: string; repositoryRoot: string } | null> {
    const [artifactRoot, repositoryRoot] = await Promise.all([
      fs.realpath(this.artifactRoot).catch(() => null),
      fs.realpath(this.repositoryRoot).catch(() => null),
    ]);
    if (!artifactRoot || !repositoryRoot) return null;
    const [artifactStat, repositoryStat] = await Promise.all([
      fs.stat(artifactRoot).catch(() => null),
      fs.stat(repositoryRoot).catch(() => null),
    ]);
    if (!artifactStat?.isDirectory() || !repositoryStat?.isDirectory()) return null;
    const relativeArtifactRoot = path.relative(repositoryRoot, artifactRoot);
    if (
      relativeArtifactRoot === ".." ||
      relativeArtifactRoot.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativeArtifactRoot)
    ) return null;
    return { artifactRoot, repositoryRoot };
  }

  private async safePath(relativePath: string): Promise<string | null> {
    const roots = await this.canonicalRoots();
    if (!roots) return null;
    const root = roots.artifactRoot;
    const candidate = path.resolve(root, relativePath);
    const canonical = await fs.realpath(candidate).catch(() => null);
    if (!canonical) return null;
    const relative = path.relative(root, canonical);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
    return canonical;
  }

  private async safeReadText(relativePath: string): Promise<string | null> {
    const file = await this.safePath(relativePath);
    return file ? readText(file, this.maxOutputBytes) : null;
  }

  private async safeReadJson(relativePath: string): Promise<Record<string, unknown> | null> {
    const file = await this.safePath(relativePath);
    return file ? readJson(file, this.maxOutputBytes) : null;
  }

  /**
   * Compose the existing readonly Git observation and (when supplied through
   * the controlled transport) the validated Cloud Goal readback into the
   * shared EngineeringContextMatrix contract.  No local artifact, branch
   * name, or worktree path is allowed to stand in for authoritative identity.
   */
  private async engineeringContextMatrix(): Promise<EngineeringContextMatrix> {
    let gitObservation: ReadonlyGitSnapshot | null = null;
    try {
      gitObservation = await observeReadonlyGit({ rootPath: this.repositoryRoot, comparisonRef: "HEAD" });
    } catch {
      gitObservation = null;
    }

    const readback = this.authoritativeGoalReadback;
    const localProvenance = localObservationProvenance(gitObservation);
    const cloudProvenance = readback
      ? cloudReadbackProvenance(readback)
      : null;
    const coherent = gitObservation?.observationCoherence === "COHERENT";
    const complete = gitObservation?.completeness === "COMPLETE";
    const visibility = gitObservation === null
      ? readback
        ? { status: "PARTIAL" as const, value: "IDENTIFIED_ONLY" as const, provenance: cloudProvenance }
        : { status: "UNAVAILABLE" as const, value: "UNAVAILABLE" as const, provenance: null }
      : coherent
        ? { status: "PROVEN" as const, value: "FRESH_READ" as const, provenance: localProvenance }
        : { status: "PARTIAL" as const, value: "PARTIAL_READ" as const, provenance: localProvenance };
    const freshness = coherent
      ? "FRESH" as const
      : gitObservation?.headStability === "CHANGED" || gitObservation?.comparisonRefStability === "CHANGED"
        ? "STALE" as const
        : "NOT_PROVEN" as const;
    const evidenceSummary = gitObservation === null
      ? { status: "NOT_PROVEN" as const, value: { provenance: "NOT_PROVEN" as const, freshness: "NOT_PROVEN" as const, coverage: "NOT_PROVEN" as const, applicability: "NOT_PROVEN" as const, verification: "NOT_PROVEN" as const, runtimeExecution: "NOT_PROVEN" as const }, provenance: null }
      : {
        status: coherent ? "PROVEN" as const : complete ? "PARTIAL" as const : "NOT_PROVEN" as const,
        value: {
          provenance: coherent ? "PROVEN" as const : complete ? "PARTIAL" as const : "NOT_PROVEN" as const,
          freshness,
          coverage: complete ? "COMPLETE" as const : "PARTIAL" as const,
          applicability: "NOT_PROVEN" as const,
          verification: "NOT_PROVEN" as const,
          runtimeExecution: "NOT_PROVEN" as const,
        },
        provenance: localProvenance,
      };

    const workIdentity = readback
      ? {
        status: "PROVEN" as const,
        value: {
          goalId: readback.goal.goalId,
          goalVersionId: readback.goalVersion.goalVersionId,
          sessionId: readback.binding.sessionId,
          repositoryBindingId: readback.binding.bindingId,
        },
        provenance: cloudProvenance,
      }
      : { status: "NOT_PROVEN" as const, value: null, provenance: null };

    const authoritySummary = readback
      ? {
        status: "PROVEN" as const,
        value: {
          pm: "NOT_PROVEN" as const,
          goal: "AUTHORIZED" as const,
          writer: "NOT_PROVEN" as const,
          reviewer: "NOT_PROVEN" as const,
          runtime: "NOT_PROVEN" as const,
          observedExecutionAuthorization: "NOT_PROVEN" as const,
        },
        provenance: cloudProvenance,
      }
      : {
        status: "NOT_PROVEN" as const,
        value: {
          pm: "NOT_PROVEN" as const,
          goal: "NOT_PROVEN" as const,
          writer: "NOT_PROVEN" as const,
          reviewer: "NOT_PROVEN" as const,
          runtime: "NOT_PROVEN" as const,
          observedExecutionAuthorization: "NOT_PROVEN" as const,
        },
        provenance: null,
      };

    const branch = gitObservation ? commandOutput(gitObservation.branch) : null;
    const head = gitObservation ? commandOutput(gitObservation.headBefore) : null;
    const environmentValue: { repositoryId?: string; branch?: string; head?: string } = {};
    if (readback) environmentValue.repositoryId = readback.binding.repositoryId;
    if (branch) environmentValue.branch = branch;
    if (head) environmentValue.head = head;
    const environmentBinding = Object.keys(environmentValue).length === 0
      ? { status: "NOT_PROVEN" as const, value: null, provenance: null }
      : {
        status: coherent ? "PROVEN" as const : "PARTIAL" as const,
        value: environmentValue,
        provenance: coherent ? localProvenance : localProvenance,
      };

    const observedWorktreeIdentity = gitObservation?.worktreeIdentity
      ? {
        status: gitObservation.worktreeIdentity.status,
        pathDigest: gitObservation.worktreeIdentity.pathDigest,
        device: gitObservation.worktreeIdentity.device,
        inode: gitObservation.worktreeIdentity.inode,
      }
      : { status: "NOT_PROVEN" as const, pathDigest: null, device: null, inode: null };
    const goalWorktreeBinding = readback
      ? projectGoalWorktreeBinding({
        goalId: readback.goal.goalId,
        repositoryId: readback.binding.repositoryId,
        bindingId: readback.binding.bindingId,
        boundGoalId: readback.binding.goalId,
        boundRepositoryId: readback.binding.repositoryId,
        boundWorktreeIdentity: readback.repositoryLocation
          ? {
            status: "PROVEN" as const,
            pathDigest: readback.repositoryLocation.pathDigest,
            device: null,
            inode: null,
            locationRevision: readback.repositoryLocation.locationRevision,
          }
          : null,
        observedWorktreeIdentity,
        freshness: coherent ? "FRESH" : "NOT_PROVEN",
        provenance: "COMPOSED",
      }).status
      : "NOT_PROVEN" as const;

    return buildEngineeringContextMatrix({
      workIdentity,
      engineeringVisibility: visibility,
      evidenceSummary,
      authoritySummary,
      environmentBinding,
      correlation: readback ? {
        currentGoalVersionId: readback.goalVersion.goalVersionId,
        authorityGoalVersionId: readback.goalVersion.goalVersionId,
        currentRepositoryBindingId: readback.binding.bindingId,
        authorityRepositoryBindingId: readback.binding.bindingId,
      } : undefined,
      repositoryReality: {
        observationCoherence: gitObservation?.observationCoherence ?? "NOT_PROVEN",
        worktreeIdentity: gitObservation?.worktreeIdentity?.status ?? "NOT_PROVEN",
        goalWorktreeBinding,
      },
    });
  }

  async context(): Promise<SemanticProviderContext> {
    const productReality = await this.productReality();
    const existingDesignGuard = await this.existingDesignGuard(productReality);
    const engineeringContextMatrix = await this.engineeringContextMatrix();
    return {
      provider: "LocalArtifactSemanticProvider",
      source: "local_artifact_only",
      root_label: this.rootLabel,
      cloud_authoritative: false,
      execution_authority: false,
      approval_authority: false,
      pm_acceptance_authority: false,
      authority: "NOT_PROVEN",
      pm_operating_contract: getPmOperatingContract(),
      pm_operating_contract_digest: pmOperatingContractDigest(),
      engineering_intent_boundary: {
        states: ENGINEERING_INTENT_STATES,
        ready_gate: "INTENT_READY",
        readonly_consult_kind: ENGINEERING_READONLY_CONSULT_KIND,
        readonly_consult_tools: ENGINEERING_READONLY_CONSULT_TOOLS,
        execution_allowed_before_ready: false,
      },
      product_reality: productReality,
      existing_design_guard: existingDesignGuard,
      engineering_context_matrix: engineeringContextMatrix,
    };
  }

  /**
   * Resolve product reality from the existing readonly Git observation and a
   * bounded root-level source/design shape.  Missing PlanLoop artifacts are
   * intentionally represented as NOT_PROVEN; they can never prove greenfield.
   */
  async productReality(): Promise<ProductRealityReadback> {
    const observedAt = new Date().toISOString();
    const root = await this.canonicalRoots();
    if (!root) {
      return resolveProductReality({
        source: "LOCAL_READONLY_GIT",
        observedAt,
        repositoryIdentity: {
          status: "NOT_PROVEN",
          repositoryId: null,
          remoteIdentity: null,
          branch: null,
          head: null,
          cleanliness: "UNKNOWN",
          provenance: null,
        },
        planloopContinuity: "NOT_PROVEN",
        evidence: [{
          kind: "REPOSITORY_IDENTITY",
          status: "NOT_PROVEN",
          sourceReference: "local.readonly.repository",
          sourceRevision: null,
          observedAt,
          payloadDigest: null,
          detail: "repository root is unavailable",
        }],
      });
    }

    let gitObservation: Awaited<ReturnType<typeof observeReadonlyGit>> | null = null;
    try {
      gitObservation = await observeReadonlyGit({ rootPath: root.repositoryRoot, comparisonRef: "HEAD" });
    } catch {
      gitObservation = null;
    }
    const shape = await boundedRootReality(root.repositoryRoot);
    const sourceDirectoryCount = shape.sourceMarkers.filter(marker => SOURCE_DIRECTORY_MARKERS.has(marker)).length;
    const sourceManifestCount = shape.sourceMarkers.filter(marker => SOURCE_MANIFEST_MARKERS.has(marker)).length;
    const meaningfulSource = sourceDirectoryCount >= 2 || (sourceDirectoryCount >= 1 && sourceManifestCount >= 1);
    const meaningfulDesign = shape.designMarkers.includes("docs") || shape.designMarkers.includes("design") || shape.designMarkers.includes("product") || (shape.designMarkers.includes("README.md") && meaningfulSource);
    const branch = gitObservation?.branch.semanticOutputUsable ? gitObservation.branch.stdout.toString("utf8").trim() || null : null;
    const head = gitObservation?.headBefore.semanticOutputUsable ? gitObservation.headBefore.stdout.toString("utf8").trim() || null : null;
    const identityStatus = gitObservation?.observationCoherence === "COHERENT" ? "PROVEN" as const : gitObservation ? "PARTIAL" as const : "NOT_PROVEN" as const;
    const evidenceObservedAt = gitObservation?.observedAt ?? observedAt;
    const evidence = [
      {
        kind: "REPOSITORY_IDENTITY" as const,
        status: identityStatus,
        sourceReference: "local.readonly.git.observation",
        sourceRevision: head,
        observedAt: evidenceObservedAt,
        payloadDigest: gitObservation?.statusDigest ?? null,
        detail: gitObservation ? `Git repository observed with ${gitObservation.cleanliness.toLowerCase()} working tree` : "Git repository observation unavailable",
      },
      {
        kind: "SOURCE_STRUCTURE" as const,
        status: meaningfulSource ? "PROVEN" as const : "NOT_PROVEN" as const,
        sourceReference: "local.readonly.root.shape",
        sourceRevision: head,
        observedAt,
        payloadDigest: null,
        detail: meaningfulSource ? `bounded markers: ${shape.sourceMarkers.slice(0, 16).join(", ")}` : "no bounded meaningful source structure was observed",
      },
      {
        kind: "DESIGN_ARTIFACT" as const,
        status: meaningfulDesign ? "PROVEN" as const : "NOT_PROVEN" as const,
        sourceReference: "local.readonly.root.shape",
        sourceRevision: head,
        observedAt,
        payloadDigest: null,
        detail: meaningfulDesign ? `bounded design markers: ${shape.designMarkers.slice(0, 16).join(", ")}` : "no bounded design artifact signal was observed",
      },
      {
        kind: "PLANLOOP_CONTINUITY" as const,
        status: "NOT_PROVEN" as const,
        sourceReference: "local.planloop.continuity",
        sourceRevision: null,
        observedAt,
        payloadDigest: null,
        detail: "local semantic artifacts do not establish Cloud-authoritative continuity",
      },
    ];
    return resolveProductReality({
      source: "LOCAL_READONLY_GIT",
      observedAt,
      repositoryIdentity: {
        status: identityStatus,
        repositoryId: null,
        remoteIdentity: null,
        branch,
        head,
        cleanliness: gitObservation?.cleanliness ?? "UNKNOWN",
        provenance: gitObservation ? {
          sourceReference: "local.readonly.git.observation",
          sourceRevision: head,
          observedAt: evidenceObservedAt,
          payloadDigest: gitObservation.statusDigest ?? null,
        } : null,
      },
      planloopContinuity: "NOT_PROVEN",
      evidence,
    });
  }

  /**
   * Project only bounded, local design signals.  Root markers can establish
   * that a mature product has source or design artifacts, but they do not
   * establish rendered UX, interaction behavior, responsive behavior, or
   * navigation semantics.  Those claims therefore remain PARTIAL or
   * NOT_PROVEN until an independent runtime/design observation is supplied.
   */
  async existingDesignGuard(productReality?: ProductRealityReadback): Promise<ExistingDesignGuardReadback> {
    const reality = productReality ?? await this.productReality();
    const observedAt = reality.observedAt;
    const root = await this.canonicalRoots();
    if (!root) {
      return resolveExistingDesignGuard({
        product_reality: reality,
        observed_at: observedAt,
        evidence: [],
        invariants: [{
          id: "design.reality.available",
          status: "NOT_PROVEN",
          claim: "Existing design reality is available for this repository.",
          evidence_domains: ["DESIGN_ARTIFACT"],
          evidence_refs: [],
          known_constraints: ["Repository root is unavailable to the readonly provider."],
          runtime_verification_required: true,
        }],
        surfaces: [],
      });
    }

    const shape = await boundedRootReality(root.repositoryRoot);
    const head = reality.repositoryIdentity.head;
    const sourceObservedAt = reality.repositoryIdentity.provenance?.observedAt ?? observedAt;
    const sourceRevision = head;
    const sourceMarkers = shape.sourceMarkers.slice(0, 16);
    const designMarkers = shape.designMarkers.slice(0, 16);
    const sourcePresent = sourceMarkers.length > 0;
    const designArtifactPresent = designMarkers.length > 0;
    const configurationPresent = shape.sourceMarkers.some(marker => SOURCE_MANIFEST_MARKERS.has(marker));

    const evidence = [
      {
        domain: "DESIGN_ARTIFACT" as const,
        status: designArtifactPresent ? "PARTIAL" as const : "NOT_PROVEN" as const,
        source_reference: "local.design.artifact-markers",
        source_revision: sourceRevision,
        observed_at: observedAt,
        payload_digest: null,
        detail: designArtifactPresent
          ? `bounded root markers observed: ${designMarkers.join(", ")}`
          : "no bounded design artifact marker was observed",
      },
      {
        domain: "SOURCE_IMPLEMENTATION" as const,
        status: sourcePresent ? "PARTIAL" as const : "NOT_PROVEN" as const,
        source_reference: "local.design.source-markers",
        source_revision: sourceRevision,
        observed_at: sourceObservedAt,
        payload_digest: reality.repositoryIdentity.provenance?.payloadDigest ?? null,
        detail: sourcePresent
          ? `bounded source markers observed: ${sourceMarkers.join(", ")}; source shape does not prove rendered UX`
          : "no bounded source marker was observed",
      },
      {
        domain: "RUNTIME_SURFACE" as const,
        status: "NOT_PROVEN" as const,
        source_reference: "local.design.runtime-surface",
        source_revision: sourceRevision,
        observed_at: observedAt,
        payload_digest: null,
        detail: "No rendered runtime surface was inspected by the readonly MCP provider",
      },
      {
        domain: "PRODUCT_CONFIGURATION" as const,
        status: configurationPresent ? "PARTIAL" as const : "NOT_PROVEN" as const,
        source_reference: "local.design.product-configuration",
        source_revision: sourceRevision,
        observed_at: observedAt,
        payload_digest: null,
        detail: configurationPresent
          ? "A bounded source manifest marker was observed; visual configuration remains unverified"
          : "no bounded product configuration marker was observed",
      },
      {
        domain: "RESPONSIVE_BEHAVIOR" as const,
        status: "NOT_PROVEN" as const,
        source_reference: "local.design.responsive-behavior",
        source_revision: sourceRevision,
        observed_at: observedAt,
        payload_digest: null,
        detail: "Responsive behavior requires runtime or design artifact verification",
      },
      {
        domain: "INTERACTION_PATTERN" as const,
        status: "NOT_PROVEN" as const,
        source_reference: "local.design.interaction-pattern",
        source_revision: sourceRevision,
        observed_at: observedAt,
        payload_digest: null,
        detail: "Interaction patterns were not inferred from names or source markers",
      },
      {
        domain: "NAVIGATION_INFORMATION_ARCHITECTURE" as const,
        status: "NOT_PROVEN" as const,
        source_reference: "local.design.navigation-ia",
        source_revision: sourceRevision,
        observed_at: observedAt,
        payload_digest: null,
        detail: "Navigation and information architecture require explicit evidence",
      },
      {
        domain: "DESIGN_SYSTEM_OR_COMPONENT_PATTERN" as const,
        status: "NOT_PROVEN" as const,
        source_reference: "local.design.component-pattern",
        source_revision: sourceRevision,
        observed_at: observedAt,
        payload_digest: null,
        detail: "Component naming alone does not prove a design-system pattern",
      },
    ];

    const invariants = [
      {
        id: "design.source_surface.present",
        status: sourcePresent ? "PARTIAL" as const : "NOT_PROVEN" as const,
        claim: "A bounded source surface exists for an existing product.",
        evidence_domains: ["SOURCE_IMPLEMENTATION"] as const,
        evidence_refs: ["local.design.source-markers"],
        known_constraints: ["Source structure does not prove the current rendered design or interaction behavior."],
        runtime_verification_required: false,
      },
      {
        id: "design.artifact.signal.present",
        status: designArtifactPresent ? "PARTIAL" as const : "NOT_PROVEN" as const,
        claim: "A bounded design-artifact signal exists for an existing product.",
        evidence_domains: ["DESIGN_ARTIFACT"] as const,
        evidence_refs: ["local.design.artifact-markers"],
        known_constraints: ["Marker presence does not prove that the artifact is current or complete."],
        runtime_verification_required: true,
      },
      {
        id: "design.runtime_visual_behavior.verified",
        status: "NOT_PROVEN" as const,
        claim: "Rendered visual, responsive, and interaction behavior is verified.",
        evidence_domains: ["RUNTIME_SURFACE", "RESPONSIVE_BEHAVIOR", "INTERACTION_PATTERN"] as const,
        evidence_refs: [
          "local.design.runtime-surface",
          "local.design.responsive-behavior",
          "local.design.interaction-pattern",
        ],
        known_constraints: ["No runtime surface was available to this readonly projection."],
        runtime_verification_required: true,
      },
    ];

    const surfaces: Array<{
      surface_identity: string;
      evidence_status: "PARTIAL";
      evidence_sources: string[];
      known_constraints: string[];
      runtime_verification_required: boolean;
    }> = [];
    if (await isDirectory(path.join(root.repositoryRoot, "components", "planloop-mcp"))) {
      surfaces.push({
        surface_identity: "PlanLoopMCP",
        evidence_status: "PARTIAL",
        evidence_sources: ["local.design.source-markers", "local.design.runtime-surface"],
        known_constraints: ["MCP source/console surface is observed; rendered UX and interaction behavior are not verified."],
        runtime_verification_required: true,
      });
    }
    if (await isDirectory(path.join(root.repositoryRoot, "apps", "desktop-macos", "Sources", "PlanLoopDesktop"))) {
      surfaces.push({
        surface_identity: "PlanLoopDesktop",
        evidence_status: "PARTIAL",
        evidence_sources: ["local.design.source-markers", "local.design.runtime-surface"],
        known_constraints: ["Desktop source surface is observed; runtime rendering and responsive behavior are not verified."],
        runtime_verification_required: true,
      });
    }

    return resolveExistingDesignGuard({
      product_reality: reality,
      observed_at: observedAt,
      evidence,
      invariants,
      surfaces,
    });
  }

  async runsList(limit = this.maxItems): Promise<{ runs: RunSummaryProjection[]; truncated: boolean }> {
    const requested = Math.min(Math.max(1, limit), this.maxItems);
    const runsRoot = await this.safePath(path.join(".orchestrator", "runs"));
    const runIds = await directoryNames(runsRoot, requested + 1);
    const runs = (await Promise.all(runIds.map(runId => this.runGet(runId)))).filter(
      (run): run is RunDetailProjection => run !== null,
    ).map(({ request_summary: _request, boundary_summary: _boundary, ...summary }) => summary).slice(0, requested);
    return { runs, truncated: runIds.length > requested };
  }

  async runGet(runId: string): Promise<RunDetailProjection | null> {
    if (!safeRunId(runId)) return null;
    const runDir = await this.safePath(path.join(".orchestrator", "runs", runId));
    if (!runDir || !(await isDirectory(runDir))) return null;
    const [review, decision, handoff, request, prep] = await Promise.all([
      this.safeReadJson(path.join(".orchestrator", "runs", runId, "codex-plan-review-summary.json")),
      this.safeReadJson(path.join(".orchestrator", "runs", runId, "codex-plan-review-decision.json")),
      this.safeReadJson(path.join(".orchestrator", "runs", runId, "codex-plan-review-handoff.json")),
      this.safeReadText(path.join(".orchestrator", "runs", runId, "request.md")),
      this.safeReadText(path.join(".orchestrator", "runs", runId, "execution-prep-handoff.md")),
    ]);
    const artifactCount = [
      await this.safeExists(path.join(".orchestrator", "runs", runId, "request.md")),
      review !== null,
      decision !== null,
      handoff !== null,
      await this.safeExists(path.join(".orchestrator", "runs", runId, "execution-prep-handoff.md")),
    ].filter(Boolean).length;
    const reviewResult = safeEvidenceText(scalar(review, "review_result"));
    const recommendedNextGate = safeEvidenceText(
      decision?.recommended_next_gate ?? review?.recommended_next_gate,
    );
    return {
      run_id: runId,
      created_at: runTimestamp(runId),
      review_result: reviewResult,
      decision_outcome: safeEvidenceText(scalar(decision, "decision_outcome")),
      route_type: safeEvidenceText(scalar(handoff, "route_type")),
      recommended_next_gate: recommendedNextGate,
      artifact_availability: `${artifactCount}/5 artifacts available`,
      handoff_footer: handoffFooter(runId, reviewResult, recommendedNextGate),
      source: "local_artifact_only",
      authority: "NOT_PROVEN",
      request_summary: firstHeading(request),
      boundary_summary: boundedLines(prep, [
        "This artifact is",
        "It does not authorize",
        "Human approval and a separate execution gate are required",
        "route_reason:",
      ]),
    };
  }

  async reviewPacketGet(runId: string): Promise<ReviewPacketProjection | null> {
    if (!safeRunId(runId)) return null;
    const reviewDir = await this.safePath(path.join(".orchestrator", "review-packs", runId));
    if (!reviewDir || !(await isDirectory(reviewDir))) return null;
    const [manifest, verification, handoff, finalReport] = await Promise.all([
      this.safeReadJson(path.join(".orchestrator", "review-packs", runId, "review-pack-manifest.json")),
      this.safeReadText(path.join(".orchestrator", "review-packs", runId, "verification.md")),
      this.safeReadText(path.join(".orchestrator", "review-packs", runId, "handoff-snapshot.md")),
      this.safeReadText(path.join(".orchestrator", "review-packs", runId, "final-report-reference.md")),
    ]);
    const resultLine = finalReport?.match(/^result:\s*(.+)$/im)?.[1] ?? null;
    const stateLine = finalReport?.match(/^formal_state:\s*(.+)$/im)?.[1] ?? null;
    return {
      run_id: runId,
      manifest_available: manifest?.review_pack_version === 1 && manifest.run_id === runId,
      verification_result: safeEvidenceText(verification?.match(/^## Verification Result\s*\n\s*(.+)$/im)?.[1]),
      checks: boundedBullets(verification, "## Checks Passed", this.maxItems),
      final_report: safeEvidenceText([resultLine, stateLine].filter(Boolean).join(" / ")),
      handoff: boundedLines(handoff, [
        "This snapshot is reviewer-facing context only.",
        "It does not modify upstream handoff artifacts",
        "A final report remains evidence only.",
      ]),
      bounded_summary: boundedLines(verification, [
        "This is export-time verification evidence",
        "It is not execution authorization",
        "It does not infer changed source files",
      ]),
      source: "local_artifact_only",
      authority: "NOT_PROVEN",
    };
  }

  async goalState(): Promise<GoalStateProjection> {
    const readback = this.authoritativeGoalReadback;
    if (readback) {
      return {
        state: "PROVEN",
        authority: "NOT_PROVEN",
        goal_id: readback.goal.goalId,
        plan_id: null,
        slice_id: null,
        source: "local_artifact_only",
        note: "Validated request-scoped readback of a Cloud-authoritative Goal repository binding; MCP remains non-authoritative.",
        authoritative_readback: {
          authority: "CLOUD_AUTHORITATIVE",
          source: "cloud_control_plane",
          goal_id: readback.goal.goalId,
          goal_version_id: readback.goalVersion.goalVersionId,
          goal_version: readback.goalVersion.goalVersion,
          repository_id: readback.binding.repositoryId,
          canonical_remote_identity: readback.binding.canonicalRemoteIdentity,
          provider_state: readback.goal.providerState,
          planloop_disposition: readback.goal.planloopDisposition,
          binding_id: readback.binding.bindingId,
          authority_revision: readback.binding.authorityRevision,
          bound_at: readback.binding.boundAt,
          contract_digest: readback.goalVersion.contractDigest,
          contract_schema_version: readback.goalVersion.contractSchemaVersion,
          provider_thread: readback.providerThread ? {
            provider_goal_id: readback.providerThread.providerGoalId,
            provider_thread_id: readback.providerThread.providerThreadId,
            reusable: readback.providerThread.reusable,
            execution_state: readback.providerThread.executionState,
            objective: readback.providerThread.objective,
            observed_at: readback.providerThread.observedAt,
            expires_at: readback.providerThread.expiresAt,
            terminal_disposition: readback.providerThread.terminalDisposition,
            terminal_at: readback.providerThread.terminalAt,
          } : null,
        },
      };
    }
    return {
      state: "NOT_MATERIALIZED",
      authority: "NOT_PROVEN",
      goal_id: null,
      plan_id: null,
      slice_id: null,
      source: "local_artifact_only",
      note: "No verified request-scoped Cloud Goal readback is available; local artifacts do not establish a live Cloud Goal, Plan, Slice, or GoalRepoBinding.",
      authoritative_readback: null,
    };
  }

  async projectState(): Promise<ProjectStateProjection> {
    const [runs, reviewPacks] = await Promise.all([
      directoryNames(await this.safePath(path.join(".orchestrator", "runs")), this.maxItems),
      directoryNames(await this.safePath(path.join(".orchestrator", "review-packs")), this.maxItems),
    ]);
    return {
      state: runs.length > 0 || reviewPacks.length > 0 ? "PROVEN" : "NOT_FOUND",
      source: "local_artifact_only",
      root_label: this.rootLabel,
      run_count: runs.length,
      review_pack_count: reviewPacks.length,
      latest_run_id: runs[0] ?? null,
      authority: "NOT_PROVEN",
      note: "Project state is a bounded local-artifact projection; it is not authoritative Cloud state.",
    };
  }

  async implementationGap(): Promise<ImplementationGapProjection> {
    const paths: Array<[ImplementationGapProjection["chain"][number]["stage"], string, string]> = [
      ["contract", "docs/planloop-product-boundary.md", "tracked PlanLoop boundary contract"],
      ["implementation", "src", "MCP source directory"],
      ["consumer", "src/index.ts", "MCP server registration consumer"],
      ["tests", "tests", "MCP test directory"],
      ["runtime_evidence", ".mcp-runtime", "device-local runtime evidence directory"],
    ];
    const chain = await Promise.all(paths.map(async ([stage, relative, evidence]) => ({
      stage,
      state: ((await this.safePath(relative)) !== null ? "PROVEN" : "NOT_FOUND") as EvidenceState,
      evidence,
    })));
    return { chain, source: "local_artifact_only", authority: "NOT_PROVEN" };
  }

  async sourceChangeSummary(input: { baselineHead?: string; comparisonRef?: string } = {}): Promise<SourceChangeSummaryProjection> {
    const baselineHead = input.baselineHead?.trim() || null;
    const comparisonRef = input.comparisonRef?.trim() || null;
    if (!baselineHead || !comparisonRef) {
      return {
        state: "UNPROVEN",
        source: "local_artifact_only",
        authority: "NOT_PROVEN",
        comparison_ref: comparisonRef,
        baseline_head: baselineHead,
        observed_head: null,
        alignment: "UNKNOWN",
        changed_paths: [],
        note: "An explicit baseline_head and comparison_ref are required; no comparison was guessed.",
      };
    }
    try {
      const roots = await this.canonicalRoots();
      if (!roots) throw new Error("SEMANTIC_ROOT_BOUNDARY_UNRESOLVED");
      const snapshot = await observeReadonlyGit({ rootPath: roots.repositoryRoot, comparisonRef });
      const projection = projectReadonlyGitSnapshot(snapshot);
      const observedHead = snapshot.headBefore.semanticOutputUsable
        ? snapshot.headBefore.stdout.toString("utf8").trim()
        : null;
      const changedPaths = [
        ...projection.status.lines,
        ...projection.unstagedDiff.lines,
        ...projection.stagedDiff.lines,
      ].slice(0, this.maxItems).map(value => safeText(value));
      const equal = observedHead !== null && observedHead === baselineHead;
      return {
        state: snapshot.completeness === "COMPLETE" ? "PROVEN" : "UNPROVEN",
        source: "local_artifact_only",
        authority: "NOT_PROVEN",
        comparison_ref: safeText(comparisonRef),
        baseline_head: safeText(baselineHead),
        observed_head: safeText(observedHead),
        alignment: equal ? "EQUAL" : observedHead === null ? "UNKNOWN" : "DIFFERENT",
        changed_paths: changedPaths,
        note: "Comparison is a local readonly observation and does not certify authoritative Goal scope.",
      };
    } catch {
      return {
        state: "UNPROVEN",
        source: "local_artifact_only",
        authority: "NOT_PROVEN",
        comparison_ref: safeText(comparisonRef),
        baseline_head: safeText(baselineHead),
        observed_head: null,
        alignment: "UNKNOWN",
        changed_paths: [],
        note: "Readonly comparison could not be completed.",
      };
    }
  }
}
