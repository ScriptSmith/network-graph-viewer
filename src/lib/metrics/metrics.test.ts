import { expect, test } from "vitest";
import type { CellValue, ColumnText } from "../../types";
import { buildDoc } from "../doc";
import { buildBaseGraph } from "../graph";
import { centrality, hits, pagerank } from "./centrality";
import { louvain, louvainStability, modularity } from "./community";
import { disparity, embeddedness, simmelian } from "./edges";
import { structuralHoles } from "./holes";
import { leiden } from "./leiden";
import { likeness } from "./mixing";
import { components, coreness, networkMetrics, triangles } from "./structure";
import {
  SAMPLE_LIMIT,
  directed,
  indexOfId,
  sampleSources,
  shortestRoutes,
  undirected,
  weighted,
  type MetricGraph,
} from "./model";
import { hopsColumn, METRIC_IDS, runMetrics } from "./index";

/** Build a metric graph from an explicit edge list, with optional weights. */
function graphOf(edges: [string, string, number?][], extraNodes: string[] = []): MetricGraph {
  const ids: string[] = [];
  const index = new Map<string, number>();
  const idOf = (name: string) => {
    let i = index.get(name);
    if (i === undefined) {
      i = ids.length;
      ids.push(name);
      index.set(name, i);
    }
    return i;
  };
  for (const [s, t] of edges) {
    idOf(s);
    idOf(t);
  }
  extraNodes.forEach(idOf);
  return {
    ids,
    source: Int32Array.from(edges.map(([s]) => idOf(s))),
    target: Int32Array.from(edges.map(([, t]) => idOf(t))),
    weight: Float64Array.from(edges.map(([, , w]) => w ?? 1)),
  };
}

const scoresById = (g: MetricGraph, values: ArrayLike<number>) =>
  Object.fromEntries(g.ids.map((id, i) => [id, values[i]]));

/** Every unordered pair among the given names. */
function clique(names: string[]): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) out.push([names[i], names[j]]);
  }
  return out;
}

test("PageRank sums to 1 and favours the node everyone points at", () => {
  const g = graphOf([
    ["a", "d"],
    ["b", "d"],
    ["c", "d"],
  ]);
  const scores = scoresById(g, pagerank(g));
  const total = Object.values(scores).reduce((x, y) => x + y, 0);
  expect(total).toBeCloseTo(1, 10);
  expect(scores.d).toBeGreaterThan(scores.a);
  expect(scores.a).toBeCloseTo(scores.b, 10);
});

test("PageRank redistributes dangling mass instead of leaking it", () => {
  // Every node is dangling, so the result must stay a uniform distribution.
  const g = graphOf([["a", "b"]], ["c"]);
  const scores = pagerank(g);
  const total = [...scores].reduce((x, y) => x + y, 0);
  expect(total).toBeCloseTo(1, 10);
});

test("HITS gives a directed star's centre all the authority and no hub score", () => {
  const g = graphOf([
    ["a", "centre"],
    ["b", "centre"],
    ["c", "centre"],
  ]);
  const { hubs, authorities } = hits(g);
  const hub = scoresById(g, hubs);
  const authority = scoresById(g, authorities);
  expect(authority.centre).toBeCloseTo(1, 10);
  expect(authority.a).toBeCloseTo(0, 10);
  expect(hub.centre).toBeCloseTo(0, 10);
  expect(hub.a).toBeCloseTo(1, 10);
});

test("Louvain splits two cliques joined by a single edge", () => {
  const edges: [string, string][] = [
    ...clique(["a1", "a2", "a3", "a4"]),
    ...clique(["b1", "b2", "b3", "b4"]),
    ["a1", "b1"],
  ];
  const { communities, communityCount, modularity } = louvain(graphOf(edges));
  expect(communityCount).toBe(2);
  const g = graphOf(edges);
  const byId = scoresById(g, communities);
  expect(byId.a1).toBe(byId.a2);
  expect(byId.a1).toBe(byId.a4);
  expect(byId.b1).toBe(byId.b4);
  expect(byId.a1).not.toBe(byId.b1);
  expect(modularity).toBeGreaterThan(0.3);
  expect(modularity).toBeLessThan(0.5);
});

