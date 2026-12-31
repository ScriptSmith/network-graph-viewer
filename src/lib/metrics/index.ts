import type { BaseGraph, CellValue, ColumnType } from "../../types";
import {
  centrality,
  centralityByLength,
  CENTRALITY_NAMES,
  eigenvector,
  hits,
  isEstimate,
  rank,
  type CentralityKind,
  type Settling,
  type Watch,
} from "./centrality";
import { DEFAULT_RESOLUTION, louvain, louvainStability, type Communities } from "./community";
import { edgeMetrics } from "./edges";
import { structuralHoles } from "./holes";
import { leiden } from "./leiden";
import { components, coreness, triangles } from "./structure";
import {
  bfsDistances,
  indexOfId,
  SAMPLE_LIMIT,
  toMetricGraph,
  undirected,
  weighted,
  type EdgeWeights,
  type MetricGraph,
} from "./model";
import { edgeLengths } from "./paths";
import { edgeKey } from "../cells";

export {
  CENTRALITY_NAMES,
  isEstimate,
  rank,
  WORKER_BUDGET,
  type CentralityKind,
  type Settling,
} from "./centrality";
export { hasGroups, likeness, type Likeness } from "./mixing";
export { networkMetrics, type NetworkMetrics } from "./structure";
export {
  isWeightMeaning,
  isWeightMerge,
  sameMetricGraph,
  SAMPLE_LIMIT,
  shortestRoutes,
  toMetricGraph,
  WEIGHT_MERGES,
  type EdgeWeights,
  type MetricGraph,
  type WeightMeaning,
  type WeightMerge,
} from "./model";

/** One ranking of a graph's nodes. */
export interface Centrality {
  scores: Map<string, number>;
  /** False when the working ran out of time first, so the order may be off. */
  settled: boolean;
}

/** Scores in node order as the ranking they are, by node id. */
export function asCentrality(graph: MetricGraph, ranked: Settling): Centrality {
  return {
    scores: new Map(graph.ids.map((id, i) => [id, ranked.scores[i]])),
    settled: ranked.settled,
  };
}

/**
 * A ranking worked out on the spot, which on a large graph takes seconds. The
 * app asks for its own through `answers.ts` instead.
 */
export function centralityValues(graph: BaseGraph, kind: CentralityKind): Map<string, number> {
  const metric = toMetricGraph(graph);
  return asCentrality(metric, rank(metric, kind)).scores;
}

export type MetricTarget = "nodes" | "edges";
export type MetricCost = "cheap" | "moderate" | "heavy";

export interface MetricDefinition {
  id: string;
  name: string;
  target: MetricTarget;
  /** Columns this metric writes, in order. */
  columns: string[];
  /** Which of those go by the chosen edge weight. The rest count an edge as 1. */
  weighted?: string[];
  /** Which go by it once the user has said what it means for shortest paths. */
  byPath?: string[];
  /**
   * Which of those need edges with a direction. Without one they say nothing,
   * or the same as another column, and are not written.
   */
  directed?: string[];
  /** Which others go by the direction where there is one. The rest never do. */
  oriented?: string[];
  cost: MetricCost;
  blurb: string;
}

/**
 * Everything the compute step can produce. Results land as ordinary columns,
 * so they immediately work as styling inputs, filter subjects, table columns
 * and export attributes without any of those knowing what a metric is.
 */
