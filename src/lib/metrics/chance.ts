import { louvain } from "./community";
import { leiden } from "./leiden";
import { SAMPLE_LIMIT, undirected, type MetricGraph } from "./model";
import { clustering, degreeMixing, pathLengths, reciprocity } from "./structure";

/**
 * A graph's figures set against those of random graphs in which every node has
 * as many connections as it has here, in and out separately where edges have a
 * direction. Two nodes are joined at most once, and none to itself.
 *
 * The random graphs come from swapping the ends of two edges drawn at random,
 * a-b and c-d becoming a-d and c-b, unless that would join two nodes twice or
 * one to itself. A swap that can't be made still counts as a step. Walking until
 * so many swaps have been made instead, as networkx does, would favour the
 * graphs that have more ways out of them (Milo et al. 2003, arXiv
 * cond-mat/0312028; Fosdick et al. 2018, SIAM Review 60, 315). igraph takes 10
 * steps for each edge unless told otherwise. The first walk here goes on until it
 * has made 10 swaps for each, which takes longer where many can't be made, and
 * the other walks all take as many steps as that one did.
 *
 * In a directed graph, swaps alone can't turn a ring of three around whose nodes
 * are all joined to the rest of the graph in the same way. LaMar (2009, arXiv
 * 0912.3834) shows that the graphs they can't reach are the ones they can with
 * such rings turned, and none of the figures here changes with that.
 *
 * The walks start where the first one ended, and not at the graph itself. A swap
 * is as likely to be made as unmade, so the graph is then one walk away from that
 * place like all the others. If it is random too, any of them is as likely to
 * have the highest figure, even where the walks are too short to forget where
 * they started (Besag and Clifford 1989, Biometrika 76, 633).
 *
 * Where every edge goes from one kind of node to another, random graphs that mix
 * the two have triangles and shortcuts that this one can't have, whatever else is
 * true of it. So where the kinds are known, only ends of the same kind are
 * swapped, which still reaches every graph that keeps them apart (Ryser 1957,
 * Canadian Journal of Mathematics 9, 371). In a directed graph whose edges all go
 * from the one kind to the other, no swap could mix them.
 *
 * Weights are left out, and every edge counts as 1. Swapping the ends of edges
 * keeps each node's number of connections but not what their weights add up to,
 * so weighted figures would differ from the random ones for that alone.
 */

/** How many random graphs to make, when there is time for them. */
export const CHANCE_GRAPHS = 200;
/** With fewer than this, chance puts a figure outside its range too often. */
export const LEAST_GRAPHS = 20;
export const CHANCE_SECONDS = 60;
/** By then it shows how long a graph takes. */
const SECONDS_TO_TELL = 5;

const SWAPS_PER_EDGE = 10;
/** A graph where so many steps don't make those swaps has hardly any to make. */
const MOST_STEPS_PER_EDGE = 1000;
/** Where searching for paths would take most of the time, they are left out. */
const MOST_PATH_STEPS = 5e7;
/** The same figure added up in another order is off by less than this. */
const ROUNDING = 1e-9;

export type ChanceFigureId =
  | "clustering"
  | "reciprocity"
  | "assortativity"
  | "avgPathLength"
  | "louvain"
  | "leiden";

export interface ChanceFigure {
  id: ChanceFigureId;
  real: number;
  /** The ends of the range that the middle 95% of the random graphs are in. */
  low: number;
  high: number;
  /** How many of the random graphs have a figure at least as high, and as low. */
  asHigh: number;
  asLow: number;
}

/** The resolutions that communities are looked for at. */
export interface Resolutions {
  louvain: number;
  leiden: number;
}

export interface ChanceOptions extends Resolutions {
  /**
   * The side of each node, 0 or 1, for an undirected graph whose edges all go
   * from one side to the other, where the random graphs are to keep to that.
   */
  sides?: Int8Array;
}

