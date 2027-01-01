import type {
  CellValue,
  Column,
  ColumnRole,
  ColumnType,
  GraphDoc,
  Mapping,
  Row,
  Table,
} from "../types";
import { isColumnRole } from "../types";
import { cellToId, compoundKey, splitKey } from "./cells";
import {
  DEFAULT_NODE_ID_COLUMN,
  DERIVED_NODES,
  findColumn,
  hasColumn,
  reconcileNodes,
  sameColumns,
  uniqueColumnName,
} from "./doc";
import { fillHoles, foldedInto, tableOf, type EditTarget } from "./edit";
import { readForEnds } from "./parse";
import { PROJECTION_TABLE, SHARED_COUNT } from "./project";
import { keepWritten, keepWrittenIn } from "./written";
import {
  addColumn,
  deleteColumn,
  renameColumn,
  retypeColumn,
  retypedCell,
  setColumnRole,
} from "./bulk";

/**
 * The edits overlay: what the user has done to the tables, kept apart from
 * the tables themselves, so "update data" can pour a fresh file underneath
 * and lay the same work back on top. The policy is the proven one for this
 * problem: edited cells win, unedited cells track the new file, edited rows
 * survive their source vanishing, and deletions hold.
 *
 * Row identity. A row is known by what the file calls it, and keeps that key
 * whatever is done to it here: nodes by their id, edges by source, target and
 * occurrence index among the file's rows with the same endpoints. Working a
 * key out again from the row as it now stands would not do. A merge gives two
 * edges the same ends, and a deleted row no longer says which of them it was.
 * So `rowKeys` carries the keys along beside the rows. Going by occurrence
 * makes edge edits best-effort when a new file changes how many parallel rows
 * a pair has; that is the documented trade. The keys are written the way round
 * the file had the row, whether or not the graph has a direction. Where it has
 * none, the merge is what allows for a file that turned some (`eitherWay`).
 *
 * Recording happens by comparing each edit's before and after documents inside
 * the history hook, so nothing that changes the document can slip past it,
 * and undoing a step rewinds the overlay with the snapshot it rode in on.
 */

export type ColumnOp = {
  /**
   * How many of the overlay's `idRenames` were made before it, when that is
   * more than are in the keys. It matters to a change of type alone: a merge
   * fills holes, and one made before it leaves different ones than one after.
   */
  after?: number;
} & (
  | { op: "add"; table: EditTarget; name: string; type: ColumnType }
  | { op: "rename"; table: EditTarget; from: string; to: string }
  | { op: "delete"; table: EditTarget; name: string }
  | { op: "retype"; table: EditTarget; name: string; type: ColumnType }
  /** What the column's values are for; null when that was taken back. */
  | { op: "role"; table: EditTarget; name: string; role: ColumnRole | null }
);

export interface IdRename {
  from: string;
  to: string;
  /** Made at once with the one before it, in a single edit. */
  joined?: true;
  /**
   * The file's columns that were ends of the edges then, and so had the name
   * changed in them, by the file's names. An end of the user's own is not among
   * them, since its cells are kept as they are. Absent where they are those of
   * the rename before it. With none to go by, from a version that didn't say,
   * they are taken to be the ends there are now.
   */
  ends?: readonly string[];
}

/** The key of every row, in the order of the tables' own rows. */
interface RowKeys {
  nodes: readonly string[];
  edges: readonly string[];
}

export interface EditsOverlay {
  /** `compoundKey(rowKey, column)` per edited cell, by the column's name now. */
  dirtyCells: ReadonlySet<string>;
  /**
   * The key of every row the user deleted. `compoundKey("nodes", id)` is the
   * node itself, with every row and edge that names it; one of several rows
   * sharing an id has its count on the end.
   */
  tombstones: ReadonlySet<string>;
  /**
   * The key of every row the user created, which no file row can have. A node
   * that an update kept after the file had lost it is one as well, or what it
   * gave to a node it is merged into would be looked for in the file. Its key
   * has the id the file knew it by, which a deletion of it still has to go by.
   */
  addedRows: ReadonlySet<string>;
  /** Node renames and merges, in the order they were made. */
  idRenames: readonly IdRename[];
  /** Added, renamed, deleted, retyped and re-purposed columns, in order. */
  columnOps: readonly ColumnOp[];
  /**
   * How many of `idRenames`, from the first, the keys are written after. None
   * of them, unless the overlay was saved by a version that rewrote its keys
   * with every rename.
   */
  folded: number;
  /** The file's own names for the columns the edge keys are read from. */
  ends: { source: string; target: string } | null;
  /** Null until something is recorded: the keys are then the rows' own. */
  rowKeys: RowKeys | null;
  /**
   * Whether the tables are a projection of the file's. Its rows are none of the
   * file's, so there is nothing to lay over a new one, and nothing recorded.
   */
  projected: boolean;
  /**
   * Whether the tables may hold edits that this doesn't know of, since the
   * workspace they came from had no word on that.
   */
  incomplete: boolean;
}

export const EMPTY_OVERLAY: EditsOverlay = {
  dirtyCells: new Set(),
  tombstones: new Set(),
  addedRows: new Set(),
  idRenames: [],
  columnOps: [],
  folded: 0,
  ends: null,
  rowKeys: null,
  projected: false,
  incomplete: false,
};

/** The overlay of a workspace that doesn't say whether anything was edited. */
export const UNTOLD_OVERLAY: EditsOverlay = { ...EMPTY_OVERLAY, incomplete: true };

/** The overlay of a projection, in place of the one its tables had. */
export const PROJECTED_OVERLAY: EditsOverlay = { ...EMPTY_OVERLAY, projected: true };

export function overlayIsEmpty(overlay: EditsOverlay): boolean {
  return (
    !overlay.projected &&
    overlay.dirtyCells.size === 0 &&
    overlay.tombstones.size === 0 &&
    overlay.addedRows.size === 0 &&
    overlay.idRenames.length === 0 &&
    overlay.columnOps.length === 0
  );
}

/* ---- Row identity ---- */

const nodeKey = (id: string) => compoundKey("nodes", id);

/**
 * Node keys read off the rows: the id, with a count on every row after the
 * first to share it and on every row that has none.
 */
function countNodeKeys(rows: readonly Row[], idColumn: string): string[] {
  const counts = new Map<string, number>();
  return rows.map((row) => {
    const id = cellToId(row[idColumn]) ?? "";
    const n = counts.get(id) ?? 0;
    counts.set(id, n + 1);
    return n === 0 && id !== "" ? nodeKey(id) : compoundKey("nodes", id, n);
  });
}

/**
 * Edge keys read off the rows: source, target, and how many rows with the
 * same pair came before. A blank end counts as an end like any other.
 */
function countEdgeKeys(rows: readonly Row[], source: string, target: string): string[] {
  const counts = new Map<string, number>();
  return rows.map((row) => {
    const pair = compoundKey("edges", cellToId(row[source]) ?? "", cellToId(row[target]) ?? "");
    const n = counts.get(pair) ?? 0;
    counts.set(pair, n + 1);
    return compoundKey(pair, n);
  });
}

/** A key for a row the file never had, or has no more. No count reads "+0". */
function newRowKey(table: EditTarget, taken: ReadonlySet<string>, id = ""): string {
  for (let n = taken.size; ; n++) {
    const key = compoundKey(table, id, `+${n}`);
    if (!taken.has(key)) return key;
  }
}