export const METRICS: MetricDefinition[] = [
  {
    id: "degree",
    name: "Degree",
    target: "nodes",
    columns: ["Degree", "In-degree", "Out-degree"],
    directed: ["In-degree", "Out-degree"],
    cost: "cheap",
    blurb: "Connection counts, total and by direction where edges have one.",
  },
  {
    id: "pagerank",
    name: "PageRank",
    target: "nodes",
    columns: ["PageRank"],
    weighted: ["PageRank"],
    oriented: ["PageRank"],
    cost: "moderate",
    blurb: "Influence passed on along the edges; scores sum to 1.",
  },
  {
    id: "hits",
    name: "HITS hub and authority",
    target: "nodes",
    columns: ["Hub", "Authority"],
    weighted: ["Hub", "Authority"],
    directed: ["Hub", "Authority"],
    cost: "moderate",
    blurb: "Hubs point at good authorities; authorities are pointed at by good hubs.",
  },
  {
    id: "betweenness",
    name: "Betweenness",
    target: "nodes",
    columns: ["Betweenness"],
    byPath: ["Betweenness"],
    cost: "heavy",
    blurb: "How often a node sits on the shortest path between two others.",
  },
  {
    id: "closeness",
    name: "Closeness",
    target: "nodes",
    columns: ["Closeness", "Harmonic closeness"],
    byPath: ["Closeness", "Harmonic closeness"],
    cost: "heavy",
    blurb: "How short the way is from a node to everyone else.",
  },
  {
    id: "eigenvector",
    name: "Eigenvector",
    target: "nodes",
    columns: ["Eigenvector"],
    cost: "moderate",
    blurb: "Degree, but connections to well-connected nodes count for more.",
  },
  {
    id: "louvain",
    name: "Modularity class",
    target: "nodes",
    columns: ["Modularity class"],
    weighted: ["Modularity class"],
    cost: "moderate",
    blurb: "Louvain communities: densely connected groups, largest numbered 0.",
  },
  {
    id: "leiden",
    name: "Leiden community",
    target: "nodes",
    columns: ["Leiden community"],
    weighted: ["Leiden community"],
    cost: "moderate",
    blurb:
      "Groups like the modularity classes, found by a later method. Each is always in one piece, which Louvain doesn't promise. Largest numbered 0.",
  },
  {
    id: "coreness",
    name: "k-core",
    target: "nodes",
    columns: ["Coreness"],
    cost: "cheap",
    blurb: "The densest shell a node survives into as low-degree nodes are peeled away.",
  },
  {
    id: "triangles",
    name: "Triangles",
    target: "nodes",
    columns: ["Triangles"],
    cost: "moderate",
    blurb: "Closed triads a node takes part in.",
  },
  {
    id: "holes",
    name: "Structural holes",
    target: "nodes",
    columns: ["Constraint", "Effective size"],
    weighted: ["Constraint", "Effective size"],
    cost: "moderate",
    blurb:
      "Burt's constraint, high where a node's contacts know each other, and effective size, how many contacts it has less their overlap.",
  },
  {
    id: "components",
    name: "Components",
    target: "nodes",
    columns: ["Component", "Component size"],
    cost: "cheap",
    blurb: "Which island a node belongs to, largest numbered 0.",
  },
  {
    id: "edges",
    name: "Edge structure",
    target: "edges",
    columns: ["Embeddedness", "Simmelian strength", "Disparity alpha"],
    weighted: ["Disparity alpha"],
    directed: ["Simmelian strength"],
    cost: "moderate",
    blurb: "Shared neighbours, reciprocated triads, and disparity-filter significance.",
  },
];

export const METRIC_IDS = METRICS.map((m) => m.id);

/** What a metric has to say about a graph, which can be nothing at all. */
export function columnsFor(metric: MetricDefinition, undirected?: boolean): string[] {
  const without = undirected === true ? (metric.directed ?? []) : [];
  return metric.columns.filter((name) => !without.includes(name));
}

/** The columns of a metric that go by the chosen weight, given how it is read. */
export function weightedColumns(
  metric: MetricDefinition,
  { weightMeans }: Pick<EdgeWeights, "weightMeans">,
): string[] {
  const { weighted = [], byPath = [] } = metric;
  return weightMeans === undefined ? weighted : [...weighted, ...byPath];
}

/** Written beside the modularity class when a run asks for the estimate. */
export const STABILITY_COLUMN = "Modularity stability";

export interface RunOptions {
  /** For Louvain and Leiden: higher finds more, smaller communities. */
  resolution: number;
  /**
   * Also estimate how firmly each node sits in its Louvain community, as a
   * companion column. Costs several extra Louvain runs, so it is opt-in.
   */
  louvainStability?: boolean;
}

/** What the user chooses: how to weigh the graph, and what to do with it then. */
export interface MetricOptions extends EdgeWeights, RunOptions {}

/**
 * Every option is named here, in the order that `validComputed` reads them in.
 * Runs are compared as JSON text, and one chosen by spreading over this keeps
 * the order whichever option was chosen first.
 */
export const DEFAULT_METRIC_OPTIONS: MetricOptions = {
  weightColumn: null,
  weightMerge: "sum",
  weightMeans: undefined,
  resolution: DEFAULT_RESOLUTION,
  louvainStability: undefined,
};

/**
 * One compute run the user asked for, as an instruction rather than as the
 * values it produced. The workspace carries these so "update data" can run
 * the same metrics against whatever arrives next.
 */
export interface ComputedRecipe {
  metrics: string[];
  options: MetricOptions;
  /**
   * The columns called something else here than their metric calls them, or
   * null for those deleted. Absent while all are as the metrics left them.
   */
  renamed?: Record<string, string | null>;
}

/** Whether a column, as its metric calls it, is left out of an undirected graph. */
export const needsDirection = (name: string): boolean =>
  METRICS.some((metric) => metric.directed?.includes(name));

/** The columns a run writes to one of the tables, as its metrics call them. */
export function columnsWritten(run: ComputedRecipe, target: MetricTarget): string[] {
  const names = METRICS.flatMap((m) =>
    m.target === target && run.metrics.includes(m.id) ? m.columns : [],
  );
  const stability = target === "nodes" && run.options.louvainStability === true;
  return stability && run.metrics.includes("louvain") ? [...names, STABILITY_COLUMN] : names;
}

