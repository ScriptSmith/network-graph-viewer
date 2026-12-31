/**
 * A document that says its edges have no direction. Which end of a row is the
 * source is then only the order it was written in, so nothing may depend on it.
 */
import { describe, expect, test } from "vitest";
import { DEFAULT_STYLE, type GraphDoc, type Row } from "../types";
import { applyComputedColumns, buildDoc, withDirection } from "./doc";
import { applyChain, type FilterSpec } from "./filter";
import { applyStyle, buildBaseGraph } from "./graph";
import { sameStructure } from "./graphIndex";
import { hierarchyLayout, nodeDepths } from "./layouts/static";
import { inferColumns } from "./parse";
import { projectBipartite } from "./project";
import { toScriptGraph } from "./script/payload";
import {
  DEFAULT_METRIC_OPTIONS,
  METRIC_IDS,
  networkMetrics,
  runMetrics,
  shortestRoutes,
  toMetricGraph,
} from "./metrics";

type Edge = [string, string, number?];

function docOf(edges: Edge[], undirected = true): GraphDoc {
  const rows: Row[] = edges.map(([Source, Target, w]) => ({ Source, Target, Weight: w ?? 1 }));
  const columns = inferColumns(rows, ["Source", "Target", "Weight"]);
  const doc = buildDoc("test", { name: "edges", columns, rows });
  return undirected ? { ...doc, undirected: true } : doc;
}

const graphOf = (edges: Edge[]) => buildBaseGraph(docOf(edges));

/** The same edges, with some of the rows written the other way round. */
const flipped = (edges: Edge[], every: number): Edge[] =>
  edges.map(([a, b, w], i) => (i % every === 0 ? [b, a, w] : [a, b, w]));

const TRIANGLE: Edge[] = [
  ["a", "b"],
  ["b", "c"],
  ["a", "c"],
];
const KITE: Edge[] = [
  ["a", "b", 2],
  ["a", "c", 1],
  ["b", "c", 4],
  ["c", "d", 3],
  ["d", "e", 1],
];

const step = (spec: FilterSpec & { invert?: boolean }, doc: GraphDoc) =>
  applyChain(doc, [{ id: "s", enabled: true, ...spec }], { showIsolated: false }).graph;

test("the setting is there or it is not, and setting it to what it is changes nothing", () => {
  const doc = docOf(TRIANGLE, false);
  const undirected = withDirection(doc, true);
  expect(undirected).toEqual({ ...doc, undirected: true });
  expect(withDirection(undirected, false)).toStrictEqual(doc);
  expect(withDirection(doc, undefined)).toBe(doc);
  expect(withDirection(undirected, true)).toBe(undirected);
});

describe("the graph", () => {
  test("a row and its reverse are one link, with both rows behind it", () => {
    const { links, rows } = graphOf([
      ["a", "b", 2],
      ["b", "a", 3],
    ]);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ source: "a", target: "b", curve: false });
    expect(links[0].rows).toEqual(rows);
  });

  test("their weights merge by the same rule as any other repeated rows", () => {
    const graph = graphOf([
      ["a", "b", 2],
      ["b", "a", 3],
    ]);
    const weightBy = (weightMerge: "sum" | "mean" | "max") => [
      ...toMetricGraph(graph, { weightColumn: "Weight", weightMerge }).weight,
    ];
    expect([weightBy("sum"), weightBy("mean"), weightBy("max")]).toEqual([[5], [2.5], [3]]);
  });

  test("a node's degree is how many links it has, whichever way it is asked for", () => {
    const { nodes } = graphOf([...TRIANGLE, ["b", "a"]]);
    for (const node of nodes)
      expect([node.inDegree, node.outDegree, node.degree]).toEqual([2, 2, 2]);
  });

  test("the setting is part of what makes two graphs alike", () => {
    expect(sameStructure(graphOf(TRIANGLE), buildBaseGraph(docOf(TRIANGLE, false)))).toBe(false);
    expect(sameStructure(graphOf(TRIANGLE), graphOf(TRIANGLE))).toBe(true);
  });

  test("styling keeps it", () => {
    const doc = docOf(TRIANGLE);
    expect(applyStyle(buildBaseGraph(doc), doc, DEFAULT_STYLE).undirected).toBe(true);
    const directed = docOf(TRIANGLE, false);
    expect(applyStyle(buildBaseGraph(directed), directed, DEFAULT_STYLE)).not.toHaveProperty(
      "undirected",
    );
  });

  test("an edge column colours the nodes at both ends of its rows", () => {
    const doc = docOf([["a", "b"]]);
    doc.edges.rows[0].Kind = "road";
    doc.edges.columns.push({ name: "Kind", type: "text" });
    const { nodes } = applyStyle(buildBaseGraph(doc), doc, {
      ...DEFAULT_STYLE,
      nodeColor: "column:Kind",
    });
    expect(nodes.map((n) => n.group)).toEqual(["road", "road"]);
  });
});

