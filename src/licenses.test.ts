/// <reference types="node" />
/**
 * The fonts and the query engine may be passed on if their licenses go with
 * them, so what is deployed has to carry the texts and not just the repository.
 */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { expect, test } from "vitest";

const FONTS = ["bricolage-grotesque", "jetbrains-mono"];

test.each(["vite.config.ts", "vite.kiosk.config.ts"])(
  "the site built by %s has the licenses of its fonts and of DuckDB",
  async (configFile) => {
    const outDir = await mkdtemp(join(tmpdir(), "licenses-"));
    try {
      await build({ configFile, logLevel: "silent", build: { outDir } });
      const assets = await readdir(join(outDir, "assets"));
      const texts = join(outDir, "licenses");
      for (const font of FONTS) {
        expect(assets.some((name) => name.startsWith(font))).toBe(true);
        const text = await readFile(join(texts, `${font}.txt`), "utf8");
        expect(text).toContain("SIL OPEN FONT LICENSE");
      }
      expect(await readFile(join(texts, "duckdb.txt"), "utf8")).toContain("DuckDB Foundation");
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  },
  60_000,
);
