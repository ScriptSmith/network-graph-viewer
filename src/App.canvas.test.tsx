/**
 * @vitest-environment jsdom
 *
 * What the app and the canvas have to get right between them: where the nodes
 * are, whether they stay there, and what the view is pointed at. The canvas is
 * the real one, since the coordinates only exist on it. The panels are stood in
 * for by the props they are given, so each test does what a click would.
 */
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import App, { type EmbedProps } from "./App";
import type { Sidebar } from "./components/Sidebar";
import type { TableDrawer } from "./components/TableDrawer";
import { duplicateColumn } from "./lib/bulk";
import { addRow, deleteRows, setCell } from "./lib/edit";
import {
  exportAs,
  parseText,
  parseWorkspace,
  readUrlSource,
  decodePayload,
  type ExportFormat,
} from "./lib/io";
import { DEFAULT_METRIC_OPTIONS } from "./lib/metrics";
import { DEFAULT_COLORS, NEUTRAL } from "./theme";
import type { GraphDoc, GraphNode, GraphStyle } from "./types";
import type { WorkerRequest } from "./workers/compute.worker";

const panels = vi.hoisted(() => ({ sidebar: null as unknown, table: null as unknown }));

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

/** Whether this machine has WebGL, and whether its device then starts. */
const gpu = vi.hoisted(() => ({ available: false, starts: true }));

vi.mock("./render", async (original) => ({
  ...(await original<typeof import("./render")>()),
  webglSupported: () => gpu.available,
}));

vi.mock("@cosmos.gl/graph", () => ({
  Graph: class {
    ready = gpu.starts ? Promise.resolve() : Promise.reject(new Error("no device"));
    constructor() {
      return new Proxy(this, {
        get: (target, name) => {
          if (name === "ready") return target.ready;
          if (name === "then") return undefined;
          if (name === "getZoomLevel") return () => 1;
          if (name === "getPointPositions") return () => [];
          if (name === "spaceToScreenPosition") return () => [0, 0];
          return () => {};
        },
      });
    }
  },
}));

/**
 * The worker: what it was asked, and the rankings it is holding back when a
 * test wants to see the app wait for one.
 */
const worker = vi.hoisted(() => ({
  waits: false,
  asked: [] as string[],
  todo: [] as (() => void)[],
  settles: true,
  script: null as unknown,
}));

vi.mock("#worker", async () => {
  const { rank, networkMetrics, runMetrics } = await import("./lib/metrics");
  return {
    spawnComputeWorker: () => {
      let hear: (event: { data: unknown }) => void = () => {};
      return {
        addEventListener: (type: string, handler: typeof hear) => {
          if (type === "message") hear = handler;
        },
        terminate() {},
        postMessage(request: WorkerRequest) {
          const { id, kind } = request;
          const answer = () => {
            if (kind === "centrality") {
              const ranked = rank(request.graph, request.centrality);
              return { ranked: { ...ranked, settled: worker.settles } };
            }
            if (kind === "figures") return { figures: networkMetrics(request.graph) };
            if (kind === "metrics") {
              return { result: runMetrics(request.graph, request.metrics, request.options) };
            }
            return { result: worker.script };
          };
          worker.asked.push(kind === "centrality" ? request.centrality : kind);
          const reply = () => hear({ data: { id, ok: true, kind, elapsedMs: 0, ...answer() } });
          if (worker.waits && kind === "centrality") worker.todo.push(reply);
          else queueMicrotask(reply);
        },
      };
    },
  };
});

const sidebar = () => panels.sidebar as ComponentProps<typeof Sidebar>;
const table = () => panels.table as ComponentProps<typeof TableDrawer>;

/**
 * Whether the reader asked for less movement. A layout is then run out at once
 * instead of over some seconds, so one that should not have run shows at once.
 */
let reduced = true;

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = ((query: string) =>
    ({
      matches: query.includes("reduced-motion") && reduced,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
  const svg = globalThis.SVGElement?.prototype as unknown as Record<string, unknown>;
  svg.getBBox ??= () => ({ x: 0, y: 0, width: 0, height: 0 });
  svg.getScreenCTM ??= () => null;
  svg.getComputedTextLength ??= () => 0;
  const svgRoot = globalThis.SVGSVGElement?.prototype as unknown as Record<string, unknown>;
  const length = { baseVal: { value: 0 } };
  svgRoot.width ??= length;
  svgRoot.height ??= length;
});

let root: Root | null = null;
let host: HTMLElement;

/** The app on an empty page, for a reader who does or doesn't want movement. */
async function start(still: boolean, embed?: EmbedProps) {
  await act(async () => root?.unmount());
  reduced = still;
  document.body.replaceChildren();
  host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<App embed={embed} />);
  });
}

beforeEach(() => start(true));

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  Object.assign(gpu, { available: false, starts: true });
  Object.assign(worker, { waits: false, asked: [], todo: [], settles: true, script: null });
});

/** One thing done to the app, as a click would do it. */
const go = (what: () => unknown) => act(async () => void (await what()));

