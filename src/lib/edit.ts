import type { CellValue, GraphDoc, Row, Table } from "../types";
import { cellToId } from "./cells";
import { reconcileNodes } from "./doc";
import { columnsEdited } from "./methods";

/**
 * Table edits, as pure transforms. The graph is derived from these two tables,
 * so editing a cell in the data table is the only editing there is: there is
 * no separate mutable graph to keep in step.
 */

export type EditTarget = "nodes" | "edges";

export const tableOf = (doc: GraphDoc, target: EditTarget): Table =>
  target === "nodes" ? doc.nodes : doc.edges;

export function withTable(doc: GraphDoc, target: EditTarget, table: Table): GraphDoc {
  return target === "nodes"
    ? { ...doc, nodes: table, nodesDeclared: true }
    : { ...doc, edges: table };
}

/** Give a row what another has in the columns where it has nothing. */
export function fillHoles(kept: Row, row: Row): void {
  for (const [key, value] of Object.entries(row)) {
    // By own property, so a column named after something on the prototype
    // does not read as already filled on every row it touches.
    const held = Object.hasOwn(kept, key) ? kept[key] : null;
    if (held === null && value !== null) kept[key] = value;
  }
}

/** Which row each of the rows given went into, by the rows `coalesceById` gave back. */
const folds = new WeakMap<readonly Row[], Int32Array>();

/**
 * How a merge folded the rows it was given, for whoever has to know what became
 * of each: a row that is gone no longer says so itself.
 */
export function foldedInto(rows: readonly Row[]): Int32Array | undefined {
  return folds.get(rows);
}

/**
 * Fold node rows that have come to share an id into the first of them. Two rows
 * answering to one id is not a state the graph can render: `buildBaseGraph`
 * takes the first and the rest are a ghost in the Nodes tab. The survivor keeps
 * everything it had and takes only what it was missing, so a merge never
 * overwrites an attribute, it only fills a hole.
 *
 * Only the ids named in `given`, the ones an edit just handed out. A file can
 * arrive with an id on two rows, and those are not this edit's to merge.
 */
export function coalesceById(rows: Row[], idColumn: string, given: ReadonlySet<string>): Row[] {
  const byId = new Map<string, number>();
  const out: Row[] = [];
  const into = new Int32Array(rows.length);
  rows.forEach((row, i) => {
    const id = cellToId(row[idColumn]);
    const at = id === null ? undefined : byId.get(id);
    into[i] = at ?? out.length;
    if (at === undefined) {
      const shared = id !== null && given.has(id);
      if (shared) byId.set(id, out.length);
      out.push(shared ? { ...row } : row);
      return;
    }
    fillHoles(out[at], row);
  });
  if (out.length === rows.length) return rows;
  folds.set(out, into);
  return out;
}

