import { defineConfig } from "vite";
import { createHash } from "node:crypto";

const retained = Number(process.env.PLANLOOP_RETAINED_MESSAGES ?? "40");
const benchmark = process.env.PLANLOOP_BENCHMARK === "1";
const buildHash = createHash("sha256").update(`gate2:${retained}:${benchmark}`).digest("hex").slice(0, 16);

export default defineConfig({
  define: {
    __PLANLOOP_RETAINED_MESSAGES__: JSON.stringify(retained),
    __PLANLOOP_BENCHMARK__: JSON.stringify(benchmark),
    __PLANLOOP_BUILD_HASH__: JSON.stringify(buildHash),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      input: "src/content/chatgpt/index.ts",
      output: { entryFileNames: "content.js", chunkFileNames: "PROHIBITED-[name].js", assetFileNames: asset => asset.name?.endsWith(".css") ? "content.css" : "[name][extname]" },
    },
  },
});
