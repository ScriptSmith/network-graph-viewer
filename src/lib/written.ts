import type { CellValue, Column, Row, Table } from "../types";
import type { ColumnReading } from "./infer";

/**
 * What the file had in a cell, where reading it lost some of that.
 *
 * 1.10 is an amount and an id, and what it is depends on whether its column is
 * an end of the edges, which the user can change after the file is read. As an
 * amount it is the number 1.1, so its text is kept for `readForEnds` in
 * parse.ts to read again.
 *
 * It is kept on the row, under a symbol of the column's own. Every edit copies
 * the rows it touches, and a symbol goes along with the copy, while whatever
 * lists a row's columns or writes them down passes over it. A cell that holds
 * anything but what the text was read as has been edited since, and is then what
 * it says. So that goes beside the text, unless it is only the text as a number,
 * which it nearly always is: a pair takes three times the room.
 */
type Kept = Record<symbol, string | [text: string, value: CellValue] | null | undefined>;

/** By what the file calls the column, so that it can be renamed here. */
const placeOf = (key: string): symbol => Symbol.for(`written in ${key}`);

/** A cell as text: the file's own, unless it has been edited. Null when it is blank. */
export function writtenText(
  row: Row,
  { name, text }: Pick<Column, "name" | "text">,
): string | null {
  const value = row[name] ?? null;
  const kept = text && (row as Kept)[placeOf(text.key)];
  const [was, readAs] = typeof kept === "string" ? [kept, Number(kept)] : (kept ?? []);
  if (was !== undefined && readAs === value) return was;
  return value === null ? null : String(value);
}

/** A copy of a row with its cells in these columns as text, to be read again. */
export function asWritten(row: Row, columns: Column[]): Row {
  const next = { ...row };
  for (const column of columns) {
    next[column.name] = writtenText(row, column);
    if (column.text) (next as Kept)[placeOf(column.text.key)] = null;
  }
  return next;
}

/** Keep the texts there are of a column's cells beside what the cells hold. */
function keepTexts(
  rows: Row[],
  name: string,
  key: string,
  textOf: (row: Row, i: number) => string | undefined,
): void {
  const place = placeOf(key);
  rows.forEach((row, i) => {
    const text = textOf(row, i) ?? null;
    const value = row[name] ?? null;
    // On every row, with a text or without, so that they all have one shape.
    (row as Kept)[place] = text === null || Number(text) === value ? text : [text, value];
  });
}

/** Put what a column's cells are read as in place of their text. Whether that lost any of it. */
export function readCells(
  rows: Row[],
  name: string,
  key: string,
  read: ColumnReading["read"],
): boolean {
  let isLossy = false;
  const texts = rows.map((row) => {
    const text = row[name];
    const value = (row[name] = read(text));
    if (value === text || value === null || typeof text !== "string") return;
    if (String(value) === text.trim()) return;
    isLossy = true;
    return text;
  });
  if (isLossy) keepTexts(rows, name, key, (_, i) => texts[i]);
  return isLossy;
}

/** Give a row that was made anew what is kept on the one it was made from. */
export function keepWritten(from: Row, to: Row): Row {
  for (const place of Object.getOwnPropertySymbols(from)) {
    (to as Kept)[place] = (from as Kept)[place];
  }
  return to;
}

/**
 * Give a column that was copied from another one a text of its own, so that
 * reading either of them again leaves the other's alone.
 */
export function copyWritten(table: Table, from: Column, to: string): Table {
  const { text } = from;
  if (text === undefined) return table;
  const taken = new Set(table.columns.map((column) => column.text?.key));
  // The end of a name can say that it holds ids, so what is added goes before it.
  let key = `copy of ${text.key}`;
  while (taken.has(key)) key = `copy of ${key}`;
  return {
    ...table,
    columns: table.columns.map((column) =>
      column.name === to ? { ...column, text: { ...text, key } } : column,
    ),
    rows: table.rows.map((row) => ({
      ...row,
      [placeOf(key)]: (row as Kept)[placeOf(text.key)] ?? null,
    })),
  };
}

/** A column as a workspace has it, with the texts that JSON leaves out of the rows. */
interface SavedColumn extends Column {
  /** By the row they are in. */
  written?: [row: number, text: string][];
}

export function withWritten(table: Table): Table {
  const columns = table.columns.map((column): SavedColumn => {
    if (column.text === undefined) return column;
    const written = table.rows.flatMap((row, i): [number, string][] => {
      const text = writtenText(row, column);
      return text === null || text === String(row[column.name]) ? [] : [[i, text]];
    });
    return written.length === 0 ? column : { ...column, written };
  });
  return { ...table, columns };
}

/**
 * The other way round. The table can have come from anyone, so whatever isn't
 * shaped like the above is left out.
 */
export function takeWritten(table: Table): Table {
  const columns = table.columns.map((column): Column => {
    const { text, written, ...rest }: Omit<SavedColumn, "text"> & { text?: unknown } = column;
    if (typeof text !== "object" || text === null) return rest;
    const { key, id, delimiter, dropFloat } = text as Record<string, unknown>;
    if (typeof key !== "string" || typeof id !== "boolean") return rest;
    const texts = new Map(
      (Array.isArray(written) ? (written as unknown[]) : []).filter(
        (cell): cell is [unknown, string] => Array.isArray(cell) && typeof cell[1] === "string",
      ),
    );
    if (texts.size > 0) keepTexts(table.rows, rest.name, key, (_, i) => texts.get(i));
    return {
      ...rest,
      text: {
        key,
        id,
        ...(typeof delimiter === "string" ? { delimiter } : {}),
        ...(dropFloat === true ? { dropFloat } : {}),
      },
    };
  });
  return { ...table, columns };
}
