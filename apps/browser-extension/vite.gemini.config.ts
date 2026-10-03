import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: false,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      input: "src/content/gemini/index.ts",
      output: {
        format: "iife",
        entryFileNames: "gemini.js",
      },
    },
  },
});