/**
 * The keys of a new file's edges in an undirected graph, where a row with its
 * ends the other way round is still the same edge. Only a pair with both a key
 * that is new and one that is missing has been turned: anything less is rows
 * gained or lost, and every other is found under its own key. The rows of a
 * turned pair are matched in order with those the last file had, deleted ones
 * among them.
 */
function eitherWay(
  own: readonly string[],
  held: readonly string[],
  tombstones: ReadonlySet<string>,
): string[] {
  const keys = [...own];
  const heldHere = new Set(held);
  const pairOf = (key: string) => {
    const [, source, target] = splitKey(key);
    return source < target ? compoundKey(source, target) : compoundKey(target, source);
  };
  const pairs = new Map<string, { rows: number[]; held: string[]; deleted: string[] }>();
  for (const key of own) {
    if (!heldHere.has(key) && !tombstones.has(key)) {
      pairs.set(pairOf(key), { rows: [], held: [], deleted: [] });
    }
  }
  if (pairs.size === 0) return keys;
  own.forEach((key, i) => pairs.get(pairOf(key))?.rows.push(i));
  const isFileEdge = (key: string) => key.startsWith(EDGES) && splitKey(key).length === 4;
  for (const key of heldHere) if (isFileEdge(key)) pairs.get(pairOf(key))?.held.push(key);
  for (const key of tombstones) if (isFileEdge(key)) pairs.get(pairOf(key))?.deleted.push(key);

  for (const { rows, held, deleted } of pairs.values()) {
    const here = new Set(rows.map((i) => own[i]));
    if (held.every((key) => here.has(key)) && deleted.every((key) => here.has(key))) continue;
    const before = inFileOrder(held, deleted);
    let count = before.reduce((most, key) => Math.max(most, countIn(key)), 0);
    rows.forEach((i, n) => {
      const [, source, target] = splitKey(own[i]);
      keys[i] = before[n] ?? compoundKey("edges", source, target, ++count);
    });
  }
  return keys;
}

const EDGES = compoundKey("edges", "");

const countIn = (key: string): number => Number(splitKey(key)[3]);

/** The rows of one pair, with the deleted ones put back where their count says. */
function inFileOrder(held: readonly string[], deleted: readonly string[]): string[] {
  const waiting = [...deleted].sort((a, b) => countIn(b) - countIn(a));
  const out: string[] = [];
  for (const key of held) {
    const last = () => waiting[waiting.length - 1];
    while (waiting.length > 0 && countIn(last()) < countIn(key)) out.push(waiting.pop() as string);
    out.push(key);
  }
  return [...out, ...waiting.reverse()];
}

/** The id the file gave a node, out of its row's key. */
const fileId = (key: string): string => splitKey(key)[1];

/** A node row's key as the deletion of that row alone. */
const rowTombstone = (key: string): string =>
  splitKey(key).length === 2 ? compoundKey(key, 0) : key;

const SEPARATOR = compoundKey("", "");

/** A cell key's two halves. A column name cannot contain the separator. */
function splitCellKey(key: string): { row: string; column: string } {
  const at = key.lastIndexOf(SEPARATOR);
  return { row: key.slice(0, at), column: key.slice(at + 1) };
}

/* ---- Column names, here and in the file ---- */

/** What the file calls a column, or null when it is not the file's at all. */
function fileColumn(ops: readonly ColumnOp[], table: EditTarget, name: string): string | null {
  let current = name;
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (op.table !== table) continue;
    if (op.op === "rename" && op.to === current) current = op.from;
    else if (op.op === "add" && op.name === current) return null;
  }
  return current;
}

/** What a column of the file is called here, or null once it is deleted. */
function columnHere(ops: readonly ColumnOp[], table: EditTarget, name: string): string | null {
  let current = name;
  for (const op of ops) {
    if (op.table !== table) continue;
    if (op.op === "rename" && op.from === current) current = op.to;
    else if (op.op === "delete" && op.name === current) return null;
  }
  return current;
}

/** The two endpoint columns under the names the file has for them. */
export function fileEnds(ops: readonly ColumnOp[], mapping: Mapping): EditsOverlay["ends"] {
  const source = fileColumn(ops, "edges", mapping.source);
  const target = fileColumn(ops, "edges", mapping.target);
  return source === null || target === null ? null : { source, target };
}

/**
 * Whether a file had a table of nodes for this document. Otherwise the table
 * was put together here from the ends of the edges, whatever was added since.
 */
export function nodesFromFile(ops: readonly ColumnOp[], doc: GraphDoc): boolean {
  if (!doc.nodesDeclared) return false;
  if (doc.nodes.name !== DERIVED_NODES) return true;
  const theirs = (before: readonly ColumnOp[], name: string) => {
    const own = fileColumn(before, "nodes", name);
    return own !== null && own !== DEFAULT_NODE_ID_COLUMN;
  };
  return (
    doc.nodes.columns.some((c) => !c.computed && theirs(ops, c.name)) ||
    ops.some(
      (op, i) => op.op === "delete" && op.table === "nodes" && theirs(ops.slice(0, i), op.name),
    )
  );
}

/** The keys a document's rows would have if none of them had been touched. */
function countRowKeys(doc: GraphDoc, overlay: EditsOverlay): RowKeys {
  const ends = overlay.ends;
  const here = (name: string) => columnHere(overlay.columnOps, "edges", name) ?? "";
  return {
    nodes: countNodeKeys(doc.nodes.rows, doc.nodeIdColumn),
    edges: countEdgeKeys(
      doc.edges.rows,
      ends === null ? doc.mapping.source : here(ends.source),
      ends === null ? doc.mapping.target : here(ends.target),
    ),
  };
}

/* ---- Recording: compare one edit's before and after ---- */

const cell = (row: Row | undefined, column: string): CellValue => {
  const v = row?.[column];
  return v === undefined ? null : v;
};

interface ColumnDiff {
  ops: ColumnOp[];
  /** before-name to after-name, for the row diff to compare through. */
  renamed: Map<string, string>;
  /** Columns whose type changed, as they were, with the type their cells were read into. */
  retyped: Map<string, { was: Column; type: ColumnType }>;
}

/**
 * What a cell would hold had only its column changed: the old value, read the
 * way the new type reads it. A cell holding anything else was edited.
 */
function carried(diff: ColumnDiff, column: string, was: Row): CellValue {
  const retyped = diff.retyped.get(column);
  return retyped === undefined ? cell(was, column) : retypedCell(was, retyped.was, retyped.type);
}

/**
 * Column changes per table, computed columns excluded: those are re-derived
 * from the recipe rather than replayed as edits. A single delete paired with
 * a single add whose cells match positionally is a rename, which matters
 * because replaying delete-then-add onto a fresh file would drop the values
 * a rename carries.
 */
