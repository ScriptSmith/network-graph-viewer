import type { CellValue, Column, GraphDoc, Graph, GraphStyle, Row } from "../../types";
import { styleColumn } from "../../types";
import { cellToId } from "../cells";
import { DEFAULT_NODE_ID_COLUMN, hasColumn, reconcileNodes } from "../doc";
import { methodsSummary } from "../methods";
import { DEFAULT_COLORS, NEUTRAL, type Palette } from "../../theme";
import { markColor } from "../graph";
import { asTime } from "../parse";
import {
  cellToText,
  childrenNamed,
  coerceColumns,
  columnBehind,
  columnTypeFrom,
  CREATOR,
  declaredTypeFor,
  DIRECTION_COLUMN,
  endsOf,
  impliedColumns,
  inferRoles,
  labelsAsIds,
  numberOrText,
  onlyFirst,
  ORIGINAL_ID_COLUMN,
  parseXml,
  serialize,
  setCell,
  statedStyle,
  tableFrom,
  textIn,
  uniqueName,
} from "./xml";
import type { ImportedGraph, Position } from "./types";

/**
 * GEXF, the format Gephi reads and writes. Node ids in the wild are often
 * meaningless counters with the real name in `label`, so labels become our
 * node ids when they are present and distinct, edge endpoints are mapped
 * through, and the id the file used is kept as a column. Positions, sizes and
 * colours are written in the `viz` namespace, so a file opened in Gephi looks
 * like it did here rather than being re-laid-out from scratch, and the
 * positions are read back.
 */

const VIZ_NS = "http://gexf.net/1.3/viz";
const GEXF_NS = "http://gexf.net/1.3";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

interface AttributeDef {
  column: Column;
  /** What the elements that don't mention the attribute have. */
  default: string | null;
  /** Every dated value, in a column of its own, once the file has given one. */
  history: Column | null;
}

function readAttributeDefs(
  graph: Element,
  scope: "node" | "edge",
  taken: Set<string>,
): Map<string, AttributeDef> {
  const defs = new Map<string, AttributeDef>();
  for (const block of childrenNamed(graph, "attributes")) {
    if (block.getAttribute("class") !== scope) continue;
    for (const attribute of childrenNamed(block, "attribute")) {
      const id = attribute.getAttribute("id");
      if (id === null) continue;
      const title = attribute.getAttribute("title") ?? id;
      defs.set(id, {
        column: {
          name: uniqueName(taken, title),
          type: columnTypeFrom(attribute.getAttribute("type")),
        },
        default: childrenNamed(attribute, "default")[0]?.textContent?.trim() ?? null,
        history: null,
      });
    }
  }
  return defs;
}

interface Span {
  start: CellValue;
  end: CellValue;
}

/** When something holds, or null when the file doesn't say. A moment is both its ends. */
function spanOf(element: Element): Span | null {
  const at = (...names: string[]) =>
    numberOrText(names.map((name) => element.getAttribute(name)).find((v) => v !== null) ?? null);
  const start = at("start", "startopen", "timestamp");
  const end = at("end", "endopen", "timestamp");
  return start === null && end === null ? null : { start, end };
}

/**
 * When a node or an edge exists. One that comes and goes has a spell for each
 * time, and a row has room for one, so it gets the start of the first and the
 * end of the last.
 */
function lifetimeOf(element: Element): Span | null {
  const own = spanOf(element);
  if (own !== null) return own;
  const spells = childrenNamed(element, "spells").flatMap((s) => childrenNamed(s, "spell"));
  if (spells.length === 0) return null;
  return {
    start: spanOf(spells[0])?.start ?? null,
    end: spanOf(spells[spells.length - 1])?.end ?? null,
  };
}

/**
 * Read an element's attributes into its row, as the strings the file holds.
 *
 * In a dynamic graph an attribute has a value for each period, and a cell holds
 * one. The cell gets the latest, which keeps the column the type it was
 * declared as and so able to size or colour a node. All of them, with their
 * dates, go into a text column beside it as JSON, the way the JSON reader keeps
 * whatever is deeper than a cell.
 */
