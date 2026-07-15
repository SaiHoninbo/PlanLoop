import fs from "node:fs/promises";
import path from "node:path";

export const EXECUTION_MODES = [
  "FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
  "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
  "PLAN_THEN_IMPLEMENT",
  "SPLIT_GATE_ONLY_WHEN_NEEDED",
  "BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK",
] as const;

export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export interface CreateExecutionModeDecisionInput {
  requestPath: string;
  outputPath?: string;
  repoAdapterProfilePath?: string;
  accelerationCandidatePackPath?: string;
  repoVisibilitySummaryPath?: string;
  riskInputs?: string[];
  stopConditions?: string[];
}

export interface CreateExecutionModeDecisionResult {
  requestPath: string;
  outputPath: string;
  selectedMode: ExecutionMode;
  fallbackMode: ExecutionMode;
}

interface InputArtifact {
  label: string;
  path: string;
  content: string;
}

interface ModeDecision {
  selectedMode: ExecutionMode;
  fallbackMode: ExecutionMode;
  decisionReason: string;
  rejectedModes: Array<{ mode: ExecutionMode; reason: string }>;
  fastLaneDecision: "ELIGIBLE" | "REJECTED";
  fastLaneMapping: ExecutionMode | "none";
  fastLaneRejectionCode: "BLOCKED_FAST_LANE_NOT_ELIGIBLE" | "none";
  fastLaneReason: string;
}

const DEFAULT_STOP_CONDITIONS = [
  "live repo truth shows dirty tracked files or unexpected staged files",
  "allowed files need expansion beyond the declared slice",
  "remote diverged or repo-local rules conflict with the proposed mode",
  "auth / payment / migration / destructive data path enters scope",
];

const DEFAULT_CODEX_VALIDATION = [
  "validate live repo truth inside the selected target repo before execution",
  "confirm exact allowed files and forbidden files before editing",
  "downgrade to a safer mode if repo-local rules or changed surface require it",
];

async function readRequiredMarkdown(filePath: string, label: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`${label} markdown does not exist: ${filePath}`);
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

function buildBulletList(items: string[], fallback: string): string[] {
  if (items.length === 0) {
    return [`- ${fallback}`];
  }

  return items.map(item => `- ${item}`);
}

function containsAny(text: string, patterns: string[]): boolean {
  return patterns.some(pattern => text.includes(pattern));
}