test("Louvain is deterministic across runs", () => {
  const edges: [string, string][] = [
    ...clique(["a1", "a2", "a3"]),
    ...clique(["b1", "b2", "b3"]),
    ...clique(["c1", "c2", "c3"]),
    ["a1", "b1"],
    ["b2", "c1"],
  ];
  const first = louvain(graphOf(edges));
  const second = louvain(graphOf(edges));
  expect([...first.communities]).toEqual([...second.communities]);
  expect(first.modularity).toBe(second.modularity);
});

test("Louvain resolution trades community count against size", () => {
  const edges: [string, string][] = [
    ...clique(["a1", "a2", "a3", "a4"]),
    ...clique(["b1", "b2", "b3", "b4"]),
    ["a1", "b1"],
  ];
  const coarse = louvain(graphOf(edges), 0.1);
  const fine = louvain(graphOf(edges), 3);
  expect(coarse.communityCount).toBeLessThanOrEqual(fine.communityCount);
});

test("modularity means the same at any resolution", () => {
  const edges: [string, string][] = [
    ...clique(["a1", "a2", "a3", "a4"]),
    ...clique(["b1", "b2", "b3", "b4"]),
    ["a1", "b1"],
  ];
  const g = graphOf(edges);
  // Everything in one group scores 0, however low the setting that put it there.
  const coarse = louvain(g, 0.01);
  expect(coarse.communityCount).toBe(1);
  expect(coarse.modularity).toBeCloseTo(0, 10);
  const fine = louvain(g, 3);
  expect(fine.modularity).toBeCloseTo(modularity(g, fine.communities), 10);
});

test("Louvain handles an edgeless graph without dividing by zero", () => {
  const g = graphOf([], ["a", "b"]);
  const result = louvain(g);
  expect(result.communityCount).toBe(2);
  expect(result.modularity).toBe(0);
});

/** A graph for each seed, with weights that are even, sometimes zero, or far apart. */
function graphFrom(seed: number): MetricGraph {
  let state = (seed * 16807) % 2147483647;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const weights = [() => 1, () => Math.floor(random() * 5), () => 10 ** (random() * 12 - 6)];
  random();
  const n = 2 + Math.floor(random() * 90);
  const chance = (0.5 + random() * 5) / n;
  const edges: [string, string, number][] = [];
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < a; b++) {
      if (random() < chance) edges.push([`${a}`, `${b}`, weights[seed % 3]()]);
    }
  }
  return graphOf(edges, ["alone"]);
}

const GENERATED = Array.from({ length: 60 }, (_, i) => graphFrom(i + 1));

/** Whether every community can be walked through without leaving it. */
function isWhole(g: MetricGraph, communities: Int32Array): boolean {
  const inside = [...g.source.keys()].filter(
    (e) => g.weight[e] > 0 && communities[g.source[e]] === communities[g.target[e]],
  );
  const { sizes } = components(
    undirected({
      ...g,
      source: Int32Array.from(inside, (e) => g.source[e]),
      target: Int32Array.from(inside, (e) => g.target[e]),
      weight: new Float64Array(inside.length).fill(1),
    }),
  );
  return sizes.length === new Set(communities).size;
}

test("every Leiden community is in one piece", () => {
  // Found among 12,000 of these graphs, because few of them tell a sound method
  // from another. Louvain leaves a community of these in pieces.
  const torn = [3314, 4924, 8408, 9127].map(graphFrom);
  // Leiden would too without the step that splits each one up before a merge,
  const unsplit = [1104, 3468, 5177, 5711, 6281].map(graphFrom);
  // or if an edge of weight 0 could bring a node in.
  const zeros = [73, 3727, 7510, 8173].map(graphFrom);
  const resolutions = [0.2, 1, 3];
  for (const g of [...torn, ...unsplit, ...zeros, ...GENERATED]) {
    for (const resolution of resolutions) {
      const { communities, communityCount } = leiden(g, resolution);
      expect(isWhole(g, communities)).toBe(true);
      expect(communityCount).toBe(new Set(communities).size);
    }
  }
  for (const g of torn) {
    expect(resolutions.every((r) => isWhole(g, louvain(g, r).communities))).toBe(false);
  }
});

