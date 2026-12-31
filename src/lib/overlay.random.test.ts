/**
 * @vitest-environment jsdom
 *
 * The overlay under work nobody planned: random edits, one after another, on
 * small tables made to be awkward (parallel edges, blank ends, ids on two rows
 * and on none). Whatever was done, updating with the same file again must
 * change nothing, updating with a later one must come to the same work done on
 * that, and undoing it all must give back the file. Seeded, so a failure names
 * a run that can be had again.
 */
import { isDeepStrictEqual } from "node:util";
import { expect, test, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Column, GraphDoc, Row, Table } from "../types";
import { buildDoc, columnNames, withDirection } from "./doc";
import {
  addColumn,
  deleteColumn,
  duplicateColumn,
  fillColumn,
  renameColumn,
  renameValues,
  replaceInColumn,
  retypeColumn,
  setColumnRole,
  structuralColumns,
} from "./bulk";
import { cellToId, compoundKey, parseCell } from "./cells";
import { addRow, deleteRows, foldedInto, setCell, tableOf, type EditTarget } from "./edit";
import {
  EMPTY_OVERLAY,
  mergeWithOverlay,
  overlayFromJson,
  overlayToJson,
  recordEdit,
  validOverlay,
  type EditsOverlay,
} from "./overlay";
import { DEFAULT_METRIC_OPTIONS } from "./metrics";
import { EMPTY_SETUP, type Setup } from "./setup";
import { useDocHistory, type DocHistory } from "../useDocHistory";

function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(items: readonly T[]): T => items[below(items.length)] };
}
type Random = ReturnType<typeof randomFrom>;

const IDS = ["ab", "ba", "b", "c", "d", "e"];
const VALUES = ["red", "blue", "3", ""];

const text = (name: string): Column => ({ name, type: "text" });

/** The file, which the same seed gives again, cell for cell. */
function fileOf(seed: number, oneRowPerId = false): GraphDoc {
  const random = randomFrom(seed);
  const end = () => (random.below(12) === 0 ? null : random.pick(IDS));
  const edges: Table = {
    name: "Edges",
    columns: [text("Source"), text("Target"), text("Kind"), { name: "Weight", type: "number" }],
    rows: Array.from({ length: 4 + random.below(8) }, (_, i) => ({
      Source: end(),
      Target: end(),
      Kind: random.pick(VALUES),
      Weight: i,
    })),
  };
  const nodes: Table = {
    name: "Nodes",
    columns: [text("Id"), text("Team"), text("Note")],
    rows: Array.from({ length: 3 + random.below(oneRowPerId ? 4 : 5) }, (_, i) => ({
      Id: oneRowPerId ? IDS[i] : end(),
      Team: random.pick(VALUES),
      Note: `n${i}`,
    })),
  };
  return buildDoc("file", edges, {
    mapping: { source: "Source", target: "Target", attrs: [] },
    nodes: random.below(3) > 0 ? nodes : undefined,
  });
}

/** The same file later on: other values, wherever it had one. */
function laterFile(file: GraphDoc): GraphDoc {
  const words: Record<string, string> = { red: "green", blue: "grey", "3": "4" };
  const later = (table: Table, fixed: ReadonlySet<string>): Table => ({
    ...table,
    rows: table.rows.map((row) => {
      const next = { ...row };
      for (const [column, value] of Object.entries(row)) {
        if (fixed.has(column)) continue;
        // 0 and 1 stay, being the two numbers that also read as a yes or a no.
        if (typeof value === "number") next[column] = value > 1 ? value + 100 : value;
        else if (value !== null) next[column] = words[value as string] ?? `later ${value}`;
      }
      return next;
    }),
  });
  return {
    ...file,
    nodes: later(file.nodes, structuralColumns(file, "nodes")),
    edges: later(file.edges, structuralColumns(file, "edges")),
  };
}

/**
 * The edit that turned `before` into `after`, made to the later file with the
 * same work on it. What was typed, filled or copied there is laid on cell by
 * cell, since a cell that already held the value was not edited.
 */
