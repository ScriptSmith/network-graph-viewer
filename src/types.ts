import type { SimulationLinkDatum, SimulationNodeDatum } from "d3-force";
import type { NumberMarks } from "./lib/infer";
import type { Method } from "./lib/methods";
import type { WeightMerge } from "./lib/metrics/model";
import { DEFAULT_PALETTE, DEFAULT_RAMP, type PaletteChoice } from "./theme";

export type CellValue = string | number | boolean | null;
export type Row = Record<string, CellValue>;

export type ColumnType = "text" | "number" | "bool";

/**
 * What a column's values are *for*, on top of what they are. A role never
 * changes the data and never causes a fetch; it tells the UI which affordances
 * fit: a color column can paint the marks, a url column renders as a link, an
 * image column as a thumbnail, a size column as pixels, a time column runs
 * the timeline. Inferred cautiously at import, settable from the column
 * menu, and carried by the workspace.
 */
export const COLUMN_ROLES = ["color", "size", "image", "url", "time"] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];

export function isColumnRole(value: unknown): value is ColumnRole {
  return typeof value === "string" && (COLUMN_ROLES as readonly string[]).includes(value);
}

export interface Column {
  name: string;
  type: ColumnType;
  /** Set on columns written by the metrics compute step. */
  computed?: boolean;
  /** How it was computed. One from before the app kept this has none. */
  method?: Method;
  role?: ColumnRole;
  /**
   * Set on a column of text that ids and amounts are read out of differently, so
   * that it can be read again when it becomes an end of the edges or stops being
   * one, and so that $20 is an amount in either case: see `readForEnds` and
   * `numbersIn` in parse.ts. Gone once the user has given it another type, bar
   * text.
   */
  text?: ColumnText;
}

export interface ColumnText {
  /** What the file calls the column. */
  key: string;
  /** Whether it is read as ids now. */
  id: boolean;
  /** What separates the file's cells, as in `ColumnContext`. */
  delimiter?: string;
  /** Whether its ids are read without the ".0" of a float: see `floatEnd` in parse.ts. */
  dropFloat?: boolean;
  /** What the commas and dots in its numbers are. Left out where they are plain. */
  marks?: NumberMarks;
  /** Set once the user has made text of it, which it then stays as an end or not. */
  isGiven?: boolean;
}

/**
 * How a numeric mapping lands on its channel: the normalized value as itself,
 * compressed by a square root, or compressed harder by a log. Heavy-tailed
 * metrics like degree and PageRank put almost every node at the bottom of a
 * linear scale; the curves are what keep the middle readable.
 */
export const STYLE_CURVES = ["linear", "sqrt", "log"] as const;
export type StyleCurve = (typeof STYLE_CURVES)[number];

export function isStyleCurve(value: unknown): value is StyleCurve {
  return typeof value === "string" && (STYLE_CURVES as readonly string[]).includes(value);
}

/** A named grid of rows. Column types are inferred once, at import. */
export interface Table {
  name: string;
  columns: Column[];
  rows: Row[];
}

/** Every table found in an imported file, before one is chosen as the edge list. */
export interface Dataset {
  fileName: string;
  tables: Table[];
  /**
   * Set when the file held more rows than were read. Formats that routinely
   * carry millions of rows are capped, and the gap is reported rather than
   * left to look like the whole file.
   */
  truncated?: { read: number; total: number };
}

export interface Mapping {
  source: string;
  target: string;
  /** Columns shown as edge details in tooltips and the inspector. */
  attrs: string[];
  /**
   * Node table columns shown as node details in tooltips and the inspector.
   * Absent means every column but the id, which is what `attrs` starts as on
   * its side; an empty array means none, chosen deliberately.
   */
  nodeAttrs?: string[];
}

/**
 * The working document: an edge list plus a node list that always exists, so
 * nodes can carry their own attributes and outlive the edges that named them.
 */
export interface GraphDoc {
  name: string;
  edges: Table;
  nodes: Table;
  /** Column of `nodes` holding the node id, matched against the edge endpoints. */
  nodeIdColumn: string;
  /**
   * Other ends are set with `withMapping`, which reads their columns again as ids.
   * Setting this alone leaves 1.10 and 1.1 the one number they were read as.
   */
  mapping: Mapping;
  /**
   * False when the node table was derived from the edge endpoints and has never
   * been edited. Drives whether isolated nodes show by default.
   */
  nodesDeclared: boolean;
  /**
   * Set when the edges have no direction, so which end is the source is only
   * the order a row was written in. Absent means directed, which is what every
   * document was before this could be said.
   */
  undirected?: true;
}

/**
 * What a node of one type wears. A type is a value of the chosen type column,
 * and every channel here replaces what the global rules computed for the
 * nodes carrying that value; the ones left unset keep the rule's answer.
 */