test("Leiden gives the same communities on every run", () => {
  for (const g of GENERATED) {
    expect(leiden({ ...g }).communities).toEqual(leiden(g).communities);
  }
});

test("no node would do better in the Leiden community of a neighbour, or alone", () => {
  for (const g of GENERATED) {
    const { communities, communityCount, modularity: found } = leiden(g);
    const { neighbors } = undirected(g);
    for (let v = 0; v < g.ids.length; v++) {
      for (const c of [communityCount, ...neighbors[v].map((w) => communities[w])]) {
        expect(modularity(g, communities.with(v, c))).toBeLessThan(found + 1e-9);
      }
    }
  }
});

test("Leiden goes by how weights compare, not by how large they are", () => {
  const edges = (scale: number) =>
    graphOf([
      ...clique(["a1", "a2", "a3", "a4"]).map(([a, b]): [string, string, number] => [a, b, scale]),
      ...clique(["b1", "b2", "b3", "b4"]).map(([a, b]): [string, string, number] => [a, b, scale]),
      ["a1", "b1", 2 * scale],
    ]);
  for (const scale of [1e-15, 1, 1e15]) {
    const { communities, communityCount, modularity } = leiden(edges(scale));
    expect([...communities]).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(communityCount).toBe(2);
    expect(modularity).toBeCloseTo(12 / 14 - 1 / 2, 10);
  }
  // A larger resolution finds smaller groups, down to single nodes.
  expect(leiden(edges(1), 0.01).communityCount).toBe(1);
  expect(leiden(edges(1), 20).communityCount).toBe(8);
});

test("Leiden leaves every node alone where there are no edges, or none that carry anything", () => {
  expect(leiden(graphOf([])).communityCount).toBe(0);
  expect(leiden(graphOf([], ["a", "b"]))).toMatchObject({ communityCount: 2, modularity: 0 });
  expect(leiden(graphOf([["a", "b", 0]]))).toMatchObject({ communityCount: 2, modularity: 0 });
});

test("k-core of a clique is one less than its size", () => {
  const g = graphOf(clique(["a", "b", "c", "d"]));
  expect([...coreness(undirected(g))]).toEqual([3, 3, 3, 3]);
});

test("k-core peels a path down to 1 and a pendant off a triangle", () => {
  const path = graphOf([
    ["a", "b"],
    ["b", "c"],
  ]);
  expect([...coreness(undirected(path))]).toEqual([1, 1, 1]);

  const tail = graphOf([...clique(["a", "b", "c"]), ["c", "d"]]);
  const scores = scoresById(tail, coreness(undirected(tail)));
  expect(scores.a).toBe(2);
  expect(scores.d).toBe(1);
});

test("every node of a 4-clique sits in three triangles", () => {
  const g = graphOf(clique(["a", "b", "c", "d"]));
  expect([...triangles(undirected(g))]).toEqual([3, 3, 3, 3]);
});

test("the clustering figure counts the busiest nodes too", () => {
  // Every spoke is joined to the hub and to its partner, so its two neighbours
  // know each other, while hardly any of the hub's 400 do.
  const spokes = Array.from({ length: 400 }, (_, i) => `s${i}`);
  const g = graphOf([
    ...spokes.map((s): [string, string] => ["hub", s]),
    ...spokes.filter((_, i) => i % 2 === 0).map((s, i): [string, string] => [s, `s${i * 2 + 1}`]),
  ]);
  const hub = (2 * 200) / (400 * 399);
  expect(networkMetrics(g).clustering).toBeCloseTo((400 + hub) / 401, 10);
});

test("reciprocity is the share of edges that are returned, and nothing without a direction", () => {
  const g = graphOf([
    ["a", "b"],
    ["b", "a"],
    ["b", "c"],
    ["c", "d"],
  ]);
  expect(networkMetrics(g).reciprocity).toBe(0.5);
  expect(networkMetrics({ ...g, undirected: true }).reciprocity).toBeNull();
  expect(networkMetrics(graphOf([], ["a", "b"])).reciprocity).toBeNull();
});

