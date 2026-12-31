/**
 * DOT as Graphviz writes it back, and our own DOT with a document whose columns
 * have the names Graphviz draws by.
 */
import { expect, test } from "vitest";
import { groupColorMap } from "../../theme";
import { DEFAULT_STYLE, type GraphDoc, type GraphStyle, type Row } from "../../types";
import { applyStyle, buildBaseGraph } from "../graph";
import { WORKING_SET_LIMIT } from "../source/limits";
import { parseDot, writeDot } from "./dot";

const names = (table: { columns: { name: string }[] }) => table.columns.map((c) => c.name);
const values = (rows: Row[], name: string) => rows.map((r) => r[name]);

const write = (doc: GraphDoc, style: Partial<GraphStyle> = {}): string => {
  const full = { ...DEFAULT_STYLE, ...style };
  const graph = applyStyle(buildBaseGraph(doc, { showIsolated: true }), doc, full);
  const positions = new Map(graph.nodes.map((node, i) => [node.id, { x: i * 10, y: i * 5 }]));
  return writeDot({ doc, graph, positions, style: full, colors: groupColorMap(graph.groups) });
};

/** What `dot -Tdot` made of two edges and one label. */
const LAID_OUT = `digraph G {
	graph [bb="0,0,54,197.5"];
	node [label="\\N"];
	Alice	[height=0.5,
		pos="27,179.5",
		width=0.75];
	Bob	[height=0.5,
		pos="27,91",
		width=0.75];
	Alice -> Bob	[label=x,
		lp="30.375,135.25",
		pos="e,27,109.35 27,161.41 27,149.76 27,134.05 27,120.52"];
}
`;

test("the label Graphviz gives every node is the name it already has", () => {
  const { doc, positions, style } = parseDot(LAID_OUT, "x");
  expect(names(doc.nodes)).toEqual(["Id", "height", "width"]);
  expect(style).toBeUndefined();
  expect(names(doc.edges)).toEqual(["Source", "Target", "label"]);
  expect(positions?.get("Alice")).toEqual({ x: 27, y: -179.5 });
});

test("a label's escapes stand for the names they name", () => {
  const { doc, style } = parseDot(
    String.raw`digraph "My G" {
      node [label="\N"]; edge [label="\E in \G"];
      a [label="Node \N\nof \G"];
      b;
      c [label="C:\\New"];
      d [label=<<b>\N</b> bold>, tooltip="see \L", path="C:\Next"];
      a -> b [headlabel="\H", taillabel="\T"];
      subgraph cluster_x { label="the \G box"; c; }
    }`,
    "x",
  );
  // A node that goes by its own name has nothing in the column.
  expect(values(doc.nodes.rows, "label")).toEqual(["Node a\nof My G", null, "C:\\New", "d bold"]);
  expect(style).toEqual({ nodeLabel: "column:label" });
  expect(doc.nodes.rows[3].tooltip).toBe("see d bold");
  // Only the attributes Graphviz expands are expanded.
  expect(doc.nodes.rows[3].path).toBe("C:\\Next");
  expect(doc.nodes.rows[2].Cluster).toBe("the cluster_x box");
  expect(doc.edges.rows[0]).toMatchObject({
    label: "a->b in My G",
    headlabel: "b",
    taillabel: "a",
  });
});

test("one odd cell in a column of numbers or answers keeps its text", () => {
  const edges = Array.from({ length: 205 }, (_, i) => `a -> b${i} [w=${i}, ok=yes];`).join("\n");
  const { doc } = parseDot(`digraph { ${edges} a -> z [w="n/a", ok=maybe]; }`, "x");
  expect(doc.edges.columns[2]).toEqual({ name: "w", type: "number" });
  expect(doc.edges.rows[3].w).toBe(3);
  expect(doc.edges.rows[205]).toMatchObject({ w: "n/a", ok: "maybe" });
});

