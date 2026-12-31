import type { WorkerRequest, WorkerResponse } from "../../workers/compute.worker";
import { spawnComputeWorker } from "#worker";
import type { ChanceOptions, ChanceResult } from "./chance";
import { DEFAULT_DEADLINE_MS, DEFAULT_MEMORY_BYTES, GRACE_MS, ranTooLong } from "../script/limits";
import {
  asCentrality,
  networkMetrics,
  rank,
  runMetrics,
  type Centrality,
  type CentralityKind,
  type MetricGraph,
  type MetricOptions,
  type MetricRunResult,
  type NetworkMetrics,
  type Progress,
} from "./index";

export interface MetricRun {
  result: MetricRunResult;
  elapsedMs: number;
  /** False when the worker was unavailable and the main thread did the work. */
  offMainThread: boolean;
}

export interface ScriptRun {
  result: unknown;
  elapsedMs: number;
}

type Answer = Extract<WorkerResponse, { ok: true }>;

interface Pending {
  resolve: (message: Answer) => void;
  reject: (error: Error) => void;
  heard: Heard;
}

/** What to do about the messages that come ahead of an answer. */
interface Heard {
  onStarted?: () => void;
  onProgress?: (progress: Progress) => void;
}

/** For a run that somebody is waiting on. */
export interface RunWatch {
  /** Stops the run, which then rejects with the signal's reason. */
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
}

let nextId = 1;

/**
 * A worker that is started when something is first asked of it. One that fails
 * is not started again, so later runs fall back to the main thread rather than
 * hanging forever, unless it `restarts` because there is no falling back.
 */