function diffColumns(table: EditTarget, before: Table, after: Table): ColumnDiff {
  const ops: ColumnOp[] = [];
  const renamed = new Map<string, string>();
  const retyped: ColumnDiff["retyped"] = new Map();
  const bCols = new Map(before.columns.filter((c) => !c.computed).map((c) => [c.name, c]));
  const aCols = new Map(after.columns.filter((c) => !c.computed).map((c) => [c.name, c]));

  const added = [...aCols.values()].filter((c) => !bCols.has(c.name));
  const deleted = [...bCols.values()].filter((c) => !aCols.has(c.name));

  if (added.length === 1 && deleted.length === 1 && added[0].type === deleted[0].type) {
    const same =
      before.rows.length === after.rows.length &&
      before.rows.every(
        (row, i) => cell(row, deleted[0].name) === cell(after.rows[i], added[0].name),
      );
    if (same) {
      ops.push({ op: "rename", table, from: deleted[0].name, to: added[0].name });
      renamed.set(deleted[0].name, added[0].name);
    }
  }
  if (renamed.size === 0) {
    for (const c of added) ops.push({ op: "add", table, name: c.name, type: c.type });
    for (const c of deleted) ops.push({ op: "delete", table, name: c.name });
  }
  for (const [name, c] of aCols) {
    const was = bCols.get(name);
    if (was !== undefined && was.type !== c.type) {
      ops.push({ op: "retype", table, name, type: c.type });
      retyped.set(name, { was, type: c.type });
    }
    if (was !== undefined && was.role !== c.role) {
      ops.push({ op: "role", table, name, role: c.role ?? null });
    }
  }
  return { ops, renamed, retyped };
}

interface RowMatch {
  /** For each row before, the row it became, or -1 if it was deleted. */
  into: Int32Array;
  /** For each row after, the first row it was made from, or -1 for a new one. */
  from: Int32Array;
  /** Rows after that several rows were merged into, with all of them. */
  merged: Map<number, number[]>;
}

/**
 * Which rows are which across one edit. The transforms never reorder rows:
 * they rewrite them in place, add to the end, or take some out and hand the
 * rest back untouched. Only a node merge does otherwise, and it says what went
 * where, and a choice of other ends, which can take nodes out and add some and
 * rewrites none.
 */
function matchRows(
  before: readonly Row[],
  after: readonly Row[],
  { rewritten = true }: { rewritten?: boolean } = {},
): RowMatch {
  const into = new Int32Array(before.length).fill(-1);
  const from = new Int32Array(after.length).fill(-1);
  const merged = new Map<number, number[]>();
  if (!rewritten) {
    const places = new Map(after.map((row, j) => [row, j]));
    before.forEach((row, i) => {
      const j = places.get(row);
      if (j === undefined) return;
      into[i] = j;
      from[j] = i;
    });
    return { into, from, merged };
  }
  const folds = foldedInto(after);
  let next = 0;
  for (let i = 0; i < before.length; i++) {
    let j = i;
    if (folds?.length === before.length) j = folds[i];
    else if (after.length < before.length) {
      if (after[next] !== before[i]) continue;
      j = next++;
    }
    into[i] = j;
    if (from[j] === -1) from[j] = i;
    else {
      const group = merged.get(j);
      if (group === undefined) merged.set(j, [from[j], i]);
      else group.push(i);
    }
  }
  return { into, from, merged };
}

const matchNodes = (before: GraphDoc, after: GraphDoc): RowMatch =>
  matchRows(before.nodes.rows, after.nodes.rows, { rewritten: !readsEndsAgain(before, after) });

/**
 * Nodes renamed by the edit, merges among them. An id that some row still has
 * was not renamed: only the row that lost it was edited.
 */
export function renamedNodes(
  before: GraphDoc,
  after: GraphDoc,
  match = matchNodes(before, after),
): Map<string, string> {
  const renames = new Map<string, string>();
  const idBefore = (i: number) => cellToId(before.nodes.rows[i][before.nodeIdColumn]);
  const idAfter = (i: number) =>
    match.into[i] === -1 ? null : cellToId(after.nodes.rows[match.into[i]][after.nodeIdColumn]);
  before.nodes.rows.forEach((row, i) => {
    if (after.nodes.rows[match.into[i]] === row) return;
    const from = idBefore(i);
    const to = idAfter(i);
    if (from !== null && to !== null && from !== to) renames.set(from, to);
  });
  if (renames.size > 0) {
    before.nodes.rows.forEach((_, i) => {
      const id = idBefore(i);
      if (id !== null && renames.has(id) && idAfter(i) !== renames.get(id)) renames.delete(id);
    });
  }
  return renames;
}

/**
 * Renames made at once, in an order that comes to the same thing made one by
 * one: an id is taken only after the node that had it has left. Where they
 * chase each other round, one steps aside first, under a name no cell can hold.
 */
function inOrder(renames: ReadonlyMap<string, string>): IdRename[] {
  const out: IdRename[] = [];
  const done = new Set<string>();
  for (const start of renames.keys()) {
    const chain: string[] = [];
    const inChain = new Set<string>();
    let id = start;
    while (renames.has(id) && !done.has(id)) {
      done.add(id);
      inChain.add(id);
      chain.push(id);
      id = renames.get(id) as string;
    }
    const aside = inChain.has(id) ? compoundKey("", id) : null;
    if (aside !== null) out.push({ from: id, to: aside });
    for (let i = chain.length - 1; i >= 0; i--) {
      const from = chain[i];
      out.push({
        from: aside !== null && from === id ? aside : from,
        to: renames.get(from) as string,
      });
    }
  }
  return out.map((rename, i) => (i === 0 ? rename : { ...rename, joined: true }));
}

/**
 * Whether an edit chose other columns for the ends, which reads some of them
 * again. The rows are the same ones and nothing in them was edited. A rename
 * also changes what the ends are called, but not to a name that was there.
 */
function readsEndsAgain(before: GraphDoc, after: GraphDoc): boolean {
  const { source, target } = after.mapping;
  return (
    (source !== before.mapping.source || target !== before.mapping.target) &&
    hasColumn(before.edges, source) &&
    hasColumn(before.edges, target)
  );
}

/**
 * Fold one edit into the running overlay, by comparing the documents on either
 * side of it. A row this session added and then deletes simply leaves again,
 * since the file never heard of it, and a deleted row takes its edited cells
 * with it.
 */