test("digits that a number would change stay text", () => {
  const { doc } = parseDot(
    `digraph { a [uid=1234567890123456789, zip="00042", hash="0x1f"];
      b [uid=1234567890123456788, zip=10001, hash="0x20"]; c [uid=3, zip=10002]; }`,
    "x",
  );
  expect(values(doc.nodes.rows, "uid")).toEqual([
    "1234567890123456789",
    "1234567890123456788",
    "3",
  ]);
  expect(values(doc.nodes.rows, "zip")).toEqual(["00042", "10001", "10002"]);
  expect(values(doc.nodes.rows, "hash")).toEqual(["0x1f", "0x20", null]);
});

test("a column that only resembles Graphviz's geometry is data", () => {
  const { doc } = parseDot(`digraph { a [POS=NOUN, LP=3, pos="1,2"]; a -> b [Pos=x]; }`, "x");
  expect(names(doc.nodes)).toEqual(["Id", "POS", "LP"]);
  expect(names(doc.edges)).toEqual(["Source", "Target", "Pos"]);
});

test("an attribute with next to no name is still a column", () => {
  const { doc } = parseDot(`digraph { a [column_=x, ""=y]; a -> b [column_=z, ""=w]; }`, "x");
  expect(names(doc.nodes)).toEqual(["Id", "column_", "Attribute"]);
  expect(values(doc.nodes.rows, "Attribute")).toEqual(["y", null]);
  expect(names(doc.edges)).toEqual(["Source", "Target", "column_", "Attribute"]);
  expect(parseDot(write(doc), "x").doc).toEqual(doc);
});

/** Every name the drawing uses, a name that looks like our way round them, and an edge weight. */
const CLASHES: GraphDoc = {
  name: "clashes",
  nodes: {
    name: "Nodes",
    columns: [
      { name: "Id", type: "text" },
      ...["label", "color", "fillcolor", "shape", "style", "fixedsize", "pos", "column_label"].map(
        (name) => ({ name, type: "text" as const }),
      ),
      { name: "width", type: "number" },
      { name: "height", type: "number" },
    ],
    rows: [1, 2].map((n) => ({
      Id: `n${n}`,
      label: n === 1 ? "Alice" : "Bob",
      color: "warm",
      fillcolor: "cold",
      shape: "slim",
      style: "modern",
      fixedsize: "one size",
      pos: "NOUN",
      column_label: `c${n}`,
      width: n * 1000,
      height: n,
    })),
  },
  edges: {
    name: "Edges",
    columns: [
      { name: "Source", type: "text" },
      { name: "Target", type: "text" },
      { name: "weight", type: "number" },
      { name: "cost", type: "number" },
      { name: "pos", type: "text" },
      { name: "label", type: "text" },
    ],
    rows: [{ Source: "n1", Target: "n2", weight: 7, cost: 3, pos: "VERB", label: "pays" }],
  },
  nodeIdColumn: "Id",
  mapping: { source: "Source", target: "Target", attrs: ["weight", "cost", "pos", "label"] },
  nodesDeclared: true,
};

test.each([
  ["nothing mapped", {}],
  ["the width taken from another column", { edgeWidth: "column:cost" }],
  ["the width taken from the weight", { edgeWidth: "column:weight" }],
  ["the clashing label shown", { nodeLabel: "column:label" }],
  ["another column shown", { nodeLabel: "column:pos" }],
] as [string, Partial<GraphStyle>][])("clashing columns come back whole, %s", (_, style) => {
  let doc = CLASHES;
  for (let trip = 0; trip < 3; trip++) {
    const back = parseDot(write(doc, style), CLASHES.name);
    expect(back.doc).toEqual(CLASHES);
    expect(back.style?.nodeLabel).toBe(style.nodeLabel);
    doc = back.doc;
  }
});

