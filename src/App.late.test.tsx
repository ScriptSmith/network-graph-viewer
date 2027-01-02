/**
 * @vitest-environment jsdom
 *
 * What one graph must not leave to the next, work that ends after it has gone
 * above all. Whatever takes a while is held back here until the test lets it
 * go, and the panels are stood in for by the props they are given.
 */
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { act, type ComponentProps, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "./App";
import type { GraphCanvas } from "./components/GraphCanvas";
import type { Sidebar } from "./components/Sidebar";
import type { DetachedSourceCard, SourceCard } from "./components/SourceCard";
import type { StatsPanel } from "./components/StatsPanel";
import type { TableDrawer } from "./components/TableDrawer";
import { addColumn, retypeColumn } from "./lib/bulk";
import { encodePayload } from "./lib/io";
import { writeWorkspace, type WorkspaceInput } from "./lib/io/ngv";
import { DEFAULT_METRIC_OPTIONS } from "./lib/metrics";
import { SAMPLES } from "./samples";
import type { CellValue, GraphDoc } from "./types";
import type { WorkerRequest } from "./workers/compute.worker";

const panels = vi.hoisted(() => ({
  sidebar: null as unknown,
  table: null as unknown,
  canvas: null as unknown,
  stats: null as unknown,
}));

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
vi.mock("./components/GraphCanvas", () => ({
  GraphCanvas: (props: object) => {
    panels.canvas = props;
    return null;
  },
}));

/** What the worker and the source engine have been asked and not answered yet. */
const held = vi.hoisted(() => ({
  answers: [] as (() => void)[],
  /** What each worker that was ended had been asked for last. */
  ended: [] as string[],
  progress: (_: { on: string; share?: number }) => {},
  script: {} as unknown,
  rows: null as Promise<void> | null,
  engine: null as Promise<void> | null,
}));

vi.mock("#worker", async () => {
  const { runMetrics } = await import("./lib/metrics");
  return {
    spawnComputeWorker: () => {
      let hear: (event: { data: unknown }) => void = () => {};
      let last = "";
      return {
        addEventListener: (type: string, handler: typeof hear) => {
          if (type === "message") hear = handler;
        },
        terminate: () => held.ended.push(last),
        postMessage(request: WorkerRequest) {
          const { id, kind } = request;
          last = kind;
          if (kind !== "metrics" && kind !== "script") return;
          held.progress = (progress) => hear({ data: { id, progress } });
          const result =
            kind === "script"
              ? held.script
              : runMetrics(request.graph, request.metrics, request.options);
          held.answers.push(() => hear({ data: { id, ok: true, kind, elapsedMs: 0, result } }));
        },
      };
    },
  };
});

/** A file behind a URL, opened as a source: ana to ben to cat. */
vi.mock("#duckdb", async () => {
  const { nativeSource } = await import("./lib/source/native");
  const text = (name: string) => ({ name, type: "text" as const });
  const edges = {
    name: "Edges",
    columns: [text("Person"), text("Friend")],
    rows: [
      { Person: "ana", Friend: "ben" },
      { Person: "ben", Friend: "cat" },
    ],
  };
  const source = nativeSource({ fileName: "far.csv", tables: [edges] });
  const materialize: typeof source.materialize = async (selection) => {
    await held.rows;
    return source.materialize(selection);
  };
  return {
    duckdbSource: async () => {
      await held.engine;
      return { ...source, materialize };
    },
  };
});

const sidebar = () => panels.sidebar as ComponentProps<typeof Sidebar>;
const table = () => panels.table as ComponentProps<typeof TableDrawer>;
const canvas = () => panels.canvas as ComponentProps<typeof GraphCanvas>;
const stats = () => panels.stats as ComponentProps<typeof StatsPanel>;
const card = () => (sidebar().sourcePanel as ReactElement<ComponentProps<typeof SourceCard>>).props;

beforeAll(() => {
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

// The first file opened loads this, and a busy machine takes longer over it
// than `settle` waits.
beforeAll(async () => void (await import("xlsx")));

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
  Object.assign(held, { answers: [], script: {}, rows: null, engine: null });
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

/** One thing done to the app, as a click would do it. */
const go = (what: () => unknown) => act(async () => void (await what()));

/** Long enough for anything that is not being held back. */
const settle = () => go(() => new Promise((done) => setTimeout(done, 20)));

const csv = (rows: string[], name = "graph.csv") =>
  new File([["From,To,Weight", ...rows].join("\n")], name, { type: "text/csv" });

const FIRST = ["ana,ben,1", "ben,cat,2", "cat,ana,3"];
const SECOND = ["ana,xia,1", "xia,yan,2"];

async function open(file: File) {
  await go(() => sidebar().onFile(file));
  await settle();
}

/** A file that is read only once it is told to, and may then turn out broken. */
function slow(file: File, broken = false) {
  const read = file.arrayBuffer.bind(file);
  let finish = () => {};
  const gate = new Promise<void>((done) => (finish = done));
  file.arrayBuffer = async () => {
    await gate;
    if (broken) throw new Error("The disk went away.");
    return read();
  };
  return {
    file,
    finish: async () => {
      await go(finish);
      await settle();
    },
  };
}

/** Until a question is on the screen, which nobody can answer before. */
const seen = () =>
  act(() => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done))));

const answer = async () => {
  const waiting = held.answers.splice(0);
  expect(waiting.length).toBeGreaterThan(0);
  await go(() => waiting.forEach((reply) => reply()));
  await settle();
};

