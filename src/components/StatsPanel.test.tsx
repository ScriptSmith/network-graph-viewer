/**
 * @vitest-environment jsdom
 *
 * What the information panel says about the network's figures, and about those
 * worked out from a sample.
 */
import { beforeAll, expect, test, vi } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { buildDoc } from "../lib/doc";
import { applyStyle, buildBaseGraph } from "../lib/graph";
import { SAMPLE_LIMIT } from "../lib/metrics";
import { resolvePalette } from "../theme";
import { DEFAULT_STYLE, type GraphDoc, type Row } from "../types";
import { StatsPanel } from "./StatsPanel";

beforeAll(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

function docOf(rows: Row[]): GraphDoc {
  const columns = ["From", "To"].map((name) => ({ name, type: "text" as const }));
  return buildDoc("test", { name: "Edges", columns, rows });
}

const chain = (n: number): GraphDoc =>
  docOf(Array.from({ length: n - 1 }, (_, i) => ({ From: `n${i}`, To: `n${i + 1}` })));

/** What the panel holds for a document, read once the figures and the ranking are in. */
async function textFor(
  doc: GraphDoc,
  rankBy = "degree",
  { colorColumn = null, compareBy }: { colorColumn?: string | null; compareBy?: string } = {},
): Promise<string> {
  const { rows } = doc.edges;
  const base = buildBaseGraph(doc, { showIsolated: true });
  const ignored = () => {};
  const props: ComponentProps<typeof StatsPanel> = {
    doc,
    rows,
    totalRows: rows.length,
    graph: applyStyle(base, doc, DEFAULT_STYLE),
    style: DEFAULT_STYLE,
    base,
    visible: true,
    resolutions: { louvain: 1, leiden: 1 },
    colorColumn,
    palette: resolvePalette(DEFAULT_STYLE),
    colors: new Map(),
    edgeColors: new Map(),
    chain: [],
    selection: null,
    group: new Set(),
    onKeepGroup: ignored,
    onHideGroup: ignored,
    onPinGroup: ignored,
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
  for (const wanted of compareBy === undefined ? [rankBy] : [rankBy, compareBy]) {
    await act(async () => {
      const select = [...el.querySelectorAll("select")].find((s) =>
        [...s.options].some((option) => option.value === wanted),
      ) as HTMLSelectElement;
      select.value = wanted;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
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
  expect(await textFor(chain(past), "closeness")).toContain("Estimated from 600 sampled nodes.");
  expect(await textFor(chain(past), "harmonic")).not.toContain("Estimated from");
  expect(await textFor(chain(SAMPLE_LIMIT), "closeness")).not.toContain("Estimated from");
});

test("so do the path figures for the whole network", async () => {
  const note = "Diameter and path length estimated from";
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

const text = (name: string) => ({ name, type: "text" as const });

test("an amount typed among numbers is in the sums of the breakdown", async () => {
  const paid = { name: "Paid", type: "number" as const };
  const doc = buildDoc("test", {
    name: "Edges",
    columns: [
      text("From"),
      text("To"),
      { ...paid, text: { key: "Paid", id: false, delimiter: "," } },
    ],
    rows: [
      { From: "ann", To: "b", Paid: 1.5 },
      { From: "ann", To: "c", Paid: "$20" },
    ],
  });
  expect(await textFor(doc, "degree", { compareBy: "sum:Paid" })).toContain("ann21.5");
});

test("how alike connected nodes are, by the colouring column until another is chosen", async () => {
  const edges = docOf([
    { From: "a", To: "b" },
    { From: "c", To: "d" },
    { From: "d", To: "e" },
  ]);
  const doc: GraphDoc = {
    ...edges,
    nodes: {
      name: "Nodes",
      columns: [text("Id"), text("Office"), text("Team"), { name: "Level", type: "number" }],
      rows: ["a", "b", "c", "d", "e"].map((Id, i) => ({
        Id,
        Office: "Leeds",
        Team: ["red", "red", "blue", "blue", null][i],
        Level: [1, 3, 3, 1, null][i],
      })),
    },
  };
  const first = await textFor(doc);
  expect(first).toContain("Coefficient–Undefined: all the nodes compared have the same Office");
  expect(first).not.toContain("no Office");

  const colored = await textFor(doc, "degree", { colorColumn: "Team" });
  expect(colored).toContain("Coefficient1");
  expect(colored).toContain("stays inside a group");
  expect(colored).toContain("1 node has no Team and is left out.");

  const chosen = await textFor(doc, "degree", { colorColumn: "Team", compareBy: "Level" });
  expect(chosen).toContain("Coefficient-1");
  expect(chosen).toContain("high values connect to low ones");

  expect(await textFor(edges)).not.toContain("Coefficient");
});

test("a column with a name for each node is not one to compare them by", async () => {
  const edges = docOf([
    { From: "a", To: "b" },
    { From: "b", To: "talk" },
    { From: "c", To: "lunch" },
    { From: "c", To: "party" },
  ]);
  const named = (columns: string[], cells: Record<string, string[]>): GraphDoc => ({
    ...edges,
    nodes: {
      name: "Nodes",
      columns: [text("Id"), ...columns.map(text)],
      rows: Object.entries(cells).map(([Id, row]) => ({
        Id,
        ...Object.fromEntries(columns.map((c, i) => [c, row[i] || null])),
      })),
    },
  });
  // More nodes without a name than there are names, and two that share one.
  const people = {
    a: ["Ana", "red"],
    b: ["Ben", "red"],
    c: ["Ana", "blue"],
    d: ["Dan", ""],
    e: ["Eve", ""],
    talk: ["", "red"],
    lunch: ["", "blue"],
    party: ["", ""],
    walk: ["", ""],
    swim: ["", ""],
  };
  const both = await textFor(named(["Name", "Team"], people));
  expect(both).toContain("ByTeamCoefficient1");
  expect(await textFor(named(["Name"], people))).not.toContain("Coefficient");
});

test("why there is no figure for how alike connected nodes are", async () => {
  const doc = (edges: [string, string][], teams: Record<string, string | null>): GraphDoc => ({
    ...docOf(edges.map(([From, To]) => ({ From, To }))),
    nodes: {
      name: "Nodes",
      columns: [text("Id"), text("Team")],
      rows: Object.entries(teams).map(([Id, Team]) => ({ Id, Team })),
    },
  });
  const teams = { a: "red", b: "red", c: "blue", d: "blue", talk: null };
  const met: [string, string][] = [
    ["a", "talk"],
    ["c", "talk"],
  ];
  expect(await textFor(doc(met, teams))).toContain(
    "Coefficient–Undefined: no edge joins two nodes that both have a value for Team.1 node has no Team",
  );
  expect(await textFor(doc([], teams))).toContain("Coefficient–Undefined: there are no edges.");
  // Of the two teams only one is at both ends of an edge.
  expect(await textFor(doc([...met, ["a", "b"]], teams))).toContain(
    "Coefficient–Undefined: all the nodes compared have the same Team",
  );
});
