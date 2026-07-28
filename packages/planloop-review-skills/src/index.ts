import { detectRepoLanguage, detectTaskType } from "./detection.js";
import { getBuiltInCompatibility, getBuiltInProfiles, getBuiltInSkills } from "./registry.js";
import { resolveReviewRequest } from "./router.js";
import { validateRegistry, validateReviewRequest, validateReviewResolution } from "./validation.js";
import type {
  RegistryValidationOptions,
  RepoLanguageSignals,
  ReviewRegistry,
  ReviewRequest,
  ReviewResolution,
  TaskSignals,
  ValidationResult,
  ReviewSkill,
  ReviewProfile,
  CompatibilityDocument,
  LanguageDetection,
  TaskDetection,
} from "./contracts.js";

export function listSkills(): readonly ReviewSkill[] {
  return getBuiltInSkills();
}

export function listProfiles(): readonly ReviewProfile[] {
  return getBuiltInProfiles();
}

export function getCompatibility(): CompatibilityDocument {
  return getBuiltInCompatibility();
}

export { detectRepoLanguage, detectTaskType, resolveReviewRequest, validateRegistry, validateReviewRequest, validateReviewResolution };

export type {
  CompatibilityDocument,
  LanguageDetection,
  RegistryValidationOptions,
  RepoLanguageSignals,
  ReviewRegistry,
  ReviewRequest,
  ReviewResolution,
  ReviewProfile,
  ReviewSkill,
  TaskDetection,
  TaskSignals,
  ValidationResult,
};
