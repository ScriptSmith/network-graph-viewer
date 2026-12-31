/**
 * What an edge weighs: several rows from one node to the same other come to one
 * number, and an edge with no usable number stays out of the weighted measures.
 */
import { expect, test } from "vitest";
import { DEFAULT_STYLE, type CellValue, type GraphDoc } from "../../types";
import { buildDoc, presentWeights } from "../doc";
import { edgeKey } from "../cells";
import { applyChain, defaultStep, isFilterStep, type FilterStep } from "../filter";
import { buildBaseGraph } from "../graph";
import { parseWorkspace, writeWorkspace } from "../io/ngv";
import {
  METRIC_IDS,
  runMetrics,
  SAMPLE_LIMIT,
  toMetricGraph,
  type ComputedRecipe,
  type MetricOptions,
} from "./index";
import { undirected, weighted } from "./model";

function docOf(edges: [string, string, CellValue][]): GraphDoc {
  const table = {
    name: "Edges",
    columns: [
      { name: "From", type: "text" as const },
      { name: "To", type: "text" as const },
      { name: "Amount", type: "number" as const },
    ],
    rows: edges.map(([From, To, Amount]) => ({ From, To, Amount })),
  };
  return buildDoc("payments", table, {
    mapping: { source: "From", target: "To", attrs: ["Amount"] },
  });
}

const weightsOf = (
  edges: [string, string, CellValue][],
  weightMerge?: MetricOptions["weightMerge"],
) => [
  ...toMetricGraph(buildBaseGraph(docOf(edges)), { weightColumn: "Amount", weightMerge }).weight,
];

test("rows from one node to the same other add up, average or take the largest", () => {
  const rows: [string, string, CellValue][] = [
    ["a", "b", 5],
    ["a", "b", "3"],
    ["a", "b", null],
    ["b", "a", 1],
  ];
  expect(weightsOf(rows, "sum")).toEqual([8, 1]);
  expect(weightsOf(rows, "max")).toEqual([5, 1]);
  expect(weightsOf(rows, "mean")).toEqual([4, 1]);
  // Naming no choice is what everything saved before there was one does.
  expect(weightsOf(rows)).toEqual([4, 1]);
});

test("measures that ignore direction add the two directions whatever the choice", () => {
  const pair = docOf([
    ["a", "b", 10],
    ["b", "a", 2],
  ]);
  for (const weightMerge of ["sum", "mean", "max"] as const) {
    const graph = toMetricGraph(buildBaseGraph(pair), { weightColumn: "Amount", weightMerge });
    expect(undirected(graph).weights).toEqual([[12], [12]]);
  }
});

test("a missing or negative weight is no weight, and zero is one", () => {
  expect(
    weightsOf(
      [
        ["a", "b", null],
        ["a", "c", ""],
        ["a", "d", -2],
        ["a", "e", 0],
        ["a", "f", "Infinity"],
      ],
      "sum",
    ),
  ).toEqual([NaN, NaN, NaN, 0, NaN]);
});

const PATCHY: [string, string, CellValue][] = [
  ["a", "b", 0.9],
  ["b", "c", 0.2],
  ["c", "a", 0.4],
  ["c", "d", null],
  ["d", "e", 0.7],
  ["e", "a", -0.5],
  ["b", "e", 0.1],
  ["e", "b", null],
];
const options: MetricOptions = { weightColumn: "Amount", weightMerge: "sum", resolution: 1 };

