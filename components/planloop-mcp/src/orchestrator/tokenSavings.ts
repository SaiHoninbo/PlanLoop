import fs from "node:fs/promises";
import path from "node:path";

export interface TokenSavingsSummaryInput {
  runsPath?: string;
  inputPath?: string;
  outputPath?: string;
}

export interface TokenEfficiencyRecord {
  sourcePath: string;
  fields: Record<string, string>;
  includedInTokenSummary: boolean;
  exclusionReasons: string[];
}

export interface TokenSavingsSummaryResult {
  inputMode: "runs" | "input";
  inputPath: string;
  outputPath?: string;
  markdown: string;
  records: TokenEfficiencyRecord[];
}

interface AggregateTotals {
  totalActualCodexTokens: number;
  totalEstimatedCodexOnlyTokensExpected: number;
  totalEstimatedSavedCodexTokensExpected: number;
  averageElapsedMinutes: number | null;
  totalHumanReworkRounds: number;
  totalCodexReworkRounds: number;
  totalBlockedCount: number;
  totalScopeDriftCount: number;
  totalValidationFailureCount: number;
  handoffFirstPassRate: number | null;
  allowedFilesPassRate: number | null;
  remoteAlignedRate: number | null;
  portfolioTokenSavingRatioExpected: number | null;
}

const TOKEN_EVIDENCE_HEADING = "## Token / Efficiency Evidence";
const NUMERIC_FIELDS = new Set([
  "actual_codex_total_tokens",
  "codex_reported_total_tokens",
  "codex_only_multiplier_low",
  "codex_only_multiplier_expected",
  "codex_only_multiplier_high",
  "estimated_codex_only_tokens_low",
  "estimated_codex_only_tokens_expected",
  "estimated_codex_only_tokens_high",
  "estimated_saved_codex_tokens_low",
  "estimated_saved_codex_tokens_expected",
  "estimated_saved_codex_tokens_high",
  "codex_token_saving_ratio_low",
  "codex_token_saving_ratio_expected",
  "codex_token_saving_ratio_high",
  "elapsed_minutes",
  "human_rework_rounds",
  "codex_rework_rounds",
  "blocked_count",
  "scope_drift_count",
  "validation_failure_count",
]);
const BOOLEAN_FIELDS = new Set([
  "handoff_ready_first_pass",
  "allowed_files_pass",
  "remote_aligned_after_closeout",
]);

function normalizeLine(line: string): string {
  return line.trim();
}

function toRecordPath(baseDir: string, sourcePath: string): string {
  const relativePath = path.relative(baseDir, sourcePath);
  return relativePath === "" ? path.basename(sourcePath) : relativePath;
}

function formatNumber(value: number | null): string {
  if (value === null || Number.isNaN(value)) {
    return "not declared";
  }

  return Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/u, "").replace(/\.$/u, "");
}

function formatRatio(value: number | null): string {
  if (value === null || Number.isNaN(value)) {
    return "not declared";
  }

  return `${(value * 100).toFixed(1)}%`;
}

function parseNumber(value: string | undefined): number | null {
  if (!value) {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseBoolean(value: string | undefined): boolean | null {
  if (!value) {
    return null;
  }

  if (/^true$/iu.test(value)) {
    return true;
  }

  if (/^false$/iu.test(value)) {
    return false;
  }

  return null;
}

async function readRequiredMarkdown(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Markdown input does not exist: ${filePath}`);
    }

    throw error;
  }
}

async function ensureDirectoryExists(directoryPath: string): Promise<void> {
  try {
    const stats = await fs.stat(directoryPath);
    if (!stats.isDirectory()) {
      throw new Error(`Runs path is not a directory: ${directoryPath}`);
    }
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Runs path does not exist: ${directoryPath}`);
    }

    throw error;
  }
}

async function ensureOutputDoesNotExist(filePath: string): Promise<void> {
  try {
    await fs.stat(filePath);
    throw new Error(`Output artifact already exists: ${filePath}`);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return;
    }

    throw error;
  }
}

async function listMarkdownFiles(directoryPath: string): Promise<string[]> {
  const entries = await fs.readdir(directoryPath, { withFileTypes: true });
  const discovered: string[] = [];

  for (const entry of entries) {
    const entryPath = path.join(directoryPath, entry.name);

    if (entry.isDirectory()) {
      discovered.push(...await listMarkdownFiles(entryPath));
      continue;
    }

    if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      discovered.push(entryPath);
    }
  }

  return discovered.sort((left, right) => left.localeCompare(right));
}