async function exportImage(format: "png" | "svg") {
  await go(() => sidebar().onExportImage());
  const dialog = host.querySelector("dialog")!;
  const select = dialog.querySelector("select")!;
  await act(async () => {
    select.value = format;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => dialog.querySelector<HTMLElement>("button[type=submit]")!.click());
  expect(host.querySelector("dialog")).toBeNull();
}
const wait = (ms: number) => go(() => new Promise((done) => setTimeout(done, ms)));

const NAMES = ["ana", "ben", "cat", "dan", "eve", "fay"];
const EDGES = ["ana,ben,1", "ben,cat,2", "cat,dan,3", "dan,ana,4", "dan,eve,5", "eve,fay,6"];
const csv = (rows: string[] = EDGES) =>
  new File([["Person,Friend,Weight", ...rows].join("\n")], "friends.csv", { type: "text/csv" });

type Places = Record<string, { x: number; y: number }>;

/** Open a file, and see it through until it is the document on stage. */
async function open(file: File) {
  const before = sidebar().doc;
  await go(() => sidebar().onFile(file));
  await vi.waitFor(async () => {
    await wait(1);
    expect(sidebar().doc).not.toBe(before);
  });
}

/** Where every node on stage is, off the objects the marks are drawn from. */
function places(): Places {
  const at: Places = {};
  for (const mark of host.querySelectorAll(".graph-canvas [data-nodes] circle")) {
    const node = (mark as unknown as { __data__: GraphNode }).__data__;
    at[node.id] = { x: node.x ?? NaN, y: node.y ?? NaN };
  }
  return at;
}

function expectSamePlaces(now: Places, then: Places, digits = 1) {
  expect(Object.keys(now).sort()).toEqual(Object.keys(then).sort());
  for (const [id, at] of Object.entries(then)) {
    expect(now[id].x, `${id} x`).toBeCloseTo(at.x, digits);
    expect(now[id].y, `${id} y`).toBeCloseTo(at.y, digits);
  }
}

const saved = (format: ExportFormat): File => {
  const input = sidebar().exportInput();
  if (!input) throw new Error("Nothing is open.");
  const file = exportAs(format, input);
  return new File([file.content], file.name, { type: file.mime });
};

const EXTREMES: ColumnStep = {
  id: "strong",
  enabled: true,
  kind: "column",
  table: "edges",
  column: "Weight",
  op: { kind: "range", min: 3, max: null },
};
type ColumnStep = Extract<ComponentProps<typeof Sidebar>["chain"][number], { kind: "column" }>;

test.each(["workspace", "gexf", "dot"] as const)(
  "a graph saved as %s opens as it was laid out",
  async (format) => {
    await open(csv());
    const before = places();
    expect(Object.keys(before).sort()).toEqual(NAMES);

    const file = saved(format);
    const { positions } = await parseText(await file.text(), file.name);
    expect([...(positions ?? new Map()).keys()].sort()).toEqual(NAMES);

    await go(() => sidebar().onClear());
    await open(file);
    expectSamePlaces(places(), before);
  },
);

test("a saved layout is not run again when it opens, however long it is watched", async () => {
  await open(csv());
  // Two nodes put on top of each other, which a layout would push apart.
  const workspace = JSON.parse(await saved("workspace").text());
  workspace.positions.ana = { x: 5, y: 5 };
  workspace.positions.ben = { x: 6, y: 5 };
  const file = new File([JSON.stringify(workspace)], "stacked.ngv.json");

  for (const still of [true, false]) {
    await start(still);
    await open(file);
    await wait(120);
    expectSamePlaces(places(), workspace.positions, 6);
  }
});

test("a layout saved half way through is saved where it had got to", async () => {
  await start(false);
  await open(csv());
  await wait(60);
  const file = saved("workspace");
  const before = places();
  const { positions } = await parseText(await file.text(), file.name);
  expectSamePlaces(Object.fromEntries(positions ?? []), before);
});

test("a link carries the layout to about a pixel", async () => {
  await open(csv());
  const before = places();
  const link = await sidebar().buildLink();
  const source = readUrlSource(link ?? "");
  if (source?.kind !== "data") throw new Error("That link holds no graph.");
  const { positions } = await parseText(await decodePayload(source.payload), "link");
  expectSamePlaces(Object.fromEntries(positions ?? []), before, 0);
});

test("nodes a filter is hiding are saved where they last were", async () => {
  await open(csv());
  const before = places();
  await go(() => sidebar().onChainChange([EXTREMES]));
  const shown = places();
  expect(Object.keys(shown).sort()).toEqual(["ana", "cat", "dan", "eve", "fay"]);

  const file = saved("workspace");
  await go(() => sidebar().onClear());
  await open(file);
  expectSamePlaces(places(), shown);

  // And from the reopened file too, where the hidden one was never on stage.
  const again = JSON.parse(await saved("workspace").text());
  expectSamePlaces(again.positions, { ...shown, ben: before.ben });
  for (const format of ["gexf", "dot"] as const) {
    const text = saved(format);
    const { positions } = await parseText(await text.text(), text.name);
    expectSamePlaces(Object.fromEntries(positions ?? []), { ...shown, ben: before.ben });
  }
});

test("a node one file hides does not get the place of its namesake in the last", async () => {
  await open(csv());
  const workspace = JSON.parse(await saved("workspace").text());
  delete workspace.positions;
  workspace.chain = [EXTREMES];
  await open(new File([JSON.stringify(workspace)], "again.ngv.json"));

  const { positions } = JSON.parse(await saved("workspace").text());
  expect(Object.keys(positions).sort()).toEqual(["ana", "cat", "dan", "eve", "fay"]);
});

/** The view's own transform, as it stands on the drawing. */
const camera = () => host.querySelector(".graph-canvas svg > g")?.getAttribute("transform");

/** Do something, and give whatever waits on it a moment. */
async function edit(what: () => unknown) {
  await go(what);
  await wait(20);
}

/** Everything put where a reader might have dragged it, with nothing running. */
async function openArranged(rows = EDGES, change: (workspace: any) => void = () => {}) {
  await open(csv(rows));
  const workspace = JSON.parse(await saved("workspace").text());
  Object.keys(workspace.positions).forEach((id, i) => {
    workspace.positions[id] = { x: i * 90, y: (i % 2) * 70 };
  });
  change(workspace);
  await open(new File([JSON.stringify(workspace)], "arranged.ngv.json"));
  return places();
}

test.each([
  [
    "duplicating a column",
    () => table().onBulkEdit("x", (d) => duplicateColumn(d, "edges", "Weight")),
  ],
  ["a cell that changes no node or link", () => table().onEditCell("edges", 0, "Weight", 50)],
  ["computing a metric", () => sidebar().onCompute(["degree"], DEFAULT_METRIC_OPTIONS)],
])("%s moves neither the nodes nor the view", async (_what, act) => {
  const before = await openArranged();
  const view = camera();
  await edit(act);
  expectSamePlaces(places(), before, 9);
  expect(camera()).toBe(view);
});

test("no change to the columns moves the nodes or the view, and nor does taking it back", async () => {
  const before = await openArranged(EDGES, (w) => {
    w.layout = "forceatlas2";
    w.layoutParams = { weightColumn: "Weight" };
  });
  const view = camera();
  const steps: [string, () => unknown][] = [
    ["rename the weight", () => table().onRenameColumn("edges", "Weight", "Strength")],
    ["undo it", () => table().onUndo()],
    ["duplicate it", () => table().onBulkEdit("x", (d) => duplicateColumn(d, "edges", "Weight"))],
    ["undo that", () => table().onUndo()],
    ["compute", () => sidebar().onCompute(["degree"], DEFAULT_METRIC_OPTIONS)],
    ["undo the metric", () => table().onUndo()],
    ["redo it", () => table().onRedo()],
    ["clear the computed columns", () => sidebar().onClearComputed()],
    ["delete the weight", () => table().onDeleteColumn("edges", "Weight")],
    ["undo the last", () => table().onUndo()],
  ];
  const moved: string[] = [];
  for (const [what, act] of steps) {
    await edit(act);
    await wait(20);
    const now = places();
    if (camera() !== view || Object.keys(before).some((id) => now[id].x !== before[id].x)) {
      moved.push(what);
      break;
    }
  }
  expect(moved).toEqual([]);
});

test("the map stays where it is when a column of its coordinates changes name", async () => {
  const before = await openArranged(EDGES, (w) => {
    w.layout = "geo";
    w.layoutParams = { latColumn: "Lat", lonColumn: "Lon" };
    w.doc.nodes.columns.push({ name: "Lat", type: "number" }, { name: "Lon", type: "number" });
    w.doc.nodes.rows.forEach((row: any, i: number) => Object.assign(row, { Lat: i, Lon: i * 2 }));
  });
  await edit(() => table().onRenameColumn("nodes", "Lat", "North"));
  expect(sidebar().layoutParams.latColumn).toBe("North");
  expectSamePlaces(places(), before, 9);
  await edit(() => table().onUndo());
  expectSamePlaces(places(), before, 9);
  await edit(() => table().onEditCell("nodes", 0, "Lat", 9));
  expect(places().ana).not.toEqual(before.ana);
});

test("a cell the sizes are read from resizes its node where it stands", async () => {
  const before = await openArranged(EDGES, (w) => (w.style.nodeSize = "column:Weight"));
  const radius = () =>
    [...host.querySelectorAll("[data-nodes] circle")].map((c) => Number(c.getAttribute("r")));
  const was = radius();
  await edit(() => table().onEditCell("edges", 5, "Weight", 500));
  expect(radius()).not.toEqual(was);
  expectSamePlaces(places(), before, 9);
});

test("whether the edges have a direction is changed where the nodes stand", async () => {
  const before = await openArranged([...EDGES, "ben,ana,7"], () => {});
  const view = camera();
  const drawn = () => host.querySelectorAll("[data-links] path").length;
  expect(drawn()).toBe(7);
  await edit(() => sidebar().onDirectedChange(false));
  expect(drawn()).toBe(6);
  expectSamePlaces(places(), before, 9);
  await edit(() => sidebar().onDirectedChange(true));
  expect(drawn()).toBe(7);
  expectSamePlaces(places(), before, 9);
  expect(camera()).toBe(view);
});

test("adding and deleting nodes and links leaves the rest where they are", async () => {
  const before = await openArranged();
  const view = camera();
  const { ben: _ben, ...others } = before;

  await edit(() =>
    table().onBulkEdit("a link", (d) => setCell(addRow(d, "edges"), "edges", 6, "Person", "ana")),
  );
  await edit(() => table().onEditCell("edges", 6, "Friend", "gus"));
  const { gus, ...rest } = places();
  expectSamePlaces(rest, before, 9);
  // Beside the only one it is joined to, and on top of nobody.
  expect(Math.hypot(gus.x - before.ana.x, gus.y - before.ana.y)).toBeLessThan(120);
  for (const at of Object.values(rest)) {
    expect(Math.hypot(gus.x - at.x, gus.y - at.y)).toBeGreaterThan(20);
  }

  await edit(() => table().onUndo());
  await edit(() => table().onUndo());
  await edit(() => table().onBulkEdit("ben", (d) => deleteRows(d, "nodes", [1])));
  expectSamePlaces(places(), others, 9);
  await edit(() => table().onUndo());
  expectSamePlaces(places(), before, 9);

  await edit(() => table().onEditCell("nodes", 1, "Id", "bea"));
  expectSamePlaces(places(), { ...others, bea: before.ben }, 9);
  expect(camera()).toBe(view);
});

test("a renamed node keeps its place whatever else had that name", async () => {
  const before = await openArranged();
  const { ben, cat: _, ...others } = before;
  await edit(() => table().onBulkEdit("cat", (d) => deleteRows(d, "nodes", [2])));
  await edit(() => table().onEditCell("nodes", 1, "Id", "cat"));
  expectSamePlaces(places(), { ...others, cat: ben }, 9);

  await edit(() => table().onUndo());
  await edit(() => table().onUndo());
  const { cat: again, ...rest } = places();
  expectSamePlaces(rest, { ...others, ben }, 9);
  expect(Math.hypot(again.x - ben.x, again.y - ben.y)).toBeGreaterThan(20);
});

test.each(["", "ben"])(
  "a hidden node keeps its place under another name (pinned: %s)",
  async (pin) => {
    await openArranged(EDGES, (w) => (w.pinned = pin === "" ? [] : [pin]));
    const placesSaved = async () => JSON.parse(await saved("workspace").text()).positions as Places;
    await edit(() => sidebar().onChainChange([EXTREMES]));
    const shown = places();
    const { ben, ...others } = await placesSaved();
    expect(shown.ben).toBeUndefined();

    await edit(() => table().onEditCell("nodes", 1, "Id", "bea"));
    expectSamePlaces(places(), shown, 9);
    expectSamePlaces(await placesSaved(), { ...others, bea: ben }, 9);

    await edit(() => table().onUndo());
    expectSamePlaces(places(), shown, 9);
    expectSamePlaces(await placesSaved(), { ...others, ben }, 9);

    // Merged into another, it goes by that one's place, and gets its own back.
    await edit(() => table().onEditCell("nodes", 1, "Id", "ana"));
    await edit(() => table().onUndo());
    expectSamePlaces(await placesSaved(), { ...others, ben }, 9);
  },
);

test.each([1, 4])(
  "a file with the places of %i pinned nodes alone lays out the rest",
  async (n) => {
    await openArranged(EDGES, (w) => {
      w.layout = "grid";
      delete w.positions;
    });
    const grid = places();
    const pinned = NAMES.slice(0, n);
    const before = await openArranged(EDGES, (w) => {
      w.layout = "grid";
      w.pinned = pinned;
      w.positions = Object.fromEntries(pinned.map((id, i) => [id, { x: 500 + i * 60, y: 300 }]));
    });
    for (const [i, id] of NAMES.entries()) {
      const at = i < n ? { x: 500 + i * 60, y: 300 } : grid[id];
      expect(before[id].x, id).toBeCloseTo(at.x, 0);
      expect(before[id].y, id).toBeCloseTo(at.y, 0);
    }
  },
);

test("a notebook hears of the pins and of a script's places while the rest are under way", async () => {
  const before = await openArranged(EDGES, (w) => (w.pinned = ["ben"]));
  const { workspace: initial } = parseWorkspace(await saved("workspace").text(), "Graph");
  type Report = Parameters<NonNullable<EmbedProps["onChange"]>>[0];
  const reports: Report[] = [];
  await start(false, { initial, onChange: (changed) => reports.push(changed) });
  await wait(300);
  const last = () => Object.fromEntries(Object.entries(reports.at(-1)?.positions ?? {}));

  await go(() => sidebar().onLayoutChange("grid"));
  await wait(300);
  expect(reports.at(-1)?.view?.layout).toBe("grid");
  expectSamePlaces(last(), { ben: before.ben });

  // One pinned on the way is where it was put, with a change that moves nothing.
  await pin("eve");
  await wait(300);
  expect(reports.at(-1)?.view?.pinned).toEqual(["ben", "eve"]);
  expectSamePlaces(last(), { ben: before.ben, eve: places().eve });

  worker.script = Object.fromEntries(NAMES.map((id, i) => [id, { x: i * 100, y: 40 }]));
  const placed = { ...(worker.script as Places), ben: before.ben, eve: places().eve };
  await go(() => sidebar().onScript({ code: "", mode: "layout", column: "" }));
  await wait(300);
  expect(reports.at(-1)?.view?.layout).toBe("script");
  expectSamePlaces(last(), placed);
  // And of the next one, which changes nothing else.
  for (const at of Object.values(worker.script as Places)) at.y = 90;
  await go(() => sidebar().onScript({ code: "", mode: "layout", column: "" }));
  await wait(300);
  expect(last().ana).toEqual({ x: 0, y: 90 });
});

test("a notebook hears where a node was pinned before the layout is at rest", async () => {
  const before = await openArranged();
  const { workspace: initial } = parseWorkspace(await saved("workspace").text(), "Graph");
  const reports: Places[] = [];
  await start(false, {
    initial,
    onPositions: (at) => reports.push(at),
    onChange: ({ positions }) => positions && reports.push(positions),
  });
  await wait(300);
  expectSamePlaces(reports.at(-1)!, before);
  await click(host.querySelector('[title="Runs the layout again from where the nodes are"]'));
  await wait(100);
  await pin("ben");
  const at = places().ben;
  await wait(300);
  expect(Math.hypot(at.x - before.ben.x, at.y - before.ben.y)).toBeGreaterThan(5);
  expectSamePlaces(reports.at(-1)!, { ...before, ben: at });
});

test("a notebook hears where the nodes are after an edit made with the layout at rest", async () => {
  await openArranged();
  const { workspace: initial } = parseWorkspace(await saved("workspace").text(), "Graph");
  const reports: Places[] = [];
  await start(true, { initial, onPositions: (at) => reports.push(at) });
  await wait(300);
  expect(reports).toHaveLength(1);

  await go(() => table().onEditCell("nodes", 1, "Id", "bea"));
  await go(() => table().onEditCell("nodes", 1, "Id", "bee"));
  await wait(300);
  expect(reports).toHaveLength(2);
  const { ben, ...others } = reports[0];
  expectSamePlaces(reports[1], { ...others, bee: ben }, 9);
});

test("an edit in the middle of a layout does not stop it", async () => {
  await start(false);
  await open(csv());
  await wait(100);
  await go(() => table().onEditCell("edges", 0, "Weight", 50));
  const then = places();
  await wait(100);
  expect(places().ana).not.toEqual(then.ana);
});

test("a filter still lays out what it leaves, and so does a projection", async () => {
  const before = await openArranged();
  await edit(() => sidebar().onChainChange([EXTREMES]));
  expect(places().cat).not.toEqual(before.cat);

  await openArranged(["ana,chess,1", "ben,chess,2", "ben,rugby,3", "cat,rugby,4", "ana,rugby,5"]);
  const arranged = places();
  await edit(() => sidebar().onProject("source"));
  expect(Object.keys(places()).sort()).toEqual(["ana", "ben", "cat"]);
  expect(places().ana).not.toEqual(arranged.ana);
});

test("a node goes to its new coordinates on the map", async () => {
  await openArranged();
  await edit(async () => {
    table().onBulkEdit("coordinates", (d) => ({
      ...d,
      nodes: {
        ...d.nodes,
        columns: [
          ...d.nodes.columns,
          { name: "Lat", type: "number" },
          { name: "Lon", type: "number" },
        ],
        rows: d.nodes.rows.map((r, i) => ({ ...r, Lat: i * 5, Lon: i * i })),
      },
    }));
  });
  await edit(() => sidebar().onLayoutChange("geo"));
  const before = places();
  await edit(() => table().onEditCell("nodes", 2, "Lat", 24));
  expect(places().cat.y).not.toBeCloseTo(before.cat.y, 0);
  expect(places().fay.x).toBeCloseTo(before.fay.x, 0);
});

/** The stage measured, narrower while the information panel has its column. */
function measured() {
  const wide = () => (host.querySelector(".app-stats-collapsed") ? 1000 : 600);
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(wide);
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500);
  onTestFinished(() => {
    width.mockRestore();
    height.mockRestore();
  });
}

