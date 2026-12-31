import type { BaseGraph, Column, Row } from "../../types";
import { cellToId } from "../cells";
import { incidenceOf } from "../graphIndex";
import { numbersIn } from "../parse";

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

/**
 * By a group that each node is in, given as an index below `groups`: the share
 * of edges that stay inside a group, set against the share that would if the
 * same ends were joined at random.
 */
export function groupMixing(groups: number): Mixing {
  const ends = new Float64Array(groups);
  let edges = 0;
  let inside = 0;
  return {
    add(one, other) {
      edges++;
      ends[one]++;
      ends[other]++;
      if (one === other) inside++;
    },
    result() {
      // Both shares times the same whole number, so that a zero is really one.
      const all = 4 * edges * edges;
      let byChance = 0;
      for (const count of ends) byChance += count * count;
      return byChance === all ? null : (4 * edges * inside - byChance) / (all - byChance);
    },
  };
}

/**
 * Whether a column puts nodes into groups. One that says something else of
 * nearly every node, such as a name, has none for an edge to stay inside. The
 * nodes it says nothing of don't count, or a name would pass where most have
 * none.
 */
export function hasGroups(rows: Row[], column: string): boolean {
  const counts = new Map<string, number>();
  let filled = 0;
  for (const row of rows) {
    const name = cellToId(row[column]);
    if (name === null) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
    filled++;
  }
  let alone = 0;
  for (const count of counts.values()) if (count === 1) alone++;
  return filled > 0 && alone <= filled / 2;
}

export interface Likeness {
  value: number | null;
  /** Edges between two nodes that both have something in the column. */
  compared: number;
  /** Nodes with nothing in the column. An edge to one of them is not counted. */
  leftOut: number;
}

/**
 * Whether edges join nodes that are alike in a column of the node table: by
 * its numbers in a number column, and otherwise by its values as groups.
 *
 * networkx makes a group of the nodes that have no value. Here they are left
 * out, since nothing says that two of them are alike.
 *
 * One pass over the nodes and one over the edges, by the index that the count of
 * components has built already, so a panel can ask for it as it renders.
 */
export function likeness(graph: BaseGraph, column: Column): Likeness {
  const n = graph.nodes.length;
  const values = new Float64Array(n).fill(NaN);
  let leftOut = 0;
  const groups = new Map<string, number>();
  const groupOf = (name: string | null): number | null => {
    if (name === null) return null;
    let group = groups.get(name);
    if (group === undefined) groups.set(name, (group = groups.size));
    return group;
  };
  const read = numbersIn(column);
  for (let v = 0; v < n; v++) {
    const cell = graph.nodes[v].row[column.name];
    const value = column.type === "number" ? read(cell) : groupOf(cellToId(cell));
    if (value === null) leftOut++;
    else values[v] = value;
  }

  const mixing = column.type === "number" ? numberMixing() : groupMixing(groups.size);
  let compared = 0;
  const { offsets, neighbor, forward } = incidenceOf(graph);
  for (let v = 0; v < n; v++) {
    if (isNaN(values[v])) continue;
    for (let p = offsets[v]; p < offsets[v + 1]; p++) {
      const other = values[neighbor[p]];
      if (forward[p] === 0 || isNaN(other)) continue;
      mixing.add(values[v], other);
      compared++;
    }
  }
  return { value: mixing.result(), compared, leftOut };
}