function extractTokenEfficiencyFields(markdown: string): Record<string, string> | null {
  const lines = markdown.split("\n");
  const startIndex = lines.findIndex(line => normalizeLine(line) === TOKEN_EVIDENCE_HEADING);

  if (startIndex === -1) {
    return null;
  }

  const fields: Record<string, string> = {};

  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const normalized = normalizeLine(line);

    if (normalized === "") {
      continue;
    }

    if (/^#{1,6}\s+/u.test(normalized)) {
      break;
    }

    const separatorIndex = normalized.indexOf(":");
    if (separatorIndex === -1) {
      continue;
    }

    const key = normalized.slice(0, separatorIndex).trim();
    const value = normalized.slice(separatorIndex + 1).trim();
    if (key !== "") {
      fields[key] = value;
    }
  }

  return fields;
}

function computeExpectedFields(fields: Record<string, string>): Record<string, string> {
  const normalized = { ...fields };
  const actualTotal =
    parseNumber(normalized.actual_codex_total_tokens) ?? parseNumber(normalized.codex_reported_total_tokens);

  if (!normalized.actual_codex_total_tokens && actualTotal !== null) {
    normalized.actual_codex_total_tokens = String(actualTotal);
  }

  const expectedMultiplier = parseNumber(normalized.codex_only_multiplier_expected);
  const expectedCodexOnly = parseNumber(normalized.estimated_codex_only_tokens_expected);

  if (expectedCodexOnly === null && actualTotal !== null && expectedMultiplier !== null) {
    normalized.estimated_codex_only_tokens_expected = String(actualTotal * expectedMultiplier);
  }

  const recomputedExpectedCodexOnly = parseNumber(normalized.estimated_codex_only_tokens_expected);
  const expectedSavedTokens = parseNumber(normalized.estimated_saved_codex_tokens_expected);

  if (expectedSavedTokens === null && actualTotal !== null && recomputedExpectedCodexOnly !== null) {
    normalized.estimated_saved_codex_tokens_expected = String(recomputedExpectedCodexOnly - actualTotal);
  }

  const expectedSavingRatio = parseNumber(normalized.codex_token_saving_ratio_expected);

  if (
    expectedSavingRatio === null &&
    actualTotal !== null &&
    recomputedExpectedCodexOnly !== null &&
    recomputedExpectedCodexOnly !== 0
  ) {
    normalized.codex_token_saving_ratio_expected = String(1 - actualTotal / recomputedExpectedCodexOnly);
  }

  return normalized;
}

function buildRecord(sourcePath: string, markdown: string): TokenEfficiencyRecord {
  const extractedFields = extractTokenEfficiencyFields(markdown);

  if (extractedFields === null) {
    return {
      sourcePath,
      fields: {},
      includedInTokenSummary: false,
      exclusionReasons: ["no Token / Efficiency Evidence section"],
    };
  }

  const fields = computeExpectedFields(extractedFields);
  const exclusionReasons: string[] = [];
  const actualTotal = parseNumber(fields.actual_codex_total_tokens);
  const expectedTotal = parseNumber(fields.estimated_codex_only_tokens_expected);

  if (actualTotal === null) {
    exclusionReasons.push("missing actual_codex_total_tokens");
  }

  if (fields.codex_only_multiplier_expected !== undefined && parseNumber(fields.codex_only_multiplier_expected) === null) {
    exclusionReasons.push("invalid codex_only_multiplier_expected");
  }

  if (expectedTotal === null) {
    exclusionReasons.push("missing estimated_codex_only_tokens_expected");
  }

  if (expectedTotal !== null && expectedTotal <= 0) {
    exclusionReasons.push("invalid estimated_codex_only_tokens_expected");
  }

  return {
    sourcePath,
    fields,
    includedInTokenSummary: exclusionReasons.length === 0,
    exclusionReasons,
  };
}

function countConfidence(records: TokenEfficiencyRecord[]): Record<string, number> {
  const counts = {
    high: 0,
    medium: 0,
    low: 0,
    not_declared: 0,
  };

  for (const record of records) {
    const confidence = record.fields.confidence?.toLowerCase();
    if (confidence === "high" || confidence === "medium" || confidence === "low") {
      counts[confidence] += 1;
    } else {
      counts.not_declared += 1;
    }
  }

  return counts;
}

