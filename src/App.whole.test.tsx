/**
 * @vitest-environment jsdom
 *
 * The app as a reader has it: the real panels, the real table, the real canvas
 * and the real worker, reached by the names on the buttons and judged by what
 * the window then says. What a single part does with its props is tested beside
 * that part. This is for what only shows when they are all in one window.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
  describe,
} from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "./App";
import savedByOldVersion from "./fixtures/v0.3.0.ngv.json?raw";
import { parseText } from "./lib/io";
import { WORKSPACE_SCRIPT_ID } from "./lib/io/html";

/** The worker runs what a browser's would, on this thread, and can be held up. */
const worker = vi.hoisted(() => ({ held: null as Promise<void> | null, ended: 0 }));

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
  return {
    spawnComputeWorker: () => Object.assign(page, { postMessage, terminate: () => worker.ended++ }),
  };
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

/** Whether the window is a phone's: narrow, and pointed at with a finger. */
let phone = false;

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
      matches:
        query.includes("reduced-motion") || (phone && /max-width|pointer: coarse/.test(query)),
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

async function openWindow() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<App />));
}

async function closeWindow() {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
}

beforeEach(openWindow);

afterEach(async () => {
  await closeWindow();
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

/** One section of the sidebar, by its heading without the count of filters. */
const step = (name: string) =>
  only(
    host.querySelectorAll(".step"),
    name,
    (el) =>
      nameOf(host.querySelector(`[id="${el.getAttribute("aria-labelledby")}"]`)!).split(",")[0],
  );
const drawer = () => host.querySelector(".drawer")!;

const button = (name: string, within: ParentNode = document) =>
  only(within.querySelectorAll<HTMLButtonElement>("button"), name);

async function press(name: string, within?: ParentNode) {
  const target = button(name, within);
  if (target.disabled) throw new Error(`"${name}" cannot be pressed`);
  await act(async () => target.click());
}

const set = (select: Element, value: string) =>
  act(async () => {
    (select as HTMLSelectElement).value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

/** Answer a question once it has been on the screen, as nobody can before. */
async function answer(name: string) {
  await act(() => new Promise<void>((seen) => requestAnimationFrame(() => setTimeout(seen))));
  await press(name);
}

/** The control with this name, or else under this label. */
const field = (name: string) =>
  only(
    host.querySelectorAll("label.field, label.check-item"),
    name,
    (el) =>
      el.querySelector("input, select")?.getAttribute("aria-label") ??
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

async function type(input: Element | null, text: string) {
  await act(async () => {
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    set!.call(input, text);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Hand a file to one of the sidebar's two pickers. */
async function hand(file: File, picker = "Open a file") {
  const input = only(host.querySelectorAll<HTMLInputElement>("input[type=file]"), picker);
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
}

/** Give "Update data" its file, by the button that asks for one. */
async function update(file: File) {
  await press("Update data", step("Data"));
  await hand(file, "Update the data from a file");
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

/** A figure off the details panel. */
const figure = (name: string) =>
  words(
    only(host.querySelectorAll(".stats-panel .metric-row"), name, (el) =>
      words(el.querySelector(".metric-name")),
    ).querySelector(".metric-value"),
  );

const marks = () => [
  ...host.querySelectorAll<SVGCircleElement>(".graph-canvas [data-nodes] circle"),
];
/** The names of the nodes on the canvas, as a screen reader is told them. */
const drawn = () => marks().map((mark) => nameOf(mark).split(",")[0]);

type Places = Map<string, { x: number; y: number }>;

/** Where each of these circles is, by the name of its node. */
const placesOf = (circles: Element[]): Places =>
  new Map(
    circles.map((circle) => [
      nameOf(circle).split(",")[0],
      { x: Number(circle.getAttribute("cx")), y: Number(circle.getAttribute("cy")) },
    ]),
  );

/** Files round what they hold, by less than anyone could see. */
function expectSamePlaces(found: Places | undefined, wanted: Places, where = "") {
  expect([...(found?.keys() ?? [])].sort(), where).toEqual([...wanted.keys()].sort());
  for (const [id, { x, y }] of wanted) {
    const at = found!.get(id)!;
    expect(Math.hypot(at.x - x, at.y - y), `${where} ${id}`).toBeLessThan(0.1);
  }
}

const layouts = () => [...step("Layout").querySelectorAll(".radio-item")];
const layoutName = (el: Element) => words(el.querySelector(".radio-name"));
const layoutChosen = () => layoutName(layouts().find((el) => el.querySelector("input:checked"))!);

async function layOut(name: string) {
  await act(async () => only(layouts(), name, layoutName).querySelector("input")!.click());
  await wait(20);
}

/** What the message over the graph says, good news or bad. */
const message = () => words(host.querySelector(".toast span"));
/** Everything said there, of which a question can come before the message. */
const messages = () => [...host.querySelectorAll(".toast span")].map(words).join("\n");
const filters = () =>
  [...step("Filters").querySelectorAll(".chain-step")].map((el) =>
    [".chain-name", ".chain-count"].map((part) => words(el.querySelector(part))).join(": "),
  );
const legend = () =>
  [...host.querySelectorAll(".legend button")].map(nameOf).filter((name) => !/^Hide/.test(name));

async function runScript(code: string) {
  const box = step("Measures").querySelector("textarea")!;
  await act(async () => {
    const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!;
    set!.call(box, code);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Run script");
}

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
  const rows = [...ROWS, "dan,eve,,home", "eve,ana,6,work"];
  await open(csv(rows));

  expect(words(host.querySelector(".file-meta"))).toBe("6 rows, 5 nodes");
  expect(words(step("Measures"))).toContain("Uses the nodes and edges in view.");
  expect([figure("Nodes"), figure("Edges")]).toEqual(["5", "6"]);
  expect(drawn().sort()).toEqual(["ana", "ben", "cat", "dan", "eve"]);
  expect(await showTable("Edges")).toBe(6);
  expect(tableRows()).toEqual(rows);
  expect(await showTable("Nodes")).toBe(5);
  expect(tableRows()).toEqual(["ana", "ben", "cat", "dan", "eve"]);
  expect(message()).toBe("");
});

test("a file with several graphs says that it opened one, and so does an update with it", async () => {
  const graph = (friend: string) =>
    `<graph><node id="ana"/><edge source="ana" target="${friend}"/></graph>`;
  const several = (friend: string) =>
    new File([`<graphml>${graph(friend)}${graph("zoe")}</graphml>`], "friends.graphml");
  await hand(several("ben"));
  await until(() => expect(drawn().sort()).toEqual(["ana", "ben"]));
  expect(message()).toBe("This file holds 2 graphs, and only the first of them was opened.");

  await hand(several("cat"), "Update the data from a file");
  await until(() => expect(drawn().sort()).toEqual(["ana", "cat"]));
  expect(message()).toContain("only the first of them was opened");
});

test("a column renamed in the table keeps its filter and its colours, and undo gives it back", async () => {
  await open(csv());
  await choose("Edge colour", "Kind");
  expect(legend()).toEqual(["work", "home"]);
  await press("home", host.querySelector(".legend")!);

  const filtered = (column: string) => {
    expect(chosen("Edge colour")).toBe(column);
    expect(filters()).toEqual([`${column}: 3 nodes, 2 edges`]);
    expect([figure("Nodes"), figure("Edges")]).toEqual(["3", "2"]);
    expect(drawn().sort()).toEqual(["ana", "cat", "dan"]);
    expect(tableHeads()).toEqual(["Person", "Friend", "Weight", column]);
  };
  filtered("Kind");

  await press("Options for Kind");
  await press("Rename column…");
  await type(document.querySelector(".dt-col-pop .cm-input"), "Relation");
  await press("Rename");
  filtered("Relation");

  await undo();
  filtered("Kind");
});

test("how repeated rows make one width is only asked where there are some, and is saved", async () => {
  const again = "Rows from one node to the same other node";
  const asked = (where: string) =>
    [...step(where).querySelectorAll(".field-label")].map(words).filter((label) => label === again);
  const widths = () =>
    [...host.querySelectorAll(".graph-canvas [data-links] path")].map((line) =>
      Math.round(Number(line.getAttribute("stroke-width"))),
    );

  // Columns are listed twice, for a scale and for pixels, so by value here.
  await open(csv());
  await set(field("Edge width"), "column:Weight");
  expect(asked("Style")).toEqual([]);

  // Averaged, ana and ben share the narrowest line, and added up the widest.
  await open(
    csv(["ana,ben,3,work", "ana,ben,3,work", "ben,cat,4,work", "cat,dan,5,home"], "b.csv"),
  );
  expect(asked("Style")).toEqual([]);
  await set(field("Edge width"), "column:Weight");
  expect(chosen(again)).toBe("Average");
  expect(widths()).toEqual([1, 5, 6]);
  await choose(again, "Add up");
  expect(widths()).toEqual([6, 1, 5]);

  const line = host.querySelector(".graph-canvas [data-hits] path");
  await act(async () => void line!.dispatchEvent(new MouseEvent("mouseenter")));
  const tip = () => words(host.querySelector(".graph-tooltip"));
  expect(tip()).toMatch(/\+1 more row.*Weight adds up to 6/);
  // Said beside the column's own value, and not to a reader who turned that off.
  await act(async () => field("Weight").click());
  await act(async () => void line!.dispatchEvent(new MouseEvent("mouseleave")));
  await act(async () => void line!.dispatchEvent(new MouseEvent("mouseenter")));
  expect(tip()).toMatch(/\+1 more row$/);

  await layOut("ForceAtlas2");
  expect(asked("Layout")).toEqual([]);
  await set(step("Layout").querySelector("select")!, "Weight");
  expect(asked("Layout")).toEqual([again]);

  const files = downloads();
  await press("Workspace", step("Export"));
  const saved = JSON.parse(await files[0].text());
  expect(saved.style.edgeWidthMerge).toBe("sum");
  expect(saved.layoutParams).toMatchObject({ weightColumn: "Weight", weightMerge: "mean" });
});

test("typed over cells and the colours outlast an update of the file behind them", async () => {
  await open(csv());
  await choose("Edge colour", "Kind");
  await editCell("ana,ben,1,work", "Kind", "school");
  await editCell("cat,dan,3,home", "Weight", "30");
  const edited = ["ana,ben,1,school", "ben,cat,2,work", "cat,dan,30,home", "dan,ana,4,home"];
  expect(tableRows()).toEqual(edited);

  const fresh = ["ana,ben,11,work", "ben,cat,12,work", "cat,dan,13,home", "dan,eve,14,home"];
  await update(csv(fresh));
  await until(() => expect(message()).toContain("your 2 edits kept"));
  expect(tableRows()).toEqual([
    "ana,ben,11,school",
    "ben,cat,12,work",
    "cat,dan,30,home",
    "dan,eve,14,home",
  ]);
  expect(drawn().sort()).toEqual(["ana", "ben", "cat", "dan", "eve"]);
  expect(chosen("Edge colour")).toBe("Kind");
  expect(legend().sort()).toEqual(["home", "school", "work"]);

  await undo();
  expect(tableRows()).toEqual(edited);
  await undo();
  await undo();
  expect(tableRows()).toEqual(ROWS);
  expect(chosen("Edge colour")).toBe("Kind");
  await undo();
  expect(chosen("Edge colour")).not.toBe("Kind");
  expect(button("Nothing to undo", drawer()).disabled).toBe(true);
});

test("a window in time and a layout's weight still name their column once it is an end", async () => {
  const trips = ["ana,2001-05-01,ben,$20", "ben,2001-06-01,cat,$3", "cat,2001-07-01,ana,$7"];
  await open(new File([["From,When,To,Fare", ...trips].join("\n")], "trips.csv"));
  const strip = () => host.querySelector<HTMLSelectElement>("[aria-label='Timeline column']")!;
  // It takes no room until it is asked for.
  expect(strip()).toBeNull();
  await press("View");
  await act(async () =>
    only(document.querySelectorAll<HTMLElement>(".view-menu label"), "Timeline").click(),
  );
  await press("View");
  const time = () => [
    words(strip().selectedOptions[0]),
    words(host.querySelector(".timeline-readout")),
  ];
  await act(async () => {
    strip().value = only(strip().options, "When").value;
    strip().dispatchEvent(new Event("change", { bubbles: true }));
  });
  await layOut("ForceAtlas2");
  const weight = () =>
    only(step("Layout").querySelectorAll("label.field"), "Edge weight", (el) =>
      words(el.querySelector(".field-label")),
    ).querySelector("select")!;
  const weigh = (value: string) =>
    act(async () => {
      weight().value = value;
      weight().dispatchEvent(new Event("change", { bubbles: true }));
    });
  await weigh("Fare");
  const before = time();
  expect(before).toEqual(["When", "2001-05-01 to 2001-07-01"]);

  await choose("Target", "When");
  expect(time()).toEqual(before);
  await choose("Target", "Fare");
  expect(weight().value).toBe("Fare");
  // Nothing goes by it now, so it is not offered.
  await weigh("");
  expect([...weight().options].map(words)).toEqual(["None"]);
});

test("a projection replaces the graph and its filters, and undo puts them back", async () => {
  const bought = ["ana,bread,1,shop", "ben,bread,1,shop", "ben,milk,1,shop", "cat,milk,1,shop"];
  await open(csv(bought));
  await press("Add filter");
  const degree = only(host.querySelectorAll<HTMLElement>(".chain-kind"), "Degree");
  await act(async () => degree.click());
  await type(host.querySelector("input[aria-label='Minimum degree']"), "2");
  expect(drawn().sort()).toEqual(["ben", "bread", "milk"]);

  await press("Keep Person");
  expect(filters()).toEqual([]);
  expect(drawn().sort()).toEqual(["ana", "ben", "cat"]);
  expect([figure("Nodes"), figure("Edges")]).toEqual(["3", "2"]);

  await undo();
  expect(await showTable("Edges")).toBe(4);
  expect(tableRows()).toEqual(bought.slice(1, 3));
  expect(filters()).toEqual(["Degree: 3 nodes, 2 edges"]);
  expect(drawn().sort()).toEqual(["ben", "bread", "milk"]);
});

test("a run ends when another file is opened, and it says so", async () => {
  await open(csv());
  let release = () => {};
  worker.held = new Promise((done) => (release = done));
  await press("Run", step("Measures"));
  expect(button("Computing…").disabled).toBe(true);

  await open(csv(["gus,hal,1,work"], "others.csv"));
  await until(() => expect(words(step("Measures"))).toContain("The graph changed while this was"));
  // The new graph has nothing to wait for.
  expect(button("Run", step("Measures")).disabled).toBe(false);
  await act(async () => release());
  await wait(20);
  await showTable("Nodes");
  expect(tableHeads()).toEqual(["Id"]);
  expect(tableRows()).toEqual(["gus", "hal"]);

  worker.held = null;
  await press("Run", step("Measures"));
  await until(() => expect(words(step("Measures"))).toMatch(/Added \d+ columns to Nodes/));
  expect(words(step("Measures"))).not.toContain("The graph changed");
  expect(tableHeads()).toContain("PageRank");
});

test("a run that is stopped leaves the graph as it was", async () => {
  await open(csv());
  let release = () => {};
  worker.held = new Promise((done) => (release = done));
  await press("Run", step("Measures"));
  const { ended } = worker;
  await press("Stop", step("Measures"));
  expect(worker.ended).toBe(ended + 1);
  expect(words(step("Measures"))).toContain("Stopped. The graph is as it was.");

  worker.held = null;
  await act(async () => release());
  await wait(20);
  await showTable("Nodes");
  expect(tableHeads()).toEqual(["Id"]);
});

test("the figures are compared with random graphs as the graph is now, at the resolution in use", async () => {
  // Four groups of four, everybody in one knowing each other, and a ring of them.
  const rows = [0, 1, 2, 3].flatMap((g) => {
    const [a, b, c, d] = [1, 2, 3, 4].map((i) => `${"abcd"[g]}${i}`);
    const pairs = [a, a, a, b, b, c].map((from, i) => [from, [b, c, d, c, d, d][i]]);
    pairs.push([a, `${"abcd"[(g + 1) % 4]}2`]);
    return pairs.map(([from, to]) => `${from},${to},1,${g === 0 ? "home" : "work"}`);
  });
  const panel = () =>
    only(host.querySelectorAll<HTMLElement>(".insp-section"), "Comparison with random graphs");
  const compared = () => words(panel().querySelector(".metric-rows"));
  await open(csv(rows));
  await type(step("Measures").querySelector("input[type=range]"), "2");
  await press("Run", step("Measures"));
  await until(() => expect(words(step("Measures"))).toMatch(/Added \d+ columns to Nodes/));
  await press("Compare");
  await until(() => expect(compared()).toContain("Clustering"));
  const [clustering] = panel().querySelectorAll(".chance-row");
  expect(words(clustering)).toMatch(/^Clustering0\.\d+ to .*Higher than in all 200\.$/);
  expect(compared()).toContain("Modularity, Louvain at resolution 2");
  expect(compared()).toContain("Modularity, Leiden0.");

  await press("Add filter");
  const degree = only(host.querySelectorAll<HTMLElement>(".chain-kind"), "Degree");
  await act(async () => degree.click());
  expect(compared()).toContain("Clustering");
  await type(host.querySelector("input[aria-label='Minimum degree']"), "4");
  expect(compared()).toBe("");
});

test("the random graphs of a graph with two kinds of node and no direction keep them apart", async () => {
  // Twelve people, each at three of twelve events.
  const rows = [...Array(36).keys()].map(
    (i) => `p${Math.floor(i / 3)},e${(5 * Math.floor(i / 3) + 4 * (i % 3) + (i % 2)) % 12},1,x`,
  );
  await open(csv(rows));
  await act(async () => (field("Directed") as HTMLInputElement).click());
  await press("Compare");
  const compared = () =>
    words(
      only(host.querySelectorAll(".insp-section"), "Comparison with random graphs").querySelector(
        ".chance-outcome",
      ),
    );
  await until(() => expect(compared()).toContain("in two groups that only connect"));
  expect(compared()).toContain("Clustering00 to 0The same in all 200.");
});

test("a workspace saved from one window opens in another as it was left", async () => {
  const files = downloads();
  await open(csv());
  await choose("Edge colour", "Kind");
  await press("home", host.querySelector(".legend")!);
  await editCell("cat,dan,3,home", "Weight", "30");
  await press("Run", step("Measures"));
  await until(() => expect(words(step("Measures"))).toMatch(/Added \d+ columns to Nodes/));
  // Two layouts in turn, so where the nodes are is not where a fresh run ends.
  await layOut("Circle");
  await layOut("ForceAtlas2");
  const gravity = () =>
    [...step("Layout").querySelectorAll("label.field")].find((el) => words(el).startsWith("Grav"))!;
  await type(gravity().querySelector("input"), "4");
  await wait(20);
  await showTable("Edges");
  await press("Select dan in the graph", drawer().querySelector("tbody tr:nth-child(2)")!);
  await press("Pin");

  const seen = () => ({
    // Each is read out with its neighbours, and with whether it is pinned.
    nodes: marks().map(nameOf),
    filters: filters(),
    legend: legend(),
    rows: tableRows(),
    colour: chosen("Edge colour"),
    layout: layoutChosen(),
    gravity: words(gravity()),
  });
  const before = seen();
  const stood = placesOf(marks());
  expect(before.nodes.filter((name) => name.includes("pinned"))).toHaveLength(1);
  await press("Workspace", step("Export"));
  expect(files.map((file) => file.name)).toEqual(["friends.ngv.json"]);

  await closeWindow();
  await openWindow();
  await hand(files[0]);
  await until(() => expect(marks()).toHaveLength(3));
  await wait(20);
  expect(seen()).toEqual(before);
  expectSamePlaces(placesOf(marks()), stood);

  // What was done to the tables is still known for that, and done again.
  await update(csv([...ROWS, "ana,cat,5,home"]));
  await until(() => expect(message()).toMatch(/your 1 edits? kept/));
  expect(tableRows()).toEqual(["cat,dan,30,home", "dan,ana,4,home", "ana,cat,5,home"]);
  const now = seen();
  expect(now.nodes.filter((name) => name.includes("pinned"))).toEqual([
    expect.stringMatching(/^dan,/),
  ]);
  expect({ ...now, nodes: [], rows: [] }).toEqual({
    ...before,
    nodes: [],
    rows: [],
    filters: ["Kind: 3 nodes, 3 edges"],
  });
  await showTable("Nodes");
  const at = tableHeads().indexOf("Degree");
  expect(tableRows().map((row) => row.split(",")[at])).toEqual(["3", "3", "2"]);
});

/** What is in a picture: the pen below writes this down in place of drawing. */
interface Picture {
  names: string[];
  places: { x: number; y: number }[];
  edges: number;
}

/** A canvas that keeps account of what is drawn on it, and is saved as that. */
function drawOnPaper() {
  vi.stubGlobal(
    "Path2D",
    class {
      lines = 0;
      moveTo = () => void this.lines++;
      lineTo() {}
      quadraticCurveTo() {}
    },
  );
  const pictures = new WeakMap<HTMLCanvasElement, Picture>();
  const canvas = HTMLCanvasElement.prototype;
  const context = vi
    .spyOn(canvas, "getContext")
    .mockImplementation(function (this: HTMLCanvasElement) {
      const picture = pictures.get(this) ?? { names: [], places: [], edges: 0 };
      pictures.set(this, picture);
      const pen: Record<string | symbol, unknown> = {
        arc: (x: number, y: number) => picture.places.push({ x, y }),
        fillText: (text: string) => picture.names.push(text),
        stroke: (path?: { lines: number }) => (picture.edges += path?.lines ?? 0),
        measureText: () => ({ width: 10 }),
      };
      return new Proxy(pen, { get: (own, name) => own[name] ?? (() => {}) }) as never;
    });
  const encoded = vi
    .spyOn(canvas, "toBlob")
    .mockImplementation(function (this: HTMLCanvasElement, done) {
      done(new Blob([JSON.stringify(pictures.get(this))]));
    });
  onTestFinished(() => [context, encoded].forEach((spy) => spy.mockRestore()));
}

/** The nodes and the edges in an exported file, and the places if it has them. */
async function readBack(file: File) {
  const text = await file.text();
  if (file.name.endsWith(".png")) {
    const { names, places, edges }: Picture = JSON.parse(text);
    return { nodes: names, edges, places: new Map(names.map((name, i) => [name, places[i]])) };
  }
  if (file.name.endsWith(".svg")) {
    // jsdom writes the namespace twice, which no browser does.
    const once = text.replace(/ xmlns="[^"]*"/, "");
    const svg = new DOMParser().parseFromString(once, "image/svg+xml");
    const places = placesOf([...svg.querySelectorAll("[data-nodes] circle")]);
    const edges = svg.querySelectorAll("[data-links] path").length;
    return { nodes: [...places.keys()], edges, places };
  }
  const page = file.name.endsWith(".html")
    ? new DOMParser().parseFromString(text, "text/html").getElementById(WORKSPACE_SCRIPT_ID)
    : null;
  const { doc, positions } = await parseText(page?.textContent ?? text, file.name);
  const nodes = doc.nodes.rows.map((row) => String(row[doc.nodeIdColumn]));
  return { nodes, edges: doc.edges.rows.length, places: positions };
}

test.each(["SVG", "Canvas", "WebGL"])(
  "every export has every node, edge and place in it under %s",
  async (renderer) => {
    const files = downloads();
    drawOnPaper();
    // The page that is exported carries the viewer, which is built beside the app.
    const fetched = vi.spyOn(globalThis, "fetch");
    fetched.mockImplementation(async () => new Response("/* the viewer */"));
    onTestFinished(() => fetched.mockRestore());

    await open(csv([...ROWS, "ana,cat,5,home"]));
    const stood = placesOf(marks());
    await press("View");
    await press(renderer, document.querySelector("[aria-label=Renderer]")!);
    await wait(20);

    const image = () => host.querySelector("dialog")!;
    for (const name of [...step("Export").querySelectorAll(".btn-row button")].map(nameOf)) {
      await press(name, step("Export"));
      if (!image()) continue;
      await press("Save PNG", image());
      await until(() => expect(files.at(-1)?.name).toBe("friends-graph.png"));
      if (renderer !== "SVG") continue;
      await press(name, step("Export"));
      await set(image().querySelector("select")!, "svg");
      await press("Save SVG", image());
    }
    await until(() => expect(files.at(-1)?.name).toBe("friends.html"));
    expect(files.map((file) => file.name)).toEqual([
      "friends-graph.png",
      ...(renderer === "SVG" ? ["friends-graph.svg"] : []),
      "friends.gexf",
      "friends.graphml",
      "friends.dot",
      "friends-edges.csv",
      "friends.ngv.json",
      "friends.html",
    ]);
    for (const file of files) {
      const { nodes, edges, places } = await readBack(file);
      expect(nodes.sort(), file.name).toEqual(["ana", "ben", "cat", "dan"]);
      expect(edges, file.name).toBe(5);
      // Neither of these has anywhere to put them.
      if (/\.(graphml|csv)$/.test(file.name)) continue;
      expectSamePlaces(places, stood, file.name);
    }
  },
);

test("the notice of an update counts one of a thing as one", async () => {
  await open(csv(["ana,ben,1,work", "ben,cat,2,work"]));
  await editCell("ana,ben,1,work", "Weight", "10");
  await act(async () => {
    [...drawer().querySelectorAll<HTMLElement>("[aria-label='Delete this row']")][1].click();
  });

  await update(csv(["ana,ben,11,work", "ben,cat,12,work"]));
  await until(() => expect(message()).toContain("1 row, 3 nodes."));
  expect(message()).toContain("4 rows updated, 0 new, your 1 edit kept, 1 deletion held.");

  await update(csv(["ben,ben,13,work"]));
  await until(() => expect(message()).toContain("1 row updated, 1 new, 1 edited row"));
});

test("one row and one link are counted in the singular", async () => {
  await open(csv(["ana,bread,1,shop"]));
  expect(words(host.querySelector(".file-meta"))).toBe("1 row, 2 nodes");

  await open(csv(["ana,bread,1,shop", "ana,bread,2,shop", "ben,bread,3,shop"]));
  const edge = host.querySelector(".graph-canvas [data-hits] path")!;
  await act(async () => void edge.dispatchEvent(new MouseEvent("mouseenter")));
  expect(words(host.querySelector(".graph-tooltip .tip-meta"))).toBe("+1 more row");

  await press("Keep Person");
  expect(message()).toBe("Projected 2 nodes into 1 shared-counterpart link.");
});

test("a workspace saved by version 0.3.0 opens with its work in it, and can be updated", async () => {
  await hand(new File([savedByOldVersion], "friends.ngv.json"));
  await until(() => expect(marks()).toHaveLength(3));
  expect(drawn().sort()).toEqual(["Anna", "cat", "dan"]);
  expect(filters()).toEqual(["Kind: 3 nodes, 2 edges"]);
  expect(chosen("Edge colour")).toBe("Kind");
  expect(layoutChosen()).toBe("Circle");
  expect(message()).toBe("");

  expect(words(host.querySelector(".file-meta"))).toBe("4 rows, 4 nodes");

  // The name and the cell it had typed over hold, and its measure is run again.
  const fresh = ["ana,ben,11,work", "cat,dan,13,home", "dan,ana,14,home", "ana,eve,15,home"];
  await update(csv(fresh));
  await until(() => expect(message()).toContain("your 1 edit kept"));
  expect(tableRows()).toEqual(["cat,dan,30,home", "dan,Anna,14,home", "Anna,eve,15,home"]);
  expect(chosen("Edge colour")).toBe("Kind");
  await showTable("Nodes");
  expect(tableHeads()).toEqual(["Id", "Degree", "In-degree", "Out-degree"]);
  expect(tableRows().sort()).toEqual(["Anna,3,1,2", "cat,1,0,1", "dan,2,1,1", "eve,1,1,0"]);
  expect(layoutChosen()).toBe("Circle");
  // The nodes were put together from the edges there, so no sheet of them is missing.
  expect(message()).not.toContain("No sheet");

  await undo();
  expect(tableHeads()).toEqual(["Id", "Degree", "In-degree", "Out-degree"]);
  expect(drawn().sort()).toEqual(["Anna", "cat", "dan"]);
});

test("a script's column says how it was made, and an update runs the script again", async () => {
  await open(csv());
  // The clipboard takes it, and then it doesn't.
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "clipboard"));
  expect(words(step("Export"))).not.toContain("Copy method notes");

  const code = `const out = {};
for (const { id } of graph.nodes) out[id] = "<b>" + graph.neighbors[id].length + "</b>";
return out;`;
  await runScript(code);
  const ties = async () => {
    await showTable("Nodes");
    return tableRows();
  };
  await until(() => expect(words(step("Measures"))).toContain('Wrote "Root degree"'));
  const tied = (id: string, n: number) => `${id},<b>${n}</b>`;
  expect(await ties()).toEqual(["ana", "ben", "cat", "dan"].map((id) => tied(id, 2)));

  await press("Options for Root degree");
  await press("Method…");
  const said = () => words(document.querySelector(".dt-col-pop"));
  expect(said()).toContain("Worked out by a script.");
  expect(said()).toContain("The graph had 4 nodes and 4 edges.");
  expect(said()).toContain(code);
  expect(said()).toContain("3 lines");
  // The reader's own text is only ever text.
  expect(document.querySelector(".dt-col-pop b")).toBeNull();

  await press("Copy method notes");
  expect(writeText).toHaveBeenCalledOnce();
  expect(writeText.mock.calls[0][0]).toContain(
    "Root degree (node column). Worked out by a script.",
  );
  expect(writeText.mock.calls[0][0]).toContain(code);
  writeText.mockRejectedValueOnce(new Error("Not allowed."));
  await press("Copied");
  const shown = document.querySelector<HTMLTextAreaElement>(
    "[aria-label='How the computed columns were made']",
  );
  expect(shown?.value).toBe(writeText.mock.calls[0][0]);

  await update(csv([...ROWS, "eve,ana,5,work"], "more.csv"));
  await until(() => expect(message()).toContain('Updated the data from "more.csv"'));
  expect(await ties()).toEqual([
    tied("ana", 3),
    ...["ben", "cat", "dan"].map((id) => tied(id, 2)),
    tied("eve", 1),
  ]);
});

test("a script that came with a file runs on new rows only when the user lets it", async () => {
  const files = downloads();
  await open(csv());
  const shown = "const out = {};\nfor (const { id } of graph.nodes) out[id] = 1;\nreturn out;";
  await runScript(shown);
  await until(() => expect(words(step("Measures"))).toContain('Wrote "Root degree"'));
  await press("Workspace", step("Export"));
  // What would run need not be what the column says was run, nor all of it look
  // like code: the engine ends a line where the screen would show none.
  const ones = shown.replace("= 1;", '= "it ran";');
  const run = `// Ones.\u2028${ones}`;
  const file = JSON.parse(await files[0].text());
  file.computed[0].script = run;
  await hand(new File([JSON.stringify(file)], "strange.ngv.json"));
  await until(() => expect(messages()).toContain('a script that writes "Root degree"'));
  expect(messages()).toContain("It hasn't been run");
  await showTable("Nodes");
  const was = ["ana,1", "ben,1", "cat,1", "dan,1"];
  expect(tableRows()).toEqual(was);

  const question = () => host.querySelector(".script-question");
  const more = csv([...ROWS, "eve,ana,5,work"], "more.csv");
  await update(more);
  await until(() => expect(question()).not.toBeNull());
  expect(words(question()!.querySelector("h3"))).toBe("Root degree (node column)");
  expect(words(question()!.querySelector("pre"))).toBe(`// Ones.\\u2028\n${ones}`);
  expect(words(question()!.querySelector(".code-count"))).toBe("4 lines");
  expect(tableRows()).toEqual(was);
  await answer("Go on without it");
  await until(() => expect(message()).toContain('Updated the data from "more.csv"'));
  expect(question()).toBeNull();
  expect(message()).toContain('"Root degree" could not be worked out on the new rows and is gone.');
  expect(message()).toContain("Its script came with the graph and wasn't run.");
  expect(tableHeads()).toEqual(["Id"]);

  // Not having said yes, the user is asked again, and an answer can wait.
  await undo();
  expect(tableRows()).toEqual(was);
  await update(more);
  await until(() => expect(question()).not.toBeNull());
  await until(() => button("Stop"));
  await press("Stop");
  expect(question()).toBeNull();
  expect(tableRows()).toEqual(was);

  await update(more);
  await until(() => expect(question()).not.toBeNull());
  await answer("Run the script");
  await until(() => expect(message()).toContain('Updated the data from "more.csv"'));
  const ran = ["ana", "ben", "cat", "dan", "eve"].map((id) => `${id},it ran`);
  expect(tableRows()).toEqual(ran);
  // One yes is good for as long as the graph is open.
  await update(csv(ROWS, "fewer.csv"));
  await until(() => expect(message()).toContain('Updated the data from "fewer.csv"'));
  expect(tableRows()).toEqual(ran.slice(0, 4));
});

test("what can't be seen in a column's name is shown in the messages that name it", async () => {
  const files = downloads();
  await open(csv());
  await runScript("return Object.fromEntries(graph.nodes.map(({ id }) => [id, 1]));");
  await until(() => expect(words(step("Measures"))).toContain('Wrote "Root degree"'));
  await press("Workspace", step("Export"));
  const strange = "Safe\n\u202eeno\u200b";
  const read = '"Safe\\n\\u202eeno\\u200b"';
  const text = (await files[0].text()).replaceAll(
    "Root degree",
    JSON.stringify(strange).slice(1, -1),
  );
  const expectReadable = (said: string) => {
    expect(messages()).toContain(said);
    expect(messages()).not.toMatch(/[\u202e\u200b]|Safe\n/);
    // What reads from right to left doesn't take the words after it along.
    expect([...host.querySelectorAll(".toast bdi")].map(words)).toContain(read);
  };
  await hand(new File([text], "strange.ngv.json"));
  await until(() => expectReadable(`This graph came with a script that writes ${read}.`));

  await update(csv(ROWS, "more.csv"));
  await until(() => button("Go on without it"));
  await answer("Go on without it");
  await until(() => expectReadable(`${read} could not be worked out on the new rows and is gone.`));
  expect(messages()).toContain("Undo brings it back.");
});

/** Every address that a picture on the page is loaded from. */
const fetched = () => [
  ...new Set(
    [...host.querySelectorAll("image, img")].map(
      (el) => el.getAttribute("href") ?? el.getAttribute("src"),
    ),
  ),
];

test("a yes to pictures doesn't cover which of them other rows would ask for", async () => {
  const files = downloads();
  await open(csv());
  await press("Workspace", step("Export"));
  const file = JSON.parse(await files[0].text());
  // Nothing here is a script. Each value a node can have has a picture of its own.
  const picture = (id: string) => [id, { image: `https://pictures.example/${id}.png` }];
  const styles = Object.fromEntries(["ana", "eve", "fay", "gus"].map(picture));
  file.style.typeStyles = { column: "Id", styles };
  await hand(new File([JSON.stringify(file)], "faces.ngv.json"));
  const question = "the image addresses can reveal what is in it";
  await until(() => expect(messages()).toContain(question));
  expect(messages()).not.toContain("A script wrote");
  await answer("Load images");
  expect(fetched()).toEqual(["https://pictures.example/ana.png"]);

  await update(csv(["eve,gus,1,work"], "more.csv"));
  await until(() => expect(messages()).toContain('Updated the data from "more.csv"'));
  expect(fetched()).toEqual([]);
  expect(messages()).toContain("Load 2 images from pictures.example?");
  expect(messages()).toContain(question);
  await undo();
  expect(fetched()).toEqual([]);
  await answer("Load images");
  expect(fetched()).toEqual(["https://pictures.example/ana.png"]);
  await press("Redo updating the data", drawer());
  expect(fetched()).toEqual([]);
});

test("a yes to pictures is about the rows that were on the screen when it was given", async () => {
  const files = downloads();
  await open(csv());
  await press("Workspace", step("Export"));
  const file = JSON.parse(await files[0].text());
  const picture = (id: string) => [id, { image: `https://pictures.example/${id}.png` }];
  const styles = Object.fromEntries(["ana", "eve", "gus"].map(picture));
  file.style.typeStyles = { column: "Id", styles };
  const asks = (pictures: string) => `Load ${pictures} from pictures.example?`;
  const more = csv(["eve,gus,1,work"], "more.csv");
  const given = "Update the data from a file";
  const input = () => only(host.querySelectorAll<HTMLInputElement>("input[type=file]"), given);

  // The new rows are there, and the window has yet to be drawn with them.
  await hand(new File([JSON.stringify(file)], "faces.ngv.json"));
  await until(() => expect(messages()).toContain(asks("1 image")));
  await act(async () => {
    Object.defineProperty(input(), "files", { value: [more], configurable: true });
    input().dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((done) => setTimeout(done, 300));
    expect(messages()).toContain(asks("1 image"));
    button("Load images").click();
  });
  await until(() => expect(messages()).toContain(asks("2 images")));
  expect(fetched()).toEqual([]);

  // It was drawn while the click waited for that to be done.
  await undo();
  const made = performance.now();
  await update(more);
  await until(() => expect(messages()).toContain(asks("2 images")));
  await answer("Dismiss notice");
  const late = new MouseEvent("click", { bubbles: true });
  Object.defineProperty(late, "timeStamp", { value: made });
  await act(async () => void button("Load images").dispatchEvent(late));
  expect(fetched()).toEqual([]);
  await answer("Load images");
  expect(fetched()).toHaveLength(2);
});

test("an image column that a graph file came with asks before it loads any", async () => {
  const at = (id: string) => `https://pictures.example/${id}.png`;
  const gexf = (...ids: string[]) =>
    new File(
      [
        `<gexf xmlns="http://gexf.net/1.3" version="1.3"><graph defaultedgetype="directed">
<attributes class="node"><attribute id="0" title="photo" type="string"/></attributes><nodes>`,
        ...ids.map(
          (id) =>
            `<node id="${id}"><attvalues><attvalue for="0" value="${at(id)}"/></attvalues></node>`,
        ),
        `</nodes><edges><edge source="ana" target="ben"/></edges></graph></gexf>`,
      ],
      "faces.gexf",
    );
  await hand(gexf("ana", "ben"));
  await until(() => expect(tableRows()).toEqual(["ana,ben"]));
  expect(fetched()).toEqual([]);
  // The column says that it holds pictures, and its cells wait like the rest.
  const files = downloads();
  await press("Workspace", step("Export"));
  const file = JSON.parse(await files[0].text());
  expect(file.doc.nodes.columns.at(-1)).toMatchObject({ name: "photo", role: "image" });
  file.style.nodeImage = "column:photo";
  await hand(new File([JSON.stringify(file)], "faces.ngv.json"));
  await until(() => expect(messages()).toContain("Load 2 images from pictures.example?"));
  expect(fetched()).toEqual([]);
  await answer("Load images");
  expect(fetched()).toEqual(["ana", "ben"].map(at));

  await update(gexf("ana", "ben", "cat"));
  await until(() => expect(messages()).toContain('Updated the data from "faces.gexf"'));
  expect(fetched()).toEqual([]);
  expect(messages()).toContain("Load 3 images from pictures.example?");
});

test("a sample's pictures are loaded until a script has run", async () => {
  const called = (el: Element) => words(el.querySelector(".sample-link-name"));
  const sample = only(
    document.querySelectorAll<HTMLElement>(".empty-card .sample-link"),
    "Web toolchain",
    called,
  );
  await act(async () => sample.click());
  await until(() => expect(fetched().length).toBeGreaterThan(5));
  expect(messages()).not.toContain("images from");
  await runScript("return Object.fromEntries(graph.nodes.map((node) => [node.id, 1]));");
  await until(() => expect(messages()).toContain("images from"));
  expect(fetched()).toEqual([]);
});

test("a sample's pictures are loaded until another file's values are added", async () => {
  const called = (el: Element) => words(el.querySelector(".sample-link-name"));
  const samples = document.querySelectorAll<HTMLElement>(".empty-card .sample-link");
  await act(async () => only(samples, "Web toolchain", called).click());
  await until(() => expect(fetched().length).toBeGreaterThan(5));
  const [name] = drawn();
  await hand(new File([`Tool,Rank\n${name},1\n`], "r.csv"), "Add node attributes from a file");
  await until(() => expect(host.querySelector("dialog")).not.toBeNull());
  await wait(20);
  await press("Add 1 column", host.querySelector("dialog")!);
  await until(() => expect(messages()).toContain("images from"));
  expect(fetched()).toEqual([]);
});

test("a yes to pictures doesn't cover the addresses that a script writes after it", async () => {
  const files = downloads();
  await open(csv());
  // What the script makes of an address can hold anything that is in the graph.
  const code = `const out = {};
const sent = graph.edges.map((edge) => edge.source).join("");
for (const { id } of graph.nodes) out[id] = "https://pictures.example/" + sent;
return out;`;
  await runScript(code);
  await until(() => expect(words(step("Measures"))).toContain('Wrote "Root degree"'));
  await press("Workspace", step("Export"));
  const file = JSON.parse(await files[0].text());
  Object.assign(file.doc.nodes.columns.at(-1), { type: "text", role: "image" });
  file.style.nodeImage = "column:Root degree";
  await hand(new File([JSON.stringify(file)], "faces.ngv.json"));

  const asked = () => {
    expect(fetched()).toEqual([]);
    expect(messages()).toContain("Load 1 image from pictures.example?");
    expect(messages()).toContain('A script wrote the addresses in "Root degree"');
  };
  await until(asked);
  // Whether or not the file owns up to it.
  delete file.doc.nodes.columns.at(-1).method;
  await hand(new File([JSON.stringify(file)], "faces.ngv.json"));
  await until(asked);
  await answer("Load images");
  expect(fetched()).toEqual(["https://pictures.example/anabencatdan"]);

  await update(csv([...ROWS, "eve,ana,5,work"], "more.csv"));
  await until(() => button("Run the script"));
  await answer("Run the script");
  await until(() => expect(messages()).toContain('Updated the data from "more.csv"'));
  asked();
  await answer("Load images");
  expect(fetched()).toEqual(["https://pictures.example/anabencatdaneve"]);

  await undo();
  asked();
  await answer("Load images");
  await runScript(code.replace('join("")', 'join("-")'));
  await until(asked);
});

test("part of a large file can be updated from a file that fits, and undone", async () => {
  const rows = Array.from({ length: 150 }, (_, i) => `p${i},p${i + 1},${i},work`);
  await hand(csv(rows, "large.csv"));
  await until(() => expect(host.querySelector(".source-card")).not.toBeNull());
  const card = () => host.querySelector(".source-card")!;
  await type(card().querySelector("[aria-label='Find a node to start from']"), "p70");
  await until(() => button("p70", card()));
  await press("p70", card());
  await press("Load", card());
  await until(() => expect(tableRows()).toEqual(rows.slice(69, 71)));

  // Read whole, a file this size is what the card is there to prevent.
  await update(csv(rows, "larger.csv"));
  await until(() => expect(message()).toContain("larger.csv has 150 rows"));
  expect(message()).toContain("Open it instead and choose the part to load.");
  expect(tableRows()).toEqual(rows.slice(69, 71));

  await update(csv(["p69,p70,7,home"], "small.csv"));
  await until(() => expect(message()).toContain('Updated the data from "small.csv"'));
  expect(tableRows()).toEqual(["p69,p70,7,home"]);
  expect(host.querySelector(".source-card")).toBeNull();
  await undo();
  expect(tableRows()).toEqual(rows.slice(69, 71));
  expect(words(card())).toContain("large.csv");
});

test("a large file opens a piece at a time, and an edit holds while more is read", async () => {
  // A chain of people, of whom the window can hold a hundred rows.
  const rows = Array.from({ length: 150 }, (_, i) => `p${i},p${i + 1},${i},work`);
  await hand(csv(rows, "large.csv"));
  await until(() => expect(host.querySelector(".source-card")).not.toBeNull());
  const card = () => host.querySelector(".source-card")!;
  expect(words(card())).toContain("150 rows");
  expect(words(card())).toContain("Too large to open in full.");

  await type(card().querySelector("[aria-label='Find a node to start from']"), "p70");
  await until(() => button("p70", card()));
  await press("p70", card());
  await press("Load", card());
  const near = (from: number, to: number) => rows.slice(from, to);
  await until(() => expect(tableRows()).toEqual(near(69, 71)));

  await editCell("p70,p71,70,work", "Weight", "7000");
  const edited = (from: number, to: number) => near(from, to).with(70 - from, "p70,p71,7000,work");
  expect(tableRows()).toEqual(edited(69, 71));

  await press("Select p71 in the graph", drawer());
  await press("Show neighbours only");
  await until(() => expect(tableRows()).toEqual(edited(69, 72)));
  expect(drawn().sort()).toEqual(["p69", "p70", "p71", "p72"]);
  const centres = () => [...card().querySelectorAll(".chain-chip")].map(words);
  expect(centres()).toEqual(["p70 ×", "p71 ×"]);

  await undo();
  expect(tableRows()).toEqual(edited(69, 71));
  expect(centres()).toEqual(["p70 ×"]);
});

const mark = (name: string) => marks()[drawn().indexOf(name)];
const send = (to: EventTarget, type: string, init: MouseEventInit) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  // The drag listens on it, and the constructor here takes no window.
  Object.defineProperty(event, "view", { value: window });
  to.dispatchEvent(event);
};
const click = (name: string, init: MouseEventInit = {}) =>
  act(async () => {
    const view = host.querySelector(".graph-svg g")!.getAttribute("transform")!;
    const [x, y, scale] = view.match(/-?[\d.]+/g)!.map(Number);
    const [cx, cy] = ["cx", "cy"].map((axis) => Number(mark(name).getAttribute(axis)));
    // A press and its release, which the drag that pins a node hears too. Where the
    // press is says whether it is on the node, or begins a rectangle beside it.
    const there = { clientX: x + scale * cx, clientY: y + scale * cy, ...init };
    send(mark(name), "mousedown", there);
    send(window, "mouseup", init);
    send(mark(name), "click", init);
  });
const panel = () => host.querySelector("[aria-label='Selected nodes']");

describe("several nodes", () => {
  test("are selected with Shift, which pins none of them, and shown alone or hidden", async () => {
    await open(csv());
    await click("ana");
    expect(panel()).toBeNull();
    await click("ben", { shiftKey: true });
    await click("cat", { shiftKey: true });
    expect(words(panel())).toContain("3 nodes selected");
    expect(words(panel())).toContain("2 edges between them");
    expect(button("Pin", panel()!)).toBeTruthy();
    // The table marks the edges between them, and not one that leads out.
    expect(host.querySelectorAll(".dt-row.selected, tr.selected")).toHaveLength(2);
    await click("cat", { ctrlKey: true });
    expect(words(panel())).toContain("2 nodes selected");

    await press("Show only these", panel()!);
    expect(drawn().sort()).toEqual(["ana", "ben"]);
    expect(panel()).toBeNull();
    await undo();
    expect(drawn().sort()).toEqual(["ana", "ben", "cat", "dan"]);

    await click("ana");
    await click("ben", { shiftKey: true });
    await press("Hide", panel()!);
    expect(drawn().sort()).toEqual(["cat", "dan"]);
  });

  test("are taken by a rectangle, and let go of by a click beside them", async () => {
    await open(csv());
    const canvas = host.querySelector(".graph-canvas svg")!;
    const at = (type: string, place: number, to: EventTarget = canvas) =>
      act(async () => send(to, type, { shiftKey: true, clientX: place, clientY: place }));
    await at("mousedown", -9000);
    await at("mousemove", 9000, window);
    await at("mouseup", 9000, window);
    expect(words(panel())).toContain("4 nodes selected");
    await click("ana");
    expect(panel()).toBeNull();
  });

  test("are added from the keyboard", async () => {
    await open(csv());
    const enter = (name: string, shiftKey: boolean) =>
      act(async () => {
        mark(name).focus();
        mark(name).dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, shiftKey }),
        );
      });
    await enter("ana", false);
    await enter("dan", true);
    expect(words(panel())).toContain("2 nodes selected");
  });
});

describe("the sidebar", () => {
  const tabs = () => [...host.querySelectorAll<HTMLElement>(".sidebar [role=tab]")];
  const shown = () => tabs().find((tab) => tab.getAttribute("aria-selected") === "true")!;
  const panels = () => [...host.querySelectorAll<HTMLElement>(".sidebar [role=tabpanel]")];
  const key = (name: string) =>
    act(async () => {
      shown().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    });

  test("shows one section at a time, and keeps what is in the others", async () => {
    await open(csv());
    expect(nameOf(shown())).toBe("Data");
    const script = step("Measures").querySelector("textarea")!;
    await act(async () => only(tabs(), "Measures").click());
    await act(async () => {
      const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!;
      set!.call(script, "half a script");
      script.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await key("ArrowUp");
    expect(nameOf(shown())).toBe("Layout");
    expect(document.activeElement).toBe(shown());
    expect(panels().filter((panel) => !panel.hidden)).toEqual([step("Layout")]);
    await key("End");
    await key("ArrowDown");
    expect(nameOf(shown())).toBe("Data");
    expect(tabs().filter((tab) => tab.tabIndex === 0)).toEqual([shown()]);
    expect(step("Measures").querySelector("textarea")!.value).toBe("half a script");
  });

  test("says on the tab how many filters are on", async () => {
    await open(csv());
    expect(tabs().map(nameOf)).toContain("Filters");
    await press("Add filter", step("Filters"));
    const degree = only(host.querySelectorAll<HTMLElement>(".chain-kind"), "Degree");
    await act(async () => degree.click());
    expect(tabs().map(nameOf)).toContain("Filters, 1 on");
  });

  test("can have its tabs as icons, which is remembered and still says their names", async () => {
    await open(csv());
    const app = host.querySelector<HTMLElement>(".app")!;
    const width = () => parseInt(app.style.getPropertyValue("--sidebar-tabs"), 10);
    const full = width();
    await press("Compact tabs");
    expect(width()).toBeLessThan(full);
    expect(words(only(tabs(), "Style"))).toBe("");
    expect(only(tabs(), "Style").title).toBe("Style");
    expect(localStorage.getItem("ngv:sidebar-tabs")).toBe("compact");
    await press("Compact tabs");
    expect(width()).toBe(full);
  });
});

describe("node attributes from a second file", () => {
  const give = (text: string, name = "people.csv") =>
    hand(new File([text], name), "Add node attributes from a file");
  const dialog = () => host.querySelector("dialog")!;
  const asked = () => until(() => expect(dialog()).not.toBeNull());
  const PEOPLE = "Person,Age,Team\nana,40,Red\ncat,31,Blue\neve,20,Blue\n";

  test("go to the nodes they name, in one step to undo", async () => {
    await open(csv());
    await give(PEOPLE);
    await asked();
    expect(words(dialog())).toContain("Matches 2 of 4 nodes.");
    expect(words(dialog())).toContain('Also add 1 node that is not in the graph: "eve"');
    await wait(20);
    await press("Add 2 columns", dialog());
    expect(dialog()).toBeNull();
    expect(words(host)).toContain('Added 2 columns to 2 nodes from "people.csv".');
    expect(tableRows()).toEqual(["ana,40,Red", "ben,,", "cat,31,Blue", "dan,,"]);
    await undo();
    expect(tableRows()).toEqual(["ana", "ben", "cat", "dan"]);
  });

  test("can leave columns out, and bring nodes that have no edges, which are then shown", async () => {
    await open(csv());
    await give(PEOPLE);
    await asked();
    const box = (name: string) =>
      only(dialog().querySelectorAll("label.check-item"), name).querySelector("input")!;
    await act(async () => box("Age").click());
    await act(async () => box('Also add 1 node that is not in the graph: "eve"').click());
    await wait(20);
    await press("Add 1 column", dialog());
    expect(tableRows()).toEqual(["ana,Red", "ben,", "cat,Blue", "dan,", "eve,Blue"]);
    expect(drawn()).toContain("eve");
  });

  test("say so when no column names a node, and add nothing", async () => {
    await open(csv());
    await give("Code,Age\n1,40\n2,31\n");
    await asked();
    expect(words(dialog())).toContain(
      'No row matches a node. The nodes are "ana", "ben", "cat" and 1 more. This column has "1", "2".',
    );
    expect(button("Add 1 column", dialog()).disabled).toBe(true);
    await press("Cancel", dialog());
    expect(dialog()).toBeNull();
    expect(await showTable("Nodes")).toBe(4);
  });

  test("can be on any sheet of a workbook", async () => {
    const { utils, write } = await import("xlsx");
    const book = utils.book_new();
    utils.book_append_sheet(
      book,
      utils.aoa_to_sheet([
        ["Team", "Floor"],
        ["Red", 2],
      ]),
      "Teams",
    );
    utils.book_append_sheet(
      book,
      utils.aoa_to_sheet([
        ["Person", "Age"],
        ["ana", 40],
      ]),
      "People",
    );
    await open(csv());
    const bytes: ArrayBuffer = write(book, { type: "array", bookType: "xlsx" });
    await hand(new File([bytes], "staff.xlsx"), "Add node attributes from a file");
    await asked();
    const sheets = dialog().querySelector("select")!;
    expect([...sheets.options].map(words)).toEqual(["Teams", "People"]);
    await act(async () => {
      sheets.value = "1";
      sheets.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(words(dialog())).toContain("Matches 1 of 4 nodes.");
    await wait(20);
    await press("Add 1 column", dialog());
    expect(tableRows()).toEqual(["ana,40", "ben,", "cat,", "dan,"]);
  });

  test("outlast an update of the edges", async () => {
    await open(csv());
    await give(PEOPLE);
    await asked();
    await wait(20);
    await press("Add 2 columns", dialog());
    await update(csv(["fay,ana,1,work", "cat,ben,2,work"], "newer.csv"));
    await until(() => expect(words(host)).toContain("Updated the data from"));
    expect(tableRows()).toEqual(["fay,,", "ana,40,Red", "cat,31,Blue", "ben,,"]);
  });

  test("are asked about for the graph they were chosen for, not one opened since", async () => {
    await open(csv());
    await give(PEOPLE);
    await asked();
    await open(csv(["x,y,1,work"], "other.csv"));
    expect(dialog()).toBeNull();
  });
});

describe("on a phone", () => {
  beforeEach(async () => {
    await closeWindow();
    phone = true;
    await openWindow();
  });
  afterEach(() => {
    phone = false;
  });

  /** The panels that are open, by the buttons that close them. */
  const sheets = () => [...host.querySelectorAll(".panel-toggle[aria-expanded=true]")].map(nameOf);

  test("the interface is put away and brought back without opening a panel", async () => {
    await open(csv());
    expect(sheets()).toEqual([]);
    await press("View");
    const offered = [...document.querySelectorAll(".view-menu-all span:first-child")].map(words);
    expect(offered).toEqual(["Hide interface"]);
    expect(document.querySelector(".view-menu-key")).toBeNull();
    await act(async () => document.querySelector<HTMLElement>(".view-menu-all")!.click());
    expect(host.querySelector(".toolbar")).toBeNull();
    await press("Show interface");
    expect(host.querySelector(".toolbar")).not.toBeNull();
    expect(sheets()).toEqual([]);
    await press("View");
    await act(async () =>
      only(document.querySelectorAll<HTMLElement>(".view-menu label"), "Table").click(),
    );
    // The menu would lie on top of the panel, which fills the window.
    expect(sheets()).toEqual(["Hide the table"]);
    expect(document.querySelector(".view-menu")).toBeNull();
    await press("Hide the table");

    const key = (name: string) =>
      act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
      });
    await key("h");
    expect(host.querySelector(".toolbar")).toBeNull();
    await key("h");
    expect(host.querySelector(".toolbar")).not.toBeNull();
    await key("p");
    expect(sheets()).toEqual([]);
  });

  test("a path is traced to a node that the panel was in front of", async () => {
    await open(csv());
    await click("ana");
    expect(sheets()).toEqual(["Hide details"]);
    await press("Find path…");
    expect(sheets()).toEqual([]);
    const toast = () => words(host.querySelector(".toast"));
    expect(toast()).toContain("Select the destination node.");
    await act(async () => host.querySelector<HTMLElement>(".toast-action")!.click());
    expect(toast()).toBe("");

    await press("Show details");
    await press("Find path…");
    // There is no Escape to press.
    expect(words(host.querySelector("main > [role=status]"))).toBe(
      "Select the destination node for a path from ana.",
    );
    await click("dan");
    expect(sheets()).toEqual(["Hide details"]);
    expect(toast()).toBe("");
    expect(words(host.querySelector(".info-zone"))).toContain("Path");
  });

  test("what replacing a file discards is on the page, and not only in a title", async () => {
    await open(csv());
    const note = button("Replace file").closest(".btn-row")?.nextElementSibling;
    expect(note?.className).toContain("touch-only");
    expect(words(note)).toContain("Replace file discards them.");
  });

  /** The nodes with the ring that says they were picked. */
  const ringed = () => drawn().filter((name) => mark(name).getAttribute("stroke-width") === "2.5");
  const several = () => button("Select several").getAttribute("aria-pressed");
  const enter = (on: Element) =>
    act(async () => {
      on.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  const find = async (name: string) => {
    await type(host.querySelector(".node-search-input"), name);
    await enter(host.querySelector(".node-search-input")!);
  };

  test("a button selects several nodes, a tap each", async () => {
    await open(csv());
    expect(several()).toBe("false");
    await press("Select several");
    expect(several()).toBe("true");
    await click("ana");
    // With one of them picked, the others are still there to be seen and tapped.
    expect(mark("cat").getAttribute("opacity")).toBe("1");
    await click("ben");
    await click("cat");
    expect(ringed()).toEqual(["ana", "ben", "cat"]);
    // Nor is the card of the last one in the way, which a tap opens by focusing it.
    await act(async () => void mark("cat").dispatchEvent(new FocusEvent("focus")));
    expect(host.querySelector<HTMLElement>(".graph-tooltip")?.style.display).not.toBe("block");
    await click("ben");
    expect(ringed()).toEqual(["ana", "cat"]);
    // A panel would be on top of the nodes that are still to come.
    expect(sheets()).toEqual([]);

    // A finger that misses is no reason to let go of them all, nor is a second tap to expand.
    const canvas = host.querySelector(".graph-canvas svg")!;
    await act(async () => send(canvas, "click", {}));
    await act(async () => send(mark("ana"), "dblclick", {}));
    expect(ringed()).toEqual(["ana", "cat"]);
    expect(filters()).toEqual([]);

    await find("dan");
    expect(ringed()).toEqual(["ana", "cat", "dan"]);

    await press("Show details");
    expect(words(panel())).toContain("3 nodes selected");
    await press("Select several");
    await click("ben");
    expect(ringed()).toEqual(["ben"]);
  });

  test("the button lights the rest of the graph, and Enter adds a node as a tap does", async () => {
    await open(csv());
    await click("ana");
    expect(mark("cat").getAttribute("opacity")).not.toBe("1");
    await press("Select several");
    expect(mark("cat").getAttribute("opacity")).toBe("1");
    await act(async () => mark("dan").focus());
    await enter(mark("dan"));
    expect(ringed()).toEqual(["ana", "dan"]);
  });

  test("a path goes to the node that is found, also with the button on", async () => {
    await open(csv());
    await click("ana");
    await press("Find path…");
    await press("Select several");
    await find("dan");
    expect(words(host.querySelector(".info-zone"))).toContain("Path");
    expect(panel()).toBeNull();
    expect(several()).toBe("true");
  });

  test("a finger held on a button is told what it does", async () => {
    await open(csv());
    const fit = button("Fit");
    const touch = (name: string) =>
      act(async () => {
        const init = { bubbles: true, cancelable: true, isPrimary: true, pointerType: "touch" };
        fit.dispatchEvent(new PointerEvent(name, init));
      });
    await touch("pointerdown");
    await touch("contextmenu");
    expect(words(document.querySelector(".hold-hint"))).toBe(fit.title);
  });

  test("another graph opens with the button off, and so does one with the toolbar away", async () => {
    await open(csv());
    await press("Select several");
    await press("Hide the toolbar");
    await click("ana");
    await click("ben");
    expect(ringed()).toEqual(["ben"]);
    await press("Show interface");
    expect(several()).toBe("true");
    await open(csv(ROWS, "others.csv"));
    expect(several()).toBe("false");
  });
});

test("a window with a mouse has no button for what Shift does, and names Escape", async () => {
  await open(csv());
  const names = [...host.querySelectorAll(".toolbar button")].map(nameOf);
  expect(names).toContain("Re-run layout");
  expect(names).not.toContain("Select several");
  await click("ana");
  await press("Find path…");
  expect(words(host.querySelector("main > [role=status]"))).toContain("Escape cancels.");
});

test("the landing page opens its example with one press", async () => {
  await press("Open this example");
  await until(() => expect(drawn().length).toBeGreaterThan(0));
  expect(drawn()).toContain("Alex Rivera");
});