function openLine({ restarts }: { restarts: boolean }) {
  let worker: Worker | null = null;
  let unavailable = false;
  const pending = new Map<number, Pending>();

  /** Stop the worker, and with it every request that it was carrying. */
  const end = (error: Error) => {
    worker?.terminate();
    worker = null;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };

  const ensureWorker = (): Worker | null => {
    if (worker || unavailable) return worker;
    try {
      worker = spawnComputeWorker();
      worker.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        const message = event.data;
        const entry = pending.get(message.id);
        if (!entry) return;
        if ("started" in message) {
          entry.heard.onStarted?.();
          return;
        }
        if ("progress" in message) {
          entry.heard.onProgress?.(message.progress);
          return;
        }
        pending.delete(message.id);
        if (message.ok) entry.resolve(message);
        else {
          const error = new Error(message.error);
          if (message.detail) error.cause = message.detail;
          entry.reject(error);
        }
      });
      worker.addEventListener("error", (event) => {
        end(new Error(event.message || "The compute worker failed."));
        unavailable = !restarts;
      });
    } catch {
      unavailable = true;
      worker = null;
    }
    return worker;
  };

  const send = (request: WorkerRequest, heard: Heard = {}): Promise<Answer> => {
    const active = ensureWorker();
    if (!active) return Promise.reject(new Error("no-worker"));
    return new Promise((resolve, reject) => {
      pending.set(request.id, { resolve, reject, heard });
      try {
        active.postMessage(request);
      } catch (e) {
        pending.delete(request.id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  };

  return { send, end };
}

/**
 * A line whose requests take turns and can be stopped. Stopping one means ending
 * the worker, which must not cost another its answer, so there is never a second
 * one in it. One that is stopped while it waits for its turn never starts.
 */
function openTurns(options: { restarts: boolean }) {
  const line = openLine(options);
  let last: Promise<unknown> = Promise.resolve();

  return async (request: WorkerRequest, { signal, onProgress }: RunWatch): Promise<Answer> => {
    signal?.throwIfAborted();
    const run = last.then(async () => {
      signal?.throwIfAborted();
      const stop = () => line.end(signal?.reason);
      signal?.addEventListener("abort", stop);
      try {
        return await line.send(request, { onProgress });
      } finally {
        signal?.removeEventListener("abort", stop);
      }
    });
    last = run.catch(() => {});
    if (signal === undefined) return run;
    const stopped = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    return Promise.race([run, stopped]);
  };
}

/**
 * The panels' own figures and rankings have a worker to themselves, so that they
 * don't wait for a run that the user asked for, which can take minutes. So do
 * those runs, the comparisons with random graphs, and the scripts. A script that
 * never comes back has to be ended from here, and must not take a measure along.
 * All of them are the same file (see `compute.worker.ts`).
 */
const panels = openLine({ restarts: false });
const runInTurn = openTurns({ restarts: false });
const compareInTurn = openTurns({ restarts: true });
const scripts = openLine({ restarts: true });

/**
 * Compute metrics off the main thread when the browser allows it. Louvain and
 * betweenness on a large graph take long enough to drop frames, and the panel
 * stays responsive only if they run somewhere else.
 */
export async function computeMetrics(
  graph: MetricGraph,
  metrics: string[],
  options: MetricOptions,
  watch: RunWatch = {},
): Promise<MetricRun> {
  const request: WorkerRequest = { kind: "metrics", id: nextId++, graph, metrics, options };
  try {
    const message = await runInTurn(request, watch);
    if (message.kind !== "metrics") throw new Error("Unexpected reply from the compute worker.");
    return { result: message.result, elapsedMs: message.elapsedMs, offMainThread: true };
  } catch {
    watch.signal?.throwIfAborted();
    const started = performance.now();
    const result = runMetrics(graph, metrics, options);
    return { result, elapsedMs: performance.now() - started, offMainThread: false };
  }
}

/**
 * One ranking, off the main thread. `answers.ts` is the way to ask for one: it
 * keeps what comes back.
 *
 * Unlike `computeMetrics` this only falls back to the main thread when there is
 * no worker to be had. A worker that ran and threw has already told us the
 * answer is not coming; running the same computation here would freeze the page
 * on the way to the same error.
 */
export async function computeCentrality(
  graph: MetricGraph,
  kind: CentralityKind,
): Promise<Centrality> {
  try {
    const message = await panels.send({
      kind: "centrality",
      id: nextId++,
      graph,
      centrality: kind,
    });
    if (message.kind !== "centrality") throw new Error("Unexpected reply from the compute worker.");
    return asCentrality(graph, message.ranked);
  } catch (e) {
    if (!hasNoWorker(e)) throw e;
    return asCentrality(graph, rank(graph, kind));
  }
}

/** The network figures, on the same terms. */
export async function computeFigures(graph: MetricGraph): Promise<NetworkMetrics> {
  try {
    const message = await panels.send({ kind: "figures", id: nextId++, graph });
    if (message.kind !== "figures") throw new Error("Unexpected reply from the compute worker.");
    return message.figures;
  } catch (e) {
    if (!hasNoWorker(e)) throw e;
    return networkMetrics(graph);
  }
}

/**
 * The figures set against random graphs. There is no falling back to the main
 * thread, which this would hold up for as long as a minute with no way to stop it.
 */
export async function computeChance(
  graph: MetricGraph,
  options: ChanceOptions,
  watch: RunWatch = {},
): Promise<ChanceResult> {
  try {
    const message = await compareInTurn({ kind: "chance", id: nextId++, graph, options }, watch);
    if (message.kind !== "chance") throw new Error("Unexpected reply from the compute worker.");
    return message.result;
  } catch (e) {
    if (!hasNoWorker(e)) throw e;
    throw new Error("Random graphs need a Web Worker, which this browser did not provide.");
  }
}

const hasNoWorker = (e: unknown): boolean => e instanceof Error && e.message === "no-worker";

export interface RunScriptOptions {
  deadlineMs?: number;
  memoryBytes?: number;
}

/** The last script asked for, which the next one waits out. */
let lastScript: Promise<unknown> = Promise.resolve();

/**
 * Run a user script. Unlike metrics this has no main-thread fallback: the
 * whole point of the deadline and the memory cap is that the script cannot
 * take the page with it, and running it here would give both up.
 *
 * Scripts go to their worker one at a time, so that ending it for one of them
 * never costs another its answer.
 */
export function runScriptInWorker(
  code: string,
  payload: unknown,
  options: RunScriptOptions = {},
): Promise<ScriptRun> {
  const run = lastScript.then(() => runAlone(code, payload, options));
  lastScript = run.catch(() => {});
  return run;
}

async function runAlone(
  code: string,
  payload: unknown,
  options: RunScriptOptions,
): Promise<ScriptRun> {
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const request: WorkerRequest = {
    kind: "script",
    id: nextId++,
    code,
    payload,
    deadlineMs,
    memoryBytes: options.memoryBytes ?? DEFAULT_MEMORY_BYTES,
  };
  let overdue: ReturnType<typeof setTimeout> | undefined;
  let message: Answer;
  try {
    message = await scripts.send(request, {
      onStarted: () => {
        overdue = setTimeout(
          () => scripts.end(new Error(ranTooLong(deadlineMs))),
          deadlineMs + GRACE_MS,
        );
      },
    });
  } catch (e) {
    if (hasNoWorker(e)) {
      throw new Error(
        "Scripts need a Web Worker, which this browser did not provide. Without one there is no way to stop a runaway script.",
      );
    }
    throw e;
  } finally {
    clearTimeout(overdue);
  }
  if (message.kind !== "script") throw new Error("Unexpected reply from the compute worker.");
  return { result: message.result, elapsedMs: message.elapsedMs };
}
