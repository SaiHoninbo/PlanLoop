import type {
  DeclaredLanguageSignal,
  DetectionCandidate,
  FileExtensionSignal,
  Finding,
  LanguageDetection,
  LanguageId,
  ManifestSignal,
  RepoLanguageSignals,
  ReviewTaskType,
  TaskDetection,
  TaskSignals,
} from "./contracts.js";
import { PROFILE_LANGUAGE_MAPPING, TASK_SKILL_MAPPING } from "./contracts.js";

const LANGUAGE_VALUES = new Set<LanguageId>(Object.keys(PROFILE_LANGUAGE_MAPPING) as LanguageId[]);

const TASK_TAG_MAPPING: Record<string, ReviewTaskType> = {
  REPO_FIRST: "REPO_FIRST",
  REPOFIRST: "REPO_FIRST",
  PLAN: "PLAN",
  PLAN_REVIEW: "PLAN",
  EXECUTION_PACKAGE: "EXECUTION_PACKAGE",
  EXECUTIONPACKAGE: "EXECUTION_PACKAGE",
  ACCEPTANCE_CLOSEOUT: "ACCEPTANCE_CLOSEOUT",
  ACCEPTANCECLOSEOUT: "ACCEPTANCE_CLOSEOUT",
  GPL_MA: "GPL_MA",
  GPLMA: "GPL_MA",
};

function finding(
  code: string,
  message: string,
  path: string,
  severity: Finding["severity"],
): Finding {
  return { code, message, path, severity };
}

function normalizeRelativePath(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const replaced = value.replaceAll("\\", "/");
  if (replaced.startsWith("/") || replaced.endsWith("/")) return null;
  const segments = replaced.split("/");
  if (segments.some(segment => segment.length === 0 || segment === "." || segment === "..")) {
    return null;
  }
  return segments.join("/");
}

function normalizeExtension(value: string): string {
  return value.trim().toLowerCase().replace(/^\./, "");
}

function pathInScope(path: string, targetPaths: string[]): boolean {
  if (targetPaths.length === 0) return true;
  return targetPaths.some(target => path === target || path.startsWith(`${target}/`));
}

interface NormalizedSignals {
  targetPaths: string[];
  manifests: ManifestSignal[];
  fileExtensions: FileExtensionSignal[];
  declaredLanguages: DeclaredLanguageSignal[];
  findings: Finding[];
}

function deduplicate<T>(values: T[], key: (value: T) => string): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const value of values) {
    const identity = key(value);
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(value);
  }
  return result;
}

function validateAndNormalizeSignals(signals: RepoLanguageSignals): NormalizedSignals {
  const findings: Finding[] = [];
  const normalizedTargets: string[] = [];
  for (const [index, target] of signals.targetPaths.entries()) {
    const normalized = normalizeRelativePath(target);
    if (!normalized) {
      findings.push(finding("INVALID_REPO_PATH", "Path must be a normalized repo-relative POSIX path.", `/targetPaths/${index}`, "ERROR"));
      continue;
    }
    normalizedTargets.push(normalized);
  }

  const manifests: ManifestSignal[] = [];
  for (const [index, signal] of signals.manifests.entries()) {
    const normalized = normalizeRelativePath(signal.path);
    if (!normalized) {
      findings.push(finding("INVALID_REPO_PATH", "Path must be a normalized repo-relative POSIX path.", `/repoSignals/manifests/${index}/path`, "ERROR"));
      continue;
    }
    manifests.push({...signal, path: normalized});
  }

  const fileExtensions: FileExtensionSignal[] = [];
  for (const [index, signal] of signals.fileExtensions.entries()) {
    const normalized = normalizeRelativePath(signal.path);
    if (!normalized) {
      findings.push(finding("INVALID_REPO_PATH", "Path must be a normalized repo-relative POSIX path.", `/repoSignals/fileExtensions/${index}/path`, "ERROR"));
      continue;
    }
    const extension = normalizeExtension(signal.extension);
    if (extension.length === 0) {
      findings.push(finding("INVALID_FILE_EXTENSION", "File extension signal must be non-empty.", `/repoSignals/fileExtensions/${index}/extension`, "ERROR"));
    }
    fileExtensions.push({...signal, path: normalized, extension});
  }

  const declaredLanguages: DeclaredLanguageSignal[] = [];
  for (const [index, signal] of signals.declaredLanguages.entries()) {
    if (signal.path === undefined) {
      declaredLanguages.push(signal);
      continue;
    }
    const normalized = normalizeRelativePath(signal.path);
    if (!normalized) {
      findings.push(finding("INVALID_REPO_PATH", "Path must be a normalized repo-relative POSIX path.", `/repoSignals/declaredLanguages/${index}/path`, "ERROR"));
      continue;
    }
    declaredLanguages.push({...signal, path: normalized});
  }

  return {
    targetPaths: [...new Set(normalizedTargets)].sort(),
    manifests: deduplicate(manifests, signal => `${signal.path}\u0000${signal.manifestId}\u0000${signal.language}`),
    fileExtensions: deduplicate(fileExtensions, signal => `${signal.path}\u0000${signal.extension}\u0000${signal.language}`),
    declaredLanguages: deduplicate(declaredLanguages, signal => `${signal.path ?? ""}\u0000${signal.language}`),
    findings,
  };
}

