/**
 * @vitest-environment jsdom
 *
 * What the information panel says about the network's figures, and about those
 * worked out from a sample.
 */
import { expect, test, vi } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { buildDoc } from "../lib/doc";
import { applyStyle, buildBaseGraph } from "../lib/graph";
import { SAMPLE_LIMIT } from "../lib/metrics";
import { resolvePalette } from "../theme";
import { DEFAULT_STYLE, type GraphDoc, type Row } from "../types";
import { StatsPanel } from "./StatsPanel";

function docOf(rows: Row[]): GraphDoc {
  const columns = ["From", "To"].map((name) => ({ name, type: "text" as const }));
  return buildDoc("test", { name: "Edges", columns, rows });
}

const chain = (n: number): GraphDoc =>
  docOf(Array.from({ length: n - 1 }, (_, i) => ({ From: `n${i}`, To: `n${i + 1}` })));

/** What the panel holds for a document, read once the figures and the ranking are in. */
async function textFor(doc: GraphDoc, rankBy = "degree"): Promise<string> {
  const { rows } = doc.edges;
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
  expect(await textFor(chain(past), "closeness")).toContain(
    "Estimated from a sample of 600 nodes.",
  );
  expect(await textFor(chain(past), "harmonic")).not.toContain("Estimated from a sample");
  expect(await textFor(chain(SAMPLE_LIMIT), "closeness")).not.toContain("Estimated from a sample");
});

test("so do the path figures for the whole network", async () => {
  const note = "Diameter and average path length are estimates";
  expect(await textFor(chain(SAMPLE_LIMIT + 1))).toContain(note);
  expect(await textFor(chain(SAMPLE_LIMIT))).not.toContain(note);
});

test("a figure that has no answer is a dash, and one that needs a direction goes without", async () => {
  const ring = docOf([
    { From: "a", To: "b" },
    { From: "b", To: "c" },
    { From: "c", To: "a" },
    { From: "a", To: "c" },
  ]);
  expect(await textFor(ring)).toContain("Reciprocity0.5Degree assortativity-0.33");
  const undirected = await textFor({ ...ring, undirected: true });
  expect(undirected).toContain("Degree assortativity–");
  expect(undirected).not.toContain("Reciprocity");
  expect(undirected).not.toContain("reciprocity");
});
