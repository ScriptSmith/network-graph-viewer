import { shortestPaths, type EdgeLengths } from "./paths";
import {
  bfsDistances,
  directed,
  SAMPLE_LIMIT,
  sampleSources,
  undirected,
  weighted,
  type MetricGraph,
  type Undirected,
} from "./model";

/**
 * Per-node importance measures. The four classic ones treat edges as
 * undirected and unweighted, which is how they are normally reported, though
 * those that follow paths can go by the length of an edge (`paths.ts`);
 * PageRank and HITS are directed and weighted, because direction is the whole
 * point of both.
 *
 * Betweenness and closeness sample their BFS sources above `SAMPLE_LIMIT`,
 * because both are means over pairs and a sample estimates a mean well.
 * Harmonic closeness does not, for the reason given on it.
 */

/** Edges in plus edges out, so two nodes joined both ways count twice. */
export function degree(graph: MetricGraph): Float64Array {
  const scores = new Float64Array(graph.ids.length);
  for (let e = 0; e < graph.source.length; e++) {
    scores[graph.source[e]]++;
    scores[graph.target[e]]++;
  }
  return scores;
}

/**
 * How far every node is from one of them, and -1 where there is no way. Each
 * call may fill the same array again.
 */
type Distances = (source: number) => ArrayLike<number>;

function inSteps({ n, neighbors }: Undirected): Distances {
  const dist = new Int32Array(n);
  return (source) => {
    bfsDistances(neighbors, source, dist);
    return dist;
  };
}

function byLength(lengths: EdgeLengths): Distances {
  const from = shortestPaths(lengths);
  return (source) => from(source).dist;
}

/** Told as the searches go what share of them is done. */
export type Watch = (share: number) => void;

/** Brandes' algorithm, normalized to [0, 1]; sampled on very large graphs. */
export function betweenness(u: Undirected, watch?: Watch): Float64Array {
  const { n, neighbors } = u;
  const bc = new Float64Array(n);
  const sources = sampleSources(n);
  const sigma = new Float64Array(n);
  const dist = new Int32Array(n);
  const delta = new Float64Array(n);
  // Allocated once and emptied per source: rebuilding n arrays for each of up
  // to `SAMPLE_LIMIT` sources is the same work again in the garbage collector.
  const pred: number[][] = Array.from({ length: n }, () => []);

  for (const [at, s] of sources.entries()) {
    watch?.(at / sources.length);
    const stack: number[] = [];
    for (let i = 0; i < n; i++) pred[i].length = 0;
    sigma.fill(0);
    sigma[s] = 1;
    dist.fill(-1);
    dist[s] = 0;
    const queue = [s];
    let head = 0;
    while (head < queue.length) {
      const v = queue[head++];
      stack.push(v);
      for (const w of neighbors[v]) {
        if (dist[w] === -1) {
          dist[w] = dist[v] + 1;
          queue.push(w);
        }
        if (dist[w] === dist[v] + 1) {
          sigma[w] += sigma[v];
          pred[w].push(v);
        }
      }
    }
    delta.fill(0);
    for (let i = stack.length - 1; i >= 0; i--) {
      const w = stack[i];
      for (const v of pred[w]) {
        delta[v] += (sigma[v] / sigma[w]) * (1 + delta[w]);
      }
      if (w !== s) bc[w] += delta[w];
    }
  }

  return perPair(bc, sources.length);
}

/**
 * Each undirected pair is counted twice over all sources; scale samples up,
 * then normalize by the number of possible pairs excluding the node itself.
 */
function perPair(bc: Float64Array, sources: number): Float64Array {
  const n = bc.length;
  const scale = (n / sources / 2) * (n > 2 ? 2 / ((n - 1) * (n - 2)) : 0);
  for (let i = 0; i < n; i++) bc[i] *= scale;
  return bc;
}

