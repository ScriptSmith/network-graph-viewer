import type {
  BaseGraph,
  Graph,
  GraphDoc,
  GraphLink,
  GraphNode,
  GraphStyle,
  Row,
  StyleCurve,
} from "../types";
import { isCellStyle, styleColumn } from "../types";
import { cellKey, cellToId, edgeKey } from "./cells";
import { incidenceOf } from "./graphIndex";
import { findColumn, hasColumn } from "./doc";
import { imageSource } from "./images";
import { asNumber, numbersIn } from "./parse";
import { extentOf } from "./numbers";
import { formatMetric } from "./format";
import { centralityValues, type CentralityKind } from "./metrics";
import { mergedNumber } from "./metrics/model";
import { NEUTRAL, nodeColor, parseColor, sequentialColor, type Palette } from "../theme";

/** Style tokens that rank nodes by a computed network metric. */
export const CENTRALITY_TOKENS: Record<string, CentralityKind> = {
  "metric:degree": "degree",
  "metric:betweenness": "betweenness",
  "metric:closeness": "closeness",
  "metric:eigenvector": "eigenvector",
};

export const endpointId = (e: string | GraphNode): string => (typeof e === "string" ? e : e.id);

export interface BuildOptions {
  /** Edge rows to build from; defaults to every row in the document. */
  edgeRows?: Row[];
  /** Keep nodes that end up with no edges. */
  showIsolated?: boolean;
  /**
   * Restrict the graph to these node ids. A row naming an excluded endpoint
   * drops out entirely rather than counting as malformed.
   */
  keepNodes?: ReadonlySet<string> | null;
}

/**
 * Build the structural graph: nodes come from the document's node table,
 * links from its edge rows. Rows with an empty endpoint or a self-loop are
 * skipped; duplicate source->target pairs merge into one link that keeps
 * every original row, and so does a pair and its reverse when the document is
 * undirected. That link runs the way its first row does.
 *
 * Nothing here depends on appearance settings, so the result can be cached
 * against the document and restyled freely.
 */
export function buildBaseGraph(doc: GraphDoc, options: BuildOptions = {}): BaseGraph {
  const edgeRows = options.edgeRows ?? doc.edges.rows;
  const showIsolated = options.showIsolated ?? doc.nodesDeclared;
  const keepNodes = options.keepNodes ?? null;

  const nodes = new Map<string, GraphNode>();
  const newNode = (id: string, row: Row): GraphNode => ({
    id,
    label: id,
    row,
    group: null,
    value: null,
    color: null,
    image: null,
    inDegree: 0,
    outDegree: 0,
    degree: 0,
    radius: 0,
  });

  for (const row of doc.nodes.rows) {
    const id = cellToId(row[doc.nodeIdColumn]);
    if (id === null || nodes.has(id)) continue;
    if (keepNodes && !keepNodes.has(id)) continue;
    nodes.set(id, newNode(id, row));
  }

  // An endpoint the node table has never heard of still has to render; the
  // document is reconciled separately so the Nodes tab catches up.
  const getNode = (id: string): GraphNode => {
    let node = nodes.get(id);
    if (!node) {
      node = newNode(id, { [doc.nodeIdColumn]: id });
      nodes.set(id, node);
    }
    return node;
  };

  const links = new Map<string, GraphLink>();
  const rows: Row[] = [];
  let skippedRows = 0;

  for (const row of edgeRows) {
    const sourceId = cellToId(row[doc.mapping.source]);
    const targetId = cellToId(row[doc.mapping.target]);
    if (!sourceId || !targetId || sourceId === targetId) {
      skippedRows++;
      continue;
    }
    // Excluded by an upstream filter rather than malformed, so not "skipped".
    if (keepNodes && (!keepNodes.has(sourceId) || !keepNodes.has(targetId))) continue;
    rows.push(row);

    const key = edgeKey(sourceId, targetId);
    const existing =
      links.get(key) ?? (doc.undirected ? links.get(edgeKey(targetId, sourceId)) : undefined);
    if (existing) {
      existing.rows.push(row);
      continue;
    }
    links.set(key, {
      source: sourceId,
      target: targetId,
      rows: [row],
      weight: null,
      colorValue: null,
      color: null,
      width: null,
      curve: false,
    });
    getNode(sourceId).outDegree++;
    getNode(targetId).inDegree++;
  }

  for (const link of links.values()) {
    // Reciprocal pairs render as opposing arcs so both edges stay visible.
    if (links.has(edgeKey(link.target as string, link.source as string))) link.curve = true;
  }

  let nodeList = [...nodes.values()];
  for (const node of nodeList) {
    node.degree = node.inDegree + node.outDegree;
    if (doc.undirected) node.inDegree = node.outDegree = node.degree;
  }
  if (!showIsolated) nodeList = nodeList.filter((n) => n.degree > 0);

  return {
    nodes: nodeList,
    links: [...links.values()],
    rows,
    skippedRows,
    ...(doc.undirected ? { undirected: true } : {}),
  };
}