const app = () => host.querySelector(".app") as HTMLElement;
const markOf = (id: string) =>
  [...host.querySelectorAll(".graph-canvas [data-nodes] circle")].find(
    (mark) => (mark as unknown as { __data__: GraphNode }).__data__.id === id,
  ) as Element;
const click = (element: Element | null) =>
  go(() => element?.dispatchEvent(new MouseEvent("click", { bubbles: true })));

/** Pin a node where it is, by the button on its card. */
async function pin(id: string) {
  await click(markOf(id));
  await click(host.querySelector(".insp-pin"));
}

/** Where a node shows on the stage, and at what scale. */
function onStage(id: string) {
  const [, x, y, k] = camera()?.match(/translate\((.+?),(.+?)\) scale\((.+?)\)/) ?? [];
  const at = places()[id];
  return { x: Number(x) + at.x * Number(k), y: Number(y) + at.y * Number(k), k: Number(k) };
}

/** Pick a node out of the find box, which zooms in on it. */
async function find(name: string) {
  const input = host.querySelector(".node-search input") as HTMLInputElement;
  await go(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await go(() =>
    host
      .querySelector(".node-search [role=option]")
      ?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
  );
}

test("finding a node puts it in the middle of what the panel leaves", async () => {
  measured();
  await openArranged();
  await go(() => (host.querySelector(".stats-toggle") as HTMLElement).click());
  expect(app().className).toContain("app-stats-collapsed");
  for (const id of ["fay", "ana"]) {
    await find(id);
    expect(app().className).not.toContain("app-stats-collapsed");
    expect(onStage(id).x).toBeCloseTo(300);
    expect(onStage(id).y).toBeCloseTo(250);
  }
});

test("a panel over the graph leaves the view as it is, and turning the phone fits it", async () => {
  const phone = { narrow: true, upright: true };
  const told = new Map<(event: object) => void, string>();
  const before = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    ...before(query),
    get matches() {
      if (query.includes("max-width")) return phone.narrow;
      return query.includes("portrait") ? phone.upright : before(query).matches;
    },
    addEventListener: (_: string, tell: () => void) => told.set(tell, query),
    removeEventListener: (_: string, tell: () => void) => told.delete(tell),
  })) as unknown as typeof window.matchMedia;
  onTestFinished(() => void (window.matchMedia = before));
  const change = (to: Partial<typeof phone>) =>
    go(() => {
      Object.assign(phone, to);
      for (const [tell, query] of told) tell({ matches: window.matchMedia(query).matches });
    });
  const size = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
  size.mockImplementation(() => (phone.narrow ? 400 : 1000));
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500);
  onTestFinished(() => {
    size.mockRestore();
    height.mockRestore();
  });
  const toggle = (panel: string) =>
    go(() => host.querySelector<HTMLElement>(`.${panel}-toggle`)!.click());

  await start(true);
  await openArranged();
  await find("cat");
  await toggle("stats");
  const view = camera();
  expect(onStage("cat").x).toBeCloseTo(200);
  for (const panel of ["stats", "drawer", "sidebar"]) {
    for (const _ of ["open", "close"]) {
      await toggle(panel);
      expect(camera(), panel).toBe(view);
    }
  }
  // A node that is picked in the table is still brought into view.
  const { k } = onStage("cat");
  const away = NAMES.find((id) => id in places() && (onStage(id).x < 0 || onStage(id).x > 400))!;
  await go(() => table().onSelect({ kind: "node", id: away }));
  expect(onStage(away)).toMatchObject({ x: expect.closeTo(200), k: expect.closeTo(k) });

  const moved = camera();
  await change({ upright: false });
  const fitted = camera();
  expect(fitted).not.toBe(moved);
  await find("cat");
  await change({});
  expect(camera()).not.toBe(fitted);
  await change({ narrow: false });
  expect(camera()).not.toBe(fitted);
  for (const id of Object.keys(places())) {
    expect([onStage(id).x > 0, onStage(id).x < 1000], id).toEqual([true, true]);
  }
});

