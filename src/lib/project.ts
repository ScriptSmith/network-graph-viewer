import type { BaseGraph, GraphDoc, Row, Table } from "../types";
import { cellKey, cellToId, edgeKey } from "./cells";
import { counted as countOf, formatMetric } from "./format";
import { endpointId } from "./graph";
import { docIncidence, type DocIncidence } from "./graphIndex";
import { LOW_CHANCE, sharingChances, type NoChances, type SharingChances } from "./sdsm";

/**
 * One-mode projection of a bipartite edge list: keep one side, and link two
 * of its nodes wherever they share a counterpart on the other side, weighted
 * by how many counterparts they share. Sharing goes both ways, so the result is
 * undirected whatever it was made from. Nodes with many links share a few by
 * luck alone, so a link also gets the chance of that: see `sdsm.ts`.
 *
 * A pure `GraphDoc -> GraphDoc` transform, so it lands in the undo history as
 * one step and undo restores the bipartite original.
 *
 * In a directed graph the two sides are the two columns. Without a direction a
 * node can be written on either end, so there they are found from the edges.
 */

/** In an undirected graph, the side whose nodes are written there most. */
export type ProjectionSide = "source" | "target";

/**
 * Ceiling on generated pairs. The work is the sum over counterpart nodes of
 * their degree squared, so one counterpart with ten thousand neighbours means
 * fifty million pairs. Those with the fewest links are taken first, so that as
 * many as possible fit, and the rest are skipped whole and counted rather than
 * silently thinned. Between two with as many links their ids decide, and never
 * the order of the rows.
 */
export const PROJECTION_PAIR_LIMIT = 250_000;

/** What the projected edge table and its count column are called. */
export const PROJECTION_TABLE = "Projection";
export const SHARED_COUNT = "Shared count";
/** The chance that two nodes with as many links would share so many or more. */
export const SHARED_CHANCE = "Chance of as many";

