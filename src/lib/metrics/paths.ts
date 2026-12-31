import {
  buildUndirected,
  undirected,
  weighted,
  type MetricGraph,
  type WeightMeaning,
} from "./model";

/**
 * Shortest paths where an edge has a length, for the measures that otherwise
 * count steps. The user says what the weight means: an edge is 1 / weight long
 * where a larger weight is closer, and as long as its weight where a larger
 * one is further apart.
 *
 * What a pair with several edges comes to follows from that. How strong two
 * ties are together is their sum, so the two directions add up before the
 * division, as they do for the other measures that ignore direction. How far
 * apart two nodes are is the shorter of two ways, never the sum.
 *
 * A weight of 0 is no tie at all where larger is closer, and the edge is left
 * out. Where larger is further it is no distance: see `shortestPaths`.
 */
export interface EdgeLengths {
  n: number;
  /** Node v's edges are those from `first[v]` up to `first[v + 1]`. */
  first: Int32Array;
  to: Int32Array;
  length: Float64Array;
}

export function edgeLengths(graph: MetricGraph, means: WeightMeaning): EdgeLengths {
  const usable = weighted(graph);
  const { n, neighbors, weights } =
    means === "closer"
      ? undirected(usable)
      : buildUndirected({ ...usable, weight: usable.distance ?? usable.weight }, Math.min);

  const first = new Int32Array(n + 1);
  const to: number[] = [];
  const length: number[] = [];
  for (let v = 0; v < n; v++) {
    for (let i = 0; i < neighbors[v].length; i++) {
      const long = means === "closer" ? 1 / weights[v][i] : weights[v][i];
      if (!isFinite(long)) continue;
      to.push(neighbors[v][i]);
      length.push(long);
    }
    first[v + 1] = to.length;
  }
  return { n, first, to: Int32Array.from(to), length: Float64Array.from(length) };
}

/**
 * How far apart two lengths may be and still count as equal, as a share of the
 * shorter. Adding the same lengths up in another order, or 0.1 and 0.2 against
 * 0.3, comes out a digit or two off in the sixteenth place. Compared exactly,
 * as networkx does, one of two equally short routes is lost at random. It takes
 * routes that really differ for equal only where weights are a factor of about
 * 1e12 apart.
 */
const SAME = 1e-12;

const alike = (a: number, b: number): boolean => Math.abs(a - b) <= SAME * Math.min(a, b);

/** For each node, one that stands for all in the same place, or null if none are. */
function spots({ n, first, to, length }: EdgeLengths): Int32Array | null {
  if (!length.includes(0)) return null;
  const spot = new Int32Array(n).fill(-1);
  for (let start = 0; start < n; start++) {
    if (spot[start] !== -1) continue;
    spot[start] = start;
    const queue = [start];
    for (const v of queue) {
      for (let i = first[v]; i < first[v + 1]; i++) {
        if (length[i] !== 0 || spot[to[i]] !== -1) continue;
        spot[to[i]] = start;
        queue.push(to[i]);
      }
    }
  }
  return spot;
}

export interface PathTree {
  /** How far each node is from the source, and -1 where there is no way to it. */
  dist: Float64Array;
  /** The nodes there is a way to, nearest first, as far as `reached`. */
  order: Int32Array;
  reached: number;
  /** Where each of those comes in the order. */
  place: Int32Array;
  /** Whether a shortest route to `w` can arrive along an edge from `v`. */
  leadsTo(v: number, w: number, length: number): boolean;
}

/**
 * Dijkstra's algorithm, from one source at a time. The tree it returns is the
 * same object each time, filled in again.
 *
 * An edge of length 0 is taken as one too short to measure. Of two routes that
 * are equally long, the one with fewer such edges is the shorter. Without that
 * there would be shortest routes going round in circles between nodes that are
 * in one place, and no way to count them. networkx asks for lengths above 0.
 */
export function shortestPaths(lengths: EdgeLengths): (source: number) => PathTree {
  const { n, first, to, length } = lengths;
  const dist = new Float64Array(n);
  /** How many edges of length 0 the shortest route to a node has. */
  const zeros = new Int32Array(n);
  const order = new Int32Array(n);
  const place = new Int32Array(n);

  // Nodes in one place are equally far from anywhere. Their distances have to be
  // the same number, not only alike, or rounding decides which of them is first.
  const spot = spots(lengths);
  const spotDist = new Float64Array(spot === null ? 0 : n);

  // A binary heap of the nodes seen and not settled, nearest on top, and where
  // in it each one is.
  const heap = new Int32Array(n);
  const slot = new Int32Array(n);
  let size = 0;
  const isNearer = (a: number, b: number) =>
    dist[a] < dist[b] || (dist[a] === dist[b] && zeros[a] < zeros[b]);
  const rise = (v: number) => {
    let at = slot[v];
    while (at > 0) {
      const above = (at - 1) >> 1;
      if (!isNearer(v, heap[above])) break;
      heap[at] = heap[above];
      slot[heap[at]] = at;
      at = above;
    }
    heap[at] = v;
    slot[v] = at;
  };
  const takeNearest = (): number => {
    const top = heap[0];
    const v = heap[--size];
    let at = 0;
    while (true) {
      let below = 2 * at + 1;
      if (below >= size) break;
      if (below + 1 < size && isNearer(heap[below + 1], heap[below])) below++;
      if (!isNearer(heap[below], v)) break;
      heap[at] = heap[below];
      slot[heap[at]] = at;
      at = below;
    }
    heap[at] = v;
    slot[v] = at;
    return top;
  };

  const tree: PathTree = {
    dist,
    order,
    reached: 0,
    place,
    leadsTo: (v, w, long) =>
      place[v] < place[w] &&
      alike(dist[v] + long, dist[w]) &&
      zeros[v] + (long === 0 ? 1 : 0) === zeros[w],
  };

  return (source) => {
    dist.fill(-1);
    place.fill(-1);
    spotDist.fill(-1);
    if (spot !== null) spotDist[spot[source]] = 0;
    dist[source] = 0;
    zeros[source] = 0;
    heap[0] = source;
    slot[source] = 0;
    size = 1;
    let reached = 0;
    while (size > 0) {
      const v = takeNearest();
      place[v] = reached;
      order[reached++] = v;
      for (let i = first[v]; i < first[v + 1]; i++) {
        const w = to[i];
        if (place[w] !== -1) continue;
        let far = dist[v] + length[i];
        if (spot !== null) {
          const held = spotDist[spot[w]];
          if (held !== -1 && alike(far, held)) far = held;
          else if (held === -1 || far < held) spotDist[spot[w]] = far;
        }
        const none = zeros[v] + (length[i] === 0 ? 1 : 0);
        if (dist[w] === -1) slot[w] = size++;
        else if (alike(far, dist[w]) ? none >= zeros[w] : far > dist[w]) continue;
        dist[w] = far;
        zeros[w] = none;
        rise(w);
      }
    }
    tree.reached = reached;
    return tree;
  };
}
