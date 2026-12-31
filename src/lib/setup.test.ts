import { expect, test } from "vitest";
import { DEFAULT_STYLE, type GraphDoc, type GraphStyle } from "../types";
import { addColumn, deleteColumn, renameColumn, replaceInColumn } from "./bulk";
import { applyComputedColumns, buildDoc, columnNames, withDirection } from "./doc";
import type { FilterStep } from "./filter";
import { DEFAULT_METRIC_OPTIONS, type ComputedRecipe } from "./metrics";
import {
  carrySetup,
  EMPTY_SETUP,
  followColumns,
  followNodes,
  withoutDirected,
  type Setup,
} from "./setup";

const doc = (): GraphDoc => {
  const text = (name: string) => ({ name, type: "text" as const });
  return buildDoc(
    "test",
    {
      name: "Edges",
      columns: [text("Source"), text("Target"), { name: "Weight", type: "number" }],
      rows: [{ Source: "A", Target: "B", Weight: 1 }],
    },
    {
      nodes: {
        name: "Nodes",
        columns: [text("Id"), text("Team"), { name: "Lat", type: "number" }],
        rows: [{ Id: "A", Team: "red", Lat: 1 }],
      },
    },
  );
};

const setup = (patch: Partial<Setup>, style: Partial<GraphStyle> = {}): Setup => ({
  ...EMPTY_SETUP,
  ...patch,
  style: { ...DEFAULT_STYLE, ...style },
});

const run = (metric: string, weightColumn: string | null = null): ComputedRecipe => ({
  metrics: [metric],
  options: { ...DEFAULT_METRIC_OPTIONS, weightColumn },
});

test("a rename is followed by runs and layouts, in the table it was made in", () => {
  const before = doc();
  const mine = setup({
    computedRuns: [run("pagerank", "Weight"), run("degree")],
    paramsByLayout: {
      forceatlas2: { weightColumn: "Weight", gravity: 2 },
      geo: { latColumn: "Lat", lonColumn: "Weight" },
    },
  });
  const load = { table: "edges", from: "Weight", to: "Load" } as const;
  const next = followColumns(mine, before, renameColumn(before, "edges", "Weight", "Load"), load);
  expect(next.computedRuns).toEqual([run("pagerank", "Load"), run("degree")]);
  expect(next.paramsByLayout.forceatlas2).toEqual({ weightColumn: "Load", gravity: 2 });
  // The map reads the node table, whose columns were not renamed.
  expect(next.paramsByLayout.geo).toEqual({ latColumn: "Lat", lonColumn: "Weight" });

  const gone = followColumns(mine, before, deleteColumn(before, "nodes", "Lat"));
  expect(gone.paramsByLayout.geo).toEqual({ latColumn: "", lonColumn: "Weight" });
  expect(gone.computedRuns).toEqual(mine.computedRuns);
});

test("a filter around two nodes that swap their names still has the one it had", () => {
  const before = doc();
  const after = replaceInColumn(before, "nodes", "Id", null, (id) => (id === "A" ? "B" : "A"));
  const around = (center: string): FilterStep => ({
    id: "1",
    enabled: true,
    kind: "ego",
    centers: [center],
    depth: 1,
    direction: "any",
  });
  const mine = setup({ chain: [around("A")] });
  expect(followNodes(mine, before, after, "on").chain).toEqual([around("B")]);
  expect(followNodes(setup({ chain: [around("B")] }), before, after, "back").chain).toEqual(
    mine.chain,
  );
});

test("a run follows its columns by the names they were given", () => {
  const stable = {
    metrics: ["louvain", "edges"],
    options: { ...DEFAULT_METRIC_OPTIONS, louvainStability: true },
  };
  // The file has a "Hub" of its own, so the measure's went beside it.
  const imported = addColumn(doc(), "nodes", "Hub");
  const column = (name: string) => ({ name, type: "number" as const, values: { A: 1 } });
  const before = applyComputedColumns(imported, {
    nodeColumns: ["Hub", "Authority", "Modularity stability"].map(column),
    edgeColumns: [column("Embeddedness")],
    summary: {},
  });
  expect(columnNames(before.nodes)).toContain("Hub 2");
  const mine = setup({ computedRuns: [run("hits"), stable] });
  const without = (table: "nodes" | "edges", name: string) =>
    followColumns(mine, before, deleteColumn(before, table, name)).computedRuns;

  expect(without("nodes", "Hub 2")).toEqual([{ ...run("hits"), renamed: { Hub: null } }, stable]);
  // Without the file's, the measure's keeps the name it has.
  expect(without("nodes", "Hub")).toEqual([{ ...run("hits"), renamed: { Hub: "Hub 2" } }, stable]);
  const steady = "Modularity stability";
  expect(without("nodes", steady)[1]).toEqual({ ...stable, renamed: { [steady]: null } });
  expect(without("edges", "Embeddedness")[1]).toEqual({
    ...stable,
    renamed: { Embeddedness: null },
  });
});

