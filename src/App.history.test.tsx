/**
 * @vitest-environment jsdom
 *
 * What undo and "Update data" have to get right across the whole app rather
 * than in the tables alone. The panels are stood in for by the props they are
 * given, so each test does what a click would and reads what they would show.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { act, type ComponentProps, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "./App";
import type { GraphCanvas } from "./components/GraphCanvas";
import type { Sidebar } from "./components/Sidebar";
import type { StatsPanel } from "./components/StatsPanel";
import type { DetachedSourceCard, SourceCard } from "./components/SourceCard";
import type { TableDrawer } from "./components/TableDrawer";
import type { FilterStep } from "./lib/filter";
import { exportAs, type ExportInput } from "./lib/io";
import { writeWorkspace, type WorkspaceInput } from "./lib/io/ngv";
import {
  addColumn,
  duplicateColumn,
  fillColumn,
  renameValues,
  deleteColumn,
  reorderColumns,
  retypeColumn,
  setColumnRole,
} from "./lib/bulk";
import { addRow } from "./lib/edit";
import { methodSentences } from "./lib/methods";
import { DEFAULT_METRIC_OPTIONS, type ComputedRecipe, type MetricOptions } from "./lib/metrics";
import { computeMetrics, runScriptInWorker } from "./lib/metrics/runner";
import type { ScriptGraph } from "./lib/script/payload";
import { SAMPLES, type SampleNetwork } from "./samples";
import { DEFAULT_STYLE, type ColumnFilter, type GraphDoc } from "./types";

const panels = vi.hoisted(() => ({
  sidebar: null as unknown,
  table: null as unknown,
  stats: null as unknown,
  canvas: null as unknown,
}));

/** What the source waits for before it reads anything. */
const engine = vi.hoisted(() => ({ ready: Promise.resolve(), whole: null as File | null }));

vi.mock("./components/Sidebar", () => ({
  Sidebar: (props: unknown) => {
    panels.sidebar = props;
    return null;
  },
}));
vi.mock("./components/TableDrawer", () => ({
  TableDrawer: (props: unknown) => {
    panels.table = props;
    return null;
  },
}));
vi.mock("./components/StatsPanel", () => ({
  StatsPanel: (props: unknown) => {
    panels.stats = props;
    return null;
  },
}));
vi.mock("./lib/metrics/runner", { spy: true });
vi.mock("./components/GraphCanvas", () => ({
  GraphCanvas: (props: object) => {
    panels.canvas = props;
    return null;
  },
}));

/** A file behind a URL, opened as a source: ana to ben to cat to dan. */
vi.mock("#duckdb", async () => {
  const { nativeSource } = await import("./lib/source/native");
  const text = (name: string) => ({ name, type: "text" as const });
  const edges = {
    name: "Edges",
    columns: [text("Person"), text("Friend"), text("Since")],
    rows: [
      { Person: "ana", Friend: "ben", Since: "2001" },
      { Person: "ben", Friend: "cat", Since: "2002" },
      { Person: "cat", Friend: "dan", Since: "2003" },
    ],
  };
  const source = nativeSource({ fileName: "far.csv", tables: [edges] });
  const materialize: typeof source.materialize = async (selection) => {
    await engine.ready;
    return source.materialize(selection);
  };
  const schema: typeof source.schema = async () => {
    await engine.ready;
    return source.schema();
  };
  const whole = async () => engine.whole;
  return { duckdbSource: () => ({ ...source, whole, schema, materialize }) };
});

const sidebar = () => panels.sidebar as ComponentProps<typeof Sidebar>;
const stats = () => panels.stats as ComponentProps<typeof StatsPanel>;
const table = () => panels.table as ComponentProps<typeof TableDrawer>;
const canvas = () => panels.canvas as ComponentProps<typeof GraphCanvas>;

beforeAll(() => {
  // Most of what happens here waits for something, and React wants telling that
  // the updates which follow are a test's.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia ??= ((query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
});

let root: Root | null = null;
let host: HTMLElement;

beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<App />);
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

const csv = (rows: string[], header = "Person,Club,Weight,Kind") =>
  new File([[header, ...rows].join("\n")], "clubs.csv", { type: "text/csv" });

const CLUBS = ["ana,chess,1,a", "ben,chess,2,b", "ben,rugby,3,a", "cat,rugby,4,b"];

/** One thing done to the app, as a click would do it. */
const go = (what: () => unknown) => act(async () => void (await what()));

/** What takes a while, seen through until it shows. */
const until = (shown: () => boolean) =>
  vi.waitFor(async () => {
    await go(() => new Promise((done) => setTimeout(done, 1)));
    expect(shown()).toBe(true);
  });

/** Until a question is on the screen, which nobody can answer before. */
const seen = () =>
  go(() => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done))));

/** Hand the app new rows, and wait until they land or are refused. */
async function give(what: () => unknown) {
  await go(() => host.querySelector<HTMLElement>("[aria-label='Dismiss error']")?.click());
  const before = sidebar().doc;
  await go(what);
  await until(() => sidebar().doc !== before || message() !== null);
}

const open = (rows = CLUBS) => give(() => sidebar().onFile(csv(rows)));
const update = (rows = CLUBS) => give(() => sidebar().onUpdateFile(csv(rows)));
const undo = () => go(() => table().onUndo());
const redo = () => go(() => table().onRedo());

const card = () => (sidebar().sourcePanel as ReactElement<ComponentProps<typeof SourceCard>>).props;

/** The first of the URL's three edges on screen, with the rest a step away. */
async function openSource() {
  await open();
  await go(() => sidebar().onOpenUrl("https://example.org/far.csv"));
  await until(() => sidebar().sourcePanel !== null);
  await go(() => card().onSelectionChange({ ...card().selection, seeds: ["ana"], depth: 1 }));
  await give(() => card().onLoad());
  expect(rows()).toHaveLength(1);
}

const links = () => sidebar().graph?.links.length;
const message = () => host.querySelector(".toast.error span")?.textContent ?? null;
/** What the app has to say, besides offering the last graph back. */
const told = () =>
  [...host.querySelectorAll(".toast:not(.error) span")]
    .map((el) => el.textContent)
    .find((text) => !text?.startsWith("Closed ")) ?? null;
const rows = () => sidebar().doc?.edges.rows;

/** The workspace saved from here, as a file to open. */
const saved = () => writeWorkspace(sidebar().exportInput() as WorkspaceInput);
const reopen = (text: string) =>
  give(() => sidebar().onFile(new File([text], "clubs.ngv.json", { type: "application/json" })));

const reopenButton = () =>
  [...host.querySelectorAll<HTMLButtonElement>(".toast-action")].find(
    (el) => el.textContent === "Reopen",
  );

describe("a graph that another one takes the place of", () => {
  const other = () => give(() => sidebar().onFile(csv(["eve,golf,1,a"])));
  const leaving = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  test("goes without a word when nothing was done in it", async () => {
    await open();
    expect(leaving()).toBe(false);
    await other();
    expect(reopenButton()).toBeUndefined();
  });

  test("can be had back with the work that was in it", async () => {
    await open();
    await go(() => table().onEditCell("edges", 0, "Weight", 9));
    await filter({ id: "d", enabled: true, kind: "degree", mode: "all", min: 2, max: null });
    const was = { rows: rows(), links: links(), chain: sidebar().chain };
    expect(leaving()).toBe(true);

    await other();
    expect(rows()).toHaveLength(1);
    await go(() => reopenButton()!.click());
    expect({ rows: rows(), links: links(), chain: sidebar().chain }).toEqual(was);
    expect(reopenButton()).toBeUndefined();
    // It is no more saved than it was.
    expect(leaving()).toBe(true);
    await update();
    expect(told()).toContain("your 1 edit kept");
  });

  test("comes back after the stage is cleared, and by the key for undo", async () => {
    await open();
    await go(() => table().onEditCell("edges", 0, "Weight", 9));
    const edited = rows();
    await go(() => sidebar().onClear());
    expect(sidebar().doc).toBeNull();
    await go(() => reopenButton()!.click());
    expect(rows()).toBe(edited);

    const press = () =>
      go(() =>
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
        ),
      );
    await other();
    await press();
    expect(rows()).toBe(edited);
    // Once there is work in the new one, the key is for that.
    await other();
    await go(() => table().onEditCell("edges", 0, "Weight", 2));
    await press();
    expect(rows()?.[0].Weight).toBe(1);
  });

  test("is not kept once it was saved", async () => {
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL() {} }),
    );
    await open();
    await go(() => table().onEditCell("edges", 0, "Weight", 9));
    await go(() => sidebar().onExportData("workspace"));
    expect(leaving()).toBe(false);
    await other();
    expect(reopenButton()).toBeUndefined();
  });
});

test("new rows are refused under a projection until it is undone", async () => {
  await open();
  await go(() => sidebar().onProject("source"));
  expect(links()).toBe(2);
  const projected = rows();

  await update();
  expect(message()).toContain("Undo the projection first");
  expect(rows()).toBe(projected);

  // Work on top of the projection makes it no less of one.
  await go(() => table().onEditCell("edges", 0, "Shared count", 9));
  const edited = rows();
  await update();
  expect(rows()).toBe(edited);

  await undo();
  await undo();
  await update([...CLUBS, "dan,rugby,5,a"]);
  expect(rows()).toHaveLength(5);

  await undo();
  await go(() => sidebar().onProject("source"));
  await undo();
  await redo();
  const again = rows();
  await update();
  expect(rows()).toBe(again);
});

test("a reopened projection is still one, and is not said to be undoable", async () => {
  await open();
  await go(() => sidebar().onProject("source"));
  await reopen(saved());
  const projected = rows();
  expect(projected).toHaveLength(2);

  await update();
  expect(rows()).toBe(projected);
  expect(message()).toContain("Open the file again instead");

  await go(() => table().onEditCell("edges", 0, "Shared count", 9));
  await update();
  expect(message()).toContain("Open the file again instead");
});