const stage = () =>
  sidebar()
    .doc?.edges.rows.map((r) => `${r.From} ${r.To}`)
    .join(", ") ?? null;
const ON_FIRST = "ana ben, ben cat, cat ana";
const ON_SECOND = "ana xia, xia yan";
const nodeColumns = () => sidebar().doc?.nodes.columns.map((c) => c.name);
const error = () => host.querySelector(".toast.error span")?.textContent ?? null;

/** What a panel is told about something it asked for: null once it went well. */
function told(asked: () => Promise<unknown> | undefined) {
  const outcome: { is: string | null | undefined } = { is: undefined };
  asked()?.then(
    () => (outcome.is = null),
    (e: Error) => (outcome.is = e.message),
  );
  return outcome;
}

/* ---- Opening ---- */

test("a slow file does not replace one opened after it", async () => {
  const late = slow(csv(FIRST));
  await go(() => sidebar().onFile(late.file));
  await open(csv(SECOND));
  await late.finish();
  expect(stage()).toBe(ON_SECOND);

  const broken = slow(csv(FIRST), true);
  await go(() => sidebar().onFile(broken.file));
  await open(csv(SECOND));
  await broken.finish();
  expect(stage()).toBe(ON_SECOND);
  expect(error()).toBeNull();
});

test("a slow file does replace one that was opened before it", async () => {
  const early = slow(csv(FIRST));
  const late = slow(csv(SECOND));
  await go(() => sidebar().onFile(early.file));
  await go(() => sidebar().onFile(late.file));
  await early.finish();
  expect(stage()).toBe(ON_FIRST);
  await late.finish();
  expect(stage()).toBe(ON_SECOND);
});

test("a file still being read when one after it fails is opened all the same", async () => {
  const late = slow(csv(FIRST));
  await go(() => sidebar().onFile(late.file));
  await open(new File(["{"], "broken.json"));
  expect(error()).not.toBeNull();
  await late.finish();
  expect(stage()).toBe(ON_FIRST);
});

test("clearing the stage also calls off a file that is still being read", async () => {
  await open(csv(SECOND));
  const late = slow(csv(FIRST));
  await go(() => sidebar().onFile(late.file));
  await go(() => sidebar().onClear());
  await late.finish();
  expect(stage()).toBeNull();
});

test("a sample opened while a file is read is not replaced by it", async () => {
  const late = slow(csv(FIRST));
  await go(() => sidebar().onFile(late.file));
  await go(() => sidebar().onSample(SAMPLES[0]));
  const sample = sidebar().doc;
  expect(sample).not.toBeNull();
  await late.finish();
  expect(sidebar().doc).toBe(sample);
});

test("a gist that comes in late leaves the graph, the address and the gist to save to alone", async () => {
  let arrive = () => {};
  const id = "aa11bb22cc33dd44ee55ff66aa77bb88";
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    await new Promise<void>((done) => (arrive = done));
    const files = { "graph.csv": { filename: "graph.csv", content: `From,To\n${FIRST}` } };
    return new Response(JSON.stringify({ id, files }), { status: 200 });
  });
  await go(() => sidebar().onGist(id));
  await settle();
  await open(csv(SECOND));
  await go(() => arrive());
  await settle();
  expect(stage()).toBe(ON_SECOND);
  expect(sidebar().gistId).toBeNull();
  expect(window.location.href).not.toContain(id);
});

test("a large file opens after a small one that was asked for before it", async () => {
  let start = () => {};
  held.engine = new Promise((done) => (start = done));
  const early = slow(csv(FIRST));
  await go(() => sidebar().onFile(early.file));
  await go(() => sidebar().onFile(csv(Array(250_000).fill("ana,ben,1"), "large.csv")));
  await settle();
  await early.finish();
  expect(stage()).toBe(ON_FIRST);
  expect(sidebar().sourcePanel).toBeNull();
  await go(start);
  await settle();
  expect(card().name).toBe("large.csv");
  expect(stage()).toBe(ON_FIRST);
});

test("a link to JSON that comes in late does not replace what was opened since", async () => {
  let arrive = () => {};
  let body = JSON.stringify([{ From: "ana", To: "ben" }]);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    await new Promise<void>((done) => (arrive = done));
    return new Response(body);
  });
  const ask = () => go(() => sidebar().onOpenUrl("https://example.org/far.json"));
  await ask();
  await go(() => arrive());
  await settle();
  expect(stage()).toBe("ana ben");

  for (const late of [body, "{"]) {
    body = late;
    await go(() => sidebar().onClear());
    await ask();
    await open(csv(SECOND));
    await go(() => arrive());
    await settle();
    expect(stage()).toBe(ON_SECOND);
    expect(error()).toBeNull();
  }
});

test("a link to a graph file opens the graph, and not as a table", async () => {
  const body = "digraph { ana -> ben; ben -> cat }";
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body));
  await go(() => sidebar().onOpenUrl("https://example.org/far.dot"));
  await settle();
  expect(error()).toBeNull();
  expect(sidebar().sourcePanel).toBeFalsy();
  expect(canvas().base.nodes.map((node) => node.id)).toEqual(["ana", "ben", "cat"]);
});

