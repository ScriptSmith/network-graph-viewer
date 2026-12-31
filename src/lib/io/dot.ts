import type { Column, Graph, GraphDoc, GraphStyle, Row } from "../../types";
import { styleColumn } from "../../types";
import { cellToId } from "../cells";
import { DEFAULT_NODE_ID_COLUMN, hasColumn } from "../doc";
import { DEFAULT_COLORS, type Palette } from "../../theme";
import { markColor } from "../graph";
import { inferColumns } from "../parse";
import {
  cellToText,
  coerceColumns,
  columnBehind,
  onlyFirst,
  setCell,
  statedStyle,
  tableFrom,
  uniqueName,
} from "./xml";
import { writtenPositions } from "./ngv";
import type { ImportedGraph, Position } from "./types";

/**
 * Graphviz's DOT. It is neither XML nor a table, so it carries its own lexer
 * and a recursive-descent parser for the grammar at
 * graphviz.org/doc/info/lang.html.
 *
 * DOT says less about data than GEXF and GraphML do: attributes are declared
 * nowhere and every value arrives as a string, so column types are inferred
 * from the values the way a CSV's are. Everything the language does that our
 * two tables cannot hold is flattened: an edge chain becomes its pairs, an
 * edge between subgraphs becomes the product of their nodes, and the `node`
 * and `edge` default blocks are folded into the rows they were standing in
 * front of. What survives the flattening is clusters, which are a grouping
 * rather than a shared setting, so they come through as a node column.
 */

const CLUSTER_COLUMN = "Cluster";

/**
 * Geometry Graphviz writes back into a file it has already laid out. `pos`
 * becomes positions rather than a column; the rest is a drawing, not data.
 * Its names are case-sensitive, and a `POS` is somebody's part of speech.
 */
const INTERNAL_ATTRS = /^(pos|lp|_[a-z]*draw_)$/;

/**
 * Our own files say which of a node's or an edge's attributes are the drawing
 * rather than the data, because by name alone nobody could tell a width that
 * came from a table from one that is how big the circle is. The attribute that
 * says so is a list of the others, set in the `node` and `edge` blocks.
 */
const DRAWN_ATTR = "ngv_drawn";

/** Goes in front of a column whose name the drawing needs for itself. */
const COLUMN_PREFIX = "column_";

/** What the node block declares and every node then states about itself. */
const DRAWN_NODE_ATTRS = [
  "shape",
  "style",
  "fixedsize",
  "label",
  "color",
  "fillcolor",
  "width",
  "height",
];

/**
 * What pydot, which networkx reads DOT with, calls the arguments it makes a node
 * and an edge from, and then what networkx calls its own. Both pass the
 * attributes along with them, by name, so one of these stops them from opening
 * the file. A column of such a name is written the way one of the drawing's is.
 */
const PYDOT_NODE_ARGS = ["self", "name", "obj_dict", "node_for_adding"];
const PYDOT_EDGE_ARGS = ["self", "src", "dst", "obj_dict", "u_for_edge", "v_for_edge"];

/** Attributes whose text Graphviz expands `\N` and its kin in. */
const EXPANDED_ATTRS =
  /^(id|x?label|(head|tail)label|(edge|head|label|tail)?(href|URL|target|tooltip))$/;

/** Whether a name is the drawing's in a file that draws with the ones given. */
const isDrawing = (name: string, drawn: ReadonlySet<string>): boolean =>
  name === DRAWN_ATTR || INTERNAL_ATTRS.test(name) || drawn.has(name);

/**
 * The attribute a column is written as. A name that already carries the prefix
 * in front of one of the drawing's gets another, so that reading, which takes
 * one off, always arrives back at the column it started from.
 */
function attrForColumn(name: string, drawn: ReadonlySet<string>): string {
  const bare = name.replace(/^(?:column_)+(?=.)/, "");
  return isDrawing(bare, drawn) ? COLUMN_PREFIX + name : name;
}

/** The column an attribute is read into, or null when it is part of the drawing. */
function columnForAttr(attr: string, drawn: ReadonlySet<string>): string | null {
  if (isDrawing(attr, drawn)) return null;
  const name = attr.startsWith(COLUMN_PREFIX) ? attr.slice(COLUMN_PREFIX.length) : attr;
  return name !== attr && attrForColumn(name, drawn) === attr ? name : attr;
}

