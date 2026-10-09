import fs from "node:fs/promises";
import path from "node:path";
import {
  projectProvenDonorAccelerationV1,
  type ProvenDonorAccelerationProjectionV1,
} from "./provenDonorAccelerationProjectionV1.js";

export interface CreateCrossRepoAccelerationCandidatePackInput {
  requestPath: string;
  outputPath?: string;
  preferredTargetRepo?: string;
  targetRepoCandidates?: string[];
  knownBaseline?: string[];
  candidateScope?: string[];
  negativeScope?: string[];
  evidenceDefaults?: string[];
  /** Optional, strictly validated donor provenance. It is not target evidence or authority. */
  provenDonorProfile?: unknown;
}

export interface CreateCrossRepoAccelerationCandidatePackResult {
  requestPath: string;
  outputPath: string;
  preferredTargetRepo: string | null;
  provenDonorProfileDigest?: string;
}

async function readRequiredMarkdown(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Request markdown does not exist: ${filePath}`);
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

function buildCrossRepoAccelerationCandidatePackMarkdown(input: {
  objectiveMarkdown: string;
  preferredTargetRepo: string | null;
  targetRepoCandidates: string[];
  knownBaseline: string[];
  candidateScope: string[];
  negativeScope: string[];
  evidenceDefaults: string[];
  provenDonorProjection: ProvenDonorAccelerationProjectionV1 | null;
}): string {
  const preferredTargetRepo =
    input.preferredTargetRepo ??
    "Codex must identify the preferred validated target repo during repo-local narrowing.";
  const targetRepoCandidates = buildBulletList(
    input.targetRepoCandidates,
    "No repo candidates were predeclared. GPT should propose candidates before Codex narrows to one validated target repo.",
  );
  const baselineLines = buildBulletList(
    input.knownBaseline,
    "No baseline was predeclared. Codex must derive it from live repo truth.",
  );
  const candidateScopeLines = buildBulletList(
    input.candidateScope,
    "No candidate scope was predeclared. Codex must narrow exact allowed files.",
  );
  const negativeScopeLines = buildBulletList(
    input.negativeScope,
    "No negative scope was predeclared. Codex should define forbidden files before editing.",
  );
  const evidenceLines = buildBulletList(
    input.evidenceDefaults,
    "unit or integration tests",
  );
  const donorLines = input.provenDonorProjection
    ? buildProvenDonorProvenanceLines(input.provenDonorProjection)
    : [];

  return [
    "# Cross-Repo Acceleration Candidate Pack",
    "",
    "## Objective",
    input.objectiveMarkdown.trim(),
    "",
    "## Operating Model",
    "GPT attacks by expanding plausible acceleration paths.",
    "Codex defends by enforcing repo-local constraints inside one validated target repo.",
    "This pack supports planning across repos and execution inside one validated target repo only.",
    "",
    "## GPT Attack Summary",
    "This pack is an acceleration candidate, not authorization.",
    "GPT should:",
    "- maximize feasible development options",
    "- compress likely paths into a closeable slice",
    "- avoid unnecessary governance expansion",
    "- hand Codex a path that needs less reinvention and less back-and-forth",
    "",
    "## Target Repo Candidates",
    ...targetRepoCandidates,
    "",
    "## Preferred Target Repo",
    `- ${preferredTargetRepo}`,
    "Reason:",
    "- Prefer the repo where the real product or engineering outcome lands.",
    "- Treat repo-local governance as adapter input, not as the global process.",
    "",
    "## Fastest Plausible Path",
    "- Preferred mode: COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE when repo-local truth is clean and scope stays bounded.",
    "- Merge adjacent low-risk work only when Codex can keep one exact allowed-files boundary.",
    "",
    "## Safer Fallback Path",
    "- Use PLAN_THEN_IMPLEMENT if allowed files expand, repo docs conflict, or the changed surface stops being one closeable slice.",
    "- Keep the same target repo unless repo-local truth shows the routing decision was wrong.",
    "",
    "## Split Fallback Path",
    "- Split docs from implementation when mixed scope increases ambiguity.",
    "- Split only when repo-local truth, hard rules, or destructive-risk boundaries require it.",
    "",
    "## Work Type Classification",
    "- implementation / bugfix / refactor / docs / governance / audit",
    "- low / medium / high risk must be validated by Codex after repo-local precheck",
    "",
    "## Candidate Allowed Files",
    ...candidateScopeLines,
    "",
    "## Negative Scope",
    "Codex should treat these as forbidden unless repo-local narrowing explicitly changes them:",
    ...negativeScopeLines,
    "",
    "## Known Repo Baseline",
    ...baselineLines,
    "",
    ...donorLines,
    ...(donorLines.length > 0 ? [""] : []),
    "## Evidence Ladder",
    "Default evidence priority:",
    ...evidenceLines,
    "- browser smoke only if actual changed surface requires it",
    "- screenshot or browser proof only if user-facing visual change requires it",
    "Do not upgrade evidence requirements unless repo-local rules or the changed surface require it.",
    "Do not claim browser evidence from HTTP route tests.",
    "",
    "## Codex Repo-Local Constraint Checks",
    "Before execution, Codex must read and enforce:",
    "- AGENTS.md",
    "- README",
    "- relevant docs",
    "- package scripts",
    "- tests",
    "- existing governance or review patterns",
    "Codex must run:",
    "- git branch --show-current",
    "- git rev-parse HEAD",
    "- git rev-parse origin/main",
    "- git status --short --untracked-files=all",
    "- git diff --name-status",
    "- git diff --cached --name-status",
    "",
    "## Codex Narrowing Priority Order",
    "If constraints conflict, Codex should narrow in this order:",
    "1. reduce allowed files",
    "2. reduce feature scope",
    "3. convert combined batch to plan-then-implement",
    "4. split docs from implementation",
    "5. block only if live repo truth or a hard repo-local rule requires it",
    "",
    "## Block Only On Real Repo Truth Risk",
    "Codex should not block merely because governance exists.",
    "Block only when live repo truth, hard repo-local rules, unclear destructive risk, or allowed-files conflict requires it.",
    "Prefer narrowing over blocking.",
    "Prefer combined execution over split gate when compliant.",
    "",
    "## Stop Conditions",
    "Stop if:",
    "- dirty baseline conflicts with this work",
    "- staged files exist unexpectedly",
    "- remote diverged",
    "- target repo rules conflict with proposed scope",
    "- allowed files need expansion",
    "- browser evidence is required but unavailable",
    "- auth / payment / migration / destructive data path is touched",
    "",
    "## Execution Closure Requirements",
    "Codex must report:",
    "- result",
    "- formal state",
    "- selected_mode",
    "- reason",
    "- narrowed_allowed_files",
    "- rejected_modes",
    "- branch",
    "- HEAD",
    "- origin/main",
    "- changed files",
    "- verification results",
    "- browser evidence status",
    "- tracked dirty after",
    "- staged files after",
    "- commit hash",
    "- push status",
    "",
    "## Non-Authorization Boundary",
    "This pack is a product and implementation planning artifact.",
    "It does not authorize execution.",
    "GPT may propose aggressive acceleration candidates.",
    "Codex must still enforce repo-local constraints before execution.",
    "",
  ].join("\n");
}

function buildProvenDonorProvenanceLines(projection: ProvenDonorAccelerationProjectionV1): string[] {
  const source = projection.donorSourceIdentity;
  const capabilities = projection.capabilities.map(capability => {
    const mapping = `${capability.donorOwnerId} -> ${capability.targetOwnerId ?? "NO TARGET OWNER"}`;
    const delta = capability.adaptationSummary ? `; adaptation: ${capability.adaptationSummary}` : "";
    const refs = capability.evidenceRefs
      .map(reference => `${reference.path}#${reference.symbol}`)
      .join(", ");
    return `- ${capability.capabilityId} [${capability.disposition}] ${mapping}${delta}; donor refs: ${refs}`;
  });
  const candidates = projection.targetSemanticCandidates.length > 0
    ? projection.targetSemanticCandidates.map(candidate =>
      `- ${candidate.candidateId}: ${candidate.statement} [${candidate.semanticKind}; ${candidate.capabilityId} -> ${candidate.targetCapabilityId}; owner ${candidate.targetOwnerId}]\n  - Admission: ${candidate.admission}\n  - Provenance: ${candidate.provenanceRole}; targetClosureEvidence=${candidate.targetClosureEvidence}\n  - Donor refs: ${candidate.evidenceRefs.map(reference => `${reference.path}#${reference.symbol}`).join(", ")}`,
    )
    : ["- No target semantic candidates survived REJECT filtering."];

  return [
    "## Verified Donor Capability Provenance",
    `- Donor: ${source.displayName} (${source.repositoryId}) at ${source.revision}; tree ${source.tree}`,
    `- Profile digest: ${projection.profileDigest}`,
    "- Evidence role: capability provenance only; donor evidence is not target closure evidence, evidence applicability, or acceptance.",
    "- Donor semantics are provenance only and create candidates, never canonical target semantics or authority.",
    "",
    "### Capability Ownership and Adaptation",
    ...capabilities,
    "",
    "### Target Semantic Candidates",
    ...candidates,
    "- Handoff requires explicit EngineeringIntent V2 admission; this pack does not perform admission.",
  ];
}