export interface ComputedColumn {
  name: string;
  type: ColumnType;
  /**
   * Values keyed by node id, or by `edgeKey(source, target)`.
   *
   * Built with a null prototype, and read back the same way. A node id is
   * whatever a cell said, and a cell can say `__proto__`: assigning that on an
   * ordinary object silently stores nothing and reading it back hands out
   * `Object.prototype`, which then lands in a table cell as "[object Object]".
   * Keys named after anything on the prototype behave the same way.
   */
  values: Record<string, CellValue>;
}

/** A map keyed by data. See `ComputedColumn.values` for why it is not `{}`. */
export function emptyValues<T = CellValue>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

export interface MetricRunResult {
  nodeColumns: ComputedColumn[];
  edgeColumns: ComputedColumn[];
  /** Findings that are about the whole graph rather than one row. */
  summary: {
    communities?: { method: "Louvain" | "Leiden"; count: number; modularity: number }[];
    /** Edges the weighted measures did without, for want of a usable weight. */
    edgesLeftOut?: number;
    /** Columns worked out from a sample of `SAMPLE_LIMIT` nodes. */
    estimated?: string[];
    /** Columns whose working ran out of passes before it settled on an answer. */
    unsettled?: string[];
  };
}

/**
 * Hop distance from one node as a computed column: the heat-map question
 * asked the columns way, so ramps, sizes and filters compose with the answer
 * for free. Unreachable nodes stay blank rather than wearing a fake number.
 */
export function hopsColumn(graph: MetricGraph, from: string, name: string): ComputedColumn | null {
  const at = indexOfId(graph, from);
  if (at === -1) return null;
  const dist = new Int32Array(graph.ids.length);
  bfsDistances(undirected(graph).neighbors, at, dist);
  const values = emptyValues();
  graph.ids.forEach((id, i) => {
    values[id] = dist[i] === -1 ? null : dist[i];
  });
  return { name, type: "number", values };
}

/** How far a long run has come. */
export interface Progress {
  /** What it is on, in words. */
  on: string;
  /** How much of that is done, from 0 to 1, where that can be known. */
  share?: number;
}

/**
 * Run the selected metrics over an already-projected graph. Pure and
 * synchronous, so it works on the main thread as in the worker, which can give
 * the ones that have to settle a larger `budget` to do it in. `say` is told as
 * each one begins, and how far those are that search for paths.
 *
 * What the weights are is settled in the graph by `toMetricGraph`, and isn't
 * asked of the options again: their column may be gone from the document.
 */
