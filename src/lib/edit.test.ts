import { expect, test } from "vitest";
import type { GraphDoc, Table } from "../types";
import { applyComputedColumns, buildDoc } from "./doc";
import { runMetrics, toMetricGraph } from "./metrics";
import { buildBaseGraph } from "./graph";
import { addNode, deleteNodes, deleteRows, renameNode, setCell } from "./edit";

function docOf(edges: [string, string][]): GraphDoc {
  const table: Table = {
    name: "Edges",
    columns: [
      { name: "Source", type: "text" },
      { name: "Target", type: "text" },
      { name: "Weight", type: "number" },
    ],
    rows: edges.map(([Source, Target], i) => ({ Source, Target, Weight: i + 1 })),
  };
  return buildDoc("test", table, {
    mapping: { source: "Source", target: "Target", attrs: ["Weight"] },
  });
}

const ids = (doc: GraphDoc) => doc.nodes.rows.map((r) => r[doc.nodeIdColumn]).sort();

const base = (): GraphDoc =>
  docOf([
    ["A", "B"],
    ["B", "C"],
  ]);

test("renaming a node rewrites both endpoint columns", () => {
  const doc = renameNode(base(), "B", "Bee");
  expect(ids(doc)).toEqual(["A", "Bee", "C"]);
  expect(doc.edges.rows.map((r) => `${r.Source}->${r.Target}`)).toEqual(["A->Bee", "Bee->C"]);
  expect(buildBaseGraph(doc).links).toHaveLength(2);
});

test("editing the id cell is a rename, not an orphaning", () => {
  const doc = base();
  const index = doc.nodes.rows.findIndex((r) => r[doc.nodeIdColumn] === "B");
  const next = setCell(doc, "nodes", index, doc.nodeIdColumn, "Bee");
  expect(ids(next)).toEqual(["A", "Bee", "C"]);
  expect(buildBaseGraph(next).nodes).toHaveLength(3);
});

test("editing an endpoint cell introduces the new node", () => {
  const doc = setCell(base(), "edges", 0, "Target", "Zed");
  expect(ids(doc)).toEqual(["A", "B", "C", "Zed"]);
});

test("deleting a node takes its edges with it", () => {
  const doc = deleteNodes(base(), ["B"]);
  expect(ids(doc)).toEqual(["A", "C"]);
  expect(doc.edges.rows).toHaveLength(0);
});

test("adding a node leaves it out of the graph until an edge arrives", () => {
  const added = addNode(base(), "Solo");
  expect(ids(added)).toContain("Solo");
  expect(buildBaseGraph(added, { showIsolated: false }).nodes.map((n) => n.id)).not.toContain(
    "Solo",
  );
  expect(buildBaseGraph(added, { showIsolated: true }).nodes.map((n) => n.id)).toContain("Solo");
});

test("deleting a row from the node table removes that node and its edges", () => {
  const doc = base();
  const index = doc.nodes.rows.findIndex((r) => r[doc.nodeIdColumn] === "B");
  const next = deleteRows(doc, "nodes", [index]);
  expect(ids(next)).toEqual(["A", "C"]);
  expect(next.edges.rows).toHaveLength(0);
});

/** A node table where one id is on two rows and one row has none. */
const namesakes = (): GraphDoc =>
  buildDoc("test", base().edges, {
    mapping: base().mapping,
    nodes: {
      name: "Nodes",
      columns: [
        { name: "Id", type: "text" },
        { name: "Team", type: "text" },
      ],
      rows: [
        { Id: "A", Team: "red" },
        { Id: "B", Team: "first" },
        { Id: "B", Team: "second" },
        { Id: null, Team: "nobody" },
        { Id: "C", Team: "blue" },
        { Id: "C", Team: "green" },
      ],
    },
  });
const teams = (doc: GraphDoc) => doc.nodes.rows.map((r) => `${r.Id}:${r.Team}`);

