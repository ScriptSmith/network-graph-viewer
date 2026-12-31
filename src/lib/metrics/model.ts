import type { BaseGraph, GraphNode, Row } from "../../types";
import { nodeIndex } from "../graphIndex";
import { asNumber, type NumberReader } from "../parse";

/**
 * The compact graph every algorithm in this folder works on: node ids plus
 * parallel endpoint and weight arrays. Typed arrays keep it cheap to hand to
 * a worker, and nothing here holds a reference to a spreadsheet row.
 */
export interface MetricGraph {
  ids: string[];
  source: Int32Array;
  target: Int32Array;
  /**
   * NaN on an edge with no usable weight. The measures that go by weight work
   * on `weighted(graph)`, which has none of those.
   */
  weight: Float64Array;
  /**
   * How long each edge is, where that is not the weight. See `toMetricGraph`.
   * NaN where the weight is.
   */
  distance?: Float64Array;
  /**
   * What the weights say to the path measures. Absent where those count steps,
   * which they do whenever there is no weight column.
   */
  weightMeans?: WeightMeaning;
  /** Set when an edge's source and target are only its two ends. */
  undirected?: true;
}

/** What the rows behind one edge come to when there are several. */
export type WeightMerge = "sum" | "mean" | "max";

export const WEIGHT_MERGES: { id: WeightMerge; name: string }[] = [
  { id: "sum", name: "Add up" },
  { id: "mean", name: "Average" },
  { id: "max", name: "Take the largest" },
];

export const isWeightMerge = (value: unknown): value is WeightMerge =>
  WEIGHT_MERGES.some((m) => m.id === value);

/**
 * What a larger weight says of two nodes, for the measures that go by shortest
 * paths.
 */
export type WeightMeaning = "closer" | "further";

export const isWeightMeaning = (value: unknown): value is WeightMeaning =>
  value === "closer" || value === "further";

export interface EdgeWeights {
  /** Numeric edge column used as the weight, or null for unweighted. */
  weightColumn: string | null;
  /**
   * Absent means the mean, which is what everything saved before there was a
   * choice was made with. Anything new writes its choice down.
   */
  weightMerge?: WeightMerge;
  /**
   * Absent means that paths count steps and the weight has no part in them,
   * which is how everything saved before there was a choice was worked out.
   */
  weightMeans?: WeightMeaning;
}

/** The same with how to read the column, which `presentWeights` finds out. */
export interface ReadWeights extends EdgeWeights {
  read?: NumberReader;
}

const endpoint = (e: string | GraphNode): string => (typeof e === "string" ? e : e.id);

/**
 * Project a built graph into the metric form. Without a weight column every
 * edge weighs 1. With one, an edge whose number is missing or negative has no
 * weight, since neither says how strong it is. Zero is a weight like any other:
 * it says the edge carries nothing.
 *
 * Two roads between the same places are not as long as both together, so where
 * rows add up and the weight says how far apart nodes are, the shortest row is
 * kept beside the sum for the path measures.
 */
export function toMetricGraph(graph: BaseGraph, weights: ReadWeights | null = null): MetricGraph {
  // The ids and their lookup come from the graph's own index rather than being
  // derived again here; this is the same interning the ego walk and the
  // component count use, and only the weights depend on the column asked for.
  const { ids, index } = nodeIndex(graph);
  const column = weights?.weightColumn ?? null;
  const read = weights?.read ?? asNumber;
  const means = column === null ? undefined : weights?.weightMeans;

  const source = new Int32Array(graph.links.length);
  const target = new Int32Array(graph.links.length);
  const weight = new Float64Array(graph.links.length);
  const distance =
    means === "further" && weights?.weightMerge === "sum"
      ? new Float64Array(graph.links.length)
      : null;

  let kept = 0;
  for (const link of graph.links) {
    const s = index.get(endpoint(link.source));
    const t = index.get(endpoint(link.target));
    if (s === undefined || t === undefined) continue;
    source[kept] = s;
    target[kept] = t;
    weight[kept] =
      column === null ? 1 : mergedWeight(link.rows, column, weights?.weightMerge ?? "mean", read);
    if (distance !== null && column !== null) {
      distance[kept] = isNaN(weight[kept]) ? NaN : shortestRow(link.rows, column, read);
    }
    kept++;
  }

  return {
    ids,
    source: source.slice(0, kept),
    target: target.slice(0, kept),
    weight: weight.slice(0, kept),
    ...(distance !== null ? { distance: distance.slice(0, kept) } : {}),
    ...(means !== undefined ? { weightMeans: means } : {}),
    ...(graph.undirected ? { undirected: true } : {}),
  };
}

