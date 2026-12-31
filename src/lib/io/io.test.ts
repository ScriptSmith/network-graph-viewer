/**
 * @vitest-environment jsdom
 *
 * The XML formats are read and written with the platform's own DOMParser
 * and XMLSerializer, so these tests need a DOM. Only this file pays for it.
 */
import { afterEach, describe, expect, test } from "vitest";
import { SAMPLE_DATASET } from "../../samples";
import {
  DEFAULT_STYLE,
  type CellValue,
  type Column,
  type Graph,
  type GraphDoc,
  type Row,
} from "../../types";
import { buildDoc } from "../doc";
import { applyStyle, buildBaseGraph } from "../graph";
import { groupColorMap } from "../../theme";
import { asTime, guessStyle } from "../parse";
import { parseDot, writeDot } from "./dot";
import { parseGexf, writeGexf } from "./gexf";
import { parseGraphml, writeGraphml } from "./graphml";
import { parseWorkspace, validSource, writeWorkspace } from "./ngv";
import {
  detectFormat,
  extractGistFileHint,
  extractGistId,
  matchesFileHint,
  parseText,
  toCsv,
} from "./index";
import { compoundKey } from "../cells";
import { EMPTY_OVERLAY } from "../overlay";
import { scriptMethod } from "../methods";

const table = SAMPLE_DATASET.tables[0];
const doc = buildDoc("sample", table);
const style = guessStyle(table, doc.mapping);

const styled = (source: GraphDoc): Graph => applyStyle(buildBaseGraph(source), source, style);

/** Positions come from the canvas; fake them so the exporter has some to write. */
const placed = (graph: Graph) =>
  new Map(graph.nodes.map((node, i) => [node.id, { x: i * 10 + 1 / 3, y: (i + 1) * -5 }]));

const summarize = (source: GraphDoc) => {
  const graph = buildBaseGraph(source, { showIsolated: true });
  return {
    nodes: graph.nodes.map((n) => n.id).sort(),
    links: graph.links.map((l) => `${l.source as string}->${l.target as string}`).sort(),
  };
};

test("GEXF survives a round trip with its attributes intact", () => {
  const graph = styled(doc);
  const at = placed(graph);
  const text = writeGexf({
    doc,
    graph,
    positions: at,
    style,
    colors: groupColorMap(graph.groups),
  });
  const { doc: back, positions } = parseGexf(text, "round-trip");

  expect(summarize(back)).toEqual(summarize(doc));
  expect(back.nodes.rows).toHaveLength(doc.nodes.rows.length);
  expect(back.edges.rows).toHaveLength(doc.edges.rows.length);

  // Edge attributes come back on the right edges.
  const original = doc.edges.rows[0];
  const roundTripped = back.edges.rows.find(
    (r: Row) =>
      r.Source === original[doc.mapping.source] && r.Target === original[doc.mapping.target],
  );
  expect(roundTripped?.Department).toBe(original.Department);
  expect(roundTripped?.["Meetings per month"]).toBe(original["Meetings per month"]);

  // Positions travel too, with the y axis flipped back the way it came.
  expect(positions?.get("Alex Rivera")).toBeDefined();
  expect(positions).toEqual(at);
});

/**
 * GEXF counts upwards and the canvas downwards. The elements are found by their
 * local name because every writer binds the viz prefix to its own address: the
 * three here are networkx, Gephi 0.9 and Gephi 0.10.
 */
test.each([
  ["http://www.gexf.net/1.2draft", '<viz:position x="1.5" y="100.25" z="0.0" />'],
  ["http://www.gexf.net/1.3", '<viz:position x="1.5" y="100.25" z="0.0"></viz:position>'],
  ["http://gexf.net/1.3", '<viz:position x="1.5" y="100.25"/>'],
])("a GEXF layout from %s opens the right way up", (namespace, position) => {
  const { positions } = parseGexf(
    `<gexf xmlns="${namespace}" xmlns:viz="${namespace}/viz"><graph><nodes>
      <node id="a" label="Top">${position}</node>
      <node id="b" label="Bottom"><viz:position x="0" y="0" z="0"/></node>
    </nodes><edges/></graph></gexf>`,
    "x",
  );
  expect([...(positions ?? [])]).toEqual([
    ["Top", { x: 1.5, y: -100.25 }],
    ["Bottom", { x: 0, y: 0 }],
  ]);
});

test("GEXF gives no position to a node that has none", () => {
  const graph = applyStyle(buildBaseGraph(doc), doc, style);
  const at = new Map([[graph.nodes[0].id, { x: 3, y: 4 }]]);
  const text = writeGexf({
    doc,
    graph,
    positions: at,
    style,
    colors: groupColorMap(graph.groups),
  });
  const { positions } = parseGexf(text, "x");
  expect(positions).toEqual(at);
});

test("GEXF numeric attributes come back as numbers, not strings", () => {
  const graph = styled(doc);
  const text = writeGexf({ doc, graph, style, colors: groupColorMap(graph.groups) });
  const { doc: back } = parseGexf(text, "round-trip");
  const column = back.edges.columns.find((c: Column) => c.name === "Meetings per month");
  expect(column?.type).toBe("number");
  expect(typeof back.edges.rows[0]["Meetings per month"]).toBe("number");
});

test("GraphML survives a round trip", () => {
  const text = writeGraphml(doc);
  const { doc: back } = parseGraphml(text, "round-trip");
  expect(summarize(back)).toEqual(summarize(doc));
  expect(back.edges.rows[0].Department).toBe(doc.edges.rows[0].Department);
  expect(back.edges.columns.find((c: Column) => c.name === "Years together")?.type).toBe("number");
});

