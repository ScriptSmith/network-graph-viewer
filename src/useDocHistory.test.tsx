/**
 * @vitest-environment jsdom
 *
 * The history hook now carries the edits overlay with each step, and the
 * promise under test is the one item 13 leans on: undoing an edit rewinds
 * the overlay along with the document, and an "update data" step swaps the
 * document for one that comes with an overlay of its own.
 */
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GraphDoc, Row, Table } from "./types";
import { retypeColumn } from "./lib/bulk";
import { buildDoc, withMapping } from "./lib/doc";
import { setCell } from "./lib/edit";
import { applyChain, type FilterStep } from "./lib/filter";
import { compoundKey } from "./lib/cells";
import { EMPTY_OVERLAY } from "./lib/overlay";
import { parsePastedText } from "./lib/parse";
import type { Setup } from "./lib/setup";
import { MIN_DEPTH, ROW_BUDGET, useDocHistory, type DocHistory } from "./useDocHistory";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

function docOf(): GraphDoc {
  const rows: Row[] = [{ Source: "A", Target: "B", Weight: 1 }];
  const edges: Table = {
    name: "Edges",
    columns: [
      { name: "Source", type: "text" },
      { name: "Target", type: "text" },
      { name: "Weight", type: "number" },
    ],
    rows,
  };
  return buildDoc("test", edges, {
    mapping: { source: "Source", target: "Target", attrs: ["Weight"] },
  });
}

function mount(): { current: () => DocHistory } {
  const seen: { history: DocHistory | null } = { history: null };
  function Probe() {
    seen.history = useDocHistory();
    return null;
  }
  const host = document.createElement("div");
  act(() => {
    root = createRoot(host);
    root.render(<Probe />);
  });
  return { current: () => seen.history as DocHistory };
}

test("undo rewinds the overlay with the document, and redo brings both back", () => {
  const probe = mount();
  const doc = docOf();
  act(() => probe.current().reset(doc));

  act(() => probe.current().edit("the cell edit", (d) => setCell(d, "edges", 0, "Weight", 9)));
  const dirty = compoundKey("edges", "A", "B", 0, "Weight");
  expect(probe.current().doc?.edges.rows[0].Weight).toBe(9);
  expect(probe.current().overlay.dirtyCells.has(dirty)).toBe(true);

  act(() => probe.current().undo());
  expect(probe.current().doc?.edges.rows[0].Weight).toBe(1);
  expect(probe.current().overlay.dirtyCells.size).toBe(0);

  act(() => probe.current().redo());
  expect(probe.current().doc?.edges.rows[0].Weight).toBe(9);
  expect(probe.current().overlay.dirtyCells.has(dirty)).toBe(true);
});

test("a yes to pictures ends with other rows and with what a script made, for good", () => {
  const probe = mount();
  const doc = docOf();
  const held = () => probe.current().imagesAllowed;
  const allow = () => act(() => probe.current().allowImages(probe.current().doc!));
  const cell = (value: number) =>
    act(() =>
      probe.current().edit("the cell edit", (d) => setCell(d, "edges", 0, "Weight", value)),
    );
  const back = () => act(() => probe.current().undo());
  const on = () => act(() => probe.current().redo());
  const steps = [
    () => probe.current().edit("updating", docOf, { overlay: EMPTY_OVERLAY }),
    () => probe.current().edit("a script", (d) => ({ ...d }), { scripted: true }),
    () => probe.current().edit("the attributes", (d) => ({ ...d }), { brought: true }),
  ];
  for (const step of steps) {
    act(() => probe.current().reset(doc));
    expect(held()).toBe(false);
    allow();
    // The user's own edits and going back over them leave it.
    cell(9);
    back();
    on();
    expect(held()).toBe(true);
    act(step);
    expect(held()).toBe(false);
    back();
    expect(held()).toBe(false);
    // One given for what was there before is none for what comes back.
    allow();
    on();
    expect(held()).toBe(false);
    allow();
    cell(7);
    back();
    expect(held()).toBe(true);
    back();
    expect(held()).toBe(false);
    // Nor is one for what has gone by the time that it is given.
    act(() => {
      const { doc: asked, allowImages } = probe.current();
      step();
      allowImages(asked!);
    });
    expect(held()).toBe(false);
  }
  allow();
  act(() => probe.current().reset(docOf()));
  expect(held()).toBe(false);
});