/** Pixel bounds for sizes taken straight from a column, either end inclusive. */
export const CELL_RADIUS = { min: 1, max: 100 };
export const CELL_WIDTH = { min: 0.2, max: 24 };

/**
 * The log curve's steepness: t is stretched over one decade before the log,
 * so the bottom tenth of the range takes about a third of the channel.
 */
const LOG_CURVE_SPAN = 9;

/**
 * Interpolators over the normalized 0-1 value of a numeric mapping. All three
 * take 0 to 0 and 1 to 1 and rise monotonically in between; `log` goes through
 * `log1p`, so a zero maps to zero rather than off the bottom of the scale.
 */
export function curveFn(curve: StyleCurve): (t: number) => number {
  if (curve === "sqrt") return Math.sqrt;
  if (curve === "log") return (t) => Math.log1p(LOG_CURVE_SPAN * t) / Math.log1p(LOG_CURVE_SPAN);
  return (t) => t;
}

/** Rankings by node id, for the two channels that can go by one. */
export interface StyleScores {
  color?: Map<string, number> | null;
  size?: Map<string, number> | null;
}

const clamp = (v: number, { min, max }: { min: number; max: number }) =>
  Math.max(min, Math.min(max, v));

/**
 * Apply appearance settings to a structural graph, returning fresh node and
 * link objects so the base graph stays reusable.
 *
 * Column tokens resolve against the node table first and fall back to the
 * edge rows: a categorical value is taken from the first incident row naming
 * the node as a target, or at either end when the graph is undirected, and a
 * numeric one is summed over every incident row. An edge that several rows
 * share takes the width that `edgeWidthMerge` makes of them, and the first of
 * their colors or types, which are names and don't add up.
 *
 * A "cell:" token means the column is not a value to encode but the answer
 * itself, a color to paint or a size in pixels, so it skips the palettes and
 * the scales and lands on the mark as it was written.
 *
 * A ranking can come as `scores` worked out beforehand. Left out it is worked
 * out here, which on a large graph takes far too long to do while rendering.
 */
