import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The page build for a host that embeds it as a kiosk (`?kiosk=…`): relative
 * paths so it can sit under any folder, and no query engine, which a kiosk
 * cannot import data for anyway. That leaves out about 34 MB of WebAssembly (8 MB
 * compressed) that the page build ships for opening large files.
 */
export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "#worker": src("./src/workers/spawn.ts"),
      "#duckdb": src("./src/lib/source/duckdb.absent.ts"),
      "gl-bench": "gl-bench/dist/gl-bench.module.js",
    },
  },
  build: { outDir: src("./dist-kiosk"), chunkSizeWarningLimit: 4000 },
});