test("the edited cells each step has a list of its own of count against the budget", () => {
  const probe = mount();
  const cells = 1_000;
  const dirtyCells = new Set(Array.from({ length: cells }, (_, i) => `cell ${i}`));
  const overlay = { ...EMPTY_OVERLAY, dirtyCells };
  const editCell = (value: number) =>
    act(() =>
      probe.current().edit("the cell edit", (d) => setCell(d, "edges", 0, "Weight", value)),
    );
  const replace = (doc: GraphDoc) =>
    act(() => probe.current().edit("the update", () => doc, { overlay }));

  // One step takes the budget down to less than the lists need. Its rows are
  // all the same one, since the weight goes by how many there are.
  const large = docOf();
  large.edges.rows = new Array<Row>(ROW_BUDGET - 2 * cells).fill(large.edges.rows[0]);
  act(() => probe.current().reset(docOf(), overlay));
  for (const value of [2, 3]) editCell(value);
  replace(large);
  replace(docOf());
  for (let i = 1; i < MIN_DEPTH; i++) editCell(10 + i);

  let undone = 0;
  while (probe.current().undoLabel !== null) {
    act(() => probe.current().undo());
    undone++;
  }
  expect(undone).toBe(MIN_DEPTH);
});

test("a step that brings its own overlay is not recorded as an edit", () => {
  const probe = mount();
  const doc = docOf();
  act(() => probe.current().reset(doc));
  act(() => probe.current().edit("the cell edit", (d) => setCell(d, "edges", 0, "Weight", 9)));
  const before = probe.current().overlay;

  const swapped = docOf();
  const overlay = { ...before };
  act(() => probe.current().edit("updating the data", () => swapped, { overlay }));
  expect(probe.current().doc).toBe(swapped);
  expect(probe.current().overlay).toBe(overlay);

  // And undoing the update restores the previous document with the overlay
  // that was in force then.
  act(() => probe.current().undo());
  expect(probe.current().doc?.edges.rows[0].Weight).toBe(9);
  expect(probe.current().overlay).toBe(before);
});

test("reset clears the overlay unless one is handed in", () => {
  const probe = mount();
  act(() => probe.current().reset(docOf()));
  act(() => probe.current().edit("the cell edit", (d) => setCell(d, "edges", 0, "Weight", 9)));
  expect(probe.current().overlay.dirtyCells.size).toBe(1);
  act(() => probe.current().reset(docOf()));
  expect(probe.current().overlay.dirtyCells.size).toBe(0);
});

const STOPS = "when,line,stop,next\nmon,red,1.50,1.5\ntue,red,1.5,2.0\nwed,blue,2.0,1.50\n";

const values = (table: "nodes" | "edges", column: string, selected: string[]): FilterStep => ({
  id: `${table} ${column}`,
  enabled: true,
  kind: "column",
  table,
  column,
  op: { kind: "values", selected },
});

