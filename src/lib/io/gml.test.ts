/**
 * @vitest-environment jsdom
 *
 * GML as the published example networks, NetworkX, igraph and yEd write it.
 * Named entities are read with the platform's own HTML parser, hence the DOM.
 */
import { describe, expect, test } from "vitest";
import { buildBaseGraph } from "../graph";
import { parseGml } from "./gml";
import { detectFormat, parseText } from "./index";

const rowsOf = (text: string) => {
  const { doc } = parseGml(text, "t.gml");
  return { nodes: doc.nodes.rows, edges: doc.edges.rows, doc };
};

/** The opening of Mark Newman's karate.gml: numbers and nothing else. */
const KARATE = `Creator "Mark Newman on Fri Jul 21 12:39:27 2006"
graph
[
  node
  [
    id 1
  ]
  node
  [
    id 2
  ]
  edge
  [
    source 2
    target 1
  ]
]
`;

/** His lesmis.gml: numbers from 0, and the names beside them. */
const LES_MISERABLES = `Creator "Mark Newman on Fri Jul 21 12:44:53 2006"
graph
[
  directed 0
  node
  [
    id 0
    label "Myriel"
  ]
  node
  [
    id 1
    label "Napoleon"
  ]
  node
  [
    id 11
    label "Valjean"
  ]
  edge
  [
    source 1
    target 0
    value 1
  ]
  edge
  [
    source 11
    target 0
    value 5
  ]
]
`;

test("a graph with only numbers keeps them as its ids, and is undirected", () => {
  const { doc, positions, style } = parseGml(KARATE, "karate.gml");
  expect(doc.nodes.rows).toEqual([{ Id: "1" }, { Id: "2" }]);
  expect(doc.edges.rows).toEqual([{ Source: "2", Target: "1" }]);
  expect(doc.nodes.columns.map((c) => c.name)).toEqual(["Id"]);
  expect(doc.undirected).toBe(true);
  expect(style).toBeUndefined();
  expect(positions).toBeUndefined();
});

test("names become the ids, and the numbers stay in a column of their own", () => {
  const { doc, style } = parseGml(LES_MISERABLES, "lesmis.gml");
  expect(doc.nodes.rows).toEqual([
    { Id: "Myriel", "Original id": 0 },
    { Id: "Napoleon", "Original id": 1 },
    { Id: "Valjean", "Original id": 11 },
  ]);
  expect(doc.edges.rows[1]).toEqual({ Source: "Valjean", Target: "Myriel", value: 5 });
  expect(doc.edges.columns.find((c) => c.name === "value")?.type).toBe("number");
  // Nothing is picked for the tooltips, so a column computed later shows in them.
  expect(doc.mapping).toEqual({ source: "Source", target: "Target", attrs: ["value"] });
  expect(style).toBeUndefined();
  expect(buildBaseGraph(doc).links).toHaveLength(2);
});

test("labels that are not distinct stay a column, and are what is shown", () => {
  const { doc, style } = parseGml(
    `graph [ directed 1
      node [ id 0 label "J. Smith" ] node [ id 1 label "J. Smith" ] node [ id 2 label "" ]
      edge [ source 0 target 1 ] ]`,
    "t.gml",
  );
  expect(doc.nodes.rows).toEqual([
    { Id: "0", Label: "J. Smith" },
    { Id: "1", Label: "J. Smith" },
    { Id: "2", Label: null },
  ]);
  expect(doc.edges.rows).toEqual([{ Source: "0", Target: "1" }]);
  expect(style).toEqual({ nodeLabel: "column:Label" });
  expect(doc.undirected).toBeUndefined();
});

test("a node only an edge mentions still exists, and is nobody else", () => {
  // The label "7" belongs to node 0, and the edge means the undescribed node 7.
  const { nodes, edges } = rowsOf(
    `graph [ node [ id 0 label "7" ] node [ id 1 label "b" ] edge [ source 1 target 7 ] ]`,
  );
  expect(nodes.map((n) => n.Id)).toEqual(["0", "1", "7"]);
  expect(edges).toEqual([{ Source: "1", Target: "7" }]);
});

