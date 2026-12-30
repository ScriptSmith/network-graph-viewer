import type { Column, GraphDoc, GraphStyle, Row } from "../../types";
import { DEFAULT_NODE_ID_COLUMN, reconcileNodes } from "../doc";
import { readColumn } from "../infer";
import type { ImportedGraph, Position } from "./types";
import { tableFrom, uniqueName } from "./xml";

/**
 * The document behind GML and Pajek files, which describe a graph the same way:
 * the file numbers its nodes, its edges run between the numbers, and the name
 * anybody would know a node by is a label on the side.
 *
 * As in the GEXF and GraphML readers, the labels become the node ids when every
 * node has a distinct one, and otherwise the numbers stay and the labels are a
 * column, which here the display name is pointed at. The numbers are kept in
 * that first case too, since other files about the same network may use them,
 * but as a column left out of the details a node shows on hover.
 */

/** Where the file's own numbering goes once the labels have replaced it. */
const NUMBER_COLUMN = "Original id";

export interface NumberedNode {
  id: string;
  label: string | null;
  attrs: Row;
  position: Position | null;
}

export interface NumberedEdge {
  source: string;
  target: string;
  attrs: Row;
}

export interface NumberedGraph {
  directed: boolean;
  nodes: NumberedNode[];
  edges: NumberedEdge[];
}

/** Attribute names in the order the file first uses them, as columns not yet taken. */
function columnsFor(records: Row[], taken: Set<string>): Map<string, string> {
  const columns = new Map<string, string>();
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (!columns.has(key)) columns.set(key, uniqueName(taken, key));
    }
  }
  return columns;
}

/** Labels that can stand in for the ids: one each, no two alike, no edge left behind. */
function labelsName({ nodes, edges }: NumberedGraph): boolean {
  const declared = new Set<string>();
  const labels = new Set<string>();
  for (const node of nodes) {
    declared.add(node.id);
    if (node.label === null) return false;
    labels.add(node.label);
  }
  // An edge may name a node the file never described. It keeps its number, and
  // among labels a number could be mistaken for somebody's name.
  return (
    labels.size === nodes.length &&
    edges.every((edge) => declared.has(edge.source) && declared.has(edge.target))
  );
}

/** Build the document. `typed` decides the columns, by whatever the format says of them. */
export function documentFrom(
  source: NumberedGraph,
  name: string,
  typed: (rows: Row[], names: string[]) => Column[],
): ImportedGraph {
  const { nodes, edges } = source;
  const byLabel = labelsName(source);
  const nameOf = new Map(nodes.map((n) => [n.id, byLabel ? (n.label as string) : n.id]));

  const nodeTaken = new Set<string>([DEFAULT_NODE_ID_COLUMN]);
  const labelColumn =
    !byLabel && nodes.some((n) => n.label !== null) ? uniqueName(nodeTaken, "Label") : null;
  const numberColumn =
    byLabel && nodes.some((n) => n.label !== n.id) ? uniqueName(nodeTaken, NUMBER_COLUMN) : null;
  const nodeColumnFor = columnsFor(
    nodes.map((n) => n.attrs),
    nodeTaken,
  );
  const number = readColumn(
    nodes.map((n) => n.id),
    { id: true },
  );

  const positions = new Map<string, Position>();
  const nodeRows = nodes.map((node) => {
    const id = nameOf.get(node.id) as string;
    const row: Row = { [DEFAULT_NODE_ID_COLUMN]: id };
    if (labelColumn !== null) row[labelColumn] = node.label;
    if (numberColumn !== null) row[numberColumn] = number.read(node.id);
    for (const [key, column] of nodeColumnFor) row[column] = node.attrs[key] ?? null;
    if (node.position !== null) positions.set(id, node.position);
    return row;
  });

  const edgeColumnFor = columnsFor(
    edges.map((e) => e.attrs),
    new Set(["Source", "Target"]),
  );
  const edgeRows = edges.map((edge) => {
    const row: Row = {
      Source: nameOf.get(edge.source) ?? edge.source,
      Target: nameOf.get(edge.target) ?? edge.target,
    };
    for (const [key, column] of edgeColumnFor) row[column] = edge.attrs[key] ?? null;
    return row;
  });

  const shown = [...(labelColumn === null ? [] : [labelColumn]), ...nodeColumnFor.values()];
  const nodeColumns: Column[] = [
    { name: DEFAULT_NODE_ID_COLUMN, type: "text" },
    ...(labelColumn === null ? [] : [{ name: labelColumn, type: "text" as const }]),
    ...(numberColumn === null ? [] : [{ name: numberColumn, type: number.type }]),
    ...typed(nodeRows, [...nodeColumnFor.values()]),
  ];
  const attrs = [...edgeColumnFor.values()];
  const edgeColumns: Column[] = [
    { name: "Source", type: "text" },
    { name: "Target", type: "text" },
    ...typed(edgeRows, attrs),
  ];

  const doc: GraphDoc = {
    name,
    nodes: tableFrom("Nodes", nodeColumns, nodeRows),
    edges: tableFrom("Edges", edgeColumns, edgeRows),
    nodeIdColumn: DEFAULT_NODE_ID_COLUMN,
    mapping: {
      source: "Source",
      target: "Target",
      attrs,
      ...(numberColumn === null ? {} : { nodeAttrs: shown }),
    },
    nodesDeclared: true,
  };

  // An arrowhead on an undirected edge says something the file did not.
  const stated: Partial<GraphStyle> = {
    ...(source.directed ? {} : { arrows: false }),
    ...(labelColumn === null ? {} : { nodeLabel: `column:${labelColumn}` }),
  };
  return {
    doc: reconcileNodes(doc),
    positions: positions.size > 0 ? positions : undefined,
    style: Object.keys(stated).length > 0 ? stated : undefined,
  };
}