export function recordEdit(overlay: EditsOverlay, before: GraphDoc, after: GraphDoc): EditsOverlay {
  if (overlay.projected) return overlay;
  const nodeCols = diffColumns("nodes", before.nodes, after.nodes);
  const rereads = readsEndsAgain(before, after);
  const edgeCols = rereads
    ? { ops: [], renamed: new Map(), retyped: new Map() }
    : diffColumns("edges", before.edges, after.edges);
  const ends = overlay.ends ?? fileEnds(overlay.columnOps, before.mapping);
  const keys = overlay.rowKeys ?? countRowKeys(before, { ...overlay, ends });

  const addedRows = new Set(overlay.addedRows);
  const dirty: string[] = [];
  const tombstones: string[] = [];
  /** Rows that are no more, whose edited cells go with them. */
  const left = new Set<string>();

  const neverInFile = (key: string) => addedRows.has(key) && fileId(key) === "";
  const remove = (key: string, tombstone: string) => {
    left.add(key);
    if (!neverInFile(key)) tombstones.push(tombstone);
    addedRows.delete(key);
  };
  const add = (table: EditTarget): string => {
    const key = newRowKey(table, addedRows);
    addedRows.add(key);
    return key;
  };

  let nodeKeys = keys.nodes;
  let idRenames = overlay.idRenames;
  let renames: ReadonlyMap<string, string> = new Map();
  const renamedTo = (id: string | null) => (id === null ? null : (renames.get(id) ?? id));

  /** Note the cells of one row that hold something the edit put there. */
  const compare = (
    key: string,
    was: Row,
    now: Row,
    diff: ColumnDiff,
    columns: readonly { name: string; was: string }[],
    holdsIds: (column: string) => boolean,
  ) => {
    // The transforms copy only the rows they touch, and this is what keeps
    // the comparison cheap for each edit.
    if (was === now) return;
    for (const column of columns) {
      const value = cell(now, column.name);
      const old = carried(diff, column.was, was);
      if (value === old) continue;
      if (holdsIds(column.name) && cellToId(value) === renamedTo(cellToId(old))) continue;
      dirty.push(compoundKey(key, column.name));
    }
  };

  if (before.nodes.rows !== after.nodes.rows) {
    const match = matchNodes(before, after);
    const idColumn = after.nodeIdColumn;
    const columns = comparable(after.nodes, nodeCols);
    const isId = (name: string) => name === idColumn;
    if (!nodeCols.retyped.has(idColumn)) renames = renamedNodes(before, after, match);
    if (renames.size > 0) {
      const { source, target } = before.mapping;
      const renamedIn = [source, target].flatMap(
        (name) => fileColumn(overlay.columnOps, "edges", name) ?? [],
      );
      const were = idRenames.findLast((rename) => rename.ends !== undefined)?.ends;
      const [first, ...rest] = inOrder(renames);
      const same = were !== undefined && sameKeys(were, renamedIn) === were;
      idRenames = [...idRenames, same ? first : { ...first, ends: renamedIn }, ...rest];
    }

    // Nodes that turn up with a new mapping are named by the file's own rows,
    // and those that go with the old one were deleted by nobody.
    const fromMapping =
      rereads || (before.edges.rows === after.edges.rows && before.mapping !== after.mapping);
    const known = fromMapping ? new Set(keys.nodes) : null;
    const renamedNow = new Set<string | null>(renames.values());
    /** Ids the renames bring a node to, which can have several of the file's rows. */
    const gathered = new Set<string | null>(
      match.merged.size > 0 ? idRenames.map(({ to }) => to) : [],
    );

    nodeKeys = after.nodes.rows.map((now, j) => {
      if (match.from[j] === -1) {
        const own = nodeKey(cellToId(now[idColumn]) ?? "");
        return known !== null && !known.has(own) ? own : add("nodes");
      }
      const was = before.nodes.rows[match.from[j]];
      const group = match.merged.get(j);
      if (group === undefined) {
        const key = keys.nodes[match.from[j]];
        compare(key, was, now, nodeCols, columns, isId);
        return key;
      }
      return merge(j, group);
    });

    /**
     * Several rows made into one. The file will send them apart again and the
     * renames bring them back together, filling the holes of the first from the
     * rest, so only what that would not come to is written down.
     */
    function merge(j: number, group: number[]): string {
      const now = after.nodes.rows[j];
      const id = cellToId(now[idColumn]);
      const comesBack = (i: number) =>
        !addedRows.has(keys.nodes[i]) &&
        !overlay.dirtyCells.has(compoundKey(keys.nodes[i], before.nodeIdColumn)) &&
        renamedTo(cellToId(before.nodes.rows[i][before.nodeIdColumn])) === id;
      const kept =
        (gathered.has(id) ? group.find(comesBack) : undefined) ??
        group.find((i) => !addedRows.has(keys.nodes[i])) ??
        group[0];
      const key = keys.nodes[kept];
      const joins = (i: number) => renamedNow.has(id) && comesBack(i);
      for (const column of columns) {
        if (isId(column.name)) {
          if (!comesBack(kept) && !addedRows.has(key)) dirty.push(compoundKey(key, column.name));
          continue;
        }
        for (const i of group) {
          const value = cell(before.nodes.rows[i], column.was);
          const own = i === kept || joins(i);
          if (
            overlay.dirtyCells.has(compoundKey(keys.nodes[i], column.was)) ||
            (!own && value !== null)
          ) {
            dirty.push(compoundKey(key, column.name));
            break;
          }
          if (value !== null) break;
        }
      }
      for (const i of group) {
        if (i === kept) continue;
        if (joins(i)) left.add(keys.nodes[i]);
        else remove(keys.nodes[i], rowTombstone(keys.nodes[i]));
      }
      return key;
    }

    const gone = before.nodes.rows.flatMap((_, i) => (match.into[i] === -1 ? [i] : []));
    if (gone.length > 0) {
      const alive = new Set(nodeKeys.map(fileId));
      const present = new Set(after.nodes.rows.map((row) => cellToId(row[idColumn])));
      const deleted = new Set<string>();
      for (const i of gone) {
        const key = keys.nodes[i];
        if (fromMapping) {
          left.add(key);
          addedRows.delete(key);
          continue;
        }
        const id = cellToId(before.nodes.rows[i][before.nodeIdColumn]);
        if (id !== null && !present.has(id) && !neverInFile(key)) deleted.add(id);
        const whole = fileId(key) !== "" && !alive.has(fileId(key));
        remove(key, whole ? nodeKey(fileId(key)) : rowTombstone(key));
      }
      // A node takes with it every one that was renamed or merged into it.
      if (deleted.size > 0) {
        const final = composeRenames(idRenames.slice(overlay.folded));
        for (const [from, to] of final) if (deleted.has(to)) tombstones.push(nodeKey(from));
        for (const id of deleted) if (!final.has(id)) tombstones.push(nodeKey(id));
      }
    }
  }

  let edgeKeys = keys.edges;
  if (before.edges.rows !== after.edges.rows && !rereads) {
    const match = matchRows(before.edges.rows, after.edges.rows);
    const columns = comparable(after.edges, edgeCols);
    const isEnd = (name: string) => name === after.mapping.source || name === after.mapping.target;
    edgeKeys = after.edges.rows.map((now, j) => {
      const i = match.from[j];
      if (i === -1) return add("edges");
      compare(keys.edges[i], before.edges.rows[i], now, edgeCols, columns, isEnd);
      return keys.edges[i];
    });
    match.into.forEach((j, i) => {
      if (j === -1) remove(keys.edges[i], keys.edges[i]);
    });
  }

  const when = idRenames.length > overlay.folded ? { after: idRenames.length } : {};
  return {
    dirtyCells: withCells(overlay.dirtyCells, dirty, left, { nodes: nodeCols, edges: edgeCols }),
    tombstones:
      tombstones.length === 0
        ? overlay.tombstones
        : new Set([...overlay.tombstones, ...tombstones]),
    addedRows,
    idRenames,
    columnOps: [
      ...overlay.columnOps,
      ...[...nodeCols.ops, ...edgeCols.ops].map((op) => ({ ...op, ...when })),
    ],
    folded: overlay.folded,
    ends,
    projected: false,
    incomplete: overlay.incomplete,
    rowKeys: {
      nodes: sameKeys(keys.nodes, nodeKeys),
      edges: sameKeys(keys.edges, edgeKeys),
    },
  };
}

/**
 * The list as it was when no row came or went, so the history holds one for a
 * whole run of cell edits.
 */
