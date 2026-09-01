import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");
const ARTIFACTS = path.join(ROOT, "artifacts");
const packageJson = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8")) as { version: string };
const RELEASE_VERSION = packageJson.version;
const BROWSERS = ["chrome", "edge"] as const;
const EXPECTED_FILES = ["background.js", "content.js", "icon128.png", "icon16.png", "icon48.png", "manifest.json", "offscreen.html", "offscreen.js", "shared-discussionProtocol.js", "sidepanel.css", "sidepanel.html", "sidepanel.js"];

function fail(message: string): never { throw new Error(message); }

function zipEntryNames(zip: Buffer): string[] {
  const names: string[] = [];
  let offset = 0;
  while (offset + 4 <= zip.length) {
    const signature = zip.readUInt32LE(offset);
    if (signature === 0x04034b50) {
      const nameLength = zip.readUInt16LE(offset + 26);
      const extraLength = zip.readUInt16LE(offset + 28);
      const size = zip.readUInt32LE(offset + 18);
      names.push(zip.subarray(offset + 30, offset + 30 + nameLength).toString("utf8"));
      offset += 30 + nameLength + extraLength + size;
      continue;
    }
    if (signature === 0x02014b50 || signature === 0x06054b50) break;
    fail("Invalid deterministic ZIP local header");
  }
  return names.sort();
}

const results: unknown[] = [];
for (const browser of BROWSERS) {
  const directory = path.join(DIST, browser);
  const names = (await fs.readdir(directory)).sort();
  if (JSON.stringify(names) !== JSON.stringify(EXPECTED_FILES)) fail(`${browser} dist file set mismatch: ${names.join(",")}`);
  const manifest = JSON.parse(await fs.readFile(path.join(directory, "manifest.json"), "utf8"));
  if (manifest.version !== RELEASE_VERSION) fail(`${browser} version mismatch`);
  if (JSON.stringify(manifest.permissions) !== JSON.stringify(["storage", "sidePanel", "activeTab", "offscreen"])) fail(`${browser} permissions changed`);
  if (JSON.stringify(manifest.optional_permissions) !== JSON.stringify(["clipboardRead"])) fail(`${browser} optional permissions changed`);
  if (JSON.stringify(manifest.host_permissions) !== JSON.stringify(["https://chatgpt.com/*"])) fail(`${browser} host permissions changed`);
  if (manifest.content_scripts?.[0]?.matches?.[0] !== "https://chatgpt.com/*") fail(`${browser} content scope changed`);
  const zipPath = path.join(ARTIFACTS, `planloop-companion-${browser}-${RELEASE_VERSION}.zip`);
  const zip = await fs.readFile(zipPath);
  if (JSON.stringify(zipEntryNames(zip)) !== JSON.stringify(EXPECTED_FILES)) fail(`${browser} ZIP entries mismatch`);
  results.push({ browser, zip: path.relative(ROOT, zipPath), bytes: zip.length, sha256: createHash("sha256").update(zip).digest("hex"), files: names });
}
console.log(JSON.stringify({ releaseVersion: RELEASE_VERSION, packages: results }, null, 2));
await Promise.all(BROWSERS.map(browser => fs.rm(path.join(DIST, browser), { recursive: true, force: true })));