test("an edge with no usable weight is left out of the weighted measures only", () => {
  const run = (doc: GraphDoc, weightColumn: string | null) => {
    const base = buildBaseGraph(doc);
    const result = runMetrics(
      toMetricGraph(base, { ...options, weightColumn }),
      METRIC_IDS,
      options,
    );
    return {
      summary: result.summary,
      columns: new Map(
        [...result.nodeColumns, ...result.edgeColumns].map((c) => [c.name, { ...c.values }]),
      ),
    };
  };
  const patchy = run(docOf(PATCHY), "Amount");
  const whole = run(docOf(PATCHY), null);
  const usable = run(docOf(PATCHY.filter(([, , w]) => typeof w === "number" && w >= 0)), "Amount");

  expect(patchy.summary.edgesLeftOut).toBe(3);
  expect(whole.summary.edgesLeftOut).toBeUndefined();
  expect(usable.summary.edgesLeftOut).toBeUndefined();

  const weightedColumns = [
    "PageRank",
    "Hub",
    "Authority",
    "Modularity class",
    "Leiden community",
    "Constraint",
    "Effective size",
  ];
  for (const name of weightedColumns)
    expect(patchy.columns.get(name)).toEqual(usable.columns.get(name));

  const alpha = patchy.columns.get("Disparity alpha") ?? {};
  expect(alpha).toEqual({
    ...usable.columns.get("Disparity alpha"),
    [edgeKey("c", "d")]: null,
    [edgeKey("e", "a")]: null,
    [edgeKey("e", "b")]: null,
  });

  for (const [name, values] of whole.columns) {
    if (weightedColumns.includes(name) || name === "Disparity alpha") continue;
    expect([name, patchy.columns.get(name)]).toEqual([name, values]);
  }
});

test("a node whose edges all lack a weight is still scored", () => {
  const base = buildBaseGraph(
    docOf([
      ["a", "b", 1],
      ["b", "c", null],
    ]),
  );
  const graph = toMetricGraph(base, options);
  expect(weighted(graph).ids).toEqual(["a", "b", "c"]);
  const { nodeColumns } = runMetrics(graph, ["pagerank"], options);
  expect(nodeColumns[0].values.c).toBeGreaterThan(0);
});

/** A path measure of a document's nodes, in the order they are first named. */
function byPath(
  doc: GraphDoc,
  metric: "betweenness" | "closeness",
  chosen: Partial<MetricOptions>,
): number[] {
  const all: MetricOptions = { ...options, ...chosen };
  const graph = toMetricGraph(buildBaseGraph(doc), all);
  const { values } = runMetrics(graph, [metric], all).nodeColumns[0];
  return graph.ids.map((id) => values[id] as number);
}

/** How long the one edge between a and b is taken to be. */
const lengthOf = (rows: [string, string, CellValue][], chosen: Partial<MetricOptions>) =>
  1 / byPath(docOf(rows), "closeness", chosen)[0];

test("repeated rows and the two directions add up as strengths, never as lengths", () => {
  const rows: [string, string, CellValue][] = [
    ["a", "b", 4],
    ["a", "b", 6],
    ["b", "a", 5],
  ];
  expect(lengthOf(rows, { weightMeans: "closer" })).toBeCloseTo(1 / 15, 12);
  expect(lengthOf(rows, { weightMeans: "closer", weightMerge: "max" })).toBeCloseTo(1 / 11, 12);
  expect(lengthOf(rows, { weightMeans: "further" })).toBeCloseTo(4, 12);
  // An average or the largest is what was asked for, and can be a length.
  expect(lengthOf(rows, { weightMeans: "further", weightMerge: "max" })).toBeCloseTo(5, 12);
  const oneWay = rows.slice(0, 2);
  expect(lengthOf(oneWay, { weightMeans: "further", weightMerge: "mean" })).toBeCloseTo(5, 12);
  expect(lengthOf(oneWay, { weightMeans: "further", weightMerge: "max" })).toBeCloseTo(6, 12);

  // One row of three has no number, and one is below zero.
  rows.push(["a", "b", null], ["b", "a", -1]);
  expect(lengthOf(rows, { weightMeans: "further" })).toBeCloseTo(4, 12);
  const undirectedDoc = { ...docOf(rows), undirected: true as const };
  expect(1 / byPath(undirectedDoc, "closeness", { weightMeans: "further" })[0]).toBeCloseTo(4, 12);
});