test("a source brings no more rows under a projection either", async () => {
  await openSource();
  await give(() => stats().onExpandFrom("ben"));
  expect(rows()).toHaveLength(2);

  await go(() => sidebar().onProject("target"));
  const projected = rows();
  await give(() => stats().onExpandFrom("cat"));
  expect(message()).toContain("Undo the projection first");
  await give(() => card().onLoad());
  expect(message()).toContain("Undo the projection first");
  expect(rows()).toBe(projected);
  // The card still says what was last brought in.
  expect(card().selection.seeds).toEqual(["ana", "ben"]);

  await undo();
  await give(() => stats().onExpandFrom("cat"));
  expect(rows()).toHaveLength(3);
});

/* ---- What an undo brings back besides the tables ---- */

const colour = (nodeColor: string) => go(() => sidebar().onStyleChange({ nodeColor }));
const only = (column: string, value: string): FilterStep => ({
  id: column,
  enabled: true,
  kind: "column",
  table: "edges",
  column,
  op: { kind: "values", selected: [value] },
});
const filter = (...steps: FilterStep[]) => go(() => sidebar().onChainChange(steps));
const filtered = () =>
  sidebar().chain.map((step) => (step.kind === "column" ? step.column : step.kind));

test("undoing a column rename takes the filter and the colour back with it", async () => {
  await open();
  await colour("column:Kind");
  await filter(only("Kind", "a"));
  expect(links()).toBe(2);

  await go(() => table().onRenameColumn("edges", "Kind", "Sort"));
  expect([sidebar().style.nodeColor, ...filtered()]).toEqual(["column:Sort", "Sort"]);
  await undo();
  expect([sidebar().style.nodeColor, ...filtered()]).toEqual(["column:Kind", "Kind"]);
  expect(links()).toBe(2);
  await redo();
  expect([sidebar().style.nodeColor, ...filtered()]).toEqual(["column:Sort", "Sort"]);
  expect(links()).toBe(2);
});

test("undoing a deleted column brings back what named it, once later choices are undone", async () => {
  await open();
  await colour("column:Kind");
  await filter(only("Club", "rugby"), only("Kind", "a"));
  await go(() => table().onDeleteColumn("edges", "Kind"));
  expect([sidebar().style.nodeColor, ...filtered()]).toEqual(["none", "Club"]);

  await go(() => sidebar().onStyleChange({ nodeSize: "metric:in", edgeColor: "column:Weight" }));
  await filter(only("Club", "rugby"), only("Person", "ben"));
  await undo();
  expect(filtered()).toEqual(["Club"]);
  await undo();
  expect(sidebar().style).toMatchObject({ nodeColor: "none", edgeColor: "uniform" });
  await undo();
  expect(sidebar().style).toMatchObject({ nodeColor: "column:Kind", edgeColor: "uniform" });
  expect(filtered()).toEqual(["Club", "Kind"]);
});

/** Give the node another name, or merge it into the one that has it. */
function rename(from: string, to: string) {
  const at = sidebar().doc?.nodes.rows.findIndex((row) => row.Id === from) as number;
  return go(() => table().onEditCell("nodes", at, "Id", to));
}

test("a filter around a node follows it to its new name, and back", async () => {
  await open();
  const around = (...centers: string[]): FilterStep => ({
    id: centers.join(),
    enabled: true,
    kind: "ego",
    centers,
    depth: 1,
    direction: "any",
  });
  const centres = () =>
    sidebar().chain.flatMap((step) => (step.kind === "ego" ? step.centers : []));
  await filter(around("ana"));
  expect(links()).toBe(1);

  await rename("ana", "anna");
  expect(centres()).toEqual(["anna"]);
  expect(links()).toBe(1);
  await undo();
  expect(centres()).toEqual(["ana"]);
  await redo();
  expect(centres()).toEqual(["anna"]);

  await filter(around("anna", "chess"));
  await undo();
  expect(centres()).toEqual(["anna"]);
  await undo();
  expect(centres()).toEqual(["ana"]);

  // Merged, and apart again.
  await filter(around("ana", "ben"));
  await rename("ana", "ben");
  expect(centres()).toEqual(["ben"]);
  await undo();
  expect(centres()).toEqual(["ana", "ben"]);

  // An update brings other rows, whose places say nothing about names.
  await update(["zoe,chess,1,a", ...CLUBS]);
  expect(centres()).toEqual(["ana", "ben"]);
  await undo();
  expect(centres()).toEqual(["ana", "ben"]);
});

test("a renamed node stays selected, and so does an edge of it, both ways", async () => {
  await open();
  const selected = () => stats().selection;
  await go(() => stats().onSelectNode("ben"));
  await rename("ben", "Benedict");
  expect(selected()).toEqual({ kind: "node", id: "Benedict" });
  await undo();
  expect(selected()).toEqual({ kind: "node", id: "ben" });
  await redo();
  expect(selected()).toEqual({ kind: "node", id: "Benedict" });

  // Names that change places in one step.
  await go(() => canvas().onSelect({ kind: "edge", source: "Benedict", target: "rugby" }));
  const swap = new Map([
    ["Benedict", "rugby"],
    ["rugby", "Benedict"],
  ]);
  await go(() =>
    table().onBulkEdit("swapping two", (doc) => renameValues(doc, "nodes", "Id", swap, null)),
  );
  expect(selected()).toEqual({ kind: "edge", source: "rugby", target: "Benedict" });
  await undo();
  expect(selected()).toEqual({ kind: "edge", source: "Benedict", target: "rugby" });

  // Merged into another, which is the one that is left.
  await go(() => stats().onSelectNode("ana"));
  await rename("ana", "cat");
  expect(selected()).toEqual({ kind: "node", id: "cat" });

  // An update brings other rows, and is no rename.
  await go(() => stats().onSelectNode("cat"));
  await update();
  expect(selected()).toBeNull();
});

test("a traced path stays lit through a rename, and an edit that leaves the links alone", async () => {
  await open([...CLUBS, "ana,rugby,5,a"]);
  const trace = async () => {
    await go(() => stats().onPathFrom("ana"));
    await go(() => stats().onSelectNode("cat"));
  };
  const lit = () => canvas().highlightPath && [...canvas().highlightPath!.nodes];
  await trace();
  expect(lit()).toEqual(["ana", "rugby", "cat"]);

  await go(() => table().onEditCell("edges", 0, "Weight", 9));
  expect(lit()).toEqual(["ana", "rugby", "cat"]);
  await rename("ana", "Anna");
  expect(lit()).toEqual(["Anna", "rugby", "cat"]);
  expect(stats().pathResult).toMatchObject({ from: "Anna", to: "cat", count: 1 });
  await undo();
  expect(lit()).toEqual(["ana", "rugby", "cat"]);

  // An answer about links that are no longer there goes with them.
  await rename("rugby", "chess");
  expect([stats().pathResult, lit()]).toEqual([null, null]);
  await trace();
  await filter(only("Kind", "a"));
  expect([stats().pathResult, lit()]).toEqual([null, null]);
});

test("the end a path is being traced from can be renamed before the other is picked", async () => {
  await open();
  await go(() => stats().onPathFrom("ana"));
  await rename("ana", "Anna");
  await go(() => stats().onSelectNode("chess"));
  expect(stats().pathResult?.routes).toEqual([["Anna", "chess"]]);
});

test("undoing a projection brings back the filters and the edge width", async () => {
  await open();
  await go(() => sidebar().onStyleChange({ edgeWidth: "column:Weight" }));
  await filter(only("Kind", "a"));
  await go(() => sidebar().onProject("source"));
  expect(sidebar().style.edgeWidth).toBe("column:Shared count");
  expect(filtered()).toEqual([]);

  await undo();
  expect(sidebar().style.edgeWidth).toBe("column:Weight");
  expect(filtered()).toEqual(["Kind"]);
  expect(links()).toBe(2);
});

test("a colour, a filter and a cell are undone in turn, and a layout setting stays", async () => {
  await open();
  await go(() => table().onEditCell("edges", 0, "Weight", 9));
  await colour("column:Kind");
  await filter(only("Club", "rugby"));
  await go(() => sidebar().onLayoutParamChange("linkDistance", 90));
  expect(table().undoLabel).toBe("adding a filter");
  await undo();
  expect(filtered()).toEqual([]);
  expect(table().undoLabel).toBe("the node colour");
  await undo();
  expect(sidebar().style.nodeColor).toBe("none");
  expect(rows()?.[0].Weight).toBe(9);
  await undo();
  expect(rows()?.[0].Weight).toBe(1);
  expect(sidebar().layoutParams).toMatchObject({ linkDistance: 90 });
  await redo();
  await redo();
  await redo();
  expect([rows()?.[0].Weight, sidebar().style.nodeColor, ...filtered()]).toEqual([
    9,
    "column:Kind",
    "Club",
  ]);
});

const compute = (weightColumn: string | null = null) =>
  go(() => sidebar().onCompute(["pagerank"], { ...DEFAULT_METRIC_OPTIONS, weightColumn }));
const nodeColumns = () => sidebar().doc?.nodes.columns.map((c) => c.name);
const runs = () => (sidebar().exportInput() as WorkspaceInput).computed;

test("undoing a metrics run takes it off the record", async () => {
  await open();
  await compute();
  const name = nodeColumns()?.at(-1) as string;
  await colour(`column:${name}`);
  await undo();
  await undo();
  expect(runs()).toEqual([]);
  expect(sidebar().style.nodeColor).toBe("none");

  await redo();
  expect(runs()).toHaveLength(1);
  await redo();
  expect(sidebar().style.nodeColor).toBe(`column:${name}`);

  await undo();
  await undo();
  await update();
  expect(nodeColumns()).not.toContain(name);
});