/** Words the language keeps for itself, which is why the writer quotes them. */
const RESERVED = new Set(["node", "edge", "graph", "digraph", "subgraph", "strict"]);

// -- Reading ---------------------------------------------------------------

type TokenKind = "id" | "punct" | "edge" | "eof";

interface Token {
  kind: TokenKind;
  value: string;
  /** The value with its backslashes as written: what they mean depends on what it is a value of. */
  raw: string;
  /** Quoted and HTML names are values, whatever they happen to spell. */
  quoted: boolean;
}

const PUNCT = "{}[];,=:";
const NUMERAL = /-?(?:\.\d+|\d+(?:\.\d*)?)/y;
// A `#` is only a comment at the start of a line, so it is a name character
// everywhere else: files written by hand say `color=#ff0000` without quotes.
const NAME = /[A-Za-z_#\u0080-\uFFFF][\w#\u0080-\uFFFF]*/y;

const ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

/** An HTML-like label as the text it shows: the app has nowhere to put markup. */
function plainText(markup: string): string {
  return markup
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(\w+);/g, (whole, name: string) => ENTITIES.get(name.toLowerCase()) ?? whole)
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A quoted string's text. `\n`, `\l` and `\r` are the language's line breaks
 * and read as one here. `names` holds what the capital letters stand for where
 * the string is one Graphviz expands; anything else is left as written.
 */
function unescape(raw: string, names: Record<string, string> = {}): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(/\\([\s\S])/g, (whole, c: string) => {
    if (c === "\\") return c;
    if (c === "n" || c === "l" || c === "r") return "\n";
    return names[c] ?? whole;
  });
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const push = (kind: TokenKind, value: string) =>
    tokens.push({ kind, value, raw: value, quoted: false });
  const pushQuoted = (raw: string) =>
    tokens.push({ kind: "id", value: unescape(raw), raw, quoted: true });

  const atLineStart = (from: number): boolean => {
    for (let i = from - 1; i >= 0; i--) {
      const c = text[i];
      if (c === "\n") return true;
      if (c !== " " && c !== "\t" && c !== "\r") return false;
    }
    return true;
  };

  /** Past whitespace and comments, in whatever order they are stacked. */
  const trivia = (from: number): number => {
    let i = from;
    for (;;) {
      const before = i;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text.startsWith("//", i) || (text[i] === "#" && atLineStart(i))) {
        const end = text.indexOf("\n", i);
        i = end === -1 ? text.length : end;
      } else if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        i = end === -1 ? text.length : end + 2;
      }
      if (i === before) return i;
    }
  };

  /**
   * A quoted name with its escapes still in it, and where it ends. Graphviz
   * joins `"a" + "b"` into one.
   */
  const readQuoted = (from: number): [string, number] => {
    let i = from;
    let out = "";
    for (;;) {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] !== "\\") {
          out += text[i];
          i++;
          continue;
        }
        const escaped = text[i + 1] ?? "";
        // A backslash before a newline continues the line, and one before a
        // quote is there for the quote. The rest wait to be read by `unescape`.
        if (escaped === '"') out += escaped;
        else if (escaped !== "\n") out += text[i] + escaped;
        i += 2;
      }
      if (i >= text.length)
        throw new Error("That DOT file has a quoted name that is never closed.");
      i++;
      const plus = trivia(i);
      if (text[plus] !== "+") return [out, i];
      const next = trivia(plus + 1);
      if (text[next] !== '"') return [out, i];
      i = next;
    }
  };

  /** An HTML name, which ends at the `>` that balances its `<`. */
  const readHtml = (from: number): [string, number] => {
    let depth = 0;
    let i = from;
    while (i < text.length) {
      if (text[i] === "<") depth++;
      else if (text[i] === ">" && --depth === 0) {
        i++;
        break;
      }
      i++;
    }
    if (depth !== 0) throw new Error("That DOT file has an HTML name that is never closed.");
    // Markup has no line breaks to escape, but `\N` means the same in it.
    const shown = plainText(text.slice(from + 1, i - 1));
    return [shown.replace(/\\(?![A-Z])/g, "\\\\"), i];
  };

  let at = 0;
  while ((at = trivia(at)) < text.length) {
    const c = text[at];
    if (c === '"') {
      const [raw, end] = readQuoted(at);
      pushQuoted(raw);
      at = end;
    } else if (c === "<") {
      const [raw, end] = readHtml(at);
      pushQuoted(raw);
      at = end;
    } else if (c === "-" && (text[at + 1] === "-" || text[at + 1] === ">")) {
      push("edge", text.slice(at, at + 2));
      at += 2;
    } else if (PUNCT.includes(c)) {
      push("punct", c);
      at++;
    } else {
      NUMERAL.lastIndex = at;
      NAME.lastIndex = at;
      const match = NUMERAL.exec(text) ?? NAME.exec(text);
      if (!match) throw new Error(`That DOT file has an unexpected "${c}" in it.`);
      push("id", match[0]);
      at += match[0].length;
    }
  }
  push("eof", "");
  return tokens;
}

