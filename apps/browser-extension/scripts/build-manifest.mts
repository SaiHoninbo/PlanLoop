import fs from "node:fs/promises";
import path from "node:path";

const base = JSON.parse(await fs.readFile("manifests/manifest.base.json", "utf8"));
const browser = process.env.PLANLOOP_BROWSER ?? "chrome";
if (browser !== "chrome" && browser !== "edge") throw new Error(`Unsupported PLANLOOP_BROWSER=${browser}`);
const layer = JSON.parse(await fs.readFile(`manifests/manifest.${browser}.json`, "utf8"));
await fs.mkdir("dist", { recursive: true });
await fs.writeFile(path.join("dist", "manifest.json"), `${JSON.stringify({ ...base, ...layer }, null, 2)}\n`);
for (const icon of ["icon16.png", "icon48.png", "icon128.png"]) {
  await fs.copyFile(path.join("assets", icon), path.join("dist", icon));
}
