import type { CellValue, Column, ColumnType, Dataset, GraphDoc, Row, Table } from "../../types";
import { cellToId } from "../cells";
import { buildDoc, DEFAULT_NODE_ID_COLUMN, reconcileNodes } from "../doc";
import { guessMapping, inferColumnRole } from "../parse";
import type { ImportedGraph, Position } from "./types";
import { losesDigits, setCell, statedStyle, tableFrom } from "./xml";

/**
 * JSON, in the two shapes a network arrives in.
 *
 * A file can be a table: an array of records, or one record per line, which is
 * what a database export or a log looks like and is read here the way a CSV is.
 * Or it can be node-link, the shape d3 and NetworkX write, where an object
 * carries a `nodes` array beside a `links` one; that is the document's two
 * tables already, so node attributes arrive as node attributes instead of being
 * projected off the edges. Cytoscape's own JSON is that shape one level down,
 * and is read as it. An object holding neither is read as a workbook, one table
 * per array of records in it, since that is what a sheet is.
 *
 * Unlike delimited text there is nothing to guess about a value: JSON states
 * whether it is a number, a string or a boolean, so a zero-padded id written as
 * a string stays text here the way it does coming out of parquet. Anything
 * deeper than a scalar becomes its own JSON text, because a cell holds one
 * value and dropping the rest would lose what the file said.
 */

export const JSON_EXTENSIONS = [".json", ".jsonl", ".ndjson", ".cyjs"];

/** What the `nodes` array is paired with, under the names writers use for it. */
const LINK_KEYS = ["links", "edges"];

/** Keys that name a node, in the order they are believed. */
const ID_KEYS = ["id", "name", "key", "label", "node"];

/** Text that opens the way JSON opens, once the other formats are ruled out. */
export function looksLikeJson(head: string): boolean {
  // `\s` covers the byte order mark as well as the spaces a writer indents with.
  return /^\s*[[{]/.test(head);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** A JSON value as a cell, which is the same value unless it is deeper than one. */
function jsonCell(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return isFinite(value) ? value : null;
  }
  return JSON.stringify(value) ?? null;
}

/** Every key any record uses, in the order the file first uses it. */
function namesOf(records: Record<string, unknown>[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(key);
    }
  }
  return names;
}

function rowOf(record: Record<string, unknown>, names: string[]): Row {
  const row: Row = {};
  for (const name of names) {
    setCell(row, name, Object.hasOwn(record, name) ? jsonCell(record[name]) : null);
  }
  return row;
}

/**
 * The type the file stated. Every value carries its own type in JSON, so this
 * counts what is there rather than sampling and guessing: a column of strings
 * is text however numeric those strings look, and a column that mixes shapes is
 * text because that is the only cell all of them fit in.
 */
function declaredType(rows: Row[], name: string): ColumnType {
  let seen = 0;
  let numbers = 0;
  let booleans = 0;
  for (const row of rows) {
    const value = row[name];
    if (value === null) continue;
    seen++;
    if (typeof value === "number") numbers++;
    else if (typeof value === "boolean") booleans++;
  }
  if (seen === 0) return "text";
  if (numbers === seen) return "number";
  if (booleans === seen) return "bool";
  return "text";
}

/** Types the file settled, roles still inferred: what a value is *for* is a guess either way. */
function columnsOf(rows: Row[], names: string[]): Column[] {
  return names.map((name) => {
    const type = declaredType(rows, name);
    const role = inferColumnRole(rows, name, type);
    return role === undefined ? { name, type } : { name, type, role };
  });
}

const tableOf = (name: string, rows: Row[], names: string[]): Table =>
  tableFrom(name, columnsOf(rows, names), rows);

/**
 * The line-delimited form: one JSON value per line, which is not a JSON
 * document and so is only reached once the document parse has failed. A line
 * that fails after others have parsed names itself; a first line that fails
 * means this was never line-delimited, and the document's own complaint is the
 * one worth repeating.
 */
function readLines(body: string, name: string, whole: unknown): unknown[] {
  const values: unknown[] = [];
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "") continue;
    try {
      values.push(JSON.parse(lines[i]));
    } catch {
      if (values.length === 0) {
        const said = whole instanceof Error ? whole.message : "it could not be read";
        throw new Error(`"${name}" is not valid JSON: ${said}`);
      }
      throw new Error(`Line ${i + 1} of "${name}" is not valid JSON.`);
    }
  }
  if (values.length === 0) throw new Error(`"${name}" is empty.`);
  return values;
}

