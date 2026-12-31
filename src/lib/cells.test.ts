import { expect, test } from "vitest";
import { cellKey, cellToId, isBlank } from "./cells";
import { buildDoc } from "./doc";
import { applyStyle, buildBaseGraph, distinctValues } from "./graph";
import { DEFAULT_STYLE, type Row, type Table } from "../types";

// A row holds only the keys it was given, so a column it never heard of reads
// as undefined whatever `Row` says.
const absent = ({} as Row).dept;

test("a cell that is not there is as blank as one holding nothing", () => {
  for (const blank of [null, absent, "", "  "]) {
    expect(cellToId(blank)).toBeNull();
    expect(cellKey(blank)).toBe("");
  }
  expect([null, absent, ""].map(isBlank)).toEqual([true, true, true]);
  expect([0, false, "0"].map(isBlank)).toEqual([false, false, false]);
});

test("a node only the edges name is labelled by its id and belongs to no group", () => {
  const text = (name: string) => ({ name, type: "text" as const });
  const edges: Table = {
    name: "Edges",
    columns: [text("source"), text("target")],
    rows: [
      { source: "a", target: "b" },
      { source: "a", target: "zed" },
    ],
  };
  const nodes: Table = {
    name: "Nodes",
    columns: [text("Id"), text("title"), text("dept")],
    rows: [
      { Id: "a", title: "Ana", dept: "design" },
      { Id: "b", title: "Ben", dept: "design" },
    ],
  };
  const doc = buildDoc("strangers", edges, { nodes });
  const graph = applyStyle(buildBaseGraph(doc), doc, {
    ...DEFAULT_STYLE,
    nodeLabel: "column:title",
    nodeColor: "column:dept",
  });

  const zed = graph.nodes.find((n) => n.id === "zed");
  expect(zed?.label).toBe("zed");
  expect(zed?.group).toBeNull();
  expect(graph.groups).toEqual(["design"]);
  expect(distinctValues(doc.nodes.rows, "dept").map((v) => v.key)).toEqual(["design", ""]);
});
