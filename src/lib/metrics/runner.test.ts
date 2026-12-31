/**
 * Which worker does what, and what becomes of one that a script won't give back
 * or that is stopped.
 * The workers here do nothing by themselves: a test answers for them.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkerRequest } from "../../workers/compute.worker";
import { DEFAULT_METRIC_OPTIONS, type MetricGraph } from "./index";

class FakeWorker extends EventTarget {
  asked: WorkerRequest[] = [];
  ended = false;
  postMessage(request: WorkerRequest) {
    this.asked.push(request);
  }
  terminate() {
    this.ended = true;
  }
  /** Answer the latest thing it was asked. */
  say(answer: Record<string, unknown>) {
    if (this.ended) return;
    const data = { id: this.asked.at(-1)!.id, ...answer };
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

let workers: FakeWorker[];
let runner: typeof import("./runner");

vi.mock("#worker", () => ({
  spawnComputeWorker: () => {
    workers.push(new FakeWorker());
    return workers.at(-1);
  },
}));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  workers = [];
  runner = await import("./runner");
});

afterEach(() => vi.useRealTimers());

const turns = () => vi.advanceTimersByTimeAsync(0);
const graph: MetricGraph = {
  ids: ["a", "b"],
  source: Int32Array.of(0),
  target: Int32Array.of(1),
  weight: Float64Array.of(1),
};
const measure = () => runner.computeMetrics(graph, ["degree"], DEFAULT_METRIC_OPTIONS);
/** What came of a run, said in a word so that nothing is left unhandled. */
const outcome = (run: Promise<{ result: unknown }>) => {
  const seen: { came?: unknown } = {};
  run.then(
    (r) => (seen.came = r.result),
    (e: Error) => (seen.came = e.message),
  );
  return seen;
};
const TOO_LONG = "The script ran longer than 3s and was stopped.";

test("a script that will not stop is ended, and the measures go on", async () => {
  const measures = outcome(measure());
  const stuck = outcome(runner.runScriptInWorker("stuck", {}));
  await turns();
  const [computing, scripting] = workers;
  expect(computing.asked.map((r) => r.kind)).toEqual(["metrics"]);
  expect(scripting.asked.map((r) => r.kind)).toEqual(["script"]);

  // Its own limit comes first, since the engine can say more about it.
  scripting.say({ started: true });
  await vi.advanceTimersByTimeAsync(3500);
  expect([stuck.came, scripting.ended]).toEqual([undefined, false]);
  await vi.advanceTimersByTimeAsync(5000);
  expect([stuck.came, scripting.ended]).toEqual([TOO_LONG, true]);

  expect(computing.ended).toBe(false);
  computing.say({ ok: true, kind: "metrics", result: "measured" });
  await turns();
  expect(measures.came).toBe("measured");

  const next = outcome(runner.runScriptInWorker("fine", {}));
  await turns();
  expect(workers).toHaveLength(3);
  workers[2].say({ started: true });
  workers[2].say({ ok: true, kind: "script", result: 42 });
  await turns();
  expect(next.came).toBe(42);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(workers[2].ended).toBe(false);
  outcome(runner.runScriptInWorker("another", {}));
  await turns();
  expect(workers).toHaveLength(3);
});

test("fetching the engine is not held against the script", async () => {
  const run = outcome(runner.runScriptInWorker("fine", {}));
  await vi.advanceTimersByTimeAsync(60_000);
  expect([run.came, workers[0].ended]).toEqual([undefined, false]);
  workers[0].say({ started: true });
  await vi.advanceTimersByTimeAsync(2900);
  workers[0].say({ ok: true, kind: "script", result: 1 });
  await turns();
  expect(run.came).toBe(1);
});

test("a script that was waiting for the one that is ended still runs", async () => {
  const stuck = outcome(runner.runScriptInWorker("stuck", {}));
  const waiting = outcome(runner.runScriptInWorker("waiting", {}));
  await turns();
  workers[0].say({ started: true });
  await vi.advanceTimersByTimeAsync(10_000);
  expect([stuck.came, waiting.came]).toEqual([TOO_LONG, undefined]);
  expect(workers[1].asked).toMatchObject([{ code: "waiting" }]);
  workers[1].say({ ok: true, kind: "script", result: "ran" });
  await turns();
  expect(waiting.came).toBe("ran");
});