/** Whether a measure comes to the same on both, as it is given the same. */
export function sameMetricGraph(a: MetricGraph, b: MetricGraph): boolean {
  const same = (some: ArrayLike<unknown> = [], others: ArrayLike<unknown> = []) => {
    if (some.length !== others.length) return false;
    // An edge without a weight has none on either side, and NaN is not NaN.
    for (let i = 0; i < some.length; i++) if (!Object.is(some[i], others[i])) return false;
    return true;
  };
  return (
    a.undirected === b.undirected &&
    a.weightMeans === b.weightMeans &&
    same(a.ids, b.ids) &&
    same(a.source, b.source) &&
    same(a.target, b.target) &&
    same(a.weight, b.weight) &&
    same(a.distance, b.distance)
  );
}

/** The one number a column gives for several rows, or null when none holds one. */
export function mergedNumber(
  rows: Row[],
  column: string,
  merge: WeightMerge,
  read = asNumber,
): number | null {
  let sum = 0;
  let max = -Infinity;
  let seen = 0;
  for (const row of rows) {
    const v = read(row[column]);
    if (v === null) continue;
    sum += v;
    if (v > max) max = v;
    seen++;
  }
  if (seen === 0) return null;
  return merge === "sum" ? sum : merge === "max" ? max : sum / seen;
}

/**
 * The same as a weight. NaN when that is no usable one: no row holds a number,
 * or they come to a negative or infinite one.
 */
export function mergedWeight(
  rows: Row[],
  column: string,
  merge: WeightMerge,
  read = asNumber,
): number {
  const merged = mergedNumber(rows, column, merge, read);
  return merged !== null && isFinite(merged) && merged >= 0 ? merged : NaN;
}

/** The smallest usable weight of several rows, given that they have one. */
function shortestRow(rows: Row[], column: string, read: NumberReader): number {
  let min = Infinity;
  for (const row of rows) {
    const v = read(row[column]);
    if (v !== null && v >= 0 && v < min) min = v;
  }
  return min;
}

/**
 * The graph as the weighted measures see it: every node, and the edges that
 * have a weight. The same object back when they all do.
 */
export function weighted(graph: MetricGraph): MetricGraph {
  const cached = weightedGraphs.get(graph);
  if (cached !== undefined) return cached;
  const { distance } = graph;
  const kept: number[] = [];
  for (let e = 0; e < graph.weight.length; e++) if (!isNaN(graph.weight[e])) kept.push(e);
  const built =
    kept.length === graph.weight.length
      ? graph
      : {
          ...graph,
          source: Int32Array.from(kept, (e) => graph.source[e]),
          target: Int32Array.from(kept, (e) => graph.target[e]),
          weight: Float64Array.from(kept, (e) => graph.weight[e]),
          ...(distance !== undefined
            ? { distance: Float64Array.from(kept, (e) => distance[e]) }
            : {}),
        };
  weightedGraphs.set(graph, built);
  return built;
}

/**
 * Undirected view with parallel and reciprocal edges merged into one weighted
 * neighbour entry, which is what the classic measures assume.
 */
export interface Undirected {
  n: number;
  neighbors: number[][];
  weights: number[][];
  sets: Set<number>[];
  /** Sum of incident edge weights per node. */
  strength: Float64Array;
}