function alsoOn(
  twin: GraphDoc,
  before: GraphDoc,
  after: GraphDoc,
  edit: (doc: GraphDoc) => GraphDoc,
): GraphDoc {
  const sizeOf = ({ nodes, edges }: GraphDoc) => [nodes.rows.length, edges.rows.length].join();
  const widthOf = ({ nodes, edges }: GraphDoc) => nodes.columns.length + edges.columns.length;
  const typed =
    before.nodes.columns === after.nodes.columns && before.edges.columns === after.edges.columns;
  const copied = widthOf(after) > widthOf(before);
  if (sizeOf(before) !== sizeOf(after) || !(typed || copied)) return edit(twin);
  const lay = (table: Table, was: Table, now: Table): Table => ({
    ...table,
    columns: now.columns,
    rows: table.rows.map((row, i) => {
      const next = { ...row };
      for (const { name } of now.columns) {
        const value = now.rows[i][name] ?? null;
        if (value !== (was.rows[i][name] ?? null)) next[name] = value;
      }
      return next;
    }),
  });
  return {
    ...twin,
    nodes: lay(twin.nodes, before.nodes, after.nodes),
    edges: lay(twin.edges, before.edges, after.edges),
    nodesDeclared: after.nodesDeclared,
  };
}

/** Several nodes merged into one: a rename onto one id, as the column menu does it. */
const mergeNodes = (doc: GraphDoc, ids: string[], into: string): GraphDoc =>
  renameValues(doc, "nodes", doc.nodeIdColumn, new Map(ids.map((id) => [id, into])), null);

/** One edit, any of the ones the data table can make. */
function randomEdit(doc: GraphDoc, random: Random): GraphDoc {
  const target: EditTarget = random.pick(["nodes", "edges"]);
  const table = tableOf(doc, target);
  const structural = structuralColumns(doc, target);
  // By name, since an update puts a copied column at the end.
  const names = columnNames(table).sort();
  const column = random.pick(names);
  const plain = names.filter((name) => !structural.has(name));
  const index = random.below(table.rows.length);
  const id = () => cellToId(random.pick(doc.nodes.rows)?.[doc.nodeIdColumn] ?? null) ?? "b";
  // Typed in, so read the way the column reads it.
  const type = table.columns.find((c) => c.name === column)?.type ?? "text";
  const value = () =>
    parseCell(
      type,
      structural.has(column) ? random.pick([id(), random.pick(IDS), "z"]) : random.pick(VALUES),
    );
  const scope = new Set(table.rows.filter(() => random.below(2) === 0));
  switch (random.below(14)) {
    case 0:
    case 1:
    case 2:
      return setCell(doc, target, index, column, value());
    case 3:
      return addRow(doc, target);
    case 4:
    case 5:
      return deleteRows(doc, target, [index]);
    case 6:
      return mergeNodes(doc, [id(), id()], id());
    case 7:
      // Turns "ab" into "ba" and back at once, and can do so to part of a table.
      return replaceInColumn(doc, target, column, random.below(2) === 0 ? null : scope, (cell) =>
        cell.replace(/^(.)(.)$/, "$2$1"),
      );
    case 8:
      return structural.has(column)
        ? doc
        : fillColumn(doc, target, column, value(), random.below(2) === 0, scope);
    case 9:
      return addColumn(doc, target, random.pick(["Extra", "Team", "Kind"]));
    case 10:
      return renameColumn(doc, target, column, random.pick(["Other", "Load", "Kind", "Id"]));
    case 11:
      return plain.length > 0 ? deleteColumn(doc, target, random.pick(plain)) : doc;
    case 12:
      return random.below(2) === 0
        ? duplicateColumn(doc, target, column)
        : setColumnRole(doc, target, column, random.pick(["color", "url", undefined]));
    default:
      return plain.length > 0
        ? retypeColumn(doc, target, random.pick(plain), random.pick(["text", "number", "bool"]))
        : doc;
  }
}

/**
 * What the tables say, whatever order the columns are in, and the node rows
 * too where `anyOrder` is set: a merge that takes one of two rows sharing an id
 * puts the survivor in its place, and the update in the other's.
 */