/**
 * Put quotes round the whole numbers that are too long to be read as numbers.
 * `JSON.parse` rounds them, so that two ids a digit apart become one node, and
 * what it rounded is gone by the time it returns. The parser can show a reviver
 * the original digits, but only in browsers newer than some still in use, and
 * it would be called for every value in the file.
 *
 * Digits inside a string are left alone, which means finding the strings; a
 * file with no run of digits that long is spared the search.
 */
function quoteLongIntegers(text: string): string {
  if (!/\d{16}/.test(text)) return text;
  const parts: string[] = [];
  let written = 0;
  let at = 0;
  while (at < text.length) {
    const quote = text.indexOf('"', at);
    const end = quote === -1 ? text.length : quote;
    const between = end - at < 16 ? "" : text.slice(at, end);
    if (/\d{16}/.test(between)) {
      const quoted = between.replace(/-?\d[\d.eE+-]*/g, (n) => (losesDigits(n) ? `"${n}"` : n));
      parts.push(text.slice(written, at), quoted);
      written = end;
    }
    at = quote === -1 ? text.length : endOfString(text, quote);
  }
  parts.push(text.slice(written));
  return parts.join("");
}

/** Where the string that opens at `from` is over: past the first quote not escaped. */
function endOfString(text: string, from: number): number {
  let close = from;
  for (;;) {
    close = text.indexOf('"', close + 1);
    if (close === -1) return text.length;
    let slash = close - 1;
    while (text[slash] === "\\") slash--;
    if ((close - slash) % 2 === 1) return close + 1;
  }
}

function readJson(text: string, name: string): unknown {
  // A byte order mark is whitespace to a person and a syntax error to JSON.parse.
  const body = quoteLongIntegers(text.replace(/^\uFEFF/, ""));
  try {
    return JSON.parse(body);
  } catch (error) {
    return readLines(body, name, error);
  }
}

/** One table per named array, skipping the arrays that hold no usable rows. */
function tablesFrom(arrays: [string, unknown[]][]): Table[] {
  const tables: Table[] = [];
  for (const [key, entries] of arrays) {
    const records = entries.filter(isRecord);
    if (records.length === 0) continue;
    const names = namesOf(records);
    // Two fields is the same floor a sheet has: an edge needs both its ends.
    if (names.length < 2) continue;
    tables.push(
      tableOf(
        key,
        records.map((record) => rowOf(record, names)),
        names,
      ),
    );
  }
  return tables;
}

/**
 * The tabular reading: an array of records is one table, and an object is a
 * workbook, one table per array of records it holds, so a file carrying an edge
 * list beside a lookup opens with both to choose between. An object that yields
 * no table that way is one record itself, which is what a file holding a single
 * row looks like, and what a line-delimited file with one line in it parses as.
 */
function toDataset(value: unknown, name: string): Dataset {
  const stem = name.replace(/\.[^.]+$/, "");
  const table = stem === "" ? "Records" : stem;
  const arrays: [string, unknown[]][] = Array.isArray(value)
    ? [[table, value]]
    : isRecord(value)
      ? Object.entries(value).filter((e): e is [string, unknown[]] => Array.isArray(e[1]))
      : [];

  let tables = tablesFrom(arrays);
  if (tables.length === 0 && isRecord(value)) tables = tablesFrom([[table, [value]]]);

  if (tables.length === 0) {
    throw new Error(
      `No usable table in "${name}". A JSON graph is an array of objects with at ` +
        `least two fields each, one object per line, or an object with "nodes" and "links" arrays.`,
    );
  }
  return { fileName: name, tables };
}

interface NodeLink {
  nodes: unknown[];
  links: unknown[];
  directed: boolean;
}