test("a measure's column stays deleted, or under its new name, through an update", async () => {
  await open();
  const imported = nodeColumns() as string[];
  await go(() => sidebar().onCompute(["degree", "pagerank"], DEFAULT_METRIC_OPTIONS));
  await go(() => table().onRenameColumn("nodes", "PageRank", "Clout"));
  await go(() => table().onDeleteColumn("nodes", "Degree"));
  const kept = [...imported, "In-degree", "Out-degree", "Clout"];
  await update([...CLUBS, "dan,rugby,5,a"]);
  expect(nodeColumns()).toEqual(kept);
  const clout = () => sidebar().doc?.nodes.rows.map((row) => typeof row.Clout);
  expect(new Set(clout())).toEqual(new Set(["number"]));

  await reopen(saved());
  expect(runs()?.[0].renamed).toEqual({ PageRank: "Clout", Degree: null });

  // With all of its columns gone there is nothing left to run again.
  for (const name of kept.slice(imported.length)) {
    await go(() => table().onDeleteColumn("nodes", name));
  }
  expect(runs()).toEqual([]);
  await undo();
  expect(runs()?.[0]).toMatchObject({ metrics: ["degree", "pagerank"] });
});

test("undoing the rename of a measure's column gives an update its old name", async () => {
  await open();
  await compute();
  const before = runs();
  await go(() => table().onRenameColumn("nodes", "PageRank", "Clout"));
  await undo();
  expect(runs()).toEqual(before);
  await update();
  expect(nodeColumns()).toContain("PageRank");
  expect(nodeColumns()).not.toContain("Clout");
});

test("a saved run and a layout follow the weight they use to its new name", async () => {
  await open();
  await compute("Weight");
  await go(() => sidebar().onLayoutChange("forceatlas2"));
  await go(() => sidebar().onLayoutParamChange("weightColumn", "Weight"));
  const strengths = () => sidebar().doc?.nodes.rows.map((row) => Object.values(row).at(-1));
  const weighted = strengths();
  const weight = () => {
    const [run] = runs() as ComputedRecipe[];
    return [run.options.weightColumn, sidebar().layoutParams.weightColumn];
  };

  await go(() => table().onRenameColumn("edges", "Weight", "Load"));
  expect(weight()).toEqual(["Load", "Load"]);
  await update();
  expect(strengths()).toEqual(weighted);

  await go(() => table().onDeleteColumn("edges", "Load"));
  expect(weight()).toEqual([null, ""]);
  await undo();
  await undo();
  await undo();
  expect(weight()).toEqual(["Weight", "Weight"]);
});

test("paths count steps again when an update has no column for their length", async () => {
  const measures = ["betweenness", "closeness", "holes"];
  const byWeight = { ...DEFAULT_METRIC_OPTIONS, weightColumn: "Weight" };
  const names = ["Betweenness", "Closeness", "Harmonic closeness", "Constraint"];
  const values = () => sidebar().doc?.nodes.rows.map((row) => names.map((name) => row[name]));
  // Joined both ways round, ana and ben are closer than one step if both count.
  const pairs = ["ana,ben,1", "ben,ana,1", "ben,cat,1", "ana,dan,1", "dan,cat,1"];
  const bare = csv(
    pairs.map((row) => row.slice(0, -2)),
    "Person,Friend",
  );
  await give(() => sidebar().onFile(bare));
  await go(() => sidebar().onCompute(measures, DEFAULT_METRIC_OPTIONS));
  const steps = values();

  for (const weightMeans of ["closer", "further"] as const) {
    await give(() => sidebar().onFile(csv(pairs, "Person,Friend,Weight")));
    await go(() => sidebar().onCompute(measures, { ...byWeight, weightMeans }));
    await give(() => sidebar().onUpdateFile(bare));
    expect(values()).toEqual(steps);
  }
});

test("the same run made again after reopening is still one run", async () => {
  const byLength = { ...DEFAULT_METRIC_OPTIONS, weightColumn: "Weight", weightMeans: "further" };
  // In the order they can be chosen in, either of the two extras comes first.
  const orders = [
    { ...byLength, louvainStability: true },
    { ...DEFAULT_METRIC_OPTIONS, louvainStability: true, ...byLength },
    byLength,
  ] as MetricOptions[];
  for (const options of orders) {
    const again = () => go(() => sidebar().onCompute(["closeness", "louvain"], options));
    await open();
    await again();
    const before = runs();
    expect(before).toHaveLength(1);
    await reopen(saved());
    await again();
    expect(runs()).toEqual(before);
  }
});

test("undoing an update goes back to the file before it", async () => {
  await open();
  await update([...CLUBS, "dan,rugby,5,a"]);
  expect(sidebar().dataset?.tables[0].rows).toHaveLength(5);
  await undo();
  expect(sidebar().dataset?.tables[0].rows).toHaveLength(4);
  await redo();
  expect(sidebar().dataset?.tables[0].rows).toHaveLength(5);
});

describe("a reopened graph is updated the way it was before it was saved", () => {
  type Records = Record<string, string | number>[];
  const workbook = (tables: Record<string, Records>) =>
    new File([JSON.stringify(tables)], "clubs.json", { type: "application/json" });
  const TIES: Records = [
    { from: "ana", to: "ben" },
    { from: "ben", to: "cat" },
  ];
  const PEOPLE: Records = [
    { name: "ana", team: "red" },
    { name: "ben", team: "red" },
    { name: "dan", team: "blue" },
  ];
  const teams = () =>
    Object.fromEntries((sidebar().doc?.nodes.rows ?? []).map((row) => [row.name, row.team]));

  test("its node sheet is found by name, wherever it is in the file", async () => {
    await give(() => sidebar().onFile(workbook({ ties: TIES, people: PEOPLE })));
    await go(() => sidebar().onTableChange(0, 1));
    await go(() => table().onEditCell("nodes", 0, "team", "green"));
    await reopen(saved());
    expect(teams()).toEqual({ ana: "green", ben: "red", dan: "blue", cat: null });

    const people = [
      ...PEOPLE.map((row) => ({ ...row, team: "grey" })),
      { name: "eve", team: "grey" },
    ];
    await give(() => sidebar().onUpdateFile(workbook({ notes: TIES, people, ties: TIES })));
    expect(teams()).toEqual({ ana: "green", ben: "grey", dan: "grey", eve: "grey", cat: null });
    expect(told()).not.toContain("No sheet");
    expect([sidebar().edgeTableIndex, sidebar().nodeTableIndex]).toEqual([2, 1]);

    // And said to be missing where there is none.
    await undo();
    await give(() => sidebar().onUpdateFile(csv(["ana,ben"], "from,to")));
    expect(told()).toContain('No sheet named "people" in this file');
  });

  test("its edge sheet, if renamed, is the first with the two ends in it", async () => {
    await give(() => sidebar().onFile(workbook({ ties: TIES, people: PEOPLE })));
    await rename("ana", "anna");
    const notes: Records = [{ note: "Taken in May", by: "eve" }];
    const more = [...TIES, { from: "cat", to: "dan" }];
    await give(() => sidebar().onUpdateFile(workbook({ notes, "ties 2": more })));
    expect(rows()).toMatchObject([{ from: "anna", to: "ben" }, TIES[1], more[2]]);
    expect(sidebar().edgeTableIndex).toBe(1);
    expect(told()).toContain('"ties 2"');
  });

  test("a sheet of nodes that was never used stays out of it", async () => {
    await give(() => sidebar().onFile(workbook({ ties: TIES, Nodes: PEOPLE })));
    await rename("ana", "Anna");
    await reopen(saved());
    await give(() => sidebar().onUpdateFile(workbook({ ties: TIES, Nodes: PEOPLE })));
    expect(nodeColumns()).toEqual(["Id"]);
    expect(told()).not.toContain("No sheet");
  });

  test("one from a graph file keeps the hover details and the ends that were chosen", async () => {
    await open();
    const { content } = exportAs("gexf", sidebar().exportInput() as ExportInput);
    const file = () => new File([content], "clubs.gexf");
    await give(() => sidebar().onFile(file()));
    const { source, target, attrs } = sidebar().doc!.mapping;
    expect(attrs).toHaveLength(2);
    await go(() =>
      sidebar().onMappingChange({ source: target, target: source, attrs: ["Kind"], nodeAttrs: [] }),
    );
    const chosen = sidebar().doc!.mapping;
    await give(() => sidebar().onUpdateFile(file()));
    expect(sidebar().doc?.mapping).toEqual(chosen);
    expect(rows()).toHaveLength(4);

    await update();
    expect(sidebar().doc?.mapping).toMatchObject({ source: "Person", target: "Club" });
  });
});

/** Offer the link again that the rows of a reopened workspace came from. */
const reattach = (url: string) =>
  (
    sidebar().sourcePanel as ReactElement<ComponentProps<typeof DetachedSourceCard>>
  ).props.onReattachUrl(url);

