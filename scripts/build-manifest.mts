import fs from "node:fs/promises";
import path from "node:path";

const base = JSON.parse(await fs.readFile("manifests/manifest.base.json", "utf8"));
const chrome = JSON.parse(await fs.readFile("manifests/manifest.chrome.json", "utf8"));
await fs.mkdir("dist", { recursive: true });
await fs.writeFile(path.join("dist", "manifest.json"), `${JSON.stringify({ ...base, ...chrome }, null, 2)}\n`);