/**
 * A node as the file declares it: its attributes, with their escapes still in
 * them, and the cluster it sits in.
 */
interface RawNode {
  attrs: Record<string, string>;
  cluster: string | null;
}

interface RawEdge {
  source: string;
  target: string;
  attrs: Record<string, string>;
}

interface DotSource {
  /** What the graph calls itself, which is what `\G` stands for. */
  name: string;
  directed: boolean;
  /** Every node named anywhere, in the order the file first names it. */
  nodes: Map<string, RawNode>;
  edges: RawEdge[];
  /** How many graphs the file has. Graphviz draws each of them, and this is the first. */
  graphs: number;
}

/**
 * The defaults in force at a point in the file. A subgraph starts from a copy
 * of its parent's, so what it sets stays inside it, which is what `node` and
 * `edge` blocks are for.
 */
interface Scope {
  node: Record<string, string>;
  edge: Record<string, string>;
  /** What this subgraph calls itself, once it has said so. */
  label: string | null;
}

const record = (from?: Record<string, string>): Record<string, string> =>
  Object.assign(Object.create(null) as Record<string, string>, from);

function readDot(text: string): DotSource {
  const tokens = tokenize(text);
  let at = 0;

  // Both stop at the end-of-file token rather than running off the array: a
  // truncated file should reach an error message, not a missing property.
  const peek = (ahead = 0) => tokens[Math.min(at + ahead, tokens.length - 1)];
  const take = () => {
    const token = peek();
    at = Math.min(at + 1, tokens.length);
    return token;
  };
  const punct = (token: Token, value: string) => token.kind === "punct" && token.value === value;
  const keyword = (token: Token, word: string) =>
    token.kind === "id" && !token.quoted && token.value.toLowerCase() === word;
  const expect = (value: string) => {
    if (!punct(peek(), value)) throw new Error(`That DOT file is missing a "${value}".`);
    take();
  };

  const nodes = new Map<string, RawNode>();
  const edges: RawEdge[] = [];

  /**
   * A node, created if this is the first time the file has named it. The
   * defaults it keeps are the ones in force here: a later `node` block is for
   * the nodes after it, not the ones already declared.
   */
  const touch = (id: string, scope: Scope): string => {
    if (!nodes.has(id)) nodes.set(id, { attrs: record(scope.node), cluster: null });
    return id;
  };

  const attrList = (): Record<string, string> => {
    const attrs = record();
    while (punct(peek(), "[")) {
      take();
      while (!punct(peek(), "]")) {
        const token = take();
        if (token.kind === "eof") {
          throw new Error("That DOT file has an attribute list that is never closed.");
        }
        if (punct(token, ",") || punct(token, ";")) continue;
        if (token.kind !== "id") {
          throw new Error(`That DOT file has "${token.value}" where an attribute name should be.`);
        }
        if (!punct(peek(), "=")) {
          attrs[token.value] = "true";
          continue;
        }
        take();
        const value = take();
        if (value.kind !== "id") {
          throw new Error(`That DOT file gives the attribute "${token.value}" no value.`);
        }
        attrs[token.value] = value.raw;
      }
      take();
    }
    return attrs;
  };

  /** A node's name, and its port, which is about a drawing rather than a graph. */
  const nodeName = (): string => {
    const token = take();
    if (token.kind !== "id") {
      throw new Error(`That DOT file has "${token.value || "its end"}" where a name should be.`);
    }
    while (punct(peek(), ":") && peek(1).kind === "id") {
      take();
      take();
    }
    return token.value;
  };

  // Mutually recursive: a statement can be a subgraph, and a subgraph is a
  // list of statements. Declarations rather than consts so the order they are
  // written in doesn't have to be a topological sort.

  function endpoint(scope: Scope): string[] {
    if (keyword(peek(), "subgraph") || punct(peek(), "{")) return subgraph(scope);
    return [touch(nodeName(), scope)];
  }

  /**
   * The rest of an edge statement, once its left-hand side is in hand. A chain
   * `a -> b -> c` is its consecutive pairs, and an endpoint that is a subgraph
   * stands for every node in it, so the pair becomes a product.
   */
  function edgeTail(from: string[], scope: Scope): string[] {
    const pairs: [string[], string[]][] = [];
    const touched = [...from];
    let left = from;
    while (peek().kind === "edge") {
      take();
      const right = endpoint(scope);
      pairs.push([left, right]);
      for (const id of right) touched.push(id);
      left = right;
    }
    if (pairs.length === 0) return touched;
    const attrs = attrList();
    for (const [heads, tails] of pairs) {
      for (const head of heads) {
        for (const tail of tails) {
          edges.push({ source: head, target: tail, attrs: record({ ...scope.edge, ...attrs }) });
        }
      }
    }
    return touched;
  }

  function statement(scope: Scope): string[] {
    const token = peek();

    // `node [...]`, `edge [...]` and `graph [...]`: defaults for this scope.
    const block =
      keyword(token, "node") || keyword(token, "edge") || keyword(token, "graph")
        ? token.value.toLowerCase()
        : null;
    if (block !== null && punct(peek(1), "[")) {
      take();
      const attrs = attrList();
      if (block === "node") Object.assign(scope.node, attrs);
      else if (block === "edge") Object.assign(scope.edge, attrs);
      else if (typeof attrs.label === "string") scope.label = attrs.label;
      return [];
    }

    if (keyword(token, "subgraph") || punct(token, "{")) return edgeTail(subgraph(scope), scope);

    // `name = value`, one of the drawing's own settings. Only a subgraph's
    // label is any use here, and only as what to call the cluster.
    if (token.kind === "id" && punct(peek(1), "=")) {
      take();
      take();
      const value = take();
      if (value.kind === "id" && token.value.toLowerCase() === "label") scope.label = value.raw;
      return [];
    }

    const id = nodeName();
    if (peek().kind === "edge") return edgeTail([touch(id, scope)], scope);
    const attrs = attrList();
    touch(id, scope);
    // A node named twice collects what both statements said about it.
    Object.assign((nodes.get(id) as RawNode).attrs, attrs);
    return [id];
  }

  function statements(scope: Scope): string[] {
    const touched: string[] = [];
    for (;;) {
      const token = peek();
      if (token.kind === "eof" || punct(token, "}")) return touched;
      if (punct(token, ";")) {
        take();
        continue;
      }
      for (const id of statement(scope)) touched.push(id);
    }
  }

  function subgraph(scope: Scope): string[] {
    let name: string | null = null;
    if (keyword(peek(), "subgraph")) {
      take();
      if (peek().kind === "id") name = take().value;
    }
    expect("{");
    const inner: Scope = { node: record(scope.node), edge: record(scope.edge), label: null };
    const members = statements(inner);
    expect("}");

    // Graphviz draws a box around a subgraph whose name starts with "cluster",
    // and only that one, so it is the only one that means a grouping rather
    // than a set of shared settings. A nested cluster has already claimed its
    // own nodes by the time the one around it gets to ask.
    if (name !== null && /^cluster/i.test(name)) {
      const trimmed =
        inner.label === null
          ? name.replace(/^cluster[_\-.]?/i, "")
          : unescape(inner.label, { G: name });
      const cluster = trimmed.trim() === "" ? name : trimmed;
      for (const id of members) {
        const node = nodes.get(id);
        if (node && node.cluster === null) node.cluster = cluster;
      }
    }
    return [...new Set(members)];
  }

  if (keyword(peek(), "strict")) take();
  const kind = take();
  const directed = keyword(kind, "digraph");
  if (!directed && !keyword(kind, "graph")) {
    throw new Error('That DOT file does not start with "graph" or "digraph".');
  }
  const name = peek().kind === "id" ? take().value : "";
  expect("{");
  statements({ node: record(), edge: record(), label: null });
  expect("}");

  let graphs = 1;
  for (let depth = 0; peek().kind !== "eof";) {
    const token = take();
    if (punct(token, "{") && depth++ === 0) graphs++;
    else if (punct(token, "}")) depth--;
  }
  return { name, directed, nodes, edges, graphs };
}

