import { expect, test } from "vitest";
import type { Column, GraphDoc, Row } from "../types";
import { applyComputedColumns, buildDoc, withDirection } from "./doc";
import type { FilterSpec } from "./filter";
import { buildBaseGraph } from "./graph";
import {
  distanceMethod,
  filterWords,
  methodSentences,
  methodsInFile,
  methodsSummary,
  metricMethod,
  scriptMethod,
  validMethod,
  type Method,
} from "./methods";
import {
  DEFAULT_METRIC_OPTIONS,
  METRICS,
  METRIC_IDS,
  runMetrics,
  toMetricGraph,
  type MetricOptions,
} from "./metrics";

const text = (name: string) => ({ name, type: "text" as const });
const table = (rows: Row[]) => ({
  name: "Edges",
  columns: [text("From"), text("To"), { name: "Amount", type: "number" as const }, text("Date")],
  rows,
});
const docOf = (rows: Row[]) =>
  buildDoc("payments", table(rows), { mapping: { source: "From", target: "To", attrs: [] } });

const DOC = docOf([
  { From: "a", To: "b", Amount: 2, Date: "2020-01-01" },
  { From: "b", To: "c", Amount: null, Date: "2020-03-01" },
  { From: "c", To: "a", Amount: 4, Date: "2021-06-01" },
]);

const SEEN = { nodes: 3, edges: 1, filters: [] };

/** Every column that every measure writes on a graph. */
function measured(doc: GraphDoc, options: MetricOptions = DEFAULT_METRIC_OPTIONS): Column[] {
  const graph = buildBaseGraph(doc);
  const result = runMetrics(toMetricGraph(graph, options), METRIC_IDS, options);
  const subject = {
    nodes: graph.nodes.length,
    edges: graph.links.length,
    undirected: graph.undirected,
    filters: [],
  };
  const next = applyComputedColumns(doc, result, undefined, (own) =>
    metricMethod(own, options, result.summary, subject),
  );
  return [...next.nodes.columns, ...next.edges.columns].filter((c) => c.computed);
}

const saying = (columns: Column[], name: string) =>
  methodSentences(columns.find((c) => c.name === name)!);

test("every column of every measure has its measure and what that means", () => {
  const columns = measured(DOC, { ...DEFAULT_METRIC_OPTIONS, louvainStability: true });
  expect(columns.length).toBeGreaterThan(METRICS.length);
  for (const { name, method } of columns) {
    expect(METRIC_IDS).toContain(method?.by === "metric" && method.metric);
    const [what, meaning] = saying(columns, name);
    expect(what).toContain(`"${name}"`);
    expect(meaning.length).toBeGreaterThan(20);
  }
});

test("a measure is told with its weight, its settings and the graph it saw", () => {
  const weighted = { ...DEFAULT_METRIC_OPTIONS, weightColumn: "Amount", louvainStability: true };
  const columns = measured(DOC, weighted);
  expect(saying(columns, "Hub")).toEqual([
    '"Hub", from the measure "HITS hub and authority".',
    "Hubs point at good authorities; authorities are pointed at by good hubs.",
    'Edges were weighted by "Amount", and the weights of repeated rows were added up.',
    "1 edge without a usable weight was left out.",
    "The graph had 3 nodes and 3 edges.",
    "The edges had a direction, which the measure goes by.",
    "No filters were in force.",
  ]);
  expect(saying(columns, "PageRank")).toContain("The damping factor was 0.85.");
  expect(saying(columns, "Modularity stability")).toEqual(
    expect.arrayContaining([
      '"Modularity stability", from the measure "Modularity class".',
      "The settings were resolution 1 and extra runs 8.",
    ]),
  );
  expect(saying(columns, "Betweenness")).toEqual([
    'The measure "Betweenness".',
    "How often a node sits on the shortest path between two others.",
    "The length of a path was the number of its edges, whatever their weights.",
    "The graph had 3 nodes and 3 edges.",
    "The edges had a direction, but were taken as running both ways.",
    "No filters were in force.",
  ]);

  const plain = measured(withDirection(DOC, true));
  expect(saying(plain, "PageRank")).toContain("Every edge counted as 1.");
  expect(saying(plain, "PageRank")).toContain("The edges had no direction.");
  const averaged = measured(DOC, { ...weighted, weightMerge: undefined });
  expect(saying(averaged, "PageRank").join(" ")).toContain("were averaged.");
});

