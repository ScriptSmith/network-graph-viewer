import { expect, test } from "vitest";
import type { GraphDoc, Row, Table } from "../types";
import { buildDoc, withDirection } from "./doc";
import { bipartiteSides, projectBipartite } from "./project";

/** Dishes naming their ingredients, with attributes on the dish nodes. */
function kitchenDoc(): GraphDoc {
  const rows: Row[] = [
    { Dish: "soup", Ingredient: "onion" },
    { Dish: "soup", Ingredient: "stock" },
    { Dish: "stew", Ingredient: "onion" },
    { Dish: "stew", Ingredient: "stock" },
    { Dish: "stew", Ingredient: "beef" },
    { Dish: "salad", Ingredient: "onion" },
  ];
  const edges: Table = {
    name: "Edges",
    columns: [
      { name: "Dish", type: "text" },
      { name: "Ingredient", type: "text" },
    ],
    rows,
  };
  const nodes: Table = {
    name: "Nodes",
    columns: [
      { name: "Id", type: "text" },
      { name: "Course", type: "text" },
    ],
    rows: [
      { Id: "soup", Course: "starter" },
      { Id: "stew", Course: "main" },
      { Id: "salad", Course: "side" },
      { Id: "onion", Course: "" },
      { Id: "stock", Course: "" },
      { Id: "beef", Course: "" },
    ],
  };
  return buildDoc("kitchen", edges, {
    nodes,
    mapping: { source: "Dish", target: "Ingredient", attrs: [] },
  });
}

const linkSet = (doc: GraphDoc) =>
  Object.fromEntries(
    doc.edges.rows.map((r) => [`${String(r.Source)}~${String(r.Target)}`, r["Shared count"]]),
  );

test("projection onto sources links dishes by shared ingredients, weighted exactly", () => {
  const { doc, report } = projectBipartite(kitchenDoc(), "source");

  // soup-stew share onion and stock; salad shares only onion with each.
  expect(linkSet(doc)).toEqual({
    "soup~stew": 2,
    "soup~salad": 1,
    "stew~salad": 1,
  });
  expect(report.edges).toBe(3);
  expect(report.nodes).toBe(3);
  expect(report.counterparts).toEqual({ used: 3, total: 3 });

  // Kept-side attributes survive; the other side's rows are gone.
  expect(doc.nodes.rows.map((r) => r.Id).sort()).toEqual(["salad", "soup", "stew"]);
  expect(doc.nodes.rows.find((r) => r.Id === "stew")?.Course).toBe("main");
  expect(doc.mapping).toEqual({ source: "Source", target: "Target", attrs: ["Shared count"] });
  expect(doc.nodesDeclared).toBe(true);
});

test("projection onto targets links ingredients by shared dishes", () => {
  const { doc } = projectBipartite(kitchenDoc(), "target");
  expect(linkSet(doc)).toEqual({
    "onion~stock": 2,
    "onion~beef": 1,
    "stock~beef": 1,
  });
});

test("the transform is pure: the original document is untouched", () => {
  const original = kitchenDoc();
  const before = JSON.stringify(original);
  projectBipartite(original, "source");
  expect(JSON.stringify(original)).toBe(before);
});

test("duplicate edge rows do not inflate the shared count", () => {
  const base = kitchenDoc();
  const doubled: GraphDoc = {
    ...base,
    edges: { ...base.edges, rows: [...base.edges.rows, ...base.edges.rows] },
  };
  expect(linkSet(projectBipartite(doubled, "source").doc)["soup~stew"]).toBe(2);
});

test("a counterpart over the pair budget is skipped and the rest still fold in", () => {
  const doc = kitchenDoc();
  // Onion's three dishes make 3 pairs, stock's two make 1, and beef's one makes
  // none, so a budget of 2 leaves out onion alone, although it comes first.
  const { doc: projected, report } = projectBipartite(doc, "source", 2);
  expect(report.counterparts).toEqual({ used: 2, total: 3 });
  // Every written weight is exact for the counterparts that were folded in.
  expect(linkSet(projected)).toEqual({ "soup~stew": 1 });
});