function inScopeSignal(path: string | undefined, targetPaths: string[]): boolean {
  return path === undefined || pathInScope(path, targetPaths);
}

function buildLanguageCandidates(
  manifests: ManifestSignal[],
  fileExtensions: FileExtensionSignal[],
  declaredLanguages: DeclaredLanguageSignal[],
  targetPaths: string[],
): DetectionCandidate<LanguageId>[] {
  const scores = new Map<LanguageId, number>();
  const add = (language: LanguageId, score: number): void => {
    if (language === "generic") return;
    scores.set(language, (scores.get(language) ?? 0) + score);
  };

  for (const signal of manifests) {
    if (pathInScope(signal.path, targetPaths)) add(signal.language, 10);
  }
  for (const signal of fileExtensions) {
    if (pathInScope(signal.path, targetPaths)) add(signal.language, 1);
  }
  for (const signal of declaredLanguages) {
    if (inScopeSignal(signal.path, targetPaths)) add(signal.language, 100);
  }

  return [...scores.entries()]
    .map(([value, score]) => ({ value, score }))
    .sort((left, right) => left.value.localeCompare(right.value));
}

export function detectRepoLanguage(signals: RepoLanguageSignals): LanguageDetection {
  const normalized = validateAndNormalizeSignals(signals);
  const findings = [...normalized.findings];

  const supportedSignals = [
    ...normalized.manifests,
    ...normalized.fileExtensions,
    ...normalized.declaredLanguages,
  ];
  for (const [index, signal] of supportedSignals.entries()) {
    if (!LANGUAGE_VALUES.has(signal.language)) {
      findings.push(finding("UNSUPPORTED_LANGUAGE", "Language is not registered in the profile mapping.", `/signals/${index}/language`, "ERROR"));
    }
  }
  if (findings.some(item => item.severity === "ERROR")) {
    return { status: "FAIL", language: null, profileId: null, candidates: [], findings };
  }

  const candidates = buildLanguageCandidates(
    normalized.manifests,
    normalized.fileExtensions,
    normalized.declaredLanguages,
    normalized.targetPaths,
  );
  if (candidates.length === 0) {
    return {
      status: "PASS",
      language: "generic",
      profileId: "generic",
      candidates,
      findings,
    };
  }

  const ranked = [...candidates].sort((left, right) => right.score - left.score || left.value.localeCompare(right.value));
  const [best, second] = ranked;
  if (second && best.score === second.score) {
    return {
      status: "BLOCKED",
      language: null,
      profileId: null,
      candidates,
      findings: [
        ...findings,
        finding("PROFILE_AMBIGUOUS", "Scoped language signals have equal top candidates.", "/repoSignals", "BLOCKED"),
      ],
    };
  }

  return {
    status: "PASS",
    language: best.value,
    profileId: best.value,
    candidates,
    findings,
  };
}

function normalizeTaskTag(tag: string): string {
  return tag.trim().toUpperCase().replace(/[\s-]+/g, "_");
}

export function detectTaskType(signals: TaskSignals): TaskDetection {
  const candidates = [...new Set(signals.tags.map(normalizeTaskTag))]
    .map(tag => TASK_TAG_MAPPING[tag])
    .filter((taskType): taskType is ReviewTaskType => taskType !== undefined)
    .filter((taskType, index, values) => values.indexOf(taskType) === index)
    .map(value => ({ value, score: 1 }))
    .sort((left, right) => left.value.localeCompare(right.value));

  if (candidates.length === 0) {
    return {
      status: "BLOCKED",
      taskType: null,
      skillId: null,
      candidates,
      findings: [finding("TASK_UNCLASSIFIED", "No registered task signal was provided.", "/taskSignals/tags", "BLOCKED")],
    };
  }
  if (candidates.length > 1) {
    return {
      status: "BLOCKED",
      taskType: null,
      skillId: null,
      candidates,
      findings: [finding("TASK_AMBIGUOUS", "Multiple task types were provided without an explicit override.", "/taskSignals/tags", "BLOCKED")],
    };
  }

  const taskType = candidates[0].value;
  return {
    status: "PASS",
    taskType,
    skillId: TASK_SKILL_MAPPING[taskType],
    candidates,
    findings: [],
  };
}

export { normalizeRelativePath, pathInScope };
