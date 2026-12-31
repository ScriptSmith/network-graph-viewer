import type { WorkerRequest, WorkerResponse } from "../../workers/compute.worker";
import { spawnComputeWorker } from "#worker";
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
  onStarted?: () => void;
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
          entry.onStarted?.();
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

  const send = (request: WorkerRequest, onStarted?: () => void): Promise<Answer> => {
    const active = ensureWorker();
    if (!active) return Promise.reject(new Error("no-worker"));
    return new Promise((resolve, reject) => {
      pending.set(request.id, { resolve, reject, onStarted });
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
 * Scripts have a worker to themselves. One that never comes back has to be
 * ended from here, and ending it must not take the measures along.
 */
const measures = openLine({ restarts: false });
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
): Promise<MetricRun> {
  const request: WorkerRequest = { kind: "metrics", id: nextId++, graph, metrics, options };
  try {
    const message = await measures.send(request);
    if (message.kind !== "metrics") throw new Error("Unexpected reply from the compute worker.");
    return { result: message.result, elapsedMs: message.elapsedMs, offMainThread: true };
  } catch {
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
    const message = await measures.send({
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
    const message = await measures.send({ kind: "figures", id: nextId++, graph });
    if (message.kind !== "figures") throw new Error("Unexpected reply from the compute worker.");
    return message.figures;
  } catch (e) {
    if (!hasNoWorker(e)) throw e;
    return networkMetrics(graph);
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
    message = await scripts.send(request, () => {
      overdue = setTimeout(
        () => scripts.end(new Error(ranTooLong(deadlineMs))),
        deadlineMs + GRACE_MS,
      );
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
