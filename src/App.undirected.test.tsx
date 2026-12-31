/**
 * @vitest-environment jsdom
 *
 * What the app shows of a graph whose edges have no direction. Everything is
 * real, since the question is whether any part of it still speaks of one.
 */
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "./App";
import { buildDoc } from "./lib/doc";
import type { FilterStep } from "./lib/filter";
import { parseWorkspace } from "./lib/io";
import { writeWorkspace } from "./lib/io/ngv";
import { DEFAULT_STYLE, type GraphDoc, type Row } from "./types";

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = ((query: string) =>
    ({
      matches: query.includes("reduced-motion"),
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
  // The rows are virtualized, so a pane with no size draws none of them.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(600);
});

let root: Root | null = null;
let host: HTMLElement;
let doc: GraphDoc;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

const step = (spec: object, i: number) => ({ id: `s${i}`, enabled: true, ...spec }) as FilterStep;

/** Every step that goes by direction, and a style that does. */
const CHAIN = [
  { kind: "ego", centers: ["ana"], depth: 6, direction: "in" },
  { kind: "degree", mode: "in", min: 1, max: null },
  { kind: "mutual" },
  { kind: "backbone", alpha: 1, weightColumn: "Weight" },
].map(step);

const ROWS: Row[] = [
  { Person: "ana", Friend: "ben", Weight: 1 },
  { Person: "ben", Friend: "ana", Weight: 2 },
  { Person: "cat", Friend: "ben", Weight: 3 },
  { Person: "ben", Friend: "cat", Weight: 4 },
];

/** The whole app over a small graph, with all three panels open. */
async function open(undirected: boolean, columns = ["Person", "Friend", "Weight"], rows = ROWS) {
  const table = {
    name: "Edges",
    columns: [
      { name: "Person", type: "text" as const },
      { name: "Friend", type: "text" as const },
      { name: "Weight", type: "number" as const },
    ].filter(({ name }) => columns.includes(name)),
    rows,
  };
  doc = { ...buildDoc("friends", table), ...(undirected ? { undirected: true as const } : {}) };
  const text = writeWorkspace({
    doc,
    graph: null,
    style: { ...DEFAULT_STYLE, nodeSize: "metric:in" },
    chain: CHAIN,
    layout: "circle",
    layoutParams: {},
    showIsolated: false,
    preventOverlap: false,
  });
  const initial = parseWorkspace(text, "friends").workspace;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <App
        embed={{
          initial,
          panels: ["sidebar", "table", "stats"],
          onChange: ({ tables }) => (doc = tables?.doc ?? doc),
        }}
      />,
    ),
  );
}