/** The same, with routes compared by their length rather than their steps. */
export function betweennessByLength(lengths: EdgeLengths, watch?: Watch): Float64Array {
  const { n, first, to, length } = lengths;
  const bc = new Float64Array(n);
  const sources = sampleSources(n);
  const from = shortestPaths(lengths);
  const sigma = new Float64Array(n);
  const delta = new Float64Array(n);
  // Which nodes a shortest route can reach each one from, one after the other.
  const via = new Int32Array(to.length);
  const viaEnd = new Int32Array(n);

  for (const [at, s] of sources.entries()) {
    watch?.(at / sources.length);
    const { order, reached, leadsTo } = from(s);
    let end = 0;
    for (let i = 0; i < reached; i++) {
      const w = order[i];
      let routes = i === 0 ? 1 : 0;
      for (let j = first[w]; j < first[w + 1]; j++) {
        if (!leadsTo(to[j], w, length[j])) continue;
        routes += sigma[to[j]];
        via[end++] = to[j];
      }
      sigma[w] = routes;
      viaEnd[i] = end;
      delta[w] = 0;
    }
    for (let i = reached - 1; i > 0; i--) {
      const w = order[i];
      const share = (1 + delta[w]) / sigma[w];
      for (let j = viaEnd[i - 1]; j < viaEnd[i]; j++) delta[via[j]] += sigma[via[j]] * share;
      bc[w] += delta[w];
    }
  }
  return perPair(bc, sources.length);
}

/**
 * Closeness with the Wasserman-Faust correction for disconnected graphs: the
 * share of the graph a node can reach, over the mean distance it takes to get
 * there, so a node marooned on a small island does not outscore a well-placed
 * one in the giant component. Sampled on very large graphs.
 *
 * Sampling works here because both halves of the formula are means, and a mean
 * is what a sample estimates well. It is also why the loop is inside out from
 * the obvious reading: one BFS per node would be O(n(n+m)) and would leave the
 * unsampled nodes with no answer at all. This runs on the undirected view,
 * where distance is symmetric, so a single BFS from `s` reports `d(s, w)` and
 * `d(w, s)` at once and every node learns something from every source.
 *
 * `denom` is how many sampled sources were candidates for a given node: the
 * sample size, less the node itself where it was one of them. That is what
 * makes the unsampled case the textbook formula exactly rather than an estimate
 * that merely converges on it.
 */
export function closeness(n: number, from: Distances, watch?: Watch): Float64Array {
  const sources = sampleSources(n);
  const sum = new Float64Array(n);
  const reached = new Float64Array(n);
  const denom = new Float64Array(n).fill(sources.length);

  for (const [at, s] of sources.entries()) {
    watch?.(at / sources.length);
    const dist = from(s);
    denom[s] -= 1;
    for (let w = 0; w < n; w++) {
      if (dist[w] !== -1 && w !== s) {
        sum[w] += dist[w];
        reached[w] += 1;
      }
    }
  }

  const scores = new Float64Array(n);
  for (let v = 0; v < n; v++) {
    if (sum[v] <= 0 || denom[v] <= 0) continue;
    scores[v] = (reached[v] / denom[v]) * (reached[v] / sum[v]);
  }
  return scores;
}

/**
 * Harmonic closeness: the sum of reciprocal distances, which needs no
 * correction because unreachable nodes simply contribute nothing.
 *
 * Exact, and deliberately not sampled the way `closeness` above is. The whole
 * character of this measure is that it weights near neighbours heavily, and a
 * sample of a few hundred sources reaches a vanishing share of any one node's
 * near neighbourhood as the graph grows: measured on a large ring the estimate
 * came out more than twice the true value, whatever the sampler. Approximating
 * away the near neighbours is approximating away the measure. So this one is
 * O(n(n+m)) on purpose, and belongs in the worker rather than on a render path.
 */
export function harmonic(n: number, from: Distances, watch?: Watch): Float64Array {
  const scores = new Float64Array(n);
  for (let v = 0; v < n; v++) {
    watch?.(v / n);
    const dist = from(v);
    let sum = 0;
    for (let w = 0; w < n; w++) {
      if (dist[w] > 0) sum += 1 / dist[w];
    }
    scores[v] = n > 1 ? sum / (n - 1) : 0;
  }
  return scores;
}

/**
 * The leading eigenvector of the undirected adjacency matrix, scaled to
 * max = 1. In a graph of several parts only the most tightly knit one scores;
 * the rest are 0.
 */
export function eigenvector(u: Undirected, budget = PAGE_BUDGET): Settling {
  const { n, neighbors } = u;
  let entries = n;
  for (const list of neighbors) entries += list.length;
  return leadingVector(n, entries, budget, (x, out) => {
    for (let v = 0; v < n; v++) {
      let sum = 0;
      for (const w of neighbors[v]) sum += x[w];
      out[v] = sum;
    }
  });
}