export function applyStyle(
  base: BaseGraph,
  doc: GraphDoc,
  style: GraphStyle,
  scores: StyleScores = {},
): Graph {
  const colorCol = styleColumn(style.nodeColor);
  const sizeCol = styleColumn(style.nodeSize);
  const widthCol = styleColumn(style.edgeWidth);
  const edgeColorCol = styleColumn(style.edgeColor);

  const colorFromCells = colorCol !== null && isCellStyle(style.nodeColor);
  const sizeFromCells = sizeCol !== null && isCellStyle(style.nodeSize);
  const edgeColorFromCells = edgeColorCol !== null && isCellStyle(style.edgeColor);

  const colorIsNumeric = colorCol !== null && !colorFromCells && isNumericAttr(doc, colorCol);
  const colorCentrality = CENTRALITY_TOKENS[style.nodeColor];
  const ranking = colorCentrality !== undefined || colorIsNumeric;

  const readWidth = widthCol === null ? asNumber : numbersIn(findColumn(doc.edges, widthCol));

  const nodes: GraphNode[] = base.nodes.map((n) => ({ ...n }));
  const byId = new Map(nodes.map((n) => [n.id, n]));

  const centralityCache = new Map<CentralityKind, Map<string, number>>();
  const getCentrality = (kind: CentralityKind): Map<string, number> => {
    let map = centralityCache.get(kind);
    if (!map) {
      map = centralityValues(base, kind);
      centralityCache.set(kind, map);
    }
    return map;
  };

  if (colorFromCells) {
    // A column of colors is decoration, not a partition: the nodes get no group
    // and the legend has nothing to key, since the values are the colors. A cell
    // that says nothing a color could be read from lands on the neutral, which
    // is what a node with nothing to say wears everywhere else.
    const cells = categoricalAttr(base, doc, colorCol as string);
    for (const node of nodes) node.color = parseColor(cells.get(node.id) ?? null) ?? NEUTRAL;
  } else if (colorCol !== null && !colorIsNumeric) {
    const groups = categoricalAttr(base, doc, colorCol);
    for (const node of nodes) node.group = groups.get(node.id) ?? null;
  }
  if (ranking) {
    const values = colorCentrality
      ? (scores.color ?? getCentrality(colorCentrality))
      : numericAttr(base, doc, colorCol as string);
    // A node the column says nothing about has no place on the ramp.
    for (const node of nodes) {
      node.value = values.get(node.id) ?? null;
      if (node.value === null) node.color = NEUTRAL;
    }
  }
  // Labels resolve against the node table alone: a display name is the node's
  // own, not something to project off whichever edge row got there first.
  const labelCol = styleColumn(style.nodeLabel);
  if (labelCol !== null && hasColumn(doc.nodes, labelCol)) {
    for (const node of nodes) node.label = cellToId(node.row[labelCol]) ?? node.id;
  }
  // Images resolve here rather than at draw time, so the canvas, the tooltips
  // and an export all see the same source for a node.
  const imageCol = styleColumn(style.nodeImage);
  if (imageCol !== null) {
    const sources = categoricalAttr(base, doc, imageCol);
    for (const node of nodes) node.image = imageSource(sources.get(node.id) ?? null);
  }

  // Node radius: sqrt scale of the chosen metric into [4.5, 22]. Pictures need
  // room to be recognized, so a graph carrying them starts larger and spans
  // further; the sizing still says the same thing, just at a readable scale.
  const { floor, span, uniform } =
    imageCol !== null ? { floor: 8, span: 20, uniform: 13 } : { floor: 4.5, span: 17, uniform: 8 };
  if (sizeFromCells) {
    // Radii in pixels, so a node keeps the size it was given whatever the rest
    // of the graph does. A cell with no number in it takes the plain size.
    const cells = cellNumberAttr(base, doc, sizeCol as string);
    for (const node of nodes) {
      const v = cells.get(node.id);
      node.radius = v === undefined ? uniform : clamp(v, CELL_RADIUS);
    }
  } else if (style.nodeSize === "metric:uniform") {
    for (const node of nodes) node.radius = uniform;
  } else {
    const sizeCentrality = CENTRALITY_TOKENS[style.nodeSize];
    const sizeValues =
      sizeCol !== null
        ? numericAttr(base, doc, sizeCol)
        : sizeCentrality && sizeCentrality !== "degree"
          ? (scores.size ?? getCentrality(sizeCentrality))
          : null;
    const sizeMetric = (n: GraphNode): number | null => {
      if (style.nodeSize === "metric:in") return n.inDegree;
      if (style.nodeSize === "metric:out") return n.outDegree;
      if (sizeValues) return sizeValues.get(n.id) ?? null;
      return n.degree;
    };
    // Measured once and kept: the metric can be a centrality lookup, and asking
    // for it again inside the loop would be a second pass over every node.
    const metrics = nodes.map(sizeMetric);
    const extent = extentOf(metrics.filter((v): v is number => v !== null));
    // Sizes are read against zero, so twice the value looks like more of it,
    // until there are values below zero to make room for.
    const least = Math.min(0, extent?.min ?? 0);
    const range = Math.max((extent?.max ?? 0) - least, 1e-9);
    const sizeCurve = curveFn(style.nodeSizeCurve ?? "sqrt");
    nodes.forEach((node, i) => {
      const v = metrics[i];
      node.radius = v === null ? uniform : floor + span * sizeCurve((v - least) / range);
    });
  }

  // Type overrides land last, so each channel replaces exactly what the
  // global rules computed. One map lookup per node keeps this O(nodes).
  const typeStyles = style.typeStyles;
  if (typeStyles !== undefined) {
    const kinds = categoricalAttr(base, doc, typeStyles.column);
    for (const node of nodes) {
      const kind = kinds.get(node.id);
      if (kind === undefined || !Object.hasOwn(typeStyles.styles, kind)) continue;
      const override = typeStyles.styles[kind];
      if (override.color !== undefined) node.color = override.color;
      if (override.size !== undefined) node.radius = clamp(override.size, CELL_RADIUS);
      if (override.image !== undefined) node.image = imageSource(override.image);
      if (override.labelColumn !== undefined && hasColumn(doc.nodes, override.labelColumn)) {
        node.label = cellToId(node.row[override.labelColumn]) ?? node.id;
      }
    }
  }

  const edgeTypeStyles = style.edgeTypeStyles;

  const links: GraphLink[] = base.links.map((l) => {
    const link: GraphLink = {
      ...l,
      source: byId.get(endpointId(l.source)) ?? endpointId(l.source),
      target: byId.get(endpointId(l.target)) ?? endpointId(l.target),
      weight: null,
      colorValue: null,
      color: null,
      width: null,
    };
    if (widthCol) {
      link.weight = mergedNumber(l.rows, widthCol, style.edgeWidthMerge ?? "mean", readWidth);
    }
    if (edgeColorCol) {
      const value = firstValue(l.rows, edgeColorCol);
      if (edgeColorFromCells) link.color = parseColor(value);
      else link.colorValue = value;
    }
    // Edge type overrides land last for the same reason the node ones do.
    if (edgeTypeStyles !== undefined) {
      const kind = firstValue(l.rows, edgeTypeStyles.column);
      if (kind !== null && Object.hasOwn(edgeTypeStyles.styles, kind)) {
        const override = edgeTypeStyles.styles[kind];
        if (override.color !== undefined) link.color = override.color;
        if (override.width !== undefined) link.width = clamp(override.width, CELL_WIDTH);
      }
    }
    return link;
  });

  const groups = ranking ? [] : countValues(nodes.map((n) => n.group));
  const edgeGroups = countValues(links.map((l) => l.colorValue));

  // The chosen curve travels with the range, so everyone asking `markColor`
  // reads the ramp the same way. Left off entirely when unset, which is the
  // linear read the ramp has always had.
  const extent = ranking
    ? extentOf(nodes.map((n) => n.value).filter((v): v is number => v !== null))
    : null;
  const rankRange: Graph["ranking"] =
    extent === null
      ? null
      : style.nodeColorCurve === undefined
        ? extent
        : { ...extent, curve: style.nodeColorCurve };

  return {
    nodes,
    links,
    rows: base.rows,
    skippedRows: base.skippedRows,
    ...(base.undirected ? { undirected: true } : {}),
    groups,
    edgeGroups,
    ranking: rankRange,
    ...(ranking && nodes.some((n) => n.value === null) ? { unranked: true as const } : {}),
  };
}