test("a busy counterpart at the top of the data does not empty the projection", () => {
  const rows: Row[] = [
    ...Array.from({ length: 800 }, (_, i) => ({ Dish: `d${i}`, Ingredient: "salt" })),
    { Dish: "d0", Ingredient: "saffron" },
    { Dish: "d1", Ingredient: "saffron" },
  ];
  const { edges, mapping } = kitchenDoc();
  const doc = buildDoc("salty", { ...edges, rows }, { mapping });
  const { doc: projected, report } = projectBipartite(doc, "source");
  expect(linkSet(projected)).toEqual({ "d0~d1": 1 });
  expect(report).toMatchObject({ nodes: 800, edges: 1, counterparts: { used: 1, total: 2 } });
});

/* ---- Without a direction ---- */

/** An undirected graph from pairs of names, with a column on some of the nodes. */
function undirected(pairs: [string, string][], kinds?: Record<string, string>): GraphDoc {
  const text = (name: string) => ({ name, type: "text" as const });
  const edges: Table = {
    name: "Edges",
    columns: [text("a"), text("b")],
    rows: pairs.map(([a, b]) => ({ a, b })),
  };
  const nodes = kinds && {
    name: "Nodes",
    columns: [text("Id"), text("Kind")],
    rows: Object.entries(kinds).map(([Id, Kind]) => ({ Id, Kind })),
  };
  return withDirection(buildDoc("test", edges, { nodes }), true);
}

const sideOf = (doc: GraphDoc, side: "source" | "target") =>
  [...(bipartiteSides(doc) ?? [])].flatMap(([id, on]) => (on === side ? [id] : []));

test("an undirected graph is projected the same whichever way round its rows are", () => {
  const kitchen = kitchenDoc();
  const rows = kitchen.edges.rows.map((row, i) =>
    i % 3 > 0 ? row : { Dish: row.Ingredient, Ingredient: row.Dish },
  );
  const turned = { ...kitchen, edges: { ...kitchen.edges, rows }, undirected: true as const };
  for (const keep of ["source", "target"] as const) {
    const was = projectBipartite(kitchen, keep);
    const now = projectBipartite(turned, keep);
    expect(now.report).toEqual(was.report);
    expect(now.doc.nodes.rows).toEqual(was.doc.nodes.rows);
    const said = (doc: GraphDoc) =>
      doc.edges.rows.map((r) => [[r.Source, r.Target].sort(), r["Shared count"]]).sort();
    expect(said(now.doc)).toEqual(said(was.doc));
  }
});

test("a column that tells the two kinds apart puts every part of the graph the same way", () => {
  const pairs: [string, string][] = [
    ["ana", "chess"],
    ["ben", "chess"],
    ["golf", "cat"],
  ];
  const kinds = { ana: "person", ben: "person", cat: "person", chess: "club", golf: "club" };
  const all = { ...kinds, idle: "nobody" };
  expect(sideOf(undirected(pairs, all), "source")).toEqual(["ana", "ben", "cat"]);
  expect(sideOf(undirected(pairs, all), "target")).toEqual(["chess", "golf"]);

  // One that says so of only some, or is about something else, settles nothing,
  // and each part goes by the way most of its rows are written.
  for (const chess of ["", "person", "team"]) {
    const doc = undirected([...pairs, ["golf", "dan"], ["eve", "golf"]], { ...kinds, chess });
    expect(sideOf(doc, "source")).toEqual(["ana", "ben", "golf"]);
  }
  expect(sideOf(undirected(pairs), "source")).toEqual(["ana", "ben", "golf"]);
});

test("a graph with an odd ring in it has no two sides", () => {
  const path: [string, string][] = [
    ["a", "b"],
    ["b", "c"],
    ["c", "d"],
  ];
  expect(sideOf(undirected(path), "source")).toEqual(["a", "c"]);
  // A row from a node to itself is no edge here, and a pair can come twice.
  expect(sideOf(undirected([...path, ["b", "b"], ["b", "a"]]), "source")).toEqual(["a", "c"]);
  expect(bipartiteSides(undirected([...path, ["c", "a"]]))).toBeNull();
  expect(bipartiteSides(undirected([["a", "a"]]))).toBeNull();
  expect(() => projectBipartite(undirected([...path, ["c", "a"]]), "source")).toThrow("two sides");
});