export const PAGERANK_DAMPING = 0.85;

/**
 * PageRank over the directed, weighted graph. Nodes with no outgoing edges
 * would otherwise leak rank out of the system, so their mass is redistributed
 * uniformly each iteration; the result sums to 1.
 */
export function pagerank(graph: MetricGraph, damping = PAGERANK_DAMPING): Float64Array {
  const d = directed(weighted(graph));
  const n = d.n;
  if (n === 0) return new Float64Array(0);

  let rank = new Float64Array(n).fill(1 / n);
  let next = new Float64Array(n);

  for (let iter = 0; iter < 100; iter++) {
    next.fill(0);
    let dangling = 0;
    for (let v = 0; v < n; v++) {
      if (d.outStrength[v] === 0) {
        dangling += rank[v];
        continue;
      }
      const targets = d.out[v];
      const weights = d.outWeight[v];
      for (let i = 0; i < targets.length; i++) {
        next[targets[i]] += (rank[v] * weights[i]) / d.outStrength[v];
      }
    }

    const teleport = (1 - damping) / n + (damping * dangling) / n;
    let diff = 0;
    for (let v = 0; v < n; v++) {
      const value = teleport + damping * next[v];
      diff += Math.abs(value - rank[v]);
      next[v] = value;
    }
    [rank, next] = [next, rank];
    if (diff < 1e-9) break;
  }
  return rank;
}

export interface Hits {
  hubs: Float64Array;
  authorities: Float64Array;
  settled: boolean;
}

/**
 * HITS: a good hub points at good authorities, a good authority is pointed at
 * by good hubs. Both vectors are scaled so the largest score is 1, which makes
 * them readable next to each other. Only meaningful on directed data; on a
 * fully reciprocal graph both collapse to eigenvector centrality.
 */
export function hits(graph: MetricGraph, budget = PAGE_BUDGET): Hits {
  const d = directed(weighted(graph));
  const authorities = new Float64Array(d.n);
  const pointFrom = (hubs: Float64Array) => {
    authorities.fill(0);
    for (let v = 0; v < d.n; v++) {
      const targets = d.out[v];
      const weights = d.outWeight[v];
      for (let i = 0; i < targets.length; i++) authorities[targets[i]] += hubs[v] * weights[i];
    }
  };

  const cost = d.n + 2 * graph.source.length;
  const { scores: hubs, settled } = leadingVector(d.n, cost, budget, (x, out) => {
    pointFrom(x);
    for (let v = 0; v < d.n; v++) {
      const targets = d.out[v];
      const weights = d.outWeight[v];
      let sum = 0;
      for (let i = 0; i < targets.length; i++) sum += authorities[targets[i]] * weights[i];
      out[v] = sum;
    }
  });
  pointFrom(hubs);
  scaleToMax(authorities);
  return { hubs, authorities, settled };
}

/** Steps `leadingVector` may spend on the page's own thread, about half a second's worth. */
export const PAGE_BUDGET = 5e7;
/**
 * And in the worker, where nobody is held up: some ten seconds. Sparse graphs
 * of 200,000 edges mostly settle in under five.
 */
export const WORKER_BUDGET = 1e9;
/** How far off an eigenvector the answer may be, as a share of its eigenvalue. */
const SOLVER_TOLERANCE = 1e-10;

export interface Settling {
  scores: Float64Array;
  /**
   * False when the budget ran out first. The scores are then only as far as the
   * climb got, and on a large grid or a long chain even the top node is wrong.
   */
  settled: boolean;
}

/**
 * The eigenvector of the largest eigenvalue, scaled so its largest entry is 1,
 * for a symmetric matrix with no negative entries. `multiply` writes the matrix
 * times `x` into `out`, and `cost` is roughly how many steps that takes.
 *
 * Multiplying over and over is the usual way, and it has two faults. On a graph
 * that splits into two sides with edges only between them, every tree included,
 * it flips between two answers and never settles. On a long path, or two
 * clusters of nearly the same strength, it takes tens of thousands of passes.
 * This is a conjugate gradient climb instead: each pass turns `x` towards the
 * search direction by the angle that the matrix stretches most, and tens of
 * passes do for most graphs.
 */
