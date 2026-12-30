import { expect, test } from "vitest";
import { DEFAULT_STYLE, type GraphDoc, type GraphStyle } from "../types";
import { addColumn, deleteColumn, renameColumn } from "./bulk";
import { buildDoc } from "./doc";
import { DEFAULT_METRIC_OPTIONS, type ComputedRecipe } from "./metrics";
import { carrySetup, EMPTY_SETUP, followColumns, type Setup } from "./setup";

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
