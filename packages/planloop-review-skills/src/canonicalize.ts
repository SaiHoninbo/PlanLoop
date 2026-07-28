import type { ReviewResolution, ValidationResult } from "./contracts.js";

const TOP_LEVEL_ORDER: Record<string, string[]> = {
  "review-resolution": [
    "documentType", "documentVersion", "routerApiVersion", "status", "selectedSkill", "selectedProfile",
    "taskDetection", "languageDetection", "applicableChecks", "requiredEvidence", "requiredCapabilities",
    "capabilityCheckRequired", "compatibility", "governanceRefs", "findings",
  ],
  "validation-result": ["documentType", "documentVersion", "status", "errors", "governanceIntegrity"],
};

function arraySortKey(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const candidate = value as Record<string, unknown>;
  if (candidate.path !== undefined || candidate.code !== undefined) {
    return `${String(candidate.path ?? "")}\u0000${String(candidate.code ?? "")}\u0000${String(candidate.message ?? "")}`;
  }
  return String(candidate.skillId ?? candidate.profileId ?? candidate.capabilityId ?? candidate.checkId ?? candidate.evidenceId ?? candidate.relativePath ?? candidate.value ?? "");
}

function canonicalValue(value: unknown, topLevel = false, documentType?: string): unknown {
  if (Array.isArray(value)) {
    return [...value]
      .sort((left, right) => arraySortKey(left).localeCompare(arraySortKey(right)))
      .map(item => canonicalValue(item, false, documentType));
  }
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const preferred = topLevel && documentType ? TOP_LEVEL_ORDER[documentType] ?? [] : [];
  const keys = Object.keys(record).sort((left, right) => {
    const leftIndex = preferred.indexOf(left);
    const rightIndex = preferred.indexOf(right);
    if (leftIndex !== -1 || rightIndex !== -1) return (leftIndex === -1 ? Number.MAX_SAFE_INTEGER : leftIndex) - (rightIndex === -1 ? Number.MAX_SAFE_INTEGER : rightIndex);
    return left.localeCompare(right);
  });
  return Object.fromEntries(keys.map(key => [key, canonicalValue(record[key], false, documentType)]));
}

export function canonicalJson(value: unknown): string {
  const documentType = value && typeof value === "object" && !Array.isArray(value)
    ? String((value as Record<string, unknown>).documentType ?? "")
    : undefined;
  return `${JSON.stringify(canonicalValue(value, true, documentType), null, 2)}\n`;
}

export function canonicalResolutionText(resolution: ReviewResolution): string {
  const requiredCapabilities = [...resolution.requiredCapabilities].sort((left, right) => left.capabilityId.localeCompare(right.capabilityId));
  const findings = [...resolution.findings].sort((left, right) => left.path.localeCompare(right.path) || left.code.localeCompare(right.code) || left.message.localeCompare(right.message));
  const lines = [
    "textFormatVersion: 1",
    `status: ${resolution.status}`,
    `skill: ${resolution.selectedSkill?.skillId ?? "none"}`,
    `profile: ${resolution.selectedProfile?.profileId ?? "none"}`,
    `capabilityCheckRequired: ${String(resolution.capabilityCheckRequired)}`,
    "requiredCapabilities:",
    ...requiredCapabilities.map(item => `- ${item.capabilityId}: ${item.necessity}/${item.status}`),
    "findings:",
    ...findings.map(item => `- ${item.code} [${item.severity}] ${item.path}: ${item.message}`),
  ];
  return `${lines.join("\n")}\n`;
}

export function canonicalValidationJson(result: ValidationResult<unknown>): string {
  return canonicalJson({
    documentType: "validation-result",
    documentVersion: 1,
    status: result.status,
    errors: result.errors,
    ...(result.governanceIntegrity ? { governanceIntegrity: result.governanceIntegrity } : {}),
  });
}