describe("the columns that no measure wrote", () => {
  /** The scripts there are, by their code. */
  const SCRIPTS: Record<string, (graph: ScriptGraph) => unknown> = {
    ties: ({ nodes, neighbors }) =>
      Object.fromEntries(nodes.map(({ id }) => [id, neighbors[id].length])),
    twice: ({ nodes }) => Object.fromEntries(nodes.map((n) => [n.id, Number(n.Ties) * 2 || null])),
    heavy: ({ edges }) =>
      Object.fromEntries(edges.map((e) => [`${e.source}->${e.target}`, Number(e.Weight) * 10])),
    ana: ({ neighbors }) => ({ ana: neighbors.ana.length }),
  };
  const ran = vi.mocked(runScriptInWorker);
  beforeEach(() => {
    ran.mockReset();
    ran.mockImplementation(async (code, graph) => ({
      result: SCRIPTS[code](graph as ScriptGraph),
      elapsedMs: 1,
    }));
  });

  const script = (code: string, column: string, mode: "node" | "edge" = "node") =>
    go(() => sidebar().onScript({ code, mode, column }));
  const distances = (from: string) => go(() => stats().onDistancesFrom(from));
  const values = (column: string, table: "nodes" | "edges" = "nodes") => {
    const { nodeIdColumn: id, mapping } = sidebar().doc!;
    return Object.fromEntries(
      sidebar().doc![table].rows.map((row) => [
        row[table === "nodes" ? id : mapping.source],
        row[column],
      ]),
    );
  };

  test("are worked out again on an update, in the order they were made", async () => {
    await open(["ana,chess,1,a", "ben,chess,2,b"]);
    await script("ties", "Ties");
    await script("twice", "Twice");
    await script("heavy", "Heavy", "edge");
    await distances("ana");
    await go(() => table().onRenameColumn("nodes", "Twice", "Double"));
    expect(values("Hops from ana")).toEqual({ ana: 0, chess: 1, ben: 2 });

    await update(["ana,chess,1,a", "ben,chess,2,b", "cat,chess,3,b"]);
    expect(values("Ties")).toEqual({ ana: 1, chess: 3, ben: 1, cat: 1 });
    expect(values("Double")).toEqual({ ana: 2, chess: 6, ben: 2, cat: 2 });
    expect(values("Heavy", "edges")).toEqual({ ana: 10, ben: 20, cat: 30 });
    expect(values("Hops from ana")).toEqual({ ana: 0, chess: 1, ben: 2, cat: 2 });
    expect(told()).not.toContain("could not be worked out");

    // A deleted one stays deleted.
    await go(() => table().onDeleteColumn("nodes", "Ties"));
    await update();
    expect(nodeColumns()).not.toContain("Ties");
  });

  test("cost an update no more than themselves when they no longer work", async () => {
    await open();
    await compute();
    await script("ana", "Ana");
    await script("twice", "Twice");
    await script("ties", "Ties");
    await distances("ana");
    await colour("column:Ana");
    await update(["ben,chess,2,b"]);
    expect(rows()).toHaveLength(1);
    expect(nodeColumns()).toEqual(["Id", "PageRank", "Ties"]);
    expect(told()).toContain('"Ana" could not be worked out on the new rows and is gone.');
    expect(told()).toContain('"Twice" could not be worked out');
    expect(told()).toContain("The script gave no values for this graph.");
    expect(told()).toContain('There is no "ana" in the graph.');
    expect(sidebar().style.nodeColor).toBe("none");

    await undo();
    expect(nodeColumns()).toContain("Ana");
    expect(runs()).toHaveLength(5);
  });

  test("are named when an update leaves without them, and undo brings them back", async () => {
    await open();
    await compute();
    await script("ties", "Ties");
    await script("heavy", "Heavy", "edge");
    await distances("ana");
    const was = sidebar().doc!;
    await update(["ben,chess,2,b"]);
    expect(told()).toContain('"Hops from ana" could not be worked out');
    expect(told()).toContain("Undo brings it back.");
    await undo();
    expect(sidebar().doc).toBe(was);

    // As versions wrote it that kept no record of anything but the measures.
    const old = JSON.parse(saved());
    for (const table of [old.doc.nodes, old.doc.edges]) {
      for (const column of table.columns) delete column.method;
    }
    old.computed = old.computed.filter((run: object) => "metrics" in run);
    await reopen(JSON.stringify(old));
    await colour("column:Ties");
    const columns = () => [nodeColumns(), edgeColumns(), values("Ties"), values("Heavy", "edges")];
    const were = columns();
    await update();
    expect(nodeColumns()).toEqual(["Id", "PageRank"]);
    expect(told()).toContain(
      '"Ties", "Hops from ana" and "Heavy" could not be worked out on the new rows and are gone. The graph has no record of how they were made. Undo brings them back.',
    );
    await undo();
    expect(columns()).toEqual(were);
    expect(sidebar().style.nodeColor).toBe("column:Ties");
    // There is nothing to say when all of them are made again.
    await reopen(saved());
    await bulk((doc) =>
      ["Ties", "Hops from ana"].reduce((d, c) => deleteColumn(d, "nodes", c), doc),
    );
    await bulk((doc) => deleteColumn(doc, "edges", "Heavy"));
    await update();
    expect(told()).not.toMatch(/gone|Undo/);
  });

  test("are lost to an update only if nothing wrote them again", async () => {
    // What another run may have read is kept, and so is made again as well.
    await open();
    await script("ana", "Ties");
    await script("twice", "Twice");
    await script("ties", "Ties");
    await update(["ben,chess,2,b"]);
    expect(values("Ties")).toEqual({ ben: 1, chess: 1 });
    expect(told()).not.toContain('"Ties"');

    // The other way round, what is left would be the first one's.
    await open();
    await script("ties", "Ties");
    await script("twice", "Twice");
    await script("ana", "Ties");
    await update(["ben,chess,2,b"]);
    expect(nodeColumns()).toEqual(["Id", "Twice"]);
    expect(told()).toContain('"Ties" could not be worked out on the new rows and is gone.');
  });

  test("keep the type and the use they were given through an update", async () => {
    const declared = () =>
      sidebar()
        .doc!.nodes.columns.slice(1)
        .map(({ name, type, role }) => [name, type, role]);
    await open();
    await script("ties", "Ties");
    await bulk((doc) => retypeColumn(doc, "nodes", "Ties", "text"));
    await bulk((doc) => setColumnRole(doc, "nodes", "Ties", "color"));
    await compute();
    await go(() => table().onRenameColumn("nodes", "PageRank", "Clout"));
    await bulk((doc) => setColumnRole(doc, "nodes", "Clout", "size"));
    const were = [
      ["Ties", "text", "color"],
      ["Clout", "number", "size"],
    ];
    expect(declared()).toEqual(were);
    await update();
    expect(declared()).toEqual(were);
    expect(values("Ties")).toMatchObject({ ana: "1", chess: "2" });
  });

  test("are not run because the workspace they are in was opened", async () => {
    await open();
    await script("ties", "Ties");
    await distances("ana");
    const kept = saved();
    ran.mockClear();
    await reopen(kept);
    expect(nodeColumns()).toContain("Ties");
    expect(runs()).toHaveLength(2);
    expect(ran).not.toHaveBeenCalled();

    const yes = () => host.querySelector<HTMLButtonElement>(".script-question button");
    await go(() => sidebar().onUpdateFile(csv(CLUBS)));
    await until(() => yes() !== null);
    expect(ran).not.toHaveBeenCalled();
    await seen();
    await give(() => yes()?.click());
    expect(ran).toHaveBeenCalledOnce();
    expect(nodeColumns()).toEqual(["Id", "Ties", "Hops from ana"]);
  });

  test("are said not to have been run only until they have", async () => {
    const unrun = "It hasn't been run";
    await openSource();
    await script("ties", "Ties");
    const kept = saved();
    await reopen(kept);
    expect(told()).toContain(unrun);
    // Another script is none of those that came with the graph.
    await script("twice", "Twice");
    expect(told()).toContain(unrun);
    await script("ties", "Ties");
    expect(told()).toBeNull();

    await reopen(kept);
    await go(() => reattach("https://example.org/far.csv"));
    await until(() => card().mode === "live");
    const before = sidebar().doc;
    await go(() => stats().onExpandFrom("ben"));
    await until(() => host.querySelector(".script-question") !== null);
    expect(told()).toContain(unrun);
    await seen();
    await go(() => host.querySelector<HTMLElement>(".script-question button")?.click());
    await until(() => sidebar().doc !== before);
    expect(rows()).toHaveLength(2);
    expect(told()).toBeNull();
  });

  test("are no longer asked about once the tables have changed under the question", async () => {
    const question = () => host.querySelector<HTMLElement>(".script-question");
    await openSource();
    await script("ties", "Ties");
    await reopen(saved());
    await go(() => reattach("https://example.org/far.csv"));
    await until(() => card().mode === "live");
    ran.mockClear();
    const recipe = card().selection;
    const asks: [() => void, string][] = [
      [() => sidebar().onUpdateFile(csv(CLUBS)), 'Run "Update data" again.'],
      [() => stats().onExpandFrom("ben"), "Load them again."],
    ];
    for (const [ask, said] of asks) {
      await go(ask);
      await until(() => question() !== null);
      // How the graph looks is none of that.
      await colour("column:Ties");
      expect(question()).not.toBeNull();
      await go(() => table().onEditCell("edges", 0, "Weight", 9));
      expect(question()).toBeNull();
      expect(message()).toContain("The tables changed while");
      expect(message()).toContain(said);
      expect(rows()?.[0].Weight).toBe(9);
      expect(card().selection.seeds).toEqual(recipe.seeds);
      await undo();
    }
    expect(ran).not.toHaveBeenCalled();
  });

  test("follow the node they are from to its new name, and back", async () => {
    await open();
    await distances("ana");
    const written = async (id: string) => {
      await go(() => canvas().onSelect({ kind: "node", id }));
      return stats().distancesColumn;
    };
    await rename("ana", "anna");
    expect(await written("anna")).toBe("Hops from ana");
    await update();
    expect(values("Hops from ana")).toMatchObject({ anna: 0, chess: 1 });
    await undo();
    await undo();
    expect(await written("ana")).toBe("Hops from ana");

    await go(() => table().onRenameColumn("nodes", "Hops from ana", "Steps"));
    expect(await written("ana")).toBe("Steps");
    await go(() => table().onDeleteColumn("nodes", "Steps"));
    expect(await written("ana")).toBeNull();
    expect(runs()).toEqual([]);
  });

  test("leave their script out of an update once another has written the column", async () => {
    await open();
    await script("ana", "Ties");
    await script("ties", "Ties");
    expect(runs()).toEqual([{ script: "ties", target: "nodes", column: "Ties" }]);
  });

  test("come back with more rows from a source", async () => {
    await openSource();
    await script("ties", "Ties");
    await script("twice", "Twice");
    await go(() => table().onDeleteColumn("nodes", "Ties"));
    await give(() => stats().onExpandFrom("ben"));
    expect(rows()).toHaveLength(2);
    expect(nodeColumns()).not.toContain("Twice");
    expect(told()).toContain('"Twice" could not be worked out on the new rows and is gone.');
  });
});

