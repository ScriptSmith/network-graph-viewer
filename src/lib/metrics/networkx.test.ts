/**
 * Every measure held to networkx, on small graphs of different shapes.
 *
 * The answers are written by `python/tests/fixtures/metrics.py` and committed,
 * so nothing here needs Python. They are compared through `runMetrics`, which
 * is what fills the columns a reader sees.
 */
import { describe, expect, test } from "vitest";
import text from "../../../python/tests/fixtures/metrics.json?raw";
import type { BaseGraph } from "../../types";
import { edgeKey } from "../cells";
import { buildDoc, withDirection } from "../doc";
import { buildBaseGraph } from "../graph";
import { louvain, modularity } from "./community";
import { DEFAULT_METRIC_OPTIONS, METRIC_IDS, runMetrics, type WeightMeaning } from "./index";
import { leiden } from "./leiden";
import { likeness } from "./mixing";
import type { MetricGraph } from "./model";
import { networkMetrics } from "./structure";

interface Reference {
  name: string;
  undirected: boolean;
  nodes: number;
  source: number[];
  target: number[];
  weight: number[];
  /** Two columns of the node table, for how alike connected nodes are. */
  group: (string | null)[];
  size: (number | null)[];
  /**
   * Null where there is no answer. HITS has none where several are as good as
   * each other, and none of what goes by direction has one without it.
   */
  expected: Record<string, number | (number | null)[] | null> & Record<WeightMeaning, ByLength>;
}

/** The path measures, with edges as long as their weight says. */
type ByLength = Record<"betweenness" | "closeness" | "harmonic", number[]>;

const REFERENCES = JSON.parse(text) as Reference[];

/** Column a run writes, against the fixture's name for the same measure. */
const NODE_COLUMNS = {
  Degree: "degree",
  "In-degree": "inDegree",
  "Out-degree": "outDegree",
  PageRank: "pagerank",
  Hub: "hub",
  Authority: "authority",
  Betweenness: "betweenness",
  Closeness: "closeness",
  "Harmonic closeness": "harmonic",
  Eigenvector: "eigenvector",
  Coreness: "coreness",
  Triangles: "triangles",
  Constraint: "constraint",
  "Effective size": "effectiveSize",
  "Component size": "componentSize",
};
const EDGE_COLUMNS = { Embeddedness: "embeddedness" };
const WHOLE_GRAPH = [
  "density",
  "diameter",
  "avgPathLength",
  "clustering",
  "reciprocity",
  "assortativity",
] as const;

function graphOf(reference: Reference): MetricGraph {
  return {
    ids: Array.from({ length: reference.nodes }, (_, i) => `n${i}`),
    source: Int32Array.from(reference.source),
    target: Int32Array.from(reference.target),
    weight: Float64Array.from(reference.weight),
    ...(reference.undirected ? { undirected: true as const } : {}),
  };
}

/** The same graph as the app builds it from its two tables. */
function baseOf({ source, target, group, size, undirected }: Reference): BaseGraph {
  const text = (name: string) => ({ name, type: "text" as const });
  const edges = source.map((s, e) => ({ From: `n${s}`, To: `n${target[e]}` }));
  const nodes = group.map((g, i) => ({ Id: `n${i}`, group: g, size: size[i] }));
  const doc = buildDoc(
    "reference",
    { name: "Edges", columns: [text("From"), text("To")], rows: edges },
    {
      nodes: {
        name: "Nodes",
        columns: [text("Id"), text("group"), { name: "size", type: "number" }],
        rows: nodes,
      },
    },
  );
  return buildBaseGraph(withDirection(doc, undirected));
}

/** The two answers side by side, for the first place they part by more than 1e-6. */
function firstGap(ours: (number | null)[], theirs: (number | null)[]): string | null {
  if (ours.length !== theirs.length) return `${ours.length} values against ${theirs.length}`;
  const at = ours.findIndex((v, i) => {
    const other = theirs[i];
    return v === null || other === null ? v !== other : !(Math.abs(v - other) < 1e-6);
  });
  return at === -1 ? null : `at ${at}: ${ours[at]} against ${theirs[at]}`;
}

for (const reference of REFERENCES) {
  describe(`networkx agrees on the ${reference.name} graph:`, () => {
    const graph = graphOf(reference);
    const { expected } = reference;
    const { nodeColumns, edgeColumns } = runMetrics(graph, METRIC_IDS);

    for (const [name, key] of Object.entries(NODE_COLUMNS)) {
      if (expected[key] === null) continue;
      test(name, () => {
        const values = nodeColumns.find((c) => c.name === name)?.values;
        const ours = graph.ids.map((id) => values?.[id] as number);
        expect(firstGap(ours, expected[key] as number[])).toBeNull();
      });
    }

    test.each(["closer", "further"] as const)("paths where a larger weight is %s", (means) => {
      const options = { ...DEFAULT_METRIC_OPTIONS, weightColumn: "weight", weightMeans: means };
      const run = runMetrics(graph, ["betweenness", "closeness"], options);
      for (const { name, values } of run.nodeColumns) {
        const key = NODE_COLUMNS[name as keyof typeof NODE_COLUMNS] as keyof ByLength;
        const ours = graph.ids.map((id) => values[id] as number);
        expect(firstGap(ours, expected[means][key]), name).toBeNull();
      }
      expect(run.nodeColumns).toHaveLength(3);
    });

    for (const [name, key] of Object.entries(EDGE_COLUMNS)) {
      test(name, () => {
        const values = edgeColumns.find((c) => c.name === name)?.values;
        const ours = reference.source.map(
          (s, e) => values?.[edgeKey(graph.ids[s], graph.ids[reference.target[e]])] as number,
        );
        expect(firstGap(ours, expected[key] as number[])).toBeNull();
      });
    }

    if (reference.undirected) {
      test("nothing is written that only a direction gives a meaning", () => {
        const names = [...nodeColumns, ...edgeColumns].map((c) => c.name);
        for (const name of ["In-degree", "Out-degree", "Hub", "Authority", "Simmelian strength"]) {
          expect(names).not.toContain(name);
        }
      });
    }

    test("the whole-graph figures", () => {
      const ours = networkMetrics(graph);
      for (const key of WHOLE_GRAPH) {
        if (expected[key] === null) expect([key, ours[key]]).toEqual([key, null]);
        else expect(ours[key], key).toBeCloseTo(expected[key] as number, 6);
      }
    });

    test("whether like connects to like", () => {
      const base = baseOf(reference);
      const leftOut = reference.group.filter((g) => g === null).length;
      for (const [name, type, key] of [
        ["group", "text", "alikeByGroup"],
        ["size", "number", "alikeBySize"],
      ] as const) {
        const ours = likeness(base, { name, type });
        expect(ours.leftOut).toBe(leftOut);
        if (expected[key] === null) expect(ours.value).toBeNull();
        else expect(ours.value).toBeCloseTo(expected[key] as number, 6);
      }
    });

    test("modularity, of a fixed grouping and of those that Louvain and Leiden find", () => {
      const reference = expected.modularity as number;
      expect(modularity(graph, Int32Array.from(expected.grouping as number[]))).toBeCloseTo(
        reference,
        6,
      );

      for (const search of [louvain, leiden]) {
        const found = search(graph);
        expect(found.modularity).toBeCloseTo(modularity(graph, found.communities), 10);
        // All the groupings come from greedy searches, and any can be the best.
        expect(found.modularity).toBeGreaterThan(reference - 0.05);
      }
    });
  });
}
