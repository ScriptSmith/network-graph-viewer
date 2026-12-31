/**
 * @vitest-environment jsdom
 *
 * The app as a reader has it: the real panels, the real table, the real canvas
 * and the real worker, reached by the names on the buttons and judged by what
 * the window then says. What a single part does with its props is tested beside
 * that part. This is for what only shows when they are all in one window.
 */
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "./App";
import savedByOldVersion from "./fixtures/v0.3.0.ngv.json?raw";

/** The worker runs what a browser's would, on this thread, and can be held up. */
const worker = vi.hoisted(() => ({ held: null as Promise<void> | null }));

vi.mock("#worker", async () => {
  const page = new EventTarget();
  const inside = Object.assign(new EventTarget(), {
    postMessage: (data: unknown) =>
      page.dispatchEvent(new MessageEvent("message", { data: structuredClone(data) })),
  });
  vi.stubGlobal("self", inside);
  await import("./workers/compute.worker");
  vi.stubGlobal("self", window);
  const postMessage = async (request: unknown) => {
    const data = structuredClone(request);
    await worker.held;
    inside.dispatchEvent(new MessageEvent("message", { data }));
  };
  return { spawnComputeWorker: () => Object.assign(page, { postMessage, terminate() {} }) };
});

/** A file of a few hundred rows is a large one here, and is read in memory. */
vi.mock("./lib/source/limits", () => ({ WORKING_SET_LIMIT: 100 }));
vi.mock("#duckdb", async () => {
  const { nativeSource } = await import("./lib/source/native");
  const { parseFile } = await import("./lib/parse");
  return { duckdbSource: async (file: File) => nativeSource(await parseFile(file)) };
});

vi.mock("./render", async (original) => ({
  ...(await original<typeof import("./render")>()),
  webglSupported: () => true,
}));
vi.mock("@cosmos.gl/graph", () => ({
  Graph: class {
    constructor() {
      const answers: Record<string, unknown> = {
        ready: Promise.resolve(),
        then: undefined,
        getZoomLevel: () => 1,
        getPointPositions: () => [],
        spaceToScreenPosition: () => [0, 0],
        screenToSpacePosition: () => [0, 0],
      };
      return new Proxy(this, {
        get: (_, name) => (Object.hasOwn(answers, name) ? answers[name as string] : () => {}),
      });
    }
  },
}));

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // Asking for less movement has a layout run out at once.
  window.matchMedia = ((query: string) =>
    ({
      matches: query.includes("reduced-motion"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
  // The table draws the rows there is room for, and here nothing has a size.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(600);
  const svg = SVGElement.prototype as unknown as Record<string, unknown>;
  svg.getBBox ??= () => ({ x: 0, y: 0, width: 0, height: 0 });
  svg.getScreenCTM ??= () => null;
  svg.getComputedTextLength ??= () => 0;
  const svgRoot = SVGSVGElement.prototype as unknown as Record<string, unknown>;
  const length = { baseVal: { value: 0 } };
  svgRoot.width ??= length;
  svgRoot.height ??= length;
});

let root: Root;
let host: HTMLElement;

beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<App />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  worker.held = null;
});

const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

/** Watch the window until it says what it should. */
async function until(check: () => void) {
  for (const started = performance.now(); ;) {
    await wait(2);
    try {
      return check();
    } catch (e) {
      if (performance.now() - started > 3000) throw e;
    }
  }
}

const words = (el: Element | null | undefined) => el?.textContent?.trim() ?? "";
const nameOf = (el: Element) => el.getAttribute("aria-label") ?? words(el);

function only<T extends Element>(all: Iterable<T>, name: string, called = nameOf): T {
  const found = [...all].filter((el) => called(el) === name);
  if (found.length !== 1) throw new Error(`${found.length} things here are called "${name}"`);
  return found[0];
}

/** One step of the sidebar, by its heading without the figures around it. */
const step = (name: string) =>
  only(host.querySelectorAll(".step"), name, (el) =>
    words(el.querySelector("h2")).replace(/^\d+\s*|\s*\d+$/g, ""),
  );
const drawer = () => host.querySelector(".drawer")!;

const button = (name: string, within: ParentNode = document) =>
  only(within.querySelectorAll<HTMLButtonElement>("button"), name);

async function press(name: string, within?: ParentNode) {
  const target = button(name, within);
  if (target.disabled) throw new Error(`"${name}" cannot be pressed`);
  await act(async () => target.click());
}

/** The control a label stands over. */
const field = (name: string) =>
  only(host.querySelectorAll("label.field, label.check-item"), name, (el) =>
    words(el.querySelector(".field-label, .check-name")),
  ).querySelector<HTMLInputElement | HTMLSelectElement>("input, select")!;

const chosen = (name: string) => {
  const select = field(name) as HTMLSelectElement;
  return words(select.selectedOptions[0]);
};