export interface NodeTypeStyle {
  /** #rrggbb, worn instead of the palette slot. */
  color?: string;
  /** Pixel radius, worn instead of the size rule's answer. */
  size?: number;
  /** One image source for the whole type, vetted like a cell would be. */
  image?: string;
  /** Node column of display names for this type's nodes alone. */
  labelColumn?: string;
  /** Node columns shown on hover and in the details for this type alone. */
  attrs?: string[];
}

/** The edge side of the same idea: color, stroke width, hover details. */
export interface EdgeTypeStyle {
  /** #rrggbb, painted instead of the palette slot. */
  color?: string;
  /** Stroke width in pixels, instead of the width rule's answer. */
  width?: number;
  /** Edge columns shown on hover and in the details for this type alone. */
  attrs?: string[];
}

/**
 * Per-type styling: one column whose values name the kinds of mark, and an
 * override per value. When the same column also drives the color channel, the
 * legend keys line up and its swatches show the overridden colors.
 */
export interface TypeStyles<T> {
  column: string;
  /** Keyed by cell value: null-prototype, read with `Object.hasOwn`. */
  styles: Record<string, T>;
}

/**
 * Appearance settings, Gephi style. Column-driven options are encoded as
 * "column:<name>" so they can't collide with the built-in metric tokens, or as
 * "cell:<name>" when the column already holds the answer rather than a value to
 * map. The palette fields come from `PaletteChoice`: a shipped set by id, or
 * "custom" with the colors carried here, so styling travels with the workspace.
 */
export interface GraphStyle extends PaletteChoice {
  /** 'none' | 'metric:degree' | 'column:<name>' | 'cell:<name>' */
  nodeColor: string;
  /**
   * 'metric:degree' | 'metric:in' | 'metric:out' | 'metric:uniform' |
   * 'column:<name>' | 'cell:<name>'
   */
  nodeSize: string;
  /** 'none' | 'column:<name>' naming a column of image data or URLs. */
  nodeImage: string;
  /**
   * 'none' | 'column:<name>' naming a node table column of display names.
   * 'none' labels nodes with their ids; a cell with nothing in it does too.
   */
  nodeLabel: string;
  /** 'uniform' | 'column:<name>' | 'cell:<name>' */
  edgeWidth: string;
  /** 'uniform' | 'column:<name>' | 'cell:<name>' */
  edgeColor: string;
  arrows: boolean;
  /** Multiplier applied to layout distances, 0.6 to 1.8. */
  spacing: number;
  /**
   * Curves for the numeric channels. Absent means what each channel has
   * always done: sizes on a square root, the color ramp linear, edge widths
   * on a square root. They only apply where a value is being mapped; a
   * `cell:` token is already the answer and takes no curve.
   */
  nodeSizeCurve?: StyleCurve;
  nodeColorCurve?: StyleCurve;
  edgeWidthCurve?: StyleCurve;
  /**
   * How rows between the same two nodes become the one width. Absent means the
   * mean, which is what every graph was drawn with before there was a choice.
   */
  edgeWidthMerge?: WeightMerge;
  typeStyles?: TypeStyles<NodeTypeStyle>;
  edgeTypeStyles?: TypeStyles<EdgeTypeStyle>;
}

export const DEFAULT_STYLE: GraphStyle = {
  nodeColor: "none",
  nodeSize: "metric:degree",
  nodeImage: "none",
  nodeLabel: "none",
  edgeWidth: "uniform",
  edgeColor: "uniform",
  arrows: true,
  spacing: 1,
  palette: DEFAULT_PALETTE,
  ramp: DEFAULT_RAMP,
};

/** The column name inside a "column:<name>" or "cell:<name>" token, or null. */
export function styleColumn(token: string): string | null {
  if (token.startsWith("column:")) return token.slice(7);
  if (token.startsWith("cell:")) return token.slice(5);
  return null;
}

/**
 * Whether the column drives the mark directly: its cells are colors to paint
 * or pixel sizes, not values to put on a palette or a scale.
 */
export function isCellStyle(token: string): boolean {
  return token.startsWith("cell:");
}

/**
 * A condition on one column. The two `values` forms are the two frames a
 * reader actually has, building a few up or subtracting a few out, and each
 * stays small in the frame it belongs to.
 *
 * `selected` is a frozen whitelist: it means what every condition written
 * before the exclusion form existed means, and keeps meaning it, so old links
 * open unchanged. `excluded` is the complement, which makes an empty exclusion
 * no constraint at all, and one that tracks values arriving later through an
 * update rather than shutting them out. The histogram brackets already read
 * this way, where a bracket parked on its own end of the range means no bound.
 */
