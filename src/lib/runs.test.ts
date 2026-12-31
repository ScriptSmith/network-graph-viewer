import { expect, test } from "vitest";
import { DEFAULT_METRIC_OPTIONS } from "./metrics";
import { withRun, type SavedRun } from "./runs";

const measure = (metric: string, weightColumn: string | null = null): SavedRun => ({
  metrics: [metric],
  options: { ...DEFAULT_METRIC_OPTIONS, weightColumn },
});
const script = (code: string, column = "Score", target: "nodes" | "edges" = "nodes"): SavedRun => ({
  script: code,
  target,
  column,
});
const made = (...runs: SavedRun[]) => runs.reduce<SavedRun[]>(withRun, []);

test("a run takes the place of the one that it writes over", () => {
  const [degree, rank] = [measure("degree"), measure("pagerank")];
  expect(made(degree, rank, degree)).toEqual([rank, degree]);
  expect(made(script("one"), script("two"), script("three"))).toEqual([script("three")]);
  // Another table, another column and another setting are other runs.
  const apart = [
    script("one"),
    script("one", "Score", "edges"),
    script("one", "Other"),
    measure("pagerank"),
    measure("pagerank", "Weight"),
  ];
  expect(made(...apart)).toEqual(apart);
  const hops: SavedRun = { distancesFrom: "ana", column: "Score" };
  expect(made(script("one"), hops)).toEqual([hops]);
  const renamed = { ...script("one"), renamed: { Score: "Mine" } };
  expect(made(renamed, script("one"))).toEqual([renamed, script("one")]);
});

test("one that another may have read stays before it", () => {
  const degree = measure("degree");
  const reader = script("reads Degree", "Twice");
  expect(made(degree, reader, degree)).toEqual([degree, reader, degree]);
  // And only once, however often they are run in turn.
  const often = made(...Array.from({ length: 20 }, (_, i) => (i % 2 ? reader : degree)));
  expect(often.length).toBeLessThan(5);
  expect(often.at(0)).toEqual(degree);

  const strength = script("one", "Strength", "edges");
  const ranked = measure("pagerank", "Strength");
  const better = script("two", "Strength", "edges");
  expect(made(strength, ranked, better)).toEqual([strength, ranked, better]);
  expect(made(degree, ranked, degree)).toEqual([ranked, degree]);
});