test("a run keeps the columns that an undirected graph is without", () => {
  const values = { A: 1, B: 2 };
  const column = (name: string) => ({ name, type: "number" as const, values });
  const nodeColumns = ["Degree", "In-degree", "Out-degree", "Hub", "Authority"].map(column);
  const computed = applyComputedColumns(doc(), { nodeColumns, edgeColumns: [], summary: {} });
  const before = renameColumn(computed, "nodes", "In-degree", "Popularity");
  const mine = setup(
    { computedRuns: [{ ...run("degree"), renamed: { "In-degree": "Popularity" } }, run("hits")] },
    { nodeSize: "column:Hub" },
  );
  const without = (names: string[]) =>
    names.reduce((d, name) => deleteColumn(d, "nodes", name), before);

  const switched = withDirection(without(["Popularity", "Out-degree", "Hub", "Authority"]), true);
  const next = followColumns(mine, before, switched);
  expect(next.computedRuns).toEqual(mine.computedRuns);
  expect(next.style.nodeSize).not.toContain("Hub");

  // The rest of a run's columns are only gone when somebody deletes them.
  const fewer = followColumns(next, switched, deleteColumn(switched, "nodes", "Degree"));
  expect(fewer.computedRuns[0].renamed).toEqual({ Degree: null, "In-degree": "Popularity" });
});

test("only what a measure wrote is taken for want of a direction", () => {
  const column = (name: string) => ({ name, type: "number" as const, values: { A: 1 } });
  // The file has a "Hub" of its own, so the measure's went beside it.
  const computed = applyComputedColumns(addColumn(doc(), "nodes", "Hub"), {
    nodeColumns: ["Degree", "In-degree", "Out-degree", "Hub", "Authority"].map(column),
    edgeColumns: [column("Simmelian strength")],
    summary: {},
  });
  const renamed = { Authority: null, "Out-degree": "Asks" };
  const before = renameColumn(computed, "nodes", "Out-degree", "Asks");
  const left = withoutDirected(before, [
    { ...run("degree"), renamed },
    { ...run("hits"), renamed },
    run("edges"),
  ]);
  expect(columnNames(left.nodes)).toEqual(["Id", "Team", "Lat", "Hub", "Degree", "Authority"]);
  expect(columnNames(left.edges)).toEqual(["Source", "Target", "Weight"]);
  expect(withoutDirected(before, [run("pagerank")])).toBe(before);
});

test("nothing moves while every column is where it was", () => {
  const mine = setup({}, { nodeColor: "column:Team" });
  expect(followColumns(mine, doc(), addColumn(doc(), "nodes", "Extra", "text"))).toBe(mine);
});

test("taking a change back leaves the parts changed since", () => {
  const typed = (column: string, color: string, extra: string | null) => {
    const styles = Object.create(null) as Record<string, { color?: string; labelColumn?: string }>;
    styles.red = { color, labelColumn: column };
    // A kind can be called anything a cell can.
    if (extra !== null) styles.__proto__ = { color: extra };
    return setup({}, { typeStyles: { column, styles } });
  };
  const back = carrySetup(
    typed("Group", "#222222", "#333333"),
    typed("Group", "#111111", null),
    typed("Team", "#111111", null),
  );
  expect(back.style.typeStyles?.column).toBe("Team");
  expect(back.style.typeStyles?.styles.red).toEqual({ color: "#222222", labelColumn: "Team" });
  expect(Object.keys(back.style.typeStyles?.styles ?? {})).toEqual(["red", "__proto__"]);
});

test("runs come back in their place, and go without the ones made since", () => {
  const [a, b, c, d] = ["degree", "pagerank", "hits", "louvain"].map((metric) => run(metric));
  const list = (...computedRuns: ComputedRecipe[]) => setup({ computedRuns });
  const carried = (now: Setup, from: Setup, to: Setup) => carrySetup(now, from, to).computedRuns;
  expect(carried(list(a, c, d), list(a, c), list(a, b, c))).toEqual([a, b, c, d]);
  expect(carried(list(a, b, c, d), list(a, b, c), list(a, c))).toEqual([a, c, d]);
  expect(carried(list(d), list(), list(a, b))).toEqual([a, b, d]);
});
