/**
 * @vitest-environment jsdom
 *
 * What undo and "Update data" have to get right across the whole app rather
 * than in the tables alone. The panels are stood in for by the props they are
 * given, so each test does what a click would and reads what they would show.
 */
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, type ComponentProps, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "./App";
import type { Sidebar } from "./components/Sidebar";
import type { StatsPanel } from "./components/StatsPanel";
import type { SourceCard } from "./components/SourceCard";
import type { TableDrawer } from "./components/TableDrawer";
import { writeWorkspace, type WorkspaceInput } from "./lib/io/ngv";

const panels = vi.hoisted(() => ({
  sidebar: null as unknown,
  table: null as unknown,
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
vi.mock("./components/GraphCanvas", () => ({ GraphCanvas: () => null }));

/** A file behind a URL, opened as a source: ana to ben to cat to dan. */
vi.mock("#duckdb", async () => {
  const { nativeSource } = await import("./lib/source/native");
  const text = (name: string) => ({ name, type: "text" as const });
  const edges = {
    name: "Edges",
    columns: [text("Person"), text("Friend")],
    rows: [
      { Person: "ana", Friend: "ben" },
      { Person: "ben", Friend: "cat" },
      { Person: "cat", Friend: "dan" },
    ],
  };
  return { duckdbSource: () => nativeSource({ fileName: "far.csv", tables: [edges] }) };
});

const sidebar = () => panels.sidebar as ComponentProps<typeof Sidebar>;
const stats = () => panels.stats as ComponentProps<typeof StatsPanel>;
const table = () => panels.table as ComponentProps<typeof TableDrawer>;

beforeAll(() => {
  // Most of what happens here waits for something, and React wants telling that
  // the updates which follow are a test's.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
const rows = () => sidebar().doc?.edges.rows;

/** The workspace saved from here, as a file to open. */
const saved = () => writeWorkspace(sidebar().exportInput() as WorkspaceInput);
const reopen = (text: string) =>
  give(() => sidebar().onFile(new File([text], "clubs.ngv.json", { type: "application/json" })));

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
