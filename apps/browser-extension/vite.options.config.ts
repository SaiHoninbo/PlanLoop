import { defineConfig } from "vite";

const integer = (name: string, fallback: number) => Number.isFinite(Number(process.env[name])) ? Number(process.env[name]) : fallback;
const boolean = (name: string, fallback: boolean) => process.env[name] === undefined ? fallback : ["1", "true", "yes", "on"].includes(process.env[name]!.toLowerCase());

export default defineConfig({
  base: "./",
  define: {
    __PLANLOOP_RETAINED_MESSAGES__: JSON.stringify(integer("PLANLOOP_RETAINED_MESSAGES", 20)),
    __PLANLOOP_COLLAPSE_THRESHOLD__: JSON.stringify(integer("PLANLOOP_COLLAPSE_THRESHOLD", 21)),
    __PLANLOOP_MUTATION_DEBOUNCE_MS__: JSON.stringify(integer("PLANLOOP_MUTATION_DEBOUNCE_MS", 350)),
    __PLANLOOP_SKIP_STREAMING__: JSON.stringify(boolean("PLANLOOP_SKIP_STREAMING", true)),
    __PLANLOOP_ENABLE_SAFE_COLLAPSE__: JSON.stringify(boolean("PLANLOOP_ENABLE_SAFE_COLLAPSE", true)),
    __PLANLOOP_DIAGNOSTICS__: JSON.stringify(boolean("PLANLOOP_DIAGNOSTICS", false)),
    __PLANLOOP_BUILD_ID__: JSON.stringify(process.env.PLANLOOP_BUILD_ID ?? "perf-hardening-v1"),
    __PLANLOOP_BENCHMARK__: JSON.stringify(process.env.PLANLOOP_BENCHMARK === "true"),
    __PLANLOOP_BUILD_HASH__: JSON.stringify("options-build"),
  },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    cssCodeSplit: true,
    modulePreload: false,
    rollupOptions: {
      input: "options.html",
      output: {
        format: "iife",
        entryFileNames: "options.js",
        assetFileNames: asset => asset.name === "options.css" ? "options.css" : "[name][extname]",
      },
    },
  },
});
