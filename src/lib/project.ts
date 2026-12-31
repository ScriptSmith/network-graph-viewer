import type { GraphDoc, Row, Table } from "../types";
import { cellKey, cellToId, edgeKey } from "./cells";
import { docIncidence, type DocIncidence } from "./graphIndex";

/**
 * One-mode projection of a bipartite edge list: keep one side, and link two
 * of its nodes wherever they share a counterpart on the other side, weighted
 * by how many counterparts they share. Sharing goes both ways, so the result is
 * undirected whatever it was made from. A pure `GraphDoc -> GraphDoc`
 * transform, so it lands in the undo history as one step and undo restores
 * the bipartite original.
 *
 * In a directed graph the two sides are the two columns. Without a direction a
 * node can be written on either end, so there they are found from the edges.
 */

/** In an undirected graph, the side whose nodes are written there most. */
export type ProjectionSide = "source" | "target";

/**
 * Ceiling on generated pairs. The work is the sum over counterpart nodes of
 * their degree squared, so one counterpart with ten thousand neighbours means
 * fifty million pairs. A counterpart that would go past what is left of this is
 * skipped whole and counted, rather than silently thinned.
 */
export const PROJECTION_PAIR_LIMIT = 250_000;

/** What the projected edge table and its count column are called. */
export const PROJECTION_TABLE = "Projection";
export const SHARED_COUNT = "Shared count";

export interface ProjectionReport {
  /** Kept-side nodes that made it into the projected document. */
  nodes: number;
  /** Distinct projected links. */
  edges: number;
  /** Counterpart nodes folded in, against how many there were. */
  counterparts: { used: number; total: number };
}

/* ---- The sides of a graph whose edges have no direction ---- */

/**
 * The side of every node, 0 or 1, by a column that tells them apart: one with
 * two values, and the other one across every edge. Null when no column does.
 */
function sidesByColumn(doc: GraphDoc, graph: DocIncidence): Int8Array | null {
  const { ids, index, offsets, neighbor } = graph;
  const says = (column: string): Int8Array | null => {
    const sides = new Int8Array(ids.length).fill(-1);
    const values: string[] = [];
    for (const row of doc.nodes.rows) {
      const node = index.get(cellToId(row[doc.nodeIdColumn]) ?? "");
      const value = cellKey(row[column]);
      // What it says of a node with no edges has no bearing on the sides.
      if (node === undefined || offsets[node] === offsets[node + 1] || value === "") continue;
      if (!values.includes(value) && values.push(value) > 2) return null;
      sides[node] = values.indexOf(value);
    }
    for (let node = 0; node < ids.length; node++) {
      for (let at = offsets[node]; at < offsets[node + 1]; at++) {
        const other = neighbor[at];
        if (other !== node && (sides[node] === -1 || sides[node] === sides[other])) return null;
      }
    }
    asWritten(graph, sides, Int32Array.from(ids.keys()));
    return sides;
  };
  for (const { name } of doc.nodes.columns) {
    const sides = name === doc.nodeIdColumn ? null : says(name);
    if (sides !== null) return sides;
  }
  return null;
}

/**
 * The same by the edges alone, going from node to node and changing sides each
 * time. Null when that comes back to a node from its own side. Each part of the
 * graph can be told only from the way its rows are written.
 */
function sidesByEdges(graph: DocIncidence): Int8Array | null {
  const { ids, offsets, neighbor } = graph;
  const sides = new Int8Array(ids.length).fill(-1);
  const met = new Int32Array(ids.length);
  let end = 0;
  for (let start = 0; start < ids.length; start++) {
    if (sides[start] !== -1) continue;
    const first = end;
    sides[start] = 0;
    met[end++] = start;
    for (let next = first; next < end; next++) {
      const node = met[next];
      for (let at = offsets[node]; at < offsets[node + 1]; at++) {
        const other = neighbor[at];
        if (other === node) continue;
        if (sides[other] === sides[node]) return null;
        if (sides[other] !== -1) continue;
        sides[other] = 1 - sides[node];
        met[end++] = other;
      }
    }
    if (end === first + 1) sides[start] = -1;
    else asWritten(graph, sides, met.subarray(first, end));
  }
  return sides;
}

/** Turn the sides of these nodes round if most of their rows go from 1 to 0. */
function asWritten(graph: DocIncidence, sides: Int8Array, nodes: Int32Array): void {
  let lean = 0;
  for (const node of nodes) {
    if (sides[node] !== 0) continue;
    for (let at = graph.offsets[node]; at < graph.offsets[node + 1]; at++) {
      if (graph.neighbor[at] !== node) lean += graph.forward[at] === 1 ? 1 : -1;
    }
  }
  if (lean >= 0) return;
  for (const node of nodes) if (sides[node] !== -1) sides[node] = 1 - sides[node];
}

/**
 * Which of two sides each node of an undirected graph is on, where every edge
 * goes from one side to the other. Null when it has no such sides. A node with
 * no edges is on neither.
 */
