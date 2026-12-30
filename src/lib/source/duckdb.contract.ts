/**
 * The contract, answered by the engine the page ships.
 *
 * `duckdb.ts` is run as it is, against the real wasm in the real worker script;
 * only `Worker` is a stand-in, a node thread that looks like a browser's. Every
 * test starts an engine, which is too slow for each run of the suite, so this
 * has its own command, `pnpm test:engine`. CI runs both.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename } from "node:path";
import { Worker as Thread } from "node:worker_threads";
import { toCsv } from "../io";
import { FIXTURE, runContract } from "./contract";
import { duckdbSource } from "./duckdb";
import type { EngineScript } from "./nodeWorker";

/** The package's own files, wherever a bundler would have served them from. */
const dist = (url: string) =>
  createRequire(import.meta.url).resolve(`@duckdb/duckdb-wasm/dist/${basename(url)}`);

const wasm = await WebAssembly.compile(await readFile(dist("duckdb-eh.wasm")));

class ThreadedWorker extends EventTarget {
  private readonly thread: Thread;

  constructor(url: string) {
    super();
    const workerData: EngineScript = { script: dist(url), wasm };
    this.thread = new Thread(new URL("./nodeWorker.ts", import.meta.url), { workerData });
    this.thread.on("message", (data) => this.dispatchEvent(new MessageEvent("message", { data })));
    // Thrown so the run fails and says why; the engine would wait for an answer.
    this.thread.on("error", (error) => {
      throw error;
    });
  }

  postMessage(message: unknown, transfer: ArrayBuffer[] = []): void {
    this.thread.postMessage(message, transfer);
  }

  terminate(): void {
    void this.thread.terminate();
  }
}

globalThis.Worker = ThreadedWorker as unknown as typeof Worker;

const csv = toCsv(
  FIXTURE.columns.map((c) => c.name),
  FIXTURE.rows,
);

runContract("duckdb", async () => duckdbSource(new File([csv], `${FIXTURE.name}.csv`)));
