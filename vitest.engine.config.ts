import { availableParallelism } from "node:os";
import { mergeConfig } from "vitest/config";
import base from "./vite.config.ts";

/**
 * The source contract against the real query engine: see duckdb.contract.ts.
 *
 * Every test starts an engine of its own, and nearly all the time goes into
 * those starts, so they overlap, one to a processor. More than eight at once
 * wants more memory than it saves time. With eight on four processors, two tests
 * took over 30 s.
 */
export default mergeConfig(base, {
  test: {
    include: ["src/lib/source/duckdb.contract.ts"],
    sequence: { concurrent: true },
    maxConcurrency: Math.min(8, availableParallelism()),
    testTimeout: 120_000,
  },
});
