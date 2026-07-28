export const TASK_SKILL_MAPPING = {
  REPO_FIRST: "repo-first-review",
  PLAN: "plan-review",
  EXECUTION_PACKAGE: "execution-package-review",
  ACCEPTANCE_CLOSEOUT: "acceptance-closeout-review",
  GPL_MA: "gpl-ma-review",
} as const;

export const PROFILE_LANGUAGE_MAPPING = {
  typescript: "typescript",
  php: "php",
  python: "python",
  swift: "swift",
  generic: "generic",
} as const;

export type ReviewStatus = "PASS" | "FAIL" | "BLOCKED";
export type ValidationStatus = "PASS" | "FAIL";
export type ReviewTaskType = keyof typeof TASK_SKILL_MAPPING;
export type SkillId = (typeof TASK_SKILL_MAPPING)[ReviewTaskType];
export type LanguageId = keyof typeof PROFILE_LANGUAGE_MAPPING;
export type CapabilityStatus =
  | "AVAILABLE"
  | "UNAVAILABLE"
  | "UNKNOWN"
  | "FORBIDDEN";
export type CapabilityNecessity = "required" | "recommended";
export type CapabilityId = "ripgrep" | "language_server" | "ast_grep" | string;

export type RepoRelativePath = string;

export interface GovernanceReference {
  contractId: string;
  relativePath: RepoRelativePath;
  schemaPaths: RepoRelativePath[];
}

export interface CapabilityDefinition {
  capabilityId: CapabilityId;
  purpose: string;
}

export interface CapabilityDeclaration {
  required: CapabilityDefinition[];
  recommended: CapabilityDefinition[];
}

export interface CapabilityInventoryEntry {
  capabilityId: CapabilityId;
  status: CapabilityStatus;
}

export interface CapabilityRequirement {
  capabilityId: CapabilityId;
  necessity: CapabilityNecessity;
  purpose: string;
  status: CapabilityStatus;
  sources: string[];
}

export interface ReviewCheck {
  checkId: string;
  description: string;
  requiredEvidence: string[];
}

export interface EvidenceRequirement {
  evidenceId: string;
  description: string;
}

export interface ReviewSkill {
  documentType: "review-skill";
  documentVersion: 1;
  skillId: SkillId;
  skillVersion: string;
  taskType: ReviewTaskType;
  purpose: string;
  checks: ReviewCheck[];
  requiredEvidence: EvidenceRequirement[];
  capabilities: CapabilityDeclaration;
  governanceRefs: GovernanceReference[];
  instructionsPath: RepoRelativePath;
  forbiddenOutputFields: string[];
}

export interface ReviewProfile {
  documentType: "review-profile";
  documentVersion: 1;
  profileId: LanguageId;
  profileVersion: string;
  language: LanguageId;
  detection: {
    manifestIds: string[];
    extensions: string[];
  };
  supportedSkillIds: SkillId[];
  capabilities: CapabilityDeclaration;
  verificationHints: string[];
  governanceRefs: GovernanceReference[];
}

export type CompatibilityTargetStatus =
  | "SUPPORTED"
  | "LOCAL_CONTRACT_COMPATIBLE"
  | "CLI_CONSUMER_ONLY"
  | "DEFERRED"
  | "OUT_OF_SCOPE";

export interface CompatibilityDocument {
  documentType: "compatibility";
  documentVersion: 1;
  targets: Record<string, CompatibilityTargetStatus>;
}

export interface ReviewRegistry {
  documentType: "review-registry";
  documentVersion: 1;
  skills: ReviewSkill[];
  profiles: ReviewProfile[];
  compatibility: CompatibilityDocument;
}

export interface ManifestSignal {
  path: RepoRelativePath;
  manifestId: string;
  language: LanguageId;
}

export interface FileExtensionSignal {
  path: RepoRelativePath;
  extension: string;
  language: LanguageId;
}

export interface DeclaredLanguageSignal {
  path?: RepoRelativePath;
  language: LanguageId;
}

export interface RepoLanguageSignals {
  targetPaths: RepoRelativePath[];
  manifests: ManifestSignal[];
  fileExtensions: FileExtensionSignal[];
  declaredLanguages: DeclaredLanguageSignal[];
}

export interface TaskSignals {
  tags: string[];
}

export interface DetectionCandidate<T extends string> {
  value: T;
  score: number;
}

export interface Finding {
  code: string;
  message: string;
  path: string;
  severity: "ERROR" | "BLOCKED" | "NOTE";
}

export interface LanguageDetection {
  status: ReviewStatus;
  language: LanguageId | null;
  profileId: LanguageId | null;
  candidates: DetectionCandidate<LanguageId>[];
  findings: Finding[];
}

export interface TaskDetection {
  status: ReviewStatus;
  taskType: ReviewTaskType | null;
  skillId: SkillId | null;
  candidates: DetectionCandidate<ReviewTaskType>[];
  findings: Finding[];
}

export interface ReviewRequest {
  documentType: "review-request";
  documentVersion: 1;
  targetPaths: RepoRelativePath[];
  explicitSkillId?: SkillId;
  explicitTaskType?: ReviewTaskType;
  explicitProfileId?: LanguageId;
  explicitLanguage?: LanguageId;
  taskSignals: TaskSignals;
  repoSignals: Omit<RepoLanguageSignals, "targetPaths">;
  capabilityInventory: CapabilityInventoryEntry[];
  clientTarget?: string;
}

export interface SkillRef {
  skillId: SkillId;
  skillVersion: string;
}

export interface ProfileRef {
  profileId: LanguageId;
  profileVersion: string;
}

export interface ReviewResolution {
  documentType: "review-resolution";
  documentVersion: 1;
  routerApiVersion: 1;
  status: ReviewStatus;
  selectedSkill: SkillRef | null;
  selectedProfile: ProfileRef | null;
  taskDetection: TaskDetection;
  languageDetection: LanguageDetection;
  applicableChecks: ReviewCheck[];
  requiredEvidence: EvidenceRequirement[];
  requiredCapabilities: CapabilityRequirement[];
  capabilityCheckRequired: boolean;
  compatibility: CompatibilityDocument;
  governanceRefs: GovernanceReference[];
  findings: Finding[];
}

export interface ValidationIssue {
  code: string;
  message: string;
  path: string;
}

export interface GovernanceIntegrityResult {
  status: "NOT_CHECKED" | "VERIFIED" | "INVALID";
  findings: ValidationIssue[];
}

export interface RegistryValidationOptions {
  governanceIntegrity?: GovernanceIntegrityResult;
}

export interface ValidationResult<T> {
  status: ValidationStatus;
  value?: T;
  errors: ValidationIssue[];
  governanceIntegrity?: GovernanceIntegrityResult;
}