export interface ChanceResult {
  /** How many random graphs were made. */
  graphs: number;
  /**
   * Why there are fewer than wanted: the time was up, or it looked early on as
   * if it would be long before there were enough, or the graph has too few swaps
   * to make, and then there are none.
   */
  short?: "time" | "slow" | "rigid";
  /** Empty when there are too few random graphs to go by. */
  figures: ChanceFigure[];
  /** Set where the graph is too large to look for paths in all of them. */
  withoutPaths?: true;
}

interface Limits {
  graphs?: number;
  seconds?: number;
  /** Told after each graph what share is done of them or of the time, the larger. */
  onProgress?: (share: number) => void;
}

export function compareWithChance(
  graph: MetricGraph,
  { sides, ...resolutions }: ChanceOptions,
  { graphs = CHANCE_GRAPHS, seconds = CHANCE_SECONDS, onProgress }: Limits = {},
): ChanceResult {
  const started = performance.now();
  const until = started + 1000 * seconds;
  /** Whether, at this pace, not even half of the graphs that it takes will be ready in time. */
  const tooSlow = (made: number, each: number): boolean => {
    const now = performance.now();
    const halfAt = now + each * (LEAST_GRAPHS / 2 - made);
    return now - started > 1000 * SECONDS_TO_TELL && halfAt > until;
  };
  const n = graph.ids.length;
  const m = graph.source.length;
  const withoutPaths = Math.min(n, SAMPLE_LIMIT) * (n + 2 * m) > MOST_PATH_STEPS;
  const figuresOf = (of: MetricGraph): Record<ChanceFigureId, number | null> => ({
    clustering: clustering(undirected(of)),
    reciprocity: reciprocity(of),
    assortativity: degreeMixing(of),
    avgPathLength: withoutPaths ? null : pathLengths(undirected(of)).average,
    louvain: louvain(of, resolutions.louvain).modularity,
    leiden: leiden(of, resolutions.leiden).modularity,
  });

  const plain = { ...graph, weight: new Float64Array(m).fill(1) };
  const random = generator();
  const start = edgesOf(plain, sides);
  let steps = 0;
  let swaps = 0;
  while (swaps < SWAPS_PER_EDGE * m || m === 0) {
    const most = swaps === 0 ? 10_000 + 100 * m : MOST_STEPS_PER_EDGE * m;
    if (steps >= most) return { graphs: 0, short: "rigid", figures: [] };
    if (performance.now() > until) return { graphs: 0, short: "time", figures: [] };
    const more = Math.max(m, 100);
    swaps += swapEnds(start, more, random);
    steps += more;
    const walk = ((performance.now() - started) * SWAPS_PER_EDGE * m) / swaps;
    if (swaps > 0 && tooSlow(0, walk)) return { graphs: 0, short: "slow", figures: [] };
  }

  const real = figuresOf(plain);
  const values = new Map<ChanceFigureId, number[]>();
  for (const id of Object.keys(real) as ChanceFigureId[]) if (real[id] !== null) values.set(id, []);
  let made = 0;
  // The first walk and the figures of the graph itself took as long as one more.
  const making = performance.now();
  while (made < graphs && performance.now() < until) {
    const each = made === 0 ? making - started : (performance.now() - making) / made;
    if (tooSlow(made, each)) return { graphs: made, short: "slow", figures: [] };
    const edges = {
      ...start,
      source: start.source.slice(),
      target: start.target.slice(),
      taken: new Set(start.taken),
    };
    swapEnds(edges, steps, random);
    const figures = figuresOf({ ...plain, source: edges.source, target: edges.target });
    // Only clustering can have no figure here, where no node has two neighbours.
    // Then no pair of them is connected.
    for (const [id, seen] of values) seen.push(figures[id] ?? 0);
    made++;
    const timeLeft = (until - performance.now()) / (1000 * seconds);
    onProgress?.(Math.min(1, Math.max(made / graphs, 1 - timeLeft)));
  }
  return {
    graphs: made,
    figures: made < LEAST_GRAPHS ? [] : [...values].map(([id, v]) => spread(id, real[id] ?? 0, v)),
    ...(made < graphs ? { short: "time" as const } : {}),
    ...(withoutPaths ? { withoutPaths } : {}),
  };
}

