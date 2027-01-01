import type { CellValue, Column, GraphDoc, Row, Table } from "../types";
import { cellToId } from "./cells";
import { findColumn, guessNodeIdColumn, uniqueColumnName } from "./doc";
import { withTable } from "./edit";
import { asWhole, holdsWholeFloats, readForEnds } from "./parse";
import { bringWritten, freeTextKey, writtenText } from "./written";

/**
 * Attributes of the nodes that are in a file of their own: one row per node,
 * with a column that names it. They are laid over the node table as an edit, so
 * one undo takes them back and "Update data" keeps them.
 *
 * A node is known by its id. An end of the edges is read as ids and a column of
 * this file as whatever is in it, so the same 1.10 is text there and a number
 * here. A cell is therefore looked for by its text in the file first, and then
 * by its value.
 */

export interface AttributeMatch {
  /** The row of each node that has one, by the node's id. */
  rows: ReadonlyMap<string, Row>;
  /** The ids, with their rows, that are of no node. */
  others: ReadonlyMap<string, Row>;
  /** How many rows name a node that an earlier one does. */
  repeated: number;
}

/** A column of the file, and the column of the nodes it goes to. */
export interface AttributeColumn {
  from: string;
  to: string;
  /** Whether the nodes have that column, and get these values in it. */
  isUpdate: boolean;
}

export function nodeIds(doc: GraphDoc): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const row of doc.nodes.rows) {
    const id = cellToId(row[doc.nodeIdColumn]);
    if (id !== null) ids.add(id);
  }
  return ids;
}

/** Gives the id in a row: a node's if it can be read as one, or null if it is blank. */
function idReader(
  table: Table,
  key: Column,
  known: ReadonlySet<string>,
): (row: Row) => string | null {
  const dropsFloat = holdsWholeFloats(table, key);
  return (row) => {
    const written = cellToId(writtenText(row, key));
    if (written === null || known.has(written)) return written;
    const value = row[key.name] ?? null;
    const read = cellToId(dropsFloat ? asWhole(written) : value);
    return read !== null && known.has(read) ? read : written;
  };
}

/** The column of the file that names the most nodes. */
export function guessKeyColumn(doc: GraphDoc, table: Table): string {
  const known = nodeIds(doc);
  let best = guessNodeIdColumn(table);
  let most = 0;
  // The likeliest by its name goes first, and keeps its place in a tie.
  for (const column of [...table.columns].sort(
    (a, b) => Number(b.name === best) - Number(a.name === best),
  )) {
    const found = new Set<string>();
    const idIn = idReader(table, column, known);
    for (const row of table.rows) {
      const id = idIn(row);
      if (id !== null && known.has(id)) found.add(id);
    }
    if (found.size > most) [best, most] = [column.name, found.size];
  }
  return best;
}

/**
 * The file's table with this column naming the nodes. A table is opened as if it
 * were edges, and the two columns that were guessed to be their ends are ids
 * then, which an age or an amount isn't.
 */
export const readAttributes = (table: Table, key: string): Table =>
  readForEnds(table, { source: key, target: key });

export function matchAttributes(doc: GraphDoc, table: Table, keyName: string): AttributeMatch {
  const known = nodeIds(doc);
  const key = findColumn(table, keyName);
  const rows = new Map<string, Row>();
  const others = new Map<string, Row>();
  let repeated = 0;
  if (key === undefined) return { rows, others, repeated };
  const idIn = idReader(table, key, known);
  for (const row of table.rows) {
    const id = idIn(row);
    if (id === null) continue;
    const held = known.has(id) ? rows : others;
    if (held.has(id)) repeated++;
    else held.set(id, row);
  }
  return { rows, others, repeated };
}

/**
 * Where each column of the file would go. One that the nodes have already gets
 * the new values, so the same file can be added again when it has changed. That
 * is left alone if it holds something else: the ids, a measure, or another type.
 */
export function attributeColumns(
  { nodes, nodeIdColumn }: GraphDoc,
  table: Table,
  keyName: string,
): AttributeColumn[] {
  const taken: Table = { ...nodes, columns: [...nodes.columns, ...table.columns] };
  return table.columns.flatMap(({ name, type }): AttributeColumn[] => {
    if (name === keyName) return [];
    const held = findColumn(nodes, name);
    if (held === undefined) return [{ from: name, to: name, isUpdate: false }];
    if (name !== nodeIdColumn && !held.computed && held.type === type) {
      return [{ from: name, to: name, isUpdate: true }];
    }
    const to = uniqueColumnName(taken, name);
    taken.columns = [...taken.columns, { name: to, type }];
    return [{ from: name, to, isUpdate: false }];
  });
}

export function withAttributes(
  doc: GraphDoc,
  table: Table,
  { rows, others }: AttributeMatch,
  columns: readonly AttributeColumn[],
  /** Whether the rows that are of no node become nodes. */
  addOthers = false,
): GraphDoc {
  const { nodes, nodeIdColumn } = doc;
  const extra = addOthers ? [...others] : [];
  const going = columns.flatMap(({ from, to }) => {
    const source = findColumn(table, from);
    return source === undefined ? [] : [{ source, to }];
  });
  if ((rows.size === 0 || going.length === 0) && extra.length === 0) return doc;

  const added: Column[] = [];
  /** Where the text that a number has lost goes, for each column that keeps any. */
  const texts: { from: string; to: string; isNew: boolean }[] = [];
  for (const { source, to } of going) {
    const held = findColumn(nodes, to);
    const was = source.text?.key;
    if (held === undefined) {
      const key = was && freeTextKey([...nodes.columns, ...added], was);
      const text = source.text && key ? { text: { ...source.text, key } } : {};
      added.push({ ...source, name: to, ...text });
      if (was && key) texts.push({ from: was, to: key, isNew: true });
    } else if (held.text) texts.push({ from: was ?? "", to: held.text.key, isNew: false });
  }

  const lay = (onto: Row, row: Row | undefined): Row => {
    if (row !== undefined) {
      for (const { source, to } of going) {
        onto[to] = Object.hasOwn(row, source.name) ? row[source.name] : null;
      }
    }
    for (const { from, to, isNew } of texts) {
      if (row !== undefined || isNew) bringWritten(row, from, onto, to);
    }
    return onto;
  };
  const blank = (columnsOf: readonly Column[]) =>
    Object.fromEntries(columnsOf.map(({ name }): [string, CellValue] => [name, null]));
  const empty = blank(added);

  const changed = nodes.rows.map((row) => {
    const id = cellToId(row[nodeIdColumn]);
    const given = id === null ? undefined : rows.get(id);
    return given === undefined && added.length === 0 ? row : lay({ ...row, ...empty }, given);
  });
  const whole = blank([...nodes.columns, ...added]);
  for (const [id, row] of extra) changed.push(lay({ ...whole, [nodeIdColumn]: id }, row));

  const next = withTable(doc, "nodes", {
    ...nodes,
    columns: [...nodes.columns, ...added],
    rows: changed,
  });
  const shown = doc.mapping.nodeAttrs;
  if (shown === undefined || added.length === 0) return next;
  const nodeAttrs = [...shown, ...added.map(({ name }) => name)];
  return { ...next, mapping: { ...doc.mapping, nodeAttrs } };
}
