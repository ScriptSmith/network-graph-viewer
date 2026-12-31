import type { Dataset, GraphDoc, GraphStyle, Table, TypeStyles } from "../types";
import { DEFAULT_STYLE } from "../types";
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
import { retargetChain, type FilterStep } from "./filter";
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

/**
 * What the cells of a column say in another reading of it, by what they said
 * before: 1.5 can be both 1.5 and 1.50 in the file. Null when it is read the
 * same way. A step that reads a column again keeps its rows in their places.
 */
function rereadCells(before: Table, after: Table, name: string): Map<string, Set<string>> | null {
  const [was, now] = [findColumn(before, name), findColumn(after, name)];
  if (was === undefined || now === undefined || before.rows === after.rows) return null;
  const isSame =
    was.type === now.type &&
    was.text?.id === now.text?.id &&
    was.text?.dropFloat === now.text?.dropFloat;
  if (isSame) return null;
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