test("igraph's name does for a label", () => {
  const { nodes } = rowsOf(
    `Creator "igraph version 0.10.2 Sat Dec 17 11:32:17 2022"\nVersion 1\ngraph\n[\n  directed 0\n` +
      `  node\n  [\n    id 0\n    name "Myriel"\n  ]\n]`,
  );
  expect(nodes).toEqual([{ Id: "Myriel", "Original id": 0 }]);
});

/** networkx.write_gml, given a node with a list, a nested dict and awkward text. */
const NETWORKX = `graph [
  directed 1
  multigraph 1
  name "demo &#38; co"
  node [
    id 0
    label "Ann &#34;A&#34; O'Neil"
    age 41
    ok 1
    tags "x"
    tags "y"
    graphics [
      x 10.5
      y -3.0
      fill "#ff0000"
    ]
  ]
  node [
    id 1
    label "Zo&#235;"
    age 3
    one "_networkx_list_start"
    one 7
    code "00042"
    graphics [
      fill "#00ff00"
    ]
    big "1180591620717411303424"
    inf +INF
  ]
  edge [
    source 0
    target 1
    key "k"
    weight 0.8
    kind "a&#38;b"
  ]
  edge [
    source 0
    target 1
    key 1
    weight 1.5E-05
  ]
]`;

describe("what NetworkX writes", () => {
  test("reads back with its text, lists and nested values", () => {
    const { nodes, edges, doc } = rowsOf(NETWORKX);
    expect(nodes[0]).toMatchObject({
      Id: `Ann "A" O'Neil`,
      age: 41,
      tags: '["x","y"]',
      "graphics.fill": "#ff0000",
      code: null,
    });
    expect(nodes[1]).toMatchObject({ Id: "Zoë", one: "[7]", code: "00042", inf: null });
    expect(nodes[1].big).toBe("1180591620717411303424");
    expect(edges.map((e) => e.weight)).toEqual([0.8, 0.000015]);
    expect(edges.map((e) => e.kind)).toEqual(["a&b", null]);
    const types = Object.fromEntries(doc.nodes.columns.map((c) => [c.name, c.type]));
    expect(types).toMatchObject({ age: "number", code: "text", big: "text" });
    expect(doc.nodes.columns.find((c) => c.name === "graphics.fill")?.role).toBe("color");
  });

  test("points up, so positions are flipped", () => {
    const { positions, doc } = parseGml(NETWORKX, "t.gml");
    expect(positions).toEqual(new Map([[`Ann "A" O'Neil`, { x: 10.5, y: 3 }]]));
    expect(doc.nodes.columns.map((c) => c.name)).not.toContain("graphics.x");
  });
});

test("yEd's coordinates point down already, and its label boxes are not data", () => {
  const { doc, positions } = parseGml(
    `Creator\t"yFiles"\nVersion\t"2.4.2.2"\ngraph\n[\n\thierarchic\t1\n\tdirected\t1\n\tnode\n\t[\n` +
      `\t\tid\t0\n\t\tlabel\t"M&#xfc;nchen"\n\t\tgraphics\n\t\t[\n\t\t\tx\t1016.5\n\t\t\ty\t1660.25\n` +
      `\t\t\tw\t21.0\n\t\t]\n\t\tLabelGraphics\n\t\t[\n\t\t\ttext\t"M&#xfc;nchen"\n\t\t\tx\t1.5\n\t\t]\n\t]\n]`,
    "autobahn.gml",
  );
  expect(positions).toEqual(new Map([["München", { x: 1016.5, y: 1660.25 }]]));
  expect(doc.nodes.rows).toEqual([{ Id: "München", "Original id": 0, "graphics.w": 21 }]);
});

