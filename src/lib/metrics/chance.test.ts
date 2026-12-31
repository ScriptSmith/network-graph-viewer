/**
 * The comparison with random graphs, held to answers that networkx and igraph
 * gave. `python/tests/fixtures/chance.py` writes them.
 */
import { expect, test, vi } from "vitest";
import text from "../../../python/tests/fixtures/chance.json?raw";
import {
  compareWithChance,
  LEAST_GRAPHS,
  oneIn,
  standing,
  type ChanceFigureId,
  type ChanceResult,
  type Resolutions,
} from "./chance";
import { louvain } from "./community";
import { leiden } from "./leiden";
import type { MetricGraph } from "./model";

interface Reference {
  name: string;
  undirected: boolean;
  nodes: number;
  source: number[];
  target: number[];
}
type Shares = Partial<Record<ChanceFigureId, number>>;

const { writtenOut, rewired } = JSON.parse(text) as {
  writtenOut: (Reference & { asHigh: Shares; asLow: Shares; sides?: number[] })[];
  rewired: (Reference & { range: Partial<Record<ChanceFigureId, [number, number]>> })[];
};

const STANDARD = { louvain: 1, leiden: 1 };

function graphOf(nodes: number, source: number[], target: number[], undirected = false) {
  const graph: MetricGraph = {
    ids: Array.from({ length: nodes }, (_, i) => `n${i}`),
    source: Int32Array.from(source),
    target: Int32Array.from(target),
    weight: new Float64Array(source.length).fill(1),
    ...(undirected ? { undirected: true } : {}),
  };
  return graph;
}

const figure = (result: ChanceResult, id: string) => result.figures.find((f) => f.id === id)!;

test.each(writtenOut)(
  "every graph with the degrees of the $name one is as likely",
  ({ nodes, source, target, undirected, asHigh, asLow, sides }) => {
    const graphs = 20_000;
    const graph = graphOf(nodes, source, target, undirected);
    const options = { ...STANDARD, ...(sides ? { sides: Int8Array.from(sides) } : {}) };
    if (sides) {
      // Which end of an edge comes first is up to its file.
      graph.source.forEach((s, e) => {
        if (e % 3 === 0) [graph.source[e], graph.target[e]] = [graph.target[e], s];
      });
    }
    const result = compareWithChance(graph, options, { graphs });
    expect(result.graphs).toBe(graphs);
    for (const [id, share] of Object.entries(asHigh)) {
      const found = figure(result, id);
      expect(Math.abs(found.asHigh / graphs - share), id).toBeLessThan(0.015);
      expect(Math.abs(found.asLow / graphs - asLow[id as ChanceFigureId]!), id).toBeLessThan(0.015);
    }
  },
);

test.each(rewired)(
  "the random graphs of the $name graph spread as igraph's do",
  ({ nodes, source, target, undirected, range }) => {
    const result = compareWithChance(graphOf(nodes, source, target, undirected), STANDARD, {
      graphs: 1000,
    });
    for (const [id, [low, high]] of Object.entries(range)) {
      const found = figure(result, id);
      const near = 0.2 * (high - low);
      expect(Math.abs(found.low - low), `low ${id}`).toBeLessThan(near);
      expect(Math.abs(found.high - high), `high ${id}`).toBeLessThan(near);
    }
    expect(result.figures.some((f) => f.id === "reciprocity")).toBe(!undirected);
  },
);

test("each modularity is looked for at its own resolution, in the random graphs too", () => {
  const { nodes, source, target } = rewired[0];
  const graph = graphOf(nodes, source, target, true);
  const at = (resolutions: Resolutions) => compareWithChance(graph, resolutions, { graphs: 50 });
  const one = at(STANDARD);
  for (const [id, find] of [
    ["louvain", louvain],
    ["leiden", leiden],
  ] as const) {
    const finer = at({ ...STANDARD, [id]: 3 });
    expect(figure(finer, id).real).toBe(find(graph, 3).modularity);
    // Smaller groups keep less inside them, whatever the graph.
    expect(figure(finer, id).high).toBeLessThan(figure(one, id).low);
    const other = id === "louvain" ? "leiden" : "louvain";
    expect(figure(finer, other)).toEqual(figure(one, other));
  }
});

test("a figure is outside its range only when it is past the end of it", () => {
  const at = (real: number) =>
    standing({ id: "clustering", real, low: 0.2, high: 0.4, asHigh: 0, asLow: 0 });
  expect([0.2, 0.3, 0.4].map(at)).toEqual(["inside", "inside", "inside"]);
  expect([0.1999, 0.4001].map(at)).toEqual(["below", "above"]);
  // The same figure can be added up in another order.
  expect([0.2 - 1e-16, 0.1 + 0.2 + 0.1 + 1e-16].map(at)).toEqual(["inside", "inside"]);
});