export async function createCrossRepoAccelerationCandidatePack(
  input: CreateCrossRepoAccelerationCandidatePackInput,
): Promise<CreateCrossRepoAccelerationCandidatePackResult> {
  const requestPath = path.resolve(input.requestPath);
  const requestMarkdown = await readRequiredMarkdown(requestPath);
  const outputPath = path.resolve(
    input.outputPath ??
      path.join(path.dirname(requestPath), "cross-repo-acceleration-candidate-pack.md"),
  );

  const provenDonorProjection = input.provenDonorProfile === undefined
    ? null
    : projectProvenDonorAccelerationV1(input.provenDonorProfile);

  await ensureOutputDoesNotExist(outputPath);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  await fs.writeFile(
    outputPath,
    buildCrossRepoAccelerationCandidatePackMarkdown({
      objectiveMarkdown: requestMarkdown,
      preferredTargetRepo: input.preferredTargetRepo ?? null,
      targetRepoCandidates: input.targetRepoCandidates ?? [],
      knownBaseline: input.knownBaseline ?? [],
      candidateScope: input.candidateScope ?? [],
      negativeScope: input.negativeScope ?? [],
      evidenceDefaults: input.evidenceDefaults ?? [],
      provenDonorProjection,
    }),
    "utf8",
  );

  return {
    requestPath,
    outputPath,
    preferredTargetRepo: input.preferredTargetRepo ?? null,
    ...(provenDonorProjection ? { provenDonorProfileDigest: provenDonorProjection.profileDigest } : {}),
  };
}