test("degree assortativity is null with nothing to compare, and exact at its ends", () => {
  const assortativity = (g: MetricGraph) => networkMetrics(g).assortativity;
  expect(assortativity(graphOf([], ["a", "b"]))).toBeNull();
  // Every node of a ring has two connections.
  expect(
    assortativity(
      graphOf([
        ["a", "b"],
        ["b", "c"],
        ["c", "a"],
      ]),
    ),
  ).toBeNull();
  // A pair and a triangle: each node connects only to others of its degree.
  expect(assortativity(graphOf([["x", "y"], ...clique(["a", "b", "c"])]))).toBe(1);
  // A hierarchy has an answer although every report has just one boss.
  expect(
    assortativity(
      graphOf([
        ["boss", "a"],
        ["boss", "b"],
        ["boss", "c"],
      ]),
    ),
  ).toBe(-1);
});

test("a blank cell is no value, and no other cell is taken for one", () => {
  const columns = ["From", "To"].map((name) => ({ name, type: "text" as const }));
  const rows = [
    { From: "a", To: "b" },
    { From: "b", To: "c" },
    { From: "c", To: "d" },
  ];
  const by = (type: "text" | "number", cells: CellValue[], text?: ColumnText) => {
    const nodes = {
      name: "Nodes",
      columns: [
        { name: "Id", type: "text" as const },
        { name: "Kind", type },
      ],
      rows: ["a", "b", "c", "d"].map((Id, i) => ({ Id, Kind: cells[i] })),
    };
    const doc = buildDoc("small", { name: "Edges", columns, rows }, { nodes });
    return likeness(buildBaseGraph(doc), { name: "Kind", type, ...(text && { text }) });
  };
  expect(by("text", ["__proto__", "__proto__ ", "x", "x"])).toEqual({
    value: 1 / 3,
    compared: 3,
    leftOut: 0,
  });
  expect(by("text", ["x", "", null, "x"])).toEqual({ value: null, compared: 0, leftOut: 2 });
  expect(by("text", ["x", "x", "x", "x"])).toEqual({ value: null, compared: 3, leftOut: 0 });
  // Zero is a number like any other, and a word in a number column is none.
  expect(by("number", [0, 0, 5, 5])).toEqual({ value: 1 / 3, compared: 3, leftOut: 0 });
  expect(by("number", [0, 1, "about 5", 7])).toEqual({ value: -1, compared: 1, leftOut: 1 });
  expect(by("number", [0.1, 0.1, 0.1, 0.1])).toEqual({ value: null, compared: 3, leftOut: 0 });
  // An amount is read the way that its file's others were.
  const text = { key: "Kind", id: false, delimiter: "," };
  expect(by("number", [0, "$0", 5, "$5"], text)).toEqual(by("number", [0, 0, 5, 5]));
});

test("components are numbered largest first", () => {
  const g = graphOf([
    ["a", "b"],
    ["b", "c"],
    ["x", "y"],
  ]);
  const { ids, sizes } = components(undirected(g));
  expect(sizes).toEqual([3, 2]);
  const byId = scoresById(g, ids);
  expect(byId.a).toBe(0);
  expect(byId.x).toBe(1);
});

test("betweenness finds the broker on a path and ignores the ends", () => {
  const g = graphOf([
    ["a", "b"],
    ["b", "c"],
  ]);
  const scores = scoresById(g, centrality(g, "betweenness"));
  expect(scores.b).toBeGreaterThan(0);
  expect(scores.a).toBeCloseTo(0, 10);
  expect(scores.c).toBeCloseTo(0, 10);
});

test("embeddedness counts shared neighbours", () => {
  const g = graphOf(clique(["a", "b", "c"]));
  expect([...embeddedness(g)]).toEqual([1, 1, 1]);

  const open = graphOf([
    ["a", "b"],
    ["b", "c"],
  ]);
  expect([...embeddedness(open)]).toEqual([0, 0]);
});