/** A `pos` attribute as a point, dropping the `!` that pins one in place. */
function positionFrom(raw: string | undefined): Position | null {
  if (raw === undefined) return null;
  const [x, y] = raw.replace(/!$/, "").split(",").map(Number);
  // Graphviz's y axis points up; SVG's points down.
  return isFinite(x) && isFinite(y) ? { x, y: -y } : null;
}

/** A code that only looks like a number: `00042` would lose its zeros. */
const PADDED = /^\s*[+-]?0[\dxob]/i;

/**
 * Type the columns from what their values look like, then coerce the cells to
 * match. DOT declares nothing, so every value arrives here as a string.
 */
function typedColumns(rows: Row[], names: string[]): Column[] {
  const columns = inferColumns(rows, names);
  for (const column of columns) {
    const padded = (row: Row) => PADDED.test(cellToText(row[column.name]));
    if (column.type === "number" && rows.some(padded)) column.type = "text";
  }
  coerceColumns(rows, columns);
  return columns;
}

export function parseDot(text: string, name: string): ImportedGraph {
  const source = readDot(text);
  const entries = [...source.nodes.entries()];

  const nodeTaken = new Set<string>([DEFAULT_NODE_ID_COLUMN]);
  const edgeTaken = new Set<string>(["Source", "Target"]);

  // The list is the same string on every node, so it is only read once.
  const drawnLists = new Map<string, ReadonlySet<string>>();
  const drawnIn = (attrs: Record<string, string>): ReadonlySet<string> => {
    const list = attrs[DRAWN_ATTR] ?? "";
    const known = drawnLists.get(list) ?? new Set(list.split(" ").filter((name) => name !== ""));
    drawnLists.set(list, known);
    return known;
  };

  /** The column for each attribute used, in the order the file first uses it. */
  const columnsFor = (
    records: Record<string, string>[],
    taken: Set<string>,
  ): Map<string, string> => {
    const columns = new Map<string, string>();
    for (const attrs of records) {
      const drawn = drawnIn(attrs);
      for (const key of Object.keys(attrs)) {
        if (columns.has(key)) continue;
        const column = columnForAttr(key, drawn);
        if (column !== null) columns.set(key, uniqueName(taken, column));
      }
    }
    return columns;
  };

  /** An element's attributes as its cells, given what its escapes stand for. */
  const fill = (
    row: Row,
    attrs: Record<string, string>,
    columns: Map<string, string>,
    names: Record<string, string>,
  ) => {
    for (const [key, column] of columns) {
      const raw = attrs[key];
      const value = raw === undefined ? null : unescape(raw, EXPANDED_ATTRS.test(key) ? names : {});
      setCell(row, column, value);
    }
  };

  // Graphviz writes `label="\N"` for every node that was given none, which
  // calls it what it is called already and is as good as no label.
  const labels = entries.map(([id, { attrs }]) =>
    attrs.label === undefined || attrs.label === "\\N"
      ? ""
      : unescape(attrs.label, { G: source.name, N: id }),
  );
  const labelled = labels.some((label, i) => label.trim() !== "" && label !== entries[i][0]);

  // A GEXF or GraphML label becomes the node id when every node has a distinct
  // one, because ids in those are so often counters. A DOT id is written by
  // hand and read by people, and its label is as likely to be a record's field
  // layout as a name, so here the id stays the id and the label is a column
  // the display name is pointed at.
  const nodeColumnFor = columnsFor(
    entries.map(([, node]) => node.attrs),
    nodeTaken,
  );
  if (!labelled) nodeColumnFor.delete("label");
  const clustered = entries.some(([, node]) => node.cluster !== null);
  const clusterColumn = clustered ? uniqueName(nodeTaken, CLUSTER_COLUMN) : null;

  const positions = new Map<string, Position>();
  const nodeRows: Row[] = entries.map(([id, node], i) => {
    const row: Row = { [DEFAULT_NODE_ID_COLUMN]: id };
    fill(row, node.attrs, nodeColumnFor, { G: source.name, N: id, L: labels[i] || id });
    // The one attribute with a word for the absence of a value.
    const own = nodeColumnFor.get("label");
    if (own !== undefined) row[own] = labels[i];
    if (clusterColumn !== null) row[clusterColumn] = node.cluster;
    const position = positionFrom(node.attrs.pos);
    if (position !== null) positions.set(id, position);
    return row;
  });

  // In a file of our own the label was taken from a column that is there too.
  let labelColumn: string | null = null;
  if (labelled) {
    const ids = entries.map(([id]) => id);
    labelColumn =
      nodeColumnFor.get("label") ??
      columnBehind(
        labels.map((label, i) => label || ids[i]),
        ids,
        nodeRows,
        [...nodeColumnFor.values()].map((name) => ({ name, type: "text" })),
      );
  }

  const edgeColumnFor = columnsFor(
    source.edges.map((edge) => edge.attrs),
    edgeTaken,
  );
  const line = source.directed ? "->" : "--";
  const edgeRows: Row[] = source.edges.map((edge) => {
    const row: Row = { Source: edge.source, Target: edge.target };
    const names = {
      G: source.name,
      E: edge.source + line + edge.target,
      T: edge.source,
      H: edge.target,
    };
    const label = unescape(edge.attrs.label ?? "", names);
    fill(row, edge.attrs, edgeColumnFor, { ...names, L: label });
    return row;
  });

  const nodeColumns: Column[] = [
    { name: DEFAULT_NODE_ID_COLUMN, type: "text" },
    ...typedColumns(nodeRows, [
      ...nodeColumnFor.values(),
      ...(clusterColumn === null ? [] : [clusterColumn]),
    ]),
  ];
  const edgeColumns: Column[] = [
    { name: "Source", type: "text" },
    { name: "Target", type: "text" },
    ...typedColumns(edgeRows, [...edgeColumnFor.values()]),
  ];

  const doc: GraphDoc = {
    name,
    nodes: tableFrom("Nodes", nodeColumns, nodeRows),
    edges: tableFrom("Edges", edgeColumns, edgeRows),
    nodeIdColumn: DEFAULT_NODE_ID_COLUMN,
    mapping: {
      source: "Source",
      target: "Target",
      attrs: edgeColumns.slice(2).map((c) => c.name),
    },
    nodesDeclared: true,
    ...(source.directed ? {} : { undirected: true }),
  };

  const headless = source.edges.length > 0 && source.edges.every((e) => e.attrs.dir === "none");
  return {
    doc,
    positions: positions.size > 0 ? positions : undefined,
    style: statedStyle(labelColumn, !headless),
    notice: onlyFirst(source.graphs),
  };
}

