import fs from "node:fs/promises";
import path from "node:path";

export interface RenderedViewerPage {
  statusCode: number;
  html: string;
}

interface RunSummary {
  runId: string;
  createdAt: string;
  reviewResult: string;
  decisionOutcome: string;
  routeType: string;
  recommendedNextGate: string;
  artifactAvailability: string;
}

interface RunDetail extends RunSummary {
  requestSummary: string;
  detailSnippet: string;
}

interface GateSummary {
  runId: string;
  gateName: string;
  formalState: string;
  result: string;
  reviewResult: string;
  routeType: string;
}

interface ArtifactSummary {
  runId: string;
  artifactCategory: string;
  availability: string;
  reviewPackReference: string;
  sourceTrust: string;
  derivedTrust: string;
  finalReportReference: string;
  handoffReference: string;
  boundedDescription: string;
}

interface EvidenceSummary {
  runId: string;
  verificationResult: string;
  verificationChecks: string;
  reviewPackReference: string;
  finalReportEvidence: string;
  closeoutEvidence: string;
  boundedSummary: string;
}

interface DecisionDebtSummary {
  runId: string;
  createdAt: string;
  blockerLabel: string;
  unresolvedDecisionSummary: string;
  followUpReference: string;
  affectedGateName: string;
}

interface DecisionDebtCollection {
  entries: DecisionDebtSummary[];
  skippedCount: number;
}

type Level1PageKey =
  | "runs"
  | "run-detail"
  | "gates"
  | "artifacts"
  | "evidence"
  | "decision-debt";

interface Level1ReviewPageDefinition {
  key: Level1PageKey;
  href: string;
  label: string;
  role: string;
}

const TIMESTAMP_RUN_ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{8}$/i;
const FORBIDDEN_RUN_ID_PATTERN = /[\/\\\0]|(?:^|[.-])\.\.(?:[.-]|$)|%2f|%5c|%2e%2e/i;
const SENSITIVE_VALUE_PATTERNS = [
  /\/tmp\/[^\s<]+/i,
  /\/Users\/[^\s<]+/i,
  /realpath:\s*[^\n<]+/i,
  /\bsk-[a-z0-9_-]+\b/i,
  /\bOPENAI_API_KEY=[^\s<]+/i,
  /trycloudflare\.com/i,
  /\bhunter2\b/i,
  /\bgit status --short\b/i,
] as const;
const BOUNDARY_LINE_PREFIXES = [
  "This artifact is",
  "It does not authorize",
  "Human approval and a separate execution gate are required",
  "route_reason:",
] as const;
const ARTIFACT_BOUNDARY_LINE_PREFIXES = [
  "This snapshot is reviewer-facing context only.",
  "It does not modify upstream handoff artifacts and it does not authorize execution.",
  "A final report remains evidence only.",
  "This reference file does not parse, validate, or authorize execution closeout on its own.",
] as const;
const EVIDENCE_BOUNDARY_LINE_PREFIXES = [
  "This is export-time verification evidence for the completed execution-handoff chain only.",
  "It is not execution authorization and it does not replace later repo-local validation.",
  "This file reports declared execution closeout scope only when a final report is explicitly supplied.",
  "It does not infer changed source files from planning or handoff artifacts alone.",
] as const;
const UNRESOLVED_ROUTE_FILE_NAMES = {
  HOLD_PATH: "hold-path.md",
  BLOCKED_PATH: "blocked-path.md",
  REVISION_PATH: "revision-request.md",
  REJECTED_PATH: "rejected-path.md",
} as const;
const LEVEL1_REVIEW_CHAIN: readonly Level1ReviewPageDefinition[] = [
  { key: "runs", href: "/console/runs", label: "Runs", role: "chain entry / run inventory" },
  { key: "run-detail", href: "/console/runs", label: "Run Detail", role: "active run context" },
  { key: "gates", href: "/console/gates", label: "Gates", role: "governance status layer" },
  { key: "artifacts", href: "/console/artifacts", label: "Artifacts", role: "source/derived reference layer" },
  { key: "evidence", href: "/console/evidence", label: "Evidence", role: "verification/closeout evidence layer" },
  { key: "decision-debt", href: "/console/decision-debt", label: "Decision Debt", role: "unresolved-route visibility layer" },
] as const;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function redactValue(value: string | null | undefined): string {
  const normalized = (value ?? "").trim();
  if (!normalized) {
    return "unavailable";
  }

  for (const pattern of SENSITIVE_VALUE_PATTERNS) {
    if (pattern.test(normalized)) {
      return "redacted";
    }
  }

  return normalized;
}

function toDisplayValue(value: string | null | undefined): string {
  return escapeHtml(redactValue(value));
}

function parseTimestampFromRunId(runId: string): string {
  if (!TIMESTAMP_RUN_ID_PATTERN.test(runId)) {
    return "unavailable";
  }

  const iso = `${runId.slice(0, 4)}-${runId.slice(4, 6)}-${runId.slice(6, 8)}T${runId.slice(9, 11)}:${runId.slice(11, 13)}:${runId.slice(13, 15)}Z`;
  return iso.replace("T", " ").replace("Z", " UTC");
}

function compareRunIdsDescending(left: string, right: string): number {
  const leftTimestampLike = TIMESTAMP_RUN_ID_PATTERN.test(left);
  const rightTimestampLike = TIMESTAMP_RUN_ID_PATTERN.test(right);

  if (leftTimestampLike && rightTimestampLike) {
    return right.localeCompare(left);
  }

  return left.localeCompare(right);
}

