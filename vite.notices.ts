import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin, Rolldown } from "vite";

const ON_SITES = "licenses/packages.txt";

/**
 * Puts the licenses of the packages that are built in beside what was built from
 * them, which is what nearly all of them ask for. A site gets a file of them. The
 * widget and the exported page are one file each, so theirs end it as a comment.
 *
 * Vite's `build.license` reads the page's own modules and not those of a worker,
 * which is where the script engine is. So this goes into `worker.plugins` as well,
 * and a worker is always done before the page that starts it.
 *
 * A package that comes without a license stops the build.
 */
export function notices(place: "site" | "file"): { page: Plugin; worker: Plugin } {
  const texts = new Map<string, string>();
  const collect = (ids: string[]) => {
    for (const id of ids) {
      const folder = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1];
      if (folder === undefined || id.startsWith("\0")) continue;
      const { name, version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
      texts.set(`${name} ${version}`, licenseOf(name, folder));
    }
  };
  const chunks = (bundle: Rolldown.OutputBundle) =>
    Object.values(bundle).filter((part) => part.type === "chunk");
  return {
    worker: {
      name: "notices-of-worker",
      generateBundle(_, bundle) {
        for (const chunk of chunks(bundle)) collect(chunk.moduleIds);
      },
    },
    page: {
      name: "notices",
      generateBundle(_, bundle) {
        const parts = chunks(bundle);
        for (const part of parts) collect(part.moduleIds);
        const all = [...texts].sort(([a], [b]) => (a < b ? -1 : 1));
        const text = `Network Graph Viewer has these packages in it.\n\n${all
          .map(([name, license]) => `${"-".repeat(72)}\n${name}\n\n${license}\n`)
          .join("\n")}`;
        if (place === "site") this.emitFile({ type: "asset", fileName: ON_SITES, source: text });
        else
          parts.find((part) => part.isEntry)!.code += `\n/*!\n${text.replaceAll("*/", "* /")}*/\n`;
      },
    },
  };
}

function licenseOf(name: string, folder: string): string {
  const files = readdirSync(folder);
  const read = (file: string) => readFileSync(join(folder, file), "utf8").trim();
  const own = files.find((file) => /^(licen[cs]e|copying)(\.|-|$)/i.test(file));
  // Apache's license has a notice passed on with it, where there is one.
  const notice = files.filter((file) => /^notice(\.|$)/i.test(file));
  if (own !== undefined) return [own, ...notice].map(read).join("\n\n");
  // Some have it at the end of what there is to read about them.
  const readme = join(folder, "README.md");
  const told = existsSync(readme) ? readFileSync(readme, "utf8") : "";
  const said = /^#* *licen[cs]e\b[^]*permission is hereby granted[^]*/im.exec(told)?.[0];
  if (said !== undefined) return said.trim();
  if (name === "@duckdb/duckdb-wasm")
    return readFileSync(
      fileURLToPath(new URL("public/licenses/duckdb.txt", import.meta.url)),
      "utf8",
    );
  throw new Error(`${name} has no license in ${folder}. Add one to vite.notices.ts.`);
}
