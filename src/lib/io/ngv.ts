import type {
  EdgeTypeStyle,
  Graph,
  GraphDoc,
  GraphStyle,
  NodeTypeStyle,
  Table,
  TypeStyles,
} from "../../types";
import { DEFAULT_STYLE, isColumnRole, isStyleCurve, type ColumnFilter } from "../../types";
import { isColumnFilter, isEgoWhere, isFilterStep, type FilterStep } from "../filter";
import { isLayoutId, type LayoutId, type LayoutParams } from "../layouts";
import { validMethod } from "../methods";
import {
  DEFAULT_METRIC_OPTIONS,
  emptyValues,
  isWeightMeaning,
  isWeightMerge,
  METRIC_IDS,
} from "../metrics";
import { columnsOf, type SavedRun } from "../runs";
import { writtenTo } from "../setup";
import { cellToId } from "../cells";
import { withDirection } from "../doc";
import { extentOf } from "../numbers";
import { asNumber, asTime, statesZone } from "../parse";
import {
  overlayIsEmpty,
  overlayToJson,
  validOverlay,
  type EditsOverlay,
  type OverlayJson,
} from "../overlay";
import { WORKING_SET_LIMIT } from "../source/limits";
import { plainUrl } from "../source/remote";
import { takeWritten, withWritten } from "../written";
import type { ColumnPredicate, EdgeSelection, SourceRef } from "../source/types";
import type { ImportedGraph, Position } from "./types";

/**
 * The native workspace format. GEXF and GraphML describe a graph; this
 * describes the whole session, so saving to a gist and reopening the link
 * puts back the filters, the styling, the layout and where everything sat.
 */

export const NGV_VERSION = 1;

export interface Workspace {
  format: "network-graph-viewer";
  version: number;
  doc: GraphDoc;
  style: GraphStyle;
  chain: FilterStep[];
  /**
   * That a time window's bounds were worked out with dates that name no zone
   * read as UTC. Files from before that was so do not say.
   */
  times?: "utc";
  layout: LayoutId;
  layoutParams: LayoutParams;
  showIsolated: boolean;
  preventOverlap: boolean;
  /** Node positions, so a saved workspace reopens exactly as it looked. */
  positions: Record<string, Position>;
  /** Nodes held where they were put, layout after layout. */
  pinned?: string[];
  /**
   * The runs that wrote the computed columns, as instructions: "update data"
   * makes them again on the new file rather than trusting the values here. One
   * that was a script has its code.
   */
  computed?: SavedRun[];
  /**
   * The user's table edits, so a future reload can lay them back on top. Null
   * when there are none, and absent when nobody knows, as in a file from before
   * they were kept or from the Python package, which puts them in the tables.
   */
  edits?: OverlayJson | null;
  /**
   * Where the working set was carved from, when it came out of a source too
   * large to embed: which file, and the recipe that selected it.
   *
   * The rows themselves still travel, exactly as they do for any other
   * workspace, so a source-backed link opens into the same graph for anyone.
   * This is what lets the reader who has the file go back for more of it.
   * Never a credential and never a token: a workspace arrives from a link
   * anyone can write, and it goes out in one too.
   */
  source?: SavedSource;
}

/** The tables, and what was done to them. */
export type WorkspaceTables = Pick<Workspace, "doc" | "computed" | "edits" | "source">;

/** How the graph is shown: a workspace without its tables or the places of its nodes. */
export type WorkspaceView = Omit<Workspace, keyof WorkspaceTables | "positions">;

/** A source named again: how to find it, and what was taken out of it. */
export interface SavedSource {
  ref: SourceRef;
  selection: EdgeSelection;
}

export interface WorkspaceInput {
  doc: GraphDoc;
  graph: Graph | null;
  /** Where every node is, or last was for one a filter is hiding. */
  positions?: ReadonlyMap<string, Position>;
  style: GraphStyle;
  chain: FilterStep[];
  layout: LayoutId;
  layoutParams: LayoutParams;
  showIsolated: boolean;
  preventOverlap: boolean;
  pinned?: string[];
  computed?: SavedRun[];
  edits?: EditsOverlay;
  source?: SavedSource;
}