test("which measures went by the weight, and how, is said as the measures have it", () => {
  const weighted = { ...DEFAULT_METRIC_OPTIONS, weightColumn: "Amount", louvainStability: true };
  const byWeight = (options: MetricOptions) =>
    measured(DOC, options)
      .filter(({ method }) => method?.by === "metric" && method.weight !== undefined)
      .map(({ name }) => name);
  const always = byWeight(weighted);
  expect(always).toEqual([
    "PageRank",
    "Hub",
    "Authority",
    "Modularity class",
    "Modularity stability",
    "Leiden community",
    "Constraint",
    "Effective size",
    "Disparity alpha",
  ]);
  const paths = ["Betweenness", "Closeness", "Harmonic closeness"];
  for (const weightMeans of ["closer", "further"] as const) {
    expect(byWeight({ ...weighted, weightMeans }).toSorted()).toEqual(
      [...always, ...paths].toSorted(),
    );
    // Without a weight there is nothing for it to say.
    const steps = measured(DOC, { ...weighted, weightColumn: null, weightMeans });
    expect(steps).toEqual(measured(DOC, { ...weighted, weightColumn: null }));
  }

  const closer = measured(DOC, { ...weighted, weightMeans: "closer" });
  expect(saying(closer, "Betweenness")).toEqual([
    'The measure "Betweenness".',
    "How often a node sits on the shortest path between two others.",
    'Edges were weighted by "Amount", and the weights of repeated rows were added up.',
    "The length of an edge was 1 divided by its weight, and one with a weight of 0 was left out.",
    "1 edge without a usable weight was left out.",
    "The graph had 3 nodes and 3 edges.",
    "The edges had a direction, but were taken as running both ways, and the weights of two that ran opposite ways were added up.",
    "No filters were in force.",
  ]);
  const further = measured(DOC, { ...weighted, weightMeans: "further" });
  expect(saying(further, "Closeness")).toEqual([
    'The measure "Closeness".',
    "How near a node is to all others, by shortest paths.",
    'Edges were weighted by "Amount", and the smallest weight of repeated rows was taken.',
    "The length of an edge was its weight.",
    "1 edge without a usable weight was left out.",
    "The graph had 3 nodes and 3 edges.",
    "The edges had a direction, but were taken as running both ways, and the shorter of two that ran opposite ways was taken.",
    "No filters were in force.",
  ]);
  // The others take the sum all the same.
  expect(saying(further, "Constraint").join(" ")).toContain("were added up.");
  const largest = { ...weighted, weightMeans: "further", weightMerge: "max" } as const;
  expect(saying(measured(DOC, largest), "Closeness").join(" ")).toContain(
    "the largest weight of repeated rows was taken.",
  );
  const plain = measured(withDirection(DOC, true), { ...weighted, weightMeans: "closer" });
  expect(saying(plain, "Betweenness")).toContain("The edges had no direction.");

  const resolution = { ...weighted, resolution: 1.4 };
  for (const name of ["Modularity class", "Leiden community"]) {
    expect(saying(measured(DOC, resolution), name)).toContain("The resolution was 1.4.");
  }
});

test("an estimate and an unsettled answer are told as what they are", () => {
  const ring = Array.from({ length: 601 }, (_, i) => ({ From: `n${i}`, To: `n${(i + 1) % 601}` }));
  const large = measured(docOf(ring as unknown as Row[]));
  const estimate = "The values are an estimate, worked out from 600 nodes.";
  expect(saying(large, "Betweenness")).toContain(estimate);
  expect(saying(large, "Closeness")).toContain(estimate);
  expect(saying(large, "Harmonic closeness")).not.toContain(estimate);
  expect(saying(large, "Degree")).not.toContain(estimate);

  const method = metricMethod("Hub", DEFAULT_METRIC_OPTIONS, { unsettled: ["Hub"] }, SEEN);
  expect(methodSentences({ ...text("Hub"), method })).toContain(
    "The working was stopped before it settled, so the values may be off.",
  );
});