test("a weight of zero is no connection where larger is closer, and no distance otherwise", () => {
  const doc = docOf([
    ["a", "b", 0],
    ["b", "c", 2],
  ]);
  // Apart from b by an edge that carries nothing, a reaches no one.
  expect(byPath(doc, "closeness", { weightMeans: "closer" })).toEqual([0, 1, 1]);
  // In one place with b, it is as far from c as b is.
  expect(byPath(doc, "closeness", { weightMeans: "further" })).toEqual([1, 1, 0.5]);

  // Closeness takes b into account as a node that a reaches, and harmonic
  // closeness doesn't. Neither has anything to say of two in one place alone.
  const apart: MetricOptions = { ...options, weightMeans: "further" };
  const three = docOf([
    ["a", "b", 0],
    ["b", "c", 2],
    ["p", "q", 0],
  ]);
  const { nodeColumns } = runMetrics(toMetricGraph(buildBaseGraph(three), apart), ["closeness"]);
  expect(nodeColumns.map((c) => Object.values(c.values))).toEqual([
    [1 / 2, 1 / 2, 1 / 4, 0, 0],
    [1 / 8, 1 / 8, 1 / 4, 0, 0],
  ]);

  // Two in one place, with everything else at a distance: both are on the way,
  // and neither detour between them makes a route longer.
  const loop = docOf([
    ["start", "a", 1],
    ["a", "b", 0],
    ["b", "c", 0],
    ["c", "a", 0],
    ["c", "end", 1],
  ]);
  const scores = byPath(loop, "betweenness", { weightMeans: "further" });
  // start, a, b, c, end: b is on no route, as when the zeros are only small.
  expect(scores).toEqual([0, 1 / 2, 0, 1 / 2, 0]);
  const small = docOf(loop.edges.rows.map((r) => [r.From, r.To, r.Amount || 0.001]) as never);
  expect(byPath(small, "betweenness", { weightMeans: "further" })).toEqual(scores);
});

test("routes that are equally long share, although adding them up rounds differently", () => {
  expect(0.1 + 0.2).not.toBe(0.3);
  const doc = docOf([
    ["a", "x", 0.1],
    ["x", "b", 0.2],
    ["a", "y", 0.15],
    ["y", "b", 0.15],
  ]);
  const scores = byPath(doc, "betweenness", { weightMeans: "further" });
  expect(scores[1]).toBeCloseTo(1 / 6, 12);
  expect(scores[3]).toBeCloseTo(1 / 6, 12);
  // A route that is longer by any amount in the data has no part.
  doc.edges.rows[3].Amount = 0.150001;
  const longer = byPath({ ...doc }, "betweenness", { weightMeans: "further" });
  expect([longer[1], longer[3]]).toEqual([1 / 3, 0]);
});

test("nor does rounding change the routes between nodes in one place", () => {
  let seed = 5;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 200; round++) {
    const tenths: [string, string, number][] = [];
    for (let a = 1; a < 12; a++) {
      for (let b = 0; b < a; b++) {
        if (random() > 0.3) continue;
        tenths.push([`${a}`, `${b}`, random() < 0.2 ? 0 : Math.ceil(random() * 9)]);
      }
    }
    const by = (scale: number) =>
      byPath(docOf(tenths.map(([a, b, w]) => [a, b, w / scale])), "betweenness", {
        weightMeans: "further",
      });
    // Whole numbers add up exactly.
    by(10).forEach((score, i) => expect(score).toBeCloseTo(by(1)[i], 10));
  }
});

test("a weight of 1 everywhere gives what counting steps does, sampled or not", () => {
  for (const n of [SAMPLE_LIMIT / 4, SAMPLE_LIMIT * 2 + 7]) {
    const rows: [string, string, CellValue][] = [];
    for (let i = 1; i < n; i++) {
      rows.push([`n${i}`, `n${(i * 7919) % i}`, 1], [`n${i}`, `n${Math.floor(i / 3)}`, 1]);
    }
    const doc = docOf(rows);
    for (const metric of ["betweenness", "closeness"] as const) {
      const steps = byPath(doc, metric, {});
      // The two directions of a pair would weigh 2, so only the longer reading.
      const weighed = byPath(doc, metric, { weightMeans: "further", weightMerge: "mean" });
      for (let i = 0; i < n; i++) expect(weighed[i]).toBeCloseTo(steps[i], 12);
    }
  }
});

