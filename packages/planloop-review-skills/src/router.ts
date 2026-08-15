import { detectRepoLanguage, detectTaskType } from "./detection.js";
import { resolveProfile } from "./profileResolver.js";
import { getBuiltInRegistry } from "./registry.js";
import type {
  CapabilityDefinition,
  CapabilityInventoryEntry,
  CapabilityRequirement,
  CapabilityStatus,
  Finding,
  ReviewProfile,
  ReviewRegistry,
  ReviewRequest,
  ReviewResolution,
  ReviewSkill,
  ReviewTaskType,
  ReviewStatus,
  SkillId,
  TaskDetection,
  GovernanceReference,
} from "./contracts.js";
import { TASK_SKILL_MAPPING } from "./contracts.js";
import { validateReviewRequest } from "./validation.js";

function finding(code: string, message: string, path: string, severity: Finding["severity"]): Finding {
  return { code, message, path, severity };
}

function emptyTaskDetection(): TaskDetection {
  return { status: "FAIL", taskType: null, skillId: null, candidates: [], findings: [] };
}

function emptyResolution(registry: ReviewRegistry, findings: Finding[], status: ReviewStatus): ReviewResolution {
  return {
    documentType: "review-resolution",
    documentVersion: 1,
    routerApiVersion: 1,
    status,
    selectedSkill: null,
    selectedProfile: null,
    taskDetection: emptyTaskDetection(),
    languageDetection: { status: "FAIL", language: null, profileId: null, candidates: [], findings: [] },
    applicableChecks: [],
    requiredEvidence: [],
    requiredCapabilities: [],
    capabilityCheckRequired: false,
    compatibility: registry.compatibility,
    governanceRefs: [],
    findings,
  };
}

function mergeGovernanceRefs(skill: ReviewSkill, profile: ReviewProfile): GovernanceReference[] {
  const refs = [...skill.governanceRefs, ...profile.governanceRefs];
  const merged = new Map<string, { contractId: string; relativePath: string; schemaPaths: Set<string> }>();
  for (const reference of refs) {
    const key = `${reference.contractId}:${reference.relativePath}`;
    const existing = merged.get(key) ?? {
      contractId: reference.contractId,
      relativePath: reference.relativePath,
      schemaPaths: new Set<string>(),
    };
    for (const schemaPath of reference.schemaPaths) existing.schemaPaths.add(schemaPath);
    merged.set(key, existing);
  }
  return [...merged.values()]
    .map(reference => ({
      contractId: reference.contractId,
      relativePath: reference.relativePath,
      schemaPaths: [...reference.schemaPaths].sort(),
    }))
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath) || left.contractId.localeCompare(right.contractId));
}

function mergeCapabilityDeclarations(skill: ReviewSkill, profile: ReviewProfile): CapabilityRequirement[] {
  const merged = new Map<string, { necessity: "required" | "recommended"; purposes: Set<string>; sources: Set<string> }>();
  const add = (source: string, necessity: "required" | "recommended", declaration: CapabilityDefinition): void => {
    const prior = merged.get(declaration.capabilityId) ?? {
      necessity: "recommended",
      purposes: new Set<string>(),
      sources: new Set<string>(),
    };
    if (necessity === "required") prior.necessity = "required";
    prior.purposes.add(declaration.purpose);
    prior.sources.add(source);
    merged.set(declaration.capabilityId, prior);
  };
  for (const declaration of skill.capabilities.required) add(skill.skillId, "required", declaration);
  for (const declaration of skill.capabilities.recommended) add(skill.skillId, "recommended", declaration);
  for (const declaration of profile.capabilities.required) add(profile.profileId, "required", declaration);
  for (const declaration of profile.capabilities.recommended) add(profile.profileId, "recommended", declaration);

  return [...merged.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([capabilityId, value]) => ({
      capabilityId,
      necessity: value.necessity,
      purpose: [...value.purposes].sort().join(" | "),
      status: "UNKNOWN" as CapabilityStatus,
      sources: [...value.sources].sort(),
    }));
}

function capabilityStatus(entries: CapabilityInventoryEntry[], capabilityId: string): CapabilityStatus {
  return entries.find(entry => entry.capabilityId === capabilityId)?.status ?? "UNKNOWN";
}

function capabilityRank(status: CapabilityStatus): number {
  return { FORBIDDEN: 4, UNAVAILABLE: 3, UNKNOWN: 2, AVAILABLE: 1 }[status];
}

function applyCapabilityInventory(
  requirements: CapabilityRequirement[],
  inventory: CapabilityInventoryEntry[],
): { requirements: CapabilityRequirement[]; findings: Finding[]; capabilityCheckRequired: boolean } {
  const findings: Finding[] = [];
  let capabilityCheckRequired = false;
  const result = requirements.map(requirement => {
    const status = capabilityStatus(inventory, requirement.capabilityId);
    if (requirement.necessity === "required" && (status === "FORBIDDEN" || status === "UNAVAILABLE")) {
      findings.push(finding(
        "REQUIRED_CAPABILITY_UNAVAILABLE",
        `Required capability ${requirement.capabilityId} is ${status}.`,
        `/capabilityInventory/${requirement.capabilityId}`,
        "BLOCKED",
      ));
    }
    if (requirement.necessity === "required" && status === "UNKNOWN") capabilityCheckRequired = true;
    if (requirement.necessity === "recommended" && status !== "AVAILABLE") {
      findings.push(finding(
        "RECOMMENDED_CAPABILITY_NOT_AVAILABLE",
        `Recommended capability ${requirement.capabilityId} is ${status}.`,
        `/capabilityInventory/${requirement.capabilityId}`,
        "NOTE",
      ));
    }
    return { ...requirement, status };
  });
  return { requirements: result, findings, capabilityCheckRequired };
}

