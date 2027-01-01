import type { Dataset, GraphDoc, GraphStyle, Mapping, Row, Table, TypeStyles } from "../types";
import { DEFAULT_STYLE, styleColumn } from "../types";
import {
  columnNames,
  computedColumnName,
  findColumn,
  hasColumn,
  nameNow,
  retargetStyle,
} from "./doc";
import { deleteColumn } from "./bulk";
import { cellKey, cellToId, compoundKey } from "./cells";
import { tableOf, type EditTarget } from "./edit";
import { compileStep, compileWhere, retargetChain, type FilterStep } from "./filter";
import type { SavedSource } from "./io/ngv";
import { LAYOUTS, type LayoutId, type LayoutParams } from "./layouts";
import { emptyValues } from "./metrics";
import { renamedNodes } from "./overlay";
import { columnsOf, leftOutUndirected, type SavedRun } from "./runs";

/**
 * What stands around the tables and an edit to them can change: everything
 * that names a column of theirs, and where they came from. The history holds it
 * beside the document, so a step and its undo move the two together.
 */
export interface Setup {
  style: GraphStyle;
  chain: FilterStep[];
  /** What wrote the computed columns, for "Update data" to work them out again. */
  computedRuns: SavedRun[];
  /** Kept per layout, so switching away and back is lossless. */
  paramsByLayout: Partial<Record<LayoutId, LayoutParams>>;
  showIsolated: boolean;
  /** The nodes held where they were put, whatever the layout does around them. */
  pinned: string[];
  /** The file the tables are from, and which of its sheets they are. */
  dataset: Dataset | null;
  edgeTableIndex: number;
  nodeTableIndex: number | null;
  /** The source the tables are part of, if they are, and the recipe they were read with. */
  source: SavedSource | null;
}

export const EMPTY_SETUP: Setup = {
  style: DEFAULT_STYLE,
  chain: [],
  computedRuns: [],
  paramsByLayout: {},
  showIsolated: false,
  pinned: [],
  dataset: null,
  edgeTableIndex: 0,
  nodeTableIndex: null,
  source: null,
};

export interface ColumnRename {
  table: EditTarget;
  from: string;
  to: string;
}

/* ---- Following the columns ---- */

/** Where a run has written the column it calls `own`, if it is there. */
export function writtenTo(run: SavedRun, own: string, table: Table): string | null {
  const wanted = nameNow(run.renamed, own);
  const name = wanted === null ? null : computedColumnName(table, wanted);
  return name !== null && findColumn(table, name)?.computed === true ? name : null;
}

/**
 * The runs once a column that one of them wrote has another name, or is gone.
 * One with no columns left has nothing to run for. A column that needs a
 * direction is not gone from an undirected graph, only left out of it, and
 * comes back when the graph has one again.
 *
 * One that stands beside a column of the file's with the same name keeps the
 * name it got when that one goes. In a new file without it, the run has written
 * its own under the plain name, and nothing is gone.
 */
function retargetRuns(
  runs: SavedRun[],
  before: GraphDoc,
  after: GraphDoc,
  table: EditTarget,
  from: string,
  to: string | null,
): SavedRun[] {
  const [held, now] = [tableOf(before, table), tableOf(after, table)];
  return runs.flatMap((run) => {
    const { renamed: had, ...plain } = run;
    const renamed = Object.assign(emptyValues<string | null>(), had);
    for (const own of columnsOf(run, table)) {
      const name = writtenTo(run, own, held);
      if (name === null) continue;
      const nowIn = writtenTo(run, own, now);
      if (name !== from) {
        if (nowIn !== name && findColumn(now, name)?.computed) renamed[own] = name;
        continue;
      }
      if (to === null && (nowIn !== null || (after.undirected && leftOutUndirected(run, own))))
        continue;
      if (to === own) delete renamed[own];
      else renamed[own] = to;
    }
    const written = [...columnsOf(run, "nodes"), ...columnsOf(run, "edges")];
    if (written.every((own) => renamed[own] === null)) return [];
    return [Object.keys(renamed).length > 0 ? { ...plain, renamed } : plain];
  });
}

/**
 * The document without the columns that the runs can only write while edges
 * have a direction. They would say what is no longer so, and running the
 * measures again would leave them as they are.
 */
