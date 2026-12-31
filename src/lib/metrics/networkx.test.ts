/**
 * Every measure held to networkx, on small graphs of different shapes.
 *
 * The answers are written by `python/tests/fixtures/metrics.py` and committed,
 * so nothing here needs Python. They are compared through `runMetrics`, which
 * is what fills the columns a reader sees.
 */
import { describe, expect, test } from "vitest";
import text from "../../../python/tests/fixtures/metrics.json?raw";
import { louvain, modularity } from "./community";
import { edgeKey } from "../cells";
import { METRIC_IDS, runMetrics } from "./index";
import type { MetricGraph } from "./model";
import { networkMetrics } from "./structure";

interface Reference {
  name: string;
  undirected: boolean;
  nodes: number;
  source: number[];
  target: number[];
  weight: number[];
  /**
   * Null where there is no answer, as for the reciprocity of edges with no
   * direction. HITS is null where several answers are as good as each other, and with the
   * in and out-degrees where the edges have no direction.
   */
  expected: Record<string, number | number[] | null>;
}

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

/** The two answers side by side, for the first place they part by more than 1e-6. */
function firstGap(ours: number[], theirs: number[]): string | null {
  if (ours.length !== theirs.length) return `${ours.length} values against ${theirs.length}`;
  const at = ours.findIndex((v, i) => !(Math.abs(v - theirs[i]) < 1e-6));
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

    test("modularity, of a fixed grouping and of the one Louvain finds", () => {
      const reference = expected.modularity as number;
      expect(modularity(graph, Int32Array.from(expected.grouping as number[]))).toBeCloseTo(
        reference,
        6,
      );

      const found = louvain(graph);
      expect(found.modularity).toBeCloseTo(modularity(graph, found.communities), 10);
      // Both groupings come from greedy searches, and either can be the better.
      expect(found.modularity).toBeGreaterThan(reference - 0.05);
    });
  });
}