describe("a computed column says how it was made", () => {
  const column = (name: string) => {
    const { nodes, edges } = sidebar().doc!;
    return [...nodes.columns, ...edges.columns].find((c) => c.name === name)!;
  };
  const how = (name: string) => methodSentences(column(name)).join(" ");

  test("with the filters, the weight and the graph of the time", async () => {
    await open();
    await filter(only("Kind", "a"));
    await compute("Weight");
    const made = column("PageRank").method;
    expect(made).toEqual({
      by: "metric",
      metric: "pagerank",
      own: "PageRank",
      weight: { column: "Weight", merge: "sum" },
      settings: [["damping factor", 0.85]],
      nodes: 4,
      edges: 2,
      direction: "used",
      filters: ['edges where "Kind" is "a"', "nodes with an edge"],
    });

    // Nothing that is done afterwards has anything to do with it.
    await filter();
    await go(() => table().onRenameColumn("edges", "Weight", "Load"));
    await go(() => table().onRenameColumn("nodes", "PageRank", "Clout"));
    await go(() => sidebar().onDirectedChange(false));
    expect(column("Clout").method).toEqual(made);
    await undo();
    await undo();
    expect(column("PageRank").method).toEqual(made);
    await redo();
    await reopen(saved());
    expect(column("Clout").method).toEqual(made);

    // Working it out again does, and an undo of that takes it back.
    await update();
    const again = column("Clout").method!;
    expect(again).toMatchObject({ nodes: 5, edges: 4, whole: true, weight: { column: "Load" } });
    await undo();
    expect(column("Clout").method).toEqual(made);
  });

  test("without the time window that is lifted while it plays", async () => {
    const dated = ["ana,chess,2020-01-01,a", "ben,chess,2021-01-01,b", "cat,rugby,2022-01-01,a"];
    await give(() => sidebar().onFile(csv(dated, "Person,Club,Since,Kind")));
    const max = Date.UTC(2021, 6, 1);
    const since = { table: "edges", column: "Since", min: null, max } as const;
    await filter({ id: "w", enabled: true, kind: "timewindow", ...since });
    await compute();
    expect(column("PageRank").method).toMatchObject({
      edges: 2,
      filters: ['edges where "Since" is at most 2021-07-01', "nodes with an edge"],
    });
    const play = host.querySelector<HTMLButtonElement>(".timeline-play");
    await go(() => play?.click());
    await compute();
    expect(column("PageRank").method).toMatchObject({
      edges: 3,
      filters: ['edges where "Since" is a time'],
    });
    await go(() => play?.click());
  });

  test("and that an update goes over the whole graph, whatever the filters show", async () => {
    await open();
    await bulk((doc) => addRow(doc, "nodes"));
    await go(() => table().onEditCell("nodes", 5, "Id", "eve"));
    await go(() => sidebar().onShowIsolatedChange(false));
    await compute();
    await update();
    expect(told()).not.toContain("whole graph");

    await filter(only("Kind", "a"));
    await update();
    expect(told()).toContain(
      "The computed columns cover the whole graph, and not only what the filters show.",
    );
    // Five from the file and the one that has no edge, which isn't shown.
    expect(column("PageRank").method).toMatchObject({ nodes: 6, edges: 4, filters: [] });
    expect(how("PageRank")).toContain("The whole graph was used, whatever the filters showed.");
    expect(how("PageRank")).not.toContain("No filters");
    await reopen(saved());
    expect(how("PageRank")).toContain("whole graph");
    await filter({ ...only("Kind", "a"), enabled: false });
    await update();
    expect(told()).not.toContain("whole graph");
  });

  test("and that a value was changed by hand, until it is worked out again", async () => {
    await open();
    await compute();
    expect(how("PageRank")).not.toContain("by hand");
    await go(() => table().onEditCell("nodes", 0, "PageRank", 1));
    expect(how("PageRank")).toContain("Some of the values have been changed by hand since.");
    await undo();
    expect(how("PageRank")).not.toContain("by hand");
    await bulk((doc) => fillColumn(doc, "nodes", "PageRank", 1, false, null));
    expect(how("PageRank")).toContain("by hand");
    await compute();
    expect(how("PageRank")).not.toContain("by hand");

    // An update works it out again as well, over what was typed.
    await update();
    expect(told()).not.toContain("typed");
    await go(() => table().onEditCell("nodes", 0, "PageRank", 1));
    await update();
    expect(told()).toContain('The values you had typed in "PageRank" were worked out again.');
    expect(how("PageRank")).not.toContain("by hand");
    await update();
    expect(told()).not.toContain("typed");
  });

  test("and that it isn't known where the workspace is from before it was kept", async () => {
    await open();
    await compute();
    const old = JSON.parse(saved());
    for (const c of old.doc.nodes.columns) delete c.method;
    await reopen(JSON.stringify(old));
    expect(how("PageRank")).toContain("isn't known");
    await update();
    expect(how("PageRank")).toContain('The measure "PageRank".');
  });
});

const edgeColumns = () => sidebar().doc?.edges.columns.map((c) => c.name);
const bulk = (what: (doc: GraphDoc) => GraphDoc) => go(() => table().onBulkEdit("an edit", what));

test("an update says so when the file never told what was edited in it", async () => {
  const lost = "any edits from before it was saved could not be carried over";
  await open();
  await compute();
  const plain = JSON.parse(saved());
  expect(plain.edits).toBeNull();
  await reopen(JSON.stringify(plain));
  await update();
  expect(told()).not.toContain(lost);

  // As the first version wrote it, and the notebook still does.
  delete plain.edits;
  await reopen(JSON.stringify(plain));
  expect(JSON.parse(saved())).not.toHaveProperty("edits");
  await rename("ana", "anna");
  await reopen(saved());
  await update();
  expect(told()).toContain(lost);
  expect(sidebar().doc?.nodes.rows.map((row) => row.Id)).toContain("anna");
  // The rows are the new file's now, and only what is edited from here matters.
  await update();
  expect(told()).not.toContain(lost);
  expect(JSON.parse(saved()).edits.incomplete).toBeUndefined();
  await undo();
  await undo();
  await update();
  expect(told()).toContain(lost);
});

test("an update leaves the columns in the order they were in", async () => {
  await open();
  await compute();
  // Nothing but the order, so there are no edits for the update to lay back.
  await bulk((doc) => reorderColumns(doc, "edges", ["Kind", "Person", "Weight", "Club"]));
  await bulk((doc) => reorderColumns(doc, "nodes", ["PageRank", "Id"]));
  await update();
  expect(edgeColumns()).toEqual(["Kind", "Person", "Weight", "Club"]);
  expect(nodeColumns()?.slice(0, 2)).toEqual(["PageRank", "Id"]);

  await bulk((doc) => duplicateColumn(doc, "edges", "Kind"));
  await bulk((doc) => addColumn(doc, "edges", "Mine"));
  const order = ["Mine", "Kind", "Kind copy", "Person", "Weight", "Club"];
  await bulk((doc) => reorderColumns(doc, "edges", order));
  expect(edgeColumns()).toEqual(order);
  await update();
  expect(edgeColumns()).toEqual(order);

  // One that is new in the file goes behind the column it stands behind there.
  await give(() =>
    sidebar().onUpdateFile(csv(["ana,2001,chess,1,a"], "Person,Since,Club,Weight,Kind")),
  );
  expect(edgeColumns()).toEqual([...order.slice(0, 4), "Since", ...order.slice(4)]);
});

test("an update keeps a column of the user's own as an end of the edges", async () => {
  const cells = () =>
    rows()?.map((row) =>
      edgeColumns()
        ?.map((name) => row[name])
        .join(),
    );
  await open();
  await bulk((doc) => duplicateColumn(doc, "edges", "Person"));
  await go(() => sidebar().onMappingChange({ source: "Person copy" }));
  const was = cells();
  expect(edgeColumns()).toEqual(["Person", "Person copy", "Club", "Weight", "Kind"]);
  await update();
  expect(sidebar().doc?.mapping).toMatchObject({ source: "Person copy", target: "Club" });
  expect(edgeColumns()).toEqual(["Person", "Person copy", "Club", "Weight", "Kind"]);
  expect(cells()).toEqual(was);

  // The file's own column for it is still there to go back to, edits and all.
  await go(() => table().onEditCell("edges", 0, "Person", "anna"));
  await go(() => sidebar().onMappingChange({ source: "Person" }));
  await update([...CLUBS, "dan,chess,5,a"]);
  expect(cells()?.[0]).toBe("anna,ana,chess,1,a");
  expect(cells()?.at(-1)).toBe("dan,,chess,5,a");
  expect(sidebar().doc?.mapping.source).toBe("Person");
});

test("more rows from a source leave the columns in the order they were in", async () => {
  await openSource();
  await bulk((doc) => reorderColumns(doc, "edges", ["Since", "Person", "Friend"]));
  await give(() => stats().onExpandFrom("ben"));
  expect(rows()).toHaveLength(2);
  expect(edgeColumns()).toEqual(["Since", "Person", "Friend"]);
});

test("undoing an expansion leaves the source as ready to expand again", async () => {
  await openSource();
  await give(() => stats().onExpandFrom("ben"));
  await undo();
  expect(rows()).toHaveLength(1);
  expect(card().selection.seeds).toEqual(["ana"]);
  await give(() => stats().onExpandFrom("ben"));
  expect(rows()).toHaveLength(2);
});