function getRunsRoot(): string {
  return path.resolve(process.cwd(), ".orchestrator", "runs");
}

function getReviewPacksRoot(): string {
  return path.resolve(process.cwd(), ".orchestrator", "review-packs");
}

function safeJoin(root: string, child: string): string | null {
  const resolvedRoot = path.resolve(root);
  const resolvedPath = path.resolve(resolvedRoot, child);
  const relative = path.relative(resolvedRoot, resolvedPath);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return null;
  }

  return resolvedPath;
}

function isSafeRunId(runId: string): boolean {
  return runId.length > 0 && !FORBIDDEN_RUN_ID_PATTERN.test(runId);
}

async function readOptionalText(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return null;
    }
    return null;
  }
}

async function readOptionalJsonRecord(filePath: string): Promise<Record<string, unknown> | null> {
  const text = await readOptionalText(filePath);
  if (!text) {
    return null;
  }

  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function listDirectoryNames(root: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    return entries
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort(compareRunIdsDescending);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return [];
    }
    return [];
  }
}

function extractScalar(markdown: string, key: string): string | null {
  const match = markdown.match(new RegExp(`^${key}:\\s*(.+)$`, "im"));
  return match ? match[1].trim() : null;
}

function extractRequestSummary(markdown: string | null): string {
  if (!markdown) {
    return "unavailable";
  }

  const lines = markdown.split("\n").map(line => line.trim()).filter(Boolean);
  const heading = lines.find(line => /^#+\s+/.test(line));
  if (heading) {
    return heading.replace(/^#+\s+/, "");
  }

  return lines[0] ?? "unavailable";
}

function extractBoundarySnippet(markdown: string | null): string {
  return extractBoundedLines(markdown, BOUNDARY_LINE_PREFIXES);
}

function extractBoundedLines(markdown: string | null, prefixes: readonly string[]): string {
  if (!markdown) {
    return "unavailable";
  }

  const matchedLines = markdown
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => prefixes.some(prefix => line.startsWith(prefix)))
    .slice(0, 2);

  if (matchedLines.length === 0) {
    return "unavailable";
  }

  return matchedLines.join(" ");
}

function extractFirstSafeParagraph(markdown: string | null): string {
  if (!markdown) {
    return "unavailable";
  }

  const paragraphs = markdown
    .split(/\n\s*\n/)
    .map(section => section.trim())
    .filter(Boolean);

  for (const paragraph of paragraphs) {
    if (paragraph.startsWith("#") || paragraph.startsWith("run_id:") || paragraph.startsWith("## ")) {
      continue;
    }

    if (paragraph.includes("\n")) {
      continue;
    }

    return paragraph;
  }

  return "unavailable";
}

async function statExists(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() || stat.isDirectory();
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function hasAnyStringValue(value: Record<string, unknown> | null): boolean {
  if (!value) {
    return false;
  }

  return Object.values(value).some(entry => typeof entry === "string" && entry.trim().length > 0);
}

function extractHeadingBullets(markdown: string | null, heading: string): string[] {
  if (!markdown) {
    return [];
  }

  const lines = markdown.split("\n");
  const startIndex = lines.findIndex(line => line.trim() === heading);
  if (startIndex === -1) {
    return [];
  }

  const items: string[] = [];
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) {
      continue;
    }
    if (line.startsWith("#")) {
      break;
    }
    if (line.startsWith("- ")) {
      items.push(line.slice(2).trim());
      continue;
    }
    if (items.length > 0) {
      break;
    }
  }

  return items;
}

function extractVerificationResult(markdown: string | null): string {
  if (!markdown) {
    return "unavailable";
  }

  const lines = markdown.split("\n");
  const startIndex = lines.findIndex(line => line.trim() === "## Verification Result");
  if (startIndex === -1) {
    return "unavailable";
  }

  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) {
      continue;
    }
    if (/^(PASS|BLOCKED|FAIL|UNAVAILABLE)$/i.test(line)) {
      return line.toUpperCase();
    }
    break;
  }

  return "unavailable";
}

function summarizeList(items: string[], fallback: string): string {
  if (items.length === 0) {
    return fallback;
  }

  return items.slice(0, 2).join(" | ");
}

function stripUnavailableBullets(items: string[]): string[] {
  return items.filter(item => !/did not declare|unavailable until/i.test(item));
}

function summarizeVerificationChecks(items: string[]): string {
  if (items.length === 0) {
    return "unavailable";
  }

  const preferredOrder = ["artifact_presence", "execution_boundary", "transport_metadata"];
  const ordered = preferredOrder.filter(label => items.includes(label));

  for (const item of items) {
    if (!ordered.includes(item)) {
      ordered.push(item);
    }
  }

  return ordered.slice(0, 2).join(" | ");
}