/**
 * The views and the id lookup, held against the metric graph that produced
 * them.
 *
 * These sit below the incidence index rather than on it: they are built from
 * `source`/`target`, which is what a `MetricGraph` is, and it can arrive in a
 * worker with no `BaseGraph` anywhere near it. A compute run asks several
 * measures of one graph and most of them want the same undirected view, so
 * memoizing here is what stops each one rebuilding it. Every consumer treats
 * these as read-only, which is what makes sharing them safe.
 */
const undirectedViews = new WeakMap<MetricGraph, Undirected>();
const directedViews = new WeakMap<MetricGraph, Directed>();
const weightedGraphs = new WeakMap<MetricGraph, MetricGraph>();
const idIndexes = new WeakMap<MetricGraph, Map<string, number>>();

/** Where an id sits in `graph.ids`, or -1. Was a linear scan at every call. */
export function indexOfId(graph: MetricGraph, id: string): number {
  let index = idIndexes.get(graph);
  if (index === undefined) {
    index = new Map();
    for (let i = 0; i < graph.ids.length; i++) index.set(graph.ids[i], i);
    idIndexes.set(graph, index);
  }
  return index.get(id) ?? -1;
}

export function undirected(graph: MetricGraph): Undirected {
  const cached = undirectedViews.get(graph);
  if (cached !== undefined) return cached;
  const built = buildUndirected(graph);
  undirectedViews.set(graph, built);
  return built;
}

/** `merge` makes one weight of those of two edges between the same nodes. */
export function buildUndirected(
  graph: MetricGraph,
  merge = (a: number, b: number): number => a + b,
): Undirected {
  const n = graph.ids.length;
  const merged: Map<number, number>[] = Array.from({ length: n }, () => new Map());

  for (let e = 0; e < graph.source.length; e++) {
    const s = graph.source[e];
    const t = graph.target[e];
    if (s === t) continue;
    const held = merged[s].get(t);
    const w = held === undefined ? graph.weight[e] : merge(held, graph.weight[e]);
    merged[s].set(t, w);
    merged[t].set(s, w);
  }

  const neighbors: number[][] = [];
  const weights: number[][] = [];
  const sets: Set<number>[] = [];
  const strength = new Float64Array(n);

  for (let v = 0; v < n; v++) {
    const entries = [...merged[v].entries()];
    neighbors.push(entries.map(([w]) => w));
    weights.push(entries.map(([, w]) => w));
    sets.push(new Set(neighbors[v]));
    for (const w of weights[v]) strength[v] += w;
  }

  return { n, neighbors, weights, sets, strength };
}

/**
 * Directed view, used by the measures where edge direction is the point. An
 * undirected edge can be taken either way, so it is in here once for each.
 */
export interface Directed {
  n: number;
  out: number[][];
  outWeight: number[][];
  /** Sum of outgoing weights per node. */
  outStrength: Float64Array;
}

export function directed(graph: MetricGraph): Directed {
  const cached = directedViews.get(graph);
  if (cached !== undefined) return cached;
  const built = buildDirected(graph);
  directedViews.set(graph, built);
  return built;
}

function buildDirected(graph: MetricGraph): Directed {
  const n = graph.ids.length;
  const out: number[][] = Array.from({ length: n }, () => []);
  const outWeight: number[][] = Array.from({ length: n }, () => []);
  const outStrength = new Float64Array(n);

  const add = (s: number, t: number, w: number) => {
    out[s].push(t);
    outWeight[s].push(w);
    outStrength[s] += w;
  };
  for (let e = 0; e < graph.source.length; e++) {
    const s = graph.source[e];
    const t = graph.target[e];
    if (s === t) continue;
    add(s, t, graph.weight[e]);
    if (graph.undirected) add(t, s, graph.weight[e]);
  }

  return { n, out, outWeight, outStrength };
}