test("DOT survives a round trip, positions and all", () => {
  const graph = styled(doc);
  const at = placed(graph);
  const text = writeDot({
    doc,
    graph,
    positions: at,
    style,
    colors: groupColorMap(graph.groups),
  });
  const { doc: back, positions } = parseDot(text, "round-trip");

  expect(text.startsWith("digraph ")).toBe(true);
  expect(summarize(back)).toEqual(summarize(doc));

  const original = doc.edges.rows[0];
  const roundTripped = back.edges.rows.find(
    (r: Row) =>
      r.Source === original[doc.mapping.source] && r.Target === original[doc.mapping.target],
  );
  expect(roundTripped?.Department).toBe(original.Department);
  expect(roundTripped?.["Meetings per month"]).toBe(original["Meetings per month"]);

  const alex = at.get("Alex Rivera");
  expect(positions?.get("Alex Rivera")?.x).toBeCloseTo(alex?.x ?? 0, 1);
  expect(positions?.get("Alex Rivera")?.y).toBeCloseTo(alex?.y ?? 0, 1);
});

/**
 * `pos` defaults to the origin, and every node pinned to the origin is one
 * pile, so a graph that has not been laid out has to leave both the pins and
 * the engine that honours them out and let Graphviz place it.
 */
test("DOT leaves out the pins when the graph has no positions", () => {
  const graph = applyStyle(buildBaseGraph(doc), doc, style);
  const text = writeDot({ doc, graph, style, colors: groupColorMap(graph.groups) });
  expect(text).not.toContain("pos=");
  expect(text).not.toContain("neato");
  expect(parseDot(text, "x").positions).toBeUndefined();
});

/**
 * Everything the language does that two tables cannot hold: defaults standing
 * in front of the rows they apply to, a chain that is really its pairs, an
 * endpoint that is really a set of them, a cluster, a port, and the three
 * kinds of comment.
 */
const DOT_SOURCE = `
/* A team, drawn. */
digraph teams {
  node [type="person"];
  edge [via="email"];
  a [label="Alex", pos="10,20!"];
  b;
  a -> b -> c [weight=2];   // the chain is its pairs
  subgraph cluster_ops {
    label = "Operations";
    d; e;
  }
  { d e } -> f;
  a:port:se -> f;
# a line the preprocessor left behind
  g;
}
`;