function analyzeModeDecision(allText: string): ModeDecision {
  const normalized = allText.toLowerCase();

  const blockedRepoTruth = containsAny(normalized, [
    "remote diverged",
    "repo truth changed",
    "dirty tracked",
    "dirty tracked files",
    "dirty baseline ambiguity",
    "dirty baseline",
    "staged files exist unexpectedly",
    "origin/main unavailable",
    "head unavailable",
    "branch unavailable",
    "unclassified local/operator files",
    "unclassified local operator files",
  ]);

  if (blockedRepoTruth) {
    return {
      selectedMode: "BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK",
      fallbackMode: "PLAN_THEN_IMPLEMENT",
      decisionReason:
        "The provided inputs already indicate a real repo-truth blocker. This artifact must recommend blocking rather than pretending planning can continue safely.",
      fastLaneDecision: "REJECTED",
      fastLaneMapping: "none",
      fastLaneRejectionCode: "BLOCKED_FAST_LANE_NOT_ELIGIBLE",
      fastLaneReason:
        "Fast Lane is rejected because repo-truth evidence or dirty-baseline safety is not clean enough for a bounded combined closeout.",
      rejectedModes: [
        {
          mode: "FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          reason: "Rejected because repo-truth blockers make fast closeout non-compliant.",
        },
        {
          mode: "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          reason: "Rejected because combined execution still depends on clean repo-local truth.",
        },
        {
          mode: "PLAN_THEN_IMPLEMENT",
          reason: "Rejected as the primary mode because planning cannot override a real repo-truth blocker.",
        },
        {
          mode: "SPLIT_GATE_ONLY_WHEN_NEEDED",
          reason: "Rejected because splitting gates does not resolve real repo-truth drift by itself.",
        },
      ],
    };
  }

  const splitRisk = containsAny(normalized, [
    "auth",
    "payment",
    "payments",
    "migration",
    "delete data",
    "destructive",
    "schema",
    "contract change",
    "security-sensitive",
    "security sensitive",
    "secret",
    "token",
    "tunnel",
    "credential",
    "filesystem permission",
    "execution authority",
  ]);

  if (splitRisk) {
    return {
      selectedMode: "SPLIT_GATE_ONLY_WHEN_NEEDED",
      fallbackMode: "PLAN_THEN_IMPLEMENT",
      decisionReason:
        "The inputs include high-risk contract, data, or security signals. The selector should bias toward split execution boundaries rather than force a combined closeout.",
      fastLaneDecision: "REJECTED",
      fastLaneMapping: "none",
      fastLaneRejectionCode: "BLOCKED_FAST_LANE_NOT_ELIGIBLE",
      fastLaneReason:
        "Fast Lane is rejected because the slice touches auth, secret, tunnel, authority, filesystem permission, or other security-sensitive surface.",
      rejectedModes: [
        {
          mode: "FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          reason: "Rejected because the risk surface is too high for fast closeout.",
        },
        {
          mode: "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          reason: "Rejected because one bounded combined batch would understate the risk surface.",
        },
        {
          mode: "PLAN_THEN_IMPLEMENT",
          reason: "Rejected as the primary mode because split handling is safer once high-risk signals are already known.",
        },
        {
          mode: "BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK",
          reason: "Rejected because high risk alone is not a repo-truth blocker.",
        },
      ],
    };
  }

  const needsPlan = containsAny(normalized, [
    "ambiguous",
    "unclear verification",
    "unclear boundary",
    "cross-module",
    "cross module",
    "architecture",
    "broad scope",
    "unknown scope",
    "multi-step",
    "multi step",
  ]);

  if (needsPlan) {
    return {
      selectedMode: "PLAN_THEN_IMPLEMENT",
      fallbackMode: "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
      decisionReason:
        "The inputs suggest scope or boundary ambiguity. The selector should require a short narrowing step before implementation instead of assuming a one-pass batch is already safe.",
      fastLaneDecision: "REJECTED",
      fastLaneMapping: "none",
      fastLaneRejectionCode: "BLOCKED_FAST_LANE_NOT_ELIGIBLE",
      fastLaneReason:
        "Fast Lane is rejected because the slice is not yet narrow enough for one bounded combined closeout review.",
      rejectedModes: [
        {
          mode: "FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          reason: "Rejected because the scope is not yet narrow enough for a fast path.",
        },
        {
          mode: "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          reason: "Rejected as the primary mode because ambiguity should be narrowed before closeout.",
        },
        {
          mode: "SPLIT_GATE_ONLY_WHEN_NEEDED",
          reason: "Rejected because ambiguity alone does not yet prove a hard split is required.",
        },
        {
          mode: "BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK",
          reason: "Rejected because ambiguity is not a repo-truth blocker.",
        },
      ],
    };
  }

  const fastSignals = containsAny(normalized, [
    "docs-only",
    "single file",
    "single-file",
    "small scope",
    "low risk",
    "exact allowed files",
    "typo",
    "copy change",
  ]);

  if (fastSignals) {
    return {
      selectedMode: "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
      fallbackMode: "PLAN_THEN_IMPLEMENT",
      decisionReason:
        "The inputs describe a small, bounded, low-risk slice with explicit scope signals. The selector can mark Fast Lane as eligible while still requiring repo-truth evidence at execution preflight.",
      fastLaneDecision: "ELIGIBLE",
      fastLaneMapping: "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
      fastLaneRejectionCode: "none",
      fastLaneReason:
        "Fast Lane is eligible because the slice looks small enough for a single bounded combined closeout review with explicit allowed-files and verification expectations.",
      rejectedModes: [
        {
          mode: "FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          reason:
            "Rejected because Fast Lane is a selector label that maps eligible work to COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE, not to every fast-looking execution mode.",
        },
        {
          mode: "PLAN_THEN_IMPLEMENT",
          reason: "Rejected because no meaningful planning ambiguity is present in the provided inputs.",
        },
        {
          mode: "SPLIT_GATE_ONLY_WHEN_NEEDED",
          reason: "Rejected because the risk surface is too small to justify split handling.",
        },
        {
          mode: "BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK",
          reason: "Rejected because no real repo-truth blocker was declared in the inputs.",
        },
      ],
    };
  }

  return {
    selectedMode: "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
    fallbackMode: "PLAN_THEN_IMPLEMENT",
    decisionReason:
      "The inputs suggest a bounded implementation slice without hard repo-truth blockers or high-risk contract changes. Combined execution is the default recommendation until Codex reruns repo-local validation.",
    fastLaneDecision: "REJECTED",
    fastLaneMapping: "none",
    fastLaneRejectionCode: "BLOCKED_FAST_LANE_NOT_ELIGIBLE",
    fastLaneReason:
      "Fast Lane is rejected because the current inputs do not explicitly prove a small enough low-risk slice for one bounded combined closeout review.",
    rejectedModes: [
      {
        mode: "FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
        reason: "Rejected because the provided context does not prove the slice is small enough for the fastest path.",
      },
      {
        mode: "PLAN_THEN_IMPLEMENT",
        reason: "Rejected as the primary mode because the current inputs are already narrow enough for a combined batch candidate.",
      },
      {
        mode: "SPLIT_GATE_ONLY_WHEN_NEEDED",
        reason: "Rejected because no high-risk contract, migration, or destructive signal was detected.",
      },
      {
        mode: "BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK",
        reason: "Rejected because no real repo-truth blocker was declared in the inputs.",
      },
    ],
  };
}