test("a graph that arrives out of sight is fitted once it is seen", async () => {
  const Observer = globalThis.ResizeObserver;
  const told = new Set<ResizeObserverCallback>();
  globalThis.ResizeObserver = class extends Observer {
    constructor(callback: ResizeObserverCallback) {
      super(callback);
      told.add(callback);
    }
  };
  let shown = false;
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get");
  width.mockImplementation(() => (shown ? 1000 : 0));
  height.mockImplementation(() => (shown ? 500 : 0));
  onTestFinished(() => {
    globalThis.ResizeObserver = Observer;
    width.mockRestore();
    height.mockRestore();
  });
  const resized = () => go(() => told.forEach((tell) => tell([], {} as ResizeObserver)));

  await start(true);
  await openArranged();
  await resized();
  shown = true;
  await resized();
  const ids = ["ana", "ben", "cat", "dan", "fay"];
  for (const id of ids) {
    const { x, y } = onStage(id);
    expect([x > 0 && x < 1000, y > 0 && y < 500], id).toEqual([true, true]);
  }
  expect(Math.abs(onStage("ana").x - onStage("fay").x)).toBeGreaterThan(200);

  // And a view that the reader chose is left when it goes out of sight and comes back.
  const fitted = camera();
  await find("cat");
  const view = camera();
  expect(view).not.toBe(fitted);
  shown = false;
  await resized();
  shown = true;
  await resized();
  expect(camera()).toBe(view);
});