test("DOT flattens what the two tables cannot hold", () => {
  const { doc: back, positions, style: stated } = parseDot(DOT_SOURCE, "teams.dot");

  expect(back.nodes.rows.map((r: Row) => r.Id)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
  expect(back.edges.rows.map((r: Row) => `${r.Source}->${r.Target}`)).toEqual([
    "a->b",
    "b->c",
    "d->f",
    "e->f",
    "a->f",
  ]);
  // The id a DOT file writes is a name already, so it stays the id and the
  // label becomes what the nodes are called on screen.
  expect(stated).toEqual({ nodeLabel: "column:label" });
  expect(back.nodes.rows[0].label).toBe("Alex");

  // A default block reaches every row declared after it.
  expect(back.nodes.rows.every((r: Row) => r.type === "person")).toBe(true);
  expect(back.edges.rows.every((r: Row) => r.via === "email")).toBe(true);
  // One attribute list at the end of a chain applies to every pair in it.
  expect(back.edges.rows.slice(0, 2).map((r: Row) => r.weight)).toEqual([2, 2]);
  expect(back.edges.columns.find((c: Column) => c.name === "weight")?.type).toBe("number");

  // A cluster is a grouping rather than a shared setting, so it lands as one.
  const cluster = (id: string) => back.nodes.rows.find((r: Row) => r.Id === id)?.Cluster;
  expect([cluster("d"), cluster("e"), cluster("a")]).toEqual(["Operations", "Operations", null]);

  // `pos` is geometry, not data: it becomes a position and not a column.
  expect(positions?.get("a")).toEqual({ x: 10, y: -20 });
  expect(back.nodes.columns.map((c: Column) => c.name)).not.toContain("pos");
});

test("a DOT graph is undirected and a digraph is not", () => {
  const { doc: back, style: stated } = parseDot("strict graph { a -- b -- c }", "x");
  expect(stated).toBeUndefined();
  expect(back.undirected).toBe(true);
  expect(back.edges.rows).toHaveLength(2);
  expect(parseDot("digraph { a -> b }", "x").doc.undirected).toBeUndefined();
});

test("DOT names survive quoting, escapes, joining and HTML", () => {
  const { doc: back } = parseDot(
    'digraph { "a \\"quoted\\" name" -> "one " + "long name"; c [label=<<b>Bold</b> &amp; plain>]; }',
    "x",
  );
  const ids = back.nodes.rows.map((r: Row) => r.Id);
  expect(ids).toEqual(['a "quoted" name', "one long name", "c"]);
  // Markup has nowhere to go in a table, so an HTML label arrives as its text.
  expect(back.nodes.rows[2].label).toBe("Bold & plain");
});

/**
 * A record's label is its field layout rather than its name, which is why the
 * ids here are left alone: promoting labels to ids the way the GEXF and
 * GraphML readers do would name every node after a pile of pipes and braces.
 */
test("DOT keeps the ids a record label would have replaced", () => {
  const { doc: back } = parseDot(
    'digraph structs { node [shape=record]; s1 [label="<f0> left|<f1> right"]; ' +
      's2 [label="<f0> one|<f1> two"]; s1:f1 -> s2:f0; }',
    "x",
  );
  expect(back.nodes.rows.map((r: Row) => r.Id)).toEqual(["s1", "s2"]);
  expect(back.edges.rows).toEqual([{ Source: "s1", Target: "s2" }]);
});

/**
 * DOT arrives from a dropped file, a gist and a shared link alike, so a
 * truncated or nonsense one has to reach a sentence the reader can act on
 * rather than a missing property, and it has to get there at all: a parser
 * that stops consuming tokens without stopping is a hung tab.
 */
test("malformed DOT says so instead of spinning or throwing at random", () => {
  const bad = [
    "",
    "digraph",
    "digraph {",
    "digraph { a -> ",
    "digraph { a [",
    "digraph { a [x=",
    "digraph { , }",
    'digraph { "unclosed }',
    "digraph { <unclosed }",
    "graph { subgraph cluster_a { b }",
    "not a graph at all",
  ];
  for (const text of bad) {
    expect(() => parseDot(text, "x"), text).toThrow(/^That DOT file/);
  }
});

test("a workspace round trip restores the whole session", () => {
  const graph = styled(doc);
  const text = writeWorkspace({
    doc,
    graph,
    positions: placed(graph),
    style: { ...DEFAULT_STYLE, nodeColor: "metric:degree" },
    chain: [
      {
        id: "a",
        enabled: true,
        kind: "degree",
        mode: "all",
        min: 2,
        max: null,
      },
    ],
    layout: "forceatlas2",
    layoutParams: { scaling: 450, linLog: true },
    showIsolated: true,
    preventOverlap: true,
    pinned: ["a"],
  });
  const { workspace, positions } = parseWorkspace(text, "fallback name");

  expect(workspace.style.nodeColor).toBe("metric:degree");
  expect(workspace.chain).toHaveLength(1);
  expect(workspace.layout).toBe("forceatlas2");
  expect(workspace.layoutParams.scaling).toBe(450);
  expect(workspace.preventOverlap).toBe(true);
  expect(workspace.pinned).toEqual(["a"]);
  expect(summarize(workspace.doc)).toEqual(summarize(doc));
  expect(positions?.size).toBe(graph.nodes.length);

  // Old files have room for scripts, which nothing ever used.
  const old = JSON.stringify({ ...JSON.parse(text), scripts: { Halve: "return 0.5" } });
  expect(parseWorkspace(old, "fallback name")).toEqual(parseWorkspace(text, "fallback name"));
});

test("the geographic layout and its columns survive the workspace round trip", () => {
  const text = writeWorkspace({
    doc,
    graph: null,
    style: DEFAULT_STYLE,
    chain: [],
    layout: "geo",
    layoutParams: { latColumn: "Lat", lonColumn: "Lon" },
    showIsolated: false,
    preventOverlap: false,
  });
  const { workspace } = parseWorkspace(text, "x");
  expect(workspace.layout).toBe("geo");
  expect(workspace.layoutParams).toEqual({ latColumn: "Lat", lonColumn: "Lon" });
});

test("style curves and the width's merge round-trip when valid and are dropped when not", () => {
  const written = JSON.parse(
    writeWorkspace({
      doc,
      graph: null,
      style: {
        ...DEFAULT_STYLE,
        nodeSizeCurve: "log",
        edgeWidthCurve: "linear",
        edgeWidthMerge: "sum",
      },
      chain: [],
      layout: "force",
      layoutParams: {},
      showIsolated: false,
      preventOverlap: false,
    }),
  );
  const { workspace } = parseWorkspace(JSON.stringify(written), "x");
  expect(workspace.style.nodeSizeCurve).toBe("log");
  expect(workspace.style.edgeWidthCurve).toBe("linear");
  expect(workspace.style.nodeColorCurve).toBeUndefined();
  expect(workspace.style.edgeWidthMerge).toBe("sum");

  written.style.nodeSizeCurve = "cubic"; // not a curve the app knows
  written.style.edgeWidthMerge = "median";
  const cleaned = parseWorkspace(JSON.stringify(written), "x").workspace.style;
  expect(cleaned.nodeSizeCurve).toBeUndefined();
  expect("edgeWidthMerge" in cleaned).toBe(false);
  expect(cleaned.edgeWidthCurve).toBe("linear");
});

test("type blocks keep their shape-checked parts and drop the junk", () => {
  const written = JSON.parse(
    writeWorkspace({
      doc,
      graph: null,
      style: {
        ...DEFAULT_STYLE,
        typeStyles: {
          column: "Kind",
          styles: { A: { color: "#112233", size: 5, labelColumn: "Alias", attrs: ["x"] } },
        },
        edgeTypeStyles: {
          column: "Tie",
          styles: { strong: { color: "#445566", width: 3, attrs: ["w"] } },
        },
      },
      chain: [],
      layout: "force",
      layoutParams: {},
      showIsolated: false,
      preventOverlap: false,
    }),
  );
  written.style.typeStyles.styles.A.color = "orange"; // not #rrggbb
  written.style.edgeTypeStyles.styles.strong.width = "fat"; // not a number

  const { workspace } = parseWorkspace(JSON.stringify(written), "x");
  expect(workspace.style.typeStyles).toEqual({
    column: "Kind",
    styles: { A: { size: 5, labelColumn: "Alias", attrs: ["x"] } },
  });
  expect(workspace.style.edgeTypeStyles).toEqual({
    column: "Tie",
    styles: { strong: { color: "#445566", attrs: ["w"] } },
  });

  // A block with a column and no overrides yet is a choice worth keeping.
  written.style.typeStyles = { column: "Kind", styles: {} };
  delete written.style.edgeTypeStyles;
  const kept = parseWorkspace(JSON.stringify(written), "x").workspace.style;
  expect(kept.typeStyles).toEqual({ column: "Kind", styles: {} });
  expect(kept.edgeTypeStyles).toBeUndefined();
});

test("a role the app does not know is dropped rather than trusted", () => {
  const damaged = JSON.parse(
    writeWorkspace({
      doc,
      graph: null,
      style: DEFAULT_STYLE,
      chain: [],
      layout: "force",
      layoutParams: {},
      showIsolated: false,
      preventOverlap: false,
    }),
  );
  damaged.doc.edges.columns[0].role = "sneaky";
  damaged.doc.nodes.columns[0].role = "color";
  const parsed = parseWorkspace(JSON.stringify(damaged), "x");
  expect(parsed.doc.edges.columns[0].role).toBeUndefined();
  expect(parsed.doc.nodes.columns[0].role).toBe("color");
});

test("a workspace from a newer version is refused rather than half-read", () => {
  const text = JSON.stringify({ format: "network-graph-viewer", version: 99, doc });
  expect(() => parseWorkspace(text, "x")).toThrow(/newer version/);
});

test("non-workspace JSON is rejected with a useful message", () => {
  expect(() => parseWorkspace('{"nodes":[]}', "x")).toThrow(/not a Network Graph Viewer/);
});

/**
 * A workspace can arrive from a `#data=` link, which is to say from anyone. The
 * document goes onto the render path, where a missing table throws out of a
 * `useMemo` and takes the whole app down with it, so every one of these has to
 * be refused here rather than repaired downstream.
 */
describe("a damaged workspace is refused at the door", () => {
  const wrap = (docPatch: unknown) =>
    JSON.stringify({ format: "network-graph-viewer", version: 1, doc: docPatch });

  const good = {
    name: "g",
    edges: {
      name: "E",
      columns: [
        { name: "a", type: "text" },
        { name: "b", type: "text" },
      ],
      rows: [{ a: "1", b: "2" }],
    },
    nodes: { name: "N", columns: [{ name: "Id", type: "text" }], rows: [{ Id: "1" }] },
    nodeIdColumn: "Id",
    mapping: { source: "a", target: "b", attrs: [] },
    nodesDeclared: true,
  };

  test.each([
    ["no tables at all", { name: "x" }],
    ["no edge table", { ...good, edges: undefined }],
    ["no node table", { ...good, nodes: undefined }],
    ["no mapping", { ...good, mapping: undefined }],
    ["a mapping naming no columns", { ...good, mapping: { attrs: [] } }],
    ["a node id column that is not a name", { ...good, nodeIdColumn: 7 }],
    ["a table whose rows are not rows", { ...good, edges: { ...good.edges, rows: [null] } }],
    ["a table with no columns array", { ...good, edges: { name: "E", rows: [] } }],
  ])("%s", (_label, damaged) => {
    expect(() => parseWorkspace(wrap(damaged), "x")).toThrow(/damaged/);
  });

  test("a good document still opens", () => {
    expect(() => parseWorkspace(wrap(good), "x")).not.toThrow();
  });

  test("it is directed unless it says in so many words that it is not", () => {
    const opened = (undirected: unknown) => parseWorkspace(wrap({ ...good, undirected }), "x").doc;
    expect(opened(true).undirected).toBe(true);
    for (const junk of [undefined, false, null, "true", 1, {}]) {
      expect(opened(junk)).not.toHaveProperty("undirected");
    }
  });
});

/**
 * Everything outside the document is a view of it, so a value the app does not
 * recognise is dropped and the graph still opens. Each of these would otherwise
 * reach code that assumes it is the shape it claims to be.
 */
test("unrecognised chain steps, layouts, styles and positions are dropped, not obeyed", () => {
  const text = JSON.stringify({
    format: "network-graph-viewer",
    version: 1,
    doc,
    chain: [
      { id: "a", enabled: true, kind: "not-a-filter" },
      { id: "b", enabled: true, kind: "degree" }, // right kind, missing its fields
      { id: "c", enabled: true, kind: "kcore", k: 2 }, // the only real one
    ],
    layout: "definitely-not-a-layout",
    layoutParams: "not an object",
    style: { nodeColor: 42, spacing: "wide", arrows: "yes" },
    positions: { a: { x: 1, y: 2 }, b: { x: "no", y: 2 }, c: null },
  });
  const { workspace, positions } = parseWorkspace(text, "x");

  expect(workspace.chain.map((s) => s.id)).toEqual(["c"]);
  expect(workspace.layout).toBe("force");
  expect(workspace.layoutParams).toEqual({});
  // A token the app calls startsWith on has to be a string or nothing draws.
  expect(workspace.style.nodeColor).toBe(DEFAULT_STYLE.nodeColor);
  expect(workspace.style.spacing).toBe(DEFAULT_STYLE.spacing);
  expect(workspace.style.arrows).toBe(DEFAULT_STYLE.arrows);
  expect([...(positions ?? [])]).toEqual([["a", { x: 1, y: 2 }]]);
});

test("formats are detected from the name or, failing that, the content", () => {
  expect(detectFormat("x.gexf", "")).toBe("gexf");
  expect(detectFormat("x.graphml", "")).toBe("graphml");
  expect(detectFormat("x.dot", "")).toBe("dot");
  expect(detectFormat("x.gv", "")).toBe("dot");
  expect(detectFormat("x.ngv.json", "")).toBe("workspace");
  expect(detectFormat("mystery", '<?xml version="1.0"?><gexf version="1.3">')).toBe("gexf");
  expect(detectFormat("mystery", '<graphml xmlns="x">')).toBe("graphml");
  expect(detectFormat("mystery", '{"format":"network-graph-viewer"}')).toBe("workspace");
  expect(detectFormat("mystery", "// a graph\nstrict digraph G {\n  a -> b\n}")).toBe("dot");
  expect(detectFormat("mystery", "a,b\n1,2")).toBe("delimited");
  // A header that opens with the word is still a spreadsheet, not a drawing.
  expect(detectFormat("mystery", "graph,nodes\n1,2")).toBe("delimited");
});

/** The same graph in each format: Ann and Bob, and an edge from Bob to a node 9 nobody described. */
const DANGLING: [string, string][] = [
  [
    "a.gexf",
    `<gexf xmlns="http://gexf.net/1.3"><graph defaultedgetype="directed">
      <nodes><node id="1" label="Ann"/><node id="2" label="Bob"/></nodes>
      <edges><edge source="1" target="2"/><edge source="2" target="9"/></edges></graph></gexf>`,
  ],
  [
    "a.graphml",
    `<graphml xmlns="http://graphml.graphdrawing.org/xmlns">
      <key id="d" for="node" attr.name="label" attr.type="string"/>
      <graph edgedefault="directed"><node id="1"><data key="d">Ann</data></node>
      <node id="2"><data key="d">Bob</data></node>
      <edge source="1" target="2"/><edge source="2" target="9"/></graph></graphml>`,
  ],
  [
    "a.gml",
    `graph [ directed 1 node [ id 1 label "Ann" ] node [ id 2 label "Bob" ]
      edge [ source 1 target 2 ] edge [ source 2 target 9 ] ]`,
  ],
  ["a.net", `*Vertices 2\n1 "Ann"\n2 "Bob"\n*Arcs\n1 2\n2 9\n`],
  ["a.dot", `digraph { 1 [label=Ann]; 2 [label=Bob]; 1 -> 2; 2 -> 9 }`],
];

test.each(DANGLING)(
  "%s: an edge to a node the file never described is kept",
  async (name, text) => {
    const { doc, style, notice } = await parseText(text, name);
    // The numbers stay the ids, since among names a 9 could be taken for one.
    expect(summarize(doc)).toEqual({ nodes: ["1", "2", "9"], links: ["1->2", "2->9"] });
    const label = style?.nodeLabel?.replace("column:", "") ?? "";
    expect(doc.nodes.rows.map((row) => row[label])).toEqual(["Ann", "Bob", null]);
    expect(notice).toBeUndefined();
  },
);

test.each([
  [
    "a.gexf",
    (graph: string) => `<gexf>${graph}</gexf>`,
    "<graph><nodes><node id='a'/></nodes></graph>",
  ],
  ["a.graphml", (graph: string) => `<graphml>${graph}</graphml>`, "<graph><node id='a'/></graph>"],
  ["a.gml", (graph: string) => graph, `graph [ node [ id 0 label "a" ] ]\n`],
  [
    "a.net",
    (graph: string) => graph,
    `*Network n\n*Vertices 1\n1 "a"\n*Partition p\n*Vertices 1\n1\n`,
  ],
  ["a.dot", (graph: string) => graph, "digraph { a }\n"],
])("%s: a file with several graphs says that only the first is open", async (name, file, graph) => {
  const open = async (count: number) => parseText(file(graph.repeat(count)), name);
  expect((await open(1)).notice).toBeUndefined();
  const { doc, notice } = await open(3);
  expect(doc.nodes.rows).toHaveLength(1);
  expect(notice).toBe("This file holds 3 graphs, and only the first of them was opened.");
});

/** Two nodes with a colour and a picture, and an edge between them with a colour. */
const COLOURED: [string, string][] = [
  [
    "a.gexf",
    `<gexf><graph><attributes class="node"><attribute id="0" title="fill" type="string"/>
        <attribute id="1" title="photo" type="string"/><attribute id="2" title="size" type="double"/></attributes>
      <attributes class="edge"><attribute id="0" title="line" type="string"/></attributes>
      <nodes><node id="a"><attvalues><attvalue for="0" value="#ff0000"/><attvalue for="1" value="https://x.org/a.png"/><attvalue for="2" value="4"/></attvalues></node>
      <node id="b"><attvalues><attvalue for="0" value="teal"/><attvalue for="1" value="https://x.org/b.png"/><attvalue for="2" value="5"/></attvalues></node></nodes>
      <edges><edge source="a" target="b"><attvalues><attvalue for="0" value="red"/></attvalues></edge>
      <edge source="b" target="a"><attvalues><attvalue for="0" value="blue"/></attvalues></edge></edges></graph></gexf>`,
  ],
  [
    "a.graphml",
    `<graphml><key id="f" for="node" attr.name="fill"/><key id="p" for="node" attr.name="photo"/>
      <key id="s" for="node" attr.name="size" attr.type="int"/><key id="l" for="edge" attr.name="line"/>
      <graph><node id="a"><data key="f">#ff0000</data><data key="p">https://x.org/a.png</data><data key="s">4</data></node>
      <node id="b"><data key="f">teal</data><data key="p">https://x.org/b.png</data><data key="s">5</data></node>
      <edge source="a" target="b"><data key="l">red</data></edge>
      <edge source="b" target="a"><data key="l">blue</data></edge></graph></graphml>`,
  ],
  [
    "a.gml",
    `graph [ node [ id 1 fill "#ff0000" photo "https://x.org/a.png" size 4 ]
      node [ id 2 fill "teal" photo "https://x.org/b.png" size 5 ]
      edge [ source 1 target 2 line "red" ] edge [ source 2 target 1 line "blue" ] ]`,
  ],
  [
    "a.net",
    `*Vertices 2\n1 a fill "#ff0000" photo "https://x.org/a.png" size 4
      2 b fill teal photo "https://x.org/b.png" size 5\n*Arcs\n1 2 1 line red\n2 1 1 line blue\n`,
  ],
  [
    "a.dot",
    `digraph { a [fill="#ff0000", photo="https://x.org/a.png", size=4]
      b [fill=teal, photo="https://x.org/b.png", size=5] a -> b [line=red] b -> a [line=blue] }`,
  ],
];

test.each(COLOURED)(
  "%s: colours and pictures are recognised for what they are",
  async (name, text) => {
    const { doc } = await parseText(text, name);
    const named = (columns: Column[], names: string[]) =>
      columns.filter((c) => names.includes(c.name));
    expect(named(doc.nodes.columns, ["fill", "photo", "size"])).toEqual([
      { name: "fill", type: "text", role: "color" },
      { name: "photo", type: "text", role: "image" },
      { name: "size", type: "number" },
    ]);
    expect(named(doc.edges.columns, ["line"])).toEqual([
      { name: "line", type: "text", role: "color" },
    ]);
  },
);

test("a graph inside a node is part of the graph around it", async () => {
  const { doc, notice } = await parseText(
    `<graphml><graph edgedefault="directed"><node id="a"><graph><node id="b"/></graph></node>
      <edge source="a" target="b"/></graph></graphml>`,
    "a.graphml",
  );
  expect(summarize(doc)).toEqual({ nodes: ["a", "b"], links: ["a->b"] });
  expect(notice).toBeUndefined();
});

test("an edge with an end left out altogether is not one", async () => {
  const { doc } = await parseText(
    `<graphml><graph><node id="a"/><edge source="a"/></graph></graphml>`,
    "a.graphml",
  );
  expect(summarize(doc)).toEqual({ nodes: ["a"], links: [] });
});

test("gist ids are recovered from every URL shape GitHub hands out", () => {
  const id = "aa11bb22cc33dd44ee55ff66aa77bb88";
  expect(extractGistId(id)).toBe(id);
  expect(extractGistId(`https://gist.github.com/someone/${id}`)).toBe(id);
  expect(extractGistId(`https://gist.github.com/${id}`)).toBe(id);
  expect(extractGistId(`https://api.github.com/gists/${id}`)).toBe(id);
  expect(extractGistId(`https://gist.githubusercontent.com/someone/${id}/raw/x/data.csv`)).toBe(id);
  expect(extractGistId(`https://gist.github.com/someone/${id}#file-data-csv`)).toBe(id);
  expect(extractGistId("https://example.com/not-a-gist")).toBeNull();
  expect(extractGistId("nonsense")).toBeNull();
});

test("a file fragment picks a file out of a multi-file gist", () => {
  expect(extractGistFileHint("https://gist.github.com/a/b#file-my-data-csv")).toBe("my-data-csv");
  expect(extractGistFileHint("https://gist.github.com/a/b")).toBeNull();
  expect(matchesFileHint("my data.csv", "my-data-csv")).toBe(true);
  expect(matchesFileHint("other.csv", "my-data-csv")).toBe(false);
  // GitHub leaves an underscore as it is.
  expect(matchesFileHint("edge_list.csv", "edge_list-csv")).toBe(true);
});

test("CSV quotes anything that would otherwise break a row", () => {
  const csv = toCsv(
    ["a", "b"],
    [
      { a: 'say "hi"', b: "x,y" },
      { a: "line\nbreak", b: null },
    ],
  );
  expect(csv).toBe('a,b\n"say ""hi""","x,y"\n"line\nbreak",');
});

test("CSV quotes a carriage return, which ends a row as well as a newline does", () => {
  const csv = toCsv(["a", "b"], [{ a: "one\rtwo", b: "x" }]);
  expect(csv).toBe('a,b\n"one\rtwo",x');
});

/** Characters XML 1.0 has no way to write, even escaped, beside some that it does. */
test("XML exports leave out the characters no XML file may hold", () => {
  const awkward: GraphDoc = {
    name: "bell\u0007",
    nodes: {
      name: "Nodes",
      columns: [
        { name: "Id", type: "text" },
        { name: "no\u0000te", type: "text" },
      ],
      rows: [
        { Id: "a\u000b" },
        { Id: "b", "no\u0000te": "tab\tnew\nline \u001f\ud800\ufffe\u{1f600} é" },
      ],
    },
    edges: {
      name: "Edges",
      columns: [
        { name: "Source", type: "text" },
        { name: "Target", type: "text" },
      ],
      rows: [{ Source: "a\u000b", Target: "b" }],
    },
    nodeIdColumn: "Id",
    mapping: { source: "Source", target: "Target", attrs: [] },
    nodesDeclared: true,
  };
  const graph = styled(awkward);
  const texts = [
    parseGexf(writeGexf({ doc: awkward, graph, style: DEFAULT_STYLE, colors: new Map() }), "x"),
    parseGraphml(writeGraphml(awkward), "x"),
  ];
  for (const { doc: back } of texts) {
    expect(back.nodes.rows).toEqual([
      { Id: "a", note: null },
      { Id: "b", note: "tab\tnew\nline \u{1f600} é" },
    ]);
    expect(back.edges.rows).toEqual([{ Source: "a", Target: "b" }]);
  }
});

test("GEXF writes the edge weight once, however often it is saved", () => {
  let current = doc;
  for (let trip = 0; trip < 3; trip++) {
    const text = writeGexf({
      doc: current,
      graph: styled(current),
      style: { ...DEFAULT_STYLE, edgeWidth: "column:Meetings per month" },
      colors: new Map(),
    });
    // Gephi reads the weight from the attribute it knows.
    expect(text).toMatch(/<edge [^>]*weight="\d+"/);
    current = parseGexf(text, "trip").doc;
    expect(current.edges.columns.slice(2)).toEqual(doc.edges.columns.slice(2));
  }
});

/**
 * A cell can have arrived from a spreadsheet somebody else wrote or from a
 * shared link anyone can write, and this file is going straight back into a
 * spreadsheet. Quoting keeps the row parseable; it does nothing about the row
 * being executed.
 */
test("CSV defuses cells a spreadsheet would run as a formula", () => {
  const csv = toCsv(
    ["a"],
    [
      { a: '=HYPERLINK("http://evil.example","click")' },
      { a: "+1+1" },
      { a: "-2+3" },
      { a: "@SUM(A1:A9)" },
      { a: "\t=1+1" },
    ],
  );
  const cells = csv.split("\n").slice(1);
  expect(cells.every((c) => /^'|^"'/.test(c))).toBe(true);
  expect(cells[0]).toContain("'=HYPERLINK");
});

test("CSV leaves plain numbers alone, sign and all", () => {
  const csv = toCsv(["a"], [{ a: -5 }, { a: "-5" }, { a: 12.5 }, { a: "+3" }, { a: "1e6" }]);
  expect(csv).toBe("a\n-5\n-5\n12.5\n+3\n1e6");
});

test("the compute recipe rides the workspace, unknown metric ids dropped", () => {
  const written = JSON.parse(
    writeWorkspace({
      doc,
      graph: null,
      style: DEFAULT_STYLE,
      chain: [],
      layout: "force",
      layoutParams: {},
      showIsolated: false,
      preventOverlap: false,
      computed: [
        { metrics: ["degree", "louvain"], options: { weightColumn: null, resolution: 1.4 } },
      ],
    }),
  );
  const { workspace } = parseWorkspace(JSON.stringify(written), "x");
  expect(workspace.computed).toEqual([
    { metrics: ["degree", "louvain"], options: { weightColumn: null, resolution: 1.4 } },
  ]);

  written.computed[0].metrics.push("astrology");
  written.computed.push({ metrics: ["astrology"], options: {} });
  const cleaned = parseWorkspace(JSON.stringify(written), "x").workspace;
  expect(cleaned.computed).toHaveLength(1);
  expect(cleaned.computed?.[0]).toMatchObject({ metrics: ["degree", "louvain"] });

  // The names its columns were given come too, if they are names of its own.
  written.computed[0].renamed = {
    Degree: "Ties",
    "In-degree": null,
    "Out-degree": 4,
    PageRank: "P",
  };
  const named = parseWorkspace(JSON.stringify(written), "x").workspace;
  expect(named.computed?.[0].renamed).toEqual({ Degree: "Ties", "In-degree": null });
});

test("the edits overlay rides the workspace and validates on the way back", () => {
  const dirty = compoundKey("nodes", "Alex Rivera", "Department");
  const written = JSON.parse(
    writeWorkspace({
      doc,
      graph: null,
      style: DEFAULT_STYLE,
      chain: [],
      layout: "force",
      layoutParams: {},
      showIsolated: false,
      preventOverlap: false,
      edits: {
        ...EMPTY_OVERLAY,
        dirtyCells: new Set([dirty]),
        idRenames: [{ from: "Old", to: "New" }],
        columnOps: [{ op: "add", table: "nodes", name: "Notes", type: "text" }],
      },
    }),
  );
  const { workspace } = parseWorkspace(JSON.stringify(written), "x");
  expect(workspace.edits?.dirtyCells).toEqual([dirty]);
  expect(workspace.edits?.idRenames).toEqual([{ from: "Old", to: "New" }]);

  written.edits.columnOps.push({ op: "detonate", table: "nodes" });
  const cleaned = parseWorkspace(JSON.stringify(written), "x").workspace;
  expect(cleaned.edits?.columnOps).toEqual([
    { op: "add", table: "nodes", name: "Notes", type: "text" },
  ]);
  expect(cleaned.edits?.dirtyCells).toEqual([dirty]);

  // A workspace that isn't told of its edits carries no block at all.
  const plain = JSON.parse(
    writeWorkspace({
      doc,
      graph: null,
      style: DEFAULT_STYLE,
      chain: [],
      layout: "force",
      layoutParams: {},
      showIsolated: false,
      preventOverlap: false,
    }),
  );
  expect(plain.edits).toBeUndefined();
  expect(plain.computed).toBeUndefined();

  // One that has none can say so, which is not the same.
  const none = JSON.parse(JSON.stringify({ ...plain, edits: { dirtyCells: [] } }));
  const parsed = (from: unknown) => parseWorkspace(JSON.stringify(from), "x").workspace;
  expect(parsed(none).edits).toBeNull();
  expect(parsed(plain)).not.toHaveProperty("edits");
});

test("a timewindow step survives the workspace round trip", () => {
  const text = writeWorkspace({
    doc,
    graph: null,
    style: DEFAULT_STYLE,
    chain: [
      {
        id: "t1",
        enabled: true,
        kind: "timewindow",
        table: "edges",
        column: "When",
        min: 100,
        max: null,
      },
    ],
    layout: "force",
    layoutParams: {},
    showIsolated: false,
    preventOverlap: false,
  });
  const { workspace } = parseWorkspace(text, "x");
  expect(workspace.chain).toHaveLength(1);
  expect(workspace.chain[0]).toMatchObject({ kind: "timewindow", column: "When", min: 100 });
});

describe("a time window saved by a version that read dates by the reader's own clock", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  /** The bounds a window over these dates reopens with. */
  const reopened = (dates: CellValue[], min: number | null, max: number | null, marked = false) => {
    const edges = dates.map((At, i) => ({ Source: `n${i}`, Target: `n${i + 1}`, At }));
    const text = writeWorkspace({
      doc: buildDoc("Dated", {
        name: "Edges",
        columns: [
          { name: "Source", type: "text" },
          { name: "Target", type: "text" },
          { name: "At", type: typeof dates[0] === "number" ? "number" : "text" },
        ],
        rows: edges,
      }),
      graph: null,
      style: DEFAULT_STYLE,
      chain: [
        { id: "t1", enabled: true, kind: "timewindow", table: "edges", column: "At", min, max },
      ],
      layout: "force",
      layoutParams: {},
      showIsolated: false,
      preventOverlap: false,
    });
    const { times: _mark, ...saved } = JSON.parse(text);
    const { workspace } = parseWorkspace(marked ? text : JSON.stringify(saved), "x");
    return workspace.chain[0] as { min: number | null; max: number | null };
  };

  test.each([
    ["Australia/Brisbane", 10, 10],
    ["America/New_York", -5, -4],
    ["UTC", 0, 0],
  ])("still keeps the same rows in %s", (tz, winter, summer) => {
    process.env.TZ = tz;
    const dates = ["2024-01-15 10:00", "2024-01-15 18:00", "7/16/2024", "2024-07-16T10:00:00"];
    const { min, max } = reopened(
      dates,
      Date.UTC(2024, 0, 15, 18 - winter),
      Date.UTC(2024, 6, 16, 0 - summer),
    );
    expect(min).toBe(asTime(dates[1]));
    expect(max).toBe(asTime(dates[2]));
    expect(reopened(dates, null, null)).toMatchObject({ min: null, max: null });
  });

  test.each([
    ["days, which were always read as UTC", ["2024-01-15", "2024-01-16"]],
    ["dates that say their zone", ["2024-01-15T10:00:00Z", "Jan 16 2024 10:00 GMT"]],
    ["numbers", [1705276800000, 1705363200000]],
  ])("is left alone over %s", (_, dates) => {
    process.env.TZ = "Australia/Brisbane";
    expect(reopened(dates, 1705276800000, 1705363200000)).toMatchObject({
      min: 1705276800000,
      max: 1705363200000,
    });
  });

  test("is left alone in a workspace saved since", () => {
    process.env.TZ = "Australia/Brisbane";
    expect(reopened(["2024-01-15 10:00"], 1705276800000, null, true)).toMatchObject({
      min: 1705276800000,
      max: null,
    });
  });
});