export interface ProjectionReport {
  /** Kept-side nodes that made it into the projected document. */
  nodes: number;
  /** Distinct projected links. */
  edges: number;
  /**
   * Counterpart nodes folded in, against how many there were. `tied` when one
   * that was skipped has no more links than one that was not.
   */
  counterparts: { used: number; total: number; tied: boolean };
  /** Pairs of nodes that could have shared one, each of them a test by chance. */
  pairs: number;
  /**
   * How many of those pairs get a low chance by luck, by the model's average, or
   * null when that is too much to work out. When the links have no column of
   * chances, this is why.
   */
  chances: { low: number | null } | NoChances;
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
 * graph can be told only from the way its rows are written, so where there are
 * several, whether they agree is a guess.
 */
function sidesByEdges(graph: DocIncidence): { sides: Int8Array; parts: number } | null {
  const { ids, offsets, neighbor } = graph;
  const sides = new Int8Array(ids.length).fill(-1);
  const met = new Int32Array(ids.length);
  let end = 0;
  let parts = 0;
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
    else {
      parts++;
      asWritten(graph, sides, met.subarray(first, end));
    }
  }
  return { sides, parts };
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

export interface Sides {
  /** The side of each node that has an edge. */
  of: ReadonlyMap<string, ProjectionSide>;
  /**
   * How many separate parts the graph is in, where nothing but the way their
   * rows are written says which side of one goes with which of another. 0 when
   * the sides are known.
   */
  guessed: number;
}

/**
 * Which of two sides each node of an undirected graph is on, where every edge
 * goes from one side to the other. Null when it has no such sides. A node with
 * no edges is on neither.
 */
export function bipartiteSides(doc: GraphDoc): Sides | null {
  const graph = docIncidence(doc);
  const told = sidesByColumn(doc, graph);
  const found = told === null ? sidesByEdges(graph) : { sides: told, parts: 1 };
  if (found === null) return null;
  const of = new Map<string, ProjectionSide>();
  found.sides.forEach((side, node) => {
    if (side !== -1) of.set(graph.ids[node], side === 0 ? "source" : "target");
  });
  return of.size > 0 ? { of, guessed: found.parts > 1 ? found.parts : 0 } : null;
}

/**
 * The sides of what is on screen. The whole graph can hold together what the
 * filters take apart, and they can take out the edges that cross no side.
 */
export function sidesShown(doc: GraphDoc, shown: BaseGraph): Sides | null {
  const whole = bipartiteSides(doc);
  if (whole?.guessed === 0) return whole;
  return bipartiteSides({
    ...doc,
    edges: { ...doc.edges, rows: shown.links.flatMap(({ rows }) => rows) },
    nodes: { ...doc.nodes, rows: shown.nodes.map(({ row }) => row) },
  });
}

export interface KindsNearly {
  /** The column that has two values. */
  column: string;
  /** How many of the edges on screen don't go from the one to the other. */
  off: number;
  edges: number;
}

/**
 * The column by which what is on screen would have two sides, but for a tenth of
 * its edges or fewer. The first of those with the fewest that are off, or null.
 */
export function kindsNearly(doc: GraphDoc, { nodes, links }: BaseGraph): KindsNearly | null {
  let best: KindsNearly | null = null;
  for (const { name } of doc.nodes.columns) {
    if (name === doc.nodeIdColumn) continue;
    const kinds = new Map<string, string>();
    const values = new Set<string>();
    for (const { id, row, degree } of nodes) {
      const value = degree > 0 ? cellKey(row[name]) : "";
      if (value === "") continue;
      kinds.set(id, value);
      if (values.add(value).size > 2) break;
    }
    if (values.size !== 2) continue;
    let off = 0;
    for (const { source, target } of links) {
      const kind = kinds.get(endpointId(source));
      if (kind === undefined || !kinds.has(endpointId(target))) off++;
      else if (kind === kinds.get(endpointId(target))) off++;
    }
    if (off > 0 && 10 * off <= links.length && off < (best?.off ?? Infinity)) {
      best = { column: name, off, edges: links.length };
    }
  }
  return best;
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
    return sides.of.get(from) === keep ? [from, to] : [to, from];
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

  const fewestFirst = [...neighbours].sort(
    ([a, some], [b, others]) => some.length - others.length || (a < b ? -1 : 1),
  );
  const counted = new Set<string>();
  let budget = pairLimit;
  for (const [id, { length }] of fewestFirst) {
    // Skipping it whole keeps every written weight exact for the counterparts
    // that were folded in.
    budget -= (length * (length - 1)) / 2;
    if (budget < 0) break;
    counted.add(id);
  }
  const used = counted.size;
  const linksAt = (at: number): number | undefined => fewestFirst[at]?.[1].length;

  const counts = new Map<string, { a: string; b: string; count: number }>();
  for (const [counterpart, kept] of neighbours) {
    if (!counted.has(counterpart)) continue;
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

  const pairs = [...counts.values()];
  const chances = chancesOf(pairs, neighbours, counted, appearance);
  const given = typeof chances === "string" ? null : chances.of;
  const edgeRows: Row[] = pairs.map(({ a, b, count }, i) => ({
    Source: a,
    Target: b,
    [SHARED_COUNT]: count,
    // Three digits are more than a chance is ever read by.
    ...(given !== null ? { [SHARED_CHANCE]: Number(given[i].toPrecision(3)) } : {}),
  }));
  const attrs = given !== null ? [SHARED_COUNT, SHARED_CHANCE] : [SHARED_COUNT];
  const edges: Table = {
    name: PROJECTION_TABLE,
    columns: [
      { name: "Source", type: "text" },
      { name: "Target", type: "text" },
      ...attrs.map((name) => ({ name, type: "number" as const })),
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
    mapping: { source: "Source", target: "Target", attrs },
    nodesDeclared: true,
    undirected: true,
  };

  return {
    doc: projected,
    report: {
      nodes: nodeRows.length,
      edges: edgeRows.length,
      counterparts: {
        used,
        total: neighbours.size,
        tied: used > 0 && linksAt(used - 1) === linksAt(used),
      },
      pairs: (appearance.size * (appearance.size - 1)) / 2,
      chances: typeof chances === "string" ? chances : { low: chances.low },
    },
  };
}

/**
 * How likely each pair is to share so many by luck. Where counterparts were
 * skipped, this is about those that were counted, as the number beside it is.
 * How many links a node has is still taken from all of them.
 */
function chancesOf(
  pairs: { a: string; b: string; count: number }[],
  neighbours: ReadonlyMap<string, string[]>,
  counted: ReadonlySet<string>,
  indexOf: ReadonlyMap<string, number>,
): SharingChances | NoChances {
  const degrees = new Int32Array(indexOf.size);
  for (const kept of neighbours.values()) {
    for (const id of kept) degrees[indexOf.get(id) as number]++;
  }
  const ids = [...neighbours.keys()];
  return sharingChances({
    degrees,
    counterparts: Array.from(neighbours.values(), (kept) => kept.length),
    counted: (at) => counted.has(ids[at]),
    one: pairs.map(({ a }) => indexOf.get(a) as number),
    other: pairs.map(({ b }) => indexOf.get(b) as number),
    shared: pairs.map(({ count }) => count),
  });
}

/** What a projection came to, and what to make of its numbers. */
export function projectionNotice(report: ProjectionReport): string {
  const { used, total, tied } = report.counterparts;
  const said = [
    `Projected ${countOf(report.nodes, "node")} into ${countOf(report.edges, "shared-counterpart link")}.`,
  ];
  if (used < total) {
    said.push(
      `Left out ${countOf(total - used, "counterpart")} of ${total.toLocaleString()}, those with the most links, whose pairs would go past the limit of ${PROJECTION_PAIR_LIMIT.toLocaleString()}. The numbers on the links are about the others alone.`,
    );
    if (tied) said.push("Between those with equally many links, their ids decided.");
  }
  if (report.chances === "large") {
    said.push(
      `The graph is too large to work out how likely each count is by luck, so there is no "${SHARED_CHANCE}" column.`,
    );
  } else if (report.chances === "unsettled") {
    said.push(
      `How likely each count is by luck could not be worked out for the numbers of links in this graph, so there is no "${SHARED_CHANCE}" column.`,
    );
  } else if (LOW_CHANCE * report.pairs >= 1) {
    const { low } = report.chances;
    const cutoff = `a "${SHARED_CHANCE}" of ${LOW_CHANCE} or less`;
    said.push(
      `Each of the ${report.pairs.toLocaleString()} pairs of nodes is a test.`,
      low === null
        ? `Luck alone gives some of them ${cutoff}.`
        : low < 1
          ? `By the model's average, luck alone gives fewer than 1 of them ${cutoff}.`
          : `By the model's average, luck alone gives about ${Math.round(low).toLocaleString()} of them ${cutoff}, and it is usually fewer.`,
      `A strict cut-off, which leaves out nearly all that is luck, is ${formatMetric(LOW_CHANCE / report.pairs)}.`,
    );
  }
  return said.join(" ");
}