/** Breadth-first distances from one source over an undirected neighbour list. */
export function bfsDistances(neighbors: number[][], source: number, dist: Int32Array): void {
  dist.fill(-1);
  dist[source] = 0;
  const queue = [source];
  let head = 0;
  while (head < queue.length) {
    const v = queue[head++];
    for (const w of neighbors[v]) {
      if (dist[w] === -1) {
        dist[w] = dist[v] + 1;
        queue.push(w);
      }
    }
  }
}

export interface RouteInfo {
  /** Equally short routes, endpoints included, up to the asked-for limit. */
  routes: string[][];
  /** How many such routes exist in all, which can exceed what was listed. */
  count: number;
}

/**
 * The shortest routes by hops between two named nodes, or null when the two
 * cannot reach each other. Undirected by default, matching the rest of the
 * path measures; `directed` walks only along the arrows, of which an undirected
 * graph has none. Counting every
 * route is the sigma accumulation betweenness uses; listing them is a walk
 * back through the shortest-path DAG, cut off at `limit` because the count
 * can be astronomical while a person only ever wants a handful. Parallel
 * edges collapse into one neighbour and change nothing; a node's route to
 * itself is itself alone.
 */
export function shortestRoutes(
  graph: MetricGraph,
  from: string,
  to: string,
  options: { directed?: boolean; limit?: number } = {},
): RouteInfo | null {
  const limit = Math.max(1, options.limit ?? 1);
  const source = indexOfId(graph, from);
  const target = indexOfId(graph, to);
  if (source === -1 || target === -1) return null;
  if (source === target) return { routes: [[from]], count: 1 };

  let neighbors: number[][];
  if (options.directed === true && !graph.undirected) {
    const n = graph.ids.length;
    const out: number[][] = Array.from({ length: n }, () => []);
    for (let e = 0; e < graph.source.length; e++) {
      if (graph.source[e] !== graph.target[e]) out[graph.source[e]].push(graph.target[e]);
    }
    neighbors = out;
  } else {
    neighbors = undirected(graph).neighbors;
  }

  const n = graph.ids.length;
  const dist = new Int32Array(n).fill(-1);
  const sigma = new Float64Array(n);
  const preds: number[][] = Array.from({ length: n }, () => []);
  dist[source] = 0;
  sigma[source] = 1;
  const queue = [source];
  let head = 0;
  let targetDist = -1;
  while (head < queue.length) {
    const v = queue[head++];
    // Nothing past the target's depth can sit on a shortest route to it.
    if (targetDist !== -1 && dist[v] >= targetDist) continue;
    for (const w of neighbors[v]) {
      if (dist[w] === -1) {
        dist[w] = dist[v] + 1;
        queue.push(w);
        if (w === target) targetDist = dist[w];
      }
      if (dist[w] === dist[v] + 1) {
        sigma[w] += sigma[v];
        preds[w].push(v);
      }
    }
  }
  if (dist[target] === -1) return null;

  // Depth-first back through the predecessors, in the deterministic order
  // the adjacency gave them, until enough routes are in hand.
  const routes: string[][] = [];
  const trail: number[] = [target];
  const walk = (v: number): boolean => {
    if (v === source) {
      routes.push([...trail].reverse().map((i) => graph.ids[i]));
      return routes.length >= limit;
    }
    for (const p of preds[v]) {
      trail.push(p);
      const done = walk(p);
      trail.pop();
      if (done) return true;
    }
    return false;
  };
  walk(target);

  return { routes, count: sigma[target] };
}

/** Path measures sample their sources above this many nodes. */
export const SAMPLE_LIMIT = 600;

/** Every node up to the limit, and past it that many spread evenly. */
export function sampleSources(n: number): number[] {
  if (n <= SAMPLE_LIMIT) return Array.from({ length: n }, (_, i) => i);
  return Array.from({ length: SAMPLE_LIMIT }, (_, i) => Math.floor((i * n) / SAMPLE_LIMIT));
}
