import { defineConfig } from "vite";
import { createHash } from "node:crypto";

function integerSetting(name: string, fallback: number, minimum: number, maximum: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}.`);
  }
  return value;
}

function booleanSetting(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (["1", "true", "yes", "on"].includes(raw.toLowerCase())) return true;
  if (["0", "false", "no", "off"].includes(raw.toLowerCase())) return false;
  throw new Error(`${name} must be one of 1/0, true/false, yes/no, or on/off.`);
}

const retained = integerSetting("PLANLOOP_RETAINED_MESSAGES", 20, 0, 200);
const threshold = integerSetting("PLANLOOP_COLLAPSE_THRESHOLD", Math.max(1, retained + 1), 0, 1000);
const mutationDebounceMs = integerSetting("PLANLOOP_MUTATION_DEBOUNCE_MS", 350, 0, 5000);
const skipStreaming = booleanSetting("PLANLOOP_SKIP_STREAMING", true);
const enableSafeCollapse = booleanSetting("PLANLOOP_ENABLE_SAFE_COLLAPSE", true);
const diagnostics = booleanSetting("PLANLOOP_DIAGNOSTICS", false);
const benchmark = booleanSetting("PLANLOOP_BENCHMARK", false);
const buildId = (process.env.PLANLOOP_BUILD_ID ?? "perf-hardening-v1").trim() || "perf-hardening-v1";
const buildHash = createHash("sha256").update(JSON.stringify({
  buildId,
  retained,
  threshold,
  mutationDebounceMs,
  skipStreaming,
  enableSafeCollapse,
  diagnostics,
  benchmark,
})).digest("hex").slice(0, 16);

export default defineConfig({
  base: "./",
  define: {
    __PLANLOOP_RETAINED_MESSAGES__: JSON.stringify(retained),
    __PLANLOOP_COLLAPSE_THRESHOLD__: JSON.stringify(threshold),
    __PLANLOOP_MUTATION_DEBOUNCE_MS__: JSON.stringify(mutationDebounceMs),
    __PLANLOOP_SKIP_STREAMING__: JSON.stringify(skipStreaming),
    __PLANLOOP_ENABLE_SAFE_COLLAPSE__: JSON.stringify(enableSafeCollapse),
    __PLANLOOP_DIAGNOSTICS__: JSON.stringify(diagnostics),
    __PLANLOOP_BUILD_ID__: JSON.stringify(buildId),
    __PLANLOOP_BENCHMARK__: JSON.stringify(benchmark),
    __PLANLOOP_BUILD_HASH__: JSON.stringify(buildHash),
  },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    cssCodeSplit: true,
    modulePreload: false,
    rollupOptions: {
      input: {
        background: "src/background/serviceWorker.ts",
        sidepanel: "sidepanel.html",
      },
      output: {
        entryFileNames: chunk => {
          if (chunk.name === "content") return "content.js";
          return `${chunk.name}.js`;
        },
        chunkFileNames: "shared-[name].js",
        assetFileNames: asset => {
          if (asset.name === "styles.css") return "content.css";
          if (asset.name === "options.css") return "options.css";
          if (asset.name === "sidepanel.css") return "sidepanel.css";
          return "[name][extname]";
        },
      },
    },
  },
});