function tablesOf(doc: GraphDoc, anyOrder: boolean) {
  const say = (table: Table) => {
    const columns = [...table.columns].sort((a, b) => (a.name < b.name ? -1 : 1));
    return {
      columns: columns.map((c) => `${c.name} ${c.type} ${c.role ?? ""}`),
      rows: table.rows.map((row: Row) =>
        columns.map((c) => JSON.stringify(row[c.name] ?? null)).join(" "),
      ),
    };
  };
  const nodes = say(doc.nodes);
  if (anyOrder) nodes.rows.sort();
  return { nodes, edges: say(doc.edges) };
}

test("updating with the same file changes nothing, whatever was edited", () => {
  for (let seed = 1; seed <= 400; seed++) {
    const random = randomFrom(seed * 7919);
    let doc = fileOf(seed);
    const listed = doc.nodesDeclared;
    let overlay = EMPTY_OVERLAY;
    for (let step = 0; step < 12; step++) {
      const next = randomEdit(doc, random);
      if (next !== doc) overlay = recordEdit(overlay, doc, next);
      doc = next;
      // Some of the way through, a save and reopen, and an update.
      if (random.below(6) === 0) {
        const saved = validOverlay(JSON.parse(JSON.stringify(overlayToJson(overlay, doc))));
        overlay = saved === null ? EMPTY_OVERLAY : overlayFromJson(saved, doc);
      }
      const updated = mergeWithOverlay(doc, overlay, fileOf(seed));
      expect(tablesOf(updated.doc, listed), `seed ${seed}, step ${step}`).toEqual(
        tablesOf(doc, listed),
      );
      if (random.below(6) === 0) ({ doc, overlay } = updated);
    }
  }
});

/** The file as an undirected graph, with the rows of some pairs turned round. */
function undirectedFile(seed: number, turned: (pair: string) => boolean): GraphDoc {
  const file = fileOf(seed);
  const rows = file.edges.rows.map((row) => {
    const ends = [row.Source, row.Target].sort((a, b) => (String(a) < String(b) ? -1 : 1));
    if (turned(ends.join())) ends.reverse();
    return { ...row, Source: ends[0], Target: ends[1] };
  });
  return withDirection({ ...file, edges: { ...file.edges, rows } }, true);
}

test("an undirected graph takes its file with rows turned round for the same one", () => {
  for (let seed = 1; seed <= 400; seed++) {
    const random = randomFrom(seed * 7919);
    let doc = undirectedFile(seed, () => false);
    let overlay = EMPTY_OVERLAY;
    // Which end is which is all that can differ.
    const said = ({ mapping, ...rest }: GraphDoc) => {
      const rows = rest.edges.rows.map((row) => {
        const ends = [mapping.source, mapping.target].map((end) => String(row[end] ?? ""));
        const [Source, Target] = ends.sort();
        return { ...row, [mapping.source]: Source, [mapping.target]: Target };
      });
      return tablesOf({ mapping, ...rest, edges: { ...rest.edges, rows } }, false).edges;
    };
    for (let step = 0; step < 12; step++) {
      const next = randomEdit(doc, random);
      if (next !== doc) overlay = recordEdit(overlay, doc, next);
      doc = next;
      if (random.below(6) === 0) {
        const saved = validOverlay(JSON.parse(JSON.stringify(overlayToJson(overlay, doc))));
        overlay = saved === null ? EMPTY_OVERLAY : overlayFromJson(saved, doc);
      }
      const other = randomFrom(seed + step * 104729);
      const ways = new Map<string, boolean>();
      const updated = mergeWithOverlay(
        doc,
        overlay,
        undirectedFile(seed, (pair) => {
          if (!ways.has(pair)) ways.set(pair, other.below(2) === 0);
          return ways.get(pair) as boolean;
        }),
      );
      expect(said(updated.doc), `seed ${seed}, step ${step}`).toEqual(said(doc));
      if (random.below(6) === 0) ({ doc, overlay } = updated);
    }
  }
});

/** Whether the edit merged a node into one where either has cells typed in. */
function mergedOverEdits(overlay: EditsOverlay, after: GraphDoc): boolean {
  const into = foldedInto(after.nodes.rows);
  if (into === undefined || overlay.rowKeys === null) return false;
  const edited = (key: string) =>
    [...overlay.dirtyCells].some((cell) => cell.startsWith(compoundKey(key, "")));
  const met = new Map<number, number>();
  for (const row of into) met.set(row, (met.get(row) ?? 0) + 1);
  return overlay.rowKeys.nodes.some((key, i) => (met.get(into[i]) ?? 0) > 1 && edited(key));
}