const click = (what: Element | null | undefined) =>
  act(async () => void what?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const box = (label: string) =>
  [...host.querySelectorAll("label")]
    .find((l) => l.textContent === label)
    ?.querySelector<HTMLInputElement>("input");
const node = (id: string) =>
  [...host.querySelectorAll(".graph-canvas [data-nodes] circle")].find(
    (c) => (c as unknown as { __data__: { id: string } }).__data__.id === id,
  );
const link = () => host.querySelector(".graph-canvas [data-hits] path");
const details = () => host.querySelector(".node-details");
const hover = (what: Element | null | undefined) =>
  act(async () => void what?.dispatchEvent(new MouseEvent("mouseenter")));
const tip = () => host.querySelector(".graph-tooltip")?.textContent;

/**
 * Everything on screen that is read or read out, but for the one switch, the
 * arrow keys, the name a step is saved under for graphs that have directions,
 * and the measure that says it only goes by them where there are some.
 */
function said(): string {
  const spoken = [...host.querySelectorAll("[aria-label], [title]")].flatMap((e) => [
    e.getAttribute("aria-label") ?? "",
    e.getAttribute("title") ?? "",
  ]);
  return [host.textContent, ...spoken]
    .join("\n")
    .replaceAll("Edges have a direction", "")
    .replaceAll("Left and right arrows", "")
    .replaceAll("use the arrow keys", "")
    .replaceAll("Save In-degree for reuse", "")
    .replaceAll("by direction where edges have one", "");
}

/** The first mention of a direction, with enough around it to find it by. */
const direction = () =>
  /.{0,30}(→|←|\barrows?\b|incoming|outgoing|\d in\b|in-degree|direction|reciprocated only).{0,30}/i.exec(
    said(),
  )?.[0];

const everywhere = async (look: () => void) => {
  look();
  await click(button("Add filter"));
  look();
  await click(node("ben"));
  look();
  await click(button("Path from here…"));
  look();
  await click(node("cat"));
  look();
  await click(link());
  look();
};

test("nothing on screen speaks of the direction of edges that have none", async () => {
  await open(true);
  await everywhere(() => expect(direction()).toBeUndefined());
});

test("a directed graph says which way its edges run where it did before", async () => {
  await open(false);
  await click(node("ben"));
  expect(details()?.textContent).toMatch(/2 in · 2 out.*Outgoing.*Incoming/);
  await click(link());
  expect(details()?.textContent).toContain("→");
  expect(box("Direction arrows")).toBeTruthy();
  expect(said()).toMatch(/Follow arrows in.*Incoming only/s);
});

test("a node of an undirected graph lists its connections once", async () => {
  await open(true);
  await click(node("ben"));
  expect(details()?.textContent).toContain("2 connections");
  const others = [...(details()?.querySelectorAll(".edge-other") ?? [])].map((b) => b.textContent);
  expect(others).toEqual(["ana", "cat"]);
  await click(node("ana"));
  expect(details()?.textContent).toContain("1 connection");
  expect(details()?.textContent).not.toContain("1 connections");
  expect(node("ana")?.getAttribute("aria-label")).toBe("ana, 1 neighbour");
});

test("tooltips of an undirected graph have no arrow in them", async () => {
  await open(true);
  await hover(node("ben"));
  expect(tip()).toBe("ben2 connections");
  await hover(link());
  expect(tip()).toMatch(/^ana – ben/);
});

test("the switch turns the direction off and on again", async () => {
  await open(false);
  expect(box("Edges have a direction")?.checked).toBe(true);
  await click(box("Edges have a direction"));
  await vi.waitFor(() => expect(doc.undirected).toBe(true));
  expect(box("Edges have a direction")?.checked).toBe(false);
  expect(direction()).toBe("Undo taking the direction off the edges");
  await click(box("Edges have a direction"));
  await vi.waitFor(() => expect(doc).not.toHaveProperty("undirected"));
  expect(direction()).toBeDefined();
});

test("the breakdown of an undirected graph goes by neither end of an edge", async () => {
  const section = () =>
    [...host.querySelectorAll(".insp-section")].find(
      (s) => s.querySelector("h4")?.textContent === "Breakdown",
    );
  const groups = () =>
    [...(section()?.querySelector("select")?.options ?? [])].map((option) => option.value);
  const bars = () =>
    [...(section()?.querySelectorAll(".bar-name") ?? [])].map((b) => b.textContent);
  await open(false);
  expect(groups()).toEqual(["Person", "Friend", "Weight"]);
  expect(bars()).toEqual(["ben", "ana", "cat"]);
  await click(box("Edges have a direction"));
  await vi.waitFor(() => expect(groups()).toEqual(["Weight"]));
  expect(bars()).toEqual(["1", "2", "3", "4"]);

  // With no other column there is nothing to go by, and so no breakdown.
  await act(async () => root?.unmount());
  await open(true, ["Person", "Friend"]);
  expect(section()).toBeUndefined();
});

/** The projection's part of the sidebar, unfolded. */
async function projection() {
  const panel = [...host.querySelectorAll("details")].find((d) =>
    d.textContent?.startsWith("Bipartite"),
  ) as HTMLDetailsElement;
  await act(async () => {
    panel.open = true;
    panel.dispatchEvent(new Event("toggle"));
  });
  return {
    text: panel.textContent,
    buttons: [...panel.querySelectorAll("button")].map((b) => b.textContent),
  };
}

test("the sides of an undirected graph are named by nodes that are on them", async () => {
  await open(true);
  const { text, buttons } = await projection();
  expect(text).not.toContain("columns");
  expect(buttons).toEqual(["Keep ana, cat", "Keep ben"]);
  await click(button("Keep ana, cat"));
  await vi.waitFor(() => expect(doc.nodes.rows.map((r) => r.Id)).toEqual(["ana", "cat"]));
  expect(doc.edges.rows).toMatchObject([{ Source: "ana", Target: "cat", "Shared count": 1 }]);

  await act(async () => root?.unmount());
  await open(false);
  expect((await projection()).buttons).toEqual(["Keep sources", "Keep targets"]);
});

test("sides that are a guess are said to be one before the graph is projected", async () => {
  const apart = [ROWS[0], { Person: "dan", Friend: "eve", Weight: 1 }];
  await open(true, undefined, apart);
  const { text, buttons } = await projection();
  expect(text).toContain(
    "in 2 separate parts, and no column of the nodes tells the two kinds apart",
  );
  expect(buttons).toHaveLength(2);

  await act(async () => root?.unmount());
  await open(true);
  expect((await projection()).text).not.toContain("guess");
});

test("a graph without two sides is not offered a projection", async () => {
  await open(true, undefined, [...ROWS, { Person: "cat", Friend: "ana", Weight: 5 }]);
  const { text, buttons } = await projection();
  expect(text).toContain("do not fall into two such kinds");
  expect(buttons).toEqual([]);
});

test("the edge of a row is selected whichever way round the row has it", async () => {
  await open(true);
  const picks = () => [...host.querySelectorAll(".dt-gutter .dt-pick")];
  const pressed = () => picks().map((p) => p.getAttribute("aria-pressed") === "true");
  const opacities = () =>
    [...host.querySelectorAll(".graph-canvas [data-links] path")].map((p) =>
      Number(p.getAttribute("opacity")),
    );
  await click(picks()[1]);
  expect(details()?.textContent).toMatch(/^ben–ana.*2 rows/);
  expect(pressed()).toEqual([true, true, false, false]);
  expect(host.querySelectorAll(".dt-row.selected")).toHaveLength(2);
  expect(opacities()).toEqual([1, 0.06]);
  await click(picks()[0]);
  expect(details()).toBeNull();
  expect(pressed()).not.toContain(true);
});