test("Simmelian strength needs reciprocated ties, so a one-way triangle scores zero", () => {
  const oneWay = graphOf([
    ["a", "b"],
    ["b", "c"],
    ["c", "a"],
  ]);
  expect([...simmelian(oneWay)]).toEqual([0, 0, 0]);

  const mutual = graphOf([
    ["a", "b"],
    ["b", "a"],
    ["b", "c"],
    ["c", "b"],
    ["a", "c"],
    ["c", "a"],
  ]);
  expect([...simmelian(mutual)]).toEqual([1, 1, 1, 1, 1, 1]);
});

test("the disparity filter marks a dominant edge as significant and a uniform one as not", () => {
  // The hub spreads weight evenly over four edges except for one heavy tie.
  const g = graphOf([
    ["hub", "heavy", 100],
    ["hub", "light1", 1],
    ["hub", "light2", 1],
    ["hub", "light3", 1],
    // Give every leaf a second tie so none of them is degree one.
    ["heavy", "other", 1],
    ["light1", "other", 1],
    ["light2", "other", 1],
    ["light3", "other", 1],
  ]);
  const alpha = disparity(g);
  expect(alpha[0]).toBeLessThan(0.05);
  expect(alpha[1]).toBeGreaterThan(alpha[0]);
});

test("an edge to a node with one connection stands or falls at its other end", () => {
  // Serrano et al., footnote 1: with k = 1 at one end, node j's threshold decides.
  const g = graphOf([
    ["hub", "heavy", 98],
    ["hub", "light", 1],
    ["hub", "faint", 1],
  ]);
  const [heavy, light] = disparity(g);
  expect(heavy).toBeCloseTo(0.02 ** 2, 10);
  expect(light).toBeCloseTo(0.99 ** 2, 10);
});

test("a pair joined only to each other keeps its edge", () => {
  const g = graphOf([
    ["a", "b", 1],
    ["x", "y", 5],
  ]);
  expect([...disparity(g)]).toEqual([0, 0]);
});

test("a broker is less constrained than its contacts, and a node with none has no answer", () => {
  const { nodeColumns } = runMetrics(
    graphOf(
      [
        ["broker", "a"],
        ["broker", "b"],
        ["broker", "c"],
        ["a", "b"],
        ["d", "e", 0],
      ],
      ["alone"],
    ),
    ["holes"],
  );
  const [constraint, size] = nodeColumns.map((c) => c.values);
  // Two thirds of c's share is its own, and a and b each reach the other.
  expect(constraint.broker).toBeCloseTo(2 * (1 / 3 + 1 / 6) ** 2 + 1 / 9, 10);
  expect(constraint.c).toBe(1);
  expect(size.broker).toBeCloseTo(3 - 2 / 3, 10);
  expect(size.c).toBe(1);
  for (const id of ["alone", "d", "e"]) {
    expect([constraint[id], size[id]]).toEqual([null, null]);
  }
});

test("structural holes come to what their definition does, on graphs of any shape", () => {
  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 30; round++) {
    const n = 3 + Math.floor(random() * 12);
    const edges: [string, string, number][] = [];
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        if (a !== b && random() < 0.3) edges.push([`${a}`, `${b}`, Math.floor(random() * 5)]);
      }
    }
    const u = undirected(weighted(graphOf(edges)));
    const tie = (i: number, j: number) => u.weights[i][u.neighbors[i].indexOf(j)] ?? 0;
    const all = Array.from({ length: u.n }, (_, i) => i);
    const { constraint, effectiveSize } = structuralHoles(u);
    for (const i of all) {
      const contacts = all.filter((j) => tie(i, j) > 0);
      const share = (a: number, b: number) => tie(a, b) / u.strength[a];
      const strongest = (a: number) => Math.max(...u.weights[a]);
      let constrained = 0;
      let size = 0;
      for (const j of contacts) {
        const others = contacts.filter((q) => q !== j);
        constrained += others.reduce((s, q) => s + share(i, q) * share(q, j), share(i, j)) ** 2;
        size += others.reduce((s, q) => s - (share(i, q) * tie(j, q)) / strongest(j), 1);
      }
      if (contacts.length === 0) expect([constraint[i], effectiveSize[i]]).toEqual([NaN, NaN]);
      else {
        expect(constraint[i]).toBeCloseTo(constrained, 10);
        expect(effectiveSize[i]).toBeCloseTo(size, 10);
      }
    }
  }
});