function sameKeys(was: readonly string[], now: readonly string[]): readonly string[] {
  return was.length === now.length && was.every((key, i) => key === now[i]) ? was : now;
}

/** A table's own columns, each with the name it had before the edit. */
function comparable(table: Table, diff: ColumnDiff): { name: string; was: string }[] {
  const before = new Map([...diff.renamed].map(([from, to]) => [to, from]));
  return table.columns
    .filter((c) => !c.computed)
    .map((c) => ({ name: c.name, was: before.get(c.name) ?? c.name }));
}

/**
 * The edited cells after one edit: carried through its column renames, without
 * the rows and columns it deleted, and with the cells it wrote.
 */
function withCells(
  cells: ReadonlySet<string>,
  written: readonly string[],
  left: ReadonlySet<string>,
  diffs: Record<EditTarget, Pick<ColumnDiff, "ops">>,
): ReadonlySet<string> {
  const moves = [...diffs.nodes.ops, ...diffs.edges.ops].filter(
    (op) => op.op === "rename" || op.op === "delete",
  );
  if (moves.length === 0 && left.size === 0) {
    return written.length === 0 ? cells : new Set([...cells, ...written]);
  }
  const out = new Set<string>();
  for (const key of cells) {
    const { row, column } = splitCellKey(key);
    if (left.has(row)) continue;
    const op = moves.find(
      (m) =>
        key.startsWith(compoundKey(m.table, "")) &&
        (m.op === "rename" ? m.from : m.name) === column,
    );
    if (op === undefined) out.add(key);
    else if (op.op === "rename") out.add(compoundKey(row, op.to));
  }
  for (const key of written) out.add(key);
  return out;
}

/**
 * Where each id ends up once every rename has been made, so that one pass over
 * a table does for all of them. Read from the last rename to the first: by the
 * time one is reached, the map already says where its new name went on to.
 */
function composeRenames(renames: EditsOverlay["idRenames"]): Map<string, string> {
  const final = new Map<string, string>();
  for (let i = renames.length - 1; i >= 0; i--) {
    const { from, to } = renames[i];
    final.set(from, final.get(to) ?? to);
  }
  return final;
}

/* ---- Merge: lay the overlay over a fresh document ---- */

export interface MergeReport {
  /** Incoming rows that matched a row already here. */
  updated: number;
  /** Incoming rows this document had never seen. */
  added: number;
  /** Edited cells laid back on top of incoming rows. */
  editsKept: number;
  /** Incoming rows dropped because their row was deleted here. */
  deletionsHeld: number;
  /** Rows kept although the new file no longer carries them. */
  keptExtras: number;
}

/** The edited columns of every row that has any, by row key. */
function dirtyColumns(dirtyCells: ReadonlySet<string>): Map<string, string[]> {
  const byRow = new Map<string, string[]>();
  for (const key of dirtyCells) {
    const { row, column } = splitCellKey(key);
    const columns = byRow.get(row);
    if (columns === undefined) byRow.set(row, [column]);
    else columns.push(column);
  }
  return byRow;
}

/**
 * Make renames again, merging the nodes that end up sharing an id. A merge
 * fills the holes of the first row from the rest, so of three merged in two
 * goes it matters which two came first: the rows are gathered edit by edit, and
 * then rewritten once for them all.
 *
 * Returns the keys of the rows left along with the document.
 */
function renameNodes(
  doc: GraphDoc,
  keys: string[],
  renames: EditsOverlay["idRenames"],
  columnOps: readonly ColumnOp[] = [],
): { doc: GraphDoc; keys: string[] } {
  if (renames.length === 0) return { doc, keys };
  const { rows } = doc.nodes;
  /** The rows each id is on, less those merged into another. */
  const holders = new Map<string, number[]>();
  const hold = (into: Map<string, number[]>, id: string, i: number) => {
    const held = into.get(id);
    if (held === undefined) into.set(id, [i]);
    else held.push(i);
  };
  rows.forEach((row, i) => {
    const id = cellToId(row[doc.nodeIdColumn]);
    if (id !== null) hold(holders, id, i);
  });
  const named = new Map<number, string>();
  /** The rows merged into one, itself first, in the order they fill its holes. */
  const merged = new Map<number, number[]>();
  const gone = new Set<number>();

  for (let start = 0, end; start < renames.length; start = end) {
    end = start + 1;
    while (end < renames.length && renames[end].joined) end++;
    const step = composeRenames(renames.slice(start, end));
    const moved = new Map<string, number[]>();
    for (const [from, to] of step) for (const i of holders.get(from) ?? []) hold(moved, to, i);
    for (const from of step.keys()) holders.delete(from);
    for (const to of new Set(step.values())) {
      const group = [...(holders.get(to) ?? []), ...(moved.get(to) ?? [])].sort((a, b) => a - b);
      if (group.length === 0) continue;
      const [first, ...rest] = group;
      named.set(first, to);
      holders.set(to, [first]);
      if (rest.length === 0) continue;
      const into = merged.get(first) ?? [first];
      for (const i of rest) {
        for (const from of merged.get(i) ?? [i]) into.push(from);
        gone.add(i);
      }
      merged.set(first, into);
    }
  }

  const nodes: Row[] = [];
  rows.forEach((row, i) => {
    if (gone.has(i)) return;
    const next = named.has(i) ? { ...row } : row;
    const id = named.get(i) ?? null;
    if (id !== null && cellToId(row[doc.nodeIdColumn]) !== id) next[doc.nodeIdColumn] = id;
    for (const from of merged.get(i) ?? []) fillHoles(next, rows[from]);
    nodes.push(next);
  });

  // Each is made in the ends of its time, read as ids the way they were then.
  let { edges } = doc;
  let readFor: Pick<Mapping, "source" | "target"> = doc.mapping;
  for (let start = 0, end; start < renames.length; start = end) {
    const { ends } = renames[start];
    end = start + 1;
    while (end < renames.length && renames[end].ends === ends) end++;
    const columns = (ends ?? [doc.mapping.source, doc.mapping.target]).flatMap((name) => {
      const column = ends === undefined ? name : columnHere(columnOps, "edges", name);
      return column !== null && hasColumn(doc.edges, column) ? [column] : [];
    });
    if (columns.length === 0) continue;
    const [source, target = source] = columns;
    const table = readForEnds(edges, { source, target }, readFor);
    readFor = { source, target };
    const final = composeRenames(renames.slice(start, end));
    const rows = table.rows.map((row) => {
      let next = row;
      for (const column of columns) {
        const to = final.get(cellToId(row[column]) ?? "");
        if (to === undefined) continue;
        if (next === row) next = { ...row };
        next[column] = to;
      }
      return next;
    });
    edges = { ...table, rows };
  }
  return {
    doc: {
      ...doc,
      nodes: { ...doc.nodes, rows: nodes },
      edges: readForEnds(edges, doc.mapping, readFor),
      nodesDeclared: true,
    },
    keys: keys.filter((_, i) => !gone.has(i)),
  };
}

/** What a deleted end is called until it can go, which no column can be. */
const setAside = (at: number): string => compoundKey("", at);

/**
 * Make a column edit again, through the transform that made it. An end can't be
 * deleted, and the ends are the file's own until the user's take their place. So
 * one that is to go is set aside, which leaves its name free.
 */