async function buildRunSummary(runId: string): Promise<RunSummary | null> {
  if (!isSafeRunId(runId)) {
    return null;
  }

  const runDir = safeJoin(getRunsRoot(), runId);
  if (!runDir) {
    return null;
  }

  let runDirStat;
  try {
    runDirStat = await fs.stat(runDir);
  } catch {
    return null;
  }

  if (!runDirStat.isDirectory()) {
    return null;
  }

  const requestPath = path.join(runDir, "request.md");
  const reviewSummaryPath = path.join(runDir, "codex-plan-review-summary.json");
  const decisionPath = path.join(runDir, "codex-plan-review-decision.json");
  const handoffPath = path.join(runDir, "codex-plan-review-handoff.json");
  const executionPrepPath = path.join(runDir, "execution-prep-handoff.md");
  const [reviewSummary, decision, handoff, requestExists, executionPrepExists] = await Promise.all([
    readOptionalJsonRecord(reviewSummaryPath),
    readOptionalJsonRecord(decisionPath),
    readOptionalJsonRecord(handoffPath),
    statExists(requestPath),
    statExists(executionPrepPath),
  ]);

  const availableCount = [
    requestExists,
    reviewSummary !== null,
    decision !== null,
    handoff !== null,
    executionPrepExists,
  ].filter(Boolean).length;

  return {
    runId,
    createdAt: parseTimestampFromRunId(runId),
    reviewResult: redactValue(typeof reviewSummary?.review_result === "string" ? reviewSummary.review_result : null),
    decisionOutcome: redactValue(typeof decision?.decision_outcome === "string" ? decision.decision_outcome : null),
    routeType: redactValue(typeof handoff?.route_type === "string" ? handoff.route_type : null),
    recommendedNextGate: redactValue(
      typeof decision?.recommended_next_gate === "string"
        ? decision.recommended_next_gate
        : typeof reviewSummary?.recommended_next_gate === "string"
          ? reviewSummary.recommended_next_gate
          : null,
    ),
    artifactAvailability: `${availableCount}/5 artifacts available`,
  };
}

async function buildRunDetail(runId: string): Promise<RunDetail | null> {
  const summary = await buildRunSummary(runId);
  if (!summary) {
    return null;
  }

  const runDir = safeJoin(getRunsRoot(), runId);
  if (!runDir) {
    return null;
  }

  const [requestMarkdown, executionPrepMarkdown] = await Promise.all([
    readOptionalText(path.join(runDir, "request.md")),
    readOptionalText(path.join(runDir, "execution-prep-handoff.md")),
  ]);

  return {
    ...summary,
    requestSummary: redactValue(extractRequestSummary(requestMarkdown)),
    detailSnippet: redactValue(extractBoundarySnippet(executionPrepMarkdown)),
  };
}

async function buildGateSummaryFromReviewPack(runId: string): Promise<GateSummary | null> {
  const reviewPackDir = safeJoin(getReviewPacksRoot(), runId);
  if (!reviewPackDir) {
    return null;
  }

  const gateSummaryMarkdown = await readOptionalText(path.join(reviewPackDir, "gate-summary.md"));
  if (!gateSummaryMarkdown) {
    return null;
  }

  const finalReportReferenceMarkdown = await readOptionalText(
    path.join(reviewPackDir, "final-report-reference.md"),
  );

  const gateName =
    extractScalar(gateSummaryMarkdown, "gate_name") ??
    extractScalar(gateSummaryMarkdown, "gate") ??
    extractScalar(gateSummaryMarkdown, "recommended_gate") ??
    extractScalar(gateSummaryMarkdown, "recommended_next_gate");

  return {
    runId,
    gateName: redactValue(gateName),
    formalState: redactValue(extractScalar(finalReportReferenceMarkdown ?? "", "formal_state")),
    result: redactValue(extractScalar(finalReportReferenceMarkdown ?? "", "result")),
    reviewResult: redactValue(extractScalar(gateSummaryMarkdown, "review_result")),
    routeType: redactValue(extractScalar(gateSummaryMarkdown, "route_type")),
  };
}

async function buildFallbackGateSummary(runId: string): Promise<GateSummary | null> {
  const runSummary = await buildRunSummary(runId);
  if (!runSummary) {
    return null;
  }

  return {
    runId,
    gateName: runSummary.recommendedNextGate,
    formalState: "unavailable",
    result: "unavailable",
    reviewResult: runSummary.reviewResult,
    routeType: runSummary.routeType,
  };
}

async function buildArtifactSummary(runId: string): Promise<ArtifactSummary | null> {
  if (!isSafeRunId(runId)) {
    return null;
  }

  const reviewPackDir = safeJoin(getReviewPacksRoot(), runId);
  if (!reviewPackDir) {
    return null;
  }

  let reviewPackStat;
  try {
    reviewPackStat = await fs.stat(reviewPackDir);
  } catch {
    return null;
  }

  if (!reviewPackStat.isDirectory()) {
    return null;
  }

  const [manifest, verificationMarkdown, changedFilesMarkdown, handoffSnapshotMarkdown, finalReportMarkdown] =
    await Promise.all([
      readOptionalJsonRecord(path.join(reviewPackDir, "review-pack-manifest.json")),
      readOptionalText(path.join(reviewPackDir, "verification.md")),
      readOptionalText(path.join(reviewPackDir, "changed-files.md")),
      readOptionalText(path.join(reviewPackDir, "handoff-snapshot.md")),
      readOptionalText(path.join(reviewPackDir, "final-report-reference.md")),
    ]);

  const availableCount = [
    manifest !== null,
    verificationMarkdown !== null,
    changedFilesMarkdown !== null,
    handoffSnapshotMarkdown !== null,
    finalReportMarkdown !== null,
  ].filter(Boolean).length;

  const manifestRecord = asRecord(manifest);
  const sourceArtifacts = asRecord(manifestRecord?.source_artifacts);
  const generatedArtifacts = asRecord(manifestRecord?.generated_artifacts);
  const finalReportResult = extractScalar(finalReportMarkdown ?? "", "result");
  const finalReportState = extractScalar(finalReportMarkdown ?? "", "formal_state");
  const finalReportReference = finalReportResult || finalReportState
    ? [finalReportResult, finalReportState].filter(Boolean).join(" / ")
    : finalReportMarkdown
      ? "final-report reference"
      : "unavailable";

  return {
    runId,
    artifactCategory: manifestRecord ? "review-pack export" : "unavailable",
    availability: `${availableCount}/5 bounded artifact references available`,
    reviewPackReference: manifestRecord ? "review-pack export" : "unavailable",
    sourceTrust: hasAnyStringValue(sourceArtifacts) ? "source artifact" : "unavailable",
    derivedTrust: hasAnyStringValue(generatedArtifacts) ? "derived summary" : "unavailable",
    finalReportReference: redactValue(finalReportReference),
    handoffReference: handoffSnapshotMarkdown ? "non-authorizing handoff" : "unavailable",
    boundedDescription: redactValue(
      extractBoundedLines(handoffSnapshotMarkdown, ARTIFACT_BOUNDARY_LINE_PREFIXES),
    ),
  };
}