/** Whether a style column reads as numeric, preferring the declared type. */
function isNumericAttr(doc: GraphDoc, column: string): boolean {
  const onNodes = findColumn(doc.nodes, column);
  if (onNodes) return onNodes.type === "number";
  return findColumn(doc.edges, column)?.type === "number";
}

/**
 * Categorical value per node: node table, else the first incident row naming it
 * as the target, or at either end when neither is one.
 */
function categoricalAttr(base: BaseGraph, doc: GraphDoc, column: string): Map<string, string> {
  const values = new Map<string, string>();
  if (hasColumn(doc.nodes, column)) {
    for (const node of base.nodes) {
      const v = cellToId(node.row[column]);
      if (v !== null) values.set(node.id, v);
    }
    return values;
  }
  const { source, target } = doc.mapping;
  const ends = base.undirected ? [source, target] : [target];
  for (const row of base.rows) {
    const v = cellToId(row[column]);
    if (v === null) continue;
    for (const end of ends) {
      const id = cellToId(row[end]);
      if (id !== null && !values.has(id)) values.set(id, v);
    }
  }
  return values;
}

/**
 * Numeric value per node, taken as written: node table, else the first incident
 * row that has one. Nothing is summed, since a pixel size is a value rather
 * than a quantity to accumulate.
 */