describe("the measures", () => {
  test("a triangle has every edge it can and ranks its corners alike", () => {
    const metric = toMetricGraph(graphOf(TRIANGLE));
    expect(networkMetrics(metric).density).toBe(1);
    const rank = runMetrics(metric, ["pagerank"]).nodeColumns[0].values;
    for (const id of ["a", "b", "c"]) expect(rank[id]).toBeCloseTo(1 / 3, 10);
  });

  test("no answer depends on which way round a row was written", () => {
    const answers = (edges: Edge[]) => {
      const doc = docOf(edges);
      const metric = toMetricGraph(buildBaseGraph(doc), { weightColumn: "Weight" });
      const result = runMetrics(metric, METRIC_IDS);
      const written = applyComputedColumns(doc, result);
      const byId = [...written.nodes.rows].sort((a, b) => String(a.Id).localeCompare(String(b.Id)));
      const cells = [byId, written.edges.rows].map((rows) =>
        rows.map(({ Source: _s, Target: _t, ...rest }) =>
          Object.fromEntries(
            Object.entries(rest).map(([k, v]) => [k, typeof v === "number" ? v.toFixed(9) : v]),
          ),
        ),
      );
      return { cells, figures: networkMetrics(metric) };
    };
    expect(answers(flipped(KITE, 2))).toEqual(answers(KITE));
  });

  test("an edge measure reaches every row of a pair, either way round", () => {
    const doc = docOf([...KITE, ["b", "a", 7]]);
    const result = runMetrics(toMetricGraph(buildBaseGraph(doc)), ["edges"]);
    const { rows } = applyComputedColumns(doc, result).edges;
    expect(rows.map((r) => r.Embeddedness)).toEqual([1, 1, 1, 0, 0, 1]);
  });

  test("an edge without a weight does not turn the rest back into arrows", () => {
    const doc = docOf(KITE);
    doc.edges.rows[4].Weight = null;
    const metric = toMetricGraph(buildBaseGraph(doc), { weightColumn: "Weight" });
    const rank = runMetrics(metric, ["pagerank"], DEFAULT_METRIC_OPTIONS).nodeColumns[0].values;
    const turned = docOf(flipped(KITE, 1));
    turned.edges.rows[4].Weight = null;
    const other = toMetricGraph(buildBaseGraph(turned), { weightColumn: "Weight" });
    const same = runMetrics(other, ["pagerank"], DEFAULT_METRIC_OPTIONS).nodeColumns[0].values;
    for (const id of Object.keys(rank)) expect(rank[id]).toBeCloseTo(same[id] as number, 10);
  });

  test("a route cannot be told to follow arrows that are not there", () => {
    const metric = toMetricGraph(graphOf([["b", "a"]]));
    expect(shortestRoutes(metric, "a", "b", { directed: true })?.routes[0]).toEqual(["a", "b"]);
  });
});

describe("the filters", () => {
  const ids = (graph: ReturnType<typeof step>) => graph.nodes.map((n) => n.id).sort();

  test("an ego network goes along every edge, whatever the step says", () => {
    const doc = docOf(KITE);
    for (const direction of ["any", "out", "in"] as const) {
      const graph = step({ kind: "ego", centers: ["c"], depth: 1, direction }, doc);
      expect(ids(graph)).toEqual(["a", "b", "c", "d"]);
    }
  });

  test("a step on the in or out-degree goes by the degree", () => {
    const doc = docOf(KITE);
    for (const mode of ["all", "in", "out"] as const) {
      expect(ids(step({ kind: "degree", mode, min: 2, max: null }, doc))).toEqual([
        "a",
        "b",
        "c",
        "d",
      ]);
    }
  });

  test("every edge is its own reverse, so keeping the reciprocated keeps them all", () => {
    for (const invert of [undefined, true]) {
      expect(step({ kind: "mutual", invert }, docOf(KITE)).links).toHaveLength(KITE.length);
    }
  });

  test("the backbone keeps every row of a pair or none of them", () => {
    const pairs: Edge[] = [
      ["hub", "a", 90],
      ["a", "hub", 90],
      ["hub", "b", 1],
      ["hub", "c", 1],
      ["hub", "d", 1],
      ["b", "c", 1],
      ["c", "d", 1],
    ];
    const graph = step(
      { kind: "backbone", alpha: 0.05, weightColumn: "Weight", weightMerge: "sum" },
      docOf(pairs),
    );
    expect(graph.rows.map((r) => [r.Source, r.Target])).toEqual([
      ["hub", "a"],
      ["a", "hub"],
    ]);
  });
});

test("a projection is undirected, whatever it was made from", () => {
  const recipes = docOf(
    [
      ["soup", "onion"],
      ["stew", "onion"],
      ["pie", "onion"],
    ],
    false,
  );
  const { doc } = projectBipartite(recipes, "source");
  expect(doc.undirected).toBe(true);
  expect(networkMetrics(toMetricGraph(buildBaseGraph(doc))).density).toBe(1);
});

test("a script is told", () => {
  const directed = docOf(TRIANGLE, false);
  expect(toScriptGraph(buildBaseGraph(directed), directed).directed).toBe(true);
  const doc = docOf([...TRIANGLE, ["b", "a"]]);
  const graph = toScriptGraph(buildBaseGraph(doc), doc);
  expect(graph.directed).toBe(false);
  expect(graph.neighbors.a).toEqual(["b", "c"]);
});

test("the layered layouts start from the best connected node of each island", () => {
  const star: Edge[] = [
    ["a", "hub"],
    ["hub", "b"],
    ["c", "hub"],
    ["x", "y"],
  ];
  const depths = nodeDepths(graphOf(star));
  expect(Object.fromEntries(depths)).toEqual({ hub: 0, a: 1, b: 1, c: 1, x: 0, y: 1 });
  expect(hierarchyLayout(graphOf(flipped(star, 2))).get("hub")).toEqual(
    hierarchyLayout(graphOf(star)).get("hub"),
  );
});