/** A node id that is not already taken, based on a preferred stem. */
export function freeNodeId(doc: GraphDoc, stem = "New node"): string {
  const taken = new Set(doc.nodes.rows.map((r) => cellToId(r[doc.nodeIdColumn])));
  if (!taken.has(stem)) return stem;
  for (let i = 2; ; i++) {
    const candidate = `${stem} ${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Write one cell. Changing a node's id is a rename, which has to travel to
 * both endpoint columns of every edge that names it, so it is handled apart
 * from an ordinary value edit.
 */
export function setCell(
  doc: GraphDoc,
  target: EditTarget,
  rowIndex: number,
  column: string,
  value: CellValue,
): GraphDoc {
  const table = tableOf(doc, target);
  const row = table.rows[rowIndex];
  if (!row) return doc;

  if (target === "nodes" && column === doc.nodeIdColumn) {
    const from = cellToId(row[doc.nodeIdColumn]);
    const to = cellToId(value);
    if (to === null || from === to) return doc;
    const shared = table.rows.some(
      (r, i) => i !== rowIndex && cellToId(r[doc.nodeIdColumn]) === from,
    );
    if (from !== null && !shared) return renameNode(doc, from, to);
    // A row with no id has no edges to carry, and one that shares its id leaves
    // them with the row that keeps it.
    const given = table.rows.map((r, i) => (i === rowIndex ? { ...r, [doc.nodeIdColumn]: to } : r));
    return withTable(doc, "nodes", {
      ...table,
      rows: coalesceById(given, doc.nodeIdColumn, new Set([to])),
    });
  }

  const rows = table.rows.map((r, i) => (i === rowIndex ? { ...r, [column]: value } : r));
  const columns = columnsEdited(table.columns, column);
  const next = withTable(doc, target, { ...table, columns, rows });
  return target === "edges" ? reconcileNodes(next) : next;
}

/**
 * Rename a node, carrying the new id into every edge that referenced it.
 * Renaming onto an id that already exists is a merge, not a collision: the two
 * rows become one and every edge that named either now names the survivor.
 */
export function renameNode(doc: GraphDoc, from: string, to: string): GraphDoc {
  if (from === to) return doc;
  const renamed = doc.nodes.rows.map((row) =>
    cellToId(row[doc.nodeIdColumn]) === from ? { ...row, [doc.nodeIdColumn]: to } : row,
  );
  const nodes = { ...doc.nodes, rows: coalesceById(renamed, doc.nodeIdColumn, new Set([to])) };
  const { source, target } = doc.mapping;
  const edges = {
    ...doc.edges,
    // A row that named neither end is handed back as it was. The history keeps
    // whole documents on the understanding that an edit copies only the rows it
    // touches, and a rename touches the rows that named the node.
    rows: doc.edges.rows.map((row) => {
      const hitSource = cellToId(row[source]) === from;
      const hitTarget = cellToId(row[target]) === from;
      if (!hitSource && !hitTarget) return row;
      const next = { ...row };
      if (hitSource) next[source] = to;
      if (hitTarget) next[target] = to;
      return next;
    }),
  };
  return { ...doc, nodes, edges, nodesDeclared: true };
}

export function addNode(doc: GraphDoc, id = freeNodeId(doc)): GraphDoc {
  const row: Row = {};
  for (const column of doc.nodes.columns) row[column.name] = null;
  row[doc.nodeIdColumn] = id;
  return {
    ...doc,
    nodes: { ...doc.nodes, rows: [...doc.nodes.rows, row] },
    nodesDeclared: true,
  };
}

/** Remove nodes and every edge that touched them. */
export function deleteNodes(doc: GraphDoc, ids: string[]): GraphDoc {
  const gone = new Set(ids);
  if (gone.size === 0) return doc;
  const { source, target } = doc.mapping;
  return {
    ...doc,
    nodes: {
      ...doc.nodes,
      rows: doc.nodes.rows.filter((row) => !gone.has(cellToId(row[doc.nodeIdColumn]) ?? "")),
    },
    edges: {
      ...doc.edges,
      rows: doc.edges.rows.filter(
        (row) => !gone.has(cellToId(row[source]) ?? "") && !gone.has(cellToId(row[target]) ?? ""),
      ),
    },
    nodesDeclared: true,
  };
}

/** An empty row, which for the node table still needs a fresh id. */
export function addRow(doc: GraphDoc, target: EditTarget): GraphDoc {
  if (target === "nodes") return addNode(doc);
  const row: Row = {};
  for (const column of doc.edges.columns) row[column.name] = null;
  return { ...doc, edges: { ...doc.edges, rows: [...doc.edges.rows, row] } };
}

/** Remove rows. A node's edges go with the last row that carries its id. */
export function deleteRows(doc: GraphDoc, target: EditTarget, indexes: number[]): GraphDoc {
  const gone = new Set(indexes);
  if (gone.size === 0) return doc;
  if (target === "nodes") {
    const idOf = (row: Row) => cellToId(row[doc.nodeIdColumn]);
    const rows = doc.nodes.rows.filter((_, i) => !gone.has(i));
    const left = new Set(rows.map(idOf));
    const ids = doc.nodes.rows
      .filter((_, i) => gone.has(i))
      .map(idOf)
      .filter((id): id is string => id !== null && !left.has(id));
    return deleteNodes(withTable(doc, "nodes", { ...doc.nodes, rows }), ids);
  }
  const rows = doc.edges.rows.filter((_, i) => !gone.has(i));
  return { ...doc, edges: { ...doc.edges, rows } };
}
