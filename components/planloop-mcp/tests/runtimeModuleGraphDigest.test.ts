import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { computeRuntimeModuleGraphDigest } from "../src/orchestrator/runtimeModuleGraphDigest.js";

async function withFixture(run: (root: string) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-runtime-module-graph-"));
  try {
    await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("runtime module graph digest is deterministic and includes transitive local modules", async () => {
  await withFixture(async root => {
    await fs.mkdir(path.join(root, "dist", "nested"), { recursive: true });
    await fs.writeFile(path.join(root, "dist", "index.js"), 'import "node:fs"; import { value } from "./feature.js"; export { value };\n', "utf8");
    await fs.writeFile(path.join(root, "dist", "feature.js"), 'import { leaf } from "./nested/leaf.js"; export const value = leaf;\n', "utf8");
    await fs.writeFile(path.join(root, "dist", "nested", "leaf.js"), "export const leaf = 42;\n", "utf8");

    const first = await computeRuntimeModuleGraphDigest({ rootDir: root, entrypoint: "dist/index.js" });
    const second = await computeRuntimeModuleGraphDigest({ rootDir: root, entrypoint: "dist/index.js" });
    assert.equal(first.digest, second.digest);
    assert.deepEqual(first.modules.map(module => module.path), ["dist/feature.js", "dist/index.js", "dist/nested/leaf.js"]);
    assert.deepEqual(first.modules.find(module => module.path === "dist/index.js")?.imports, ["dist/feature.js"]);
  });
});

test("transitive module bytes change the graph digest", async () => {
  await withFixture(async root => {
    await fs.mkdir(path.join(root, "dist"), { recursive: true });
    await fs.writeFile(path.join(root, "dist", "index.js"), 'export { value } from "./feature.js";\n', "utf8");
    await fs.writeFile(path.join(root, "dist", "feature.js"), "export const value = 1;\n", "utf8");
    const before = await computeRuntimeModuleGraphDigest({ rootDir: root, entrypoint: "dist/index.js" });
    await fs.writeFile(path.join(root, "dist", "feature.js"), "export const value = 2;\n", "utf8");
    const after = await computeRuntimeModuleGraphDigest({ rootDir: root, entrypoint: "dist/index.js" });
    assert.notEqual(before.digest, after.digest);
  });
});

test("runtime module graph fails closed for symlink and missing local imports", async () => {
  await withFixture(async root => {
    await fs.mkdir(path.join(root, "dist"), { recursive: true });
    await fs.writeFile(path.join(root, "dist", "index.js"), 'export { value } from "./missing.js";\n', "utf8");
    await assert.rejects(
      computeRuntimeModuleGraphDigest({ rootDir: root, entrypoint: "dist/index.js" }),
      /Runtime module import is missing/u,
    );

    await fs.writeFile(path.join(root, "dist", "missing.js"), "export const value = 1;\n", "utf8");
    await fs.symlink(path.join(root, "dist", "missing.js"), path.join(root, "dist", "linked.js"));
    await fs.writeFile(path.join(root, "dist", "index.js"), 'export { value } from "./linked.js";\n', "utf8");
    await assert.rejects(
      computeRuntimeModuleGraphDigest({ rootDir: root, entrypoint: "dist/index.js" }),
      /rejects symlink input/u,
    );
  });
});

test("runtime module graph rejects non-literal dynamic imports", async () => {
  await withFixture(async root => {
    await fs.mkdir(path.join(root, "dist"), { recursive: true });
    await fs.writeFile(path.join(root, "dist", "index.js"), "const name = './feature.js'; await import(name);\n", "utf8");
    await fs.writeFile(path.join(root, "dist", "feature.js"), "export const value = 1;\n", "utf8");
    await assert.rejects(
      computeRuntimeModuleGraphDigest({ rootDir: root, entrypoint: "dist/index.js" }),
      /non-literal dynamic import/u,
    );
  });
});