export interface WriteWorkspaceOptions {
  /** Off for links, where every byte is one the address bar has to carry. */
  pretty?: boolean;
  /**
   * How finely nodes are placed, as steps across the widest side of the layout.
   * A share of the layout rather than a number of decimals, because the drawing
   * can be any size: one that arrived a unit wide is still a drawing.
   */
  positionSteps?: number;
}

/** A hundredth of a unit in a layout of the usual size. */
const FILE_POSITION_STEPS = 100_000;

/** The document's nodes that have a place, by id, rounded to be written down. */
export function writtenPositions(
  doc: GraphDoc,
  positions: ReadonlyMap<string, Position> | undefined,
  steps = FILE_POSITION_STEPS,
): Record<string, Position> {
  const written = Object.create(null) as Record<string, Position>;
  if (!positions) return written;
  const placed: [string, Position][] = [];
  for (const row of doc.nodes.rows) {
    const id = cellToId(row[doc.nodeIdColumn]);
    const at = id === null ? undefined : positions.get(id);
    if (id !== null && at) placed.push([id, at]);
  }
  const xs = extentOf(placed.map(([, at]) => at.x));
  const ys = extentOf(placed.map(([, at]) => at.y));
  if (xs === null || ys === null) return written;
  const extent = Math.max(xs.max - xs.min, ys.max - ys.min);
  const digits = extent > 0 ? Math.ceil(Math.log10(steps / extent)) : 2;
  const decimals = Math.max(0, Math.min(digits, 15));
  // Without a zero's sign, which JSON leaves out as well.
  const round = (value: number) => Number(value.toFixed(decimals)) + 0;
  for (const [id, at] of placed) written[id] = { x: round(at.x), y: round(at.y) };
  return written;
}

function writtenEdits({ doc, edits }: WorkspaceInput): Pick<Workspace, "edits"> {
  if (edits === undefined) return {};
  if (!overlayIsEmpty(edits)) return { edits: overlayToJson(edits, doc) };
  return edits.incomplete ? {} : { edits: null };
}

export function writtenTables(input: WorkspaceInput): WorkspaceTables {
  return {
    doc: {
      ...input.doc,
      edges: withWritten(input.doc.edges),
      nodes: withWritten(input.doc.nodes),
    },
    ...(input.computed && input.computed.length > 0 ? { computed: input.computed } : {}),
    ...writtenEdits(input),
    ...(input.source ? { source: input.source } : {}),
  };
}

export function writtenView(input: WorkspaceInput): WorkspaceView {
  return {
    format: "network-graph-viewer",
    version: NGV_VERSION,
    style: input.style,
    chain: input.chain,
    times: "utc",
    layout: input.layout,
    layoutParams: input.layoutParams,
    showIsolated: input.showIsolated,
    preventOverlap: input.preventOverlap,
    ...(input.pinned && input.pinned.length > 0 ? { pinned: input.pinned } : {}),
  };
}

export function writeWorkspace(input: WorkspaceInput, options: WriteWorkspaceOptions = {}): string {
  const workspace: Workspace = {
    ...writtenView(input),
    positions: writtenPositions(input.doc, input.positions, options.positionSteps),
    ...writtenTables(input),
  };
  return JSON.stringify(workspace, null, options.pretty === false ? undefined : 2);
}

export function looksLikeWorkspace(text: string): boolean {
  return text.includes('"network-graph-viewer"');
}