test("a node at the edge comes into view for the keyboard, and not under a press", async () => {
  measured();
  await openArranged();
  await find("dan");
  const view = camera();
  expect(onStage("ana").x).toBeLessThan(70);
  // A browser lets a press give it the focus without a tabindex, which jsdom doesn't.
  const mark = markOf("ana");
  const focused = async (byKey: boolean) => {
    vi.spyOn(mark, "matches").mockReturnValue(byKey);
    await go(() => mark.dispatchEvent(new FocusEvent("focus")));
  };
  await focused(false);
  expect(camera()).toBe(view);
  await focused(true);
  expect(onStage("ana").x).toBeCloseTo(300);
});

test("selecting leaves the view as it is, whether or not that opens the panel", async () => {
  measured();
  await openArranged();
  const toggle = () => go(() => (host.querySelector(".stats-toggle") as HTMLElement).click());
  if (!app().className.includes("app-stats-collapsed")) await toggle();
  // Zoomed in on one node, since a fitted view would be fitted again unseen.
  await find("cat");
  await find("cat");
  const { k } = onStage("cat");

  const view = camera();
  await click(markOf("dan"));
  expect(sidebar().selectedId).toBe("dan");
  expect(camera()).toBe(view);

  await toggle();
  expect(onStage("cat").x).toBeLessThan(600);
  const fitted = camera();
  expect(fitted).not.toBe(view);
  await click(markOf("cat"));
  expect(app().className).not.toContain("app-stats-collapsed");
  expect(camera()).toBe(fitted);

  // Unless the panel would open over what was picked.
  await toggle();
  expect(onStage("fay").x).toBeGreaterThan(600);
  await click(markOf("fay"));
  expect(onStage("fay").x).toBeCloseTo(300);
  expect(onStage("fay").k).toBeCloseTo(k);
});