test("a hub of 100,000 contacts does not hold structural holes up", () => {
  const spokes = Array.from({ length: 100_000 }, (_, i): [string, string] => ["hub", `s${i}`]);
  // Pairs of contacts, so that there are triangles at the hub to go through.
  for (let i = 0; i < 100_000; i += 2) spokes.push([`s${i}`, `s${i + 1}`]);
  const { constraint, effectiveSize } = structuralHoles(undirected(graphOf(spokes)));
  expect(constraint[0]).toBeCloseTo(100_000 * (1.5 / 100_000) ** 2, 10);
  expect(effectiveSize[0]).toBeCloseTo(100_000 - 1, 6);
});

/**
 * Closeness samples its BFS sources above `SAMPLE_LIMIT`. Below it the sample
 * is every node, and the result has to be the textbook formula exactly rather
 * than an estimate that merely converges on it, or every graph anyone actually
 * loads would be reading a slightly wrong number.
 */
test("closeness on a path graph is exact", () => {
  // A-B-C-D. From A the distances are 1, 2, 3: reach 3/3, mean 2, so 0.5.
  const graph = graphOf([
    ["A", "B"],
    ["B", "C"],
    ["C", "D"],
  ]);
  expect([...centrality(graph, "closeness")]).toEqual([0.5, 0.75, 0.75, 0.5]);
});

test("harmonic closeness on a path graph is exact", () => {
  const graph = graphOf([
    ["A", "B"],
    ["B", "C"],
    ["C", "D"],
  ]);
  const scores = centrality(graph, "harmonic");
  expect(scores[0]).toBeCloseTo((1 + 1 / 2 + 1 / 3) / 3, 10);
  expect(scores[1]).toBeCloseTo((1 + 1 + 1 / 2) / 3, 10);
});

test("closeness on a disconnected graph does not reward the small island", () => {
  // A triangle and a single pair. Everyone reaches their own component in one
  // step, so only the Wasserman-Faust reach term separates them.
  const graph = graphOf([
    ["A", "B"],
    ["B", "C"],
    ["C", "A"],
    ["X", "Y"],
  ]);
  const scores = centrality(graph, "closeness");
  expect(scores[0]).toBeCloseTo(2 / 4, 10);
  expect(scores[3]).toBeCloseTo(1 / 4, 10);
});

test("closeness past the sampling limit stays finite and keeps the hub on top", () => {
  const n = SAMPLE_LIMIT * 3;
  const spokes = Array.from({ length: n - 1 }, (_, i) => ["hub", `n${i}`] as [string, string]);
  const scores = centrality(graphOf(spokes), "closeness");
  expect([...scores].every((s) => isFinite(s) && s > 0)).toBe(true);
  // The hub is index 0: it reaches everyone in one step and must outrank them.
  expect([...scores].slice(1).every((s) => s < scores[0])).toBe(true);
});

test("a sample is exactly the limit, evenly spread, from one node past it", () => {
  expect(sampleSources(SAMPLE_LIMIT)).toHaveLength(SAMPLE_LIMIT);
  for (const n of [SAMPLE_LIMIT + 1, SAMPLE_LIMIT * 2 - 1, 10_007]) {
    const sources = sampleSources(n);
    expect(new Set(sources).size).toBe(SAMPLE_LIMIT);
    expect(sources[0]).toBe(0);
    expect(sources[SAMPLE_LIMIT - 1]).toBeLessThan(n);
    const steps = sources.slice(1).map((s, i) => s - sources[i]);
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThanOrEqual(1);
  }
});