export function withoutDirected(doc: GraphDoc, runs: SavedRun[]): GraphDoc {
  let next = doc;
  for (const target of ["nodes", "edges"] as const) {
    const table = tableOf(doc, target);
    for (const run of runs) {
      for (const own of columnsOf(run, target)) {
        const name = leftOutUndirected(run, own) ? writtenTo(run, own, table) : null;
        if (name !== null) next = deleteColumn(next, target, name);
      }
    }
  }
  return next;
}

/** Point everything that names a column at its new name, or off it. */
function retarget(
  setup: Setup,
  before: GraphDoc,
  next: GraphDoc,
  table: EditTarget,
  from: string,
  to: string | null,
): Setup {
  let { paramsByLayout } = setup;
  for (const { id, params } of LAYOUTS) {
    for (const param of params) {
      const held = paramsByLayout[id];
      if (param.kind !== "column" || param.scope !== table || held?.[param.key] !== from) continue;
      paramsByLayout = { ...paramsByLayout, [id]: { ...held, [param.key]: to ?? param.default } };
    }
  }
  return {
    ...setup,
    style: retargetStyle(setup.style, next, from, to),
    chain: retargetChain(setup.chain, table, from, to),
    computedRuns: retargetRuns(setup.computedRuns, before, next, table, from, to).map((run) =>
      table === "edges" && "metrics" in run && run.options.weightColumn === from
        ? { ...run, options: { ...run.options, weightColumn: to } }
        : run,
    ),
    paramsByLayout,
  };
}

/**
 * The setup for the tables as they are after a change to them. A style, a
 * filter, a saved run or a layout that names a column no longer there goes on
 * to its new name, or lets go of it.
 */
export function followColumns(
  setup: Setup,
  before: GraphDoc,
  after: GraphDoc,
  renamed?: ColumnRename,
): Setup {
  let next = setup;
  for (const table of ["edges", "nodes"] as const) {
    const now = tableOf(after, table);
    for (const name of columnNames(tableOf(before, table))) {
      if (hasColumn(now, name)) continue;
      const to = renamed?.table === table && renamed.from === name ? renamed.to : null;
      next = retarget(next, before, after, table, name, to);
    }
  }
  return next;
}

/* ---- Following the nodes ---- */

export const NO_RENAMES: ReadonlyMap<string, string> = new Map();

/** What an edit renamed or merged nodes to, or what the way back undoes it to. */
export function renamesMade(
  before: GraphDoc,
  after: GraphDoc,
  way: "on" | "back",
): ReadonlyMap<string, string> {
  if (before.nodes.rows === after.nodes.rows) return NO_RENAMES;
  const renames = renamedNodes(before, after);
  if (way === "on" || renames.size === 0) return renames;
  // One that others were merged into had its name all along.
  const had = new Set(before.nodes.rows.map((row) => cellToId(row[before.nodeIdColumn])));
  const back = new Map<string, string>();
  for (const [from, to] of renames) {
    if (!back.has(to) && (renames.has(to) || !had.has(to))) back.set(to, from);
  }
  return back;
}

/**
 * The setup once the nodes that an edit renamed or merged go by their new
 * names, or on the way back by the ones they had. A filter names the nodes it
 * is drawn around, a pin the node it holds, and a run the one it goes from.
 */
export function followNodes(
  setup: Setup,
  before: GraphDoc,
  after: GraphDoc,
  way: "on" | "back",
): Setup {
  const names = (step: FilterStep) => (step.kind === "ego" ? step.centers : []);
  const origins = setup.computedRuns.flatMap((run) =>
    "distancesFrom" in run ? [run.distancesFrom] : [],
  );
  const named = [...setup.pinned, ...origins, ...setup.chain.flatMap(names)];
  if (named.length === 0) return setup;
  const renames = renamesMade(before, after, way);
  if (!named.some((id) => renames.has(id))) return setup;
  const renamed = (ids: string[]) => [...new Set(ids.map((id) => renames.get(id) ?? id))];
  const chain = setup.chain.map((step) =>
    step.kind === "ego" ? { ...step, centers: renamed(step.centers) } : step,
  );
  const computedRuns = setup.computedRuns.map((run) =>
    "distancesFrom" in run
      ? { ...run, distancesFrom: renames.get(run.distancesFrom) ?? run.distancesFrom }
      : run,
  );
  return { ...setup, chain, computedRuns, pinned: renamed(setup.pinned) };
}