function replayColumn(doc: GraphDoc, op: ColumnOp, at: number): GraphDoc {
  switch (op.op) {
    case "add":
      return addColumn(doc, op.table, op.name, op.type);
    case "rename":
      return renameColumn(doc, op.table, op.from, op.to);
    case "delete": {
      const without = deleteColumn(doc, op.table, op.name);
      return without === doc && op.table === "edges"
        ? renameColumn(doc, op.table, op.name, setAside(at))
        : without;
    }
    case "retype":
      return retypeColumn(doc, op.table, op.name, op.type);
    case "role":
      return setColumnRole(doc, op.table, op.name, op.role ?? undefined);
  }
}

/**
 * The ends of a new file's edges, once the edits to its columns are made. One
 * can be a column of the user's own, which the file knows nothing of.
 */
function endsNow(staged: GraphDoc, ops: readonly ColumnOp[], wanted: Mapping): Mapping {
  const { source, target } = wanted;
  const isThere = (name: string) => hasColumn(staged.edges, name);
  const isOwn = (name: string) => isThere(name) && fileColumn(ops, "edges", name) === null;
  if (!isOwn(source) && !isOwn(target)) return staged.mapping;
  return {
    ...staged.mapping,
    source: isThere(source) ? source : staged.mapping.source,
    target: isThere(target) ? target : staged.mapping.target,
  };
}

/**
 * The edits to the columns that a new file can take. A column that was deleted
 * here may be an end in the file, with none of the user's to take its place. It
 * stays then, and its deletion is left out for good, or the next update would
 * take what has been done to the column since. It has the name that it had,
 * unless a column of the user's has that now.
 */
function possibleEdits(
  incoming: GraphDoc,
  ops: readonly ColumnOp[],
  wanted: Mapping,
): readonly ColumnOp[] {
  const { nodes, edges } = incoming;
  const columnsOnly = {
    ...incoming,
    nodes: { ...nodes, rows: [] },
    edges: { ...edges, rows: [] },
  };
  const after = ops.reduce(replayColumn, columnsOnly);
  const { source, target } = endsNow(after, ops, wanted);
  return ops.flatMap((op, i): ColumnOp[] => {
    if (op.op !== "delete" || (source !== setAside(i) && target !== setAside(i))) return [op];
    const later = ops
      .slice(i + 1)
      .filter((next) => next.table === "edges")
      .flatMap((next) => (next.op === "rename" ? [next.from, next.to] : [next.name]))
      .map((name): Column => ({ name, type: "text" }));
    const taken = { ...after.edges, columns: [...after.edges.columns, ...later] };
    const to = uniqueColumnName(taken, op.name);
    return to === op.name ? [] : [{ op: "rename", table: "edges", from: op.name, to }];
  });
}

/** A row cut down to the given columns, so stray cells do not ride along. */
function restrict(
  row: Row,
  columns: ReadonlySet<string>,
  namedHere: ReadonlyMap<string, string>,
): Row {
  const out: Row = {};
  for (const name of columns) {
    const here = namedHere.get(name) ?? name;
    out[name] = Object.hasOwn(row, here) ? (row[here] ?? null) : null;
  }
  return keepWritten(row, out);
}

/**
 * Not for a projection, whose rows have none of the file's to be laid over:
 * whoever pours in new rows has to look at `projected` first.
 *
 * Returns the overlay along with the document: the edits are the same ones,
 * and the row keys are those of the rows as they now lie.
 */