test("a saved source is validated the way every other workspace field is", () => {
  const good = {
    ref: { kind: "file", name: "big.parquet", size: 12345 },
    selection: {
      table: "big",
      source: "src",
      target: "dst",
      seeds: ["a"],
      depth: 2,
      direction: "any",
      edgeLimit: 1000,
    },
  };
  expect(validSource(good)?.ref).toEqual({ kind: "file", name: "big.parquet", size: 12345 });
  expect(validSource(good)?.selection.seeds).toEqual(["a"]);

  // Shapes that are not quite right are dropped rather than repaired.
  expect(validSource(undefined)).toBeUndefined();
  expect(validSource({ ref: { kind: "elsewhere" }, selection: good.selection })).toBeUndefined();
  expect(validSource({ ...good, selection: { ...good.selection, seeds: [7] } })).toBeUndefined();
  expect(
    validSource({ ...good, selection: { ...good.selection, direction: "sideways" } }),
  ).toBeUndefined();

  // A url source is http(s) only, and never one carrying credentials: a
  // workspace arrives from a link anyone can write.
  const url = (u: string) =>
    validSource({ ref: { kind: "url", url: u }, selection: good.selection });
  expect(url("https://example.com/g.parquet")?.ref).toEqual({
    kind: "url",
    url: "https://example.com/g.parquet",
  });
  // A signed link is a credential too, and older releases saved them whole.
  expect(url("https://example.com/g.parquet?X-Amz-Signature=abc&x=1#part")?.ref).toEqual({
    kind: "url",
    url: "https://example.com/g.parquet",
  });
  expect(url("javascript:alert(1)")).toBeUndefined();
  expect(url("file:///etc/passwd")).toBeUndefined();
  expect(url("https://user:secret@example.com/g.parquet")).toBeUndefined();

  // Numbers are clamped rather than trusted.
  const wild = validSource({
    ...good,
    selection: { ...good.selection, depth: 9999, edgeLimit: 1e12 },
  });
  expect(wild?.selection.depth).toBe(6);
  expect(wild?.selection.edgeLimit).toBe(200_000);
});