async function buildEvidenceSummary(runId: string): Promise<EvidenceSummary | null> {
  if (!isSafeRunId(runId)) {
    return null;
  }

  const reviewPackDir = safeJoin(getReviewPacksRoot(), runId);
  if (!reviewPackDir) {
    return null;
  }

  let reviewPackStat;
  try {
    reviewPackStat = await fs.stat(reviewPackDir);
  } catch {
    return null;
  }

  if (!reviewPackStat.isDirectory()) {
    return null;
  }

  const [verificationMarkdown, changedFilesMarkdown, handoffSnapshotMarkdown, finalReportMarkdown] =
    await Promise.all([
      readOptionalText(path.join(reviewPackDir, "verification.md")),
      readOptionalText(path.join(reviewPackDir, "changed-files.md")),
      readOptionalText(path.join(reviewPackDir, "handoff-snapshot.md")),
      readOptionalText(path.join(reviewPackDir, "final-report-reference.md")),
    ]);

  const finalReportResult = extractScalar(finalReportMarkdown ?? "", "result");
  const finalReportState = extractScalar(finalReportMarkdown ?? "", "formal_state");
  const verificationChecks = extractHeadingBullets(verificationMarkdown, "## Checks Passed");
  const closeoutPasses = stripUnavailableBullets(
    extractHeadingBullets(changedFilesMarkdown, "## Declared Verification Passes"),
  );
  const closeoutFiles = stripUnavailableBullets(
    extractHeadingBullets(changedFilesMarkdown, "## Declared Changed Files"),
  );

  return {
    runId,
    verificationResult: redactValue(extractVerificationResult(verificationMarkdown)),
    verificationChecks: redactValue(summarizeVerificationChecks(verificationChecks)),
    reviewPackReference: redactValue(
      verificationMarkdown ? "recorded evidence references only" : "unavailable",
    ),
    finalReportEvidence: redactValue(
      finalReportResult || finalReportState
        ? [finalReportResult, finalReportState].filter(Boolean).join(" / ")
        : "unavailable",
    ),
    closeoutEvidence: redactValue(
      closeoutPasses.length > 0
        ? summarizeList(closeoutPasses, "unavailable")
        : closeoutFiles.length > 0
          ? "recorded closeout scope"
          : changedFilesMarkdown
            ? "recorded closeout scope"
            : "unavailable",
    ),
    boundedSummary: redactValue(
      summarizeList(
        [
          extractBoundedLines(verificationMarkdown, EVIDENCE_BOUNDARY_LINE_PREFIXES),
          extractBoundedLines(handoffSnapshotMarkdown, ARTIFACT_BOUNDARY_LINE_PREFIXES),
        ].filter(line => line !== "unavailable"),
        "unavailable",
      ),
    ),
  };
}

function getCanonicalUnresolvedRouteFileName(routeType: string): string | null {
  return routeType in UNRESOLVED_ROUTE_FILE_NAMES
    ? UNRESOLVED_ROUTE_FILE_NAMES[routeType as keyof typeof UNRESOLVED_ROUTE_FILE_NAMES]
    : null;
}

function mapRouteTypeToBlockerLabel(routeType: string): string {
  switch (routeType) {
    case "HOLD_PATH":
      return "hold";
    case "BLOCKED_PATH":
      return "blocked";
    case "REVISION_PATH":
      return "revision";
    case "REJECTED_PATH":
      return "rejected";
    default:
      return "unavailable";
  }
}