test("a run names the columns that are estimates, and only those", () => {
  const ring = (n: number) =>
    graphOf(Array.from({ length: n }, (_, i) => [`n${i}`, `n${(i + 1) % n}`]));
  expect(runMetrics(ring(SAMPLE_LIMIT), METRIC_IDS).summary.estimated).toBeUndefined();
  const past = ring(SAMPLE_LIMIT + 1);
  // Harmonic closeness is worked out in full at any size.
  expect(runMetrics(past, METRIC_IDS).summary.estimated).toEqual(["Betweenness", "Closeness"]);
  expect(runMetrics(past, ["degree"]).summary.estimated).toBeUndefined();
});

test.each([
  ["hits", ["Hub", "Authority"]],
  ["eigenvector", ["Eigenvector"]],
])("a run of %s names its columns when it ran out of passes", (measure, columns) => {
  // Every other node points at both its neighbours, so hub scores spread along
  // the chain as slowly as eigenvector scores do.
  const chain = (n: number) =>
    graphOf(
      Array.from({ length: n - 1 }, (_, i) =>
        i % 2 === 0 ? [`n${i}`, `n${i + 1}`] : [`n${i + 1}`, `n${i}`],
      ),
    );
  expect(runMetrics(chain(500), [measure]).summary.unsettled).toBeUndefined();
  expect(runMetrics(chain(10_000), [measure]).summary.unsettled).toEqual(columns);
});

test("shortestRoutes walks hops, ignores direction, and reports the dead ends", () => {
  const graph = graphOf([
    ["A", "B"],
    ["B", "C"],
    ["C", "D"],
    ["A", "E"],
    ["E", "D"],
    ["X", "Y"],
  ]);
  // The two-hop route through E beats the three-hop one through B and C.
  expect(shortestRoutes(graph, "A", "D")?.routes).toEqual([["A", "E", "D"]]);

  // Direction does not gate the walk: every edge above points one way.
  expect(shortestRoutes(graph, "D", "A")?.routes).toEqual([["D", "E", "A"]]);

  // A node reaches itself in zero hops, a stranger not at all.
  expect(shortestRoutes(graph, "A", "A")?.routes).toEqual([["A"]]);
  expect(shortestRoutes(graph, "A", "X")).toBeNull();
  expect(shortestRoutes(graph, "A", "nobody")).toBeNull();
});

test("shortestRoutes is unmoved by parallel edges", () => {
  const graph = graphOf([
    ["A", "B"],
    ["A", "B"],
    ["B", "A"],
    ["B", "C"],
  ]);
  expect(shortestRoutes(graph, "A", "C")?.routes).toEqual([["A", "B", "C"]]);
});

test("hopsColumn writes distances and leaves the unreachable blank", () => {
  const graph = graphOf(
    [
      ["A", "B"],
      ["B", "C"],
    ],
    ["lonely"],
  );
  const column = hopsColumn(graph, "A", "Hops from A");
  expect(column).not.toBeNull();
  const values = (column as NonNullable<typeof column>).values;
  expect(values.A).toBe(0);
  expect(values.B).toBe(1);
  expect(values.C).toBe(2);
  expect(values.lonely).toBeNull();
  expect(hopsColumn(graph, "nobody", "x")).toBeNull();
});

test("stability is 1 in the cores and lower on the node both sides can claim", () => {
  // Two triangles, and a bridge node tied equally to one corner of each: the
  // cores belong where they belong, the bridge can land either way.
  const edges: [string, string][] = [
    ...clique(["a1", "a2", "a3"]),
    ...clique(["b1", "b2", "b3"]),
    ["a1", "m"],
    ["m", "b1"],
  ];
  const g = graphOf(edges);
  const canonical = louvain(g);
  const stability = louvainStability(g, 1, canonical.communities);
  const byId = scoresById(g, stability);
  expect(byId.a1).toBe(1);
  expect(byId.a2).toBe(1);
  expect(byId.b1).toBe(1);
  expect(byId.b3).toBe(1);
  expect(byId.m).toBeLessThan(1);
});

test("stability is deterministic across invocations", () => {
  const edges: [string, string][] = [
    ...clique(["a1", "a2", "a3", "a4"]),
    ...clique(["b1", "b2", "b3", "b4"]),
    ["a1", "b1"],
  ];
  const g = graphOf(edges);
  const canonical = louvain(g).communities;
  const first = louvainStability(g, 1, canonical);
  const second = louvainStability(g, 1, canonical);
  expect([...first]).toEqual([...second]);
});