function cellNumberAttr(base: BaseGraph, doc: GraphDoc, column: string): Map<string, number> {
  const values = new Map<string, number>();
  const onNodes = findColumn(doc.nodes, column);
  const read = numbersIn(onNodes ?? findColumn(doc.edges, column));
  if (onNodes) {
    for (const node of base.nodes) {
      const v = read(node.row[column]);
      if (v !== null) values.set(node.id, v);
    }
    return values;
  }
  for (const row of base.rows) {
    const v = read(row[column]);
    if (v === null) continue;
    for (const end of [cellToId(row[doc.mapping.source]), cellToId(row[doc.mapping.target])]) {
      if (end !== null && !values.has(end)) values.set(end, v);
    }
  }
  return values;
}

/** Numeric value per node: node table, else summed over every incident row. */
function numericAttr(base: BaseGraph, doc: GraphDoc, column: string): Map<string, number> {
  const values = new Map<string, number>();
  const onNodes = findColumn(doc.nodes, column);
  const read = numbersIn(onNodes ?? findColumn(doc.edges, column));
  if (onNodes) {
    for (const node of base.nodes) {
      const v = read(node.row[column]);
      if (v !== null) values.set(node.id, v);
    }
    return values;
  }
  const add = (id: string | null, v: number) => {
    if (id !== null) values.set(id, (values.get(id) ?? 0) + v);
  };
  for (const row of base.rows) {
    const v = read(row[column]);
    if (v === null) continue;
    add(cellToId(row[doc.mapping.source]), v);
    add(cellToId(row[doc.mapping.target]), v);
  }
  return values;
}

function countValues(values: (string | null)[]): string[] {
  const counts = new Map<string, number>();
  for (const v of values) {
    if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);
}

/**
 * The groups that `applyStyle` would find in the nodes and the edges of a graph,
 * without the rest of its work: for the graph before its filters, whose groups
 * say which color is whose.
 */
export function styleGroups(
  base: BaseGraph,
  doc: GraphDoc,
  style: Pick<GraphStyle, "nodeColor" | "edgeColor">,
): { groups: string[]; edgeGroups: string[] } {
  const column = styleColumn(style.nodeColor);
  const edgeColumn = styleColumn(style.edgeColor);
  const isGrouped = column !== null && !isCellStyle(style.nodeColor) && !isNumericAttr(doc, column);
  const values = isGrouped ? categoricalAttr(base, doc, column) : null;
  return {
    groups: values ? countValues(base.nodes.map((n) => values.get(n.id) ?? null)) : [],
    edgeGroups:
      edgeColumn === null || isCellStyle(style.edgeColor)
        ? []
        : countValues(base.links.map((l) => firstValue(l.rows, edgeColumn))),
  };
}