test("undoing an update asks for the large file the rows came from again", async () => {
  await openSource();
  await give(() => stats().onExpandFrom("ben"));
  const recipe = card().selection;
  await update();
  expect(sidebar().sourcePanel).toBeNull();
  expect((sidebar().exportInput() as WorkspaceInput).source).toBeUndefined();

  const lost = () =>
    (sidebar().sourcePanel as ReactElement<ComponentProps<typeof DetachedSourceCard>>).props;
  await undo();
  const ref = { kind: "url", url: "https://example.org/far.csv" };
  expect(lost().saved).toEqual({ ref, selection: recipe });
  expect((sidebar().exportInput() as WorkspaceInput).source).toEqual(lost().saved);
  // One step further back, the recipe is that of the rows there.
  await undo();
  expect(rows()).toHaveLength(1);
  expect(lost().saved.selection.seeds).toEqual(["ana"]);
  await redo();
  expect(lost().saved.selection.seeds).toEqual(["ana", "ben"]);

  await go(() => lost().onReattachUrl("https://example.org/far.csv?key=1"));
  await until(() => card().source !== undefined);
  expect(card().selection).toEqual(recipe);
  await give(() => stats().onExpandFrom("cat"));
  expect(rows()).toHaveLength(3);
  await undo();

  // The rows of the update came from no source.
  await redo();
  expect(sidebar().sourcePanel).not.toBeNull();
  await undo();
  await update();
  await undo();
  await redo();
  expect(rows()).toHaveLength(CLUBS.length);
  expect(sidebar().sourcePanel).toBeNull();
});

test("an edit made while a source brings more rows is not lost to them", async () => {
  await openSource();
  let read = () => {};
  engine.ready = new Promise((done) => (read = done));
  await go(() => stats().onExpandFrom("ben"));
  await go(() => table().onEditCell("edges", 0, "Since", "1999"));
  read();
  await until(() => message() !== null);
  expect(message()).toContain("tables changed");
  expect(rows()).toEqual([{ Person: "ana", Friend: "ben", Since: "1999" }]);

  // Asked again, they come, and go under the edit.
  await give(() => stats().onExpandFrom("ben"));
  expect(card().selection.seeds).toEqual(["ana", "ben"]);
  expect(rows()?.map((row) => row.Since)).toEqual(["1999", "2002"]);
});

test("a source and its card stay as they were when a measure can't be run again", async () => {
  await openSource();
  await compute();
  vi.mocked(computeMetrics).mockRejectedValueOnce(new Error("Out of memory."));
  await give(() => stats().onExpandFrom("ben"));
  expect(message()).toBe("Out of memory.");
  expect(rows()).toHaveLength(1);
  expect(card().selection.seeds).toEqual(["ana"]);

  // Asked again, it is not taken for a node that is already in the view.
  await give(() => stats().onExpandFrom("ben"));
  expect(rows()).toHaveLength(2);
  expect(card().selection.seeds).toEqual(["ana", "ben"]);
});

test("a neighbourhood that is cut off is undone along with its selection", async () => {
  await openSource();
  const before = card().selection;
  const cut = { ...before, seeds: ["ana", "cat"], edgeLimit: 2 };
  await go(() => card().onSelectionChange(cut));
  await give(() => card().onLoad());
  expect(rows()).toHaveLength(2);
  expect(host.textContent).toContain("Loaded 2 of");
  expect(card().selection).toBe(cut);
  await undo();
  expect(rows()).toHaveLength(1);
  expect(card().selection).toBe(before);
  await redo();
  expect(rows()).toHaveLength(2);
  expect(card().selection).toBe(cut);
});

test("a selection with nothing in it leaves the rows and what they came from", async () => {
  await openSource();
  await give(() => stats().onExpandFrom("ben"));
  const loaded = card().selection;
  await go(() => card().onSelectionChange({ ...loaded, seeds: ["nobody"] }));
  await go(() => card().onLoad());
  await until(() => card().error !== null);
  expect(rows()).toHaveLength(2);
  // Undone and redone, the card is back to what is on screen.
  await undo();
  expect(card().selection.seeds).toEqual(["ana"]);
  await redo();
  expect(card().selection).toBe(loaded);
});

test("a link to a table says how it is read, and a small one opens as a graph of its own", async () => {
  const card = () => host.querySelector(".empty-card")!.textContent;
  expect(card()).toContain("File URL");
  expect(card()).not.toContain("however large");
  let ready = () => {};
  engine.ready = new Promise((done) => (ready = done));
  await go(() => void sidebar().onOpenUrl("https://example.org/far.csv"));
  expect(card()).toContain("one from a link may be downloaded first");
  await go(ready);
  await until(() => card()!.includes("far.csv"));
  // Three rows, so nothing about the size of it.
  expect(card()).toContain("3 rows");
  expect(card()).not.toContain("Too large");

  engine.whole = csv(CLUBS);
  await give(() => sidebar().onOpenUrl("https://example.org/far.csv?sig=s3cret"));
  engine.whole = null;
  expect(rows()).toHaveLength(CLUBS.length);
  expect(sidebar().sourcePanel).toBeNull();
  expect(host.querySelector(".source-card")).toBeNull();
  expect(saved()).not.toMatch(/example\.org|s3cret/);
});

describe("a link to JSON", () => {
  const SIGNED = "https://example.org/files/clubs.json?X-Amz-Signature=s3cret#s3cret";
  /** Open a link the server gives this answer to. */
  async function openLink(url: string, answer: () => Promise<Response>) {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(answer);
    await give(() => sidebar().onOpenUrl(url));
    const asked = fetch.mock.calls.map(([input]) => input);
    fetch.mockRestore();
    return asked;
  }

  test("opens as an ordinary document, whatever shape it is in", async () => {
    const records = [
      { from: "ana", to: "ben" },
      { from: "ben", to: "cat" },
    ];
    const asked = await openLink(SIGNED, async () => Response.json(records));
    expect(asked).toEqual([SIGNED]);
    expect(rows()).toEqual(records);
    expect(sidebar().sourcePanel).toBeNull();
    expect(sidebar().doc?.name).toBe("clubs.json");
    expect(JSON.stringify(sidebar().exportInput())).not.toContain("s3cret");

    const lines = records.map((record) => JSON.stringify(record)).join("\n");
    await openLink("https://example.org/lines.jsonl", async () => new Response(lines));
    expect(rows()).toEqual(records);

    const graph = { nodes: [{ id: "x" }, { id: "y" }], links: [{ source: "x", target: "y" }] };
    await openLink("https://example.org/graph.JSON", async () => Response.json(graph));
    expect(links()).toBe(1);
  });

  test("that cannot be read says why, and leaves the graph alone", async () => {
    await open();
    await openLink(SIGNED, async () => new Response(null, { status: 403 }));
    expect(message()).toMatch(/refused that link \(403\)/);
    await openLink(SIGNED, async () => new Response("<p>Sign in</p>"));
    expect(message()).toMatch(/clubs\.json/);
    expect(message()).not.toContain("s3cret");
    const asked = await openLink("https://ana:s3cret@example.org/a.json", async () =>
      Response.json([]),
    );
    expect(asked).toEqual([]);
    expect(message()).toMatch(/user name or password/);
    expect(rows()).toHaveLength(CLUBS.length);
  });
});

test("a second large file has its card in front of the first one's", async () => {
  const panel = () => sidebar().sourcePanel as ReactElement;
  const link = "https://example.org/other.csv";
  await openSource();
  const first = panel().key;
  await go(() => sidebar().onOpenUrl(link));
  expect(card()).toMatchObject({ mode: "open", name: link });
  // A card of its own, not the first one's with what was typed into it.
  expect(panel().key).not.toBe(first);
  const second = panel().key;
  await go(() => sidebar().onOpenUrl(link));
  expect(panel().key).not.toBe(second);

  await go(() => card().onCancel?.());
  expect(card()).toMatchObject({ mode: "live", name: "https://example.org/far.csv" });
  expect(panel().key).toBe(first);

  // The same behind a reopened graph, whose own file is not on hand.
  await reopen(saved());
  expect(card()).toHaveProperty("onReattach");
  await go(() => sidebar().onOpenUrl(link));
  expect(card()).toMatchObject({ mode: "open", name: link });
  await give(() => card().onLoad());
  expect(card()).toMatchObject({ mode: "live", name: link });
});

test("a saved graph names the selection its rows came from", async () => {
  await openSource();
  const loaded = card().selection;
  await go(() => card().onSelectionChange({ ...loaded, seeds: ["dan"], depth: 3 }));
  expect((sidebar().exportInput() as WorkspaceInput).source?.selection).toBe(loaded);
  await reopen(saved());
  expect((sidebar().exportInput() as WorkspaceInput).source?.selection).toEqual(loaded);
});

test("more rows from a source leave the hover details that were picked", async () => {
  await openSource();
  await go(() => sidebar().onMappingChange({ attrs: ["Since"], nodeAttrs: [] }));
  await give(() => stats().onExpandFrom("ben"));
  expect(rows()).toHaveLength(2);
  expect(sidebar().doc?.mapping).toMatchObject({ attrs: ["Since"], nodeAttrs: [] });
});

test("undoing an added node hides the unconnected ones again", async () => {
  await open();
  await go(() => table().onAddRow("nodes"));
  expect(sidebar().showIsolated).toBe(true);
  await undo();
  expect(sidebar().showIsolated).toBe(false);
});

/* ---- Whether the edges have a direction ---- */

const undirected = () => sidebar().doc?.undirected === true;
const directed = (on: boolean) => go(() => sidebar().onDirectedChange(on));

test("taking the direction off the edges is one step, and stays through new rows", async () => {
  await open([...CLUBS, "chess,ana,5,a"]);
  expect([undirected(), links()]).toEqual([false, 5]);
  await directed(false);
  expect([undirected(), links()]).toEqual([true, 4]);
  await undo();
  expect([undirected(), links()]).toEqual([false, 5]);
  await redo();
  expect([undirected(), links()]).toEqual([true, 4]);

  await go(() => table().onEditCell("edges", 0, "Weight", 9));
  await go(() => sidebar().onMappingChange({ source: "Club", target: "Person" }));
  expect(undirected()).toBe(true);
  await update();
  expect([undirected(), links()]).toEqual([true, 4]);

  const file = saved();
  await open();
  expect(undirected()).toBe(false);
  await reopen(file);
  expect(undirected()).toBe(true);
});