async function buildDecisionDebtSummary(runId: string): Promise<DecisionDebtSummary | "skip" | null> {
  if (!isSafeRunId(runId)) {
    return null;
  }

  const runDir = safeJoin(getRunsRoot(), runId);
  if (!runDir) {
    return null;
  }

  let runDirStat;
  try {
    runDirStat = await fs.stat(runDir);
  } catch {
    return null;
  }

  if (!runDirStat.isDirectory()) {
    return null;
  }

  const [reviewSummary, decision, handoff] = await Promise.all([
    readOptionalJsonRecord(path.join(runDir, "codex-plan-review-summary.json")),
    readOptionalJsonRecord(path.join(runDir, "codex-plan-review-decision.json")),
    readOptionalJsonRecord(path.join(runDir, "codex-plan-review-handoff.json")),
  ]);

  if (!reviewSummary || !decision || !handoff) {
    return "skip";
  }

  const routeType = typeof handoff.route_type === "string" ? handoff.route_type : null;
  if (!routeType) {
    return "skip";
  }

  const downstreamFileName = getCanonicalUnresolvedRouteFileName(routeType);
  if (!downstreamFileName) {
    return null;
  }

  const downstreamMarkdown = await readOptionalText(path.join(runDir, downstreamFileName));
  if (!downstreamMarkdown) {
    return "skip";
  }

  const recommendedNextGate =
    typeof decision.recommended_next_gate === "string"
      ? decision.recommended_next_gate
      : typeof reviewSummary.recommended_next_gate === "string"
        ? reviewSummary.recommended_next_gate
        : null;
  const routeReason = typeof handoff.route_reason === "string" ? handoff.route_reason : null;
  const summaryParagraph = extractFirstSafeParagraph(downstreamMarkdown);
  const unresolvedDecisionSummary = summaryParagraph !== "unavailable" ? summaryParagraph : routeReason;

  return {
    runId,
    createdAt: parseTimestampFromRunId(runId),
    blockerLabel: mapRouteTypeToBlockerLabel(routeType),
    unresolvedDecisionSummary: redactValue(unresolvedDecisionSummary),
    followUpReference: redactValue(recommendedNextGate),
    affectedGateName: redactValue(recommendedNextGate),
  };
}

async function collectDecisionDebtSummaries(): Promise<DecisionDebtCollection> {
  const runIds = await listDirectoryNames(getRunsRoot());
  const results = await Promise.all(runIds.map(runId => buildDecisionDebtSummary(runId)));
  const entries: DecisionDebtSummary[] = [];
  let skippedCount = 0;

  for (const result of results) {
    if (result === "skip") {
      skippedCount += 1;
      continue;
    }

    if (result) {
      entries.push(result);
    }
  }

  return { entries, skippedCount };
}