test("a node whose picture cannot go in a PNG wears its colour there", async () => {
  await open(csv());
  const file = JSON.parse(await saved("workspace").text());
  file.doc.nodes.columns.push({ name: "Face", type: "text", role: "image" });
  for (const row of file.doc.nodes.rows) row.Face = "https://example.com/face.png";
  file.style.nodeImage = "column:Face";
  await open(new File([JSON.stringify(file)], "faces.ngv.json"));
  const load = [...host.querySelectorAll("button")].find((b) => b.textContent === "Load images");
  // Nobody can answer before it is on the screen.
  await act(() => new Promise<void>((seen) => requestAnimationFrame(() => setTimeout(seen))));
  await click(load ?? null);
  expect(markOf("ana").getAttribute("fill")).toContain("url(");

  const fills: string[] = [];
  const pen = {
    fillStyle: "",
    fill: (path?: unknown) => void (path === undefined && fills.push(pen.fillStyle)),
  };
  const surface = new Proxy(pen, {
    get: (target, name) => (name in target ? target[name as keyof typeof target] : () => {}),
  });
  vi.stubGlobal("Path2D", function Path2D() {
    return surface;
  });
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
  context.mockReturnValue(surface as never);
  const encoded = vi.spyOn(HTMLCanvasElement.prototype, "toBlob");
  encoded.mockImplementation((done) => done(new Blob(["png"])));
  const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  URL.createObjectURL = () => "blob:";
  URL.revokeObjectURL = () => {};
  onTestFinished(() => [context, encoded, link].forEach((spy) => spy.mockRestore()));

  await exportImage("png");
  expect(link).toHaveBeenCalledOnce();
  // Painted once for the preview and once for the file.
  expect(fills).toEqual([...NAMES, ...NAMES].map(() => DEFAULT_COLORS.categorical[0]));
});

test("a preview that can't be drawn says so, and the picture can still be saved", async () => {
  await open(csv());
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  URL.createObjectURL = () => "blob:";
  URL.revokeObjectURL = () => {};
  onTestFinished(() => [context, link].forEach((spy) => spy.mockRestore()));

  await go(() => sidebar().onExportImage());
  const shown = host.querySelector(".image-preview")!;
  await vi.waitFor(() => expect(shown.textContent).toBe("The preview could not be drawn."));
  expect(shown.querySelector("img")).toBeNull();
  await go(() => host.querySelector<HTMLElement>("dialog .btn-quiet")!.click());

  await exportImage("svg");
  expect(link).toHaveBeenCalledOnce();
});