export function mergeWithOverlay(
  current: GraphDoc,
  overlay: EditsOverlay,
  incoming: GraphDoc,
): { doc: GraphDoc; overlay: EditsOverlay; report: MergeReport } {
  const report: MergeReport = {
    updated: 0,
    added: 0,
    editsKept: 0,
    deletionsHeld: 0,
    keptExtras: 0,
  };
  const held = overlay.rowKeys ?? countRowKeys(current, overlay);
  const heldNodes = new Map(held.nodes.map((key, i) => [key, i]));
  const heldEdges = new Map(held.edges.map((key, i) => [key, i]));

  let renamedIn: readonly string[] | undefined;
  const idRenames = overlay.idRenames.map((rename) => {
    renamedIn = rename.ends ?? renamedIn;
    return renamedIn === undefined ? rename : { ...rename, ends: renamedIn };
  });

  // The new file's rows, under the names it has for them.
  const opened = renameNodes(incoming, [], idRenames.slice(0, overlay.folded)).doc;
  const ends =
    overlay.ends !== null &&
    hasColumn(opened.edges, overlay.ends.source) &&
    hasColumn(opened.edges, overlay.ends.target)
      ? overlay.ends
      : opened.mapping;
  const countedNodes = countNodeKeys(opened.nodes.rows, opened.nodeIdColumn);
  // The keys were made while these were the ends, which they need not be now.
  const { rows: asKeyed } = readForEnds(opened.edges, ends, opened.mapping);
  let fileEdges = countEdgeKeys(asKeyed, ends.source, ends.target);
  if (current.undirected) fileEdges = eitherWay(fileEdges, held.edges, overlay.tombstones);

  // Deletions come first, while the rows still go by those names. An edge
  // naming a deleted node stays deleted, even one the old file did not have.
  const deleted = (id: string | null) => id !== null && overlay.tombstones.has(nodeKey(id));
  const keepNode = opened.nodes.rows.map(
    (row, i) =>
      !deleted(cellToId(row[opened.nodeIdColumn])) &&
      !overlay.tombstones.has(rowTombstone(countedNodes[i])),
  );
  const keepEdge = opened.edges.rows.map(
    (row, i) =>
      !overlay.tombstones.has(fileEdges[i]) &&
      (heldEdges.has(fileEdges[i]) ||
        (!deleted(cellToId(row[opened.mapping.source])) &&
          !deleted(cellToId(row[opened.mapping.target])))),
  );
  const count = keepNode.length + keepEdge.length;
  const survives = (keep: boolean[]) => (_: unknown, i: number) => keep[i];
  const nodesLeft = countedNodes.filter(survives(keepNode));
  fileEdges = fileEdges.filter(survives(keepEdge));
  report.deletionsHeld = count - nodesLeft.length - fileEdges.length;

  // Then the renames, so a row renamed or merged here arrives under the name
  // it has here rather than resurrecting the old id. One given an id of its own
  // is no part of that, and gets the id back with its other edited cells.
  const nodes = opened.nodes.rows
    .filter(survives(keepNode))
    .map((row, i) =>
      overlay.dirtyCells.has(compoundKey(nodesLeft[i], current.nodeIdColumn))
        ? { ...row, [opened.nodeIdColumn]: null }
        : row,
    );
  let fileNodes = nodesLeft;
  let staged: GraphDoc = {
    ...opened,
    nodes: { ...opened.nodes, rows: nodes },
    edges: { ...opened.edges, rows: opened.edges.rows.filter(survives(keepEdge)) },
  };
  let made = overlay.folded;
  const renameUpTo = (count: number, columnOps: readonly ColumnOp[]) => {
    if (count <= made) return;
    const { doc, keys } = renameNodes(staged, fileNodes, idRenames.slice(made, count), columnOps);
    staged = doc;
    fileNodes = keys;
    made = count;
  };
  const columnOps = possibleEdits(incoming, overlay.columnOps, current.mapping);
  for (const [i, op] of columnOps.entries()) {
    if (op.op === "retype") renameUpTo(op.after ?? overlay.folded, columnOps.slice(0, i));
    staged = replayColumn(staged, op, i);
    // An id column read as numbers puts rows back for the names it can't hold.
    // They are no rows of the file's, and the ones still wanted are kept here.
    if (staged.nodes.rows.length > fileNodes.length) {
      const rows = staged.nodes.rows.slice(0, fileNodes.length);
      staged = { ...staged, nodes: { ...staged.nodes, rows } };
    }
  }
  renameUpTo(idRenames.length, columnOps);

  const fileMapping = staged.mapping;
  const { source, target } = current.mapping;
  const mapping = endsNow(staged, columnOps, current.mapping);
  if (mapping !== fileMapping) {
    staged = { ...staged, mapping, edges: readForEnds(staged.edges, mapping, fileMapping) };
  }
  // A column of the user's own was replayed empty. It gets its cells from the
  // rows here, and so it has to be read the way it is here.
  const ownColumns: Record<EditTarget, Column[]> = { nodes: [], edges: [] };
  for (const target of ["nodes", "edges"] as const) {
    const table = tableOf(staged, target);
    const columns = table.columns.map((column) => {
      if (fileColumn(columnOps, target, column.name) !== null) return column;
      const here = findColumn(tableOf(current, target), column.name);
      if (here === undefined) return column;
      ownColumns[target].push(here);
      return here;
    });
    staged = { ...staged, [target]: { ...table, columns } };
  }

  // The id and the two ends are found by what they are for, since the new file
  // can have other names for them.
  const idHere = new Map([[staged.nodeIdColumn, current.nodeIdColumn]]);
  const endsHere = sameColumns(staged.edges, current.edges, [
    [staged.mapping.source, source],
    [staged.mapping.target, target],
  ]);
  const toFile = (table: EditTarget, names: ReadonlyMap<string, string>): ColumnOp[] =>
    [...names].flatMap(([to, from]) => (to === from ? [] : [{ op: "rename", table, from, to }]));
  const dirtyCells = new Set(
    withCells(overlay.dirtyCells, [], new Set(), {
      nodes: { ops: toFile("nodes", idHere) },
      edges: { ops: toFile("edges", endsHere) },
    }),
  );
  const dirty = dirtyColumns(dirtyCells);
  const addedRows = new Set(overlay.addedRows);
  const nodeColumns = new Set(staged.nodes.columns.map((c) => c.name));
  const edgeColumns = new Set(staged.edges.columns.map((c) => c.name));

  /** One incoming row with the edits made to it here laid back on top. */
  const lay = (
    row: Row,
    here: Row,
    key: string,
    columns: ReadonlySet<string>,
    namedHere: ReadonlyMap<string, string>,
    own: Column[],
  ): Row => {
    const merged = keepWrittenIn(own, here, { ...row });
    for (const column of dirty.get(key) ?? []) {
      if (!columns.has(column)) continue;
      merged[column] = here[namedHere.get(column) ?? column] ?? null;
      report.editsKept++;
    }
    return merged;
  };
  const edited = (key: string) => addedRows.has(key) || dirty.has(key);

  // Nodes: incoming rows lead, edited cells win, and rows the user added or
  // edited survive the file forgetting them. A row is found by its key, or
  // failing that by its id, which is how one added here meets one of the same
  // name that the file has since gained.
  const nodeRows: Row[] = [];
  const nodeKeys: string[] = [];
  const arrived = new Set(fileNodes);
  const byId = new Map<string, number>();
  current.nodes.rows.forEach((row, i) => {
    const id = cellToId(row[current.nodeIdColumn]);
    if (id !== null && !arrived.has(held.nodes[i]) && !byId.has(id)) byId.set(id, i);
  });
  const metNodes = new Set<number>();
  staged.nodes.rows.forEach((row, j) => {
    const id = cellToId(row[staged.nodeIdColumn]);
    const own = fileNodes[j];
    const i = heldNodes.get(own) ?? (id === null ? undefined : byId.get(id));
    if (i === undefined || metNodes.has(i)) {
      report.added++;
      nodeRows.push(row);
      nodeKeys.push(own);
      return;
    }
    metNodes.add(i);
    report.updated++;
    const key = held.nodes[i];
    const here = current.nodes.rows[i];
    const merged = lay(row, here, key, nodeColumns, idHere, ownColumns.nodes);
    // As typed, which a rename replayed as text may not be.
    const hereId = here[current.nodeIdColumn] ?? null;
    if (cellToId(hereId) === id) merged[staged.nodeIdColumn] = hereId;
    nodeRows.push(merged);
    if (!addedRows.delete(key)) {
      nodeKeys.push(key);
      return;
    }
    // The file has this one now, so from here on it is a row of the file's. It
    // stays the user's work through its id, which they gave it.
    nodeKeys.push(own);
    for (const column of [...(dirty.get(key) ?? []), staged.nodeIdColumn]) {
      dirtyCells.delete(compoundKey(key, column));
      dirtyCells.add(compoundKey(own, column));
    }
  });
  current.nodes.rows.forEach((row, i) => {
    if (metNodes.has(i) || !edited(held.nodes[i])) return;
    report.keptExtras++;
    nodeRows.push(restrict(row, nodeColumns, idHere));
    const was = held.nodes[i];
    if (addedRows.has(was)) {
      nodeKeys.push(was);
      return;
    }
    const key = newRowKey("nodes", addedRows, fileId(was));
    addedRows.add(key);
    nodeKeys.push(key);
    for (const column of dirty.get(was) ?? []) {
      dirtyCells.delete(compoundKey(was, column));
      dirtyCells.add(compoundKey(key, column));
    }
  });

  // Edges: the same policy, by key alone.
  /** A row the file has turned round, turned back when an end of it was edited here. */
  const facing = (row: Row, here: Row, key: string): Row => {
    const { source, target } = fileMapping;
    const end = dirty.get(key)?.find((column) => column === source || column === target);
    if (!current.undirected || end === undefined) return row;
    // The end nobody edited says which way round the row is here.
    const other = end === source ? target : source;
    if (cellToId(row[end]) !== cellToId(here[endsHere.get(other) ?? other])) return row;
    return { ...row, [source]: row[target], [target]: row[source] };
  };
  const edgeRows: Row[] = [];
  const edgeKeys = [...fileEdges];
  const metEdges = new Set<number>();
  staged.edges.rows.forEach((row, j) => {
    const i = heldEdges.get(edgeKeys[j]);
    if (i === undefined) {
      report.added++;
      edgeRows.push(row);
      return;
    }
    metEdges.add(i);
    report.updated++;
    const key = edgeKeys[j];
    const here = current.edges.rows[i];
    edgeRows.push(lay(facing(row, here, key), here, key, edgeColumns, endsHere, ownColumns.edges));
  });
  current.edges.rows.forEach((row, i) => {
    if (metEdges.has(i) || !edited(held.edges[i])) return;
    report.keptExtras++;
    edgeRows.push(restrict(row, edgeColumns, endsHere));
    edgeKeys.push(held.edges[i]);
  });

  let doc: GraphDoc = reconcileNodes({
    ...staged,
    nodes: { ...staged.nodes, rows: nodeRows },
    edges: { ...staged.edges, rows: edgeRows },
    nodesDeclared: staged.nodesDeclared || current.nodesDeclared,
  });
  // Until here the rows could still have to be told apart by a deleted end.
  for (const at of columnOps.keys()) doc = deleteColumn(doc, "edges", setAside(at));
  // What is left without a key is a node that only the edges name.
  const taken = new Set([...held.nodes, ...nodesLeft]);
  const keyed = doc.nodes.rows.map((row, i) => {
    if (i < nodeKeys.length) return nodeKeys[i];
    const own = nodeKey(cellToId(row[doc.nodeIdColumn]) ?? "");
    const key = taken.has(own) ? newRowKey("nodes", taken) : own;
    taken.add(key);
    return key;
  });

  return {
    doc,
    overlay: {
      ...overlay,
      columnOps,
      dirtyCells,
      addedRows,
      rowKeys: { nodes: keyed, edges: edgeKeys },
      incomplete: false,
    },
    report,
  };
}