/**
 * How many of the lowest and of the highest figures are outside the range. Of
 * all the graphs together, the real one included, each end is then at most 2.5%,
 * or the one at the end where that is less than one.
 */
const outside = (graphs: number): number => Math.max(0, Math.floor(0.025 * (graphs + 1)) - 1);

/** Out of how many graphs one is outside the range by chance, on average. */
export const oneIn = (graphs: number): number =>
  Math.floor((graphs + 1) / (2 * (outside(graphs) + 1)));

function spread(id: ChanceFigureId, real: number, values: number[]): ChanceFigure {
  const sorted = Float64Array.from(values).sort();
  const cut = outside(values.length);
  return {
    id,
    real,
    low: sorted[cut],
    high: sorted[sorted.length - 1 - cut],
    asHigh: values.filter((v) => v >= real - ROUNDING).length,
    asLow: values.filter((v) => v <= real + ROUNDING).length,
  };
}

/** Where a figure is, set against the range of the random ones. */
export function standing({ real, low, high }: ChanceFigure): "above" | "inside" | "below" {
  if (real > high + ROUNDING) return "above";
  return real < low - ROUNDING ? "below" : "inside";
}

/* ---- The random graphs ---- */

interface Edges {
  source: Int32Array;
  target: Int32Array;
  /** A number for each pair of nodes that has an edge. */
  taken: Set<number>;
  pair: (a: number, b: number) => number;
  /** Whether either end of an edge can go with either end of another. */
  turns: boolean;
}

function edgesOf(graph: MetricGraph, sides?: Int8Array): Edges {
  const n = graph.ids.length;
  const pair = graph.undirected
    ? (a: number, b: number) => (a < b ? a * n + b : b * n + a)
    : (a: number, b: number) => a * n + b;
  const taken = new Set<number>();
  graph.source.forEach((s, e) => taken.add(pair(s, graph.target[e])));
  const source = graph.source.slice();
  const target = graph.target.slice();
  if (sides !== undefined) {
    for (let e = 0; e < source.length; e++) {
      if (sides[source[e]] === 1) [source[e], target[e]] = [target[e], source[e]];
    }
  }
  return { source, target, taken, pair, turns: graph.undirected === true && !sides };
}

/** Take so many steps, and say how many swaps they made. */
function swapEnds(edges: Edges, steps: number, random: () => number): number {
  const { source, target, taken, pair, turns } = edges;
  const m = source.length;
  let made = 0;
  for (let step = 0; step < steps; step++) {
    const one = Math.floor(random() * m);
    const other = Math.floor(random() * m);
    // Which end of an undirected edge is written first is up to its file, so
    // both ways of swapping get the same chance.
    const turned = turns && random() < 0.5;
    const a = source[one];
    const b = target[one];
    const c = turned ? target[other] : source[other];
    const d = turned ? source[other] : target[other];
    if (a === d || c === b || one === other) continue;
    const ad = pair(a, d);
    const cb = pair(c, b);
    if (taken.has(ad) || taken.has(cb)) continue;
    taken.delete(pair(a, b));
    taken.delete(pair(c, d));
    taken.add(ad);
    taken.add(cb);
    target[one] = d;
    source[other] = c;
    target[other] = b;
    made++;
  }
  return made;
}

/**
 * Chris Doty-Humphrey's sfc32, always started the same, so that the same graph
 * gets the same answer. The generator behind the Louvain estimate comes round
 * again after four billion numbers, and a large graph uses that many here.
 */
function generator(): () => number {
  let a = 0x9e3779b9;
  let b = 0x243f6a88;
  let c = 0xb7e15162;
  let count = 1;
  const next = () => {
    const sum = (((a + b) | 0) + count) | 0;
    count = (count + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (((c << 21) | (c >>> 11)) + sum) | 0;
    return (sum >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  return next;
}