test("the drawing's attributes say what is on screen, whatever the columns are called", () => {
  const text = write(CLASHES, { edgeWidth: "column:cost" });
  const node = text.split("\n").find((line) => line.startsWith("  n1 ")) as string;
  const said = (name: string) => new RegExp(`[[ ]${name}=("[^"]*"|\\w+)`).exec(node)?.[1];
  expect(said("color")).toMatch(/^"#[0-9a-f]{6}"$/);
  expect(Number(said("width")?.slice(1, -1))).toBeLessThan(2);
  expect(said("pos")).toBe('"0,0!"');
  // Graphviz writes a node's own name in it when nothing else is said.
  expect(said("label")).toBeUndefined();
  expect(text).toMatch(/n1 -> n2 \[.*[[ ]weight="3"/);
});

test("edges between the same two nodes aren't drawn as one for sharing a key", () => {
  // To Graphviz, two edges with the same ends and the same `key` are one edge.
  const links = `
    a -> b [key=cites, n=1];
    a -> b [key=cites, n=2];
    a -> b [key=funds, n=3];`;
  const { doc } = parseDot(`digraph {${links}}`, "x");
  expect(names(doc.edges)).toEqual(["Source", "Target", "key", "n"]);
  for (const style of [{}, { edgeWidth: "column:n" }]) {
    const text = write(doc, style);
    expect(text).not.toMatch(/[[ ]key=/);
    expect(text.match(/column_key=/g)).toHaveLength(3);
    expect(parseDot(text, "x").doc).toEqual(doc);
  }
});

test("no column has a name that networkx takes for an argument of its own", () => {
  // It passes the attributes on by name, and stops at one it has given already.
  const { doc } = parseDot(
    `digraph { a [name=Ada, self=1, column_name=x]; b [name=Bob, node_for_adding=1];
      a -> b [src=census, dst=diary, name=knows, u_for_edge=1, v_for_edge=2]; }`,
    "x",
  );
  const text = write(doc);
  const [nodes, edges] = [/^  [ab] \[.*/gm, /^  a -> b \[.*/gm].map((line) => text.match(line));
  expect(nodes?.join()).not.toMatch(/[[ ](name|self|obj_dict|node_for_adding)=/);
  expect(edges?.join()).not.toMatch(/[[ ](src|dst|self|obj_dict|[uv]_for_edge)=/);
  expect(edges?.join()).toMatch(/[[ ]name=/);
  expect(parseDot(text, "x").doc).toEqual(doc);

  // A file with no such column says nothing about them.
  expect(write(parseDot("digraph { a -> b }", "x").doc)).not.toMatch(/name|src/);
});

test("a layout of any width keeps its nodes apart", () => {
  const { doc } = parseDot("digraph { a -> b -> c }", "x");
  const graph = applyStyle(buildBaseGraph(doc), doc, DEFAULT_STYLE);
  for (const width of [1e-9, 0.0155, 900, 5e7]) {
    const positions = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: width * 0.001, y: width * 0.0004 }],
      ["c", { x: width, y: -width / 3 }],
    ]);
    const colors = new Map<string, string>();
    const text = writeDot({ doc, graph, positions, style: DEFAULT_STYLE, colors });
    const back = parseDot(text, "x").positions;
    for (const [id, at] of positions) {
      expect(Math.abs((back?.get(id)?.x ?? NaN) - at.x), `${id} of ${width}`).toBeLessThan(
        width / 50_000,
      );
      expect(Math.abs((back?.get(id)?.y ?? NaN) - at.y)).toBeLessThan(width / 50_000);
    }
  }
});

test("positions are written in the unit they are read in", () => {
  // Graphviz takes a pinned position in inches unless it is told otherwise.
  expect(write(CLASHES)).toContain('inputscale="72"');
});

test("a cluster can hold as many nodes as the app opens", () => {
  const ids = Array.from({ length: WORKING_SET_LIMIT }, (_, i) => `n${i}`);
  const { doc } = parseDot(`digraph { hub -> { ${ids.join("; ")} } }`, "x");
  expect(doc.edges.rows).toHaveLength(ids.length);
});
