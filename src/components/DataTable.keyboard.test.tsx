/**
 * @vitest-environment jsdom
 *
 * The data table worked by keys alone, inside its drawer and on a real document
 * with its history.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, useMemo, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renameColumn } from "../lib/bulk";
import { buildDoc } from "../lib/doc";
import { deleteRows, setCell, type EditTarget } from "../lib/edit";
import { applyChain, type FilterStep } from "../lib/filter";
import { RootContext } from "../RootContext";
import type { GraphSelection, Row } from "../types";
import { useDocHistory, type DocHistory } from "../useDocHistory";
import { TableDrawer } from "./TableDrawer";

const PANE = 300;

/** Scrolled by hand or by the table, either of which the browser tells of later. */
function scrollable(side: "scrollTop" | "scrollLeft") {
  const places = new WeakMap<Element, number>();
  Object.defineProperty(HTMLElement.prototype, side, {
    configurable: true,
    get(this: Element) {
      return places.get(this) ?? 0;
    },
    set(this: Element, to: number) {
      places.set(this, Math.max(0, to));
      setTimeout(() => this.dispatchEvent(new Event("scroll")));
    },
  });
}

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // The rows are virtualized, so a pane with no size draws none of them.
  for (const side of ["offsetHeight", "offsetWidth", "clientHeight", "clientWidth"] as const) {
    const isPane = (el: Element) => el.classList.contains("dt");
    vi.spyOn(HTMLElement.prototype, side, "get").mockImplementation(function (this: Element) {
      return isPane(this) ? PANE : 0;
    });
  }
  scrollable("scrollTop");
  scrollable("scrollLeft");
  // Which jsdom has on the window alone.
  HTMLElement.prototype.scrollTo = function (this: HTMLElement, to?: ScrollToOptions | number) {
    if (typeof to === "object" && to.top !== undefined) this.scrollTop = to.top;
  };
});
afterAll(() => {
  for (const side of ["scrollTop", "scrollLeft", "scrollTo"]) {
    Reflect.deleteProperty(HTMLElement.prototype, side);
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let history!: DocHistory;
let selection: GraphSelection | null = null;
const onEditCell = vi.fn<ComponentProps<typeof TableDrawer>["onEditCell"]>();

function Harness() {
  history = useDocHistory();
  const [target, setTarget] = useState<EditTarget>("edges");
  const [chain, setChain] = useState<FilterStep[]>([]);
  const [selected, setSelected] = useState<GraphSelection | null>(null);
  selection = selected;
  const { doc, edit, undo, redo } = history;
  const shown = useMemo(() => {
    if (doc === null) return null;
    const { graph } = applyChain(doc, chain, { showIsolated: true });
    return { rows: new Set(graph.rows), nodes: new Set(graph.nodes.map((n) => n.id)) };
  }, [doc, chain]);
  if (doc === null || shown === null) return null;
  return (
    <TableDrawer
      doc={doc}
      target={target}
      onTargetChange={setTarget}
      visibleRows={shown.rows}
      visibleNodeIds={shown.nodes}
      selection={selected}
      group={new Set()}
      onSelect={setSelected}
      chain={chain}
      onChainChange={setChain}
      onEditCell={(...given) => {
        onEditCell(...given);
        edit("the cell edit", (current) => setCell(current, ...given));
      }}
      onAddRow={() => {}}
      onDeleteRow={(from, row) => edit("deleting", (current) => deleteRows(current, from, [row]))}
      onBulkEdit={edit}
      onRenameColumn={(table, from, to) =>
        edit("renaming", (current) => renameColumn(current, table, from, to), {
          renamed: { table, from, to },
        })
      }
      onDeleteColumn={() => {}}
      onUndo={undo}
      onRedo={redo}
      undoLabel={null}
      redoLabel={null}
      toolbarHidden={false}
      gripProps={{} as ComponentProps<typeof TableDrawer>["gripProps"]}
    />
  );
}

let root: Root;
let host: HTMLElement;
/** Where the app is: the page, or the shadow root of a notebook's cell. */
let within: Document | ShadowRoot;
/** The keys that the window gets to hear of, which has shortcuts of its own. */
let heard: string[];
const hear = (e: Event) => void heard.push((e as KeyboardEvent).key);

const COLUMNS = ["Source", "Target", "Weight", "Kind"];
const ROWS: Row[] = [
  { Source: "ana", Target: "ben", Weight: 3, Kind: "work" },
  { Source: "ben", Target: "cat", Weight: 1, Kind: "home" },
  { Source: "cat", Target: "dan", Weight: 2, Kind: "work" },
];

async function open(columns = COLUMNS, rows = ROWS, inShadow = false) {
  within = inShadow ? host.attachShadow({ mode: "open" }) : document;
  within.addEventListener("keydown", hear);
  const el = document.createElement("div");
  (inShadow ? within : host).append(el);
  await act(async () => {
    root = createRoot(el);
    root.render(
      <RootContext.Provider value={within}>
        <Harness />
      </RootContext.Provider>,
    );
  });
  const typed = columns.map((name) => ({
    name,
    type: name === "Weight" ? ("number" as const) : ("text" as const),
  }));
  await act(async () => history.reset(buildDoc("test", { name: "Edges", columns: typed, rows })));
}

beforeEach(() => {
  heard = [];
  onEditCell.mockClear();
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  within.removeEventListener("keydown", hear);
  host.remove();
});

const grid = () => within.querySelector<HTMLTableElement>("[role=grid]")!;
const pane = () => within.querySelector<HTMLElement>(".dt")!;
const focused = () => within.activeElement;
const field = () => within.querySelector<HTMLInputElement>(".dt-input");
const kinds = () => history.doc!.edges.rows.map((row) => row.Kind);

/** The active cell as a screen reader finds it, by the name the table gives. */
function active(): HTMLElement | null {
  const id = grid().getAttribute("aria-activedescendant");
  return id === null ? null : within.getElementById(id);
}
/** Its row and column as they are counted aloud: the headings are row 1, the gutter column 1. */
const place = () => {
  const cell = active();
  const row = cell?.parentElement?.getAttribute("aria-rowindex");
  return cell === null ? null : [Number(row), Number(cell.getAttribute("aria-colindex"))];
};

/** Long enough for a scroll to be told of, and drawn. */
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));

/** Press keys where the focus is, such as "Shift+Tab", and say whether the last was taken. */
async function press(...keys: string[]) {
  let taken = false;
  for (const chord of keys) {
    const names = chord === " " ? [" "] : chord.split("+");
    const key = names.pop()!;
    const event = new KeyboardEvent("keydown", {
      key: key === "Space" ? " " : key,
      ctrlKey: names.includes("Ctrl"),
      shiftKey: names.includes("Shift"),
      altKey: names.includes("Alt"),
      repeat: names.includes("Held"),
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    await act(async () => void focused()!.dispatchEvent(event));
    taken = event.defaultPrevented;
    await settle();
  }
  return taken;
}

async function write(text: string) {
  const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
  await act(async () => {
    set!.call(focused(), text);
    focused()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Come to the table the way Tab does. */
const enter = () => act(async () => grid().focus());

/** Press the mouse on something: what takes the focus there is the nearest that can. */
const point = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    el.closest<HTMLElement>("button, input, [tabindex]")!.focus();
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });

const cellAt = (row: number, col: number) =>
  within.querySelector(`[aria-rowindex="${row}"] > [aria-colindex="${col}"]`)!;

const many = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    Source: `s${i}`,
    Target: `t${i}`,
    Weight: i,
    Kind: `k${i}`,
  }));

test("the whole table is one stop for Tab, whatever is in its cells", async () => {
  await open();
  const stops = [...grid().querySelectorAll<HTMLElement>("*")].filter((el) => el.tabIndex >= 0);
  expect(stops).toEqual([]);
  expect(grid().tabIndex).toBe(0);
  expect(pane().getAttribute("tabindex")).toBe("-1");
  await enter();
  // Tab itself is left to the browser, which goes on to what is after the table.
  expect(await press("Tab")).toBe(false);
});

test("arrows go from cell to cell, up into the headings and left to the gutter", async () => {
  await open();
  await enter();
  expect(place()).toEqual([2, 2]);
  await press("ArrowRight", "ArrowDown");
  expect(place()).toEqual([3, 3]);
  expect(active()!.textContent).toContain("cat");
  await press("ArrowUp", "ArrowUp");
  expect(place()).toEqual([1, 3]);
  expect(active()!.getAttribute("aria-label")).toBe("Target");
  // Neither edge is gone past.
  await press("ArrowUp", "ArrowLeft", "ArrowLeft", "ArrowLeft");
  expect(place()).toEqual([1, 1]);
  await press("ArrowDown");
  expect(active()!.classList.contains("dt-gutter")).toBe(true);
  await press("End");
  expect(place()).toEqual([2, 5]);
  await press("Home");
  expect(place()).toEqual([2, 2]);
  await press("Ctrl+End");
  expect(place()).toEqual([4, 5]);
  await press("ArrowDown", "ArrowRight");
  expect(place()).toEqual([4, 5]);
  await press("Ctrl+Home");
  expect(place()).toEqual([2, 2]);
  expect(focused()).toBe(grid());
});

test("a long table is drawn where the keys go, and keeps the focus when scrolled away", async () => {
  await open(COLUMNS, many(5000));
  expect(grid().getAttribute("aria-rowcount")).toBe("5001");
  await enter();
  await press("PageDown");
  expect(place()).toEqual([12, 2]);
  await press("PageUp");
  expect(place()).toEqual([2, 2]);
  await press("Ctrl+End");
  expect(place()).toEqual([5001, 5]);
  expect(active()!.textContent).toBe("k4999");

  // By the wheel, which takes the row out of the document.
  await act(async () => void (pane().scrollTop = 0));
  await settle();
  expect(grid().hasAttribute("aria-activedescendant")).toBe(false);
  expect(focused()).toBe(grid());
  await press("ArrowUp");
  expect(place()).toEqual([5000, 5]);
});

test("a wide table draws the column that the keys go to, and counts all of them", async () => {
  const names = Array.from({ length: 40 }, (_, i) => `c${i}`);
  const row = Object.fromEntries(names.map((name) => [name, name]));
  await open(["Source", "Target", ...names], [{ Source: "a", Target: "b", ...row }]);
  expect(grid().getAttribute("aria-colcount")).toBe("43");
  expect(grid().querySelectorAll("tbody [aria-colindex]").length).toBeLessThan(20);
  await enter();
  await press("End");
  expect(place()).toEqual([2, 43]);
  expect(active()!.textContent).toBe("c39");
  await press("ArrowUp");
  expect(active()!.getAttribute("aria-label")).toBe("c39");
  await press("Home");
  expect(place()).toEqual([1, 2]);
});

test("Enter edits a cell, and then commits it once and goes down", async () => {
  await open();
  await enter();
  await press("End", "Enter");
  expect(focused()).toBe(field());
  expect(field()!.value).toBe("work");
  await write("leisure");
  await press("Enter");
  expect(onEditCell.mock.calls).toEqual([["edges", 0, "Kind", "leisure"]]);
  expect(kinds()).toEqual(["leisure", "home", "work"]);
  expect(focused()).toBe(grid());
  expect(field()).toBeNull();
  expect(place()).toEqual([3, 5]);
});

test("Tab commits to the right and Shift+Tab to the left, without leaving the table", async () => {
  await open();
  await enter();
  await press("End", "ArrowLeft", "F2");
  await write("9");
  expect(await press("Tab")).toBe(true);
  expect(place()).toEqual([2, 5]);
  await press("F2");
  await write("play");
  expect(await press("Shift+Tab")).toBe(true);
  expect(place()).toEqual([2, 4]);
  expect(onEditCell.mock.calls).toEqual([
    ["edges", 0, "Weight", 9],
    ["edges", 0, "Kind", "play"],
  ]);
  expect(focused()).toBe(grid());
});

test("Escape leaves a cell as it was, and so does an edit that changed nothing", async () => {
  await open();
  await enter();
  await press("End", "Enter");
  await write("gone");
  await press("Escape");
  expect(focused()).toBe(grid());
  expect(place()).toEqual([2, 5]);
  await press("Enter", "Enter");
  expect(onEditCell).not.toHaveBeenCalled();
  expect(kinds()).toEqual(["work", "home", "work"]);
});

test("a number in a column of text stays a number when its field is only opened", async () => {
  await open(COLUMNS, [{ Source: "a", Target: "b", Weight: 1, Kind: 7 }]);
  await enter();
  await press("End", "Enter", "Tab", "Enter", "Enter");
  expect(onEditCell).not.toHaveBeenCalled();
  expect(kinds()).toEqual([7]);
});

test("typing replaces the value, and the window's shortcuts don't hear of it", async () => {
  await open();
  await enter();
  await press("End");
  heard = [];
  for (const key of ["h", "P", "/"]) {
    expect(await press(key)).toBe(true);
    expect(field()!.value).toBe(key);
    await press("Escape");
  }
  await press("h");
  await write("hobby");
  await press("Enter");
  expect(kinds()).toEqual(["hobby", "home", "work"]);
  // On a heading and in the gutter there is nothing to type into.
  await press("Ctrl+Home", "ArrowLeft", "h", "ArrowUp", "ArrowRight", "p", "/");
  expect(field()).toBeNull();
  expect(heard.filter((key) => ["h", "P", "p", "/"].includes(key))).toEqual([]);
});

test("Ctrl+Z on the table goes on to the window, which undoes", async () => {
  await open();
  await enter();
  await press("End", "Delete");
  expect(kinds()).toEqual([null, "home", "work"]);
  heard = [];
  expect(await press("Ctrl+z")).toBe(false);
  expect(heard).toEqual(["z"]);
  await act(async () => history.undo());
  expect(kinds()).toEqual(["work", "home", "work"]);
  expect(focused()).toBe(grid());
});

test("a field scrolled out of the table is committed once, and the table has the focus", async () => {
  await open(COLUMNS, many(500));
  await enter();
  await press("End", "Enter");
  await write("kept");
  await act(async () => void (pane().scrollTop = 9000));
  await settle();
  expect(field()).toBeNull();
  expect(onEditCell.mock.calls).toEqual([["edges", 0, "Kind", "kept"]]);
  expect(focused()).toBe(grid());
  expect(pane().scrollTop).toBe(9000);
});

test("a cell scrolled far away is there to type into at once, before the next frame", async () => {
  await open(COLUMNS, many(5000));
  await enter();
  await press("Ctrl+End");
  await act(async () => void (pane().scrollTop = 0));
  await settle();
  expect(place()).toBeNull();
  const key = new KeyboardEvent("keydown", { key: "9", bubbles: true, cancelable: true });
  await act(async () => void grid().dispatchEvent(key));
  expect(focused()).toBe(field());
  expect(field()!.value).toBe("9");
});

test("leaving the window commits a field, and the table has the focus on the way back", async () => {
  await open();
  await enter();
  await press("End", "Enter");
  await write("later");
  // The field is still the document's active element when a window is left.
  await act(async () => {
    field()!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  expect(onEditCell.mock.calls).toEqual([["edges", 0, "Kind", "later"]]);
  expect(focused()).toBe(grid());
});

test("in a sorted table Enter comes to the row that was below", async () => {
  await open();
  await enter();
  await press("End", "ArrowLeft", "ArrowUp", "Enter", "Enter", "ArrowDown");
  const weights = () =>
    [...grid().querySelectorAll(".dt-row")].map((row) => row.querySelector(".dt-num")!.textContent);
  expect(weights()).toEqual(["1", "2", "3"]);
  await press("5");
  await press("Enter");
  expect(weights()).toEqual(["2", "3", "5"]);
  expect(active()!.textContent).toBe("2");
  // And a cell that an edit sends elsewhere is followed there.
  await press("7", "Tab", "ArrowLeft");
  expect(weights()).toEqual(["3", "5", "7"]);
  expect(active()!.textContent).toBe("7");
});

test("a heading sorts by Enter and says which way", async () => {
  await open();
  await enter();
  await press("ArrowUp", "Enter");
  const sorts = () =>
    [...grid().querySelectorAll("th[aria-sort]")].map((th) => [
      th.getAttribute("aria-label"),
      th.getAttribute("aria-sort"),
    ]);
  expect(sorts()).toEqual([["Source", "ascending"]]);
  await press("Enter");
  expect(sorts()).toEqual([["Source", "descending"]]);
  await press("Held+Enter");
  expect(sorts()).toEqual([["Source", "descending"]]);
  expect(focused()).toBe(grid());
});

test("a heading's panels open by key, hold the focus, and give it back", async () => {
  await open();
  await enter();
  await press("End", "ArrowUp", "Alt+ArrowDown");
  const menu = () => within.querySelector(".dt-col-pop");
  expect(menu()!.contains(focused())).toBe(true);
  expect(focused()!.textContent).toBe("Rename column…");
  // Round the panel, from its first stop to the last and back.
  expect(await press("Shift+Tab")).toBe(true);
  expect(menu()!.contains(focused())).toBe(true);
  expect(focused()!.textContent).not.toBe("Rename column…");
  expect(await press("Tab")).toBe(true);
  expect(focused()!.textContent).toBe("Rename column…");
  await press("Escape");
  expect(menu()).toBeNull();
  expect(focused()).toBe(grid());
  expect(place()).toEqual([1, 5]);

  await press("Alt+Shift+ArrowDown");
  const filter = within.querySelector(".dt-filter-pop")!;
  expect(filter.contains(focused())).toBe(true);
  await act(async () => filter.querySelectorAll<HTMLElement>("input")[0].click());
  expect(active()!.getAttribute("aria-label")).toBe("Kind, filtered");
  await press("Escape");
  expect(focused()).toBe(grid());
  expect(place()).toEqual([1, 5]);
});

test("each view of the column menu has the focus, and a rename leaves it on the heading", async () => {
  await open();
  await enter();
  await press("End", "ArrowUp", "Alt+ArrowDown");
  const choose = (label: string) =>
    act(async () => {
      const buttons = [...within.querySelectorAll<HTMLElement>(".dt-col-pop button")];
      buttons.find((el) => el.textContent === label)!.click();
    });
  await choose("Change type…");
  expect((focused() as HTMLInputElement).type).toBe("radio");
  await act(async () => within.querySelector<HTMLElement>(".cm-back")!.click());
  expect(focused()!.textContent).toBe("Change type…");
  await choose("Rename column…");
  await write("Sort");
  await press("Enter");
  expect(history.doc!.edges.columns.at(-1)!.name).toBe("Sort");
  expect(focused()).toBe(grid());
  expect(active()!.getAttribute("aria-label")).toBe("Sort");
});

test("Space selects what the row stands for, and with Shift the node in the cell", async () => {
  await open();
  await enter();
  const selected = () =>
    [...grid().querySelectorAll(".dt-row")].map((row) => row.getAttribute("aria-selected"));
  expect(selected()).toEqual(["false", "false", "false"]);
  await press("ArrowDown", "End", "Space");
  expect(selection).toEqual({ kind: "edge", source: "ben", target: "cat" });
  expect(selected()).toEqual(["false", "true", "false"]);
  await press("Space");
  expect(selection).toBeNull();
  await press("Home", "Shift+Space");
  expect(selection).toEqual({ kind: "node", id: "ben" });
  // From the gutter as well, by either key that presses a button.
  await press("ArrowLeft", "Enter");
  expect(selection).toEqual({ kind: "edge", source: "ben", target: "cat" });
});

test("Delete clears a cell, and from the gutter it takes out the row", async () => {
  await open();
  await enter();
  await press("End", "Delete", "Delete", "Backspace");
  expect(onEditCell.mock.calls).toEqual([["edges", 0, "Kind", null]]);
  await press("ArrowDown", "Home", "ArrowLeft", "Delete", "Held+Delete");
  expect(history.doc!.edges.rows.map((row) => row.Source)).toEqual(["ana", "cat"]);
  expect(place()).toEqual([3, 1]);
  await press("Delete");
  expect(place()).toEqual([2, 1]);
  await press("Delete");
  expect(active()!.textContent).toBe("No rows to show.");
  expect(focused()).toBe(grid());
});

test("a group opens and closes by key, and says which it is", async () => {
  await open();
  const select = within.querySelector<HTMLSelectElement>("[aria-label='Group rows by a column']")!;
  await act(async () => {
    select.value = "Kind";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await enter();
  const count = () => grid().getAttribute("aria-rowcount");
  expect(active()!.textContent).toBe("work (2)");
  expect(active()!.getAttribute("aria-expanded")).toBe("false");
  expect(active()!.getAttribute("aria-readonly")).toBe("true");
  expect(count()).toBe("3");
  await press("Enter");
  expect(active()!.getAttribute("aria-expanded")).toBe("true");
  expect(count()).toBe("5");
  // The rows in it are edited as any other, and the group itself is not.
  await press("x");
  expect(field()).toBeNull();
  await press("ArrowDown", "End", "4", "Enter");
  expect(onEditCell.mock.calls).toEqual([["edges", 0, "Weight", 4]]);
  await press("ArrowUp", "ArrowUp", "Space");
  expect(active()!.getAttribute("aria-expanded")).toBe("false");
  expect(count()).toBe("3");
});

test("a press makes its cell the active one, and ends an edit elsewhere once", async () => {
  await open();
  await point(cellAt(3, 4));
  expect(place()).toEqual([3, 4]);
  expect(focused()).toBe(grid());
  await act(async () => {
    cellAt(3, 5).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(focused()).toBe(field());
  await write("school");
  await point(cellAt(4, 3));
  expect(onEditCell.mock.calls).toEqual([["edges", 1, "Kind", "school"]]);
  expect(place()).toEqual([4, 3]);

  // A button does what it did, and the keys go on from its cell.
  await point(cellAt(2, 1).querySelector(".dt-pick")!);
  expect(selection).toEqual({ kind: "edge", source: "ana", target: "ben" });
  expect(focused()).toBe(grid());
  await press("ArrowRight");
  expect(place()).toEqual([2, 2]);
});

test("an edit made in the table leaves it there, and doesn't go to the selected row", async () => {
  await open(COLUMNS, many(500));
  await enter();
  await press("Space", "Ctrl+End", "Delete");
  expect(place()).toEqual([501, 5]);
  expect(pane().scrollTop).toBeGreaterThan(10_000);
  // With the focus somewhere else the table goes to it, as it always has.
  await act(async () => within.querySelector<HTMLElement>(".drawer-search")!.focus());
  await act(async () => history.edit("elsewhere", (doc) => setCell(doc, "edges", 1, "Kind", "z")));
  await settle();
  expect(pane().scrollTop).toBe(0);
});

test("the keys work in a shadow root, where a notebook puts the app", async () => {
  await open(COLUMNS, ROWS, true);
  await enter();
  await press("End", "x");
  expect(focused()).toBe(field());
  await write("xylophone");
  await press("Enter");
  expect(kinds()).toEqual(["xylophone", "home", "work"]);
  expect(focused()).toBe(grid());
  await press("ArrowUp", "ArrowUp", "Alt+ArrowDown");
  expect(within.querySelector(".dt-col-pop")!.contains(focused())).toBe(true);
  await press("Escape");
  expect(focused()).toBe(grid());
});