function syntheticTaskDetection(taskType: ReviewTaskType, skillId: SkillId): TaskDetection {
  return {
    status: "PASS",
    taskType,
    skillId,
    candidates: [{ value: taskType, score: 1 }],
    findings: [],
  };
}

function selectSkill(
  request: ReviewRequest,
  registry: ReviewRegistry,
): { skill: ReviewSkill | null; taskDetection: TaskDetection; findings: Finding[] } {
  const findings: Finding[] = [];
  const byId = new Map(registry.skills.map(skill => [skill.skillId, skill]));
  const explicitSkill = request.explicitSkillId ? byId.get(request.explicitSkillId) : undefined;
  if (request.explicitSkillId && !explicitSkill) {
    findings.push(finding("SKILL_NOT_REGISTERED", "Requested skill is not present in the registry.", "/explicitSkillId", "ERROR"));
    return { skill: null, taskDetection: emptyTaskDetection(), findings };
  }

  const detected = detectTaskType(request.taskSignals);
  if (explicitSkill && request.explicitTaskType && explicitSkill.taskType !== request.explicitTaskType) {
    findings.push(finding("EXPLICIT_ROUTE_CONFLICT", "Explicit skill and task type do not match the fixed task/skill mapping.", "/explicitSkillId", "ERROR"));
    return { skill: null, taskDetection: detected, findings };
  }
  if (explicitSkill) {
    return { skill: explicitSkill, taskDetection: syntheticTaskDetection(explicitSkill.taskType, explicitSkill.skillId), findings };
  }
  if (request.explicitTaskType) {
    const skillId = TASK_SKILL_MAPPING[request.explicitTaskType];
    const skill = byId.get(skillId);
    if (!skill) {
      findings.push(finding("SKILL_NOT_REGISTERED", "Mapped skill is not present in the registry.", "/explicitTaskType", "ERROR"));
      return { skill: null, taskDetection: syntheticTaskDetection(request.explicitTaskType, skillId), findings };
    }
    return { skill, taskDetection: syntheticTaskDetection(request.explicitTaskType, skillId), findings };
  }
  if (detected.status !== "PASS" || !detected.skillId) return { skill: null, taskDetection: detected, findings };
  const skill = byId.get(detected.skillId);
  if (!skill) {
    findings.push(finding("SKILL_NOT_REGISTERED", "Detected skill is not present in the registry.", "/taskSignals", "ERROR"));
  }
  return { skill: skill ?? null, taskDetection: detected, findings };
}

function overallStatus(findings: Finding[]): ReviewResolution["status"] {
  if (findings.some(item => item.severity === "ERROR")) return "FAIL";
  if (findings.some(item => item.severity === "BLOCKED")) return "BLOCKED";
  return "PASS";
}

export function resolveReviewRequest(request: ReviewRequest, registry: ReviewRegistry = getBuiltInRegistry()): ReviewResolution {
  const validation = validateReviewRequest(request);
  if (validation.status === "FAIL") {
    return emptyResolution(
      registry,
      validation.errors.map(error => ({ code: error.code, message: error.message, path: error.path, severity: "ERROR" })),
      "FAIL",
    );
  }

  const languageSignals = {
    targetPaths: request.targetPaths,
    ...request.repoSignals,
  };
  const languageDetection = detectRepoLanguage(languageSignals);
  const profileSelection = resolveProfile(request, languageDetection, registry.profiles);
  const skillSelection = selectSkill(request, registry);
  const findings: Finding[] = [
    ...profileSelection.findings,
    ...profileSelection.detection.findings,
    ...skillSelection.findings,
    ...skillSelection.taskDetection.findings,
  ];

  if (!skillSelection.skill || !profileSelection.profile) {
    const status = overallStatus(findings);
    return {
      ...emptyResolution(registry, findings, status),
      taskDetection: skillSelection.taskDetection,
      languageDetection: profileSelection.detection,
    };
  }

  const requirements = mergeCapabilityDeclarations(skillSelection.skill, profileSelection.profile);
  const capabilityResult = applyCapabilityInventory(requirements, request.capabilityInventory);
  findings.push(...capabilityResult.findings);

  const resolution: ReviewResolution = {
    documentType: "review-resolution",
    documentVersion: 1,
    routerApiVersion: 1,
    status: overallStatus(findings),
    selectedSkill: { skillId: skillSelection.skill.skillId, skillVersion: skillSelection.skill.skillVersion },
    selectedProfile: { profileId: profileSelection.profile.profileId, profileVersion: profileSelection.profile.profileVersion },
    taskDetection: skillSelection.taskDetection,
    languageDetection: profileSelection.detection,
    applicableChecks: [...skillSelection.skill.checks].sort((left, right) => left.checkId.localeCompare(right.checkId)),
    requiredEvidence: [...skillSelection.skill.requiredEvidence].sort((left, right) => left.evidenceId.localeCompare(right.evidenceId)),
    requiredCapabilities: capabilityResult.requirements,
    capabilityCheckRequired: capabilityResult.capabilityCheckRequired,
    compatibility: registry.compatibility,
    governanceRefs: mergeGovernanceRefs(skillSelection.skill, profileSelection.profile),
    findings,
  };
  return resolution;
}