function readAttValues(
  element: Element,
  defs: Map<string, AttributeDef>,
  row: Row,
  taken: Set<string>,
): void {
  for (const def of defs.values()) {
    if (def.default !== null) setCell(row, def.column.name, def.default);
  }
  const dated = new Map<AttributeDef, ({ value: string } & Span)[]>();
  for (const block of childrenNamed(element, "attvalues")) {
    for (const attvalue of childrenNamed(block, "attvalue")) {
      const def = defs.get(attvalue.getAttribute("for") ?? "");
      if (!def) continue;
      const value = attvalue.getAttribute("value") ?? "";
      const span = spanOf(attvalue);
      if (span === null) {
        setCell(row, def.column.name, value);
        continue;
      }
      const values = dated.get(def) ?? [];
      values.push({ value, ...span });
      dated.set(def, values);
    }
  }
  for (const [def, values] of dated) {
    const from = (span: Span) => asTime(span.start) ?? -Infinity;
    const latest = values.reduce((best, v) => (from(v) >= from(best) ? v : best));
    setCell(row, def.column.name, latest.value);
    def.history ??= { name: uniqueName(taken, `${def.column.name} history`), type: "text" };
    setCell(row, def.history.name, historyText(values, def.column));
  }
}

function historyText(values: ({ value: string } & Span)[], column: Column): string {
  const entries = values.map(({ value, start, end }) => {
    const typed: Row = { value };
    coerceColumns([typed], [{ name: "value", type: column.type }]);
    return {
      value: typed.value,
      ...(start === null ? {} : { start }),
      ...(end === null ? {} : { end }),
    };
  });
  return JSON.stringify(entries);
}

/** The declared columns, each followed by the history it turned out to have. */
const attributeColumns = (defs: Map<string, AttributeDef>): Column[] =>
  [...defs.values()].flatMap((d) => (d.history === null ? [d.column] : [d.column, d.history]));

export function parseGexf(text: string, name: string): ImportedGraph {
  const xml = parseXml(text, "GEXF");
  const graph = xml.querySelector("graph");
  if (!graph) throw new Error("That GEXF file has no <graph> element.");
  const ours = xml.querySelector("meta > creator")?.textContent?.trim() === CREATOR;

  const nodeTaken = new Set<string>([DEFAULT_NODE_ID_COLUMN]);
  const nodeDefs = readAttributeDefs(graph, "node", nodeTaken);
  const edgeTaken = new Set<string>(["Source", "Target"]);
  const edgeDefs = readAttributeDefs(graph, "edge", edgeTaken);

  const elements = [...graph.querySelectorAll("nodes > node")];
  const rawIds = elements.map((n) => (n.getAttribute("id") ?? "").trim());
  const labels = elements.map((n) => (n.getAttribute("label") ?? "").trim());
  const staged = elements.map((element) => {
    const row: Row = {};
    readAttValues(element, nodeDefs, row, nodeTaken);
    return row;
  });

  // A label that only repeats the id says nothing. Our own files take the rest
  // from a column that is in the file as well, so there the ids stay the ids.
  const labelled = labels.some((label, i) => label !== "" && label !== rawIds[i]);
  const nodeAttributes = [...nodeDefs.values()].map((d) => d.column);
  const behind = labelled ? columnBehind(labels, rawIds, staged, nodeAttributes) : null;
  const edgeElements = [...graph.querySelectorAll("edges > edge")];
  const ends = edgeElements.map(endsOf);
  const promoted =
    labelled && !(ours && behind !== null) ? labelsAsIds(labels, rawIds, ends) : null;
  let labelColumn = promoted === null ? behind : null;
  const unexplained = labelled && promoted === null && behind === null;
  const ids = promoted ?? rawIds;
  const nameOf = new Map(rawIds.map((rawId, i) => [rawId, ids[i]]));

  const positions = new Map<string, { x: number; y: number }>();
  const nodeExtras = impliedColumns(nodeTaken);
  elements.forEach((element, i) => {
    const row = staged[i];
    row[DEFAULT_NODE_ID_COLUMN] = ids[i];
    if (promoted !== null) nodeExtras.put(row, ORIGINAL_ID_COLUMN, rawIds[i]);
    // Labels that can't be ids are still what the nodes are called.
    else if (unexplained) labelColumn = nodeExtras.put(row, "Label", labels[i]) ?? labelColumn;
    const parent = element.parentElement?.closest("node")?.getAttribute("id") ?? null;
    if (parent !== null) nodeExtras.put(row, "Parent", nameOf.get(parent.trim()) ?? parent);
    const lifetime = lifetimeOf(element);
    nodeExtras.put(row, "Start", lifetime?.start ?? null);
    nodeExtras.put(row, "End", lifetime?.end ?? null);

    // Found by local name, since each version of the format, and each writer of
    // it, gives the viz namespace a different address.
    const position = childrenNamed(element, "position")[0];
    if (position) {
      const x = Number(position.getAttribute("x"));
      const y = Number(position.getAttribute("y"));
      // GEXF's y axis points up; SVG's points down.
      if (isFinite(x) && isFinite(y)) positions.set(ids[i], { x, y: 0 - y });
    }
  });

  // Each edge can say for itself what the graph has said for all of them.
  // One that says nothing is undirected, by the format's own account of itself.
  const defaultType = graph.getAttribute("defaultedgetype") ?? "undirected";
  const edgeTypes = edgeElements.map((e) => e.getAttribute("type") ?? defaultType);
  const directed =
    edgeTypes.length === 0
      ? defaultType !== "undirected"
      : edgeTypes.some((type) => type !== "undirected");
  const mixed = directed && edgeTypes.some((type) => type !== "directed");

  const stagedEdges = edgeElements.map((element) => {
    const row: Row = {};
    readAttValues(element, edgeDefs, row, edgeTaken);
    return row;
  });
  // Our files write the weight beside the column it came from, and a program
  // that opens one and saves it writes both again under its own name.
  const weights = edgeElements.map((e) => numberOrText(e.getAttribute("weight")));
  const repeated = [...edgeDefs.values()].some(({ column: { name } }) =>
    weights.every((w, i) => w === null || w === numberOrText(textIn(stagedEdges[i], name))),
  );

  const edgeRows: Row[] = [];
  const edgeExtras = impliedColumns(edgeTaken);
  edgeElements.forEach((element, i) => {
    const pair = ends[i];
    if (pair === null) return;
    const row = stagedEdges[i];
    [row.Source, row.Target] = pair.map((id) => nameOf.get(id) ?? id);
    if (!ours && !repeated) edgeExtras.put(row, "Weight", weights[i]);
    edgeExtras.put(row, "Label", element.getAttribute("label"));
    edgeExtras.put(row, "Kind", element.getAttribute("kind"));
    if (mixed) edgeExtras.put(row, DIRECTION_COLUMN, edgeTypes[i]);
    const lifetime = lifetimeOf(element);
    edgeExtras.put(row, "Start", lifetime?.start ?? null);
    edgeExtras.put(row, "End", lifetime?.end ?? null);
    edgeRows.push(row);
  });

  const nodeColumns: Column[] = [
    { name: DEFAULT_NODE_ID_COLUMN, type: "text" },
    ...nodeExtras.columns,
    ...attributeColumns(nodeDefs),
  ];
  const edgeColumns: Column[] = [
    { name: "Source", type: "text" },
    { name: "Target", type: "text" },
    ...edgeExtras.columns,
    ...attributeColumns(edgeDefs),
  ];
  coerceColumns(staged, nodeColumns);
  coerceColumns(edgeRows, edgeColumns);
  inferRoles(staged, nodeColumns.slice(1));
  inferRoles(edgeRows, edgeColumns.slice(2));

  const doc: GraphDoc = {
    name,
    nodes: tableFrom("Nodes", nodeColumns, staged),
    edges: tableFrom("Edges", edgeColumns, edgeRows),
    nodeIdColumn: DEFAULT_NODE_ID_COLUMN,
    mapping: {
      source: "Source",
      target: "Target",
      attrs: edgeColumns.slice(2).map((c) => c.name),
    },
    nodesDeclared: true,
    ...(directed ? {} : { undirected: true }),
  };
  return {
    doc: reconcileNodes(doc),
    positions: positions.size > 0 ? positions : undefined,
    style: statedStyle(labelColumn),
    notice: onlyFirst(childrenNamed(xml.documentElement, "graph").length),
  };
}