// -- Writing ---------------------------------------------------------------

/** Graphviz sizes nodes in inches and places them in points. */
const POINTS_PER_INCH = 72;

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A name or a value as DOT will read it back: bare when it can be, quoted when not. */
function dotId(value: string): string {
  if (PLAIN_NAME.test(value) && !RESERVED.has(value.toLowerCase())) return value;
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
  return `"${escaped}"`;
}

const round = (value: number): string => String(Math.round(value * 100) / 100);

export interface DotExportOptions {
  doc: GraphDoc;
  /** The styled graph, which supplies radii and colours. */
  graph: Graph;
  /** Where each node is, for the ones that have been placed. */
  positions?: ReadonlyMap<string, Position>;
  style: GraphStyle;
  /** The palette in force; defaults to the shipped one. */
  palette?: Palette;
  colors: Map<string, string>;
}

/**
 * Write the graph as DOT. Sizes and colours go in alongside the data, and so
 * do positions when the graph has any: neato is named as the engine because it
 * is the one that honours a pinned position, and every node is pinned, so the
 * file renders as what was on screen rather than being laid out from nothing.
 *
 * A graph with no coordinates on it says nothing about where anything goes and
 * leaves the engine unnamed, since a `pos` defaulted to the origin would pin
 * the whole network into one pile.
 *
 * Graphviz draws by the names of attributes, so the ones the drawing uses say
 * what the graph is showing, and a column that happens to be called `color` is
 * written as `column_color`. So is one called `name`, for the sake of networkx.
 * `ngv_drawn` lists them for the reader, which gives the columns their names back
 * and leaves the drawing out of the tables.
 */