function leadingVector(
  n: number,
  cost: number,
  budget: number,
  multiply: (x: Float64Array, out: Float64Array) => void,
): Settling {
  const x = new Float64Array(n).fill(1 / Math.sqrt(n));
  const ax = new Float64Array(n);
  const step = new Float64Array(n);
  const aStep = new Float64Array(n);
  multiply(x, ax);

  const passes = Math.max(100, Math.floor(budget / cost));
  let settled = false;
  let lastError = 0;
  for (let pass = 0; pass < passes; pass++) {
    const value = dot(x, ax);
    let error = 0;
    for (let i = 0; i < n; i++) error += (ax[i] - value * x[i]) ** 2;
    if (Math.sqrt(error) <= SOLVER_TOLERANCE * value) {
      settled = true;
      break;
    }

    // Uphill from here, plus a share of the direction taken last time.
    const carry = lastError === 0 ? 0 : error / lastError;
    lastError = error;
    for (let i = 0; i < n; i++) step[i] = ax[i] - value * x[i] + carry * step[i];
    // Rounding lets a little of `x` back in, and the turn needs a right angle.
    const lean = dot(step, x);
    for (let i = 0; i < n; i++) step[i] -= lean * x[i];
    const length = Math.sqrt(dot(step, step));
    if (length === 0) break;
    multiply(step, aStep);

    const across = dot(x, aStep) / length;
    const along = dot(step, aStep) / length ** 2;
    const angle = Math.atan2(2 * across, value - along) / 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const axi = ax[i];
      x[i] = cos * xi + (sin * step[i]) / length;
      ax[i] = cos * axi + (sin * aStep[i]) / length;
      step[i] = cos * step[i] - sin * xi * length;
    }
  }

  scaleToMax(ax);
  // Anything smaller than the answer is accurate to is really a zero.
  for (let i = 0; i < n; i++) if (ax[i] < 1e-9) ax[i] = 0;
  return { scores: ax, settled };
}

function dot(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function scaleToMax(v: Float64Array): void {
  let max = 0;
  for (let i = 0; i < v.length; i++) max = Math.max(max, v[i]);
  if (max === 0) return;
  for (let i = 0; i < v.length; i++) v[i] /= max;
}

export type CentralityKind =
  | "degree"
  | "betweenness"
  | "closeness"
  | "eigenvector"
  | "harmonic"
  | "pagerank";

export const CENTRALITY_NAMES: Record<CentralityKind, string> = {
  degree: "Degree",
  betweenness: "Betweenness",
  closeness: "Closeness",
  eigenvector: "Eigenvector",
  harmonic: "Harmonic closeness",
  pagerank: "PageRank",
};

/** Whether a ranking of `n` nodes is worked out from a sample of them. */
export function isEstimate(kind: CentralityKind, n: number): boolean {
  return (kind === "betweenness" || kind === "closeness") && n > SAMPLE_LIMIT;
}

/** Per-node centrality scores over the metric graph. */
export function centrality(graph: MetricGraph, kind: CentralityKind, watch?: Watch): Float64Array {
  if (kind === "pagerank") return pagerank(graph);
  if (kind === "degree") return degree(graph);
  const u = undirected(graph);
  switch (kind) {
    case "betweenness":
      return betweenness(u, watch);
    case "closeness":
      return closeness(u.n, inSteps(u), watch);
    case "harmonic":
      return harmonic(u.n, inSteps(u), watch);
    case "eigenvector":
      return eigenvector(u).scores;
  }
}

/** The three that go by shortest paths, by the length of the edges. */
export function centralityByLength(
  lengths: EdgeLengths,
  kind: "betweenness" | "closeness" | "harmonic",
  watch?: Watch,
): Float64Array {
  if (kind === "betweenness") return betweennessByLength(lengths, watch);
  return (kind === "closeness" ? closeness : harmonic)(lengths.n, byLength(lengths), watch);
}

/** The same, with a time limit on the one that has to settle and whether it did. */
export function rank(graph: MetricGraph, kind: CentralityKind, budget = PAGE_BUDGET): Settling {
  return kind === "eigenvector"
    ? eigenvector(undirected(graph), budget)
    : { scores: centrality(graph, kind), settled: true };
}