test("a link that is read late does not replace what was opened since", async () => {
  await open(csv(FIRST));
  const payload = await encodePayload(writeWorkspace(sidebar().exportInput() as WorkspaceInput));
  let read = () => {};
  const gate = new Promise<void>((done) => (read = done));
  const Unpack = DecompressionStream;
  vi.stubGlobal(
    "DecompressionStream",
    class {
      writable: WritableStream;
      readable: ReadableStream;
      constructor(format: CompressionFormat) {
        const { writable, readable } = new Unpack(format);
        this.writable = writable;
        this.readable = readable.pipeThrough(
          new TransformStream({
            async transform(chunk, out) {
              await gate;
              out.enqueue(chunk);
            },
          }),
        );
      }
    },
  );
  onTestFinished(() => void vi.stubGlobal("DecompressionStream", Unpack));
  await go(() => {
    window.history.replaceState(null, "", `#data=${payload}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await settle();
  await open(csv(SECOND));
  await go(() => read());
  await settle();
  expect(stage()).toBe(ON_SECOND);
  expect(window.location.hash).toBe("");
});

test("a link given up while it is on its way leaves the page as it was", async () => {
  const table = "https://example.org/far.csv";
  const id = "aa11bb22cc33dd44ee55ff66aa77bb88";
  vi.spyOn(globalThis, "fetch").mockImplementation(
    (_url, init) =>
      new Promise((_, reject) => {
        init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
      }),
  );
  const page = () => [host.innerHTML, window.location.href, stage(), sidebar().gistId];
  const opening = () =>
    [...host.querySelectorAll(".empty-card, .toast")].find((shown) =>
      shown.textContent!.startsWith("Opening the file"),
    );
  /** Open either kind of link, and give it up before anything has come of it. */
  const giveUp = async () => {
    for (const link of [table, "https://example.org/far.json"]) {
      let start = () => {};
      held.engine = new Promise((done) => (start = done));
      const before = page();
      await go(() => sidebar().onOpenUrl(link));
      await settle();
      await go(() => opening()!.querySelector("button")!.click());
      expect(page()).toEqual(before);
      // The engine that was on its way finds nobody waiting.
      await go(start);
      await settle();
      expect(page()).toEqual(before);
    }
    held.engine = null;
  };
  await giveUp();

  // In front of a card on the empty page.
  await go(() => sidebar().onOpenUrl(table));
  await settle();
  expect(host.querySelector(".source-card")).not.toBeNull();
  await giveUp();

  // And of one over a graph that has its address in the address bar.
  await open(csv(FIRST));
  await go(() => sidebar().onGistSaved(id));
  expect(window.location.href).toContain(id);
  const picture = { image: "https://pictures.example/ana.png" };
  await go(() =>
    sidebar().onStyleChange({ typeStyles: { column: "Id", styles: { ana: picture } } }),
  );
  await seen();
  await go(() => only("Load images").click());
  await giveUp();
  expect(canvas().allowRemoteImages).toBe(true);
  await go(() => sidebar().onOpenUrl(table));
  await settle();
  await go(() => sidebar().onGistSaved(id));
  const { selection } = card();
  await giveUp();
  expect(card()).toMatchObject({ mode: "open", name: table });
  expect(card().selection).toBe(selection);
});

test("rows that are loaded end the link that was asked for before them", async () => {
  await go(() => sidebar().onOpenUrl("https://example.org/one.csv"));
  await settle();
  const load = () =>
    [...host.querySelectorAll<HTMLButtonElement>(".source-card button")]
      .find((button) => button.textContent === "Load")!
      .click();
  let start = () => {};
  held.engine = new Promise((done) => (start = done));
  await go(() => sidebar().onOpenUrl("https://example.org/two.csv"));
  await go(load);
  await settle();
  expect(host.textContent).not.toContain("Opening the file");
  await go(start);
  await settle();
  expect(card()).toMatchObject({ mode: "live", name: "https://example.org/one.csv" });
});

/** The app as another page has it, where a paste asks before it replaces a graph. */
const embedded = () => go(() => root!.render(<App key="embedded" embed={{}} />));

async function paste(rows: string[]) {
  const text = ["From,To", ...rows].join("\n");
  const clipboardData = { getData: () => text, files: [] };
  await go(() =>
    host.dispatchEvent(Object.assign(new Event("paste", { bubbles: true }), { clipboardData })),
  );
  await settle();
}
const question = () => host.querySelector("dialog p")?.textContent ?? null;
const reply = (name: string) => go(() => only(name).click());

test("a no to a paste calls off nothing that was asked for before it", async () => {
  await embedded();
  let arrive = () => {};
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    await new Promise<void>((done) => (arrive = done));
    const files = { "graph.csv": { filename: "graph.csv", content: "From,To\nmia,noa" } };
    return new Response(JSON.stringify({ id: "a", files }), { status: 200 });
  });
  const gist = async () => {
    const early = slow(csv(FIRST));
    await go(() => sidebar().onFile(early.file));
    await go(() => sidebar().onGist("aa11bb22cc33dd44ee55ff66aa77bb88"));
    await early.finish();
    expect(stage()).toBe(ON_FIRST);
    await paste(SECOND);
    expect(question()).not.toBeNull();
    await seen();
  };
  await gist();
  await reply("Keep this graph");
  await go(() => arrive());
  await settle();
  expect(stage()).toBe("mia noa");
  expect(question()).toBeNull();

  // One that comes before the answer is what the question is about from then on,
  // and a yes that was meant for the graph before it doesn't count.
  await gist();
  const early = new MouseEvent("click", { bubbles: true });
  Object.defineProperty(early, "timeStamp", { value: performance.now() });
  await go(() => arrive());
  await settle();
  expect(stage()).toBe("mia noa");
  await seen();
  await go(() => only("Replace the graph").dispatchEvent(early));
  expect(stage()).toBe("mia noa");
  expect(question()).not.toBeNull();
  await reply("Replace the graph");
  expect(stage()).toBe(ON_SECOND);
});

test("a dropped file that is overtaken while it is read is not asked about", async () => {
  await embedded();
  await open(csv(FIRST));
  const early = slow(new File(["graph { mia -- noa }"], "late.dot"));
  const drop = new Event("drop", { bubbles: true });
  const dataTransfer = { files: [early.file] };
  await go(() => host.querySelector(".app")!.dispatchEvent(Object.assign(drop, { dataTransfer })));
  await open(csv(SECOND));
  expect(stage()).toBe(ON_SECOND);
  await early.finish();
  expect(question()).toBeNull();
  expect(stage()).toBe(ON_SECOND);
});

/* ---- Working on what is open ---- */

const compute = () => sidebar().onCompute(["degree"], DEFAULT_METRIC_OPTIONS);

test("metrics worked out for one graph are not written into the next", async () => {
  await open(csv(FIRST));
  const run = told(compute);
  await settle();
  await open(csv(SECOND));
  const columns = nodeColumns();
  await answer();
  expect(nodeColumns()).toEqual(columns);
  expect(run.is).toContain("changed while this was running");
});

test("metrics still land in the graph they are for after an edit to it", async () => {
  await open(csv(FIRST));
  const run = told(compute);
  await settle();
  await go(() => table().onEditCell("edges", 0, "Weight", 7));
  await answer();
  expect(run.is).toBeNull();
  expect(nodeColumns()).toContain("Degree");
  expect(sidebar().doc?.edges.rows[0].Weight).toBe(7);
});

/** What a run comes to when all this is done before it is back. */
async function during(edits: () => unknown, weightColumn: string | null = null) {
  const options = { ...DEFAULT_METRIC_OPTIONS, weightColumn };
  const run = told(() => sidebar().onCompute(["pagerank"], options));
  await settle();
  await go(edits);
  await answer();
  const landed = nodeColumns()?.includes("PageRank") ?? false;
  expect(run.is === null).toBe(landed);
  if (!landed) expect(run.is).toContain("The graph changed while this was running");
  return landed ? "landed" : "left out";
}

test("a run is left out when what it measured is not what the graph has any more", async () => {
  const oneGone = async () => {
    await open(csv(FIRST));
    await go(() => table().onDeleteRow("edges", 0));
  };
  await oneGone();
  expect(await during(() => table().onUndo())).toBe("left out");
  await oneGone();
  expect(await during(() => table().onDeleteRow("nodes", 0))).toBe("left out");
  await oneGone();
  expect(await during(() => table().onEditCell("edges", 0, "To", "dan"))).toBe("left out");
  await oneGone();
  expect(await during(() => sidebar().onDirectedChange(false))).toBe("left out");
  await oneGone();
  expect(await during(() => table().onEditCell("edges", 0, "Weight", 9), "Weight")).toBe(
    "left out",
  );
});

test("a run is kept through edits that it has nothing to do with", async () => {
  const cells = () => table().onEditCell("edges", 0, "Weight", 9);
  await open(csv(FIRST));
  expect(await during(cells)).toBe("landed");

  // Two edits that together change nothing.
  await open(csv(FIRST));
  await go(() => table().onDeleteRow("edges", 0));
  const back = async () => {
    await go(() => table().onUndo());
    await go(() => table().onRedo());
  };
  expect(await during(back, "Weight")).toBe("landed");

  // Of the rows that a filter leaves out, and of the filter itself.
  const heavy = async () => {
    await open(csv(FIRST));
    await go(() =>
      sidebar().onChainChange([
        {
          id: "heavy",
          enabled: true,
          kind: "column",
          table: "edges",
          column: "Weight",
          op: { kind: "range", min: 2, max: null },
        },
      ]),
    );
  };
  await heavy();
  expect(await during(() => table().onDeleteRow("edges", 0))).toBe("landed");
  await heavy();
  expect(await during(() => table().onRenameColumn("edges", "Weight", "Load"))).toBe("landed");
  await heavy();
  expect(await during(() => sidebar().onChainChange([]))).toBe("landed");
  await heavy();
  expect(await during(cells)).toBe("left out");
});

test("a run weighted by amounts goes by what they come to, however they are written", async () => {
  const amount = (value: CellValue) => () => table().onEditCell("edges", 1, "Weight", value);
  const opened = async () => {
    await open(csv(["ana,ben,$1.50", "ben,cat,2", "cat,ana,3"]));
    await go(amount("$20"));
  };
  await opened();
  expect(await during(amount("$30"), "Weight")).toBe("left out");
  await opened();
  expect(await during(amount(20), "Weight")).toBe("landed");
  await opened();
  const asText = (doc: GraphDoc) => retypeColumn(doc, "edges", "Weight", "text");
  expect(await during(() => table().onBulkEdit("making text of it", asText), "Weight")).toBe(
    "landed",
  );
  expect(sidebar().doc?.edges.rows.map((row) => row.Weight)).toEqual(["$1.50", "$20", "3"]);
});

test("a script's result is left out when a cell or an edge that it was given has changed", async () => {
  held.script = { ana: 4 };
  const mine = async (edits: () => unknown) => {
    await open(csv(FIRST));
    const run = told(() => sidebar().onScript({ code: "", mode: "node", column: "Mine" }));
    await settle();
    await go(edits);
    await answer();
    expect(run.is === null).toBe(nodeColumns()?.includes("Mine"));
    return run.is;
  };
  expect(await mine(() => {})).toBeNull();
  expect(await mine(() => table().onDeleteRow("edges", 0))).toContain("The graph changed");
  // It may have read any of them.
  expect(await mine(() => table().onEditCell("edges", 0, "Weight", 9))).toContain(
    "The graph changed",
  );
  // This one came after it.
  expect(
    await mine(() =>
      table().onBulkEdit("a new column", (doc) => addColumn(doc, "nodes", "Later", "text")),
    ),
  ).toBeNull();
});

test("a yes to pictures holds through a measure and a projection, and ends with a script", async () => {
  await open(csv(FIRST));
  const picture = { image: "https://pictures.example/ana.png" };
  await go(() =>
    sidebar().onStyleChange({ typeStyles: { column: "Id", styles: { ana: picture } } }),
  );
  await seen();
  await go(() => only("Load images").click());
  const methods = () => sidebar().doc?.nodes.columns.map((c) => c.method?.by);
  const later = (name: string) => () =>
    table().onBulkEdit("a new column", (doc) => addColumn(doc, "nodes", name, "text"));

  // Each of the runs lands on a graph that was edited while it was out.
  expect(await during(later("One"))).toBe("landed");
  expect(methods()).toEqual([undefined, undefined, "metric"]);
  expect(canvas().allowRemoteImages).toBe(true);

  await go(() => sidebar().onProject("source"));
  expect(canvas().allowRemoteImages).toBe(true);
  await go(() => table().onUndo());
  expect(canvas().allowRemoteImages).toBe(true);

  held.script = { ana: 4 };
  const run = told(() => sidebar().onScript({ code: "", mode: "node", column: "Mine" }));
  await settle();
  await go(later("Two"));
  await answer();
  expect(run.is).toBeNull();
  expect(methods()).toEqual([undefined, undefined, "metric", undefined, "script"]);
  expect(canvas().allowRemoteImages).toBe(false);
});

test("metrics are dropped once other rows are under the same graph, and not after an undo", async () => {
  await open(csv(FIRST));
  const before = told(compute);
  await settle();
  await go(() => sidebar().onProject("source"));
  await answer();
  expect(before.is).toContain("changed while this was running");
  expect(nodeColumns()).not.toContain("Degree");

  const during = told(compute);
  await settle();
  await go(() => table().onUndo());
  await answer();
  expect(during.is).toContain("changed while this was running");
  expect(nodeColumns()).not.toContain("Degree");
});

test("what a script made for one graph is not used on the next", async () => {
  await open(csv(FIRST));
  held.script = { ana: 4 };
  const metric = told(() => sidebar().onScript({ code: "", mode: "node", column: "Mine" }));
  await settle();
  await open(csv(SECOND));
  await answer();
  expect(nodeColumns()).not.toContain("Mine");
  expect(metric.is).toContain("changed while this was running");

  held.script = { ana: { x: 1, y: 2 } };
  const layout = told(() => sidebar().onScript({ code: "", mode: "layout", column: "" }));
  await settle();
  await open(csv(FIRST));
  await answer();
  expect(sidebar().layout).toBe("force");
  expect(layout.is).toContain("changed while this was running");
});

test("an update that is ready after another graph was opened says nothing and does nothing", async () => {
  await open(csv(FIRST));
  for (const broken of [false, true]) {
    const late = slow(csv([...FIRST, "ana,dan,4"]), broken);
    await go(() => sidebar().onUpdateFile(late.file));
    await open(csv(SECOND));
    await late.finish();
    expect(stage()).toBe(ON_SECOND);
    expect(error()).toBeNull();
  }
});

/** Everything the window says but its faults. */
const notice = () =>
  [...host.querySelectorAll(".toast:not(.error) > span")].map((s) => s.textContent).join(" ");
const stop = () => go(() => only("Stop").click());
const only = (name: string) => {
  const found = [...host.querySelectorAll("button")].filter((b) => b.textContent === name);
  expect(found).toHaveLength(1);
  return found[0];
};
/** Long enough for the window to say what it is waiting for. */
const linger = () => go(() => new Promise((done) => setTimeout(done, 450)));

/** Work out the degrees, for the next update to do again. */
async function measured() {
  void told(compute);
  await settle();
  await answer();
  expect(nodeColumns()).toContain("Degree");
}

test("an update says what it is working out, and can be stopped", async () => {
  await open(csv(FIRST));
  await measured();
  const before = sidebar().doc;
  await go(() => sidebar().onUpdateFile(csv(SECOND, "second.csv")));
  await linger();
  expect(notice()).toBe('Updating the data from "second.csv". Working out Degree…');
  await go(() => held.progress({ on: "Degree", share: 0.429 }));
  expect(notice()).toBe('Updating the data from "second.csv". Working out Degree… Degree: 42%');
  // Said out loud once, and not at every step.
  expect(host.querySelector(".toast [aria-hidden]")?.textContent).toBe(" Degree: 42%");
  held.ended = [];
  await stop();
  expect(held.ended).toEqual(["metrics"]);
  expect(notice()).toBe("");
  await answer();
  expect(sidebar().doc).toBe(before);
  expect([notice(), error()]).toEqual(["", null]);

  // One asked for while another is at work takes its place.
  await go(() => sidebar().onUpdateFile(csv(SECOND, "second.csv")));
  await settle();
  await go(() => sidebar().onUpdateFile(csv([...FIRST, "ana,dan,4"], "third.csv")));
  await linger();
  expect(notice()).toContain('"third.csv"');
  await answer();
  expect(stage()).toBe(`${ON_FIRST}, ana dan`);
  expect(notice()).toContain('Updated the data from "third.csv"');
  expect(error()).toBeNull();
});

test("an update that lands while a large file waits for a selection leaves its card", async () => {
  await open(csv(FIRST));
  await measured();
  await go(() => sidebar().onUpdateFile(csv(SECOND, "second.csv")));
  await settle();
  await go(() => sidebar().onOpenUrl("https://example.org/far.csv"));
  await vi.waitFor(async () => {
    await settle();
    expect(sidebar().sourcePanel).not.toBeNull();
  });
  await answer();
  expect(stage()).toBe(ON_SECOND);
  expect(card()).toMatchObject({ mode: "open", name: "https://example.org/far.csv" });

  // It opens in place of the graph, as it would have.
  await go(() => card().onSelectionChange({ ...card().selection, seeds: ["ana"] }));
  await go(() => card().onLoad());
  await settle();
  expect(sidebar().doc?.edges.rows).toHaveLength(1);
  expect(card().mode).toBe("live");
});

/** Open the large file behind a link, and the one edge at ana out of it. */
async function openPart() {
  await go(() => sidebar().onOpenUrl("https://example.org/far.csv"));
  await vi.waitFor(async () => {
    await settle();
    expect(sidebar().sourcePanel).not.toBeNull();
  });
  await go(() => card().onSelectionChange({ ...card().selection, seeds: ["ana"] }));
  await go(() => card().onLoad());
  await settle();
  expect(sidebar().doc?.edges.rows).toHaveLength(1);
}

test("to stop an update ends a script that is run again for it", async () => {
  await open(csv(FIRST));
  held.script = { ana: 4 };
  void told(() => sidebar().onScript({ code: "", mode: "node", column: "Mine" }));
  await settle();
  await answer();
  const before = sidebar().doc;
  await go(() => sidebar().onUpdateFile(csv(SECOND, "second.csv")));
  await linger();
  expect(notice()).toBe('Updating the data from "second.csv". Working out "Mine"…');
  held.ended = [];
  await stop();
  expect(held.ended).toEqual(["script"]);
  await answer();
  expect(sidebar().doc).toBe(before);
  expect([notice(), error()]).toEqual(["", null]);
});

test("loading more rows says what it is working out, and can be stopped", async () => {
  await open(csv(FIRST));
  await openPart();
  await measured();
  const before = sidebar().doc;
  await go(() => stats().onExpandFrom("ben"));
  await linger();
  expect(notice()).toBe("Loading more rows. Working out Degree…");
  held.ended = [];
  await stop();
  expect(held.ended).toEqual(["metrics"]);
  // The card says what the rows here are again, without waiting for the worker.
  expect(card().selection.seeds).toEqual(["ana"]);
  await answer();
  expect(sidebar().doc).toBe(before);
  expect([notice(), error()]).toEqual(["", null]);

  // Stopped before the rows have come.
  let arrive = () => {};
  held.rows = new Promise((done) => (arrive = done));
  await go(() => stats().onExpandFrom("ben"));
  await linger();
  expect(notice()).toBe("Loading more rows.");
  await stop();
  await go(() => arrive());
  await settle();
  expect(card().selection.seeds).toEqual(["ana"]);
  expect(sidebar().doc).toBe(before);

  await go(() => stats().onExpandFrom("ben"));
  await settle();
  await answer();
  expect(card().selection.seeds).toEqual(["ana", "ben"]);
  expect(sidebar().doc?.edges.rows).toHaveLength(2);
});

test("a load of more rows that is called off leaves everything as it was", async () => {
  await open(csv(FIRST));
  await openPart();
  const picture = { image: "https://pictures.example/ana.png" };
  await go(() =>
    sidebar().onStyleChange({ typeStyles: { column: "Id", styles: { ana: picture } } }),
  );
  await seen();
  await go(() => only("Load images").click());
  const before = sidebar().doc;

  // In the message, on a load that was asked for elsewhere, and on the card.
  const wider = { ...card().selection, seeds: ["ana", "ben"] };
  const ways = [
    { ask: () => stats().onExpandFrom("ben"), callOff: () => only("Stop").click(), left: ["ana"] },
    { ask: () => stats().onExpandFrom("ben"), callOff: () => card().onStop(), left: ["ana"] },
    { ask: () => card().onLoad(), callOff: () => card().onStop(), left: ["ana", "ben"] },
  ];
  for (const { ask, callOff, left } of ways) {
    let arrive = () => {};
    held.rows = new Promise((done) => (arrive = done));
    if (left.length > 1) await go(() => card().onSelectionChange(wider));
    await go(ask);
    await linger();
    expect(card().loading).toBe(true);
    expect(notice()).toContain("Loading more rows.");
    await go(callOff);
    const expectAsBefore = () => {
      expect(card()).toMatchObject({ loading: false, error: null });
      expect(card().selection.seeds).toEqual(left);
      expect(sidebar().doc).toBe(before);
      expect([notice(), error()]).toEqual(["", null]);
      expect(canvas().allowRemoteImages).toBe(true);
    };
    expectAsBefore();
    // The source may not have heard in time.
    await go(() => arrive());
    await settle();
    expectAsBefore();
  }
  await go(() => card().onLoad());
  await settle();
  expect(sidebar().doc?.edges.rows).toHaveLength(2);
  expect(canvas().allowRemoteImages).toBe(false);
});

test("loading more rows asks before it runs a script that came with a file", async () => {
  await open(csv(FIRST));
  await openPart();
  held.script = { ana: 1, ben: 1 };
  void told(() => sidebar().onScript({ code: "return 1;", mode: "node", column: "Mine" }));
  await settle();
  await answer();
  // The script was run here, so more rows come without a question.
  await go(() => stats().onExpandFrom("ben"));
  await settle();
  await answer();
  expect(sidebar().doc?.edges.rows).toHaveLength(2);

  await go(() => table().onUndo());
  const saved = writeWorkspace(sidebar().exportInput() as WorkspaceInput);
  await open(new File([saved], "part.ngv.json"));
  const { onReattachUrl } = (
    sidebar().sourcePanel as ReactElement<ComponentProps<typeof DetachedSourceCard>>
  ).props;
  await go(() => onReattachUrl("https://example.org/far.csv"));
  await settle();
  await go(() => stats().onExpandFrom("ben"));
  await settle();
  expect(held.answers).toEqual([]);
  expect(sidebar().doc?.edges.rows).toHaveLength(1);
  await seen();
  await go(() => only("Go on without it").click());
  await settle();
  expect(sidebar().doc?.edges.rows).toHaveLength(2);
  expect(nodeColumns()).toEqual(["Id"]);
  expect(notice()).toContain('"Mine" could not be worked out');
  expect(notice()).toContain("Undo brings it back.");
  await go(() => table().onUndo());
  expect(nodeColumns()).toEqual(["Id", "Mine"]);
});

test("a colour and a filter chosen while an update is prepared are kept", async () => {
  await open(csv(FIRST));
  const late = slow(csv([...FIRST, "ana,dan,4"]));
  await go(() => sidebar().onUpdateFile(late.file));
  await go(() => sidebar().onStyleChange({ nodeColor: "metric:in" }));
  await go(() =>
    sidebar().onChainChange([
      { id: "two", enabled: true, kind: "degree", mode: "all", min: 2, max: null },
    ]),
  );
  await late.finish();
  expect(sidebar().doc?.edges.rows).toHaveLength(4);
  expect(sidebar().style.nodeColor).toBe("metric:in");
  expect(sidebar().chain).toHaveLength(1);
});

test("rows from a source that come after another graph was opened are not spoken of", async () => {
  await open(csv(FIRST));
  await openPart();

  // Held in the metrics that follow the rows, where the source has done its part.
  await measured();
  await go(() => card().onLoad());
  await settle();
  await open(csv(SECOND));
  await answer();
  expect(stage()).toBe(ON_SECOND);
  expect(error()).toBeNull();
});

test("a gist saved from one graph is not where the next one is saved", async () => {
  await open(csv(FIRST));
  const { onGistSaved } = sidebar();
  await open(csv(SECOND));
  await go(() => onGistSaved("aa11bb22cc33dd44ee55ff66aa77bb88"));
  expect(sidebar().gistId).toBeNull();
  expect(window.location.href).not.toContain("aa11bb22");

  await go(() => sidebar().onGistSaved("aa11bb22cc33dd44ee55ff66aa77bb88"));
  expect(sidebar().gistId).toBe("aa11bb22cc33dd44ee55ff66aa77bb88");
});

test("a pinned node stays pinned under another name, and under its old one again", async () => {
  await open(csv(FIRST));
  await go(() => canvas().onPinNode?.("ben"));
  await go(() => table().onEditCell("nodes", 1, "Id", "bea"));
  expect([...(canvas().pinned ?? [])]).toEqual(["bea"]);
  await go(() => table().onUndo());
  expect([...(canvas().pinned ?? [])]).toEqual(["ben"]);
  await go(() => table().onRedo());
  expect([...(canvas().pinned ?? [])]).toEqual(["bea"]);

  // Rows that move up or down for another reason don't pass their pins around.
  await go(() => table().onDeleteRow("nodes", 0));
  await go(() => table().onUndo());
  expect([...(canvas().pinned ?? [])]).toEqual(["bea"]);
});

test("undoing a merge gives the pin back to the node that had it", async () => {
  const pins = () => [...(canvas().pinned ?? [])].sort();
  await open(csv(FIRST));
  await go(() => canvas().onPinNode?.("ana"));
  await go(() => table().onEditCell("nodes", 0, "Id", "ben"));
  expect(pins()).toEqual(["ben"]);
  await go(() => canvas().onPinNode?.("cat"));
  await go(() => table().onUndo());
  expect(pins()).toEqual(["ana", "cat"]);
  await go(() => table().onRedo());
  expect(pins()).toEqual(["ben", "cat"]);
});

test("undoing a merge selects the node that was selected, unless another has been since", async () => {
  const select = (id: string) => go(() => table().onSelect({ kind: "node", id }));
  const selected = () => canvas().selection;
  await open(csv(FIRST));
  await select("ana");
  await go(() => table().onEditCell("nodes", 0, "Id", "ben"));
  expect(selected()).toEqual({ kind: "node", id: "ben" });
  await go(() => table().onEditCell("nodes", 0, "Id", "bea"));
  expect(selected()).toEqual({ kind: "node", id: "bea" });
  await go(() => table().onUndo());
  await go(() => table().onUndo());
  expect(selected()).toEqual({ kind: "node", id: "ana" });
  await go(() => table().onRedo());
  expect(selected()).toEqual({ kind: "node", id: "ben" });

  // Chosen after the merge, it is that node and no other.
  await select("cat");
  await select("ben");
  await go(() => table().onUndo());
  expect(selected()).toEqual({ kind: "node", id: "ben" });

  // An edge goes the same way.
  await go(() => table().onSelect({ kind: "edge", source: "cat", target: "ana" }));
  await go(() => table().onRedo());
  expect(selected()).toMatchObject({ source: "cat", target: "ben" });
  await go(() => table().onUndo());
  expect(selected()).toMatchObject({ source: "cat", target: "ana" });
});

test("undoing a rename leaves a node unpinned that was let go since", async () => {
  await open(csv(FIRST));
  await go(() => canvas().onPinNode?.("ben"));
  await go(() => table().onEditCell("nodes", 1, "Id", "bea"));
  await go(() => stats().onTogglePin("bea"));
  await go(() => table().onUndo());
  expect([...(canvas().pinned ?? [])]).toEqual([]);
});

/* ---- The layout ---- */

test("a layout script places the graph it was run on and no other", async () => {
  await open(csv(FIRST));
  held.script = { ana: { x: 1, y: 2 }, ben: { x: 3, y: 4 }, cat: { x: 5, y: 6 } };
  const place = async () => {
    void told(() => sidebar().onScript({ code: "", mode: "layout", column: "" }));
    await settle();
    await answer();
    expect(sidebar().layout).toBe("script");
    expect(canvas().scriptedTargets?.size).toBe(3);
  };

  await place();
  const saved = writeWorkspace(sidebar().exportInput() as WorkspaceInput);
  await open(csv(SECOND));
  expect(sidebar().layout).toBe("force");
  expect(canvas().scriptedTargets).toBeNull();

  // One saved with a script's layout still says so, without the last one's places.
  await place();
  await open(new File([saved], "scripted.ngv.json"));
  expect(sidebar().layout).toBe("script");
  expect(canvas().scriptedTargets).toBeNull();
});

test("a node that a script placed keeps its place under another name, and back", async () => {
  await open(csv(FIRST));
  held.script = { ana: { x: 1, y: 2 }, ben: { x: 3, y: 4 }, cat: { x: 5, y: 6 } };
  void told(() => sidebar().onScript({ code: "", mode: "layout", column: "" }));
  await settle();
  await answer();
  const at = (id: string) => canvas().scriptedTargets?.get(id);

  await go(() => table().onEditCell("nodes", 0, "Id", "anna"));
  expect(at("anna")).toEqual({ x: 1, y: 2 });
  // Merged into one that has a place of its own.
  await go(() => table().onEditCell("nodes", 0, "Id", "ben"));
  expect(at("ben")).toEqual({ x: 3, y: 4 });
  await go(() => table().onUndo());
  await go(() => table().onUndo());
  expect([at("ana"), at("ben")]).toEqual([
    { x: 1, y: 2 },
    { x: 3, y: 4 },
  ]);
});

/** Two places on the map, with their coordinates in columns of these names. */
const placed = (lat: string, lon: string) =>
  new File(
    [
      JSON.stringify({
        nodes: [
          { id: "ana", [lat]: 52, [lon]: 4 },
          { id: "ben", [lat]: 48, [lon]: 2 },
        ],
        links: [{ source: "ana", target: "ben" }],
      }),
    ],
    "placed.json",
  );

test("the map asks for its columns only while it has none", async () => {
  await open(placed("Lat", "Lon"));
  await go(() => sidebar().onLayoutChange("geo"));
  expect(sidebar().layoutParams).toMatchObject({ latColumn: "Lat", lonColumn: "Lon" });
  expect(notice()).toBe("");

  await go(() => sidebar().onLayoutParamChange("lonColumn", ""));
  expect(notice()).toContain("Choose the latitude and longitude columns");
  await go(() => sidebar().onLayoutParamChange("lonColumn", "Lon"));
  expect(notice()).toBe("");

  await go(() => sidebar().onLayoutParamChange("latColumn", ""));
  await go(() => sidebar().onLayoutChange("circle"));
  expect(notice()).toBe("");
});

test("the map does not ask first and find the columns after", async () => {
  const said: string[] = [];
  const watch = new MutationObserver(() => said.push(notice()));
  watch.observe(host, { childList: true, subtree: true, characterData: true });
  onTestFinished(() => watch.disconnect());
  await open(placed("Lat", "Lon"));
  await go(() => sidebar().onLayoutChange("geo"));
  expect(said.join(" ")).not.toContain("Choose");
});

test("the map reads the next graph by that graph's own columns", async () => {
  await open(placed("Lat", "Lon"));
  await go(() => sidebar().onLayoutChange("geo"));
  await open(placed("Latitude", "Longitude"));
  expect(sidebar().layoutParams).toMatchObject({ latColumn: "Latitude", lonColumn: "Longitude" });
  expect(notice()).toBe("");
});
