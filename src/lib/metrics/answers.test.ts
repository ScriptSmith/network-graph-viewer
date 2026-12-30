import { beforeEach, expect, test, vi } from "vitest";
import type { CellValue } from "../../types";
import { buildDoc } from "../doc";
import { buildBaseGraph } from "../graph";
import { answerTo, ask, carryAnswers, type Answer } from "./answers";
import { computeCentrality, computeFigures } from "./runner";

vi.mock("./runner", () => ({ computeCentrality: vi.fn(), computeFigures: vi.fn() }));

const base = (rows: [string, string, CellValue?][]) => {
  const columns = ["From", "To", "Note"].map((name) => ({ name, type: "text" as const }));
  const edges = rows.map(([From, To, Note = null]) => ({ From, To, Note }));
  return buildBaseGraph(buildDoc("small", { name: "Edges", columns, rows: edges }));
};

/** What the worker has been sent, each with the way to end it. */
let sent: { resolve: (answer: Answer<"closeness">) => void; reject: (e: Error) => void }[] = [];
const settle = () => new Promise((done) => setTimeout(done));
const scores = { scores: new Map([["a", 1]]), settled: true };

beforeEach(async () => {
  for (const { reject } of sent.splice(0)) reject(new Error("over"));
  await settle();
  sent = [];
  vi.mocked(computeCentrality).mockImplementation(
    () => new Promise((resolve, reject) => void sent.push({ resolve, reject })),
  );
  vi.mocked(computeFigures).mockRejectedValue(new Error("not asked here"));
});

test("a ranking is worked out once for everyone who asks, and outlives an edited cell", async () => {
  const before = base([["a", "b"]]);
  const heard = [vi.fn(), vi.fn()];
  ask(before, "closeness", heard[0]);
  ask(before, "closeness", heard[1]);
  expect(answerTo(before, "closeness")).toBeUndefined();

  // Edited while the worker is still at it, which is an answer to both.
  const after = base([["a", "b", "seen"]]);
  carryAnswers(before, after);
  sent[0].resolve(scores);
  await settle();
  expect(heard.map((done) => done.mock.calls.length)).toEqual([1, 1]);
  expect(answerTo(before, "closeness")).toBe(scores);
  expect(answerTo(after, "closeness")).toBe(scores);
  expect(sent).toHaveLength(1);

  // One more edge is another network.
  const grown = base([
    ["a", "b"],
    ["b", "c"],
  ]);
  carryAnswers(after, grown);
  expect(answerTo(grown, "closeness")).toBeUndefined();
});

test("one is worked out at a time, and not one that nobody waits for any more", async () => {
  const graphs = ["b", "c", "d"].map((to) => base([["a", to]]));
  const heard = graphs.map(() => vi.fn());
  const leave = graphs.map((graph, i) => ask(graph, "closeness", heard[i]));
  expect(sent).toHaveLength(1);
  leave[0]();
  leave[1]();

  sent[0].resolve(scores);
  await settle();
  // The first was under way, so its answer is kept although nobody heard it.
  expect(answerTo(graphs[0], "closeness")).toBe(scores);
  expect(heard[0]).not.toHaveBeenCalled();
  expect(sent).toHaveLength(2);
  sent[1].resolve(scores);
  await settle();
  expect(answerTo(graphs[1], "closeness")).toBeUndefined();
  expect(heard[2]).toHaveBeenCalledOnce();
  expect(sent).toHaveLength(2);
});

test("one that could not be worked out is not tried again on the same graph", async () => {
  const graph = base([["a", "b"]]);
  const heard = vi.fn();
  ask(graph, "closeness", heard);
  sent[0].reject(new Error("out of memory"));
  await settle();
  expect(heard).toHaveBeenCalledOnce();
  expect(answerTo(graph, "closeness")).toBe("failed");
});
