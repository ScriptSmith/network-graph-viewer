import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { notices } from "./vite.notices.ts";

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const licenses = notices("site");

// https://vite.dev/config/
export default defineConfig({
  // The name of the repository, since GitHub Pages serves it under that.
  base: "/network-graph-viewer/",
  plugins: [react(), licenses.page],
  worker: { plugins: () => [licenses.worker] },
  resolve: {
    alias: {
      // The page build fetches the compute worker as its own chunk. The embed
      // build swaps this for the inlining variant; see src/workers/spawn.ts.
      "#worker": src("./src/workers/spawn.ts"),
      "#duckdb": src("./src/lib/source/duckdb.ts"),
      // cosmos.gl's FPS monitor dependency points `browser` at a plain script
      // with no exports; its ESM build is the importable one.
      "gl-bench": "gl-bench/dist/gl-bench.module.js",
    },
  },
  test: {
    // Some draw a whole window, or 20,000 marks, which takes a busy machine more
    // than vitest's 5 s. One that is cut short goes on in the background, and
    // the tests after it fail as well.
    testTimeout: 20_000,
    setupFiles: ["./vitest.setup.ts"],
    // Vitest stubs stylesheets out by default. The embed takes its own as
    // text and puts it in a shadow root, so for that one file the real
    // contents are the thing under test. So is what the page's fonts name.
    css: { include: [/index\.css/, /fonts\.css/] },
  },
});
