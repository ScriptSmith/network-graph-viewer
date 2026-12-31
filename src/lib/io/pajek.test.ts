/** Pajek's .net files, as Pajek's own data sets and NetworkX write them. */
import { describe, expect, test } from "vitest";
import { detectFormat, parseText } from "./index";
import { parsePajek } from "./pajek";

const read = (text: string) => {
  const { doc, positions, style } = parsePajek(text, "t.net");
  return { nodes: doc.nodes.rows, edges: doc.edges.rows, doc, positions, style };
};

/** The shape of USAir97.net: padded columns, coordinates and weighted edges. */
const AIRPORTS = `*Vertices    3
     1 "Wiley Post-Will Rogers Mem"             0.4400    0.0900    0.5000
     2 "Seattle-Tacoma Intl"                    0.6400    0.2900    0.5000
     3 "Miami Intl"                             0.8400    0.4900    0.5000
*Edges
     1     2 0.0436
     3     2 0.1804
`;

test("vertices, coordinates and undirected edges", () => {
  const { nodes, edges, doc, positions, style } = read(AIRPORTS);
  expect(nodes).toEqual([
    { Id: "Wiley Post-Will Rogers Mem", "Original id": 1 },
    { Id: "Seattle-Tacoma Intl", "Original id": 2 },
    { Id: "Miami Intl", "Original id": 3 },
  ]);
  expect(edges).toEqual([
    { Source: "Wiley Post-Will Rogers Mem", Target: "Seattle-Tacoma Intl", Weight: 0.0436 },
    { Source: "Miami Intl", Target: "Seattle-Tacoma Intl", Weight: 0.1804 },
  ]);
  expect(doc.edges.columns.find((c) => c.name === "Weight")?.type).toBe("number");
  expect(doc.undirected).toBe(true);
  expect(style).toBeUndefined();

  // Alaska is at the top in Pajek and has to be here, with room between marks.
  const alaska = positions?.get("Wiley Post-Will Rogers Mem");
  const miami = positions?.get("Miami Intl");
  expect(alaska).toEqual({ x: 0, y: 0 });
  expect(miami?.y).toBeGreaterThan(100);
  expect(miami?.x).toBeCloseTo(miami?.y ?? 0);
});

test("arcs are directed, and what follows the weight is kept", () => {
  const { edges, doc } = read(
    `% Example Pajek file\r\n\r\n*Network TRALALA\r\n*vertices 2\r\n   1 a\r\n   2 b\r\n*arcs\r\n` +
      `1 2 1 w 3 c Blue l "Bezier loop"\r\n2 1\r\n`,
  );
  expect(edges).toEqual([
    { Source: "a", Target: "b", Weight: 1, w: 3, c: "Blue", l: "Bezier loop" },
    { Source: "b", Target: "a", Weight: null, w: null, c: null, l: null },
  ]);
  expect(doc.undirected).toBeUndefined();
});

test("a file with both kinds says which each one is", () => {
  const { edges, doc } = read("*Vertices 3\n*Arcs\n1 2\n*Edges\n2 3\n");
  expect(edges).toEqual([
    { Source: "1", Target: "2", Direction: "directed" },
    { Source: "2", Target: "3", Direction: "undirected" },
  ]);
  expect(doc.undirected).toBeUndefined();
});

test("lists tie the first vertex to all the rest", () => {
  const { edges } = read("*Vertices 4\n*Arcslist\n1 2 3\n4 1\n*Edgeslist\n2 3 4\n");
  expect(edges.map((e) => `${e.Source}>${e.Target} ${e.Direction}`)).toEqual([
    "1>2 directed",
    "1>3 directed",
    "4>1 directed",
    "2>3 undirected",
    "2>4 undirected",
  ]);
});

test("several kinds of tie are told apart by name, in either notation", () => {
  const { edges } = read(
    '*Vertices 3\n*Arcs :1 "advice"\n1 2 1\n*Arcs :2 "friendship"\n2 3 1\n*Arcs :3\n3 1 1\n*Arcs\n1: 3 2 1\n',
  );
  expect(edges.map((e) => [e.Source, e.Target, e.Relation])).toEqual([
    ["1", "2", "advice"],
    ["2", "3", "friendship"],
    ["3", "1", "3"],
    ["3", "2", "advice"],
  ]);
});

describe("vertices", () => {
  test("exist because they were counted, described or not", () => {
    const { nodes, style } = read('*Vertices 3\n2 "b"\n*Edges\n1 3\n');
    expect(nodes).toEqual([
      { Id: "1", Label: null },
      { Id: "2", Label: "b" },
      { Id: "3", Label: null },
    ]);
    expect(style).toEqual({ nodeLabel: "column:Label" });
  });

  test("of a two-mode network say which side they are on", () => {
    const { nodes } = read('*Vertices 3 2\n1 "Ann"\n2 "Bob"\n3 "Chess club"\n*Edges\n1 3\n2 3\n');
    expect(nodes.map((n) => n.Mode)).toEqual([1, 1, 2]);
  });

  test("keep the shape and the attributes NetworkX gives them", () => {
    // networkx.write_pajek, which fills in 0.0 0.0 where it has no position.
    const { nodes, positions } = read(
      '*vertices 2\n1 "a b" 0.0 0.0 box k "v w"\n2 c 0.0 0.0 ellipse\n*arcs\n1 2 2.5 label hey\n2 1 1.0\n',
    );
    expect(nodes).toEqual([
      { Id: "a b", "Original id": 1, shape: "box", k: "v w" },
      { Id: "c", "Original id": 2, shape: "ellipse", k: null },
    ]);
    expect(positions).toBeUndefined();
  });

  test("and the times a temporal network has them for", () => {
    expect(read('*Vertices 1\n1 "a" 0.1 0.2 ellipse [5-10,12-14]\n').nodes[0]).toEqual({
      Id: "a",
      "Original id": 1,
      interval: "[5-10,12-14]",
      shape: "ellipse",
    });
  });
});

test("only the first network of a project is opened, and other sections are passed over", () => {
  const { nodes, edges } = read(
    "*Network one\n*Vertices 2\n*Edges\n1 2\n*Partition p\n*Vertices 2\n1\n2\n*Network two\n*Vertices 9\n",
  );
  expect(nodes).toHaveLength(2);
  expect(edges).toHaveLength(1);
});

test.each([
  ["*Vertices 2\n*Matrix\n0 1\n1 0\n", /matrix/],
  ["*Vertices\n1 a\n", /how many vertices/],
  ["*Vertices 999999999999\n", /how many vertices/],
  ["*Vertices 1\n5 a\n", /vertex 5/],
  ["*Arcs\n1 2\n", /no vertices/],
])("a file that cannot be read says why: %j", (text, message) => {
  expect(() => parsePajek(text, "t.net")).toThrow(message);
});

test("Pajek is recognised without its extension", async () => {
  expect(detectFormat("USAir97.net", "")).toBe("pajek");
  expect(detectFormat("Pasted data", AIRPORTS)).toBe("pajek");
  expect(detectFormat("Pasted data", `% a\n% b\n\n*Network x\n${AIRPORTS}`)).toBe("pajek");
  expect(detectFormat("Pasted data", "*starred,b\n1,2")).toBe("delimited");
  const { doc } = await parseText(AIRPORTS, "airports.txt");
  expect(doc.nodes.rows).toHaveLength(3);
});