function buildExecutionModeDecisionMarkdown(input: {
  requestMarkdown: string;
  usedArtifacts: InputArtifact[];
  riskInputs: string[];
  stopConditions: string[];
  decision: ModeDecision;
}): string {
  const usedArtifacts = buildBulletList(
    input.usedArtifacts.map(artifact => `${artifact.label}: ${artifact.path}`),
    "No optional planning artifacts were supplied.",
  );
  const riskInputs = buildBulletList(
    input.riskInputs,
    "No extra risk inputs were supplied. The selector relied on the request and optional planning artifacts only.",
  );
  const rejectedModes = input.decision.rejectedModes.flatMap(entry => [
    `- ${entry.mode}`,
    `  reason: ${entry.reason}`,
  ]);

  return [
    "# Execution Mode Decision",
    "",
    "## Objective",
    input.requestMarkdown.trim(),
    "",
    "## Purpose",
    "This artifact suggests the lightest safe execution mode candidate for Codex.",
    "It narrows planning inputs into one preferred mode plus fallback and rejection reasoning.",
    "",
    "## Product Boundary",
    "- suggestion artifact only",
    "- not authorization",
    "- not live repo truth",
    "- not target repo governance enforcement",
    "- not cross-repo execution",
    "- Codex validates selected mode inside the target repo",
    "",
    "## Candidate Modes",
    ...EXECUTION_MODES.map(mode => `- ${mode}`),
    "",
    "## Selected Candidate Mode",
    input.decision.selectedMode,
    "",
    "## Fallback Mode",
    input.decision.fallbackMode,
    "",
    "## Fast Lane Assessment",
    `fast_lane_decision: ${input.decision.fastLaneDecision}`,
    "fast_lane_repo_truth_requirement: REQUIRED_AT_EXECUTION_PREFLIGHT",
    `fast_lane_mapping: ${input.decision.fastLaneMapping}`,
    `fast_lane_rejection_code: ${input.decision.fastLaneRejectionCode}`,
    "",
    "Fast Lane is a selector-level operational label for eligible low-risk combined slices.",
    "FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE is an existing execution mode / closeout shape and is not a synonym for Fast Lane.",
    "Fast Lane does not certify live repo truth. Repo truth evidence is required at execution preflight.",
    "",
    "## Decision Reason",
    input.decision.decisionReason,
    "",
    "## Fast Lane Reason",
    input.decision.fastLaneReason,
    "",
    "## Rejected Modes",
    ...rejectedModes,
    "",
    "## Risk Inputs",
    ...riskInputs,
    "",
    "## Repo-Profile Hints Used",
    ...usedArtifacts,
    "",
    "## Required Codex Validation",
    ...DEFAULT_CODEX_VALIDATION.map(item => `- ${item}`),
    "",
    "## Stop Conditions",
    ...buildBulletList(input.stopConditions, DEFAULT_STOP_CONDITIONS[0]),
    ...DEFAULT_STOP_CONDITIONS.slice(input.stopConditions.length === 0 ? 1 : 0).map(item => `- ${item}`),
    "",
    "## Non-Authorization Boundary",
    "This decision is a deterministic planning suggestion only.",
    "Codex must still validate repo-local truth, target-repo rules, exact allowed files, and verification requirements before execution.",
    "",
  ].join("\n");
}

export async function createExecutionModeDecision(
  input: CreateExecutionModeDecisionInput,
): Promise<CreateExecutionModeDecisionResult> {
  const requestPath = path.resolve(input.requestPath);
  const requestMarkdown = await readRequiredMarkdown(requestPath, "Request");
  const outputPath = path.resolve(
    input.outputPath ?? path.join(path.dirname(requestPath), "execution-mode-decision.md"),
  );

  const usedArtifacts: InputArtifact[] = [];
  const optionalArtifacts: Array<{ label: string; candidatePath?: string }> = [
    { label: "Repo adapter profile", candidatePath: input.repoAdapterProfilePath },
    { label: "Acceleration candidate pack", candidatePath: input.accelerationCandidatePackPath },
    { label: "Repo visibility bootstrap summary", candidatePath: input.repoVisibilitySummaryPath },
  ];

  for (const artifact of optionalArtifacts) {
    if (!artifact.candidatePath) {
      continue;
    }

    const resolvedPath = path.resolve(artifact.candidatePath);
    usedArtifacts.push({
      label: artifact.label,
      path: resolvedPath,
      content: await readRequiredMarkdown(resolvedPath, artifact.label),
    });
  }

  await ensureOutputDoesNotExist(outputPath);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  const riskInputs = input.riskInputs ?? [];
  const stopConditions = input.stopConditions ?? [];
  const decision = analyzeModeDecision(
    [
      requestMarkdown,
      ...usedArtifacts.map(artifact => artifact.content),
      ...riskInputs,
      ...stopConditions,
    ].join("\n\n"),
  );

  await fs.writeFile(
    outputPath,
    buildExecutionModeDecisionMarkdown({
      requestMarkdown,
      usedArtifacts,
      riskInputs,
      stopConditions,
      decision,
    }),
    "utf8",
  );

  return {
    requestPath,
    outputPath,
    selectedMode: decision.selectedMode,
    fallbackMode: decision.fallbackMode,
  };
}
