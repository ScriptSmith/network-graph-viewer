/**
 * Newman's assortativity: whether edges join nodes that are alike, from 1 when
 * they always do, through 0 when it is chance, down to -1.
 *
 * Each edge is taken both ways round, so which end it was written from says
 * nothing. igraph does the same when told to ignore direction. networkx and
 * igraph otherwise compare what the sources have with what the targets have,
 * and in a directed graph use the out-degree of one and the in-degree of the
 * other. That has no answer for any hierarchy, where every target has an
 * in-degree of 1, and it can call a boss and a report alike whose numbers are
 * always the same distance apart. Two nodes joined in both directions are two
 * edges, as they are in the degree shown beside this.
 */
export interface Mixing {
  add(one: number, other: number): void;
  /** Null when there is nothing to compare: no edges, or every end the same. */
  result(): number | null;
}

/**
 * By a number that each node has: the correlation between the two ends of an
 * edge. With each edge both ways round that is how far the middles of the edges
 * are spread, less the spread within an edge, as a share of the two together.
 */
export function numberMixing(): Mixing {
  let edges = 0;
  let mean = 0;
  let between = 0;
  let within = 0;
  return {
    add(one, other) {
      const middle = one / 2 + other / 2;
      const off = middle - mean;
      mean += off / ++edges;
      between += off * (middle - mean);
      within += (one / 2 - other / 2) ** 2;
    },
    result() {
      const r = (between - within) / (between + within);
      // Rounding leaves a trace where the two cancel out.
      return isFinite(r) ? (Math.abs(r) < 1e-12 ? 0 : r) : null;
    },
  };
}