test("path measures count the edges left out once they go by weight", () => {
  const all: MetricOptions = { ...options, weightMeans: "further" };
  const graph = toMetricGraph(buildBaseGraph(docOf(PATCHY)), all);
  expect(runMetrics(graph, ["closeness"], all).summary.edgesLeftOut).toBe(3);
  expect(runMetrics(graph, ["degree"], all).summary.edgesLeftOut).toBeUndefined();
  // A run whose weight column has gone has weights of 1, which are steps.
  const gone = toMetricGraph(buildBaseGraph(docOf(PATCHY)), { ...all, weightColumn: null });
  expect(runMetrics(gone, ["closeness"], all)).toEqual(runMetrics(gone, ["closeness"]));
  expect(gone).toEqual(toMetricGraph(buildBaseGraph(docOf(PATCHY))));
});

test("the count is not raised by measures that ignore the weight", () => {
  const graph = toMetricGraph(buildBaseGraph(docOf(PATCHY)), options);
  expect(runMetrics(graph, ["degree", "closeness"], options).summary.edgesLeftOut).toBeUndefined();
});

test("the backbone drops an edge with no usable weight, and adds rows up in a new step", () => {
  const doc = docOf([
    ["a", "b", null],
    ["x", "y", 2],
    ["hub", "p", 6],
    ["hub", "p", 6],
    ["hub", "q", 6],
    ["hub", "r", 6],
  ]);
  const kept = (step: FilterStep) =>
    applyChain(doc, [step], { showIsolated: false }).graph.links.map((l) => l.target);

  const fresh = defaultStep("backbone", doc);
  expect(fresh).toMatchObject({ weightColumn: "Amount", weightMerge: "sum" });
  // Half the hub's strength against a quarter each: 0.5 squared is under 0.3.
  expect(kept(fresh)).toEqual(["y", "p"]);

  // A step saved before there was a choice still averages, so all three tie.
  const saved: FilterStep = {
    id: "s",
    enabled: true,
    kind: "backbone",
    alpha: 0.3,
    weightColumn: "Amount",
  };
  expect(isFilterStep(saved)).toBe(true);
  expect(kept(saved)).toEqual(["y"]);
  expect(isFilterStep({ ...saved, weightMerge: "max" })).toBe(true);
  expect(isFilterStep({ ...saved, weightMerge: "median" })).toBe(false);
});

test("a weight column the edges do not have is no weight column", () => {
  const doc = docOf(PATCHY);
  const gone = { weightColumn: "Gone", weightMerge: "sum" } as const;
  expect(presentWeights(doc, gone).weightColumn).toBeNull();
  expect(presentWeights(doc, options)).toBe(options);

  const step: FilterStep = { id: "s", enabled: true, kind: "backbone", alpha: 0.6, ...gone };
  const kept = (s: FilterStep) => applyChain(doc, [s], { showIsolated: false }).graph.links.length;
  expect(kept(step)).toBe(kept({ ...step, weightColumn: null }));
  expect(kept(step)).toBeGreaterThan(0);
});

test("a saved run keeps the rule it was made with", () => {
  const doc = docOf(PATCHY);
  const runs = (computed: unknown) => {
    const text = writeWorkspace({
      doc,
      graph: null,
      style: DEFAULT_STYLE,
      chain: [],
      layout: "force",
      layoutParams: {},
      showIsolated: false,
      preventOverlap: false,
      computed: computed as never,
    });
    const { computed: read } = parseWorkspace(text, "x").workspace;
    return (read as ComputedRecipe[] | undefined)?.map((run) => run.options);
  };
  const old = { weightColumn: "Amount", resolution: 1 };
  expect(runs([{ metrics: ["pagerank"], options }])).toEqual([options]);
  const byLength = { ...options, weightMeans: "closer" };
  expect(runs([{ metrics: ["closeness"], options: byLength }])).toEqual([byLength]);
  // Without the choice paths count steps, and an unknown one is no choice.
  const unknown = { ...options, weightMeans: "similar" };
  expect(runs([{ metrics: ["closeness"], options: unknown }])).toEqual([options]);
  // No field is the mean, and so is a field that says something unknown.
  expect(runs([{ metrics: ["pagerank"], options: old }])).toEqual([old]);
  expect(runs([{ metrics: ["pagerank"], options: { ...old, weightMerge: "median" } }])).toEqual([
    old,
  ]);
});