export function writeDot({
  doc,
  graph,
  positions,
  style,
  palette = DEFAULT_COLORS,
  colors,
}: DotExportOptions): string {
  const directed = !doc.undirected;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));

  const nodeAttrs = doc.nodes.columns.filter((c) => c.name !== doc.nodeIdColumn);
  const edgeAttrs = doc.edges.columns.filter(
    (c) => c.name !== doc.mapping.source && c.name !== doc.mapping.target,
  );

  const labelColumn = styleColumn(style.nodeLabel);
  const labelled = labelColumn !== null && hasColumn(doc.nodes, labelColumn);
  // A column called weight is already the attribute it would be copied to.
  const widthColumn = styleColumn(style.edgeWidth);
  const weighted = widthColumn !== null && widthColumn !== "weight";
  const drawnOnNodes = new Set([
    ...DRAWN_NODE_ATTRS,
    ...PYDOT_NODE_ARGS.filter((arg) => nodeAttrs.some((c) => c.name === arg)),
  ]);
  // Two edges that share their ends and a `key` are one edge to Graphviz.
  const keyed = edgeAttrs.some((c) => c.name === "key");
  // A digraph is drawn with arrowheads until it is told not to be.
  const headless = directed && !style.arrows;
  const drawnOnEdges = new Set([
    ...(weighted ? ["weight"] : []),
    ...(keyed ? ["key"] : []),
    ...(headless ? ["dir"] : []),
    ...PYDOT_EDGE_ARGS.filter((arg) => edgeAttrs.some((c) => c.name === arg)),
  ]);

  const dataAttrs = (
    row: Row,
    columns: Column[],
    drawn: ReadonlySet<string>,
  ): Map<string, string> => {
    const attrs = new Map<string, string>();
    for (const column of columns) {
      const value = row[column.name];
      if (value === null || value === undefined || value === "") continue;
      attrs.set(attrForColumn(column.name, drawn), cellToText(value));
    }
    return attrs;
  };

  const written = (attrs: Map<string, string>): string => {
    if (attrs.size === 0) return "";
    const pairs = [...attrs].map(([key, value]) => `${dotId(key)}=${dotId(value)}`);
    return ` [${pairs.join(", ")}]`;
  };

  const places = writtenPositions(doc, positions);
  const placed = Object.keys(places).length > 0;

  const lines: string[] = [];
  lines.push(`${directed ? "digraph" : "graph"} ${dotId(doc.name || "G")} {`);
  // neato takes the positions it is given in inches, which would put the nodes
  // 72 times as far apart as they are wide. These are in points.
  if (placed) {
    lines.push(`  graph [layout="neato", overlap="true", inputscale="${POINTS_PER_INCH}"];`);
  }
  const listed = (drawn: ReadonlySet<string>) => `${DRAWN_ATTR}="${[...drawn].join(" ")}"`;
  lines.push(`  node [shape="circle", style="filled", fixedsize="true", ${listed(drawnOnNodes)}];`);
  if (drawnOnEdges.size > 0) {
    lines.push(`  edge [${headless ? 'dir="none", ' : ""}${listed(drawnOnEdges)}];`);
  }

  for (const row of doc.nodes.rows) {
    const id = cellToId(row[doc.nodeIdColumn]);
    if (id === null) continue;
    const attrs = dataAttrs(row, nodeAttrs, drawnOnNodes);
    // Graphviz draws a node's own name when it is given nothing else to draw.
    const label = labelled ? cellToId(row[labelColumn]) : null;
    if (label !== null && label !== id) attrs.set("label", label);

    const node = byId.get(id);
    if (node) {
      const fill = markColor(node, graph.ranking, colors, palette);
      attrs.set("color", fill);
      attrs.set("fillcolor", fill);
      const inches = round((node.radius * 2) / POINTS_PER_INCH);
      attrs.set("width", inches);
      attrs.set("height", inches);
    }
    // Pinned, and with the y axis flipped: Graphviz's points up.
    const at = places[id];
    if (at) attrs.set("pos", `${at.x},${0 - at.y}!`);
    lines.push(`  ${dotId(id)}${written(attrs)};`);
  }

  const arrow = directed ? "->" : "--";
  for (const row of doc.edges.rows) {
    const source = cellToId(row[doc.mapping.source]);
    const target = cellToId(row[doc.mapping.target]);
    if (source === null || target === null) continue;
    const attrs = dataAttrs(row, edgeAttrs, drawnOnEdges);
    if (weighted && typeof row[widthColumn] === "number") {
      attrs.set("weight", String(row[widthColumn]));
    }
    lines.push(`  ${dotId(source)} ${arrow} ${dotId(target)}${written(attrs)};`);
  }

  lines.push("}");
  return `${lines.join("\n")}\n`;
}
