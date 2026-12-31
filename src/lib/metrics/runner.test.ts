/**
 * Which worker does what, and what becomes of one that a script won't give back.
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
