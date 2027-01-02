import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { gzipSync } from "node:zlib";
import type { Plugin } from "vite";

/**
 * Ships a file that is imported with `?url` gzipped, under its name with `.gzip`
 * after it. Cloudflare serves no file over 25 MiB, and the query engine's wasm is
 * 34 MB (8 MB gzipped). `engineWorker.ts` unpacks it. The dev server has the file
 * as it is.
 *
 * The ending is not `.gz`, because some servers, `vite preview` among them, say
 * that such a file is an encoded response, and the browser would unpack it first.
 */
export function gzipped(file: string): Plugin {
  return {
    name: "gzipped",
    apply: "build",
    enforce: "pre",
    load(id) {
      if (!id.endsWith("?url")) return;
      const path = id.slice(0, -"?url".length);
      if (basename(path) !== file) return;
      const source = gzipSync(readFileSync(path), { level: 9 });
      const asset = this.emitFile({ type: "asset", name: `${file}.gzip`, source });
      return `export default import.meta.ROLLUP_FILE_URL_${asset};`;
    },
  };
}