/* ---- Following the cells ---- */

/** Whether a step reads a column another way. It keeps the rows in their places. */
function isReread(before: Table, after: Table, name: string): boolean {
  const [was, now] = [findColumn(before, name), findColumn(after, name)];
  if (was === undefined || now === undefined || before.rows === after.rows) return false;
  return (
    was.type !== now.type ||
    was.text?.id !== now.text?.id ||
    was.text?.dropFloat !== now.text?.dropFloat
  );
}

/**
 * What the cells of a column say in another reading of it, by what they said
 * before: 1.5 can be both 1.5 and 1.50 in the file. Null when it is read the
 * same way.
 */
function rereadCells(before: Table, after: Table, name: string): Map<string, Set<string>> | null {
  if (!isReread(before, after, name)) return null;
  const said = new Map<string, Set<string>>();
  for (let i = 0; i < Math.min(before.rows.length, after.rows.length); i++) {
    const key = cellKey(before.rows[i][name]);
    const values = said.get(key);
    if (values === undefined) said.set(key, new Set([cellKey(after.rows[i][name])]));
    else values.add(cellKey(after.rows[i][name]));
  }
  return said;
}

/**
 * The setup once columns are read another way, as an end of the edges or as
 * another type. A filter on the values of one goes on to what its cells say
 * now, and so do the styles given to them.
 */
export function followCells(setup: Setup, before: GraphDoc, after: GraphDoc): Setup {
  const cached = new Map<string, Map<string, Set<string>> | null>();
  const reread = (table: EditTarget, name: string) => {
    const key = compoundKey(table, name);
    if (!cached.has(key)) {
      cached.set(key, rereadCells(tableOf(before, table), tableOf(after, table), name));
    }
    return cached.get(key)!;
  };
  /** The same with its lists of values in the new reading. */
  const follow = <T extends object>(held: T, table: EditTarget, name: string): T => {
    const said = reread(table, name);
    if (said === null) return held;
    const next = { ...held } as Record<string, unknown>;
    for (const key of ["selected", "excluded", "values"]) {
      const list = next[key];
      if (Array.isArray(list)) {
        next[key] = [...new Set(list.flatMap((value) => [...(said.get(value) ?? [value])]))];
      }
    }
    return next as T;
  };
  const followStyles = <T>(types: TypeStyles<T>, table: EditTarget): TypeStyles<T> => {
    const said = reread(table, types.column);
    if (said === null) return types;
    const styles = Object.create(null) as Record<string, T>;
    for (const [value, style] of Object.entries(types.styles)) {
      for (const now of said.get(value) ?? [value]) styles[now] ??= style;
    }
    return { ...types, styles };
  };

  const chain = setup.chain.map((step): FilterStep => {
    if (step.kind === "column") return { ...step, op: follow(step.op, step.table, step.column) };
    if (step.kind !== "ego" || step.where === undefined) return step;
    return { ...step, where: follow(step.where, "edges", step.where.column) };
  });
  const style = { ...setup.style };
  if (style.typeStyles) style.typeStyles = followStyles(style.typeStyles, "nodes");
  if (style.edgeTypeStyles) style.edgeTypeStyles = followStyles(style.edgeTypeStyles, "edges");
  if ([...cached.values()].every((said) => said === null)) return setup;
  return { ...setup, chain, style };
}

/** A filter that a step left keeping other rows of its column's table, and how many. */
export interface ChangedFilter {
  table: EditTarget;
  column: string;
  was: number;
  now: number;
}

export const NONE_CHANGED: readonly ChangedFilter[] = [];

/**
 * The filters that keep other rows once columns are read another way. Two ids
 * can be one amount, and a filter that told them apart can't any more. One that
 * is as the step being undone had `reached` it goes back to what it was, which
 * is no news.
 */