test("a script that is stopped ends its worker, and one that waits for it never starts", async () => {
  const [one, two] = [new AbortController(), new AbortController()];
  const running = outcome(runner.runScriptInWorker("running", {}, { signal: one.signal }));
  const waiting = outcome(runner.runScriptInWorker("waiting", {}, { signal: two.signal }));
  const last = outcome(runner.runScriptInWorker("last", {}));
  await turns();
  two.abort(new Error("stopped"));
  await turns();
  expect([running.came, waiting.came, workers[0].ended]).toEqual([undefined, "stopped", false]);
  one.abort(new Error("stopped"));
  await turns();
  expect([running.came, workers[0].ended]).toEqual(["stopped", true]);
  expect(workers[1].asked).toMatchObject([{ code: "last" }]);
  workers[1].say({ ok: true, kind: "script", result: "ran" });
  await turns();
  expect(last.came).toBe("ran");
});

test("a worker that fails to load is tried again by the next script", async () => {
  const first = outcome(runner.runScriptInWorker("one", {}));
  await turns();
  workers[0].dispatchEvent(new Event("error"));
  await turns();
  expect(first.came).toMatch(/worker failed/);
  const second = outcome(runner.runScriptInWorker("two", {}));
  await turns();
  workers[1].say({ ok: true, kind: "script", result: "ran" });
  await turns();
  expect(second.came).toBe("ran");
});

const figures = () => runner.computeFigures(graph).then((result) => ({ result }));
const chance = (watch = {}) =>
  runner.computeChance(graph, { louvain: 1, leiden: 1 }, watch).then((result) => ({ result }));

test("the figures and the rankings don't wait for a run that was asked for", async () => {
  outcome(measure());
  const shown = outcome(figures());
  outcome(runner.computeCentrality(graph, "harmonic").then((result) => ({ result })));
  await turns();
  expect(workers.map((w) => w.asked.map((r) => r.kind))).toEqual([
    ["figures", "centrality"],
    ["metrics"],
  ]);
  workers[0].dispatchEvent(
    new MessageEvent("message", {
      data: { id: workers[0].asked[0].id, ok: true, kind: "figures", figures: "seen" },
    }),
  );
  await turns();
  expect(shown.came).toBe("seen");
});

test("a run says how far it is, and ends at once when it is stopped", async () => {
  const stopping = new AbortController();
  const seen: unknown[] = [];
  const watch = { signal: stopping.signal, onProgress: (p: unknown) => seen.push(p) };
  const run = outcome(runner.computeMetrics(graph, ["closeness"], DEFAULT_METRIC_OPTIONS, watch));
  // Another that waits for its turn, and is not to be lost with the first.
  const waiting = outcome(measure());
  await turns();
  workers[0].say({ progress: { on: "Closeness", share: 0.5 } });
  expect(seen).toEqual([{ on: "Closeness", share: 0.5 }]);
  expect(workers[0].asked).toHaveLength(1);

  stopping.abort(new Error("stopped"));
  await turns();
  // Nothing is worked out in the page instead.
  expect([run.came, workers[0].ended]).toEqual(["stopped", true]);
  expect(workers[1].asked.map((r) => r.kind)).toEqual(["metrics"]);
  workers[1].say({ ok: true, kind: "metrics", result: "measured" });
  await turns();
  expect(waiting.came).toBe("measured");
});

test("a comparison holds up neither the figures nor a run", async () => {
  outcome(chance());
  outcome(measure());
  outcome(figures());
  await turns();
  const kinds = workers.map((w) => w.asked.map((r) => r.kind));
  expect(kinds.toSorted()).toEqual([["chance"], ["figures"], ["metrics"]]);
});

test("a run that is stopped while it waits never starts, and ends no other", async () => {
  const first = outcome(chance());
  const stopping = new AbortController();
  const second = outcome(chance({ signal: stopping.signal }));
  await turns();
  stopping.abort(new Error("stopped"));
  await turns();
  expect([first.came, second.came, workers[0].ended]).toEqual([undefined, "stopped", false]);
  workers[0].say({ ok: true, kind: "chance", result: "compared" });
  await turns();
  expect(first.came).toBe("compared");
  expect(workers[0].asked).toHaveLength(1);
});
