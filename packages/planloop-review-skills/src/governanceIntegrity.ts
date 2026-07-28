import fs from "node:fs/promises";
import path from "node:path";
import type { GovernanceIntegrityResult, ReviewRegistry, ValidationIssue } from "./contracts.js";
import { normalizeRelativePath } from "./detection.js";

function issue(code: string, message: string, pathValue: string): ValidationIssue {
  return { code, message, path: pathValue };
}

function withinRoot(root: string, relativePath: string): string | null {
  if (!normalizeRelativePath(relativePath)) return null;
  const resolved = path.resolve(root, relativePath);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return resolved;
}

async function readJson(filePath: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

export async function verifyGovernanceIntegrity(
  registry: ReviewRegistry,
  governanceRoot: string,
): Promise<GovernanceIntegrityResult> {
  const findings: ValidationIssue[] = [];
  if (!path.isAbsolute(governanceRoot)) {
    return { status: "INVALID", findings: [issue("GOVERNANCE_REFERENCE_INVALID", "Governance root must be an explicit absolute path.", "/governanceRoot")] };
  }

  const references = registry.skills.flatMap(skill => skill.governanceRefs).concat(registry.profiles.flatMap(profile => profile.governanceRefs));
  const unique = new Map(references.map(reference => [`${reference.contractId}:${reference.relativePath}`, reference]));
  for (const reference of unique.values()) {
    const contractPath = withinRoot(governanceRoot, reference.relativePath);
    if (!contractPath) {
      findings.push(issue("GOVERNANCE_REFERENCE_INVALID", "Governance contract path is invalid or escapes the supplied root.", reference.relativePath));
      continue;
    }
    let contract: unknown;
    try {
      contract = await readJson(contractPath);
    } catch {
      findings.push(issue("GOVERNANCE_REFERENCE_INVALID", "Governance contract is missing or is not valid JSON.", reference.relativePath));
      continue;
    }
    if (!contract || typeof contract !== "object" || (contract as Record<string, unknown>).contractId !== reference.contractId) {
      findings.push(issue("GOVERNANCE_REFERENCE_INVALID", "Governance contractId does not match the declared reference.", reference.relativePath));
    }
    for (const schemaPathValue of reference.schemaPaths) {
      const schemaPath = withinRoot(governanceRoot, schemaPathValue);
      if (!schemaPath) {
        findings.push(issue("GOVERNANCE_REFERENCE_INVALID", "Governance schema path is invalid or escapes the supplied root.", schemaPathValue));
        continue;
      }
      try {
        await readJson(schemaPath);
      } catch {
        findings.push(issue("GOVERNANCE_REFERENCE_INVALID", "Governance schema is missing or is not valid JSON.", schemaPathValue));
      }
    }
  }
  const sorted = findings.sort((left, right) => left.path.localeCompare(right.path) || left.code.localeCompare(right.code));
  return { status: sorted.length === 0 ? "VERIFIED" : "INVALID", findings: sorted };
}