test("groups that chance would not make stand above their range", () => {
  const { nodes, source, target } = rewired.find((r) => r.name === "four groups")!;
  const result = compareWithChance(graphOf(nodes, source, target, true), STANDARD, { graphs: 50 });
  for (const id of ["clustering", "louvain", "leiden"]) {
    expect(standing(figure(result, id))).toBe("above");
    expect(figure(result, id).asHigh).toBe(0);
  }
});

test("the same graph gets the same answer, whatever its weights", () => {
  const { nodes, source, target } = rewired[0];
  const graph = graphOf(nodes, source, target, true);
  const once = compareWithChance(graph, STANDARD, { graphs: 30 });
  const weight = Float64Array.from(source, (_, e) => (e % 5 === 0 ? NaN : e));
  expect(compareWithChance({ ...graph, weight }, STANDARD, { graphs: 30 })).toEqual(once);
});

const others = (n: number) => Array.from({ length: n - 1 }, (_, i) => i + 1);
const pairs = (n: number) => others(n).flatMap((b) => Array.from({ length: b }, (_, a) => [a, b]));

test("two kinds that are all connected have nothing to swap, unless they are let mix", () => {
  const ends = Array.from({ length: 25 }, (_, i) => [i % 5, 5 + Math.floor(i / 5)]);
  const graph = graphOf(
    10,
    ends.map(([a]) => a),
    ends.map(([, b]) => b),
    true,
  );
  const sides = Int8Array.from(graph.ids, (_, i) => (i < 5 ? 0 : 1));
  expect(compareWithChance(graph, { ...STANDARD, sides }).short).toBe("rigid");
  const mixed = compareWithChance(graph, STANDARD, { graphs: LEAST_GRAPHS });
  expect(figure(mixed, "clustering").low).toBeGreaterThan(0);
});

test.each([
  ["star", graphOf(500, others(500), others(500).fill(0))],
  ["star without a direction", graphOf(500, others(500), others(500).fill(0), true)],
  [
    "complete graph",
    graphOf(
      40,
      pairs(40).map(([a]) => a),
      pairs(40).map(([, b]) => b),
      true,
    ),
  ],
  ["single edge", graphOf(2, [0], [1])],
  ["graph with no edges", graphOf(3, [], [])],
])("a %s has nothing to swap, and that is the answer", (_name, graph) => {
  expect(compareWithChance(graph, STANDARD)).toEqual({ graphs: 0, short: "rigid", figures: [] });
});

test("when the time is up it says so, and gives no figures from too few graphs", () => {
  const { nodes, source, target } = rewired[0];
  const graph = graphOf(nodes, source, target, true);
  expect(compareWithChance(graph, STANDARD, { seconds: 0 })).toMatchObject({
    graphs: 0,
    short: "time",
    figures: [],
  });
  const few = compareWithChance(graph, STANDARD, { graphs: LEAST_GRAPHS - 1 });
  expect([few.graphs, few.figures]).toEqual([LEAST_GRAPHS - 1, []]);
  const seen: number[] = [];
  const enough = compareWithChance(graph, STANDARD, {
    graphs: LEAST_GRAPHS,
    onProgress: (share) => seen.push(Math.round(share * LEAST_GRAPHS)),
  });
  expect(enough.figures).toHaveLength(5);
  expect(seen).toEqual(Array.from({ length: LEAST_GRAPHS }, (_, i) => i + 1));
});

test("it stops early when hardly any of the graphs it takes would be ready in time", () => {
  const { nodes, source, target } = rewired[0];
  const graph = graphOf(nodes, source, target, true);
  /** Compare by a clock that only goes on by so many seconds for each graph. */
  const at = (each: number) => {
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => 1000 * now);
    const { graphs, short, figures } = compareWithChance(graph, STANDARD, {
      onProgress: () => (now += each),
    });
    clock.mockRestore();
    return [graphs, short, figures.length];
  };
  expect(at(20)).toEqual([1, "slow", 0]);
  expect(at(7)).toEqual([1, "slow", 0]);
  // More than half of them would be, so it takes the time there is.
  expect(at(4)).toEqual([15, "time", 0]);
  expect(at(1)).toEqual([60, "time", 5]);

  // The first walk alone can show it.
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 3000));
  expect(compareWithChance(graph, STANDARD)).toEqual({ graphs: 0, short: "slow", figures: [] });
  clock.mockRestore();
  expect(now).toBeLessThan(30_000);

  // One that is only slow to start is not given up.
  const late = vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(4000);
  expect(compareWithChance(graph, STANDARD, { graphs: 20 })).toMatchObject({ graphs: 20 });
  late.mockRestore();
});

test("a range leaves out one random graph in 20, or more where there are few", () => {
  expect([20, 99, 199, 200].map(oneIn)).toEqual([10, 25, 20, 20]);
});