export function filtersChanged(
  from: FilterStep[],
  to: FilterStep[],
  before: GraphDoc,
  after: GraphDoc,
  reached: FilterStep[] = [],
): readonly ChangedFilter[] {
  const changed: ChangedFilter[] = [];
  for (const step of to) {
    const had = from.find(({ id }) => id === step.id);
    if (had === undefined || !had.enabled || !step.enabled) continue;
    if (reached.some((held) => same(held, had))) continue;
    const [was, now] = [columnTest(had, before), columnTest(step, after)];
    if (was === null || now === null) continue;
    const [then, since] = [tableOf(before, was.table), tableOf(after, now.table)];
    if (was.column !== now.column || !isReread(then, since, now.column)) continue;
    const counts = [0, 0];
    let isChanged = false;
    for (let i = 0; i < Math.min(then.rows.length, since.rows.length); i++) {
      const [wasIn, isIn] = [was.test(then.rows[i]), now.test(since.rows[i])];
      if (wasIn) counts[0]++;
      if (isIn) counts[1]++;
      if (wasIn !== isIn) isChanged = true;
    }
    const { table, column } = now;
    if (isChanged) changed.push({ table, column, was: counts[0], now: counts[1] });
  }
  return changed.length === 0 ? NONE_CHANGED : changed;
}

/**
 * The rows of one table that a step keeps by one of its columns, if it does.
 * Those that a neighbourhood walks are the same where the step is inverted.
 */
function columnTest(
  step: FilterStep,
  doc: GraphDoc,
): { table: EditTarget; column: string; test: (row: Row) => boolean } | null {
  if (step.kind === "column" || step.kind === "timewindow") {
    const test = compileStep(step, doc);
    const keeps = step.invert === true ? (row: Row) => !test(row) : test;
    return { table: step.table, column: step.column, test: keeps };
  }
  if (step.kind !== "ego" || step.where === undefined) return null;
  const { column } = step.where;
  const walks = compileWhere(step.where) ?? (() => true);
  return { table: "edges", column, test: (row) => walks(cellKey(row[column])) };
}

/* ---- Off the ends ---- */

const CHANNELS = {
  nodeColor: ["none", "the node color"],
  nodeSize: ["metric:degree", "the node size"],
  nodeImage: ["none", "the node image"],
  edgeWidth: ["uniform", "the edge width"],
  edgeColor: ["uniform", "the edge color"],
} as const;

/**
 * Once the edges have other ends, the style without what goes by one of them,
 * whose values are the nodes themselves, and what that was by its column. With
 * no ends from before, whatever goes by an end now.
 */
export function styleOffEnds(
  style: GraphStyle,
  was: Mapping | null,
  { source, target }: Mapping,
): { style: GraphStyle; dropped: Map<string, string[]> } {
  const dropped = new Map<string, string[]>();
  if (source === was?.source && target === was.target) return { style, dropped };
  const next = { ...style };
  const isEnd = (column: string | null | undefined, what: string): boolean => {
    if (typeof column !== "string" || (column !== source && column !== target)) return false;
    dropped.set(column, [...(dropped.get(column) ?? []), what]);
    return true;
  };
  for (const key of Object.keys(CHANNELS) as (keyof typeof CHANNELS)[]) {
    const [fallback, what] = CHANNELS[key];
    if (isEnd(styleColumn(style[key]), what)) next[key] = fallback;
  }
  if (isEnd(style.typeStyles?.column, "the styles by node type")) next.typeStyles = undefined;
  if (isEnd(style.edgeTypeStyles?.column, "the styles by edge type")) {
    next.edgeTypeStyles = undefined;
  }
  return { style: next, dropped };
}

/* ---- Choices ---- */

const STYLE_NAMES: Partial<Record<keyof GraphStyle, string>> = {
  nodeColor: "the node colour",
  nodeSize: "the node size",
  nodeImage: "the node image",
  nodeLabel: "the node labels",
  edgeWidth: "the edge width",
  edgeColor: "the edge colour",
  arrows: "the arrows",
  spacing: "the spacing",
  palette: "the palette",
  ramp: "the colour ramp",
};

/**
 * What a change of the filters or the style is called on the undo button, and
 * which control made it: a slider says so many times over while it is dragged.
 * Null when neither has changed.
 */
