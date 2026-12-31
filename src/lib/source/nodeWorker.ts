/**
 * The engine's browser worker, run in a node thread for `duckdb.contract.ts`.
 *
 * The script is the one a page starts and the wasm behind it is the same. What
 * is filled in here is the little it takes from a browser: messages, the fetch
 * of its wasm and its extension, and reading a slice of a file, or a part of one
 * from a server, without waiting for it.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { runInThisContext } from "node:vm";
import {
  MessageChannel,
  parentPort,
  receiveMessageOnPort,
  Worker,
  workerData,
} from "node:worker_threads";
import { readInParts } from "./parts.ts";

export interface EngineScript {
  script: string;
  /** Compiled by the test and shared, since every engine starts from the same. */
  wasm: WebAssembly.Module;
  /** The one file the page serves the engine besides itself. */
  extension: string;
}

const { script, wasm, extension } = workerData as EngineScript;
const port = parentPort!;

/** What a worker may ask of a `File` or `Blob` synchronously, over bytes in memory. */
class LoadedFile {
  readonly bytes: Uint8Array<ArrayBuffer>;
  constructor(parts: (Uint8Array | ArrayBuffer | LoadedFile)[]) {
    const chunks = parts.map((part) =>
      part instanceof LoadedFile ? part.bytes : new Uint8Array(part),
    );
    this.bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
    let at = 0;
    for (const chunk of chunks) {
      this.bytes.set(chunk, at);
      at += chunk.length;
    }
  }
  get size(): number {
    return this.bytes.length;
  }
  slice(start: number, end: number): LoadedFile {
    return new LoadedFile([this.bytes.subarray(start, end)]);
  }
}

const scope = globalThis as unknown as Record<string, unknown> & {
  onmessage?: (event: { data: unknown }) => void;
};

scope.Blob = LoadedFile;
scope.FileReaderSync = class {
  readAsArrayBuffer(file: LoadedFile): ArrayBuffer {
    return file.bytes.buffer;
  }
};

interface Answer {
  status: number;
  headers: [string, string][];
  body: ArrayBuffer;
}

/** Fetch without returning to the event loop, which another thread has to do. */
let fetchNow = (url: string, init: RequestInit, timeout: number): Answer => {
  const { port1, port2 } = new MessageChannel();
  const done = new Int32Array(new SharedArrayBuffer(4));
  new Worker(
    `const { port, done } = require("node:worker_threads").workerData;
    const answer = async ({ url, init }) => {
      const response = await fetch(url, init);
      const body = await response.arrayBuffer();
      return { status: response.status, headers: [...response.headers], body };
    };
    port.on("message", async (asked) => {
      port.postMessage(await answer(asked).catch(String));
      Atomics.store(done, 0, 1);
      Atomics.notify(done, 0);
    });`,
    { eval: true, workerData: { port: port2, done }, transferList: [port2] },
  );
  fetchNow = (url, init, timeout) => {
    Atomics.store(done, 0, 0);
    port1.postMessage({ url, init });
    if (Atomics.wait(done, 0, 0, timeout) === "timed-out") {
      throw new DOMException("It took too long.", "TimeoutError");
    }
    const answer = receiveMessageOnPort(port1)?.message as Answer | string;
    if (typeof answer === "string") throw new Error(answer);
    return answer;
  };
  return fetchNow(url, init, timeout);
};

/** How much sooner than in a browser a request here is given up. */
const HASTE = 15;

scope.XMLHttpRequest = class {
  private url = "";
  private method = "";
  private readonly asked = new Headers();
  private answer: Answer | null = null;
  timeout = Infinity;
  get status(): number {
    return this.answer?.status ?? 0;
  }
  get response(): ArrayBuffer | null {
    return this.answer?.body ?? null;
  }
  getResponseHeader(name: string): string | null {
    return new Headers(this.answer?.headers).get(name);
  }
  getAllResponseHeaders(): string {
    return this.answer!.headers.map(([name, value]) => `${name}: ${value}\r\n`).join("");
  }
  setRequestHeader(name: string, value: string): void {
    this.asked.set(name, value);
  }
  open(method: string, url: string): void {
    this.url = url;
    this.method = method;
  }
  send(): void {
    if (this.url.endsWith(basename(extension))) {
      const body = new Uint8Array(readFileSync(extension)).buffer;
      this.answer = { status: 200, headers: [], body };
      return;
    }
    // Anywhere else would be somebody's server.
    if (new URL(this.url).hostname !== "127.0.0.1") {
      throw new Error(`The engine asked for ${this.url}`);
    }
    const init = { method: this.method, headers: [...this.asked] };
    this.answer = fetchNow(this.url, init, this.timeout / HASTE);
  }
};
readInParts();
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
        message.data[i] = new LoadedFile([await part.arrayBuffer()]);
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
