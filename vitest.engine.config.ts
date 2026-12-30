import { mergeConfig } from "vitest/config";
import base from "./vite.config.ts";

/**
 * The source contract against the real query engine: see duckdb.contract.ts.
 *
 * Every test starts an engine of its own, and nearly all the time goes into
 * those starts, so they overlap. More than eight at once wants more memory than
 * it saves time.
 */
export default mergeConfig(base, {
  test: {
    include: ["src/lib/source/duckdb.contract.ts"],
    sequence: { concurrent: true },
    maxConcurrency: 8,
    testTimeout: 30_000,
  },
});