const firstValue = (rows: readonly Row[], column: string): string | null => {
  for (const row of rows) {
    const key = cellKey(row[column]);
    if (key !== "") return key;
  }
  return null;
};

/** Whether the styling of a graph produces anything worth putting in a legend. */
export function hasLegend(graph: Graph): boolean {
  return (
    graph.ranking !== null ||
    graph.unranked === true ||
    graph.groups.length > 0 ||
    graph.edgeGroups.length > 0
  );
}

/**
 * What color a node is painted, wherever that came from: its own cell first,
 * then a ranking along the ramp, then its group's palette slot. The canvas, the
 * inspector and the GEXF writer all ask this, so they can't disagree.
 */
export function markColor(
  node: GraphNode,
  ranking: Graph["ranking"],
  colors: Map<string, string>,
  palette: Palette,
): string {
  if (node.color !== null) return node.color;
  if (ranking) {
    const span = ranking.max - ranking.min || 1;
    const t = ((node.value ?? ranking.min) - ranking.min) / span;
    return sequentialColor(curveFn(ranking.curve ?? "linear")(t), palette.sequential);
  }
  return nodeColor(node.group, colors, palette.categorical);
}

/**
 * What an edge is drawn by, in words, for beside the first of its rows. Null
 * when that is one row's own number, or when no column has a say in the width.
 */
export function mergedWidthText(link: GraphLink, style: GraphStyle): string | null {
  const column = styleColumn(style.edgeWidth);
  if (column === null || link.weight === null || link.width !== null) return null;
  if (link.rows.length < 2) return null;
  const value = formatMetric(link.weight);
  if (style.edgeWidthMerge === "sum") return `${column} adds up to ${value}`;
  if (style.edgeWidthMerge === "max") return `The largest ${column} is ${value}`;
  return `${column} averages ${value}`;
}

/**
 * Scale for edge stroke width when a width column is mapped. Widths taken
 * straight from a column are already in pixels, so they only get clamped.
 */
export function weightScale(
  links: GraphLink[],
  asPixels = false,
  curve: StyleCurve = "sqrt",
): (l: GraphLink) => number {
  // What an edge measures when no column has anything to say about it.
  const plain = 1.4;
  if (asPixels) return (l) => (l.weight === null ? plain : clamp(l.weight, CELL_WIDTH));
  const weights = links.map((l) => l.weight).filter((w): w is number => w !== null);
  const extent = extentOf(weights);
  if (extent === null) return () => plain;
  const { min, max } = extent;
  const shape = curveFn(curve);
  return (l) => {
    if (l.weight === null) return plain;
    if (min === max) return 2;
    const t = shape((l.weight - min) / (max - min));
    return 1 + t * 5;
  };
}

/** Distinct values of a column with row counts, most frequent first. */
export function distinctValues(rows: Row[], column: string): { key: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const k = cellKey(row[column]);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, count]) => ({ key, count }));
}

/** Range of a numeric column, ignoring non-numeric cells. */
export function columnRange(
  rows: Row[],
  column: string,
  read = asNumber,
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    const v = read(row[column]);
    if (v === null) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return isFinite(min) ? { min, max } : null;
}

/** Number of connected components, treating edges as undirected. */
export function componentCount(graph: BaseGraph): number {
  const { offsets, neighbor } = incidenceOf(graph);
  const n = graph.nodes.length;
  const seen = new Uint8Array(n);
  let components = 0;
  for (let start = 0; start < n; start++) {
    if (seen[start] === 1) continue;
    components++;
    const queue = [start];
    seen[start] = 1;
    while (queue.length > 0) {
      const v = queue.pop() as number;
      for (let p = offsets[v]; p < offsets[v + 1]; p++) {
        const next = neighbor[p];
        if (seen[next] === 0) {
          seen[next] = 1;
          queue.push(next);
        }
      }
    }
  }
  return components;
}
