import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import compatibilitySchema from "../schemas/compatibility.schema.json" with { type: "json" };
import registrySchema from "../schemas/review-registry.schema.json" with { type: "json" };
import requestSchema from "../schemas/review-request.schema.json" with { type: "json" };
import resolutionSchema from "../schemas/review-resolution.schema.json" with { type: "json" };
import profileSchema from "../schemas/review-profile.schema.json" with { type: "json" };
import skillSchema from "../schemas/skill.schema.json" with { type: "json" };
import { PROFILE_LANGUAGE_MAPPING, TASK_SKILL_MAPPING } from "./contracts.js";
import { normalizeRelativePath } from "./detection.js";
import type {
  GovernanceIntegrityResult,
  RegistryValidationOptions,
  ReviewRegistry,
  ReviewRequest,
  ReviewResolution,
  ValidationIssue,
  ValidationResult,
} from "./contracts.js";

const ajv = new Ajv2020({
  strict: true,
  allErrors: true,
  removeAdditional: false,
  useDefaults: false,
  coerceTypes: false,
});

ajv.addSchema(skillSchema);
ajv.addSchema(profileSchema);
ajv.addSchema(compatibilitySchema);
ajv.addSchema(requestSchema);
ajv.addSchema(resolutionSchema);
ajv.addSchema(registrySchema);

const requestValidator = ajv.getSchema(requestSchema.$id) as ValidateFunction;
const resolutionValidator = ajv.getSchema(resolutionSchema.$id) as ValidateFunction;
const registryValidator = ajv.getSchema(registrySchema.$id) as ValidateFunction;

function issueFromAjv(error: ErrorObject): ValidationIssue {
  return {
    code: `SCHEMA_${error.keyword.toUpperCase()}`,
    message: error.message ?? "Schema validation failed.",
    path: error.instancePath || "/",
  };
}

function sortIssues(issues: ValidationIssue[]): ValidationIssue[] {
  return [...issues].sort((left, right) => left.path.localeCompare(right.path) || left.code.localeCompare(right.code) || left.message.localeCompare(right.message));
}

function result<T>(value: T | undefined, errors: ValidationIssue[], governanceIntegrity?: GovernanceIntegrityResult): ValidationResult<T> {
  const sorted = sortIssues(errors);
  return {
    status: sorted.length === 0 ? "PASS" : "FAIL",
    ...(sorted.length === 0 && value !== undefined ? { value } : {}),
    errors: sorted,
    ...(governanceIntegrity ? { governanceIntegrity } : {}),
  };
}

function duplicateIds(values: string[], path: string): ValidationIssue[] {
  const seen = new Set<string>();
  const errors: ValidationIssue[] = [];
  for (const [index, value] of values.entries()) {
    if (seen.has(value)) errors.push({ code: "DUPLICATE_ID", message: "Identifier must be unique.", path: `${path}/${index}` });
    seen.add(value);
  }
  return errors;
}

function validatePath(value: string, path: string): ValidationIssue[] {
  return normalizeRelativePath(value)
    ? []
    : [{ code: "INVALID_REPO_PATH", message: "Path must be normalized repo-relative POSIX path.", path }];
}

function validateRequestSemantics(request: ReviewRequest): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  for (const [index, path] of request.targetPaths.entries()) errors.push(...validatePath(path, `/targetPaths/${index}`));
  const signalGroups = [
    ["manifests", request.repoSignals.manifests],
    ["fileExtensions", request.repoSignals.fileExtensions],
    ["declaredLanguages", request.repoSignals.declaredLanguages],
  ] as const;
  for (const [group, signals] of signalGroups) {
    for (const [index, signal] of signals.entries()) {
      if (signal.path !== undefined) errors.push(...validatePath(signal.path, `/repoSignals/${group}/${index}/path`));
    }
  }
  errors.push(...duplicateIds(request.capabilityInventory.map(entry => entry.capabilityId), "/capabilityInventory"));
  return errors;
}