/* ---- Persistence ---- */

/** Rows whose key is not the one they would be counted, by row index. */
type RowKeyList = [number, string][];

export interface OverlayJson {
  dirtyCells: string[];
  tombstones: string[];
  addedRows: string[];
  idRenames: IdRename[];
  columnOps: ColumnOp[];
  /** Absent in an overlay saved before the keys were the file's own. */
  folded?: number;
  ends?: { source: string; target: string };
  rowKeys?: { nodes: RowKeyList; edges: RowKeyList };
  projected?: true;
  incomplete?: true;
}

export function overlayToJson(overlay: EditsOverlay, doc: GraphDoc): OverlayJson {
  const counted = countRowKeys(doc, overlay);
  const unusual = (table: EditTarget): RowKeyList =>
    (overlay.rowKeys?.[table] ?? []).flatMap(
      (key, i): RowKeyList => (key === counted[table][i] ? [] : [[i, key]]),
    );
  return {
    dirtyCells: [...overlay.dirtyCells],
    tombstones: [...overlay.tombstones],
    addedRows: [...overlay.addedRows],
    idRenames: [...overlay.idRenames],
    columnOps: [...overlay.columnOps],
    folded: overlay.folded,
    ...(overlay.ends === null ? {} : { ends: overlay.ends }),
    rowKeys: { nodes: unusual("nodes"), edges: unusual("edges") },
    ...(overlay.projected ? { projected: true } : {}),
    ...(overlay.incomplete ? { incomplete: true } : {}),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

const isTarget = (v: unknown): v is EditTarget => v === "nodes" || v === "edges";
const isType = (v: unknown): v is ColumnType => v === "text" || v === "number" || v === "bool";

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

function validColumnOp(v: unknown): ColumnOp | null {
  if (!isRecord(v) || !isTarget(v.table)) return null;
  const { table, name, from, to, type, role } = v;
  const after = isCount(v.after) ? { after: v.after } : {};
  if (v.op === "rename") {
    return typeof from === "string" && typeof to === "string"
      ? { op: "rename", table, from, to, ...after }
      : null;
  }
  if (typeof name !== "string") return null;
  switch (v.op) {
    case "add":
    case "retype":
      return isType(type) ? { op: v.op, table, name, type, ...after } : null;
    case "delete":
      return { op: "delete", table, name, ...after };
    case "role":
      return role === null || isColumnRole(role)
        ? { op: "role", table, name, role, ...after }
        : null;
    default:
      return null;
  }
}

const validIdRename = (v: unknown): IdRename | null =>
  isRecord(v) && typeof v.from === "string" && typeof v.to === "string"
    ? {
        from: v.from,
        to: v.to,
        ...(v.joined === true ? { joined: true } : {}),
        ...(Array.isArray(v.ends) ? { ends: strings(v.ends) } : {}),
      }
    : null;

const validRowKeys = (v: unknown): RowKeyList =>
  Array.isArray(v)
    ? v.filter(
        (e): e is [number, string] => Array.isArray(e) && isCount(e[0]) && typeof e[1] === "string",
      )
    : [];

/**
 * An overlay as it arrives inside a workspace, which is to say inside a link
 * anyone could have written: shapes checked, unknown op kinds dropped, and
 * anything that is not a string simply not an edit. Null when there is nothing
 * in it.
 */
export function validOverlay(value: unknown): OverlayJson | null {
  if (!isRecord(value)) return null;
  const idRenames = Array.isArray(value.idRenames)
    ? value.idRenames.map(validIdRename).filter((r): r is IdRename => r !== null)
    : [];
  const columnOps = Array.isArray(value.columnOps)
    ? value.columnOps.map(validColumnOp).filter((op): op is ColumnOp => op !== null)
    : [];
  const { folded, ends, rowKeys } = value;
  const json: OverlayJson = {
    dirtyCells: strings(value.dirtyCells),
    tombstones: strings(value.tombstones),
    addedRows: strings(value.addedRows),
    idRenames,
    columnOps,
    ...(isCount(folded) ? { folded } : {}),
    ...(isRecord(ends) && typeof ends.source === "string" && typeof ends.target === "string"
      ? { ends: { source: ends.source, target: ends.target } }
      : {}),
    ...(isRecord(rowKeys)
      ? { rowKeys: { nodes: validRowKeys(rowKeys.nodes), edges: validRowKeys(rowKeys.edges) } }
      : {}),
    ...(value.projected === true ? { projected: true } : {}),
    ...(value.incomplete === true ? { incomplete: true } : {}),
  };
  const empty =
    json.projected === undefined &&
    json.dirtyCells.length === 0 &&
    json.tombstones.length === 0 &&
    json.addedRows.length === 0 &&
    idRenames.length === 0 &&
    columnOps.length === 0;
  return empty ? null : json;
}

/**
 * A projection saved before overlays said so. It was recorded as an edit that
 * added the count, which only a projection makes, to a table only it names.
 */
const looksProjected = (json: OverlayJson, doc: GraphDoc): boolean =>
  json.folded === undefined &&
  doc.edges.name === PROJECTION_TABLE &&
  json.columnOps.some((op) => op.op === "add" && op.table === "edges" && op.name === SHARED_COUNT);

/** The overlay out of a workspace, over the document that came with it. */
export function overlayFromJson(json: OverlayJson, doc: GraphDoc): EditsOverlay {
  if (json.projected === true || looksProjected(json, doc)) return PROJECTED_OVERLAY;
  const overlay: EditsOverlay = {
    dirtyCells: new Set(json.dirtyCells),
    tombstones: new Set(json.tombstones),
    addedRows: new Set(json.addedRows),
    idRenames: json.idRenames,
    columnOps: json.columnOps,
    folded: Math.min(json.folded ?? Infinity, json.idRenames.length),
    ends: json.ends ?? null,
    projected: false,
    incomplete: json.incomplete === true,
    rowKeys: null,
  };
  const counted = countRowKeys(doc, overlay);
  const listed = (table: EditTarget): readonly string[] => {
    const keys = [...counted[table]];
    for (const [i, key] of json.rowKeys?.[table] ?? []) {
      if (i < tableOf(doc, table).rows.length) keys[i] = key;
    }
    return keys;
  };
  return { ...overlay, rowKeys: { nodes: listed("nodes"), edges: listed("edges") } };
}