test("a column called line is a column, where yEd has a list of bends", () => {
  const { edges } = rowsOf(
    `graph [ node [ id 0 ] node [ id 1 ] edge [ source 0 target 1 line "Victoria" ] ]`,
  );
  expect(edges).toEqual([{ Source: "0", Target: "1", line: "Victoria" }]);
});

test("comments, named entities and long numbers", () => {
  const { nodes } = rowsOf(
    `# made by hand\ngraph [ # the only one\n node [ id 12345678901234567891 label "&Eacute;lan &amp; &lt;co&gt; # 1" ]\n` +
      ` node [ id 12345678901234567892 label "a &nosuch; b" ] ]`,
  );
  expect(nodes).toEqual([
    { Id: "Élan & <co> # 1", "Original id": "12345678901234567891" },
    { Id: "a &nosuch; b", "Original id": "12345678901234567892" },
  ]);
});

test.each([
  ['graph [ node [ id 0 label "a ] ]', /never closed/],
  ["graph [ node [ id 0 ]", /"\[" that is never closed/],
  ["graph [ ] ]", /nothing to close/],
  ["graph [ node ]", /gives "node" no value/],
  ["graph [ [ id 1 ] ]", /where the name of a value should be/],
  ['Creator "nobody"', /no graph/],
])("a broken file says what is wrong with it: %s", (text, message) => {
  expect(() => parseGml(text, "t.gml")).toThrow(message);
});

test("GML is recognised without its extension, and is not taken for DOT", () => {
  expect(detectFormat("karate.gml", "")).toBe("gml");
  for (const text of [KARATE, LES_MISERABLES, NETWORKX, `# note\n${KARATE}`]) {
    expect(detectFormat("Pasted data", text)).toBe("gml");
  }
  expect(detectFormat("x", 'graph [ node [ id 0 label "{x}" ] ]')).toBe("gml");
  expect(detectFormat("x", "graph g { a -- b [label=x] }")).toBe("dot");
  expect(detectFormat("x", "graph,count\n[a],1")).toBe("delimited");
});

test("it opens through the same door as everything else", async () => {
  const { doc, dataset } = await parseText(LES_MISERABLES, "Pasted data");
  expect(dataset).toBeUndefined();
  expect(doc.nodes.rows).toHaveLength(3);
});

test("an attribute that a key differs from only by its case is not that key", () => {
  // networkx writes such files: its own keys, then the attributes as they are.
  const { doc, positions } = parseGml(
    `graph [
      directed 1
      Directed "no"
      node [ id 0 label "Ann" Id 7 Label "Dr" graphics [ x 1 y 2 X "left" ] ]
      node [ id 1 label "Bob" ID "B-1" ]
      edge [ source 0 target 1 Source "Reuters" ]
      edge [ Target "wire" SOURCE 5 source 1 target 0 ]
    ]`,
    "x",
  );
  expect(doc.undirected).toBeUndefined();
  expect(doc.nodes.rows).toEqual([
    { Id: "Ann", "Original id": 0, "Id 2": 7, Label: "Dr", "graphics.X": "left", ID: null },
    { Id: "Bob", "Original id": 1, "Id 2": null, Label: null, "graphics.X": null, ID: "B-1" },
  ]);
  expect(positions?.get("Ann")).toEqual({ x: 1, y: -2 });
  expect(doc.edges.rows).toEqual([
    { Source: "Ann", Target: "Bob", "Source 2": "Reuters", "Target 2": null, SOURCE: null },
    { Source: "Bob", Target: "Ann", "Source 2": null, "Target 2": "wire", SOURCE: 5 },
  ]);

  // A file with capitals throughout means the same by them.
  const { edges } = parseGml(
    `Graph [ Node [ Id 0 Label "Ann" ] Node [ ID 1 ] Edge [ Source 0 TARGET 1 ] ]`,
    "x",
  ).doc;
  expect(edges.rows).toEqual([{ Source: "0", Target: "1" }]);
});