test("a script and a distance say what they are, and an old column that nobody knows", () => {
  const script = { ...text("Mine"), computed: true, method: scriptMethod("return {}", SEEN) };
  expect(methodSentences(script)[0]).toBe("Worked out by a script.");
  expect(methodSentences(script)).toContain("The edges had a direction.");
  const hops = { ...text("Hops"), computed: true, method: distanceMethod("a", SEEN) };
  expect(methodSentences(hops)[0]).toBe(
    'The fewest steps from "a" to each node. Nodes that can\'t be reached are blank.',
  );

  const old = { ...text("Degree"), computed: true };
  expect(methodSentences(old)).toEqual(["How this column was made isn't known."]);
  const nodes = { ...DOC.nodes, columns: [...DOC.nodes.columns, script, hops, old] };
  const parts = methodsSummary({ ...DOC, nodes }).split("\n\n");
  expect(parts[0]).toMatch(/^How the computed columns of "payments" were made/);
  expect(parts[1]).toMatch(/^Mine \(node column\)\. Worked out by a script\./);
  expect(parts[2]).toBe("return {}");
  expect(parts.slice(3).map((p) => p.split(" ")[0])).toEqual(["Hops", "Degree"]);
  expect(methodsSummary(DOC)).toBe("");
});

test("a file that goes to others names nothing that isn't in it", () => {
  const subject = { ...SEEN, filters: ['edges where "Town" is "Ghent"', "nodes in the 2-core"] };
  const options = { ...DEFAULT_METRIC_OPTIONS, weightColumn: "Amount" };
  const made = (name: string, method: Method): Column => ({
    ...text(name),
    computed: true,
    method,
  });
  const columns = [
    made("Mine", scriptMethod("// Ghent", subject)),
    made("Hops", distanceMethod("Ghent", subject)),
    made("PageRank", metricMethod("PageRank", options, {}, { ...SEEN, filters: ["edges"] })),
    made("Hub", metricMethod("Hub", { ...options, weightColumn: "Ghent" }, {}, SEEN)),
  ];
  const doc = { ...DOC, nodes: { ...DOC.nodes, columns: [...DOC.nodes.columns, ...columns] } };
  const said = methodsInFile(doc);
  expect(said).not.toContain("Ghent");
  expect(said).not.toContain("Town");
  const [, script, hops, rank, hub] = said.split("\n\n");
  expect(script).toBe(
    "Mine (node column). Worked out by a script. The graph had 3 nodes and 1 edge. The edges had a direction. 2 filters were in force.",
  );
  expect(hops).toContain("The fewest steps from one node to each node.");
  expect(rank).toContain('Edges were weighted by "Amount", and');
  expect(rank).toContain("1 filter was in force.");
  expect(hub).toContain(
    "Edges were weighted by a column that had another name then or is no longer there, and",
  );
  expect(hub).toContain("No filters were in force.");
  expect(methodsInFile(DOC)).toBe("");
});

