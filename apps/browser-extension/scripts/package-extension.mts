import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");
const ARTIFACTS = path.join(ROOT, "artifacts");
const BROWSERS = ["chrome", "edge"] as const;
const packageJson = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8")) as { version: string };
const RELEASE_VERSION = packageJson.version;

function crc32(input: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of input) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function deterministicZip(entries: readonly { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const checksum = crc32(entry.data);
    const local = Buffer.alloc(30 + name.length + entry.data.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    entry.data.copy(local, 30 + name.length);
    locals.push(local);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length;
  }
  const localData = Buffer.concat(locals);
  const centralData = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralData.length, 12);
  end.writeUInt32LE(localData.length, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([localData, centralData, end]);
}

async function cleanGenerated(): Promise<void> {
  await Promise.all(BROWSERS.map(browser => fs.rm(path.join(DIST, browser), { recursive: true, force: true })));
  await Promise.all(BROWSERS.map(browser => fs.rm(path.join(ARTIFACTS, `planloop-companion-${browser}-${RELEASE_VERSION}.zip`), { force: true })));
}

async function readCoreFiles(): Promise<{ name: string; data: Buffer }[]> {
  const names = (await fs.readdir(DIST)).sort();
  const files: { name: string; data: Buffer }[] = [];
  for (const name of names) {
    if (name === "manifest.json") continue;
    const stat = await fs.stat(path.join(DIST, name));
    if (!stat.isFile()) continue;
    files.push({ name, data: await fs.readFile(path.join(DIST, name)) });
  }
  return files;
}

async function packageBrowser(browser: (typeof BROWSERS)[number]): Promise<{ browser: string; zip: string; sha256: string; size: number; files: string[] }> {
  const base = JSON.parse(await fs.readFile(path.join(ROOT, "manifests/manifest.base.json"), "utf8"));
  const layer = JSON.parse(await fs.readFile(path.join(ROOT, `manifests/manifest.${browser}.json`), "utf8"));
  const manifest = { ...base, ...layer };
  if (manifest.version !== RELEASE_VERSION) throw new Error(`Unexpected ${browser} manifest version`);
  const coreFiles = await readCoreFiles();
  const manifestData = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const entries = [...coreFiles, { name: "manifest.json", data: manifestData }].sort((left, right) => left.name.localeCompare(right.name));
  const outputDir = path.join(DIST, browser);
  await fs.mkdir(outputDir, { recursive: true });
  for (const entry of entries) await fs.writeFile(path.join(outputDir, entry.name), entry.data);
  const zip = deterministicZip(entries);
  const zipPath = path.join(ARTIFACTS, `planloop-companion-${browser}-${RELEASE_VERSION}.zip`);
  await fs.mkdir(ARTIFACTS, { recursive: true });
  await fs.writeFile(zipPath, zip);
  return { browser, zip: path.relative(ROOT, zipPath), sha256: createHash("sha256").update(zip).digest("hex"), size: zip.length, files: entries.map(entry => entry.name) };
}

if (process.argv.includes("--clean")) {
  await cleanGenerated();
} else {
  await cleanGenerated();
  console.log(JSON.stringify({ releaseVersion: RELEASE_VERSION, packages: await Promise.all(BROWSERS.map(packageBrowser)) }, null, 2));
}