describe("how a computed column was made", () => {
  const code = "// <b>& more</b>\nreturn {};";
  const method = scriptMethod(code, { nodes: 4, edges: 3, filters: [] });
  const mine: Column = { name: "Mine", type: "number", computed: true, method };
  const old: Column = { name: "Old", type: "number", computed: true };
  const made: GraphDoc = {
    ...doc,
    nodes: {
      ...doc.nodes,
      columns: [...doc.nodes.columns, mine, old],
      rows: doc.nodes.rows.map((row, i) => ({ ...row, Mine: i, Old: i })),
    },
  };
  const input = {
    doc: made,
    graph: null,
    style: DEFAULT_STYLE,
    chain: [],
    layout: "force" as const,
    layoutParams: {},
    showIsolated: false,
    preventOverlap: false,
  };

  test("is in a GEXF file and a GraphML one, and opens as nothing but the columns", () => {
    const graph = styled(made);
    const colors = groupColorMap(graph.groups);
    const gexf = writeGexf({ doc: made, graph, style, colors });
    const xml = new DOMParser().parseFromString(gexf, "application/xml");
    const about = xml.querySelector("meta > description")?.textContent ?? "";
    expect(about).toMatch(/^sample\n\nHow the computed columns were made\n\nMine/);
    // The code can name what has since been renamed or taken out.
    expect(gexf).not.toContain("more");
    expect(about).toContain("Old (node column). How this column was made isn't known.");

    const graphml = writeGraphml(made);
    const keys = [
      ...new DOMParser().parseFromString(graphml, "application/xml").querySelectorAll("key"),
    ];
    const said = (name: string) =>
      keys.find((k) => k.getAttribute("attr.name") === name)?.querySelector("desc")?.textContent;
    expect(said("Mine")).toMatch(/^Worked out by a script\. The graph had 4 nodes/);
    expect(said("Old")).toContain("How this column was made isn't known.");
    expect(graphml).not.toContain("more");
    expect(said(doc.edges.columns.at(-1)!.name)).toBeUndefined();

    for (const back of [parseGexf(gexf, "x"), parseGraphml(graphml, "x")]) {
      const names = back.doc.nodes.columns.map((c) => c.name);
      expect(names.slice(-2)).toEqual(["Mine", "Old"]);
      expect(back.doc.nodes.rows.map((row) => row.Mine)).toEqual(made.nodes.rows.map((_, i) => i));
    }
    // A file with nothing computed in it says what it did before.
    const plain = writeGexf({ doc, graph: styled(doc), style, colors });
    expect(plain).toContain("<description>sample</description>");
    expect(writeGraphml(doc).match(/<desc>/g)).toHaveLength(1);
  });

  test("is in a workspace, which may be anyone's and is read as such", () => {
    const computed = [
      { script: code, target: "nodes" as const, column: "First", renamed: { First: "Mine" } },
      { distancesFrom: "Alex Rivera", column: "Old" },
    ];
    const written = JSON.parse(writeWorkspace({ ...input, computed }));
    const open = () => parseWorkspace(JSON.stringify(written), "x").workspace;
    expect(open().computed).toEqual(computed);
    expect(open().doc.nodes.columns.slice(-2)).toEqual([mine, old]);

    // What is not a run is none, and a name that is no name is left out.
    written.computed = [
      { script: 5, target: "nodes", column: "Mine" },
      { script: code, target: "both", column: "Mine" },
      { script: code, target: "nodes", column: "" },
      { script: code, target: "nodes" },
      { distancesFrom: ["a"], column: "Hops" },
      { distancesFrom: "a", column: "toString" },
      { script: code, target: "edges", column: "__proto__", renamed: { Mine: "x" } },
    ];
    // Nor is one whose column isn't there, or wasn't computed.
    expect(open().computed).toBeUndefined();
    const { nodes, edges } = written.doc;
    nodes.columns.unshift({ name: "toString", type: "number", computed: true });
    edges.columns.push({ name: "__proto__", type: "number" });
    expect(open().computed).toEqual([{ distancesFrom: "a", column: "toString" }]);
    edges.columns.at(-1).computed = true;
    expect(open().computed).toEqual([
      { distancesFrom: "a", column: "toString" },
      { script: code, target: "edges", column: "__proto__" },
    ]);

    const { columns } = nodes;
    const [ours] = columns.slice(-2);
    ours.method.nodes = "many";
    expect(open().doc.nodes.columns.at(-2)).toEqual({ ...old, name: "Mine" });
    // A column that wasn't computed has nothing to say about it.
    ours.method = method;
    delete ours.computed;
    expect(open().doc.nodes.columns.at(-2)).toEqual({ name: "Mine", type: "number" });
  });
});