test("a filter is told by what it keeps", () => {
  const words = (step: FilterSpec, extra = {}, doc = DOC) =>
    filterWords(doc, [{ id: "s", enabled: true, ...step, ...extra }], {
      showIsolated: true,
      nodes: 3,
    });
  const column = (op: Extract<FilterSpec, { kind: "column" }>["op"]): FilterSpec => ({
    kind: "column",
    table: "edges",
    column: "From",
    op,
  });
  const ego: Extract<FilterSpec, { kind: "ego" }> = {
    kind: "ego",
    centers: ["a"],
    depth: 2,
    direction: "out",
  };
  const amount = { weightColumn: "Amount", weightMerge: "max" as const };
  const letters = [..."abcdefgh"];
  const cases: [FilterSpec, string][] = [
    [column({ kind: "values", selected: ["a"] }), 'edges where "From" is "a"'],
    [column({ kind: "values", selected: ["a", ""] }), 'edges where "From" is one of "a" and blank'],
    [
      column({ kind: "values", excluded: letters }),
      'edges where "From" is none of "a", "b", "c", "d", "e" and 3 others',
    ],
    [column({ kind: "range", min: 1, max: null }), 'edges where "From" is at least 1'],
    [column({ kind: "range", min: null, max: null }), 'edges where "From" is a number'],
    [{ kind: "degree", mode: "all", min: 1, max: null }, "nodes with at least 1 connection"],
    [{ kind: "degree", mode: "in", min: 1, max: 3 }, "nodes with between 1 and 3 incoming edges"],
    [{ kind: "degree", mode: "all", min: 1, max: 1 }, "nodes with exactly 1 connection"],
    [column({ kind: "range", min: 0, max: 0 }), 'edges where "From" is exactly 0'],
    [{ kind: "kcore", k: 2 }, "nodes in the 2-core"],
    [{ kind: "component", count: 1 }, "nodes in the largest connected component"],
    [{ ...ego }, 'nodes within 2 steps of "a", going the way the edges point'],
    [{ ...ego, depth: 0 }, 'nodes that are "a"'],
    [
      { ...ego, direction: "any", where: { column: "From", values: ["b"] }, walkedOnly: true },
      'nodes within 2 steps of "a", along edges where "From" is "b", with only the edges walked',
    ],
    [{ kind: "mutual" }, "edges that have one running back"],
    [
      { kind: "backbone", alpha: 0.05, ...amount },
      'edges in the disparity backbone at an alpha of 0.05, weighted by "Amount" (the largest weight of repeated rows was taken)',
    ],
    [
      { kind: "backbone", alpha: 0.05, ...amount, weightColumn: "Gone" },
      "edges in the disparity backbone at an alpha of 0.05, with every edge counting as 1",
    ],
    [
      {
        kind: "timewindow",
        table: "edges",
        column: "Date",
        min: Date.UTC(2020, 1, 1),
        max: Date.UTC(2020, 11, 31, 12, 30),
      },
      'edges where "Date" is between 2020-02-01 and 2020-12-31 12:30',
    ],
  ];
  const from = { ...DOC, mapping: { ...DOC.mapping, source: "Date" } };
  expect(words(cases.at(-1)![0], {}, from)).toEqual([cases.at(-1)![1]]);
  for (const [step, said] of cases) {
    expect(words(step)).toEqual([said]);
    expect(words(step, { invert: true })[0]).toMatch(/^everything except /);
    expect(words(step, { enabled: false })).toEqual([]);
  }

  // These keep everything, and there is nothing to say of them.
  expect(words(column({ kind: "values", excluded: [] }))).toEqual([]);
  expect(words({ kind: "degree", mode: "all", min: null, max: null })).toEqual([]);
  expect(words({ kind: "mutual" }, {}, withDirection(DOC, true))).toEqual([]);

  const three = cases.filter(([step]) => step.kind === "degree" || step.kind === "kcore");
  const chain = three.map(([step], i) => ({ id: `${i}`, enabled: true, ...step }));
  const filters = filterWords(DOC, chain, { showIsolated: false, nodes: 2 });
  const method = metricMethod("Degree", DEFAULT_METRIC_OPTIONS, {}, { ...SEEN, filters });
  expect(methodSentences({ ...text("Degree"), method })).toContain(
    "The filters in force kept nodes with at least 1 connection; then nodes with between 1 and 3 incoming edges; then nodes with exactly 1 connection; then nodes in the 2-core; then nodes with an edge.",
  );
});

test("a method out of a file is read whole or not at all", () => {
  const options = { ...DEFAULT_METRIC_OPTIONS, weightColumn: "Amount" };
  const good: Method[] = [
    metricMethod("PageRank", options, { edgesLeftOut: 2 }, { ...SEEN, filters: ["edges"] }),
    metricMethod("PageRank", DEFAULT_METRIC_OPTIONS, { unsettled: ["PageRank"] }, SEEN),
    metricMethod("Betweenness", options, { estimated: ["Betweenness"] }, SEEN),
    { ...scriptMethod("return {}", { ...SEEN, whole: true }), edited: true },
    distanceMethod("a", { ...SEEN, undirected: true }),
  ];
  for (const method of good) {
    expect(validMethod(JSON.parse(JSON.stringify(method)))).toEqual(method);
  }

  const [first] = good;
  const bad: unknown[] = [
    null,
    "betweenness",
    [],
    {},
    { ...first, by: "magic" },
    { ...first, own: 3 },
    { ...first, nodes: "3" },
    { ...first, edges: -1 },
    { ...first, direction: "up" },
    { ...first, filters: "none" },
    { ...first, filters: [{}] },
    { ...first, weight: "Amount" },
    { ...first, weight: { column: "Amount", merge: "median" } },
    { ...first, leftOut: "some" },
    { ...first, settings: [["damping factor"]] },
    { ...first, settings: [["damping factor", { toString: "x" }]] },
    { ...first, unsettled: "yes" },
    { ...first, whole: "yes" },
    { ...first, edited: 1 },
    { ...good[3], code: null },
    { ...good[4], from: ["a"] },
  ];
  for (const method of bad) expect(validMethod(method)).toBeNull();
  // Nothing comes along that isn't part of one.
  expect(validMethod({ ...first, html: "<b>" })).toEqual(first);
});

test("a measure of another version is told by its name", () => {
  const method = { ...metricMethod("Degree", DEFAULT_METRIC_OPTIONS, {}, SEEN) } as Method;
  Object.assign(method, { metric: "constructor", own: "toString" });
  expect(methodSentences({ ...text("x"), method })[0]).toBe('The measure "toString".');
});