test("cells nobody edited follow a later file, whatever else was edited", () => {
  let updates = 0;
  for (let seed = 1; seed <= 400; seed++) {
    let doc = fileOf(seed, true);
    const listed = doc.nodesDeclared;
    let overlay = EMPTY_OVERLAY;
    let [file, other] = [doc, laterFile(doc)];
    // The other file with the same work done on it, which an update should give.
    let twin = other;
    for (let step = 0; step < 12; step++) {
      const random = () => randomFrom(seed * 7919 + step * 104729);
      const next = randomEdit(doc, random());
      // Which of an edited cell and the file's own a merge takes can turn on
      // values that only one of the files has, and then the edit is kept.
      if (next === doc || mergedOverEdits(overlay, next)) continue;
      twin = alsoOn(twin, doc, next, (onto) => randomEdit(onto, random()));
      overlay = recordEdit(overlay, doc, next);
      doc = next;
      const then = randomFrom(seed * 31 + step * 7919);
      if (then.below(6) === 0) {
        const saved = validOverlay(JSON.parse(JSON.stringify(overlayToJson(overlay, doc))));
        overlay = saved === null ? EMPTY_OVERLAY : overlayFromJson(saved, doc);
      }
      const updated = mergeWithOverlay(doc, overlay, other);
      updates++;
      expect(tablesOf(updated.doc, listed), `seed ${seed}, step ${step}`).toEqual(
        tablesOf(twin, listed),
      );
      // Go on from the update, unless it put a row in another place, which
      // makes it another row to the edits that follow.
      const inPlace = isDeepStrictEqual(tablesOf(updated.doc, false), tablesOf(twin, false));
      if (then.below(6) === 0 && inPlace) {
        [file, other] = [other, file];
        twin = doc;
        ({ doc, overlay } = updated);
      }
    }
  }
  expect(updates).toBeGreaterThan(3000);
});

test("undoing everything gives back the file, and redoing it the work", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let history!: DocHistory;
  function Probe() {
    history = useDocHistory();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe)));

  // A setup that names most of the columns, for the edits to move about.
  const chain = (["Kind", "Weight", "Source"] as const).map((column) => ({
    id: column,
    enabled: true,
    kind: "column" as const,
    table: "edges" as const,
    column,
    op: { kind: "values" as const, excluded: ["red"] },
  }));
  const setupOver = (team: string): Setup => ({
    ...EMPTY_SETUP,
    chain,
    style: { ...EMPTY_SETUP.style, nodeColor: `column:${team}`, edgeWidth: "column:Weight" },
    computedRuns: [
      { metrics: ["pagerank"], options: { ...DEFAULT_METRIC_OPTIONS, weightColumn: "Weight" } },
    ],
    paramsByLayout: { forceatlas2: { weightColumn: "Weight" }, circlepack: { groupBy: team } },
  });

  for (let seed = 1; seed <= 40; seed++) {
    const random = randomFrom(seed * 104729);
    const file = fileOf(seed);
    act(() => {
      history.reset(file);
      history.changeSetup(() => setupOver(file.nodesDeclared ? "Team" : "Id"));
    });
    const at = () => ({ doc: history.doc, overlay: history.overlay, setup: history.setup });
    const passed = [at()];
    for (let step = 0; step < 12; step++) {
      act(() => {
        if (random.below(6) === 0) {
          const { doc, overlay } = mergeWithOverlay(
            history.doc ?? file,
            history.overlay,
            fileOf(seed),
          );
          history.edit("an update", () => doc, { overlay });
        } else history.edit("an edit", (doc) => randomEdit(doc, random));
      });
      if (history.doc !== passed[passed.length - 1].doc) passed.push(at());
    }
    for (let i = passed.length - 2; i >= 0; i--) {
      act(() => history.undo());
      expect(at()).toEqual(passed[i]);
    }
    expect(history.undoLabel).toBeNull();
    expect(history.doc).toEqual(fileOf(seed));
    for (let i = 1; i < passed.length; i++) act(() => history.redo());
    expect(at()).toEqual(passed[passed.length - 1]);
  }
  act(() => root.unmount());
});
