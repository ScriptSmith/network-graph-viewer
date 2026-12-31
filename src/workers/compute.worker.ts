import {
  networkMetrics,
  rank,
  runMetrics,
  WORKER_BUDGET,
  type CentralityKind,
  type MetricGraph,
  type MetricOptions,
  type MetricRunResult,
  type NetworkMetrics,
  type Progress,
  type Settling,
} from "../lib/metrics";
import { compareWithChance, type ChanceOptions, type ChanceResult } from "../lib/metrics/chance";
import { runScript, ScriptError } from "../lib/script/quickjs";

/**
 * The built-in metrics, the rankings the marks are sized and coloured by, the
 * information panel's figures, its comparison with random graphs and user
 * scripts. Louvain on a large graph, harmonic closeness on one, and a slow script
 * are the same problem from the main thread's point of view: work that must not
 * happen on it.
 *
 * The page starts this several times, so that no kind of work waits for another
 * (see `runner.ts`). It is one file all the same, because the embed build carries
 * it in the bundle and would carry each one whole.
 */

export interface MetricsRequest {
  kind: "metrics";
  id: number;
  graph: MetricGraph;
  metrics: string[];
  options: MetricOptions;
}

/**
 * One ranking over one graph, for the marks and the information panel. Separate
 * from the metrics request because nothing is written back to the document.
 */
export interface CentralityRequest {
  kind: "centrality";
  id: number;
  graph: MetricGraph;
  centrality: CentralityKind;
}

/** The information panel's figures for the whole network. */
export interface FiguresRequest {
  kind: "figures";
  id: number;
  graph: MetricGraph;
}

/** The figures set against those of random graphs. */
export interface ChanceRequest {
  kind: "chance";
  id: number;
  graph: MetricGraph;
  options: ChanceOptions;
}

export interface ScriptRequest {
  kind: "script";
  id: number;
  code: string;
  payload: unknown;
  deadlineMs: number;
  memoryBytes: number;
}

export type WorkerRequest =
  | MetricsRequest
  | CentralityRequest
  | FiguresRequest
  | ChanceRequest
  | ScriptRequest;

export type WorkerResponse =
  | { id: number; ok: true; kind: "metrics"; result: MetricRunResult; elapsedMs: number }
  | { id: number; ok: true; kind: "centrality"; ranked: Settling; elapsedMs: number }
  | { id: number; ok: true; kind: "figures"; figures: NetworkMetrics; elapsedMs: number }
  | { id: number; ok: true; kind: "chance"; result: ChanceResult; elapsedMs: number }
  | { id: number; ok: true; kind: "script"; result: unknown; elapsedMs: number }
  | { id: number; ok: false; error: string; detail?: string }
  | ScriptStarted
  | RunProgress;

/** Sent ahead of a script's answer: the engine is loaded, and its time counts. */
export interface ScriptStarted {
  id: number;
  started: true;
}

/** Sent now and then ahead of the answer to a long run. */
export interface RunProgress {
  id: number;
  progress: Progress;
}

/**
 * The project compiles against the DOM lib, where `self` is a Window and
 * `postMessage` wants a target origin. Narrowing to the shape a worker
 * actually uses keeps this honest without pulling in a conflicting lib.
 */
const ctx = self as unknown as {
  postMessage: (message: WorkerResponse) => void;
  addEventListener: (
    type: "message",
    handler: (event: MessageEvent<WorkerRequest>) => void,
  ) => void;
};

const BETWEEN_MS = 100;

/** Sends what a run says of itself, but not every step of it. */
function reporter(id: number): (progress: Progress) => void {
  let on = "";
  let sent = 0;
  return (progress) => {
    const now = performance.now();
    if (progress.on === on && now - sent < BETWEEN_MS) return;
    on = progress.on;
    sent = now;
    ctx.postMessage({ id, progress });
  };
}

function work(request: Exclude<WorkerRequest, ScriptRequest>) {
  switch (request.kind) {
    case "metrics":
      return {
        kind: request.kind,
        result: runMetrics(
          request.graph,
          request.metrics,
          request.options,
          WORKER_BUDGET,
          reporter(request.id),
        ),
      };
    case "centrality":
      return {
        kind: request.kind,
        ranked: rank(request.graph, request.centrality, WORKER_BUDGET),
      };
    case "figures":
      return { kind: request.kind, figures: networkMetrics(request.graph) };
    case "chance": {
      const say = reporter(request.id);
      return {
        kind: request.kind,
        result: compareWithChance(request.graph, request.options, {
          onProgress: (share) => say({ on: "Random graphs", share }),
        }),
      };
    }
  }
}

ctx.addEventListener("message", (event) => {
  const request = event.data;
  let started = performance.now();

  if (request.kind !== "script") {
    try {
      const answer = work(request);
      ctx.postMessage({
        id: request.id,
        ok: true,
        ...answer,
        elapsedMs: performance.now() - started,
      });
    } catch (e) {
      ctx.postMessage({
        id: request.id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
    return;
  }

  void runScript(request.code, request.payload, {
    deadlineMs: request.deadlineMs,
    memoryBytes: request.memoryBytes,
    onStart: () => {
      started = performance.now();
      ctx.postMessage({ id: request.id, started: true });
    },
  })
    .then((result) => {
      ctx.postMessage({
        id: request.id,
        ok: true,
        kind: "script",
        result,
        elapsedMs: performance.now() - started,
      });
    })
    .catch((e: unknown) => {
      ctx.postMessage({
        id: request.id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
        detail: e instanceof ScriptError ? e.detail : undefined,
      });
    });
});