export type ColumnFilter =
  | { kind: "values"; selected: string[] }
  | { kind: "values"; excluded: string[] }
  | { kind: "range"; min: number | null; max: number | null };

export interface GraphNode extends SimulationNodeDatum {
  id: string;
  /** What the node is called on screen: a label column's cell, or the id. */
  label: string;
  /** The node table row this node came from. */
  row: Row;
  /** Partition value when nodes are colored by a categorical column. */
  group: string | null;
  /** Ranking value when nodes are colored by a numeric metric. */
  value: number | null;
  /** The color the node's own cell asked for, when a color column drives it. */
  color: string | null;
  /** Ready-to-render image source when an image column is mapped. */
  image: string | null;
  /** Both of these are the degree itself in an undirected graph. */
  inDegree: number;
  outDegree: number;
  degree: number;
  radius: number;
  /** Layout target position, used by the static layouts. */
  tx?: number;
  ty?: number;
}

export interface GraphLink extends SimulationLinkDatum<GraphNode> {
  source: string | GraphNode;
  target: string | GraphNode;
  /** Original spreadsheet rows merged into this edge. */
  rows: Row[];
  /** What the edge-width column comes to over the rows, or null. */
  weight: number | null;
  /** Value of the edge-color column, or null. */
  colorValue: string | null;
  /** The color the edge's own cells asked for, when a color column drives it. */
  color: string | null;
  /** A stroke width in pixels that skips the scale, or null for the rule's. */
  width: number | null;
  /** True when the reverse edge also exists; rendered as an arc. */
  curve: boolean;
}

/** Structure only, before any appearance settings are applied. */
export interface BaseGraph {
  nodes: GraphNode[];
  links: GraphLink[];
  /** Edge rows behind the surviving links, in original order. */
  rows: Row[];
  /** Rows dropped for missing endpoints or self-loops. */
  skippedRows: number;
  /** The document's own setting, for whatever holds the graph and not the document. */
  undirected?: true;
}

export interface Graph extends BaseGraph {
  /** Distinct node partition values, most frequent first. */
  groups: string[];
  /** Distinct edge color values, most frequent first. */
  edgeGroups: string[];
  /**
   * Present when node color is a numeric ranking; range of node.value, plus
   * the curve the ramp reads it through when one was chosen.
   */
  ranking: { min: number; max: number; curve?: StyleCurve } | null;
  /** Set when some node, or every one, has no value to be ranked by. */
  unranked?: true;
}

/**
 * What the canvas and the tables are pointed at. A link merges every row with
 * the same pair of endpoints, so an edge selection names the pair rather than
 * one row, and more than one row can answer to it.
 */
export type GraphSelection =
  | { kind: "node"; id: string }
  | { kind: "edge"; source: string; target: string };

export const nodeSelection = (id: string): GraphSelection => ({ kind: "node", id });

/** The selected node, or null when nothing or an edge is selected. */
export function selectedNode(selection: GraphSelection | null): string | null {
  return selection?.kind === "node" ? selection.id : null;
}

/** The same marks once their nodes have other names. */
export function renamedSelection(
  selection: GraphSelection | null,
  now: (id: string) => string,
): GraphSelection | null {
  if (selection === null) return null;
  const next: GraphSelection =
    selection.kind === "node"
      ? nodeSelection(now(selection.id))
      : { ...selection, source: now(selection.source), target: now(selection.target) };
  return sameSelection(selection, next) ? selection : next;
}

/** Whether an edge joins these two, either way round where edges have no direction. */
export function edgeJoins(
  edge: { source: string; target: string },
  source: string | null,
  target: string | null,
  undirected: boolean | undefined,
): boolean {
  if (edge.source === source && edge.target === target) return true;
  return undirected === true && edge.source === target && edge.target === source;
}

export function sameSelection(a: GraphSelection | null, b: GraphSelection | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "node") return b.kind === "node" && a.id === b.id;
  return b.kind === "edge" && a.source === b.source && a.target === b.target;
}

export type LabelMode = "auto" | "all" | "none";

/**
 * Everything the stage draws on top of the graph. Each one can be dismissed on
 * its own, from its own corner × or from the View menu, and "Show everything"
 * puts them all back.
 */
export const OVERLAYS = ["toolbar", "legend", "timeline"] as const;
export type Overlay = (typeof OVERLAYS)[number];

/**
 * The three panels around the stage. Unlike the overlays these take their own
 * room rather than covering the graph, so collapsing one gives the graph the
 * space back. Each has an edge tab of its own and a line in the View menu.
 */
export const PANELS = ["sidebar", "table", "stats"] as const;
export type Panel = (typeof PANELS)[number];

/** Which corner of the stage an overlay is parked in; it is dragged between them. */
export type Corner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
