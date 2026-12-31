import {
  aggregate,
  compact,
  DEFAULT_RESOLUTION,
  modularity,
  orderBySize,
  toLevel,
  type Communities,
  type Level,
} from "./community";
import type { MetricGraph } from "./model";

/**
 * The Leiden algorithm (Traag, Waltman and van Eck, 2019). It looks for groups
 * of high modularity as Louvain does, and differs in one step. Louvain
 * collapses each group into a single node, and a node that held a group
 * together can leave it later on, which leaves a group in two pieces. Leiden
 * first splits each group into parts that are well connected inside, and
 * collapses those instead. They start out in the group they came from, and can
 * leave it one by one.
 *
 * Every group it returns is connected. The published algorithm draws lots to
 * choose which nodes to put together in the splitting step. This one takes the
 * best choice, and goes through the nodes in index order, so that the same
 * graph always gives the same groups.
 */

/** Runs of the whole thing, each from where the last one ended. */
const MAX_ROUNDS = 10;
const MAX_PASSES = 50;
/** A gain below this share of a node's own weight is rounding. */
const ROUNDING = 1e-12;

export function leiden(graph: MetricGraph, resolution = DEFAULT_RESOLUTION): Communities {
  const base = toLevel(graph);
  let community: Int32Array = Int32Array.from({ length: base.n }, (_, i) => i);
  // With no edges there is nothing to go by, and every node is on its own.
  for (let round = 0; base.m2 > 0 && round < MAX_ROUNDS; round++) {
    const { mapping } = compact(improve(base, community, resolution), base.n);
    if (mapping.every((c, v) => c === community[v])) break;
    community = mapping;
  }
  const { communities, count } = orderBySize(connectedParts(base, community), base.n);
  return { communities, communityCount: count, modularity: modularity(graph, communities) };
}

/** One run over ever coarser graphs, starting from the communities given. */
function improve(base: Level, start: Int32Array, resolution: number): Int32Array {
  let level = base;
  let community: Int32Array = start.slice();
  /** Which node of the current level each original node is part of. */
  const within = Int32Array.from({ length: base.n }, (_, i) => i);

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    moveNodes(level, community, resolution);
    const parts = compact(refine(level, community, resolution), level.n);
    if (parts.count === level.n) break;

    const next = new Int32Array(parts.count);
    for (let v = 0; v < level.n; v++) next[parts.mapping[v]] = community[v];
    for (let v = 0; v < base.n; v++) within[v] = parts.mapping[within[v]];
    community = compact(next, parts.count).mapping;
    level = aggregate(level, parts.mapping, parts.count);
  }
  return within.map((v) => community[v]);
}

/**
 * Move nodes to the community that gains most, or to one of their own, until
 * none can gain. Only the neighbours of a node that moved are looked at again.
 */
function moveNodes(level: Level, community: Int32Array, resolution: number): void {
  const { n, neighbors, weights, k, m2 } = level;
  const total = new Float64Array(n);
  const size = new Int32Array(n);
  for (let v = 0; v < n; v++) {
    total[community[v]] += k[v];
    size[community[v]]++;
  }
  const empty: number[] = [];
  for (let c = n - 1; c >= 0; c--) if (size[c] === 0) empty.push(c);

  const queue = Int32Array.from({ length: n }, (_, i) => i);
  const isQueued = new Uint8Array(n).fill(1);
  const toCommunity = new Float64Array(n);
  let waiting = n;
  for (let step = 0; waiting > 0 && step < MAX_PASSES * n; step++) {
    const v = queue[step % n];
    waiting--;
    isQueued[v] = 0;
    const home = community[v];
    total[home] -= k[v];
    if (--size[home] === 0) {
      empty.push(home);
      total[home] = 0;
    }

    const near = neighbors[v];
    for (let i = 0; i < near.length; i++) toCommunity[community[near[i]]] += weights[v][i];
    const gainOf = (c: number) => toCommunity[c] - (resolution * total[c] * k[v]) / m2;
    const enough = ROUNDING * k[v];
    let best = home;
    let bestGain = gainOf(home);
    for (let i = 0; i < near.length; i++) {
      // An edge that carries nothing is no way into a community.
      const gain = weights[v][i] > 0 ? gainOf(community[near[i]]) : -Infinity;
      if (gain > bestGain + enough) {
        best = community[near[i]];
        bestGain = gain;
      }
    }
    // On its own it neither gains nor loses.
    if (bestGain < -enough) best = empty[empty.length - 1];
    for (const w of near) toCommunity[community[w]] = 0;

    if (size[best]++ === 0) empty.pop();
    total[best] += k[v];
    if (best === home) continue;
    community[v] = best;
    for (const w of near) {
      if (isQueued[w] || community[w] === best) continue;
      queue[(step + 1 + waiting++) % n] = w;
      isQueued[w] = 1;
    }
  }
}

/**
 * Split each community into parts, starting from single nodes. A node joins a
 * part only along an edge, only while it is on its own, and only if both it and
 * the part are tied to the rest of their community at least as closely as
 * chance would have it.
 */
function refine(level: Level, community: Int32Array, resolution: number): Int32Array {
  const { n, neighbors, weights, k, m2 } = level;
  const part = Int32Array.from({ length: n }, (_, i) => i);
  const size = new Int32Array(n).fill(1);
  const total = k.slice();
  const ofCommunity = new Float64Array(n);
  /** Weight between a part and the rest of its community. */
  const outward = new Float64Array(n);
  for (let v = 0; v < n; v++) {
    ofCommunity[community[v]] += k[v];
    for (let i = 0; i < neighbors[v].length; i++) {
      if (community[neighbors[v][i]] === community[v]) outward[v] += weights[v][i];
    }
  }
  const isTied = (p: number, whole: number) =>
    outward[p] >= (resolution * total[p] * (whole - total[p])) / m2 - ROUNDING * total[p];

  const toPart = new Float64Array(n);
  for (let v = 0; v < n; v++) {
    const whole = ofCommunity[community[v]];
    if (size[part[v]] !== 1 || !isTied(v, whole)) continue;
    const near = neighbors[v];
    for (let i = 0; i < near.length; i++) {
      if (community[near[i]] === community[v]) toPart[part[near[i]]] += weights[v][i];
    }
    let best = v;
    let bestGain = ROUNDING * k[v];
    for (const w of near) {
      const p = part[w];
      if (community[w] !== community[v] || !isTied(p, whole)) continue;
      const gain = toPart[p] - (resolution * total[p] * k[v]) / m2;
      if (gain > bestGain) {
        best = p;
        bestGain = gain;
      }
    }
    if (best !== v) {
      part[v] = best;
      size[best]++;
      size[v] = 0;
      total[best] += k[v];
      outward[best] += outward[v] - 2 * toPart[best];
    }
    for (const w of near) toPart[part[w]] = 0;
  }
  return part;
}

/**
 * Each community that is in several pieces as several. A run that has settled
 * leaves none, so this is for one that was cut off, or that rounding misled. An
 * edge that carries nothing doesn't connect.
 */
function connectedParts({ n, neighbors, weights }: Level, community: Int32Array): Int32Array {
  const part = new Int32Array(n).fill(-1);
  for (let start = 0; start < n; start++) {
    if (part[start] !== -1) continue;
    part[start] = start;
    const queue = [start];
    for (const v of queue) {
      for (let i = 0; i < neighbors[v].length; i++) {
        const w = neighbors[v][i];
        if (part[w] !== -1 || community[w] !== community[v] || !(weights[v][i] > 0)) continue;
        part[w] = start;
        queue.push(w);
      }
    }
  }
  return part;
}
