/**
 * @vitest-environment jsdom
 *
 * What the app and the canvas have to get right between them: where the nodes
 * are, whether they stay there, and what the view is pointed at. The canvas is
 * the real one, since the coordinates only exist on it. The panels are stood in
 * for by the props they are given, so each test does what a click would.
 */
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "./App";
import type { Sidebar } from "./components/Sidebar";
import { exportAs, parseText, readUrlSource, decodePayload, type ExportFormat } from "./lib/io";
import type { GraphNode } from "./types";

const panels = vi.hoisted(() => ({ sidebar: null as unknown }));

vi.mock("./components/Sidebar", () => ({
  Sidebar: (props: unknown) => {
    panels.sidebar = props;
    return null;
  },
}));

const sidebar = () => panels.sidebar as ComponentProps<typeof Sidebar>;

/** Whether the reader asked for less movement, which runs a layout out at once. */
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

beforeEach(async () => {
  reduced = true;
  window.history.replaceState(null, "", "/");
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
  localStorage.clear();
});

/** One thing done to the app, as a click would do it. */
const go = (what: () => unknown) => act(async () => void (await what()));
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
  for (const mark of host.querySelectorAll(".graph-canvas:not(.ambient) [data-nodes] circle")) {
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
    reduced = still;
    await go(() => sidebar().onClear());
    await open(file);
    await wait(120);
    expectSamePlaces(places(), workspace.positions, 6);
  }
});

test("a layout saved half way through is saved where it had got to", async () => {
  reduced = false;
  await go(() => root?.unmount());
  await go(() => {
    root = createRoot(host);
    root.render(<App />);
  });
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