test("deleting one of two rows with the same id leaves the other, and the edges", () => {
  const one = deleteRows(namesakes(), "nodes", [1]);
  expect(teams(one)).toEqual(["A:red", "B:second", "null:nobody", "C:blue", "C:green"]);
  expect(one.edges.rows).toHaveLength(2);

  // With the last of them gone there is no such node, so its edges go too.
  const both = deleteRows(one, "nodes", [1]);
  expect(teams(both)).toEqual(["A:red", "null:nobody", "C:blue", "C:green"]);
  expect(both.edges.rows).toHaveLength(0);

  const together = deleteRows(namesakes(), "nodes", [1, 2]);
  expect(teams(together)).toEqual(teams(both));
  expect(together.edges.rows).toHaveLength(0);
});

test("a row with no id can be deleted", () => {
  const doc = deleteRows(namesakes(), "nodes", [3]);
  expect(teams(doc)).toEqual(["A:red", "B:first", "B:second", "C:blue", "C:green"]);
  expect(doc.edges.rows).toHaveLength(2);
});

test("a row with no id can be given one", () => {
  const doc = setCell(namesakes(), "nodes", 3, "Id", "D");
  expect(teams(doc)).toEqual(["A:red", "B:first", "B:second", "D:nobody", "C:blue", "C:green"]);

  // An id already taken makes it that node, as it does for any other row.
  const taken = setCell(namesakes(), "nodes", 3, "Id", "A");
  expect(teams(taken)).toEqual(["A:red", "B:first", "B:second", "C:blue", "C:green"]);
});

test("a new id for one of two rows with the same id leaves the other, and the edges", () => {
  const doc = setCell(namesakes(), "nodes", 2, "Id", "D");
  expect(teams(doc)).toEqual(["A:red", "B:first", "D:second", "null:nobody", "C:blue", "C:green"]);
  expect(doc.edges.rows.map((r) => `${r.Source}->${r.Target}`)).toEqual(["A->B", "B->C"]);
});

test("renaming a node leaves other rows that share an id apart", () => {
  const doc = renameNode(namesakes(), "A", "Ann");
  expect(teams(doc)).toEqual([
    "Ann:red",
    "B:first",
    "B:second",
    "null:nobody",
    "C:blue",
    "C:green",
  ]);
});

test("deleting a row from the edge table leaves the nodes alone", () => {
  const next = deleteRows(base(), "edges", [0]);
  expect(next.edges.rows).toHaveLength(1);
  expect(ids(next)).toEqual(["A", "B", "C"]);
});

/**
 * Node ids are whatever a cell said, and a cell can say `__proto__`. Written
 * into an ordinary object that key stores nothing and reads back as
 * `Object.prototype`, which lands in the table as "[object Object]" and in an
 * export as the same. Every map keyed by data is null-prototyped for this.
 */
test("a node called __proto__ carries its computed value like any other", () => {
  const doc: GraphDoc = {
    name: "hostile",
    edges: {
      name: "Edges",
      columns: [
        { name: "From", type: "text" },
        { name: "To", type: "text" },
      ],
      rows: [
        { From: "__proto__", To: "constructor" },
        { From: "constructor", To: "toString" },
      ],
    },
    nodes: {
      name: "Nodes",
      columns: [{ name: "Id", type: "text" }],
      rows: [{ Id: "__proto__" }, { Id: "constructor" }, { Id: "toString" }],
    },
    nodeIdColumn: "Id",
    mapping: { source: "From", target: "To", attrs: [] },
    nodesDeclared: true,
  };

  const base = buildBaseGraph(doc);
  const result = runMetrics(toMetricGraph(base), ["degree"]);
  const next = applyComputedColumns(doc, result);

  const degreeOf = (id: string) => next.nodes.rows.find((r) => r.Id === id)?.Degree;
  expect(degreeOf("__proto__")).toBe(1);
  expect(degreeOf("constructor")).toBe(2);
  expect(degreeOf("toString")).toBe(1);
  // Not a function, not an object, not "[object Object]".
  expect(next.nodes.rows.every((r) => typeof r.Degree === "number")).toBe(true);
});
