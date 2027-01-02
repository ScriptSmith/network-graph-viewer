/**
 * The query engine stays out of the two single-file bundles.
 *
 * A library build folds every dynamic import in and carries the assets it names
 * as base64, so the engine arriving would make either file about fourteen times
 * the size with nothing else to show for it. An alias in each config is all
 * that keeps it out, and what was built is the only proof that it worked.
 */
import { expect, test } from "vitest";
import widget from "../python/src/network_graph_viewer/static/widget.js?raw";
import standalone from "../public/standalone.js?raw";

/** Both are about 3.6 MB. The engine alone is more than 40. */
const SIZE_LIMIT = 6_000_000;

const BUNDLES = [
  ["widget", widget],
  ["standalone", standalone],
];

test.each(BUNDLES)("the %s bundle carries the script engine once", (_name, bundle) => {
  // How WebAssembly starts when it is written as base64. Scripts run in a second
  // worker, and a worker file of their own would bring a second engine.
  expect(bundle.match(/AGFzbQEAAAA/g)).toHaveLength(1);
});

test.each(BUNDLES)("the %s bundle does not carry the query engine", (_name, bundle) => {
  expect(bundle.length).toBeLessThan(SIZE_LIMIT);
  // The stub's own name is the one mention there may be.
  const mentions = bundle.match(/[\w.@/-]{0,40}duckdb[\w.@/-]{0,40}/gi) ?? [];
  expect(new Set(mentions)).toEqual(new Set(["src/lib/source/duckdb.absent.ts", "duckdbSource"]));
});

test.each(BUNDLES)("the %s bundle ends with the licenses of what is in it", (_name, bundle) => {
  const notices = bundle.slice(bundle.lastIndexOf("/*!"));
  expect(notices).toMatch(/\*\/\n$/);
  // One from the page, and one that only the worker has.
  for (const [name, holder] of [
    ["react-dom", "Meta Platforms"],
    ["quickjs-emscripten-core", "Fabrice Bellard"],
  ]) {
    expect(notices).toMatch(new RegExp(`^${name} [\\d.]+$`, "m"));
    expect(notices).toContain(holder);
  }
});