function validateNoBannedKeys(input: unknown, path = "/"): ValidationIssue[] {
  const banned = new Set(["safe_to_proceed", "execution_authorized", "human_approval", "formalAcceptanceDecision"]);
  const errors: ValidationIssue[] = [];
  if (Array.isArray(input)) {
    input.forEach((value, index) => errors.push(...validateNoBannedKeys(value, `${path}${index}/`)));
  } else if (input && typeof input === "object") {
    for (const [key, value] of Object.entries(input)) {
      if (banned.has(key)) errors.push({ code: "FORBIDDEN_OUTPUT_FIELD", message: `Field ${key} is forbidden in routing resolution.`, path: `${path}${key}` });
      if (key === "status" && (value === "PM_ACCEPTED" || value === "PM_REJECTED")) errors.push({ code: "FORBIDDEN_ACCEPTANCE_VALUE", message: "Formal acceptance values are forbidden in routing resolution.", path: `${path}${key}` });
      errors.push(...validateNoBannedKeys(value, `${path}${key}/`));
    }
  }
  return errors;
}

function validateRegistrySemantics(registry: ReviewRegistry): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  errors.push(...duplicateIds(registry.skills.map(skill => skill.skillId), "/skills"));
  errors.push(...duplicateIds(registry.profiles.map(profile => profile.profileId), "/profiles"));

  for (const [index, skill] of registry.skills.entries()) {
    if (TASK_SKILL_MAPPING[skill.taskType] !== skill.skillId) {
      errors.push({ code: "TASK_SKILL_MAPPING_INVALID", message: "Skill does not match the fixed task/skill mapping.", path: `/skills/${index}` });
    }
    if (skill.taskType === "ACCEPTANCE_CLOSEOUT") {
      for (const field of ["safe_to_proceed", "execution_authorized", "human_approval", "formalAcceptanceDecision", "PM_ACCEPTED", "PM_REJECTED"]) {
        if (!skill.forbiddenOutputFields.includes(field)) errors.push({ code: "ACCEPTANCE_BOUNDARY_INCOMPLETE", message: `Acceptance closeout must forbid ${field}.`, path: `/skills/${index}/forbiddenOutputFields` });
      }
    }
  }
  for (const [index, profile] of registry.profiles.entries()) {
    if (PROFILE_LANGUAGE_MAPPING[profile.language] !== profile.profileId) {
      errors.push({ code: "PROFILE_LANGUAGE_MAPPING_INVALID", message: "Profile does not match the fixed language/profile mapping.", path: `/profiles/${index}` });
    }
  }

  const references = registry.skills.flatMap(skill => skill.governanceRefs).concat(registry.profiles.flatMap(profile => profile.governanceRefs));
  for (const [index, reference] of references.entries()) {
    if (reference.contractId !== "PL_GPL_MA_FOUNDATION_CONTRACT_V1") errors.push({ code: "GOVERNANCE_CONTRACT_ID_INVALID", message: "Only the canonical GPL-MA contract may be referenced.", path: `/governanceRefs/${index}/contractId` });
    errors.push(...validatePath(reference.relativePath, `/governanceRefs/${index}/relativePath`));
    for (const [schemaIndex, schemaPath] of reference.schemaPaths.entries()) errors.push(...validatePath(schemaPath, `/governanceRefs/${index}/schemaPaths/${schemaIndex}`));
  }
  return errors;
}

function validateWith<T>(validator: ValidateFunction, input: unknown, semantics: (value: T) => ValidationIssue[] = () => []): ValidationResult<T> {
  const valid = validator(input);
  const schemaErrors = valid ? [] : (validator.errors ?? []).map(issueFromAjv);
  if (schemaErrors.length > 0 || !valid) return result<T>(undefined, schemaErrors);
  return result(input as T, semantics(input as T));
}

export function validateReviewRequest(input: unknown): ValidationResult<ReviewRequest> {
  return validateWith<ReviewRequest>(requestValidator, input, validateRequestSemantics);
}

export function validateReviewResolution(input: unknown): ValidationResult<ReviewResolution> {
  return validateWith<ReviewResolution>(resolutionValidator, input, value => validateNoBannedKeys(value));
}

export function validateRegistry(input: unknown, options: RegistryValidationOptions = {}): ValidationResult<ReviewRegistry> {
  const integrity = options.governanceIntegrity ?? { status: "NOT_CHECKED", findings: [] };
  const structural = validateWith<ReviewRegistry>(registryValidator, input, validateRegistrySemantics);
  const errors = [...structural.errors, ...integrity.findings];
  return result(structural.value, errors, integrity);
}