test("a filter on values follows a column that is read again, and back", async () => {
  const probe = mount();
  const doc = buildDoc("x", (await parsePastedText(STOPS)).tables[0]);
  const inside = () => {
    const { doc: now, setup } = probe.current();
    return applyChain(now!, setup.chain, { showIsolated: false }).graph.links.length;
  };
  act(() => probe.current().reset(doc));
  act(() =>
    probe.current().changeSetup((setup) => ({
      ...setup,
      chain: [
        values("edges", "stop", ["1.5", "gone"]),
        {
          id: "around",
          enabled: true,
          kind: "ego",
          centers: ["mon", "tue", "wed"],
          depth: 1,
          direction: "any",
          where: { column: "stop", excluded: ["2"] },
        },
      ],
      style: {
        ...setup.style,
        edgeTypeStyles: { column: "stop", styles: { "1.5": { color: "#ff0000" } } },
      },
    })),
  );
  expect(inside()).toBe(2);
  const start = probe.current().setup;

  const pick = (source: string, target: string) =>
    act(() =>
      probe
        .current()
        .edit("the column mapping", (d) => withMapping(d, { ...d.mapping, source, target })),
    );
  const [kept, around] = [0, 1].map((i) => () => probe.current().setup.chain[i]);
  pick("stop", "next");
  expect(kept()).toMatchObject({ op: { selected: ["1.50", "1.5", "gone"] } });
  expect(around()).toMatchObject({ where: { excluded: ["2.0"] } });
  expect(Object.keys(probe.current().setup.style.edgeTypeStyles!.styles)).toEqual(["1.50", "1.5"]);

  // One left out since stays out of it on the way back, in the reading there.
  act(() =>
    probe.current().changeSetup((setup) => ({
      ...setup,
      chain: [values("edges", "stop", ["1.50", "2.0"]), setup.chain[1]],
    })),
  );
  act(() => probe.current().undo());
  expect(kept()).toMatchObject({ op: { selected: ["1.5", "2"] } });
  act(() => probe.current().redo());
  act(() => probe.current().undo());

  act(() => probe.current().changeSetup(() => start));
  pick("stop", "next");
  act(() => probe.current().undo());
  expect(probe.current().setup).toEqual(start);
  act(() => probe.current().redo());
  expect(kept()).toMatchObject({ op: { selected: ["1.50", "1.5", "gone"] } });

  // As text a column says what the file has as well.
  pick("when", "line");
  expect(kept()).toMatchObject({ op: { selected: ["1.5", "gone"] } });
  act(() =>
    probe.current().edit("the type", (current) => retypeColumn(current, "edges", "stop", "text")),
  );
  expect(kept()).toMatchObject({ op: { selected: ["1.50", "1.5", "gone"] } });
  expect(inside()).toBe(2);
});

describe("a filter or a style", () => {
  const spacing = (value: number) => (setup: Setup) => ({
    ...setup,
    style: { ...setup.style, spacing: value },
  });
  const arrows = (setup: Setup) => ({
    ...setup,
    style: { ...setup.style, arrows: !setup.style.arrows },
  });
  const pin = (id: string) => (setup: Setup) => ({ ...setup, pinned: [...setup.pinned, id] });
  const opened = async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const probe = mount();
    const doc = buildDoc("x", (await parsePastedText(STOPS)).tables[0]);
    act(() => probe.current().reset(doc));
    return probe;
  };
  const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

  test("is one step however far a slider is dragged, and pins stay as they are", async () => {
    const probe = await opened();
    const start = probe.current().setup;
    for (const value of [1.1, 1.2, 1.3]) {
      act(() => probe.current().choose(spacing(value)));
      wait(100);
    }
    act(() => probe.current().changeSetup(pin("mon")));
    act(() => probe.current().choose(spacing(1.4)));
    wait(2000);
    act(() => probe.current().choose(spacing(1.5)));
    expect(probe.current().undoLabel).toBe("the spacing");
    act(() => probe.current().undo());
    expect(probe.current().setup.style.spacing).toBe(1.4);
    act(() => probe.current().undo());
    expect(probe.current().setup.style).toEqual(start.style);
    expect(probe.current().setup.pinned).toEqual(["mon"]);
    expect(probe.current().undoLabel).toBeNull();
    act(() => probe.current().redo());
    expect(probe.current().setup.style.spacing).toBe(1.4);
  });

  test("that is back where it was in the same move leaves no step", async () => {
    const probe = await opened();
    act(() => probe.current().choose(arrows));
    act(() => probe.current().choose(arrows));
    expect(probe.current().undoLabel).toBeNull();
    act(() => probe.current().choose((setup) => ({ ...setup, style: { ...setup.style } })));
    expect(probe.current().undoLabel).toBeNull();
  });

  test("chosen after an undo leaves nothing to redo", async () => {
    const probe = await opened();
    act(() => probe.current().choose(spacing(1.1)));
    act(() => probe.current().undo());
    expect(probe.current().redoLabel).toBe("the spacing");
    act(() => probe.current().choose(arrows));
    expect(probe.current().redoLabel).toBeNull();
    expect(probe.current().undoLabel).toBe("the arrows");
  });
});