export function runMetrics(
  graph: MetricGraph,
  selected: string[],
  options: RunOptions = DEFAULT_METRIC_OPTIONS,
  budget?: number,
  say: (progress: Progress) => void = () => {},
): MetricRunResult {
  const wanted = new Set(
    METRICS.filter((m) => columnsFor(m, graph.undirected).length > 0)
      .map((m) => m.id)
      .filter((id) => selected.includes(id)),
  );
  const nodeColumns: ComputedColumn[] = [];
  const edgeColumns: ComputedColumn[] = [];
  const summary: MetricRunResult["summary"] = {};
  const unsettled: string[] = [];

  let on = "";
  let begun = 0;
  const begins = (id: string): boolean => {
    if (!wanted.has(id)) return false;
    begun++;
    const place = wanted.size > 1 ? ` (${begun} of ${wanted.size})` : "";
    on = `${METRICS.find((m) => m.id === id)?.name}${place}`;
    say({ on });
    return true;
  };

  // Undirected structure is shared by most of these, so build it at most once.
  let cached: ReturnType<typeof undirected> | null = null;
  const shared = () => (cached ??= undirected(graph));

  const nodeColumn = (name: string, type: ColumnType, valueAt: (i: number) => CellValue) => {
    const values = emptyValues();
    graph.ids.forEach((id, i) => {
      values[id] = valueAt(i);
    });
    nodeColumns.push({ name, type, values });
  };

  const edgeColumn = (name: string, type: ColumnType, valueAt: (e: number) => CellValue) => {
    const values = emptyValues();
    for (let e = 0; e < graph.source.length; e++) {
      values[edgeKey(graph.ids[graph.source[e]], graph.ids[graph.target[e]])] = valueAt(e);
    }
    edgeColumns.push({ name, type, values });
  };

  if (begins("degree")) {
    const out = new Int32Array(graph.ids.length);
    const inn = new Int32Array(graph.ids.length);
    for (let e = 0; e < graph.source.length; e++) {
      out[graph.source[e]]++;
      inn[graph.target[e]]++;
    }
    nodeColumn("Degree", "number", (i) => inn[i] + out[i]);
    if (!graph.undirected) {
      nodeColumn("In-degree", "number", (i) => inn[i]);
      nodeColumn("Out-degree", "number", (i) => out[i]);
    }
  }

  if (begins("pagerank")) {
    const scores = centrality(graph, "pagerank");
    nodeColumn("PageRank", "number", (i) => scores[i]);
  }

  if (begins("hits")) {
    const { hubs, authorities, settled } = hits(graph, budget);
    nodeColumn("Hub", "number", (i) => hubs[i]);
    nodeColumn("Authority", "number", (i) => authorities[i]);
    if (!settled) unsettled.push("Hub", "Authority");
  }

  const { weightMeans } = graph;
  const lengths =
    weightMeans !== undefined && (wanted.has("betweenness") || wanted.has("closeness"))
      ? edgeLengths(graph, weightMeans)
      : null;
  const byPath = (kind: "betweenness" | "closeness" | "harmonic", watch: Watch) =>
    lengths === null ? centrality(graph, kind, watch) : centralityByLength(lengths, kind, watch);

  if (begins("betweenness")) {
    const scores = byPath("betweenness", (share) => say({ on, share }));
    nodeColumn("Betweenness", "number", (i) => scores[i]);
  }

  if (begins("closeness")) {
    // One searches from a sample of the nodes, and the other from all of them.
    const n = graph.ids.length;
    const sampled = Math.min(n, SAMPLE_LIMIT) / (Math.min(n, SAMPLE_LIMIT) + n);
    const close = byPath("closeness", (share) => say({ on, share: share * sampled }));
    const harm = byPath("harmonic", (share) => say({ on, share: sampled + share * (1 - sampled) }));
    nodeColumn("Closeness", "number", (i) => close[i]);
    nodeColumn("Harmonic closeness", "number", (i) => harm[i]);
  }

  const estimated = (["betweenness", "closeness"] as const)
    .filter((id) => wanted.has(id) && isEstimate(id, graph.ids.length))
    .map((id) => CENTRALITY_NAMES[id]);
  if (estimated.length > 0) summary.estimated = estimated;

  if (begins("eigenvector")) {
    const { scores, settled } = eigenvector(shared(), budget);
    nodeColumn("Eigenvector", "number", (i) => scores[i]);
    if (!settled) unsettled.push("Eigenvector");
  }
  if (unsettled.length > 0) summary.unsettled = unsettled;

  const communityColumn = (name: string, method: "Louvain" | "Leiden", found: Communities) => {
    // Text, not number: these are labels, and a sequential ramp over community
    // ids would imply an order that does not exist.
    nodeColumn(name, "text", (i) => String(found.communities[i]));
    summary.communities = [
      ...(summary.communities ?? []),
      { method, count: found.communityCount, modularity: found.modularity },
    ];
  };

  if (begins("louvain")) {
    const result = louvain(graph, options.resolution);
    communityColumn("Modularity class", "Louvain", result);
    if (options.louvainStability === true) {
      const stability = louvainStability(graph, options.resolution, result.communities);
      nodeColumn(STABILITY_COLUMN, "number", (i) => stability[i]);
    }
  }

  if (begins("leiden")) {
    communityColumn("Leiden community", "Leiden", leiden(graph, options.resolution));
  }

  if (begins("coreness")) {
    const scores = coreness(shared());
    nodeColumn("Coreness", "number", (i) => scores[i]);
  }

  if (begins("triangles")) {
    const scores = triangles(shared());
    nodeColumn("Triangles", "number", (i) => scores[i]);
  }

  if (begins("holes")) {
    const { constraint, effectiveSize } = structuralHoles(undirected(weighted(graph)));
    const orBlank = (value: number) => (isNaN(value) ? null : value);
    nodeColumn("Constraint", "number", (i) => orBlank(constraint[i]));
    nodeColumn("Effective size", "number", (i) => orBlank(effectiveSize[i]));
  }

  if (begins("components")) {
    const { ids, sizes } = components(shared());
    nodeColumn("Component", "text", (i) => String(ids[i]));
    nodeColumn("Component size", "number", (i) => sizes[ids[i]]);
  }

  if (begins("edges")) {
    const { embeddedness, simmelian, disparity } = edgeMetrics(graph);
    edgeColumn("Embeddedness", "number", (e) => embeddedness[e]);
    if (!graph.undirected) edgeColumn("Simmelian strength", "number", (e) => simmelian[e]);
    edgeColumn("Disparity alpha", "number", (e) => (isNaN(disparity[e]) ? null : disparity[e]));
  }

  const leftOut = graph.source.length - weighted(graph).source.length;
  if (
    leftOut > 0 &&
    METRICS.some((m) => wanted.has(m.id) && weightedColumns(m, graph).length > 0)
  ) {
    summary.edgesLeftOut = leftOut;
  }

  return { nodeColumns, edgeColumns, summary };
}
