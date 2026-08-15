import compatibility from "../compatibility/compatibility.json" with { type: "json" };
import acceptanceCloseout from "../skills/acceptance-closeout-review/skill.json" with { type: "json" };
import executionPackage from "../skills/execution-package-review/skill.json" with { type: "json" };
import gplMa from "../skills/gpl-ma-review/skill.json" with { type: "json" };
import planReview from "../skills/plan-review/skill.json" with { type: "json" };
import repoFirst from "../skills/repo-first-review/skill.json" with { type: "json" };
import generic from "../profiles/generic/profile.json" with { type: "json" };
import php from "../profiles/php/profile.json" with { type: "json" };
import python from "../profiles/python/profile.json" with { type: "json" };
import swift from "../profiles/swift/profile.json" with { type: "json" };
import typescript from "../profiles/typescript/profile.json" with { type: "json" };
import type {
  CompatibilityDocument,
  ReviewProfile,
  ReviewRegistry,
  ReviewSkill,
} from "./contracts.js";

const BUILT_IN_REGISTRY: ReviewRegistry = {
  documentType: "review-registry",
  documentVersion: 1,
  skills: [
    repoFirst,
    planReview,
    executionPackage,
    acceptanceCloseout,
    gplMa,
  ] as ReviewSkill[],
  profiles: [typescript, php, python, swift, generic] as ReviewProfile[],
  compatibility: compatibility as CompatibilityDocument,
};

export function getBuiltInRegistry(): ReviewRegistry {
  return BUILT_IN_REGISTRY;
}

export function getBuiltInSkills(): readonly ReviewSkill[] {
  return BUILT_IN_REGISTRY.skills;
}

export function getBuiltInProfiles(): readonly ReviewProfile[] {
  return BUILT_IN_REGISTRY.profiles;
}

export function getBuiltInCompatibility(): CompatibilityDocument {
  return BUILT_IN_REGISTRY.compatibility;
}
