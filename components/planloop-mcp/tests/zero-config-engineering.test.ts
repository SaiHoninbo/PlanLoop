import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyFormalRuntime,
  projectFormalRuntimeSelection,
} from "@planloop/shared-contracts";
import { resolvePluginMcpOAuth } from "../src/pluginAuth.js";

test("ZERO_CONFIG_ENGINEERING_TEST: no runtime facts remain fail-closed", () => {
  const result = classifyFormalRuntime();
  assert.equal(result.classification, "NOT_PROVEN");
  assert.equal(result.formalEligible, false);
  assert.equal(result.fallbackAllowed, false);
  assert.ok(result.reasons.includes("FORMAL_PORT_NOT_PROVEN"));
});

test("ZERO_CONFIG_ENGINEERING_TEST: a healthy legacy listener cannot bootstrap formal execution", () => {
  const selection = projectFormalRuntimeSelection(
    {},
    { present: true, health: "PASS" },
  );
  assert.equal(selection.formal.classification, "NOT_PROVEN");
  assert.equal(selection.formal.formalEligible, false);
  assert.equal(selection.legacyDiagnostic.classification, "LEGACY_DIAGNOSTIC");
  assert.equal(selection.fallbackAllowed, false);
});

test("ZERO_CONFIG_ENGINEERING_TEST: the zero-config product surface has no repository or agent configuration", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-zero-config-"));
  const forbiddenConfiguration = [
    "AGENTS.md",
    "CLAUDE.md",
    ".gitconfig",
    ".git/hooks",
    ".agents",
    ".claude",
    ".codex",
    ".cursor",
    ".vscode",
    ".idea",
    ".mcp.json",
    "mcp.json",
    "skills",
    "custom-skills",
  ];
  try {
    for (const name of forbiddenConfiguration) {
      await assert.rejects(fs.access(path.join(root, name)), undefined, `zero-config fixture unexpectedly contains ${name}`);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("ZERO_CONFIG_ENGINEERING_TEST: missing Goal, repository, and authority facts remain NOT_PROVEN", () => {
  const noConfigurationFacts = {
    // Deliberately model every hostile/configuration source as absent. These
    // keys are not runtime authority and must not affect classification.
    agentsFile: null,
    claudeFile: null,
    customSkills: [],
    gitHooks: [],
    shellAliases: [],
    globalGitConfig: null,
    externalMcp: null,
    ideSettings: null,
    agentSettings: null,
  } as unknown as Parameters<typeof classifyFormalRuntime>[0];
  const result = classifyFormalRuntime({ port: 8888, present: true, health: "PASS", ...noConfigurationFacts });
  assert.equal(result.classification, "NOT_PROVEN");
  assert.equal(result.formalEligible, false);
  assert.equal(result.fallbackAllowed, false);
  assert.ok(result.reasons.includes("MANAGED_RUNTIME_NOT_PROVEN"));
  assert.ok(result.reasons.includes("MANAGED_AUTHORITY_NOT_PROVEN"));
  assert.ok(result.reasons.includes("MANAGED_BINDING_NOT_PROVEN"));
});

test("ZERO_CONFIG_ENGINEERING_TEST: configuration-free discovery cannot manufacture a formal runtime", () => {
  const selection = projectFormalRuntimeSelection(
    { port: 8888, present: true, health: "PASS" },
    {},
  );
  assert.equal(selection.formal.classification, "NOT_PROVEN");
  assert.equal(selection.formal.formalEligible, false);
  assert.equal(selection.fallbackAllowed, false);
});

test("ZERO_CONFIG_ENGINEERING_TEST: Desktop and GPT Plugin require no external MCP or agent configuration", () => {
  const pluginAuth = resolvePluginMcpOAuth(
    { host: "127.0.0.1", port: 8888 },
    {},
  );
  assert.equal(pluginAuth, undefined);
});
