import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const allowed = new Set(["content.js", "content.css", "manifest.json"]);
const files = (await fs.readdir("dist")).sort();
for (const file of files) if (!allowed.has(file)) throw new Error(`Unexpected build output: ${file}`);
for (const expected of allowed) if (!files.includes(expected)) throw new Error(`Missing build output: ${expected}`);
const manifest = JSON.parse(await fs.readFile("dist/manifest.json", "utf8"));
if (manifest.background || manifest.permissions || manifest.optional_permissions || manifest.action || manifest.side_panel) throw new Error("Forbidden manifest capability");
const js = await fs.readFile("dist/content.js", "utf8");
if (/\b(?:eval|Function)\s*\(|import\s*\(\s*["']https?:|https?:\/\/(?!chatgpt\.com)/u.test(js)) throw new Error("Remote code or unexpected endpoint detected");
const benchmarkMarkNames = ["planloop:g2m:v1", "planloop:observer", "planloop:collapse", "planloop:restore"];
if (benchmarkMarkNames.some(markName => js.includes(markName))) throw new Error("Benchmark instrumentation leaked into production bundle");
console.log(JSON.stringify({ files, sha256: Object.fromEntries(await Promise.all(files.map(async file => [file, createHash("sha256").update(await fs.readFile(path.join("dist", file))).digest("hex")]))) }));