export function bipartiteSides(doc: GraphDoc): ReadonlyMap<string, ProjectionSide> | null {
  const graph = docIncidence(doc);
  const sides = sidesByColumn(doc, graph) ?? sidesByEdges(graph);
  const named = new Map<string, ProjectionSide>();
  sides?.forEach((side, node) => {
    if (side !== -1) named.set(graph.ids[node], side === 0 ? "source" : "target");
  });
  return named.size > 0 ? named : null;
}

/* ---- The projection ---- */

/** The two ends of a row, the one on the kept side first. */
type Ends = (row: Row) => [kept: string | null, other: string | null];

function endsOf(doc: GraphDoc, keep: ProjectionSide): Ends {
  const { source, target } = doc.mapping;
  const read = (row: Row) => [cellToId(row[source]), cellToId(row[target])] as const;
  if (!doc.undirected) {
    return (row) => {
      const [from, to] = read(row);
      return keep === "source" ? [from, to] : [to, from];
    };
  }
  const sides = bipartiteSides(doc);
  if (sides === null) throw new Error("This graph has no two sides to keep one of.");
  return (row) => {
    const [from, to] = read(row);
    if (from === null || to === null || from === to) return [null, null];
    return sides.get(from) === keep ? [from, to] : [to, from];
  };
}

/** Distinct kept-side neighbours per counterpart node, in first-seen order. */
function counterpartNeighbours(doc: GraphDoc, ends: Ends): Map<string, string[]> {
  const neighbours = new Map<string, string[]>();
  const seen = new Map<string, Set<string>>();
  for (const row of doc.edges.rows) {
    const [kept, other] = ends(row);
    if (kept === null || other === null) continue;
    let members = seen.get(other);
    if (!members) {
      members = new Set();
      seen.set(other, members);
      neighbours.set(other, []);
    }
    if (!members.has(kept)) {
      members.add(kept);
      (neighbours.get(other) as string[]).push(kept);
    }
  }
  return neighbours;
}

export function projectBipartite(
  doc: GraphDoc,
  keep: ProjectionSide,
  pairLimit = PROJECTION_PAIR_LIMIT,
): { doc: GraphDoc; report: ProjectionReport } {
  const ends = endsOf(doc, keep);
  const neighbours = counterpartNeighbours(doc, ends);

  // Pairs are keyed by the kept ids' global first-appearance order, so the
  // same pair met under two counterparts lands on one link whichever way
  // each counterpart happened to list it.
  const appearance = new Map<string, number>();
  for (const kept of neighbours.values()) {
    for (const id of kept) {
      if (!appearance.has(id)) appearance.set(id, appearance.size);
    }
  }

  const counts = new Map<string, { a: string; b: string; count: number }>();
  let budget = pairLimit;
  let used = 0;
  for (const kept of neighbours.values()) {
    const pairs = (kept.length * (kept.length - 1)) / 2;
    // Skipping it whole keeps every written weight exact for the counterparts
    // that were folded in.
    if (pairs > budget) continue;
    budget -= pairs;
    used++;
    for (let i = 0; i < kept.length; i++) {
      for (let j = i + 1; j < kept.length; j++) {
        const flip = (appearance.get(kept[i]) as number) > (appearance.get(kept[j]) as number);
        const a = flip ? kept[j] : kept[i];
        const b = flip ? kept[i] : kept[j];
        const key = edgeKey(a, b);
        const entry = counts.get(key);
        if (entry) entry.count++;
        else counts.set(key, { a, b, count: 1 });
      }
    }
  }

  const edgeRows: Row[] = [...counts.values()].map(({ a, b, count }) => ({
    Source: a,
    Target: b,
    [SHARED_COUNT]: count,
  }));
  const edges: Table = {
    name: PROJECTION_TABLE,
    columns: [
      { name: "Source", type: "text" },
      { name: "Target", type: "text" },
      { name: SHARED_COUNT, type: "number" },
    ],
    rows: edgeRows,
  };

  // The kept side's node rows survive with their attributes; the other side's
  // rows have nothing to attach to any more and go.
  const keptIds = new Set<string>();
  for (const row of doc.edges.rows) {
    const [kept] = ends(row);
    if (kept !== null) keptIds.add(kept);
  }
  const nodeRows = doc.nodes.rows.filter((row) => {
    const id = cellToId(row[doc.nodeIdColumn]);
    return id !== null && keptIds.has(id);
  });
  const nodes: Table = { ...doc.nodes, rows: nodeRows };

  const projected: GraphDoc = {
    name: doc.name,
    edges,
    nodes,
    nodeIdColumn: doc.nodeIdColumn,
    mapping: { source: "Source", target: "Target", attrs: [SHARED_COUNT] },
    nodesDeclared: true,
    undirected: true,
  };

  return {
    doc: projected,
    report: {
      nodes: nodeRows.length,
      edges: edgeRows.length,
      counterparts: { used, total: neighbours.size },
    },
  };
}
