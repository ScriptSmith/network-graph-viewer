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
  type Settling,
} from "../lib/metrics";
import { runScript, ScriptError } from "../lib/script/quickjs";

/**
 * The built-in metrics, the rankings the marks are sized and coloured by, the
 * information panel's figures and user scripts. Louvain on a large graph,
 * harmonic closeness on one, and a slow script are the same problem from the
 * main thread's point of view: work that must not happen on it.
 *
 * The page starts this twice, once for scripts alone (see `runner.ts`). It is
 * one file all the same, because the embed build carries it in the bundle and
 * would carry two whole.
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

export interface ScriptRequest {
  kind: "script";
  id: number;
  code: string;
  payload: unknown;
  deadlineMs: number;
  memoryBytes: number;
}

export type WorkerRequest = MetricsRequest | CentralityRequest | FiguresRequest | ScriptRequest;

export type WorkerResponse =
  | { id: number; ok: true; kind: "metrics"; result: MetricRunResult; elapsedMs: number }
  | { id: number; ok: true; kind: "centrality"; ranked: Settling; elapsedMs: number }
  | { id: number; ok: true; kind: "figures"; figures: NetworkMetrics; elapsedMs: number }
  | { id: number; ok: true; kind: "script"; result: unknown; elapsedMs: number }
  | { id: number; ok: false; error: string; detail?: string }
  | ScriptStarted;

/** Sent ahead of a script's answer: the engine is loaded, and its time counts. */
export interface ScriptStarted {
  id: number;
  started: true;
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

function work(request: Exclude<WorkerRequest, ScriptRequest>) {
  switch (request.kind) {
    case "metrics":
      return {
        kind: request.kind,
        result: runMetrics(request.graph, request.metrics, request.options, WORKER_BUDGET),
      };
    case "centrality":
      return {
        kind: request.kind,
        ranked: rank(request.graph, request.centrality, WORKER_BUDGET),
      };
    case "figures":
      return { kind: request.kind, figures: networkMetrics(request.graph) };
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