test("an update says when its file has it the other way about direction", async () => {
  const graph = (declared: string) =>
    new File(
      [
        `<gexf><graph defaultedgetype="${declared}"><nodes><node id="a"/><node id="b"/></nodes>
         <edges><edge source="a" target="b"/></edges></graph></gexf>`,
      ],
      "pair.gexf",
    );
  const updated = async (file: File) => {
    await give(() => sidebar().onUpdateFile(file));
    return [undirected(), told()];
  };
  const onlyCounts = expect.not.stringContaining("directed");
  await give(() => sidebar().onFile(graph("undirected")));
  expect(await updated(graph("undirected"))).toEqual([true, onlyCounts]);
  expect(await updated(graph("directed"))).toEqual([
    true,
    expect.stringContaining("The file is directed, and the graph stays undirected."),
  ]);
  await directed(true);
  expect(await updated(graph("directed"))).toEqual([false, onlyCounts]);
  expect(await updated(graph("undirected"))).toEqual([
    false,
    expect.stringContaining("The file is undirected, and the graph stays directed."),
  ]);
  // A CSV has no say in it.
  await directed(false);
  expect(await updated(csv(CLUBS))).toEqual([true, onlyCounts]);
});

test("a projection has no direction, and undoing one brings the graph's back", async () => {
  await open();
  await go(() => sidebar().onProject("source"));
  expect(undirected()).toBe(true);
  await undo();
  expect(undirected()).toBe(false);
});

test("other nodes leave the edges as they were, and other edges do not", async () => {
  const sheets = { edges: [{ from: "ana", to: "ben" }], more: [{ from: "ben", to: "cat" }] };
  const file = JSON.stringify({ ...sheets, people: [{ id: "ana" }, { id: "ben" }] });
  await give(() => sidebar().onFile(new File([file], "book.json")));
  await directed(false);
  await go(() => sidebar().onTableChange(0, 2));
  expect(undirected()).toBe(true);
  await go(() => sidebar().onTableChange(1, 2));
  expect(undirected()).toBe(false);
});

test("a large file is walked both ways once its edges have no direction", async () => {
  await openSource();
  await go(() =>
    card().onSelectionChange({ ...card().selection, seeds: ["ben"], direction: "out" }),
  );
  await give(() => card().onLoad());
  expect(rows()).toEqual([{ Person: "ben", Friend: "cat", Since: "2002" }]);

  await directed(false);
  expect(card().undirected).toBe(true);
  expect(card().selection.direction).toBe("any");
  await give(() => card().onLoad());
  expect(rows()).toHaveLength(2);
  expect(undirected()).toBe(true);
});

test("columns computed before the direction changed are said to be old until they are not", async () => {
  await open();
  await directed(false);
  expect(told()).toBeNull();
  const compute = () => go(() => sidebar().onCompute(["pagerank"], DEFAULT_METRIC_OPTIONS));
  await compute();
  await directed(true);
  expect(told()).toContain("computed columns are from before");
  await compute();
  expect(told()).toBeNull();
});

test("columns that need a direction come again after an update or a run that wrote them is undone", async () => {
  const degree = () => go(() => sidebar().onCompute(["degree"], DEFAULT_METRIC_OPTIONS));
  const all = ["Id", "Degree", "In-degree", "Out-degree"];
  for (const write of [update, degree]) {
    await open();
    await directed(false);
    await degree();
    await directed(true);
    const before = runs();
    await write();
    expect(nodeColumns()).toEqual(all);
    await undo();
    expect(nodeColumns()).toEqual(["Id", "Degree"]);
    expect(runs()).toEqual(before);
    await update();
    expect(nodeColumns()).toEqual(all);
  }
});

test("columns that need a direction go with it, and come back when that is undone", async () => {
  await open();
  const compute = (metric: string) =>
    go(() => sidebar().onCompute([metric], DEFAULT_METRIC_OPTIONS));
  await compute("degree");
  await compute("hits");
  await go(() => table().onRenameColumn("nodes", "In-degree", "Popularity"));
  await go(() => sidebar().onStyleChange({ ...sidebar().style, nodeSize: "column:Popularity" }));
  const columns = () => sidebar().doc?.nodes.columns.map((c) => c.name);
  const all = ["Id", "Degree", "Popularity", "Out-degree", "Hub", "Authority"];
  expect(columns()).toEqual(all);

  await directed(false);
  expect(columns()).toEqual(["Id", "Degree"]);
  expect(sidebar().style.nodeSize).toBe(DEFAULT_STYLE.nodeSize);
  await undo();
  expect([undirected(), columns()]).toEqual([false, all]);
  expect(sidebar().style.nodeSize).toBe("column:Popularity");

  // Given a direction again, the next update has them, by the names they had.
  await redo();
  await directed(true);
  await update();
  expect(columns()).toEqual(all);
});

/* ---- A file with columns named after the measures ---- */

/** Two nodes and an edge, with a 7 in each of these columns of the first node. */
const withOwn = (...own: string[]) => {
  const node = { id: "a", ...Object.fromEntries(own.map((name) => [name, 7])) };
  const graph = { nodes: [node, { id: "b" }], links: [{ source: "a", target: "b" }] };
  return new File([JSON.stringify(graph)], "own.json");
};
const openOwn = (...own: string[]) => give(() => sidebar().onFile(withOwn(...own)));
const updateOwn = (...own: string[]) => give(() => sidebar().onUpdateFile(withOwn(...own)));
const measure = (metric: string, resolution = 1) =>
  go(() => sidebar().onCompute([metric], { ...DEFAULT_METRIC_OPTIONS, resolution }));
/** The first node, less its id. */
const cells = () => {
  const { id: _, ...rest } = sidebar().doc?.nodes.rows[0] ?? {};
  return rest;
};
const DIRECTED = { "In-degree": 0, "Out-degree": 1 };

test("a measure writes beside the file's column of its name, and there again", async () => {
  await openOwn("Degree");
  await measure("degree");
  const once = { Degree: 7, "Degree 2": 1, ...DIRECTED };
  expect(cells()).toEqual(once);
  await measure("degree");
  await measure("degree", 2);
  expect(cells()).toEqual(once);
  await updateOwn("Degree");
  expect(cells()).toEqual(once);
  await undo();
  await undo();
  expect(cells()).toEqual(once);

  await openOwn("Degree", "Degree 2");
  await measure("degree");
  await measure("degree");
  expect(cells()).toEqual({ Degree: 7, "Degree 2": 7, "Degree 3": 1, ...DIRECTED });
});

test("a column beside the file's own is known by the name it is given, or not at all", async () => {
  await openOwn("Degree");
  await measure("degree");
  await go(() => sidebar().onStyleChange({ ...sidebar().style, nodeSize: "column:Degree 2" }));
  await go(() => table().onRenameColumn("nodes", "Degree 2", "Ties"));
  await updateOwn("Degree");
  expect(cells()).toEqual({ Degree: 7, Ties: 1, ...DIRECTED });
  expect(sidebar().style.nodeSize).toBe("column:Ties");
  await go(() => table().onDeleteColumn("nodes", "Ties"));
  await updateOwn("Degree");
  expect(cells()).toEqual({ Degree: 7, ...DIRECTED });
  await undo();
  await undo();
  await updateOwn("Degree");
  expect(cells()).toEqual({ Degree: 7, Ties: 1, ...DIRECTED });
});

test("it keeps its place when the file's own column is deleted or renamed", async () => {
  const edits = [
    { left: {}, edit: () => table().onDeleteColumn("nodes", "Degree") },
    { left: { Old: 7 }, edit: () => table().onRenameColumn("nodes", "Degree", "Old") },
  ];
  for (const { left, edit } of edits) {
    await openOwn("Degree");
    await measure("degree");
    await go(() => sidebar().onStyleChange({ ...sidebar().style, nodeSize: "column:Degree 2" }));
    await go(edit);
    await updateOwn("Degree");
    expect(cells()).toEqual({ ...left, "Degree 2": 1, ...DIRECTED });
    expect(sidebar().style.nodeSize).toBe("column:Degree 2");
    await undo();
    await undo();
    await updateOwn("Degree");
    expect(cells()).toEqual({ Degree: 7, "Degree 2": 1, ...DIRECTED });
  }
});

test("a file that comes without the column, or with it, does not end the measure", async () => {
  await openOwn("Degree");
  await measure("degree");
  await updateOwn();
  expect(cells()).toEqual({ Degree: 1, ...DIRECTED });
  await updateOwn();
  expect(cells()).toEqual({ Degree: 1, ...DIRECTED });
  await updateOwn("Degree");
  expect(cells()).toEqual({ Degree: 7, "Degree 2": 1, ...DIRECTED });
});

test("the switch takes the measure's column and leaves the file's", async () => {
  await openOwn("Hub");
  await measure("hits");
  await measure("hits", 2);
  expect(Object.keys(cells())).toEqual(["Hub", "Hub 2", "Authority"]);
  await directed(false);
  expect(cells()).toEqual({ Hub: 7 });
  await undo();
  expect(Object.keys(cells())).toEqual(["Hub", "Hub 2", "Authority"]);

  await go(() => table().onDeleteColumn("nodes", "Hub"));
  await directed(false);
  expect(cells()).toEqual({});
  await directed(true);
  await updateOwn("Hub");
  expect(Object.keys(cells())).toEqual(["Hub 2", "Authority"]);
});

test("nothing is said of old columns when the switch leaves none", async () => {
  await open();
  await go(() => sidebar().onCompute(["hits"], DEFAULT_METRIC_OPTIONS));
  await directed(false);
  expect(told()).toBeNull();
});

test("the sample whose ties run both ways opens undirected", async () => {
  const sample = (id: string) =>
    go(() => sidebar().onSample(SAMPLES.find((s) => s.id === id) as SampleNetwork));
  await sample("characters");
  expect(undirected()).toBe(true);
  await sample("citations");
  expect(undirected()).toBe(false);
});