/**
 * Everything below reads a workspace as untrusted.
 *
 * A `.ngv.json` can be a dropped file, but it can equally be the payload of a
 * `#data=` link or a public gist, which is to say a stranger's JSON with our
 * name on it. The document then goes straight onto the render path, where a
 * missing table is not a wrong graph but an exception thrown out of `useMemo`,
 * which unmounts the app. So the shape is checked once, here, and what cannot
 * be repaired is refused with a sentence saying what was wrong.
 *
 * Values are not checked, only shapes: a cell may be anything a cell may be,
 * and 200,000 of them are not worth walking twice.
 */
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function isTable(value: unknown): value is Table {
  if (!isRecord(value) || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return false;
  if (!value.columns.every((c) => isRecord(c) && typeof c.name === "string")) return false;
  // A null row is the one cell shape that throws rather than reading empty.
  return value.rows.every(isRecord);
}

/**
 * Roles come off an enum, and a method has the shape its sentences are written
 * from. Anything else written in their place is dropped.
 */
function cleanColumns(table: Table): Table {
  if (table.columns.every((c) => c.role === undefined && c.method === undefined)) return table;
  return {
    ...table,
    columns: table.columns.map(({ role, method: raw, ...column }) => {
      const method = column.computed ? validMethod(raw) : null;
      return {
        ...column,
        ...(method === null ? {} : { method }),
        ...(isColumnRole(role) ? { role } : {}),
      };
    }),
  };
}

function validDoc(value: unknown): value is GraphDoc {
  if (!isRecord(value)) return false;
  const mapping = value.mapping;
  return (
    isTable(value.edges) &&
    isTable(value.nodes) &&
    typeof value.nodeIdColumn === "string" &&
    isRecord(mapping) &&
    typeof mapping.source === "string" &&
    typeof mapping.target === "string" &&
    Array.isArray(mapping.attrs) &&
    mapping.attrs.every((a) => typeof a === "string")
  );
}

/**
 * Type overrides arrive keyed by cell values anyone chose, so the records are
 * rebuilt null-prototyped, colors are held to #rrggbb the way the palette's
 * custom colors are, and anything shaped wrong is dropped rather than worn.
 * Image sources are strings here and vetted by `imageSource` at apply time.
 * A block with a column and no overrides is kept: the chosen column is the
 * section's own state, and losing it on a round trip would be losing work.
 */
const isHexColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

const validAttrs = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((a): a is string => typeof a === "string") : undefined;

function validNodeTypeStyles(value: unknown): TypeStyles<NodeTypeStyle> | undefined {
  if (!isRecord(value) || typeof value.column !== "string" || !isRecord(value.styles)) {
    return undefined;
  }
  const styles = Object.create(null) as Record<string, NodeTypeStyle>;
  for (const [key, raw] of Object.entries(value.styles)) {
    if (!isRecord(raw)) continue;
    const out: NodeTypeStyle = {};
    if (isHexColor(raw.color)) out.color = raw.color;
    if (typeof raw.size === "number" && isFinite(raw.size)) out.size = raw.size;
    if (typeof raw.image === "string") out.image = raw.image;
    if (typeof raw.labelColumn === "string") out.labelColumn = raw.labelColumn;
    const attrs = validAttrs(raw.attrs);
    if (attrs !== undefined) out.attrs = attrs;
    if (Object.keys(out).length > 0) styles[key] = out;
  }
  return { column: value.column, styles };
}

function validEdgeTypeStyles(value: unknown): TypeStyles<EdgeTypeStyle> | undefined {
  if (!isRecord(value) || typeof value.column !== "string" || !isRecord(value.styles)) {
    return undefined;
  }
  const styles = Object.create(null) as Record<string, EdgeTypeStyle>;
  for (const [key, raw] of Object.entries(value.styles)) {
    if (!isRecord(raw)) continue;
    const out: EdgeTypeStyle = {};
    if (isHexColor(raw.color)) out.color = raw.color;
    if (typeof raw.width === "number" && isFinite(raw.width)) out.width = raw.width;
    const attrs = validAttrs(raw.attrs);
    if (attrs !== undefined) out.attrs = attrs;
    if (Object.keys(out).length > 0) styles[key] = out;
  }
  return { column: value.column, styles };
}

/**
 * Style tokens are strings the app calls `startsWith` on, and spacing is a
 * number it multiplies by, so each one that arrives as something else falls
 * back to its default rather than reaching the canvas.
 */
function validStyle(value: unknown): GraphStyle {
  const raw = isRecord(value) ? value : {};
  const token = (key: keyof GraphStyle & string): string =>
    typeof raw[key] === "string" ? raw[key] : (DEFAULT_STYLE[key] as string);
  // The curves and the merge come off an enum; anything else written in their
  // place is dropped so the channel falls back to its unset behaviour.
  const {
    nodeSizeCurve: rawSizeCurve,
    nodeColorCurve: rawColorCurve,
    edgeWidthCurve: rawWidthCurve,
    edgeWidthMerge: rawWidthMerge,
    ...rest
  } = raw;
  return {
    ...DEFAULT_STYLE,
    ...rest,
    ...(isStyleCurve(rawSizeCurve) ? { nodeSizeCurve: rawSizeCurve } : {}),
    ...(isStyleCurve(rawColorCurve) ? { nodeColorCurve: rawColorCurve } : {}),
    ...(isStyleCurve(rawWidthCurve) ? { edgeWidthCurve: rawWidthCurve } : {}),
    ...(isWeightMerge(rawWidthMerge) ? { edgeWidthMerge: rawWidthMerge } : {}),
    nodeColor: token("nodeColor"),
    nodeSize: token("nodeSize"),
    nodeImage: token("nodeImage"),
    nodeLabel: token("nodeLabel"),
    edgeWidth: token("edgeWidth"),
    edgeColor: token("edgeColor"),
    arrows: typeof raw.arrows === "boolean" ? raw.arrows : DEFAULT_STYLE.arrows,
    spacing:
      typeof raw.spacing === "number" && isFinite(raw.spacing)
        ? raw.spacing
        : DEFAULT_STYLE.spacing,
    typeStyles: validNodeTypeStyles(raw.typeStyles),
    edgeTypeStyles: validEdgeTypeStyles(raw.edgeTypeStyles),
  };
}

/**
 * Runs arrive naming metric ids; unknown ids drop, and an entry with nothing
 * left is not a run. Options are rebuilt field by field. A script is any text
 * at all, and is only kept here: see `runs.ts` for when it is run.
 */
function validComputed(value: unknown, doc: GraphDoc): SavedRun[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: SavedRun[] = [];
  for (const entry of value) {
    const run = isRecord(entry) ? validRun(entry) : null;
    if (run === null) continue;
    const names = isRecord(entry.renamed) ? entry.renamed : {};
    const renamed = emptyValues<string | null>();
    for (const own of [...columnsOf(run, "nodes"), ...columnsOf(run, "edges")]) {
      const name = Object.hasOwn(names, own) ? names[own] : undefined;
      if (name === null || (typeof name === "string" && name !== "")) renamed[own] = name;
    }
    const kept = Object.keys(renamed).length > 0 ? { ...run, renamed } : run;
    if (hasColumnToWrite(kept, doc)) out.push(kept);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * A script or a distance wrote one column, and is only there to write it again.
 * Without this a file could have one add a column that nobody has seen.
 */
function hasColumnToWrite(run: SavedRun, doc: GraphDoc): boolean {
  if ("metrics" in run) return true;
  const table = "script" in run ? doc[run.target] : doc.nodes;
  return writtenTo(run, run.column, table) !== null;
}

function validRun(entry: Record<string, unknown>): SavedRun | null {
  if (!Array.isArray(entry.metrics)) {
    const { script, target, distancesFrom, column } = entry;
    if (typeof column !== "string" || column === "") return null;
    if (typeof distancesFrom === "string") return { distancesFrom, column };
    if (typeof script !== "string" || (target !== "nodes" && target !== "edges")) return null;
    return { script, target, column };
  }
  const metrics = entry.metrics.filter(
    (m): m is string => typeof m === "string" && METRIC_IDS.includes(m),
  );
  if (metrics.length === 0) return null;
  const raw = isRecord(entry.options) ? entry.options : {};
  return {
    metrics,
    options: {
      weightColumn: typeof raw.weightColumn === "string" ? raw.weightColumn : null,
      // Left off when a run names none: that is what says it averaged.
      ...(isWeightMerge(raw.weightMerge) ? { weightMerge: raw.weightMerge } : {}),
      // Left off likewise, which says that paths counted steps.
      ...(isWeightMeaning(raw.weightMeans) ? { weightMeans: raw.weightMeans } : {}),
      resolution:
        typeof raw.resolution === "number" && isFinite(raw.resolution)
          ? raw.resolution
          : DEFAULT_METRIC_OPTIONS.resolution,
      ...(raw.louvainStability === true ? { louvainStability: true } : {}),
    },
  };
}

/**
 * A saved source reference, checked the way every other field is.
 *
 * This arrives from a link anyone can write, and it names a file the reader is
 * about to be asked for. A shape that is not exactly right is dropped rather
 * than repaired: the graph is still the graph, and losing the way back to the
 * source is a smaller harm than acting on a made-up one. Nothing here can
 * cause a fetch by itself.
 */
export function validSource(value: unknown): SavedSource | undefined {
  if (!isRecord(value)) return undefined;
  const { ref, selection } = value;
  if (!isRecord(ref) || !isRecord(selection)) return undefined;

  let checked: SourceRef;
  if (ref.kind === "file") {
    if (typeof ref.name !== "string" || typeof ref.size !== "number") return undefined;
    checked = { kind: "file", name: ref.name, size: ref.size };
  } else if (ref.kind === "url") {
    // http(s) only, and never anything carrying credentials: a workspace must
    // not be able to make the reader's browser sign in as somebody.
    if (typeof ref.url !== "string") return undefined;
    let parsed: URL;
    try {
      parsed = new URL(ref.url);
    } catch {
      return undefined;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    if (parsed.username !== "" || parsed.password !== "") return undefined;
    // Earlier releases saved a signed link whole, key and all.
    checked = { kind: "url", url: plainUrl(ref.url) };
  } else {
    return undefined;
  }

  const strings = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === "string");
  if (
    typeof selection.table !== "string" ||
    typeof selection.source !== "string" ||
    typeof selection.target !== "string" ||
    !strings(selection.seeds) ||
    // Finite, not merely a number: `typeof NaN === "number"`, and a NaN depth
    // or budget would reach the engine as `LIMIT NaN`.
    typeof selection.depth !== "number" ||
    !isFinite(selection.depth) ||
    (selection.direction !== "any" &&
      selection.direction !== "out" &&
      selection.direction !== "in") ||
    typeof selection.edgeLimit !== "number" ||
    !isFinite(selection.edgeLimit)
  ) {
    return undefined;
  }

  // The walk constraint and the predicates ride along whole or not at all: a
  // recipe that silently lost its constraint would Reload a different, larger
  // graph than the one that was saved.
  const where = selection.where;
  if (where !== undefined && !isEgoWhere(where)) return undefined;
  let predicates: ColumnPredicate[] | undefined;
  if (selection.predicates !== undefined) {
    if (!Array.isArray(selection.predicates)) return undefined;
    predicates = [];
    for (const entry of selection.predicates) {
      if (
        typeof entry !== "object" ||
        entry === null ||
        typeof (entry as { column?: unknown }).column !== "string" ||
        !isColumnFilter((entry as { op?: unknown }).op)
      ) {
        return undefined;
      }
      const p = entry as { column: string; op: ColumnFilter };
      predicates.push({ column: p.column, op: p.op });
    }
  }

  return {
    ref: checked,
    selection: {
      table: selection.table,
      source: selection.source,
      target: selection.target,
      seeds: selection.seeds,
      // Clamped rather than trusted: a depth of a million is a walk nobody
      // asked for, and a budget past the ceiling is not the reader's to raise.
      depth: Math.max(0, Math.min(6, Math.round(selection.depth))),
      direction: selection.direction,
      edgeLimit: Math.max(1, Math.min(WORKING_SET_LIMIT, Math.round(selection.edgeLimit))),
      ...(selection.walkedOnly === true ? { walkedOnly: true } : {}),
      ...(where !== undefined ? { where } : {}),
      ...(predicates !== undefined && predicates.length > 0 ? { predicates } : {}),
    },
  };
}

/** Positions that are not two finite numbers would place a node at NaN. */
function validPositions(value: unknown): Record<string, Position> {
  if (!isRecord(value)) return {};
  const out = Object.create(null) as Record<string, Position>;
  for (const [id, point] of Object.entries(value)) {
    if (!isRecord(point)) continue;
    const { x, y } = point;
    if (typeof x === "number" && isFinite(x) && typeof y === "number" && isFinite(y)) {
      out[id] = { x, y };
    }
  }
  return out;
}

/** What the reader's clock shows at a moment, as the moment UTC shows the same. */
function clockAsUtc(time: number): number {
  const local = new Date(time);
  const utc = new Date(0);
  utc.setUTCFullYear(local.getFullYear(), local.getMonth(), local.getDate());
  utc.setUTCHours(
    local.getHours(),
    local.getMinutes(),
    local.getSeconds(),
    local.getMilliseconds(),
  );
  return isNaN(utc.getTime()) ? time : utc.getTime();
}

/**
 * A time window out of a workspace that does not say how its bounds were worked
 * out. Dates that name no zone were then read by the reader's own clock, and
 * are read as UTC now, so the bounds move with them and keep the same rows.
 */
function boundsInUtc(step: FilterStep, doc: GraphDoc): FilterStep {
  if (step.kind !== "timewindow" || (step.min === null && step.max === null)) return step;
  let moved = 0;
  let fixed = 0;
  for (const row of doc[step.table].rows) {
    const value = row[step.column];
    if (typeof value !== "string" || asTime(value) === null) continue;
    if (asNumber(value) !== null || statesZone(value.trim())) fixed++;
    else moved++;
  }
  if (moved <= fixed) return step;
  return {
    ...step,
    min: step.min === null ? null : clockAsUtc(step.min),
    max: step.max === null ? null : clockAsUtc(step.max),
  };
}

export interface ImportedWorkspace extends ImportedGraph {
  workspace: Workspace;
}

export function parseWorkspace(text: string, name: string): ImportedWorkspace {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("That workspace file is not valid JSON.");
  }
  const workspace = parsed as Partial<Workspace>;
  if (workspace.format !== "network-graph-viewer" || !workspace.doc) {
    throw new Error("That JSON file is not a Network Graph Viewer workspace.");
  }
  if ((workspace.version ?? 0) > NGV_VERSION) {
    throw new Error(
      `That workspace was saved by a newer version (${workspace.version}); this build reads up to ${NGV_VERSION}.`,
    );
  }

  if (!validDoc(workspace.doc)) {
    throw new Error(
      "That workspace is damaged: its edge table, node table or column mapping is missing.",
    );
  }

  // The mapping is rebuilt field by field: `nodeAttrs` is optional and only a
  // string array counts, so junk in its place falls back to the default rather
  // than reaching `.includes` calls, and unknown keys are dropped with it.
  const mapping = workspace.doc.mapping;
  const nodeAttrs = Array.isArray(mapping.nodeAttrs)
    ? mapping.nodeAttrs.filter((a): a is string => typeof a === "string")
    : undefined;
  const { undirected, ...tables } = workspace.doc;
  const directed: GraphDoc = {
    ...tables,
    name: workspace.doc.name || name,
    nodesDeclared: workspace.doc.nodesDeclared === true,
    edges: takeWritten(cleanColumns(workspace.doc.edges)),
    nodes: takeWritten(cleanColumns(workspace.doc.nodes)),
    mapping: {
      source: mapping.source,
      target: mapping.target,
      attrs: mapping.attrs,
      ...(nodeAttrs === undefined ? {} : { nodeAttrs }),
    },
  };
  const doc = withDirection(directed, undirected === true);
  // Steps and layouts the app does not recognise are dropped rather than
  // refused: the graph is still the graph, and a chain is a view of it.
  const steps = Array.isArray(workspace.chain) ? workspace.chain.filter(isFilterStep) : [];
  const chain = workspace.times === "utc" ? steps : steps.map((step) => boundsInUtc(step, doc));
  const positionRecord = validPositions(workspace.positions);
  const positions = new Map<string, Position>(Object.entries(positionRecord));
  const computed = validComputed(workspace.computed, doc);
  const source = validSource(workspace.source);
  return {
    doc,
    positions: positions.size > 0 ? positions : undefined,
    workspace: {
      format: "network-graph-viewer",
      version: workspace.version ?? NGV_VERSION,
      doc,
      style: validStyle(workspace.style),
      chain,
      times: "utc",
      layout: isLayoutId(workspace.layout) ? workspace.layout : "force",
      layoutParams: isRecord(workspace.layoutParams)
        ? (workspace.layoutParams as LayoutParams)
        : {},
      showIsolated:
        typeof workspace.showIsolated === "boolean" ? workspace.showIsolated : doc.nodesDeclared,
      preventOverlap: workspace.preventOverlap === true,
      positions: positionRecord,
      // Ids that name no node simply never match one; only the shape matters.
      ...(Array.isArray(workspace.pinned)
        ? { pinned: workspace.pinned.filter((p): p is string => typeof p === "string") }
        : {}),
      ...(computed !== undefined ? { computed } : {}),
      ...(source !== undefined ? { source } : {}),
      ...(workspace.edits === undefined ? {} : { edits: validOverlay(workspace.edits) }),
    },
  };
}