export function choiceMade(before: Setup, after: Setup): { label: string; control: string } | null {
  if (!same(before.chain, after.chain)) {
    const [had, has] = [before.chain, after.chain];
    const added = has.filter(({ id }) => !had.some((step) => step.id === id));
    const removed = had.filter(({ id }) => !has.some((step) => step.id === id));
    if (removed.length > 1) return { label: "clearing the filters", control: "filters" };
    if (removed.length === 1) {
      return { label: "removing a filter", control: `removed ${removed[0].id}` };
    }
    if (added.length > 0) return { label: "adding a filter", control: `added ${added[0].id}` };
    const changed = has.filter(
      (step) =>
        !same(
          step,
          had.find(({ id }) => id === step.id),
        ),
    );
    return changed.length === 0
      ? { label: "the order of the filters", control: "order" }
      : { label: "changing a filter", control: `filter ${changed.map(({ id }) => id).join()}` };
  }
  if (!same(before.style, after.style)) {
    const keys = Object.keys({ ...before.style, ...after.style }) as (keyof GraphStyle)[];
    const changed = keys.filter((key) => !same(before.style[key], after.style[key]));
    const label = (changed.length === 1 ? STYLE_NAMES[changed[0]] : undefined) ?? "the style";
    return { label, control: `style ${changed.join()}` };
  }
  return before.showIsolated === after.showIsolated
    ? null
    : { label: "showing isolated nodes", control: "isolated" };
}

/** A setup with the filters and the style of another. */
export const withChoicesOf = (setup: Setup, { style, chain, showIsolated }: Setup): Setup => ({
  ...setup,
  style,
  chain,
  showIsolated,
});

/* ---- Going back and forth ---- */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const same = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

/**
 * Make the change from one value to another again, on a value that may have
 * changed since. Whatever has is left as it is, down to the single field.
 */
function carry<T>(now: T, from: T, to: T): T {
  if (same(from, to)) return now;
  if (same(now, from)) return to;
  if (!isRecord(now) || !isRecord(from) || !isRecord(to)) return now;
  // Some of these are keyed by a cell's value, which can be "__proto__".
  const own = (held: Record<string, unknown>, key: string) =>
    Object.hasOwn(held, key) ? held[key] : undefined;
  const out = Object.create(null) as Record<string, unknown>;
  Object.assign(out, now);
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const value = carry(own(now, key), own(from, key), own(to, key));
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
  return out as T;
}

/** The same for a list, whose items are known by `key` wherever they stand. */
function carryList<T>(now: T[], from: T[], to: T[], key: (item: T) => string): T[] {
  if (same(from, to)) return now;
  if (same(now, from)) return to;
  const was = new Map(from.map((item) => [key(item), item]));
  const will = new Map(to.map((item) => [key(item), item]));
  const out = now.flatMap((item) => {
    const before = was.get(key(item));
    if (before === undefined) return [item];
    const after = will.get(key(item));
    return after === undefined ? [] : [carry(item, before, after)];
  });
  // What the change brings in goes behind whatever it stood behind there.
  to.forEach((item, i) => {
    if (was.has(key(item)) || out.some((held) => key(held) === key(item))) return;
    const ahead = new Set(to.slice(0, i).map(key));
    out.splice(out.findLastIndex((held) => ahead.has(key(held))) + 1, 0, item);
  });
  return out;
}

/**
 * Take a setup over one step of the history, given what the step made of the
 * setup it found. Only what the step changed moves: a colour chosen before or
 * since is no part of it.
 */
export function carrySetup(now: Setup, from: Setup, to: Setup): Setup {
  if (from === to) return now;
  // Nothing but a step changes these, so there is no later choice to keep.
  const held = <K extends keyof Setup>(key: K): Setup[K] =>
    Object.is(from[key], to[key]) ? now[key] : to[key];
  return {
    style: carry(now.style, from.style, to.style),
    chain: carryList(now.chain, from.chain, to.chain, (step) => step.id),
    computedRuns: carryList(now.computedRuns, from.computedRuns, to.computedRuns, (run) =>
      JSON.stringify(run),
    ),
    paramsByLayout: carry(now.paramsByLayout, from.paramsByLayout, to.paramsByLayout),
    showIsolated: carry(now.showIsolated, from.showIsolated, to.showIsolated),
    pinned: carryList(now.pinned, from.pinned, to.pinned, (id) => id),
    dataset: held("dataset"),
    edgeTableIndex: held("edgeTableIndex"),
    nodeTableIndex: held("nodeTableIndex"),
    source: held("source"),
  };
}
