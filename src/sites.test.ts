/// <reference types="node" />
/**
 * What goes out with each of the two sites, which only a build can say.
 *
 * The fonts and the query engine may be passed on if their licenses go with
 * them, so what is deployed has to carry the texts and not just the repository.
 * The engine itself is about 34 MB, and a kiosk has no use for it. An alias in
 * its config is all that keeps it out, as it is for the bundles that
 * `bundles.test.ts` reads.
 */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const FONTS = ["bricolage-grotesque", "jetbrains-mono"];

describe.each([
  { site: "page", configFile: "vite.config.ts", engine: true },
  { site: "kiosk", configFile: "vite.kiosk.config.ts", engine: false },
])("the $site site", ({ configFile, engine }) => {
  let outDir: string;
  let assets: string[];

  beforeAll(async () => {
    outDir = await mkdtemp(join(tmpdir(), "sites-"));
    await build({ configFile, logLevel: "silent", build: { outDir } });
    assets = await readdir(join(outDir, "assets"));
  }, 60_000);

  afterAll(() => rm(outDir, { recursive: true, force: true }));

  test("has the licenses of its fonts and of DuckDB", async () => {
    const texts = join(outDir, "licenses");
    for (const font of FONTS) {
      expect(assets.some((name) => name.startsWith(font))).toBe(true);
      const text = await readFile(join(texts, `${font}.txt`), "utf8");
      expect(text).toContain("SIL OPEN FONT LICENSE");
    }
    expect(await readFile(join(texts, "duckdb.txt"), "utf8")).toContain("DuckDB Foundation");
  });

  test("has the licenses of the packages in it, those of the worker as well", async () => {
    const text = await readFile(join(outDir, "licenses/packages.txt"), "utf8");
    for (const name of ["react-dom", "quickjs-emscripten-core", "xlsx"])
      expect(text).toMatch(new RegExp(`^${name} [\\d.]+$`, "m"));
    expect(/^apache-arrow /m.test(text)).toBe(engine);
    expect(text.includes("The Apache Software Foundation")).toBe(engine);
  });

  test(`${engine ? "has" : "does not have"} the query engine`, () => {
    // The stub that stands in for it has a chunk of its own, named after it.
    const parts = assets.filter((name) => /duckdb/i.test(name) && !/^duckdb\.absent-/.test(name));
    const wasm = assets.filter((name) => name.endsWith(".wasm"));
    if (engine) expect(parts).not.toEqual([]);
    else expect(parts).toEqual([]);
    // The script engine is the one other thing here that is WebAssembly.
    expect(wasm.filter((name) => !name.startsWith("emscripten-module")).length > 0).toBe(engine);
  });
});