function computeAggregateTotals(records: TokenEfficiencyRecord[]): AggregateTotals {
  let totalActualCodexTokens = 0;
  let totalEstimatedCodexOnlyTokensExpected = 0;
  let totalEstimatedSavedCodexTokensExpected = 0;
  let elapsedMinutesSum = 0;
  let elapsedMinutesCount = 0;
  let totalHumanReworkRounds = 0;
  let totalCodexReworkRounds = 0;
  let totalBlockedCount = 0;
  let totalScopeDriftCount = 0;
  let totalValidationFailureCount = 0;
  let handoffFirstPassTrue = 0;
  let handoffFirstPassDeclared = 0;
  let allowedFilesPassTrue = 0;
  let allowedFilesPassDeclared = 0;
  let remoteAlignedTrue = 0;
  let remoteAlignedDeclared = 0;

  for (const record of records) {
    if (record.includedInTokenSummary) {
      totalActualCodexTokens += parseNumber(record.fields.actual_codex_total_tokens) ?? 0;
      totalEstimatedCodexOnlyTokensExpected += parseNumber(record.fields.estimated_codex_only_tokens_expected) ?? 0;
      totalEstimatedSavedCodexTokensExpected += parseNumber(record.fields.estimated_saved_codex_tokens_expected) ?? 0;
    }

    const elapsedMinutes = parseNumber(record.fields.elapsed_minutes);
    if (elapsedMinutes !== null) {
      elapsedMinutesSum += elapsedMinutes;
      elapsedMinutesCount += 1;
    }

    totalHumanReworkRounds += parseNumber(record.fields.human_rework_rounds) ?? 0;
    totalCodexReworkRounds += parseNumber(record.fields.codex_rework_rounds) ?? 0;
    totalBlockedCount += parseNumber(record.fields.blocked_count) ?? 0;
    totalScopeDriftCount += parseNumber(record.fields.scope_drift_count) ?? 0;
    totalValidationFailureCount += parseNumber(record.fields.validation_failure_count) ?? 0;

    const handoffFirstPass = parseBoolean(record.fields.handoff_ready_first_pass);
    if (handoffFirstPass !== null) {
      handoffFirstPassDeclared += 1;
      if (handoffFirstPass) {
        handoffFirstPassTrue += 1;
      }
    }

    const allowedFilesPass = parseBoolean(record.fields.allowed_files_pass);
    if (allowedFilesPass !== null) {
      allowedFilesPassDeclared += 1;
      if (allowedFilesPass) {
        allowedFilesPassTrue += 1;
      }
    }

    const remoteAligned = parseBoolean(record.fields.remote_aligned_after_closeout);
    if (remoteAligned !== null) {
      remoteAlignedDeclared += 1;
      if (remoteAligned) {
        remoteAlignedTrue += 1;
      }
    }
  }

  return {
    totalActualCodexTokens,
    totalEstimatedCodexOnlyTokensExpected,
    totalEstimatedSavedCodexTokensExpected,
    portfolioTokenSavingRatioExpected:
      totalEstimatedCodexOnlyTokensExpected > 0
        ? 1 - totalActualCodexTokens / totalEstimatedCodexOnlyTokensExpected
        : null,
    averageElapsedMinutes: elapsedMinutesCount > 0 ? elapsedMinutesSum / elapsedMinutesCount : null,
    totalHumanReworkRounds,
    totalCodexReworkRounds,
    totalBlockedCount,
    totalScopeDriftCount,
    totalValidationFailureCount,
    handoffFirstPassRate: handoffFirstPassDeclared > 0 ? handoffFirstPassTrue / handoffFirstPassDeclared : null,
    allowedFilesPassRate: allowedFilesPassDeclared > 0 ? allowedFilesPassTrue / allowedFilesPassDeclared : null,
    remoteAlignedRate: remoteAlignedDeclared > 0 ? remoteAlignedTrue / remoteAlignedDeclared : null,
  };
}

function buildExcludedRecordsLines(baseDir: string, records: TokenEfficiencyRecord[]): string[] {
  const excluded = records.filter(record => record.exclusionReasons.length > 0);
  if (excluded.length === 0) {
    return ["- none"];
  }

  return excluded.map(record => `- ${toRecordPath(baseDir, record.sourcePath)}: ${record.exclusionReasons.join(", ")}`);
}