test("a path follows no arrows in a graph that has none", async () => {
  await open();
  await go(() => stats().onPathDirectedChange(true));
  const trace = async () => {
    await go(() => stats().onPathFrom("ana"));
    await go(() => stats().onSelectNode("ben"));
    return stats().pathResult?.routes;
  };
  expect(await trace()).toEqual([]);
  await directed(false);
  expect(stats().pathResult).toBeNull();
  expect(await trace()).toEqual([["ana", "chess", "ben"]]);
});

test("ids are read from the file again when other columns are chosen for the ends", async () => {
  const header = "When,Line,Stop,Next";
  const trips = ["1,red,1.10,1.1", "2,red,1.1,2.0", "3,blue,2.0,1.10"];
  await give(() => sidebar().onFile(csv(trips, header)));
  const nodes = () =>
    sidebar()
      .graph?.nodes.map((node) => node.id)
      .sort();
  const stops = () => rows()?.map((row) => row.Stop);
  expect(stops()).toEqual([1.1, 1.1, 2]);

  const ends = (source: string, target: string) =>
    go(() => sidebar().onMappingChange({ source, target }));
  await ends("Stop", "Next");
  expect(nodes()).toEqual(["1.1", "1.10", "2.0"]);
  await undo();
  expect(stops()).toEqual([1.1, 1.1, 2]);
  await redo();
  expect(stops()).toEqual(["1.10", "1.1", "2.0"]);

  // The change is not one to the cells, so new rows come in as they are.
  await give(() => sidebar().onUpdateFile(csv([...trips, "4,blue,3.0,1.10"], header)));
  expect(nodes()).toEqual(["1.1", "1.10", "2.0", "3.0"]);
  await ends("When", "Line");
  expect(stops()).toEqual([1.1, 1.1, 2, 3]);

  await reopen(saved());
  await ends("Stop", "Next");
  expect(stops()).toEqual(["1.10", "1.1", "2.0", "3.0"]);

  // A workspace has ends of its own, which needn't be the ones chosen here.
  await reopen(saved());
  await ends("When", "Line");
  const other = saved();
  await ends("Stop", "Next");
  await give(() => sidebar().onUpdateFile(new File([other], "trips.ngv.json")));
  expect(stops()).toEqual(["1.10", "1.1", "2.0", "3.0"]);
  expect(nodes()).toEqual(["1.1", "1.10", "2.0", "3.0"]);
});

describe("a column that becomes an end, or no longer is one", () => {
  const header = "Day,Line,Amount,Stop,Next";
  const trips = [
    "1,red,$20,1.50,1.5",
    "2,red,$1.50,1.5,2.0",
    "3,blue,7,2.0,1.50",
    "4,green,$3,1.50,2.0",
  ];
  const ends = (source: string, target: string) =>
    go(() => sidebar().onMappingChange({ source, target }));
  const notices = () =>
    [...host.querySelectorAll(".toast[role=status] span")].map((el) => el.textContent);
  const kept = () => sidebar().graph?.rows.length;
  const only = (column: string, op: ColumnFilter): FilterStep => ({
    id: column,
    enabled: true,
    kind: "column",
    table: "edges",
    column,
    op,
  });

  beforeEach(() => give(() => sidebar().onFile(csv(trips, header))));

  test("keeps the rows that a range filter on it kept, and nothing is said", async () => {
    await filter(only("Amount", { kind: "range", min: 2, max: null }));
    expect(kept()).toBe(3);
    await ends("Day", "Amount");
    expect(rows()?.map((row) => row.Amount)).toEqual(["$20", "$1.50", "7", "$3"]);
    expect(kept()).toBe(3);
    await ends("Day", "Line");
    expect(kept()).toBe(3);
    expect(notices()).toEqual([]);
  });

  test("shows what can't be seen in the name of the column when it says so", async () => {
    await give(() => sidebar().onFile(csv(trips, header.replace("Stop", "St\u202eop"))));
    await ends("St\u202eop", "Next");
    await filter(only("St\u202eop", { kind: "values", excluded: ["1.50"] }));
    await ends("Day", "Line");
    expect(notices().join()).toContain('The filter on "St\\u202eop" now keeps 1 row');
  });

  test("says when a filter on its values can only keep others", async () => {
    await ends("Stop", "Next");
    // As ids 1.50 and 1.5 are two stops, and as numbers they are one amount.
    await filter(only("Stop", { kind: "values", excluded: ["1.50"] }));
    expect(kept()).toBe(2);
    await ends("Day", "Line");
    expect(kept()).toBe(1);
    expect(notices()).toEqual([
      'The filter on "Stop" now keeps 1 row where it kept 2, because the column is read as numbers.',
    ]);
    await undo();
    expect(kept()).toBe(2);
    expect(notices()).toEqual([]);

    // Nor is anything new on the way back there.
    await redo();
    expect(kept()).toBe(1);
    expect(notices()).toEqual([]);

    // Until it has been read, or the filter is another one.
    const again = async () => {
      await undo();
      await ends("Day", "Line");
      expect(notices()).toHaveLength(1);
    };
    await again();
    await go(() =>
      host.querySelector<HTMLElement>("[aria-label='Dismiss the note on the filter']")?.click(),
    );
    expect(notices()).toEqual([]);
    await again();
    await filter(only("Stop", { kind: "range", min: null, max: 1.5 }));
    expect(notices()).toEqual([]);

    // Nor for undoing a filter, which is asking for the other rows.
    await filter(only("Stop", { kind: "values", selected: ["1.5"] }));
    expect(kept()).toBe(3);
    await ends("Stop", "Line");
    await filter(only("Stop", { kind: "values", selected: ["1.50"] }));
    expect(kept()).toBe(2);
    await undo();
    expect(kept()).toBe(3);
    expect(notices()).toEqual([]);
  });

  test("counts the rows that an inverted filter keeps", async () => {
    await ends("Stop", "Next");
    await filter({ ...only("Stop", { kind: "values", selected: ["1.50"] }), invert: true });
    expect(kept()).toBe(2);
    await ends("Day", "Line");
    expect(kept()).toBe(1);
    expect(notices()).toEqual([
      'The filter on "Stop" now keeps 1 row where it kept 2, because the column is read as numbers.',
    ]);
  });

  test("filters and weighs the same after an update, and when a measure is run again", async () => {
    const paid = ["1,red,$20,a,b", "1,blue,$1.50,b,c", "2,red,7,c,a", "2,green,$1.50,a,c"];
    const again = () => give(() => sidebar().onUpdateFile(csv(paid, header)));
    const ranks = () => {
      const { rows = [], columns = [] } = sidebar().doc?.nodes ?? {};
      const ranked = rows.filter((row) => row.PageRank !== null);
      return Object.fromEntries(ranked.map((row) => [row[columns[0].name], row.PageRank]));
    };
    await give(() => sidebar().onFile(csv(paid, header)));
    vi.mocked(computeMetrics).mockClear();
    await compute("Amount");
    const asNumbers = ranks();
    await ends("Day", "Amount");
    await compute();
    const unweighted = ranks();
    await compute("Amount");
    const fresh = ranks();
    expect(fresh).not.toEqual(unweighted);
    await filter(only("Amount", { kind: "range", min: 2, max: null }));
    expect(kept()).toBe(2);
    await again();
    expect(rows()?.map((row) => row.Amount)).toEqual(["$20", "$1.50", "7", "$1.50"]);
    expect(kept()).toBe(2);
    expect(ranks()).toEqual(fresh);

    // The same run on the ends it had before.
    await ends("Day", "Line");
    await again();
    expect(kept()).toBe(2);
    expect(ranks()).toEqual(asNumbers);
    // A worker can only be sent what can be copied.
    for (const asked of vi.mocked(computeMetrics).mock.calls) {
      expect(structuredClone(asked[2])).toEqual(asked[2]);
    }
  });

  test("no longer draws by it when an update is what makes it one", async () => {
    await go(() => sidebar().onStyleChange({ edgeWidth: "column:Amount" }));
    const other = ["20,1,red", "$1.50,2,red", "7,3,blue"];
    await give(() => sidebar().onUpdateFile(csv(other, "Amount,Day,Colour")));
    expect(sidebar().doc?.mapping).toMatchObject({ source: "Amount", target: "Day" });
    expect(sidebar().style.edgeWidth).toBe("uniform");
    expect(notices().join()).toContain(
      '"Amount" is an end of the edges now, and no longer sets the edge width.',
    );
    expect(notices().join()).not.toContain("columns not in this file");
    // What else was said of the update stays.
    const said = notices();
    await undo();
    expect(notices()).toHaveLength(said.length);
    expect(notices().join()).not.toContain("Amount");
  });

  test("nor when more rows of a source are", async () => {
    await openSource();
    await ends("Person", "Since");
    await go(() => sidebar().onStyleChange({ edgeColor: "column:Friend" }));
    await give(() => stats().onExpandFrom("ben"));
    expect(sidebar().doc?.mapping).toMatchObject({ source: "Person", target: "Friend" });
    expect(sidebar().style.edgeColor).toBe("uniform");
    expect(notices().join()).toContain('"Friend" is an end of the edges now');
  });

  test("says what is no longer drawn by it", async () => {
    await go(() =>
      sidebar().onStyleChange({ edgeWidth: "column:Amount", nodeColor: "column:Amount" }),
    );
    await ends("Day", "Amount");
    expect(sidebar().style).toMatchObject({ edgeWidth: "uniform", nodeColor: "none" });
    expect(notices()).toEqual([
      '"Amount" is an end of the edges now, and no longer sets the node color and the edge width.',
    ]);

    // For as long as it is so.
    await undo();
    expect(sidebar().style).toMatchObject({ edgeWidth: "column:Amount" });
    expect(notices()).toEqual([]);
    await ends("Amount", "Day");
    await ends("Amount", "Stop");
    expect(notices()).toHaveLength(1);
    await go(() => sidebar().onStyleChange({ edgeWidth: "column:Amount" }));
    expect(notices()).toEqual([]);
    await ends("Amount", "Next");
    expect(notices()).toHaveLength(1);
    await ends("Day", "Next");
    expect(notices()).toEqual([]);
  });
});