function renderPage(input: {
  title: string;
  eyebrow: string;
  lede: string;
  notice: string;
  pageKey?: Level1PageKey;
  currentHref?: string;
  body: string;
}): string {
  const reviewChain = input.pageKey
    ? renderReadonlyReviewNavigation(input.pageKey, input.currentHref ?? null)
    : "";
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${escapeHtml(input.title)}</title>`,
    "  <style>",
    "    :root { color-scheme: light; }",
    "    * { box-sizing: border-box; }",
    "    body { font-family: \"Iowan Old Style\", \"Palatino Linotype\", serif; margin: 0; background: radial-gradient(circle at top, rgba(197, 167, 107, 0.18), transparent 32%), linear-gradient(180deg, #f6f2e9 0%, #ece3d2 100%); color: #1c1917; }",
    "    main { max-width: 1040px; margin: 0 auto; padding: 48px 24px 64px; }",
    "    .hero { display: grid; gap: 14px; margin-bottom: 24px; }",
    "    .eyebrow { margin: 0; font-size: 0.78rem; letter-spacing: 0.14em; text-transform: uppercase; color: #78716c; }",
    "    h1 { font-size: clamp(2.1rem, 4vw, 3.2rem); line-height: 1; margin: 0; }",
    "    .lede { max-width: 68ch; margin: 0; font-size: 1.02rem; line-height: 1.7; color: #44403c; }",
    "    .notice { display: grid; gap: 8px; padding: 16px 18px; border-radius: 16px; border: 1px solid #dfd1b1; background: linear-gradient(180deg, rgba(255, 250, 240, 0.96) 0%, rgba(251, 243, 222, 0.96) 100%); box-shadow: 0 10px 24px rgba(120, 84, 24, 0.08); }",
    "    .notice strong { font-size: 0.98rem; color: #6b4f1d; }",
    "    .notice p { margin: 0; line-height: 1.6; color: #5b4c36; }",
    "    .panel-grid { display: grid; gap: 18px; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); }",
    "    .panel { background: rgba(255, 253, 248, 0.94); border: 1px solid #d6d3d1; border-radius: 18px; padding: 22px; box-shadow: 0 14px 34px rgba(28, 25, 23, 0.08); }",
    "    .panel h2, .panel h3 { margin-top: 0; }",
    "    .meta { display: grid; gap: 10px; margin: 0; }",
    "    .meta div { padding: 12px 14px; border-radius: 12px; background: linear-gradient(180deg, #faf6ee 0%, #f6f0e2 100%); border: 1px solid #e7e0d0; }",
    "    .meta dt { font-size: 0.76rem; text-transform: uppercase; letter-spacing: 0.08em; color: #78716c; margin-bottom: 5px; }",
    "    .meta dd { margin: 0; font-size: 0.98rem; font-weight: 600; color: #1c1917; }",
    "    ul { padding-left: 20px; margin: 0; }",
    "    li { margin: 8px 0; line-height: 1.55; }",
    "    .empty { font-style: italic; color: #57534e; }",
    "    code { background: #292524; color: #fafaf9; padding: 2px 6px; border-radius: 6px; font-size: 0.92em; }",
    "  </style>",
    "</head>",
    "<body>",
    "  <main>",
    '    <section class="hero">',
    `      <p class="eyebrow">${escapeHtml(input.eyebrow)}</p>`,
    `      <h1>${escapeHtml(input.title)}</h1>`,
    `      <p class="lede">${escapeHtml(input.lede)}</p>`,
    '      <div class="notice">',
    "        <strong>Readonly protected internal surface</strong>",
    `        <p>${escapeHtml(input.notice)}</p>`,
    "      </div>",
    "    </section>",
    reviewChain,
    input.body,
    "  </main>",
    "</body>",
    "</html>",
  ].join("\n");
}

function getLevel1PageDefinition(pageKey: Level1PageKey): Level1ReviewPageDefinition {
  const entry = LEVEL1_REVIEW_CHAIN.find(candidate => candidate.key === pageKey);
  if (!entry) {
    throw new Error(`Unknown Level 1 page key: ${pageKey}`);
  }
  return entry;
}

function renderReadonlyReviewNavigation(pageKey: Level1PageKey, currentHref: string | null): string {
  const current = getLevel1PageDefinition(pageKey);
  const currentIndex = LEVEL1_REVIEW_CHAIN.findIndex(candidate => candidate.key === pageKey);
  const previous = currentIndex > 0 ? LEVEL1_REVIEW_CHAIN[currentIndex - 1] : null;
  const next = currentIndex < LEVEL1_REVIEW_CHAIN.length - 1 ? LEVEL1_REVIEW_CHAIN[currentIndex + 1] : null;
  const links = LEVEL1_REVIEW_CHAIN.map(entry => {
    const isCurrent = entry.key === pageKey;
    const href = entry.key === "run-detail" ? (currentHref ?? "/console/runs") : entry.href;
    return isCurrent
      ? `<li><strong>${escapeHtml(entry.label)}</strong> <span>(current)</span></li>`
      : `<li><a href="${escapeHtml(href)}">${escapeHtml(entry.label)}</a></li>`;
  }).join("");

  return [
    '    <section class="panel">',
    "      <h2>Review Chain Navigation</h2>",
    `      <p><strong>Current role:</strong> ${escapeHtml(current.role)}</p>`,
    "      <p>This navigation is a reviewer-orientation affordance only. It does not authorize execution, approval, queue processing, decision resolution, gate continuation, or repo-truth certification.</p>",
    `      <p><strong>Upstream context:</strong> ${escapeHtml(previous ? previous.role : "start of readonly review chain")}</p>`,
    `      <p><strong>Downstream context:</strong> ${escapeHtml(next ? next.role : "end of readonly review chain")}</p>`,
    `      <ul>${links}</ul>`,
    "    </section>",
  ].join("\n");
}

function renderRunSummaryCard(run: RunSummary): string {
  return [
    '      <section class="panel">',
    `        <h2><code>${escapeHtml(run.runId)}</code></h2>`,
    '        <dl class="meta">',
    `          <div><dt>Created</dt><dd>${toDisplayValue(run.createdAt)}</dd></div>`,
    `          <div><dt>Review Result</dt><dd>${toDisplayValue(run.reviewResult)}</dd></div>`,
    `          <div><dt>Decision Outcome</dt><dd>${toDisplayValue(run.decisionOutcome)}</dd></div>`,
    `          <div><dt>Route Type</dt><dd>${toDisplayValue(run.routeType)}</dd></div>`,
    `          <div><dt>Artifacts</dt><dd>${toDisplayValue(run.artifactAvailability)}</dd></div>`,
    "        </dl>",
    `        <p><strong>Next gate:</strong> ${toDisplayValue(run.recommendedNextGate)}</p>`,
    "      </section>",
  ].join("\n");
}

function renderGateSummaryCard(gate: GateSummary): string {
  return [
    '      <section class="panel">',
    `        <h2><code>${escapeHtml(gate.runId)}</code></h2>`,
    '        <dl class="meta">',
    `          <div><dt>Gate</dt><dd>${toDisplayValue(gate.gateName)}</dd></div>`,
    `          <div><dt>Formal State</dt><dd>${toDisplayValue(gate.formalState)}</dd></div>`,
    `          <div><dt>Result</dt><dd>${toDisplayValue(gate.result)}</dd></div>`,
    `          <div><dt>Review Result</dt><dd>${toDisplayValue(gate.reviewResult)}</dd></div>`,
    `          <div><dt>Route Type</dt><dd>${toDisplayValue(gate.routeType)}</dd></div>`,
    "        </dl>",
    "      </section>",
  ].join("\n");
}

function renderArtifactSummaryCard(summary: ArtifactSummary): string {
  return [
    '      <section class="panel">',
    `        <h2><code>${escapeHtml(summary.runId)}</code></h2>`,
    '        <dl class="meta">',
    `          <div><dt>Artifact Category</dt><dd>${toDisplayValue(summary.artifactCategory)}</dd></div>`,
    `          <div><dt>Availability</dt><dd>${toDisplayValue(summary.availability)}</dd></div>`,
    `          <div><dt>Review-Pack Reference</dt><dd>${toDisplayValue(summary.reviewPackReference)}</dd></div>`,
    `          <div><dt>Source Trust</dt><dd>${toDisplayValue(summary.sourceTrust)}</dd></div>`,
    `          <div><dt>Derived Trust</dt><dd>${toDisplayValue(summary.derivedTrust)}</dd></div>`,
    `          <div><dt>Final Report Reference</dt><dd>${toDisplayValue(summary.finalReportReference)}</dd></div>`,
    `          <div><dt>Handoff Reference</dt><dd>${toDisplayValue(summary.handoffReference)}</dd></div>`,
    "        </dl>",
    `        <p><strong>Bounded description:</strong> ${toDisplayValue(summary.boundedDescription)}</p>`,
    "      </section>",
  ].join("\n");
}

function renderEvidenceSummaryCard(summary: EvidenceSummary): string {
  return [
    '      <section class="panel">',
    `        <h2><code>${escapeHtml(summary.runId)}</code></h2>`,
    '        <dl class="meta">',
    `          <div><dt>Verification Result</dt><dd>${toDisplayValue(summary.verificationResult)}</dd></div>`,
    `          <div><dt>Verification Checks</dt><dd>${toDisplayValue(summary.verificationChecks)}</dd></div>`,
    `          <div><dt>Review-Pack Reference</dt><dd>${toDisplayValue(summary.reviewPackReference)}</dd></div>`,
    `          <div><dt>Final Report Evidence</dt><dd>${toDisplayValue(summary.finalReportEvidence)}</dd></div>`,
    `          <div><dt>Closeout Evidence</dt><dd>${toDisplayValue(summary.closeoutEvidence)}</dd></div>`,
    "        </dl>",
    `        <p><strong>Bounded summary:</strong> ${toDisplayValue(summary.boundedSummary)}</p>`,
    "      </section>",
  ].join("\n");
}

function renderDecisionDebtSummaryCard(summary: DecisionDebtSummary): string {
  return [
    '      <section class="panel">',
    `        <h2><code>${escapeHtml(summary.runId)}</code></h2>`,
    '        <dl class="meta">',
    `          <div><dt>Created</dt><dd>${toDisplayValue(summary.createdAt)}</dd></div>`,
    `          <div><dt>Blocker Label</dt><dd>${toDisplayValue(summary.blockerLabel)}</dd></div>`,
    `          <div><dt>Follow-Up Reference</dt><dd>${toDisplayValue(summary.followUpReference)}</dd></div>`,
    `          <div><dt>Affected Gate</dt><dd>${toDisplayValue(summary.affectedGateName)}</dd></div>`,
    "        </dl>",
    `        <p><strong>Unresolved summary:</strong> ${toDisplayValue(summary.unresolvedDecisionSummary)}</p>`,
    "      </section>",
  ].join("\n");
}

export async function renderRunsPage(): Promise<RenderedViewerPage> {
  const runIds = await listDirectoryNames(getRunsRoot());
  const runs = (await Promise.all(runIds.map(runId => buildRunSummary(runId)))).filter(
    (run): run is RunSummary => run !== null,
  );

  const body = runs.length === 0
    ? '<section class="panel"><p class="empty">No readonly run artifacts are currently available.</p></section>'
    : `<div class="panel-grid">\n${runs.map(run => renderRunSummaryCard(run)).join("\n")}\n    </div>`;

  return {
    statusCode: 200,
    html: renderPage({
      title: "Level 1 Readonly Runs",
      eyebrow: "Protected internal run viewer",
      lede: "A bounded readonly run list for existing orchestrator artifacts.",
      notice: "This is a readonly artifact summary. It does not authorize execution, approval, or repo-truth certification.",
      pageKey: "runs",
      currentHref: "/console/runs",
      body,
    }),
  };
}

export async function renderRunDetailPage(runId: string): Promise<RenderedViewerPage> {
  if (!isSafeRunId(runId)) {
    return {
      statusCode: 404,
      html: renderPage({
        title: "Run Not Found",
        eyebrow: "Protected internal run viewer",
        lede: "The requested run detail is not available.",
        notice: "This is a safe not-found response. It does not expose filesystem detail or route internals.",
        pageKey: "run-detail",
        currentHref: "/console/runs",
        body: '<section class="panel"><p class="empty">The requested readonly run detail could not be found.</p></section>',
      }),
    };
  }

  const detail = await buildRunDetail(runId);
  if (!detail) {
    return {
      statusCode: 404,
      html: renderPage({
        title: "Run Not Found",
        eyebrow: "Protected internal run viewer",
        lede: "The requested run detail is not available.",
        notice: "This is a safe not-found response. It does not expose filesystem detail or route internals.",
        pageKey: "run-detail",
        currentHref: "/console/runs",
        body: '<section class="panel"><p class="empty">The requested readonly run detail could not be found.</p></section>',
      }),
    };
  }

  const body = [
    '<div class="panel-grid">',
    '      <section class="panel">',
    `        <h2><code>${escapeHtml(detail.runId)}</code></h2>`,
    '        <dl class="meta">',
    `          <div><dt>Created</dt><dd>${toDisplayValue(detail.createdAt)}</dd></div>`,
    `          <div><dt>Request Summary</dt><dd>${toDisplayValue(detail.requestSummary)}</dd></div>`,
    `          <div><dt>Review State</dt><dd>${toDisplayValue(detail.reviewResult)}</dd></div>`,
    `          <div><dt>Decision Outcome</dt><dd>${toDisplayValue(detail.decisionOutcome)}</dd></div>`,
    `          <div><dt>Route Type</dt><dd>${toDisplayValue(detail.routeType)}</dd></div>`,
    `          <div><dt>Recommended Next Gate</dt><dd>${toDisplayValue(detail.recommendedNextGate)}</dd></div>`,
    `          <div><dt>Artifacts</dt><dd>${toDisplayValue(detail.artifactAvailability)}</dd></div>`,
    "        </dl>",
    "      </section>",
    '      <section class="panel">',
    "        <h2>Bounded Detail Snippet</h2>",
    `        <p>${toDisplayValue(detail.detailSnippet)}</p>`,
    "        <ul>",
    "          <li>This is a reference-only run detail view.</li>",
    "          <li>It does not certify live repo truth.</li>",
    "          <li>It does not authorize execution, approval, or write/control actions.</li>",
    "        </ul>",
    "      </section>",
    "    </div>",
  ].join("\n");

  return {
    statusCode: 200,
    html: renderPage({
      title: "Level 1 Readonly Run Detail",
      eyebrow: "Protected internal run viewer",
      lede: "A bounded reference-only detail page for one orchestrator run.",
      notice: "This is a reference-only run detail view. It does not certify live repo truth or authorize execution, approval, or write/control actions.",
      pageKey: "run-detail",
      currentHref: `/console/runs/${detail.runId}`,
      body,
    }),
  };
}

export async function renderGatesPage(): Promise<RenderedViewerPage> {
  const reviewPackRunIds = await listDirectoryNames(getReviewPacksRoot());
  const gateEntriesFromReviewPacks = (
    await Promise.all(reviewPackRunIds.map(runId => buildGateSummaryFromReviewPack(runId)))
  ).filter((gate): gate is GateSummary => gate !== null);

  const gateEntries = gateEntriesFromReviewPacks.length > 0
    ? gateEntriesFromReviewPacks
    : (
        await Promise.all((await listDirectoryNames(getRunsRoot())).map(runId => buildFallbackGateSummary(runId)))
      ).filter((gate): gate is GateSummary => gate !== null);

  const body = gateEntries.length === 0
    ? '<section class="panel"><p class="empty">No bounded gate summaries are currently available.</p></section>'
    : `<div class="panel-grid">\n${gateEntries.map(gate => renderGateSummaryCard(gate)).join("\n")}\n    </div>`;

  return {
    statusCode: 200,
    html: renderPage({
      title: "Level 1 Readonly Gates",
      eyebrow: "Protected internal gate viewer",
      lede: "A bounded governance summary derived from review-pack and run artifacts.",
      notice: "This is status review only. It does not mutate governance state. It does not approve, reopen, or override gates.",
      pageKey: "gates",
      currentHref: "/console/gates",
      body,
    }),
  };
}

export async function renderArtifactsPage(): Promise<RenderedViewerPage> {
  const reviewPackRunIds = await listDirectoryNames(getReviewPacksRoot());
  const artifactEntries = (
    await Promise.all(reviewPackRunIds.map(runId => buildArtifactSummary(runId)))
  ).filter((entry): entry is ArtifactSummary => entry !== null);

  const body = artifactEntries.length === 0
    ? '<section class="panel"><p class="empty">No bounded artifact references are currently available.</p></section>'
    : `<div class="panel-grid">\n${artifactEntries.map(entry => renderArtifactSummaryCard(entry)).join("\n")}\n    </div>`;

  return {
    statusCode: 200,
    html: renderPage({
      title: "Level 1 Readonly Artifacts",
      eyebrow: "Protected internal artifact viewer",
      lede: "A bounded readonly artifact reference view for existing review-pack outputs.",
      notice: "This is a readonly artifact reference view. It does not edit, regenerate, delete, or authorize artifacts.",
      pageKey: "artifacts",
      currentHref: "/console/artifacts",
      body,
    }),
  };
}

export async function renderEvidencePage(): Promise<RenderedViewerPage> {
  const reviewPackRunIds = await listDirectoryNames(getReviewPacksRoot());
  const evidenceEntries = (
    await Promise.all(reviewPackRunIds.map(runId => buildEvidenceSummary(runId)))
  ).filter((entry): entry is EvidenceSummary => entry !== null);

  const body = evidenceEntries.length === 0
    ? '<section class="panel"><p class="empty">No recorded evidence references are currently available.</p></section>'
    : `<div class="panel-grid">\n${evidenceEntries.map(entry => renderEvidenceSummaryCard(entry)).join("\n")}\n    </div>`;

  return {
    statusCode: 200,
    html: renderPage({
      title: "Level 1 Readonly Evidence",
      eyebrow: "Protected internal evidence viewer",
      lede: "A bounded readonly evidence summary derived from recorded review-pack artifacts.",
      notice: "This is recorded evidence review only. It does not synthesize PASS, certify live repo truth, or authorize gate changes.",
      pageKey: "evidence",
      currentHref: "/console/evidence",
      body,
    }),
  };
}

export async function renderDecisionDebtPage(): Promise<RenderedViewerPage> {
  const { entries, skippedCount } = await collectDecisionDebtSummaries();
  const skippedNote = skippedCount > 0
    ? '<section class="panel"><p>Some unresolved runs were skipped because required readonly artifacts were unavailable.</p></section>'
    : "";
  const body = entries.length === 0
    ? `${skippedNote}<section class="panel"><p class="empty">No unresolved route artifacts are currently available for readonly visibility.</p></section>`
    : `${skippedNote}<div class="panel-grid">\n${entries.map(entry => renderDecisionDebtSummaryCard(entry)).join("\n")}\n    </div>`;

  return {
    statusCode: 200,
    html: renderPage({
      title: "Level 1 Readonly Decision Debt",
      eyebrow: "Protected internal unresolved-route viewer",
      lede: "A readonly unresolved-route visibility surface over existing orchestrator artifacts only.",
      notice: "This page is a readonly visibility surface over existing unresolved route artifacts. It does not authorize execution, mutation, dismissal, resolution, queue processing, or continuation of any gate. It does not create or formalize a decision-debt artifact schema.",
      pageKey: "decision-debt",
      currentHref: "/console/decision-debt",
      body,
    }),
  };
}