test("a node with no value is drawn neutral, and the legend says what that means", async () => {
  await open(csv());
  const workspace = JSON.parse(await saved("workspace").text());
  workspace.doc.nodes.columns.push({ name: "Score", type: "number" });
  for (const row of workspace.doc.nodes.rows) row.Score = row.Id === "cat" ? null : 50;
  workspace.doc.nodes.rows[0].Score = 70;
  workspace.style.nodeColor = "column:Score";
  await open(new File([JSON.stringify(workspace)], "scores.ngv.json"));

  const legend = () => host.querySelector(".legend")?.textContent;
  expect(legend()).toContain("Score 50 to 70");
  expect(legend()).toContain("No value");
  expect(markOf("cat").getAttribute("fill")).toBe(NEUTRAL);
  expect(markOf("ben").getAttribute("fill")).not.toBe(NEUTRAL);

  const row = workspace.doc.nodes.rows.findIndex((r: { Id: string }) => r.Id === "cat");
  await go(() => table().onEditCell("nodes", row, "Score", 60));
  expect(legend()).not.toContain("No value");

  // With nothing to rank at all, every node is neutral for the same reason.
  await go(() =>
    table().onBulkEdit("clear", (d) =>
      NAMES.reduce((n, _, i) => setCell(n, "nodes", i, "Score", null), d),
    ),
  );
  expect(markOf("ben").getAttribute("fill")).toBe(NEUTRAL);
  expect(legend()).toContain("No value");
  await go(() => sidebar().onStyleChange({ nodeColor: "none" }));
  expect(legend()).toBeUndefined();
});

/** A ring of nodes, twice that many marks, with the places it is laid out in. */
function ring(count: number): File {
  const id = (i: number) => `n${i % count}`;
  const at = (i: number) => (i / count) * Math.PI * 2;
  const rows = Array.from({ length: count }, (_, i) => ({ From: id(i), To: id(i + 1), Note: "" }));
  const doc = {
    name: `ring of ${count}`,
    edges: {
      name: "Edges",
      columns: ["From", "To", "Note"].map((name) => ({ name, type: "text" })),
      rows,
    },
    nodes: {
      name: "Nodes",
      columns: [{ name: "Id", type: "text" }],
      rows: rows.map((r) => ({ Id: r.From })),
    },
    nodeIdColumn: "Id",
    mapping: { source: "From", target: "To", attrs: [] },
    nodesDeclared: true,
  };
  const positions = Object.fromEntries(
    rows.map((r, i) => [r.From, { x: Math.cos(at(i)) * 900, y: Math.sin(at(i)) * 900 }]),
  );
  const file = { format: "network-graph-viewer", version: 1, doc, positions };
  return new File([JSON.stringify(file)], "ring.ngv.json");
}

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label) ?? null;
const drawnBy = () =>
  host.querySelector(".graph-canvas .graph-webgl")
    ? "webgl"
    : host.querySelector(".graph-canvas canvas")
      ? "canvas"
      : host.querySelector(".graph-canvas svg.graph-svg")
        ? "svg"
        : null;

test("the renderer question is asked once for a graph, however much it is edited", async () => {
  gpu.available = true;
  await start(true);
  await open(ring(10_500));
  expect(drawnBy()).toBeNull();
  await click(button("Use Canvas"));
  expect(drawnBy()).toBe("canvas");

  await go(() => table().onEditCell("edges", 3, "Note", "seen"));
  expect(drawnBy()).toBe("canvas");
  expect(host.querySelector(".toast")).toBeNull();

  // The next one is a new question.
  await open(ring(10_501));
  expect(drawnBy()).toBeNull();
  await click(button("Keep Canvas"));
  await go(() => table().onEditCell("edges", 3, "Note", "seen"));
  expect(drawnBy()).toBe("canvas");
});

test("a graph that grows past the question is asked about where it stands", async () => {
  gpu.available = true;
  localStorage.setItem("ngv:renderer", "canvas");
  await start(true);
  await open(ring(9_999));
  const where = async () => JSON.parse(await saved("workspace").text()).positions as Places;
  const before = await where();
  expect(drawnBy()).toBe("canvas");
  expect(host.querySelector(".toast")).toBeNull();

  const longer = (d: GraphDoc) => {
    let next = d;
    for (const id of ["one", "two"]) {
      next = setCell(addRow(next, "edges"), "edges", next.edges.rows.length, "From", "n5");
      next = setCell(next, "edges", next.edges.rows.length - 1, "To", id);
    }
    return next;
  };
  await go(() => table().onBulkEdit("two links", longer));
  expect(drawnBy()).toBe("canvas");
  expect(host.querySelector(".toast")?.textContent).toContain("20,002 nodes and edges");
  const { one: _one, two: _two, ...rest } = await where();
  expectSamePlaces(rest, before, 6);

  await click(host.querySelector<HTMLButtonElement>("[aria-label='Keep the current renderer']"));
  expect(host.querySelector(".toast")).toBeNull();
  expect(drawnBy()).toBe("canvas");
  // The next one to arrive is asked about before it is drawn, as ever.
  await open(ring(10_500));
  expect(drawnBy()).toBeNull();
});

/** A kiosk at an address, and a way for the page around it to send a graph. */
async function kiosk(address: string) {
  const parent = { postMessage: () => {} };
  vi.stubGlobal("parent", parent);
  onTestFinished(() => void vi.stubGlobal("parent", window));
  window.history.replaceState(null, "", address);
  await start(true);
  return async (file: File) => {
    const event = new MessageEvent("message", {
      data: { ngv: 1, type: "load", workspace: await file.text() },
    });
    Object.defineProperty(event, "source", { value: parent });
    await go(() => window.dispatchEvent(event));
    // The library behind WebGL arrives after the scene does.
    await wait(20);
  };
}

test.each([
  { webgl: true, small: "svg", large: "webgl" },
  { webgl: false, small: "svg", large: "canvas" },
])("a kiosk draws a graph of any size without asking", async ({ webgl, small, large }) => {
  gpu.available = webgl;
  const send = await kiosk("/?kiosk=touch");
  await send(ring(10_500));
  expect(host.querySelector(".empty-title")).toBeNull();
  expect(drawnBy()).toBe(large);
  // What suits the last graph is not held against the next one.
  await send(ring(20));
  expect(drawnBy()).toBe(small);
  await send(ring(10_500));
  expect(drawnBy()).toBe(large);
});