/** #rrggbb to the r/g/b attributes GEXF's viz namespace expects. */
function rgbOf(hex: string): { r: number; g: number; b: number } {
  const value = hex.replace("#", "");
  return {
    r: parseInt(value.slice(0, 2), 16) || 0,
    g: parseInt(value.slice(2, 4), 16) || 0,
    b: parseInt(value.slice(4, 6), 16) || 0,
  };
}

export interface GexfExportOptions {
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

export function writeGexf({
  doc,
  graph,
  positions,
  style,
  palette = DEFAULT_COLORS,
  colors,
}: GexfExportOptions): string {
  // createDocument already puts the root in the GEXF namespace; setting xmlns
  // by hand as well would serialize a duplicate attribute and fail to reparse.
  const xml = document.implementation.createDocument(GEXF_NS, "gexf", null);
  const root = xml.documentElement;
  root.setAttributeNS(XMLNS_NS, "xmlns:viz", VIZ_NS);
  root.setAttribute("version", "1.3");
  const make = (name: string) => xml.createElementNS(GEXF_NS, name);

  const meta = make("meta");
  const creator = make("creator");
  creator.textContent = CREATOR;
  meta.appendChild(creator);
  const description = make("description");
  // The only place in the format for how the computed columns were made.
  description.textContent = [doc.name, methodsSummary(doc)].filter(Boolean).join("\n\n");
  meta.appendChild(description);
  root.appendChild(meta);

  const graphEl = make("graph");
  graphEl.setAttribute("defaultedgetype", doc.undirected ? "undirected" : "directed");
  root.appendChild(graphEl);

  const nodeAttrs = doc.nodes.columns.filter((c) => c.name !== doc.nodeIdColumn);
  const edgeAttrs = doc.edges.columns.filter(
    (c) => c.name !== doc.mapping.source && c.name !== doc.mapping.target,
  );

  const declare = (scope: "node" | "edge", columns: Column[], rows: Row[]) => {
    if (columns.length === 0) return;
    const block = make("attributes");
    block.setAttribute("class", scope);
    columns.forEach((column, i) => {
      const attribute = make("attribute");
      attribute.setAttribute("id", `${scope}${i}`);
      attribute.setAttribute("title", column.name);
      attribute.setAttribute("type", declaredTypeFor(column, rows));
      block.appendChild(attribute);
    });
    graphEl.appendChild(block);
  };
  declare("node", nodeAttrs, doc.nodes.rows);
  declare("edge", edgeAttrs, doc.edges.rows);

  const attValues = (row: Row, scope: "node" | "edge", columns: Column[]): Element | null => {
    const written = columns
      .map((column, i) => ({ column, i }))
      .filter(({ column }) => textIn(row, column.name) !== "");
    if (written.length === 0) return null;
    const block = make("attvalues");
    for (const { column, i } of written) {
      const value = make("attvalue");
      value.setAttribute("for", `${scope}${i}`);
      value.setAttribute("value", cellToText(row[column.name]));
      block.appendChild(value);
    }
    return block;
  };

  // Every node is looked up twice below, once for its geometry and once for its
  // colour, so the index comes first: finding each by a scan would make writing
  // the file quadratic in the size of the graph it is writing.
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  // Colour is resolved the same way the canvas resolves it, so a file opened
  // in Gephi matches what was on screen.
  const fillFor = (id: string): string => {
    const node = byId.get(id);
    if (!node) return NEUTRAL;
    if (node.color === null && style.nodeColor === "none") return palette.categorical[0];
    return markColor(node, graph.ranking, colors, palette);
  };

  // The label attribute carries the display name when one is mapped, which is
  // what Gephi shows; the id stays the id, so the endpoints still resolve.
  const labelColumn = styleColumn(style.nodeLabel);
  const labelled = labelColumn !== null && hasColumn(doc.nodes, labelColumn);

  const nodesEl = make("nodes");
  for (const row of doc.nodes.rows) {
    const id = cellToId(row[doc.nodeIdColumn]);
    if (id === null) continue;
    const element = make("node");
    element.setAttribute("id", id);
    element.setAttribute("label", labelled ? (cellToId(row[labelColumn]) ?? id) : id);

    const values = attValues(row, "node", nodeAttrs);
    if (values) element.appendChild(values);

    // A node that was never laid out says nothing about where it goes: at the
    // origin, every one of them would open in the same spot.
    const at = positions?.get(id);
    if (at) {
      const position = xml.createElementNS(VIZ_NS, "viz:position");
      position.setAttribute("x", String(at.x));
      position.setAttribute("y", String(0 - at.y));
      position.setAttribute("z", "0");
      element.appendChild(position);
    }

    const node = byId.get(id);
    if (node) {
      const size = xml.createElementNS(VIZ_NS, "viz:size");
      size.setAttribute("value", String(Math.round(node.radius * 100) / 100));
      element.appendChild(size);

      const { r, g, b } = rgbOf(fillFor(id));
      const color = xml.createElementNS(VIZ_NS, "viz:color");
      color.setAttribute("r", String(r));
      color.setAttribute("g", String(g));
      color.setAttribute("b", String(b));
      element.appendChild(color);
    }
    nodesEl.appendChild(element);
  }
  graphEl.appendChild(nodesEl);

  const edgesEl = make("edges");
  const widthColumn = styleColumn(style.edgeWidth);
  doc.edges.rows.forEach((row, i) => {
    const source = cellToId(row[doc.mapping.source]);
    const target = cellToId(row[doc.mapping.target]);
    if (source === null || target === null) return;
    const element = make("edge");
    element.setAttribute("id", `e${i}`);
    element.setAttribute("source", source);
    element.setAttribute("target", target);
    // Beside the column itself, because this is the one Gephi draws and lays
    // out by. The reader knows our own files and doesn't take it for another.
    if (widthColumn !== null) {
      const weight = row[widthColumn];
      if (typeof weight === "number") element.setAttribute("weight", String(weight));
    }
    const values = attValues(row, "edge", edgeAttrs);
    if (values) element.appendChild(values);
    edgesEl.appendChild(element);
  });
  graphEl.appendChild(edgesEl);

  return serialize(xml);
}
