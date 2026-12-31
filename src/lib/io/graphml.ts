import { type Column, DEFAULT_STYLE, type GraphDoc, type Row, styleColumn } from "../../types";
import { cellToId } from "../cells";
import { DEFAULT_NODE_ID_COLUMN, reconcileNodes } from "../doc";
import { methodSentences } from "../methods";
import {
  cellToText,
  childrenNamed,
  coerceColumns,
  columnTypeFrom,
  CREATOR,
  declaredTypeFor,
  DIRECTION_COLUMN,
  endsOf,
  impliedColumns,
  inferRoles,
  labelsAsIds,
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
import type { ImportedGraph } from "./types";

/**
 * GraphML. Attributes are declared up front as `<key>` elements and referenced
 * by id from `<data>`, so reading is a two-pass job: collect the keys, then
 * walk the nodes and edges. There is no label convention in the spec, so a key
 * called label, name or title is treated as the node's display id when present.
 */

const GRAPHML_NS = "http://graphml.graphdrawing.org/xmlns";

/**
 * Keys that name a node, in the order they are believed. The order the file
 * declares them in is no guide: networkx writes the last one first.
 */
const LABEL_KEYS = ["label", "name", "title"];

/** What our own files open with, since GraphML has nowhere else to say it. */
const WRITTEN_BY = `Written by ${CREATOR}`;

/**
 * An attribute our files give the graph: the column its nodes are shown by, or
 * the id column when that is what is shown. GraphML has no label to put it in,
 * and other programs keep a graph's attributes, so it outlasts being saved by one.
 */
const LABEL_ATTR = "ngv_label";

interface KeyDef {
  /** The name in the file, before it is made unique among the columns. */
  title: string;
  column: Column;
  default: string | null;
  /** Declared for everything, so this table may have no use for it. */
  shared: boolean;
}

/** The keys that apply to one table: its own, and those declared for all. */
function readKeys(root: Element, scope: "node" | "edge", taken: Set<string>): Map<string, KeyDef> {
  const keys = new Map<string, KeyDef>();
  for (const key of childrenNamed(root, "key")) {
    const id = key.getAttribute("id");
    // The schema's default is "all". A graph, a file and a port can have keys
    // of their own, and those are about neither table.
    const domain = key.getAttribute("for") ?? "all";
    if (id === null || (domain !== scope && domain !== "all")) continue;
    const title = key.getAttribute("attr.name") ?? id;
    keys.set(id, {
      title,
      column: {
        name: uniqueName(taken, title),
        type: columnTypeFrom(key.getAttribute("attr.type")),
      },
      default: childrenNamed(key, "default")[0]?.textContent?.trim() ?? null,
      shared: domain === "all",
    });
  }
  return keys;
}

/**
 * Read an element's data into its row, as the strings the file holds. Space
 * around a value is most likely the file's indentation, except where we wrote it.
 */
function readData(element: Element, keys: Map<string, KeyDef>, row: Row, ours: boolean): void {
  for (const key of keys.values()) {
    if (key.default !== null) setCell(row, key.column.name, key.default);
  }
  for (const data of childrenNamed(element, "data")) {
    const key = keys.get(data.getAttribute("key") ?? "");
    const text = data.textContent ?? "";
    if (key) setCell(row, key.column.name, ours ? text : text.trim());
  }
}

/** The columns a table's rows use, which is all of them but the shared keys nothing here set. */
const keyColumns = (keys: Map<string, KeyDef>, rows: Row[]): Column[] =>
  [...keys.values()]
    .filter((k) => !k.shared || rows.some((row) => Object.hasOwn(row, k.column.name)))
    .map((k) => k.column);

export function parseGraphml(text: string, name: string): ImportedGraph {
  const xml = parseXml(text, "GraphML");
  const root = xml.documentElement;
  const graph = xml.querySelector("graph");
  if (!graph) throw new Error("That GraphML file has no <graph> element.");
  const ours = childrenNamed(root, "desc")[0]?.textContent?.trim() === WRITTEN_BY;
  const labelAttr = childrenNamed(root, "key").find(
    (k) => k.getAttribute("for") === "graph" && k.getAttribute("attr.name") === LABEL_ATTR,
  );
  const shownBy = childrenNamed(graph, "data").find(
    (d) => labelAttr !== undefined && d.getAttribute("key") === labelAttr.getAttribute("id"),
  )?.textContent;

  const nodeTaken = new Set<string>([DEFAULT_NODE_ID_COLUMN]);
  const edgeTaken = new Set<string>(["Source", "Target"]);
  const nodeKeys = readKeys(root, "node", nodeTaken);
  const edgeKeys = readKeys(root, "edge", edgeTaken);

  const elements = [...graph.querySelectorAll("node")];
  const rawIds = elements.map((n) => (n.getAttribute("id") ?? "").trim());
  const nodeRows = elements.map((element) => {
    const row: Row = {};
    readData(element, nodeKeys, row, ours);
    return row;
  });

  // Use the label key as the node id when it is complete and unambiguous. In a
  // file of our own the ids stay the ids, and it is only what they are shown by.
  const labelKey =
    shownBy !== undefined
      ? [...nodeKeys.values()].find((k) => k.title === shownBy)
      : LABEL_KEYS.map((wanted) =>
          [...nodeKeys.values()].find((k) => k.title.trim().toLowerCase() === wanted),
        ).find((k) => k !== undefined);
  const labels = labelKey ? nodeRows.map((row) => textIn(row, labelKey.column.name)) : [];
  const edgeElements = [...graph.querySelectorAll("edge")];
  const ends = edgeElements.map(endsOf);
  const promoted = ours ? null : labelsAsIds(labels, rawIds, ends);
  const ids = promoted ?? rawIds;
  const nameOf = new Map(rawIds.map((rawId, i) => [rawId, ids[i]]));

  const nodeExtras = impliedColumns(nodeTaken);
  const renamed = ids.some((id, i) => id !== rawIds[i]);
  nodeRows.forEach((row, i) => {
    row[DEFAULT_NODE_ID_COLUMN] = ids[i];
    if (renamed) nodeExtras.put(row, ORIGINAL_ID_COLUMN, rawIds[i]);
    const parent = elements[i].parentElement?.closest("node")?.getAttribute("id") ?? null;
    if (parent !== null) nodeExtras.put(row, "Parent", nameOf.get(parent.trim()) ?? parent);
  });

  // Each edge can say for itself what the graph has said for all of them.
  const byDefault = graph.getAttribute("edgedefault") !== "undirected";
  const oneWay = edgeElements.map((e) => {
    const said = e.getAttribute("directed")?.trim();
    return said === undefined ? byDefault : said !== "false" && said !== "0";
  });
  const directed = oneWay.length === 0 ? byDefault : oneWay.includes(true);
  const mixed = directed && oneWay.includes(false);

  const edgeRows: Row[] = [];
  const edgeExtras = impliedColumns(edgeTaken);
  edgeElements.forEach((element, i) => {
    const pair = ends[i];
    if (pair === null) return;
    const [source, target] = pair.map((id) => nameOf.get(id) ?? id);
    const row: Row = { Source: source, Target: target };
    readData(element, edgeKeys, row, ours);
    if (mixed) edgeExtras.put(row, DIRECTION_COLUMN, oneWay[i] ? "directed" : "undirected");
    edgeRows.push(row);
  });

  // Only the column the ids came from is spent. A name and a title are two
  // things to know about a node, and a label that couldn't be an id is a third.
  const spent = promoted === null ? undefined : labelKey?.column;
  const nodeColumns: Column[] = [
    { name: DEFAULT_NODE_ID_COLUMN, type: "text" },
    ...nodeExtras.columns,
    ...keyColumns(nodeKeys, nodeRows).filter((c) => c !== spent),
  ];
  const edgeColumns: Column[] = [
    { name: "Source", type: "text" },
    { name: "Target", type: "text" },
    ...edgeExtras.columns,
    ...keyColumns(edgeKeys, edgeRows),
  ];
  coerceColumns(nodeRows, nodeColumns);
  coerceColumns(edgeRows, edgeColumns);
  inferRoles(nodeRows, nodeColumns.slice(1));
  inferRoles(edgeRows, edgeColumns.slice(2));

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
    ...(directed ? {} : { undirected: true }),
  };
  // Labels that can't be ids are still what the nodes are called.
  const called = promoted === null && labels.some((label) => label !== "") ? labelKey : undefined;
  return {
    doc: reconcileNodes(doc),
    style: statedStyle(called?.column.name ?? null),
    notice: onlyFirst(childrenNamed(root, "graph").length),
  };
}