function buildSummaryMarkdown(input: {
  inputMode: "runs" | "input";
  inputPath: string;
  baseDir: string;
  scannedFiles: string[];
  records: TokenEfficiencyRecord[];
}): string {
  const recordsWithSection = input.records.filter(record => Object.keys(record.fields).length > 0);
  const recordsIncluded = input.records.filter(record => record.includedInTokenSummary);
  const recordsExcluded = recordsWithSection.filter(record => !record.includedInTokenSummary);
  const confidenceCounts = countConfidence(recordsWithSection);
  const totals = computeAggregateTotals(recordsWithSection);

  return [
    "# Token Savings Summary",
    "",
    "## Source",
    `input_mode: ${input.inputMode}`,
    `input_path: ${input.inputPath}`,
    `generated_at: ${new Date().toISOString()}`,
    "",
    "## Record Counts",
    `files_scanned: ${input.scannedFiles.length}`,
    `records_with_token_efficiency_section: ${recordsWithSection.length}`,
    `records_included_in_token_summary: ${recordsIncluded.length}`,
    `records_excluded_from_token_summary: ${recordsExcluded.length}`,
    "",
    "## Token Summary",
    `total_actual_codex_tokens: ${formatNumber(totals.totalActualCodexTokens)}`,
    `total_estimated_codex_only_tokens_expected: ${formatNumber(totals.totalEstimatedCodexOnlyTokensExpected)}`,
    `total_estimated_saved_codex_tokens_expected: ${formatNumber(totals.totalEstimatedSavedCodexTokensExpected)}`,
    `portfolio_token_saving_ratio_expected: ${formatRatio(totals.portfolioTokenSavingRatioExpected)}`,
    "",
    "## Efficiency Summary",
    `average_elapsed_minutes: ${formatNumber(totals.averageElapsedMinutes)}`,
    `total_human_rework_rounds: ${formatNumber(totals.totalHumanReworkRounds)}`,
    `total_codex_rework_rounds: ${formatNumber(totals.totalCodexReworkRounds)}`,
    `total_blocked_count: ${formatNumber(totals.totalBlockedCount)}`,
    `total_scope_drift_count: ${formatNumber(totals.totalScopeDriftCount)}`,
    `total_validation_failure_count: ${formatNumber(totals.totalValidationFailureCount)}`,
    `handoff_first_pass_rate: ${formatRatio(totals.handoffFirstPassRate)}`,
    `allowed_files_pass_rate: ${formatRatio(totals.allowedFilesPassRate)}`,
    `remote_aligned_rate: ${formatRatio(totals.remoteAlignedRate)}`,
    "",
    "## Confidence Breakdown",
    `high: ${confidenceCounts.high}`,
    `medium: ${confidenceCounts.medium}`,
    `low: ${confidenceCounts.low}`,
    `not_declared: ${confidenceCounts.not_declared}`,
    "",
    "## Excluded Records",
    ...buildExcludedRecordsLines(input.baseDir, input.records),
    "",
    "## Boundary",
    "This summary is aggregate evidence only.",
    "It does not authorize execution.",
    "It does not replace Human approval.",
    "It does not replace execution gates.",
    "Estimated Codex-only tokens are estimates, not actual usage.",
    "This summary is not pricing truth or billing truth.",
    "",
  ].join("\n");
}

export async function createTokenSavingsSummary(
  input: TokenSavingsSummaryInput,
): Promise<TokenSavingsSummaryResult> {
  if (input.runsPath && input.inputPath) {
    throw new Error("Provide either --runs <directory> or --input <markdown-file>, not both.");
  }

  if (!input.runsPath && !input.inputPath) {
    throw new Error("Missing required --runs <directory> or --input <markdown-file>.");
  }

  const inputMode = input.runsPath ? "runs" : "input";
  const inputPath = path.resolve(input.runsPath ?? input.inputPath ?? "");
  const outputPath = input.outputPath ? path.resolve(input.outputPath) : undefined;

  if (inputMode === "runs") {
    await ensureDirectoryExists(inputPath);
  } else {
    await readRequiredMarkdown(inputPath);
  }

  if (outputPath) {
    await ensureOutputDoesNotExist(outputPath);
  }

  const scannedFiles =
    inputMode === "runs"
      ? await listMarkdownFiles(inputPath)
      : [inputPath];

  const records = await Promise.all(
    scannedFiles.map(async filePath => buildRecord(filePath, await readRequiredMarkdown(filePath))),
  );

  const markdown = buildSummaryMarkdown({
    inputMode,
    inputPath,
    baseDir: inputMode === "runs" ? inputPath : path.dirname(inputPath),
    scannedFiles,
    records,
  });

  if (outputPath) {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, markdown, "utf8");
  }

  return {
    inputMode,
    inputPath,
    outputPath,
    markdown,
    records,
  };
}

export const tokenSavingsInternals = {
  TOKEN_EVIDENCE_HEADING,
  NUMERIC_FIELDS,
  BOOLEAN_FIELDS,
  extractTokenEfficiencyFields,
  computeExpectedFields,
};