test("a permuted visit order still finds the same clean split", () => {
  const edges: [string, string][] = [
    ...clique(["a1", "a2", "a3", "a4"]),
    ...clique(["b1", "b2", "b3", "b4"]),
    ["a1", "b1"],
  ];
  const g = graphOf(edges);
  const n = g.ids.length;
  const reversed = Int32Array.from({ length: n }, (_, i) => n - 1 - i);
  const plain = louvain(g);
  const shuffled = louvain(g, 1, reversed);
  expect(shuffled.communityCount).toBe(plain.communityCount);
  // Same partition up to labels: nodes grouped together stay together.
  const key = (r: { communities: Int32Array }) =>
    g.ids.map((_, i) => r.communities[i] === r.communities[0]);
  expect(key(shuffled)).toEqual(key(plain));
});

test("shortestRoutes counts the equally short routes", () => {
  // Two two-hop routes from A to D, via B or via C.
  const g = graphOf([
    ["A", "B"],
    ["A", "C"],
    ["B", "D"],
    ["C", "D"],
  ]);
  const info = shortestRoutes(g, "A", "D");
  expect(info?.routes[0]).toHaveLength(3);
  expect(info?.count).toBe(2);
  // A single chain is the only route this short.
  expect(shortestRoutes(g, "A", "B")?.count).toBe(1);
});

test("a directed walk follows the arrows and can fail where undirected succeeds", () => {
  const g = graphOf([
    ["A", "B"],
    ["C", "B"],
    ["C", "D"],
  ]);
  // Undirected, A reaches D in three hops through B and C.
  expect(shortestRoutes(g, "A", "D")?.routes).toEqual([["A", "B", "C", "D"]]);
  // Along the arrows, B has no way out, so there is no route at all.
  expect(shortestRoutes(g, "A", "D", { directed: true })).toBeNull();

  const ring = graphOf([
    ["A", "B"],
    ["B", "C"],
    ["C", "A"],
  ]);
  // The arrows force the long way round.
  expect(shortestRoutes(ring, "A", "C", { directed: true })?.routes).toEqual([["A", "B", "C"]]);
  expect(shortestRoutes(ring, "A", "C")?.routes).toEqual([["A", "C"]]);
});

test("shortestRoutes lists the alternatives, capped and deterministic", () => {
  // Two two-hop routes from A to D, via B or via C, in adjacency order.
  const g = graphOf([
    ["A", "B"],
    ["A", "C"],
    ["B", "D"],
    ["C", "D"],
  ]);
  const info = shortestRoutes(g, "A", "D", { limit: 10 });
  expect(info?.count).toBe(2);
  expect(info?.routes).toEqual([
    ["A", "B", "D"],
    ["A", "C", "D"],
  ]);

  // The cap holds while the count stays honest.
  const capped = shortestRoutes(g, "A", "D", { limit: 1 });
  expect(capped?.routes).toHaveLength(1);
  expect(capped?.count).toBe(2);

  // Same call, same answer.
  expect(shortestRoutes(g, "A", "D", { limit: 10 })).toEqual(info);
});

test("the views are built once per graph and read the same either way", () => {
  const g = graphOf([
    ["A", "B"],
    ["B", "C"],
    ["C", "A"],
  ]);
  // A compute run asks several measures of one graph and most of them want the
  // same undirected view, so it is built once. Every consumer treats it as
  // read-only, which is what makes handing the same object back safe.
  expect(undirected(g)).toBe(undirected(g));
  expect(directed(g)).toBe(directed(g));

  // A different graph over the same ids is still its own view.
  const other = graphOf([["A", "B"]]);
  expect(undirected(other)).not.toBe(undirected(g));

  // The id lookup replaces what was a linear scan at every call.
  expect(indexOfId(g, "C")).toBe(2);
  expect(indexOfId(g, "nobody")).toBe(-1);
  expect(g.ids.map((id) => indexOfId(g, id))).toEqual([0, 1, 2]);
});
