import type { CellValue, Column, ColumnText, Row, Table } from "../types";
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

/** Give a row that was given another's cells in these columns their text as well. */
export function keepWrittenIn(columns: Column[], from: Row, to: Row): Row {
  for (const { text } of columns) {
    if (text) (to as Kept)[placeOf(text.key)] = (from as Kept)[placeOf(text.key)] ?? null;
  }
  return to;
}

/** A key like this one that none of the columns has. */
export function freeTextKey(columns: readonly Column[], key: string): string {
  const taken = new Set(columns.map((column) => column.text?.key));
  // The end of a name can say that it holds ids, so what is added goes before it.
  let free = key;
  while (taken.has(free)) free = `copy of ${free}`;
  return free;
}

/** Give a row the text that one of another table has for a cell, or none. */
export function bringWritten(from: Row | undefined, was: string, to: Row, key: string): void {
  (to as Kept)[placeOf(key)] = (from as Kept | undefined)?.[placeOf(was)] ?? null;
}

/**
 * Give a column that was copied from another one a text of its own, so that
 * reading either of them again leaves the other's alone.
 */
export function copyWritten(table: Table, from: Column, to: string): Table {
  const { text } = from;
  if (text === undefined) return table;
  const key = freeTextKey(table.columns, text.key);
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

/* ---- In a workspace ---- */

/** How a column writes its numbers: 1234.5 as 1,234.50, say. */
interface NumberForm {
  /** How many digits follow the decimal mark, or null for those the number has. */
  decimals: number | null;
  point: string;
  /** What goes between the thousands. */
  group: string;
}

const PLAIN: NumberForm = { decimals: null, point: ".", group: "" };

/** The two marks a number can have, with and without grouping. */
const MARKS = [
  { point: ".", group: "" },
  { point: ".", group: "," },
  { point: ",", group: "" },
  { point: ",", group: "." },
];

function inForm(value: CellValue, { decimals, point, group }: NumberForm): string {
  if (typeof value !== "number") return String(value);
  const digits = decimals === null ? String(value) : value.toFixed(decimals);
  if (point === "." && group === "") return digits;
  const [whole, rest] = digits.split(".");
  const grouped = group === "" ? whole : whole.replace(/\B(?=(?:\d{3})+$)/g, group);
  return rest === undefined ? grouped : grouped + point + rest;
}

/** How many cells to work out the form of a column from. */
const SAMPLE = 200;

/** The form that gives back the most of a column's texts, going by its first ones. */
function formOf(rows: Row[], column: Column): NumberForm {
  const sample: [value: CellValue, text: string][] = [];
  const decimals = new Set<number | null>([null]);
  for (const row of rows) {
    const text = writtenText(row, column);
    if (text === null) continue;
    sample.push([row[column.name], text]);
    decimals.add(/[.,](\d{1,20})$/.exec(text)?.[1].length ?? 0);
    if (sample.length === SAMPLE) break;
  }
  const given = (form: NumberForm) =>
    sample.filter(([value, text]) => inForm(value, form) === text).length;
  let best = PLAIN;
  let most = given(PLAIN);
  for (const digits of decimals) {
    for (const marks of MARKS) {
      const form = { decimals: digits, ...marks };
      const count = given(form);
      if (count > most) [best, most] = [form, count];
    }
  }
  return best;
}

/** A column as a workspace has it, with the texts that JSON leaves out of the rows. */
interface SavedColumn extends Column {
  /** Gives back the texts of the cells that aren't in `written`. Plain when absent. */
  form?: NumberForm;
  /** By the row they are in. */
  written?: [row: number, text: string][];
}

export function withWritten(table: Table): Table {
  const columns = table.columns.map((column): SavedColumn => {
    if (column.text === undefined) return column;
    const form = formOf(table.rows, column);
    const written: [number, string][] = [];
    table.rows.forEach((row, i) => {
      const text = writtenText(row, column);
      if (text !== null && text !== inForm(row[column.name], form)) written.push([i, text]);
    });
    return {
      ...column,
      ...(form === PLAIN ? {} : { form }),
      ...(written.length === 0 ? {} : { written }),
    };
  });
  return { ...table, columns };
}

/** A form that can have come from anyone, or the plain one if it isn't one of the above. */
function validForm(value: unknown): NumberForm {
  if (typeof value !== "object" || value === null) return PLAIN;
  const { decimals, point, group } = value as Record<string, unknown>;
  const marks = MARKS.find((known) => known.point === point && known.group === group);
  const isCount =
    decimals === null ||
    (Number.isInteger(decimals) && Number(decimals) >= 0 && Number(decimals) <= 20);
  return marks && isCount ? { decimals: decimals as number | null, ...marks } : PLAIN;
}

/** The same for what a column's commas and dots are. */
function validMarks(value: unknown): Pick<ColumnText, "marks"> {
  if (typeof value !== "object" || value === null) return {};
  const { comma, dotsGroup } = value as Record<string, unknown>;
  if (comma === "groups") return { marks: { comma } };
  return comma === "decimal" ? { marks: { comma, dotsGroup: dotsGroup === true } } : {};
}

/**
 * The other way round. The table can have come from anyone, so whatever isn't
 * shaped like the above is left out.
 */
export function takeWritten(table: Table): Table {
  const columns = table.columns.map((column): Column => {
    const {
      text,
      form: saved,
      written,
      ...rest
    }: Omit<SavedColumn, "text" | "form"> & { text?: unknown; form?: unknown } = column;
    if (typeof text !== "object" || text === null) return rest;
    const { key, id, delimiter, dropFloat, marks, isGiven } = text as Record<string, unknown>;
    if (typeof key !== "string" || typeof id !== "boolean") return rest;
    const texts = new Map(
      (Array.isArray(written) ? (written as unknown[]) : []).filter(
        (cell): cell is [unknown, string] => Array.isArray(cell) && typeof cell[1] === "string",
      ),
    );
    const form = validForm(saved);
    if (texts.size > 0 || form !== PLAIN) {
      keepTexts(table.rows, rest.name, key, (row, i) => {
        const value = row[rest.name] ?? null;
        const cell = value === null ? undefined : (texts.get(i) ?? inForm(value, form));
        return cell === String(value) ? undefined : cell;
      });
    }
    return {
      ...rest,
      text: {
        key,
        id,
        ...(typeof delimiter === "string" ? { delimiter } : {}),
        ...(dropFloat === true ? { dropFloat } : {}),
        ...validMarks(marks),
        ...(isGiven === true ? { isGiven } : {}),
      },
    };
  });
  return { ...table, columns };
}
