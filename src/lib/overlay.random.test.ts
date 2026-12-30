/**
 * @vitest-environment jsdom
 *
 * The overlay under work nobody planned: random edits, one after another, on
 * small tables made to be awkward (parallel edges, blank ends, ids on two rows
 * and on none). Whatever was done, updating with the same file again must
 * change nothing, and undoing it all must give back the file. Seeded, so a
 * failure names a run that can be had again.
 */
import { expect, test, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Column, GraphDoc, Row, Table } from "../types";
import { buildDoc, columnNames } from "./doc";
import {
  addColumn,
  deleteColumn,
  duplicateColumn,
  fillColumn,
  mergeNodes,
  renameColumn,
  replaceInColumn,
  retypeColumn,
  setColumnRole,
  structuralColumns,
} from "./bulk";
import { cellToId, parseCell } from "./cells";
import { addRow, deleteRows, setCell, tableOf, type EditTarget } from "./edit";
import {
  EMPTY_OVERLAY,
  mergeWithOverlay,
  overlayFromJson,
  overlayToJson,
  recordEdit,
  validOverlay,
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
function fileOf(seed: number): GraphDoc {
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
    rows: Array.from({ length: 3 + random.below(5) }, (_, i) => ({
      Id: end(),
      Team: random.pick(VALUES),
      Note: `n${i}`,
    })),
  };
  return buildDoc("file", edges, {
    mapping: { source: "Source", target: "Target", attrs: [] },
    nodes: random.below(3) > 0 ? nodes : undefined,
  });
}

/** One edit, any of the ones the data table can make. */
function randomEdit(doc: GraphDoc, random: Random): GraphDoc {
  const target: EditTarget = random.pick(["nodes", "edges"]);
  const table = tableOf(doc, target);
  const structural = structuralColumns(doc, target);
  const column = random.pick(columnNames(table));
  const plain = columnNames(table).filter((name) => !structural.has(name));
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
