/**
 * @vitest-environment jsdom
 *
 * What the information panel says about figures worked out from a sample.
 */
import { expect, test, vi } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { buildDoc } from "../lib/doc";
import { applyStyle, buildBaseGraph } from "../lib/graph";
import { SAMPLE_LIMIT } from "../lib/metrics";
import { resolvePalette } from "../theme";
import { DEFAULT_STYLE } from "../types";
import { StatsPanel } from "./StatsPanel";

/** The panel over a chain of `n` nodes, its text read once the ranking is in. */
async function textFor(n: number, rankBy: string): Promise<string> {
  const columns = [
    { name: "From", type: "text" as const },
    { name: "To", type: "text" as const },
  ];
  const rows = Array.from({ length: n - 1 }, (_, i) => ({ From: `n${i}`, To: `n${i + 1}` }));
  const doc = buildDoc("chain", { name: "Edges", columns, rows });
  const base = buildBaseGraph(doc);
  const ignored = () => {};
  const props: ComponentProps<typeof StatsPanel> = {
    doc,
    rows,
    totalRows: rows.length,
    graph: applyStyle(base, doc, DEFAULT_STYLE),
    style: DEFAULT_STYLE,
    base,
    visible: true,
    colorColumn: null,
    palette: resolvePalette(DEFAULT_STYLE),
    colors: new Map(),
    edgeColors: new Map(),
    chain: [],
    selection: null,
    pinned: new Set(),
    onTogglePin: ignored,
    allowRemoteImages: false,
    egoDepth: null,
    onExpandFrom: ignored,
    onEgoDepthChange: ignored,
    onClearExpand: ignored,
    egoWhere: undefined,
    onEgoWhereChange: ignored,
    pathArmed: false,
    onPathFrom: ignored,
    onCancelPath: ignored,
    onDistancesFrom: ignored,
    distancesColumn: null,
    onRemoveDistances: ignored,
    pathResult: null,
    pathDirected: false,
    onPathDirectedChange: ignored,
    onPickRoute: ignored,
    onClearPath: ignored,
    onToggleValueFilter: ignored,
    onSelectNode: ignored,
    onClose: ignored,
  };
  const el = document.createElement("div");
  const root = createRoot(el);
  act(() => root.render(<StatsPanel {...props} />));
  await act(async () => {
    const select = el.querySelector(`option[value="${rankBy}"]`)
      ?.parentElement as HTMLSelectElement;
    select.value = rankBy;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(el.textContent).not.toMatch(/Ranking by|Density–/);
  });
  const text = el.textContent ?? "";
  act(() => root.unmount());
  return text;
}

test("a sampled ranking says so, and an exact one does not", async () => {
  const past = SAMPLE_LIMIT + 1;
  expect(await textFor(past, "closeness")).toContain("Estimated from a sample of 600 nodes.");
  expect(await textFor(past, "harmonic")).not.toContain("Estimated from a sample");
  expect(await textFor(SAMPLE_LIMIT, "closeness")).not.toContain("Estimated from a sample");
});

test("so do the path figures for the whole network", async () => {
  const note = "Diameter and average path length are estimates";
  expect(await textFor(SAMPLE_LIMIT + 1, "degree")).toContain(note);
  expect(await textFor(SAMPLE_LIMIT, "degree")).not.toContain(note);
});