function nodeLinkOf(value: unknown): NodeLink | null {
  if (!isRecord(value) || !Array.isArray(value.nodes)) return null;
  const key = LINK_KEYS.find((k) => Array.isArray(value[k]));
  if (key === undefined) return null;
  const links = value[key] as unknown[];
  return { nodes: value.nodes, links, directed: !saysUndirected(value, links) };
}

/**
 * Only a file that says so is undirected: with `"directed": false`, or in the
 * options that Graphology writes. Its "mixed" is what a graph is unless told
 * otherwise, so there the edges say.
 */
function saysUndirected(value: Record<string, unknown>, links: unknown[]): boolean {
  if (value.directed === false) return true;
  const type = isRecord(value.options) ? value.options.type : undefined;
  if (type !== "mixed") return type === "undirected";
  return links.length > 0 && links.every((link) => isRecord(link) && link.undirected === true);
}

function fromNodeLink(source: NodeLink, name: string): ImportedGraph {
  const records = source.nodes.filter(isRecord);
  const nodeNames = namesOf(records);
  const idColumn =
    ID_KEYS.map((key) => nodeNames.find((n) => n.toLowerCase() === key)).find(
      (n) => n !== undefined,
    ) ??
    nodeNames[0] ??
    DEFAULT_NODE_ID_COLUMN;
  const nodeColumns = [idColumn, ...nodeNames.filter((n) => n !== idColumn)];
  // A node can be written as the bare id rather than as a record of one field.
  const nodeRows: Row[] = source.nodes.map((entry) =>
    isRecord(entry) ? rowOf(entry, nodeNames) : { [idColumn]: jsonCell(entry) },
  );

  const declared = new Set<string>();
  for (const row of nodeRows) {
    const id = cellToId(row[idColumn]);
    if (id !== null) declared.add(id);
  }

  const linkRecords = source.links.filter(isRecord);
  const linkNames = namesOf(linkRecords);
  // `source` and `target` is the convention, and the same header hints that read
  // a CSV read anything else. The hints alone would take an edge's `start` and
  // `end` dates for its ends if they came first. Below two fields there is
  // nothing to find, and an endpoint column has to exist either way for the
  // edges to have ends.
  const mapping =
    linkNames.includes("source") && linkNames.includes("target")
      ? { source: "source", target: "target" }
      : linkNames.length >= 2
        ? guessMapping({
            name: "Edges",
            columns: linkNames.map((n) => ({ name: n, type: "text" as const })),
            rows: [],
          })
        : { source: "Source", target: "Target" };

  // Node-link files predating d3 v4 index into the nodes array instead of
  // naming ids. Read that way only when every endpoint is an index and none of
  // them is a declared id, so a graph whose nodes really are numbered 0, 1, 2
  // keeps its own numbering.
  const ends = linkRecords.flatMap((r) => [r[mapping.source], r[mapping.target]]);
  const byIndex =
    ends.length > 0 &&
    ends.every(
      (v) =>
        typeof v === "number" &&
        Number.isInteger(v) &&
        v >= 0 &&
        v < nodeRows.length &&
        !declared.has(String(v)),
    );

  const endpoint = (raw: unknown): CellValue => {
    // A simulation replaces an endpoint with the node it resolved to, so a graph
    // serialized after d3 has run carries the whole node record here.
    if (isRecord(raw)) return raw[idColumn] === undefined ? jsonCell(raw) : jsonCell(raw[idColumn]);
    if (byIndex && typeof raw === "number") return nodeRows[raw][idColumn];
    return jsonCell(raw);
  };

  const edgeColumns = [
    mapping.source,
    mapping.target,
    ...linkNames.filter((n) => n !== mapping.source && n !== mapping.target),
  ];
  const edgeRows: Row[] = linkRecords.map((record) => ({
    ...rowOf(record, linkNames),
    [mapping.source]: endpoint(record[mapping.source]),
    [mapping.target]: endpoint(record[mapping.target]),
  }));

  const doc: GraphDoc = {
    name,
    nodes: tableOf("Nodes", nodeRows, nodeColumns),
    edges: tableOf("Edges", edgeRows, edgeColumns),
    nodeIdColumn: idColumn,
    mapping: { source: mapping.source, target: mapping.target, attrs: edgeColumns.slice(2) },
    nodesDeclared: true,
    ...(source.directed ? {} : { undirected: true }),
  };
  // An edge may name a node the nodes array left out; it still exists.
  return { doc: reconcileNodes(doc) };
}