export function writeGraphml(doc: GraphDoc, style = DEFAULT_STYLE): string {
  // The root already carries the GraphML namespace from createDocument, and
  // every child has to be created in it too or it serializes as xmlns="".
  const xml = document.implementation.createDocument(GRAPHML_NS, "graphml", null);
  const root = xml.documentElement;
  const make = (name: string) => xml.createElementNS(GRAPHML_NS, name);

  const nodeAttrs = doc.nodes.columns.filter((c) => c.name !== doc.nodeIdColumn);
  const edgeAttrs = doc.edges.columns.filter(
    (c) => c.name !== doc.mapping.source && c.name !== doc.mapping.target,
  );

  const written = make("desc");
  written.textContent = WRITTEN_BY;
  root.appendChild(written);

  const keyId = new Map<string, string>();
  const declare = (scope: "node" | "edge", columns: Column[], rows: Row[]) => {
    columns.forEach((column, i) => {
      const id = `${scope[0]}${i}`;
      keyId.set(`${scope}:${column.name}`, id);
      const key = make("key");
      key.setAttribute("id", id);
      key.setAttribute("for", scope);
      key.setAttribute("attr.name", column.name);
      key.setAttribute("attr.type", declaredTypeFor(column, rows));
      if (column.computed) {
        const how = make("desc");
        how.textContent = methodSentences(column, doc).join(" ");
        key.appendChild(how);
      }
      root.appendChild(key);
    });
  };
  declare("node", nodeAttrs, doc.nodes.rows);
  declare("edge", edgeAttrs, doc.edges.rows);
  const labelAttr = make("key");
  labelAttr.setAttribute("id", "g0");
  labelAttr.setAttribute("for", "graph");
  labelAttr.setAttribute("attr.name", LABEL_ATTR);
  labelAttr.setAttribute("attr.type", "string");
  root.appendChild(labelAttr);

  const graph = make("graph");
  graph.setAttribute("id", doc.name || "G");
  graph.setAttribute("edgedefault", doc.undirected ? "undirected" : "directed");
  root.appendChild(graph);
  const shownBy = make("data");
  shownBy.setAttribute("key", "g0");
  shownBy.textContent = styleColumn(style.nodeLabel) ?? doc.nodeIdColumn;
  graph.appendChild(shownBy);

  const writeData = (parent: Element, row: Row, scope: "node" | "edge", columns: Column[]) => {
    for (const column of columns) {
      const value = row[column.name];
      if (value === null || value === undefined || value === "") continue;
      const data = make("data");
      data.setAttribute("key", keyId.get(`${scope}:${column.name}`) as string);
      data.textContent = cellToText(value);
      parent.appendChild(data);
    }
  };

  for (const row of doc.nodes.rows) {
    const id = cellToId(row[doc.nodeIdColumn]);
    if (id === null) continue;
    const element = make("node");
    element.setAttribute("id", id);
    writeData(element, row, "node", nodeAttrs);
    graph.appendChild(element);
  }

  doc.edges.rows.forEach((row, i) => {
    const source = cellToId(row[doc.mapping.source]);
    const target = cellToId(row[doc.mapping.target]);
    if (source === null || target === null) return;
    const element = make("edge");
    element.setAttribute("id", `e${i}`);
    element.setAttribute("source", source);
    element.setAttribute("target", target);
    writeData(element, row, "edge", edgeAttrs);
    graph.appendChild(element);
  });

  return serialize(xml);
}
