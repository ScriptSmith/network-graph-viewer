/**
 * The engine's browser worker, run in a node thread for `duckdb.contract.ts`.
 *
 * The script is the one a page starts and the wasm behind it is the same. What
 * is filled in here is the little it takes from a browser: messages, the fetch
 * of its wasm and its extension, and reading a slice of a file without waiting
 * for it.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { runInThisContext } from "node:vm";
import { parentPort, workerData } from "node:worker_threads";

export interface EngineScript {
  script: string;
  /** Compiled by the test and shared, since every engine starts from the same. */
  wasm: WebAssembly.Module;
  /** The one file the page serves the engine besides itself. */
  extension: string;
}

const { script, wasm, extension } = workerData as EngineScript;
const port = parentPort!;

/** What a worker may ask of a `File` synchronously, over bytes read up front. */
class LoadedFile {
  readonly bytes: Uint8Array<ArrayBuffer>;
  constructor(bytes: Uint8Array<ArrayBuffer>) {
    this.bytes = bytes;
  }
  get size(): number {
    return this.bytes.length;
  }
  slice(start: number, end: number): LoadedFile {
    return new LoadedFile(this.bytes.slice(start, end));
  }
}

const scope = globalThis as unknown as Record<string, unknown> & {
  onmessage?: (event: { data: unknown }) => void;
};

scope.FileReaderSync = class {
  readAsArrayBuffer(file: LoadedFile): ArrayBuffer {
    return file.bytes.buffer;
  }
};
scope.XMLHttpRequest = class {
  status = 0;
  response: ArrayBuffer | null = null;
  open(_method: string, url: string): void {
    // Anything else would have gone out to somebody's server.
    if (!url.endsWith(basename(extension))) throw new Error(`The engine asked for ${url}`);
  }
  send(): void {
    this.status = 200;
    this.response = new Uint8Array(readFileSync(extension)).buffer;
  }
};
scope.postMessage = (message: unknown, transfer: ArrayBuffer[]) =>
  port.postMessage(message, transfer);

// The worker fetches its wasm and compiles it as it streams in. Node cannot
// fetch from the address a page would, and has the module already.
scope.Request = class {};
scope.fetch = async () => new Response();
WebAssembly.instantiateStreaming = async (response, imports) => {
  await response;
  return { module: wasm, instance: await WebAssembly.instantiate(wasm, imports) };
};

port.on("message", async (message: { data?: unknown }) => {
  if (Array.isArray(message.data)) {
    for (const [i, part] of message.data.entries()) {
      if (part instanceof File) {
        message.data[i] = new LoadedFile(new Uint8Array(await part.arrayBuffer()));
      }
    }
  }
  scope.onmessage?.({ data: message });
});

// The script looks around to see where it is, and in node would ask for modules
// the browser build does not carry.
scope.self = globalThis;
scope.WorkerGlobalScope = class {};
scope.location = pathToFileURL(script);
scope.process = undefined;
runInThisContext(readFileSync(script, "utf8"), { filename: script });