async function choose(name: string, option: string) {
  const select = field(name) as HTMLSelectElement;
  await act(async () => {
    select.value = only(select.options, option).value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Hand a file to one of the sidebar's two pickers. */
async function hand(file: File, picker = "Upload a spreadsheet") {
  const input = only(host.querySelectorAll<HTMLInputElement>("input[type=file]"), picker);
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
}

async function open(file: File) {
  await hand(file);
  await until(() => expect(words(host.querySelector(".file-name"))).toBe(file.name));
}

/** The table's own undo button, which is named after what it would take back. */
async function undo() {
  const named = [...drawer().querySelectorAll("button")].map(nameOf);
  await press(named.find((name) => name.startsWith("Undo ")) ?? "Undo", drawer());
}

const HEADER = "Person,Friend,Weight,Kind";
const ROWS = ["ana,ben,1,work", "ben,cat,2,work", "cat,dan,3,home", "dan,ana,4,home"];
const csv = (rows = ROWS, name = "friends.csv") => new File([[HEADER, ...rows].join("\n")], name);

/** Turn the drawer to one of its tables, and say how many rows its tab counts. */
async function showTable(name: "Edges" | "Nodes") {
  const tab = [...drawer().querySelectorAll<HTMLElement>("[role=tab]")].find((el) =>
    words(el).startsWith(name),
  )!;
  await act(async () => tab.click());
  return Number(words(tab.querySelector(".drawer-tab-count")));
}

/** The rows of the table on screen, cell by cell, without the buttons in them. */
const tableRows = () =>
  [...drawer().querySelectorAll("tbody tr.dt-row")].map((row) =>
    [...row.querySelectorAll("td:not(.dt-gutter)")]
      .map((cell) => words(cell.querySelector(".dt-node-text") ?? cell))
      .join(","),
  );
const tableHeads = () => [...drawer().querySelectorAll(".dt-sort")].map(words);

/** Rewrite one cell the way a reader does: double click, type, press Enter. */
async function editCell(row: string, column: string, text: string) {
  const at = tableRows().indexOf(row);
  if (at < 0) throw new Error(`No row reads ${row}`);
  const cells = drawer().querySelectorAll("tbody tr.dt-row")[at].querySelectorAll("td");
  const cell = cells[1 + tableHeads().findIndex((head) => head.startsWith(column))];
  await act(async () => cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  const input = cell.querySelector("input")!;
  await type(input, text);
  await act(async () => input.blur());
}

/** A figure off the information panel's tiles. */
const tile = (name: string) =>
  words(
    only(host.querySelectorAll(".stat-tile"), name, (el) =>
      words(el.querySelector(".stat-label")),
    ).querySelector(".stat-value"),
  );

const marks = () => [
  ...host.querySelectorAll<SVGCircleElement>(".graph-canvas:not(.ambient) [data-nodes] circle"),
];
/** The names of the nodes on the canvas, as a screen reader is told them. */
const drawn = () => marks().map((mark) => nameOf(mark).split(",")[0]);
/** Where each node on the canvas is. */
const places = () => {
  const at = (mark: Element, axis: string) => Number(mark.getAttribute(axis));
  return marks().map((mark, i) => ({ id: drawn()[i], x: at(mark, "cx"), y: at(mark, "cy") }));
};

const layouts = () => [...step("Layout").querySelectorAll(".radio-item")];
const layoutName = (el: Element) => words(el.querySelector(".radio-name"));
const layoutChosen = () => layoutName(layouts().find((el) => el.querySelector("input:checked"))!);

/** What the message over the graph says, good news or bad. */
const message = () => words(host.querySelector(".toast span"));
const filters = () =>
  [...step("Filter").querySelectorAll(".chain-step")].map((el) =>
    [".chain-name", ".chain-count"].map((part) => words(el.querySelector(part))).join(": "),
  );
const legend = () =>
  [...host.querySelectorAll(".legend button")].map(nameOf).filter((name) => !/^Hide/.test(name));

/** Every file the app hands the browser to save, in the order it does. */
function downloads(): File[] {
  const files: File[] = [];
  let blob: Blob;
  URL.createObjectURL = (made) => {
    blob = made as Blob;
    return "blob:";
  };
  URL.revokeObjectURL = () => {};
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
  click.mockImplementation(function (this: HTMLAnchorElement) {
    files.push(new File([blob], this.download));
  });
  onTestFinished(() => click.mockRestore());
  return files;
}

test("a file opens with the same counts wherever the window gives them", async () => {
  await open(csv([...ROWS, "dan,eve,,home"]));

  expect(words(host.querySelector(".file-meta"))).toBe("5 edge rows · 5 nodes");
  expect([tile("nodes"), tile("edges")]).toEqual(["5", "5"]);
  expect(drawn().sort()).toEqual(["ana", "ben", "cat", "dan", "eve"]);
  expect(tableRows()).toEqual([...ROWS, "dan,eve,,home"]);
  expect(await showTable("Nodes")).toBe(5);
  expect(tableRows()).toEqual(["ana", "ben", "cat", "dan", "eve"]);
  expect(message()).toBe("");
});

test("a column renamed in the table keeps its filter and its colours, and undo gives it back", async () => {
  await open(csv());
  await choose("Color edges by", "Kind");
  expect(legend()).toEqual(["work", "home"]);
  await press("home", host.querySelector(".legend")!);

  const filtered = (column: string) => {
    expect(chosen("Color edges by")).toBe(column);
    expect(filters()).toEqual([`${column}: 3n · 2e`]);
    expect([tile("nodes"), tile("edges")]).toEqual(["3", "2"]);
    expect(drawn().sort()).toEqual(["ana", "cat", "dan"]);
    expect(tableHeads()).toEqual(["Person", "Friend", "Weight", column]);
  };
  filtered("Kind");

  await press("Edit the Kind column");
  await press("Rename column…");
  await type(document.querySelector<HTMLInputElement>(".dt-col-pop .cm-input")!, "Relation");
  await press("Rename");
  filtered("Relation");

  await undo();
  filtered("Kind");
});

test("a cell typed over stays typed over when the file behind it is updated", async () => {
  await open(csv());
  await editCell("ana,ben,1,work", "Kind", "school");
  await editCell("cat,dan,3,home", "Weight", "30");
  const edited = ["ana,ben,1,school", "ben,cat,2,work", "cat,dan,30,home", "dan,ana,4,home"];
  expect(tableRows()).toEqual(edited);

  const fresh = ["ana,ben,11,work", "ben,cat,12,work", "cat,dan,13,home", "dan,eve,14,home"];
  await hand(csv(fresh), "Update the data from a file");
  await until(() => expect(message()).toContain("your 2 edits kept"));
  expect(tableRows()).toEqual([
    "ana,ben,11,school",
    "ben,cat,12,work",
    "cat,dan,30,home",
    "dan,eve,14,home",
  ]);
  expect(drawn().sort()).toEqual(["ana", "ben", "cat", "dan", "eve"]);

  await undo();
  expect(tableRows()).toEqual(edited);
  await undo();
  await undo();
  expect(tableRows()).toEqual(ROWS);
  expect(button("Nothing to undo").disabled).toBe(true);
});

test("a projection takes the place of the graph, and undo puts the graph back", async () => {
  const bought = ["ana,bread,1,shop", "ben,bread,1,shop", "ben,milk,1,shop", "cat,milk,1,shop"];
  await open(csv(bought));
  await press("Keep sources");
  expect(drawn().sort()).toEqual(["ana", "ben", "cat"]);
  expect([tile("nodes"), tile("edges")]).toEqual(["3", "2"]);

  await undo();
  expect(tableRows()).toEqual(bought);
  expect(drawn().sort()).toEqual(["ana", "ben", "bread", "cat", "milk"]);
});

test("measures that come back after another file was opened are left out, and it says so", async () => {
  await open(csv());
  let release = () => {};
  worker.held = new Promise((done) => (release = done));
  await press("Run", step("Compute"));
  expect(button("Computing…").disabled).toBe(true);

  await open(csv(["gus,hal,1,work"], "others.csv"));
  await act(async () => release());
  await until(() => expect(words(step("Compute"))).toContain("The data changed while this was"));
  await showTable("Nodes");
  expect(tableHeads()).toEqual(["Id"]);
  expect(tableRows()).toEqual(["gus", "hal"]);

  worker.held = null;
  await press("Run", step("Compute"));
  await until(() => expect(words(step("Compute"))).toContain("Done in"));
  expect(words(step("Compute"))).not.toContain("The data changed");
  expect(tableHeads()).toContain("PageRank");
});

test("a workspace saved from the window opens again as it was left", async () => {
  const files = downloads();
  await open(csv());
  await choose("Color edges by", "Kind");
  await press("home", host.querySelector(".legend")!);
  await editCell("cat,dan,3,home", "Weight", "30");
  // Two layouts in turn, so where the nodes are is not where a fresh run ends.
  for (const name of ["Circle", "Force"]) {
    await act(async () => only(layouts(), name, layoutName).querySelector("input")!.click());
    await wait(20);
  }
  const seen = () => ({
    filters: filters(),
    legend: legend(),
    rows: tableRows(),
    colour: chosen("Color edges by"),
    layout: layoutChosen(),
  });
  const before = seen();
  const stood = places();
  await press("Workspace", step("Export"));
  expect(files.map((file) => file.name)).toEqual(["friends.ngv.json"]);

  await press("Clear", step("Data"));
  expect(host.querySelector(".empty-card")).not.toBeNull();
  await hand(files[0]);
  await until(() => expect(marks()).toHaveLength(3));
  await wait(20);
  expect(seen()).toEqual(before);
  places().forEach(({ id, x, y }, i) => {
    expect(id).toBe(stood[i].id);
    expect(Math.hypot(x - stood[i].x, y - stood[i].y), id).toBeLessThan(0.1);
  });
});

test.each(["SVG", "Canvas", "WebGL"])(
  "every export has the whole graph in it under %s",
  async (renderer) => {
    const files = downloads();
    const written: string[] = [];
    // A pen that only keeps the words it writes, and a picture made of them.
    const pen = new Proxy({} as Record<string | symbol, unknown>, {
      get: (own, name) => {
        if (name === "fillText") return (text: string) => written.push(text);
        if (name === "measureText") return () => ({ width: 10 });
        return own[name] ?? (() => {});
      },
    });
    vi.stubGlobal("Path2D", function Path2D() {
      return pen;
    });
    const context = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(pen as never);
    const encoded = vi.spyOn(HTMLCanvasElement.prototype, "toBlob");
    encoded.mockImplementation((done) => done(new Blob([written.join()])));
    onTestFinished(() => [context, encoded].forEach((spy) => spy.mockRestore()));

    await open(csv());
    await press("View");
    await press(renderer, host.querySelector("[aria-label=Renderer]")!);
    await wait(20);

    const exports = [...step("Export").querySelectorAll(".btn-row button")].map(nameOf);
    expect(exports.includes("SVG")).toBe(renderer === "SVG");
    written.length = 0;
    for (const name of exports) if (name !== "HTML page") await press(name, step("Export"));
    await wait(1);

    const names = ["ana", "ben", "cat", "dan"];
    const saved = Object.fromEntries(files.map((file) => [file.name, file]));
    expect(Object.keys(saved)).toEqual([
      ...(renderer === "SVG" ? ["friends-graph.svg"] : []),
      "friends-graph.png",
      "friends.gexf",
      "friends.graphml",
      "friends.dot",
      "friends.ngv.json",
      "friends-edges.csv",
    ]);
    for (const [file, content] of Object.entries(saved)) {
      const text = await content.text();
      for (const name of names) expect(text, file).toContain(name);
    }
  },
);

test("a workspace saved by version 0.3.0 opens with its work in it, and can be updated", async () => {
  await hand(new File([savedByOldVersion], "friends.ngv.json"));
  await until(() => expect(marks()).toHaveLength(3));
  expect(drawn().sort()).toEqual(["Anna", "cat", "dan"]);
  expect(filters()).toEqual(["Kind: 3n · 2e"]);
  expect(chosen("Color edges by")).toBe("Kind");
  expect(layoutChosen()).toBe("Circle");
  expect(message()).toBe("");

  // The name and the cell it had typed over hold, and its measure is run again.
  const fresh = ["ana,ben,11,work", "cat,dan,13,home", "dan,ana,14,home", "ana,eve,15,home"];
  await hand(csv(fresh), "Update the data from a file");
  await until(() => expect(message()).toContain("edits kept"));
  expect(tableRows()).toEqual(["cat,dan,30,home", "dan,Anna,14,home", "Anna,eve,15,home"]);
  await showTable("Nodes");
  expect(tableHeads()).toEqual(["Id", "Degree", "In-degree", "Out-degree"]);
});

test("a large file opens a piece at a time, and an edit holds while more is read", async () => {
  // A chain of people, of whom the window can hold a hundred rows.
  const rows = Array.from({ length: 150 }, (_, i) => `p${i},p${i + 1},${i},work`);
  await hand(csv(rows, "large.csv"));
  await until(() => expect(host.querySelector(".source-card")).not.toBeNull());
  const card = () => host.querySelector(".source-card")!;
  expect(words(card())).toContain("150 edge rows");
  expect(words(card())).toContain("Too large to open whole.");

  await type(
    card().querySelector<HTMLInputElement>("[aria-label='Find a node to start from']")!,
    "p70",
  );
  await until(() => button("p70", card()));
  await press("p70", card());
  await press("Load", card());
  const near = (from: number, to: number) => rows.slice(from, to);
  await until(() => expect(tableRows()).toEqual(near(69, 71)));

  await editCell("p70,p71,70,work", "Weight", "7000");
  const edited = (from: number, to: number) => near(from, to).with(70 - from, "p70,p71,7000,work");
  expect(tableRows()).toEqual(edited(69, 71));

  await press("Select p71 in the graph", drawer());
  await press("Expand from here");
  await until(() => expect(tableRows()).toEqual(edited(69, 72)));
  expect(drawn().sort()).toEqual(["p69", "p70", "p71", "p72"]);

  await undo();
  expect(tableRows()).toEqual(edited(69, 71));
});
