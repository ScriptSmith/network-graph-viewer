import type { CellValue, Column, ColumnType, GraphStyle, Row, Table } from "../../types";
import { parseCell } from "../cells";
import { inferColumnRole } from "../parse";

/**
 * Shared plumbing for the two XML graph formats. Both are read with the
 * platform's own DOMParser and written with XMLSerializer, which is why
 * neither needs a library. The parts that are about tables rather than about
 * XML (`coerceColumns`, `cellToText`, `tableFrom`, `uniqueName` and what they
 * use) are DOT's and JSON's too.
 */

/**
 * What our own files say wrote them. In one of those the ids are the ids the
 * document had, so the reader has nothing to work out from the labels.
 */
export const CREATOR = "Network Graph Viewer";

/** The column an id is kept in when a label takes its place as the node id. */
export const ORIGINAL_ID_COLUMN = "Original id";

/**
 * Where a file that has directed edges and others says which is which. A
 * document is one or the other, and a file with any directed ones is read as
 * directed: the other way round, what it says of those would be lost.
 */
export const DIRECTION_COLUMN = "Direction";

export function parseXml(text: string, what: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const failure = doc.querySelector("parsererror");
  if (failure) {
    throw new Error(`That ${what} file could not be parsed: ${failure.textContent?.trim()}`);
  }
  return doc;
}

/**
 * An element's own children of one name, whatever namespace they are in. A
 * node can hold other nodes, and what is inside those belongs to them.
 */
export function childrenNamed(parent: Element, name: string): Element[] {
  const found: Element[] = [];
  for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
    if (child.localName === name) found.push(child);
  }
  return found;
}

/** The ids an edge's element names for its ends, or null when it leaves one out. */
export function endsOf(edge: Element): [source: string, target: string] | null {
  const source = edge.getAttribute("source")?.trim() ?? "";
  const target = edge.getAttribute("target")?.trim() ?? "";
  return source === "" || target === "" ? null : [source, target];
}

/** Declared attribute types map onto the three column types we keep. */
export function columnTypeFrom(declared: string | null): ColumnType {
  switch ((declared ?? "").toLowerCase()) {
    case "integer":
    case "int":
    case "long":
    case "short":
    case "byte":
    case "biginteger":
    case "float":
    case "double":
    case "decimal":
    case "bigdecimal":
      return "number";
    case "boolean":
    case "bool":
      return "bool";
    default:
      return "text";
  }
}

/**
 * The type a file can promise for a column. One of numbers with a word in it is
 * text to every other program, some of which refuse a file that says different.
 */
export function declaredTypeFor({ name, type }: Column, rows: Row[]): string {
  const holds = (wanted: "number" | "boolean") =>
    rows.every((row) => textIn(row, name) === "" || typeof row[name] === wanted);
  if (type === "number" && holds("number")) return "double";
  if (type === "bool" && holds("boolean")) return "boolean";
  return "string";
}

/**
 * Coerce a raw attribute string into the column's type. One that does not read
 * as that type stays the text it was, since a word among the numbers is better
 * than a hole where the word was. The exception is NaN, which is how these
 * formats write a number that is missing.
 */
function coerce(raw: string, type: ColumnType): CellValue {
  if (raw === "") return null;
  if (type === "text") return raw;
  if (type === "number" && !isFinite(Number(raw))) return /^\s*nan\s*$/i.test(raw) ? null : raw;
  return parseCell(type, raw);
}

/**
 * Whether a number is a whole one with more digits than a number can hold,
 * which would come back rounded: two long ids a digit apart would be one id.
 */
export function losesDigits(raw: string): boolean {
  const whole = /^\s*[+-]?0*(\d+)\s*$/.exec(raw);
  return whole !== null && whole[1].length > 15 && String(Number(whole[1])) !== whole[1];
}

/**
 * Turn the strings a reader has collected into cells of each column's type. A
 * number column holding an integer that would lose digits becomes a text one,
 * all of it, so that the ids in it still compare like with like.
 */
export function coerceColumns(rows: Row[], columns: Column[]): void {
  for (const column of columns) {
    const { name } = column;
    const tooLong = (row: Row) => {
      const value = row[name];
      return typeof value === "string" && losesDigits(value);
    };
    if (column.type === "number" && rows.some(tooLong)) column.type = "text";
    for (const row of rows) {
      const value = row[name];
      if (typeof value === "string") row[name] = coerce(value, column.type);
    }
  }
}

/**
 * Set what the columns' values are for. A file that declares its types says
 * nothing of that, so it is worked out from the cells once they have been typed.
 */
export function inferRoles(rows: Row[], columns: Column[]): void {
  for (const column of columns) {
    const role = inferColumnRole(rows, column.name, column.type);
    if (role !== undefined) column.role = role;
  }
}

export function cellToText(value: CellValue): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/** A cell as text by column name, blank where the row says nothing of the column. */
export function textIn(row: Row, name: string): string {
  return Object.hasOwn(row, name) ? cellToText(row[name] ?? null) : "";
}

/**
 * Write a cell by column name. Assigning to `__proto__` sets an object's
 * prototype rather than a property, so a column of that name is defined.
 */
