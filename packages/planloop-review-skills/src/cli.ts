#!/usr/bin/env node
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { canonicalJson, canonicalResolutionText, canonicalValidationJson } from "./canonicalize.js";
import { getBuiltInCompatibility, getBuiltInProfiles, getBuiltInSkills } from "./registry.js";
import { resolveReviewRequest } from "./router.js";
import { verifyGovernanceIntegrity } from "./governanceIntegrity.js";
import { validateRegistry, validateReviewRequest, validateReviewResolution } from "./validation.js";
import type { ReviewRegistry, ValidationResult } from "./contracts.js";

interface CliIo {
  stdout(value: string): void;
  stderr(value: string): void;
  stdin(): Promise<string>;
}

function defaultIo(): CliIo {
  return {
    stdout: value => process.stdout.write(value),
    stderr: value => process.stderr.write(value),
    stdin: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}

function valueAfter(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

function requireValue(argv: string[], flag: string): string {
  const value = valueAfter(argv, flag);
  if (!value || value.startsWith("--")) throw new Error(`Missing required value for ${flag}.`);
  return value;
}

async function readInput(file: string, io: CliIo): Promise<unknown> {
  const raw = file === "-" ? await io.stdin() : await fs.readFile(file, "utf8");
  return JSON.parse(raw);
}

function exitCode(status: "PASS" | "FAIL" | "BLOCKED"): number {
  return status === "PASS" ? 0 : status === "BLOCKED" ? 2 : 1;
}

function usage(io: CliIo, message: string): number {
  io.stderr(`${message}\n`);
  return 64;
}

function documentTypeMismatch(input: unknown, expected: string): ValidationResult<unknown> | undefined {
  if (!input || typeof input !== "object" || !("documentType" in input)) return undefined;
  const actual = (input as Record<string, unknown>).documentType;
  if (actual === expected) return undefined;
  return {
    status: "FAIL",
    errors: [{
      code: "DOCUMENT_TYPE_MISMATCH",
      message: `Input documentType must be ${expected}.`,
      path: "/documentType",
    }],
  };
}

export async function runCli(argv: string[], io: CliIo = defaultIo()): Promise<number> {
  try {
    const command = argv[0];
    if (!command) return usage(io, "Missing command.");

    if (command === "list") {
      const kind = requireValue(argv, "--kind");
      const payload = kind === "skill"
        ? { documentType: "skill-list", documentVersion: 1, items: getBuiltInSkills() }
        : kind === "profile"
          ? { documentType: "profile-list", documentVersion: 1, items: getBuiltInProfiles() }
          : kind === "compatibility"
            ? getBuiltInCompatibility()
            : null;
      if (!payload) return usage(io, "Unsupported list kind.");
      io.stdout(canonicalJson(payload));
      return 0;
    }

    if (command === "resolve") {
      const input = await readInput(requireValue(argv, "--input"), io);
      const resolution = resolveReviewRequest(input as never);
      if (valueAfter(argv, "--format") === "text") io.stdout(canonicalResolutionText(resolution));
      else if (valueAfter(argv, "--format") && valueAfter(argv, "--format") !== "json") return usage(io, "Unsupported format.");
      else io.stdout(canonicalJson(resolution));
      return exitCode(resolution.status);
    }

    if (command === "validate") {
      const kind = requireValue(argv, "--kind");
      const input = await readInput(requireValue(argv, "--input"), io);
      if (kind === "request") {
        const mismatch = documentTypeMismatch(input, "review-request");
        if (mismatch) {
          io.stdout(canonicalValidationJson(mismatch));
          return 1;
        }
        const validation = validateReviewRequest(input);
        io.stdout(canonicalValidationJson(validation));
        return exitCode(validation.status);
      }
      if (kind === "resolution") {
        const mismatch = documentTypeMismatch(input, "review-resolution");
        if (mismatch) {
          io.stdout(canonicalValidationJson(mismatch));
          return 1;
        }
        const validation = validateReviewResolution(input);
        io.stdout(canonicalValidationJson(validation));
        return exitCode(validation.status);
      }
      if (kind === "registry") {
        const mismatch = documentTypeMismatch(input, "review-registry");
        if (mismatch) {
          io.stdout(canonicalValidationJson(mismatch));
          return 1;
        }
        const preliminary = validateRegistry(input);
        if (preliminary.status === "FAIL" || !preliminary.value) {
          io.stdout(canonicalValidationJson(preliminary));
          return 1;
        }
        const governanceRoot = valueAfter(argv, "--governance-root");
        const governanceIntegrity = governanceRoot
          ? await verifyGovernanceIntegrity(preliminary.value as ReviewRegistry, governanceRoot)
          : undefined;
        const validation = validateRegistry(input, governanceIntegrity ? { governanceIntegrity } : {});
        io.stdout(canonicalValidationJson(validation));
        return exitCode(validation.status);
      }
      return usage(io, "Unsupported validation kind.");
    }

    return usage(io, "Unsupported command.");
  } catch (error) {
    return usage(io, error instanceof Error ? error.message : String(error));
  }
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2)).then(code => {
    process.exitCode = code;
  });
}
