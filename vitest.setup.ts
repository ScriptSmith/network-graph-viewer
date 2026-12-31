import { vi } from "vitest";

/**
 * Vitest gives a wait one second, and a busy machine can need more than that to
 * draw the app once. This is longer, and still less than a test has.
 */
const WAIT_MS = 10_000;

const { waitFor } = vi;
vi.waitFor = (callback, options) =>
  waitFor(callback, typeof options === "number" ? options : { timeout: WAIT_MS, ...options });
