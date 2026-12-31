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
import { METRIC_IDS, runMetrics, toMetricGraph, type MetricOptions } from "./index";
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
    return parseWorkspace(text, "x").workspace.computed?.map((run) => run.options);
  };
  const old = { weightColumn: "Amount", resolution: 1 };
  expect(runs([{ metrics: ["pagerank"], options }])).toEqual([options]);
  // No field is the mean, and so is a field that says something unknown.
  expect(runs([{ metrics: ["pagerank"], options: old }])).toEqual([old]);
  expect(runs([{ metrics: ["pagerank"], options: { ...old, weightMerge: "median" } }])).toEqual([
    old,
  ]);
});
