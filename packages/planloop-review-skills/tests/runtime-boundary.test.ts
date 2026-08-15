import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const coreModules = ["contracts.ts", "registry.ts", "detection.ts", "profileResolver.ts", "router.ts", "validation.ts", "canonicalize.ts"];

test("core modules do not import Node filesystem, process, shell or network adapters", async () => {
  for (const module of coreModules) {
    const source = await fs.readFile(path.join(sourceRoot, module), "utf8");
    assert.doesNotMatch(source, /from ["']node:(fs|child_process|net|http|process|crypto|os)["']/);
    assert.doesNotMatch(source, /process\.(cwd|env|argv)|new Date|Math\.random|fetch\(/);
  }
});