export function setCell(row: Row, name: string, value: CellValue): void {
  if (name === "__proto__") {
    Object.defineProperty(row, name, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else row[name] = value;
}

/**
 * Assemble a table from rows built as loose maps, filling every column on
 * every row so downstream code never has to test for missing keys. Read by own
 * property, or a column called `constructor` would find a function in the rows
 * that say nothing about it.
 */
export function tableFrom(name: string, columns: Column[], rows: Row[]): Table {
  const filled = rows.map((row) => {
    const full: Row = {};
    for (const column of columns) {
      setCell(
        full,
        column.name,
        Object.hasOwn(row, column.name) ? (row[column.name] ?? null) : null,
      );
    }
    return full;
  });
  return { name, columns, rows: filled };
}

/**
 * Columns for what a format says outside its declared attributes: an edge's
 * label, a node's dates. Each appears the first time something has a value for
 * it, so a file that never uses one gets no empty column, and is a number
 * column for as long as numbers are all it has been given.
 */
export function impliedColumns(taken: Set<string>): {
  columns: Column[];
  /** Writes the cell and says which column it went in, or null for a blank. */
  put: (row: Row, name: string, value: CellValue) => string | null;
} {
  const byName = new Map<string, Column>();
  const columns: Column[] = [];
  const put = (row: Row, name: string, value: CellValue) => {
    if (value === null || value === "") return null;
    let column = byName.get(name);
    if (!column) {
      column = { name: uniqueName(taken, name), type: "number" };
      byName.set(name, column);
      columns.push(column);
    }
    if (typeof value !== "number") column.type = "text";
    setCell(row, column.name, value);
    return column.name;
  };
  return { columns, put };
}

/** A number where the text reads as one, else the text, for values with no declared type. */
export function numberOrText(raw: string | null): CellValue {
  // An open end is a blank, however the writer spells forever.
  if (raw === null || raw.trim() === "" || /^\s*[+-]?inf(inity)?\s*$/i.test(raw)) return null;
  return isFinite(Number(raw)) && !losesDigits(raw) ? Number(raw) : raw;
}

/**
 * The labels as node ids, or null when they can't be: every node needs one and
 * no two may share one. Ids are trimmed wherever the graph reads them, so two
 * labels a space apart are one id, and are compared here as one.
 *
 * An edge can name a node that the file doesn't describe, by an id that among
 * labels could be mistaken for somebody's name. Then the ids stay.
 */
export function labelsAsIds(
  labels: string[],
  rawIds: string[],
  ends: ReturnType<typeof endsOf>[],
): string[] | null {
  const described = new Set(rawIds);
  if (ends.some((pair) => pair?.some((id) => !described.has(id)))) return null;
  const ids = labels.map((label) => label.trim());
  return ids.length > 0 && !ids.includes("") && new Set(ids).size === ids.length ? ids : null;
}

/**
 * The column our writers took a file's labels from. They label a node with that
 * column's cell, and with its id where the cell is blank. Numbers are compared
 * as numbers, since a program that has saved the file again may have written 2
 * as 2.0 in the column and left the label alone.
 */
export function columnBehind(
  labels: string[],
  ids: string[],
  rows: Row[],
  columns: Column[],
): string | null {
  const source = columns.find(({ name, type }) =>
    rows.every((row, i) => {
      const cell = textIn(row, name).trim();
      const label = cell === "" ? ids[i] : cell;
      return (
        labels[i] === label ||
        (type === "number" && numberOrText(labels[i]) === numberOrText(label))
      );
    }),
  );
  return source?.name ?? null;
}

/**
 * What a graph file settles about how it looks: labels that are not the ids are
 * what its nodes are called, and its edges can be asked for without their
 * arrowheads. Undefined when it settles nothing.
 */
export function statedStyle(
  labelColumn: string | null,
  arrows = true,
): Partial<GraphStyle> | undefined {
  if (arrows && labelColumn === null) return undefined;
  return {
    ...(arrows ? {} : { arrows: false }),
    ...(labelColumn === null ? {} : { nodeLabel: `column:${labelColumn}` }),
  };
}

/**
 * What to say of a file with several graphs, of which the first is opened. They
 * are not read as one: networkx, for one, writes graphs that have nothing to do
 * with each other into a file, and an id can stand for another node in each.
 */
export function onlyFirst(graphs: number): string | undefined {
  if (graphs < 2) return undefined;
  return `This file holds ${graphs} graphs, and only the first of them was opened.`;
}

/** A column name that has not been used yet in this list. */
export function uniqueName(taken: Set<string>, wanted: string): string {
  const base = wanted.trim() === "" ? "Attribute" : wanted.trim();
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  for (let i = 2; ; i++) {
    const candidate = `${base} ${i}`;
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
}

/**
 * Everything outside what XML 1.0 allows: most control characters, the two
 * noncharacters at the end of the first plane, and half of a surrogate pair.
 * There is no escape for these, so one in a cell makes a file nothing can open.
 */
const NOT_XML = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;

/** A tree as XML that will parse again, which the platform's own doesn't promise. */
export function serializeNode(node: Node): string {
  return (
    new XMLSerializer()
      .serializeToString(node)
      .replace(NOT_XML, "")
      // Written bare, which the serializer does in text, it is read as a newline.
      .replace(/\r/g, "&#xD;")
  );
}

export function serialize(doc: Document): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serializeNode(doc)}`;
}