interface Cytoscape {
  graph: NodeLink;
  /** Where each node was drawn, in the order of the nodes. */
  positions: unknown[];
}

interface CytoscapeElement {
  data: Record<string, unknown>;
  group?: unknown;
  position?: unknown;
}

const isElement = (v: unknown): v is CytoscapeElement & Record<string, unknown> =>
  isRecord(v) && isRecord(v.data);

const hasEnds = ({ data }: CytoscapeElement) =>
  data.source !== undefined && data.target !== undefined;

/**
 * Cytoscape's JSON, from the desktop program (`.cyjs`) and from Cytoscape.js.
 * An element's columns are under `data`, with the position and what is selected
 * beside it. The elements are in two lists or in one, and either may be the
 * whole file. One list with no name to go by takes an edge to be sure of it.
 * Two are laid out as node-link is, so there the ids and the ends have to be in
 * the `data`: React Flow has one too, with those beside it.
 */
function cytoscapeOf(value: unknown): Cytoscape | null {
  const bare = isRecord(value) && Array.isArray(value.nodes) && Array.isArray(value.edges);
  const elements = isRecord(value) && !bare ? value.elements : value;
  let nodes: unknown[] = [];
  let edges: unknown[] = [];
  if (Array.isArray(elements)) {
    const isEdge = (e: unknown) => isElement(e) && (e.group === "edges" || hasEnds(e));
    nodes = elements.filter((e) => !isEdge(e));
    edges = elements.filter(isEdge);
    if (edges.length === 0 && !isRecord(value)) return null;
  } else if (isRecord(elements)) {
    if (Array.isArray(elements.nodes)) nodes = elements.nodes;
    if (Array.isArray(elements.edges)) edges = elements.edges;
  }
  if (nodes.length + edges.length === 0) return null;
  if (!nodes.every(isElement) || !edges.every(isElement)) return null;
  if (bare && !(nodes.every((n) => n.id === undefined) && edges.every(hasEnds))) return null;
  return {
    graph: {
      nodes: nodes.map((n) => n.data),
      links: edges.map((e) => e.data),
      directed: !isRecord(value) || value.directed !== false,
    },
    positions: nodes.map((n) => n.position),
  };
}

function fromCytoscape(source: Cytoscape, name: string): ImportedGraph {
  const { doc } = fromNodeLink(source.graph, name);
  const ids = source.positions.map((_, i) => cellToId(doc.nodes.rows[i][doc.nodeIdColumn]));

  const positions = new Map<string, Position>();
  source.positions.forEach((at, i) => {
    const id = ids[i];
    if (id === null || !isRecord(at)) return;
    // Its y axis points down, as ours does.
    if (typeof at.x === "number" && typeof at.y === "number")
      positions.set(id, { x: at.x, y: at.y });
  });

  // The ids are the program's counters and the name is what it draws, so the
  // names are shown, unless they only say the ids again.
  const label = ["name", "label"].find(
    (column) =>
      doc.nodes.columns.some((c) => c.name === column) &&
      ids.some((id, i) => (cellToId(doc.nodes.rows[i][column]) ?? id) !== id),
  );
  return {
    doc,
    positions: positions.size > 0 ? positions : undefined,
    style: statedStyle(label ?? null),
  };
}

/**
 * Read JSON or line-delimited JSON. Node-link comes back as a document, the way
 * the graph formats do, since the file has already said which table is which;
 * anything tabular comes back as a dataset as well, so its columns are picked
 * the way a spreadsheet's are.
 */
export function parseJson(text: string, name: string): ImportedGraph & { dataset?: Dataset } {
  const value = readJson(text, name);
  const cytoscape = cytoscapeOf(value);
  if (cytoscape !== null) return fromCytoscape(cytoscape, name);
  const link = nodeLinkOf(value);
  if (link !== null) return fromNodeLink(link, name);

  const dataset = toDataset(value, name);
  return { doc: buildDoc(name, dataset.tables[0]), dataset };
}