test("a kiosk keeps to the renderer its address names", async () => {
  gpu.available = true;
  const send = await kiosk("/?kiosk=touch&renderer=canvas");
  await send(ring(10_500));
  expect(drawnBy()).toBe("canvas");
  await send(ring(20));
  expect(drawnBy()).toBe("canvas");
});

test("a kiosk whose WebGL will not start stays with what does", async () => {
  Object.assign(gpu, { available: true, starts: false });
  const silent = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => silent.mockRestore());
  const send = await kiosk("/?kiosk=touch");
  await send(ring(10_500));
  expect(drawnBy()).toBe("canvas");
  await send(ring(10_501));
  expect(drawnBy()).toBe("canvas");
});

const sizes = () =>
  Object.fromEntries(NAMES.map((id) => [id, Number(markOf(id).getAttribute("r"))]));
const restyle = (patch: Partial<GraphStyle>) => go(() => sidebar().onStyleChange(patch));
/** Let the worker finish the ranking it is holding. */
const finish = () => go(() => worker.todo.shift()?.());
const says = () => [...host.querySelectorAll("[role=status]")].map((n) => n.textContent).join(" ");
const ranked = () => worker.asked.filter((question) => question !== "figures");

test("the picture stays as it was until a centrality has been worked out, and keeps it", async () => {
  await open(csv());
  const before = sizes();
  worker.waits = true;

  await restyle({ nodeSize: "metric:betweenness" });
  expect(sizes()).toEqual(before);
  await wait(450);
  expect(says()).toContain("Working out betweenness…");
  await finish();
  const after = sizes();
  // Dan holds the ring to its tail, so he is on the most ways through.
  expect(Math.max(...Object.values(after))).toBe(after.dan);
  expect(after).not.toEqual(before);
  expect(says()).not.toContain("Working out");

  // A restyle, an edited cell and an undo all leave the network as it was.
  await restyle({ nodeSizeCurve: "linear" });
  await go(() => table().onEditCell("edges", 0, "Weight", 9));
  await restyle({ nodeColor: "metric:betweenness" });
  expect(ranked()).toEqual(["betweenness"]);
  expect(sizes().dan).toBe(after.dan);

  // Another network is another answer. The old one stands in for it, and of
  // the questions a quick run of changes raises only the last one is asked.
  const linear = sizes();
  await go(() => sidebar().onChainChange([EXTREMES]));
  await go(() =>
    sidebar().onChainChange([{ ...EXTREMES, op: { kind: "range", min: 2, max: null } }]),
  );
  await go(() =>
    sidebar().onChainChange([{ ...EXTREMES, op: { kind: "range", min: 4, max: null } }]),
  );
  expect(Number(markOf("dan").getAttribute("r"))).toBe(linear.dan);
  await finish();
  await finish();
  expect(worker.todo).toEqual([]);
  expect(ranked()).toHaveLength(3);
});

test("sizes that come in late do not move a layout that was saved with the graph", async () => {
  await open(csv());
  await restyle({ nodeSize: "metric:betweenness" });
  const file = saved("workspace");
  const before = places();
  await go(() => sidebar().onClear());

  worker.waits = true;
  await open(file);
  expect(new Set(Object.values(sizes())).size).toBe(1);
  expectSamePlaces(places(), before);
  await finish();
  expect(new Set(Object.values(sizes())).size).toBeGreaterThan(1);
  await wait(50);
  expectSamePlaces(places(), before);
});

test("a file with the picture in it waits for the centrality it is drawn by", async () => {
  await open(csv());
  const files: string[] = [];
  const written = vi.spyOn(URL, "createObjectURL");
  written.mockImplementation((blob) => {
    void (blob as Blob).text().then((text) => files.push(text));
    return "blob:";
  });
  const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  onTestFinished(() => [written, link].forEach((spy) => spy.mockRestore()));

  worker.waits = true;
  await restyle({ nodeSize: "metric:betweenness" });
  await go(() => sidebar().onExportData("gexf"));
  await exportImage("svg");
  expect(link).not.toHaveBeenCalled();
  expect(says()).toContain("The file is saved once that is done.");
  // One that holds the tables and the style has nothing to wait for.
  await go(() => sidebar().onExportData("workspace"));
  expect(link).toHaveBeenCalledTimes(1);

  await finish();
  await vi.waitFor(() => expect(files).toHaveLength(3));
  const dan = String(sizes().dan);
  expect(files.find((text) => text.includes("<gexf"))).toContain(`viz:size value="${dan}"`);
  expect(files.find((text) => text.includes("<svg"))).toContain(`r="${dan}"`);

  // Unless another graph takes its place first.
  await restyle({ nodeSize: "metric:closeness" });
  await go(() => sidebar().onExportData("gexf"));
  await open(csv(["ana,ben,1", "ben,cat,2"]));
  await finish();
  await wait(20);
  expect(files).toHaveLength(3);
});

test("a ranking that ran out of time says so where its colours are explained", async () => {
  await open(csv());
  worker.settles = false;
  await restyle({ nodeColor: "metric:eigenvector" });
  expect(host.querySelector(".legend")?.textContent).toContain("(did not settle)");
  expect(host.querySelector(".toast-stack")?.textContent).toContain(
    "Eigenvector did not settle in the time allowed, so its ranking may be off.",
  );
});

test("the network figures are only worked out for a panel that is open", async () => {
  const figures = () => worker.asked.filter((question) => question === "figures").length;
  const toggle = () => go(() => (host.querySelector(".stats-toggle") as HTMLElement).click());
  await open(csv());
  expect(app().className).not.toContain("app-stats-collapsed");
  expect(figures()).toBe(1);

  await go(() => table().onEditCell("edges", 0, "Weight", 9));
  expect(figures()).toBe(1);
  await toggle();
  await go(() => sidebar().onChainChange([EXTREMES]));
  expect(figures()).toBe(1);
  await toggle();
  expect(figures()).toBe(2);
});
