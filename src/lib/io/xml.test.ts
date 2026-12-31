/**
 * @vitest-environment jsdom
 *
 * GEXF and GraphML as other programs write them: Gephi, igraph and networkx
 * each use parts of the formats that our own writers never do, so a round trip
 * says nothing about whether they open whole.
 */
import { describe, expect, test } from "vitest";
import { DEFAULT_STYLE, type Row } from "../../types";
import { applyStyle, buildBaseGraph } from "../graph";
import { parseGexf, writeGexf } from "./gexf";
import { parseGraphml, writeGraphml } from "./graphml";
import { CREATOR } from "./xml";

const gexf = (body: string, attributes = "") =>
  parseGexf(
    `<?xml version="1.0" encoding="UTF-8"?>
    <gexf xmlns="http://gexf.net/1.3" xmlns:viz="http://gexf.net/1.3/viz" version="1.3">
    <graph defaultedgetype="directed">${attributes}${body}</graph></gexf>`,
    "x.gexf",
  );

const graphml = (keys: string, body: string) =>
  parseGraphml(
    `<?xml version="1.0" encoding="UTF-8"?>
    <graphml xmlns="http://graphml.graphdrawing.org/xmlns">${keys}
    <graph id="G" edgedefault="directed">${body}</graph></graphml>`,
    "x.graphml",
  );

const names = (table: { columns: { name: string }[] }) => table.columns.map((c) => c.name);
const types = (table: { columns: { name: string; type: string }[] }) =>
  Object.fromEntries(table.columns.map((c) => [c.name, c.type]));
const pairs = (rows: Row[]) => rows.map((r) => [r.Source, r.Target]);

describe("a label that becomes the node id", () => {
  test("leaves the GEXF id behind as a column", () => {
    const { doc } = gexf(`
      <nodes><node id="ENSG0001" label="TP53"/><node id="ENSG0002" label="MDM2"/></nodes>
      <edges><edge id="0" source="ENSG0001" target="ENSG0002"/></edges>`);
    expect(doc.nodes.rows).toEqual([
      { Id: "TP53", "Original id": "ENSG0001" },
      { Id: "MDM2", "Original id": "ENSG0002" },
    ]);
    expect(pairs(doc.edges.rows)).toEqual([["TP53", "MDM2"]]);
  });

  test("adds nothing when the id already is the label", () => {
    const { doc, style } = gexf(`<nodes><node id="a" label="a"/><node id="b"/></nodes><edges/>`);
    expect(doc.nodes.rows).toEqual([{ Id: "a" }, { Id: "b" }]);
    expect(style).toBeUndefined();
  });

  test("takes only the GraphML column it came from", () => {
    // The title is declared first, which is the order networkx writes keys in.
    const { doc } = graphml(
      `<key id="d1" for="node" attr.name="title" attr.type="string"/>
       <key id="d0" for="node" attr.name="name" attr.type="string"/>`,
      `<node id="n0"><data key="d0">Ann</data><data key="d1">CEO</data></node>
       <node id="n1"><data key="d0">Bob</data><data key="d1">Engineer</data></node>
       <edge source="n0" target="n1"/>`,
    );
    expect(doc.nodes.rows).toEqual([
      { Id: "Ann", "Original id": "n0", title: "CEO" },
      { Id: "Bob", "Original id": "n1", title: "Engineer" },
    ]);
    expect(pairs(doc.edges.rows)).toEqual([["Ann", "Bob"]]);
  });

  test("adds the id once, however often the file is saved, and by whichever program", () => {
    const { doc } = gexf(`
      <nodes><node id="ENSG0001" label="TP53"/><node id="ENSG0002" label="MDM2"/></nodes>
      <edges><edge id="0" source="ENSG0001" target="ENSG0002"/></edges>`);
    const graph = applyStyle(buildBaseGraph(doc), doc, DEFAULT_STYLE);
    const ours = [
      writeGexf({ doc, graph, style: DEFAULT_STYLE, colors: new Map() }),
      writeGraphml(doc),
    ];
    // Another program keeps the graph and nothing we say about the file.
    const theirs = ours.map((text) =>
      text.replaceAll(CREATOR, "Gephi 0.10.1").replaceAll("ngv_label", "note"),
    );
    for (const [i, text] of [...ours, ...theirs].entries()) {
      const back = i % 2 === 0 ? parseGexf(text, "x") : parseGraphml(text, "x");
      expect(back.doc.nodes).toEqual(doc.nodes);
      expect(back.doc.edges).toEqual(doc.edges);
    }
  });

  test("adds no copy of the names and weights when another program saves the file", () => {
    const { doc } = gexf(
      `<nodes>
         <node id="1" label="Ann"><attvalues><attvalue for="n" value="Ann"/><attvalue for="a" value="30"/></attvalues></node>
         <node id="2" label="Bob"><attvalues><attvalue for="n" value="Bob"/><attvalue for="a" value="41"/></attvalues></node>
         <node id="3" label="Ann"><attvalues><attvalue for="n" value="Ann"/><attvalue for="a" value="30"/></attvalues></node>
       </nodes>
       <edges>
         <edge source="1" target="2" weight="2.0"><attvalues><attvalue for="w" value="2"/></attvalues></edge>
         <edge source="2" target="3"><attvalues><attvalue for="w" value="1"/></attvalues></edge>
       </edges>`,
      `<attributes class="node"><attribute id="n" title="name" type="string"/><attribute id="a" title="age" type="double"/></attributes>
       <attributes class="edge"><attribute id="w" title="Meetings" type="double"/></attributes>`,
    );
    expect(names(doc.nodes)).toEqual(["Id", "name", "age"]);
    // Gephi leaves out a weight of 1, which is what an edge has by default.
    expect(names(doc.edges)).toEqual(["Source", "Target", "Meetings"]);

    for (const nodeLabel of ["column:name", "column:age"]) {
      const style = { ...DEFAULT_STYLE, nodeLabel, edgeWidth: "column:Meetings" };
      const graph = applyStyle(buildBaseGraph(doc), doc, style);
      // networkx signs the file itself and writes 2 as 2.0, but not in a label.
      const theirs = writeGexf({ doc, graph, style, colors: new Map() })
        .replaceAll(CREATOR, "NetworkX 3.4")
        .replace(/ (value|weight)="(\d+)"/g, ' $1="$2.0"');
      const back = parseGexf(theirs, "x");
      expect(back.doc.nodes).toEqual(doc.nodes);
      expect(back.doc.edges).toEqual(doc.edges);
      expect(back.style).toEqual({ nodeLabel });
    }
  });

  test("keeps a weight that no column repeats", () => {
    const { doc } = gexf(
      `<nodes><node id="a"/><node id="b"/></nodes>
       <edges>
         <edge source="a" target="b" weight="2"><attvalues><attvalue for="w" value="2"/></attvalues></edge>
         <edge source="b" target="a" weight="3"><attvalues><attvalue for="w" value="5"/></attvalues></edge>
       </edges>`,
      `<attributes class="edge"><attribute id="w" title="Meetings" type="double"/></attributes>`,
    );
    expect(doc.edges.rows.map((r) => [r.Weight, r.Meetings])).toEqual([
      [2, 2],
      [3, 5],
    ]);
  });

  // Ids are trimmed when the graph is built, so these two would be one node.
  test("is refused when two labels differ only by a space", () => {
    const read = [
      gexf(`<nodes><node id="1" label="Ann"/><node id="2" label="Ann "/></nodes>
        <edges><edge source="1" target="2"/></edges>`),
      graphml(
        `<key id="d0" for="node" attr.name="Label" attr.type="string"/>`,
        `<node id="1"><data key="d0">Ann</data></node><node id="2"><data key="d0">Ann </data></node>
         <edge source="1" target="2"/>`,
      ),
    ];
    for (const { doc, style } of read) {
      expect(buildBaseGraph(doc).nodes.map((n) => n.id)).toEqual(["1", "2"]);
      expect(names(doc.nodes)).toEqual(["Id", "Label"]);
      // The names are still what the nodes are called on screen.
      expect(style).toEqual({ nodeLabel: "column:Label" });
    }
  });
});

test("GraphML says which column names the nodes, and keeps their ids", () => {
  const { doc } = graphml(
    `<key id="l" for="node" attr.name="label" attr.type="string"/>
     <key id="n" for="node" attr.name="Id" attr.type="string"/>
     <key id="t" for="node" attr.name="title" attr.type="string"/>`,
    `<node id="1"><data key="l">x</data><data key="n">Ann</data><data key="t">CEO</data></node>
     <node id="2"><data key="l">x</data><data key="n">Bob</data><data key="t">CTO</data></node>
     <edge source="1" target="2"/>`,
  );
  expect(names(doc.nodes)).toEqual(["Id", "label", "Id 2", "title"]);
  // Shown by their ids, which a column called label or title doesn't change.
  for (const nodeLabel of ["column:Id 2", "column:title", "none"]) {
    const text = writeGraphml(doc, { ...DEFAULT_STYLE, nodeLabel });
    const back = parseGraphml(text, "x");
    expect(back.doc.nodes).toEqual(doc.nodes);
    expect(back.doc.edges).toEqual(doc.edges);
    expect(back.style?.nodeLabel ?? "none").toBe(nodeLabel);
  }
  // networkx keeps the graph's attributes, so its copy isn't guessed at either.
  const ids = (nodeLabel: string) =>
    parseGraphml(
      writeGraphml(doc, { ...DEFAULT_STYLE, nodeLabel }).replaceAll(CREATOR, "NetworkX"),
      "x",
    ).doc.nodes.rows.map((r) => r.Id);
  expect(ids("column:Id 2")).toEqual(["Ann", "Bob"]);
  expect(ids("none")).toEqual(["1", "2"]);
});

test("a GraphML key belongs to the table it is declared for", () => {
  // igraph names the graph itself before it names the nodes.
  const { doc } = graphml(
    `<key id="g_name" for="graph" attr.name="name" attr.type="string"/>
     <key id="ml" for="graphml" attr.name="version" attr.type="string"/>
     <key id="p" for="port" attr.name="side" attr.type="string"/>
     <key id="v_name" for="node" attr.name="name" attr.type="string"/>
     <key id="note" for="all" attr.name="note" attr.type="string"/>
     <key id="rank" for="all" attr.name="rank" attr.type="int"/>
     <key id="source" for="all" attr.name="via" attr.type="string"><default>survey</default></key>`,
    `<data key="g_name">Trio</data>
     <node id="n0"><data key="v_name">Alice</data><data key="note">first</data></node>
     <node id="n1"><data key="v_name">Bob</data><data key="rank">2</data></node>
     <edge source="n0" target="n1"><data key="note">met</data></edge>`,
  );
  expect(doc.nodes.rows).toEqual([
    { Id: "Alice", "Original id": "n0", note: "first", rank: null, via: "survey" },
    { Id: "Bob", "Original id": "n1", note: null, rank: 2, via: "survey" },
  ]);
  // Nothing gave an edge a rank, so the edges have no empty column for one.
  expect(doc.edges.rows).toEqual([{ Source: "Alice", Target: "Bob", note: "met", via: "survey" }]);
});

test("the XML number types are numbers and 1 is a yes", () => {
  const { doc } = gexf(
    `<nodes><node id="a"><attvalues>
      <attvalue for="0" value="5"/><attvalue for="1" value="6"/><attvalue for="2" value="7"/>
      <attvalue for="3" value="8.5"/><attvalue for="4" value="1"/>
    </attvalues></node><node id="b"><attvalues>
      <attvalue for="0" value="n/a"/><attvalue for="4" value="0"/>
    </attvalues></node></nodes><edges/>`,
    `<attributes class="node">
      <attribute id="0" title="short" type="short"/><attribute id="1" title="byte" type="byte"/>
      <attribute id="2" title="big" type="biginteger"/>
      <attribute id="3" title="exact" type="bigdecimal"/>
      <attribute id="4" title="ok" type="boolean"/>
    </attributes>`,
  );
  expect(types(doc.nodes)).toMatchObject({
    short: "number",
    byte: "number",
    big: "number",
    exact: "number",
    ok: "bool",
  });
  expect(doc.nodes.rows).toEqual([
    { Id: "a", short: 5, byte: 6, big: 7, exact: 8.5, ok: true },
    // A word where a number was declared is better than a hole.
    { Id: "b", short: "n/a", byte: null, big: null, exact: null, ok: false },
  ]);
});

test("a column with a word among its numbers is declared as text", () => {
  // networkx and igraph refuse the whole file over a word in a double.
  const { doc } = gexf(
    `<nodes>
       <node id="a"><attvalues><attvalue for="s" value="5"/><attvalue for="k" value="true"/><attvalue for="n" value="1"/></attvalues></node>
       <node id="b"><attvalues><attvalue for="s" value="n/a"/><attvalue for="k" value="maybe"/></attvalues></node>
       <node id="c"><attvalues><attvalue for="s" value="7"/><attvalue for="n" value="2"/></attvalues></node>
     </nodes><edges/>`,
    `<attributes class="node"><attribute id="s" title="score" type="double"/>
     <attribute id="k" title="ok" type="boolean"/><attribute id="n" title="count" type="double"/></attributes>`,
  );
  // A cell somebody emptied is no more a number than a word is, but it is
  // only blank, and a blank is left out.
  doc.nodes.rows[1].count = "";
  const graph = applyStyle(buildBaseGraph(doc), doc, DEFAULT_STYLE);
  const text = writeGexf({ doc, graph, style: DEFAULT_STYLE, colors: new Map() });
  expect(text).not.toContain('value=""');
  for (const back of [parseGexf(text, "x"), parseGraphml(writeGraphml(doc), "x")]) {
    expect(types(back.doc.nodes)).toEqual({
      Id: "text",
      score: "text",
      ok: "text",
      count: "number",
    });
    expect(back.doc.nodes.rows.map((r) => r.score)).toEqual(["5", "n/a", "7"]);
    expect(back.doc.nodes.rows.map((r) => r.ok)).toEqual(["true", "maybe", null]);
    expect(back.doc.nodes.rows.map((r) => r.count)).toEqual([1, null, 2]);
  }
});

test("an integer too long for a number keeps its digits", () => {
  const ids = ["1234567890123456789", "1234567890123456788", "7"];
  const { doc } = graphml(
    `<key id="d0" for="node" attr.name="uid" attr.type="long"/>`,
    ids.map((id, i) => `<node id="n${i}"><data key="d0">${id}</data></node>`).join(""),
  );
  expect(types(doc.nodes).uid).toBe("text");
  expect(doc.nodes.rows.map((r) => r.uid)).toEqual(ids);
});

test("a nested GEXF node keeps its attributes to itself", () => {
  const { doc, positions } = gexf(
    `<nodes><node id="p" label="Parent">
      <attvalues><attvalue for="0" value="group"/></attvalues>
      <nodes><node id="c" label="Child">
        <attvalues><attvalue for="0" value="member"/></attvalues>
        <viz:position x="5" y="6" z="0"/>
      </node></nodes>
    </node></nodes><edges/>`,
    `<attributes class="node"><attribute id="0" title="kind" type="string"/></attributes>`,
  );
  expect(doc.nodes.rows).toEqual([
    { Id: "Parent", "Original id": "p", Parent: null, kind: "group" },
    { Id: "Child", "Original id": "c", Parent: "Parent", kind: "member" },
  ]);
  expect([...(positions ?? [])]).toEqual([["Child", { x: 5, y: -6 }]]);
});

test("GEXF defaults reach the nodes that say nothing", () => {
  const { doc } = gexf(
    `<nodes><node id="a"/><node id="b"><attvalues><attvalue for="0" value="org"/></attvalues></node>
     </nodes><edges><edge source="a" target="b"/></edges>`,
    `<attributes class="node"><attribute id="0" title="kind" type="string">
       <default>person</default></attribute></attributes>
     <attributes class="edge"><attribute id="0" title="years" type="integer">
       <default>3</default></attribute></attributes>`,
  );
  expect(doc.nodes.rows.map((r) => r.kind)).toEqual(["person", "org"]);
  expect(doc.edges.rows[0].years).toBe(3);
});

test("a GEXF edge keeps its label, its kind and its dates", () => {
  const { doc } = gexf(`<nodes>
      <node id="a" start="2001-05-01" end="2009-01-01"/>
      <node id="b"><spells><spell start="2002-01-01" end="2003-01-01"/><spell start="2005-01-01"/>
      </spells></node></nodes>
    <edges><edge source="a" target="b" label="knows" kind="friend" weight="2" start="1" end="3"/>
      <edge source="b" target="a" timestamp="4"/></edges>`);
  expect(doc.nodes.rows).toEqual([
    { Id: "a", Start: "2001-05-01", End: "2009-01-01" },
    { Id: "b", Start: "2002-01-01", End: null },
  ]);
  expect(doc.edges.rows).toEqual([
    { Source: "a", Target: "b", Weight: 2, Label: "knows", Kind: "friend", Start: 1, End: 3 },
    { Source: "b", Target: "a", Weight: null, Label: null, Kind: null, Start: 4, End: 4 },
  ]);
  expect(types(doc.edges)).toMatchObject({ Start: "number", End: "number", Label: "text" });
  expect(types(doc.nodes)).toMatchObject({ Start: "text", End: "text" });
});

test("an attribute with dated values keeps the latest and the whole list", () => {
  const { doc } = gexf(
    `<nodes><node id="0" label="X"><attvalues>
        <attvalue for="0" value="9.0" start="4"/>
        <attvalue for="0" value="1.0" start="0" end="2"/>
        <attvalue for="0" value="2.0" start="2" end="4"/>
      </attvalues></node>
      <node id="1" label="Y"><attvalues><attvalue for="0" value="5.0"/></attvalues></node></nodes>
     <edges/>`,
    `<attributes class="node" mode="dynamic">
       <attribute id="0" title="score" type="double"/></attributes>`,
  );
  expect(types(doc.nodes)).toMatchObject({ score: "number", "score history": "text" });
  expect(doc.nodes.rows.map((r) => r.score)).toEqual([9, 5]);
  expect(JSON.parse(doc.nodes.rows[0]["score history"] as string)).toEqual([
    { value: 9, start: 4 },
    { value: 1, start: 0, end: 2 },
    { value: 2, start: 2, end: 4 },
  ]);
  expect(doc.nodes.rows[1]["score history"]).toBeNull();
});

test("a column can be called what an object already has", () => {
  const { doc } = graphml(
    `<key id="d0" for="node" attr.name="__proto__" attr.type="string"/>
     <key id="d1" for="node" attr.name="constructor" attr.type="string"/>`,
    `<node id="__proto__"><data key="d0">v</data></node>
     <node id="b"><data key="d1">Lotus</data></node><edge source="__proto__" target="b"/>`,
  );
  const cells = doc.nodes.rows.map((r) => names(doc.nodes).map((n) => [n, r[n]]));
  expect(cells).toEqual([
    [
      ["Id", "__proto__"],
      ["__proto__", "v"],
      ["constructor", null],
    ],
    [
      ["Id", "b"],
      ["__proto__", null],
      ["constructor", "Lotus"],
    ],
  ]);
});

test("a file says whether its edges have a direction, and an edge can say otherwise", () => {
  const read = (declared: string, edge: string) => [
    parseGexf(
      `<gexf><graph defaultedgetype="${declared}"><nodes><node id="a"/><node id="b"/></nodes>
       <edges><edge source="a" target="b" ${edge && `type="${edge}"`}/></edges></graph></gexf>`,
      "x",
    ),
    parseGraphml(
      `<graphml><graph edgedefault="${declared}"><node id="a"/><node id="b"/>
       <edge source="a" target="b" ${edge && `directed="${edge === "directed"}"`}/></graph></graphml>`,
      "x",
    ),
  ];
  const undirected = (declared: string, edge: string) =>
    read(declared, edge).map(({ doc, style }) => {
      // The document has said it, so there is nothing to say about the arrows.
      expect(style).toBeUndefined();
      expect(doc.edges.columns.map((c) => c.name)).toEqual(["Source", "Target"]);
      return doc.undirected;
    });
  expect(undirected("undirected", "")).toEqual([true, true]);
  expect(undirected("directed", "")).toEqual([undefined, undefined]);
  // What an edge says of itself comes first.
  expect(undirected("directed", "undirected")).toEqual([true, true]);
  expect(undirected("undirected", "directed")).toEqual([undefined, undefined]);
});

test("GraphML can say yes and no in figures", () => {
  const read = (...edges: string[]) =>
    parseGraphml(
      `<graphml><graph edgedefault="directed"><node id="a"/><node id="b"/>${edges
        .map((said) => `<edge source="a" target="b" directed="${said}"/>`)
        .join("")}</graph></graphml>`,
      "x",
    ).doc;
  expect(read("0", "false").undirected).toBe(true);
  expect(read("1", "true").undirected).toBeUndefined();
  expect(read("1", "0").edges.rows.map((r) => r.Direction)).toEqual(["directed", "undirected"]);
});

test("a GEXF that says nothing of its edges has undirected ones, as the format has it", () => {
  const read = (edge: string) =>
    parseGexf(
      `<gexf><graph><nodes><node id="a"/><node id="b"/></nodes><edges>${edge}</edges></graph></gexf>`,
      "x",
    ).doc;
  expect(read('<edge source="a" target="b"/>').undirected).toBe(true);
  expect(read("").undirected).toBe(true);
  expect(read('<edge source="a" target="b" type="directed"/>').undirected).toBeUndefined();
});

test("a file that mixes the two is directed, with a column for which edge is which", () => {
  const nodes = '<node id="a"/><node id="b"/><node id="c"/>';
  const gexf = parseGexf(
    `<gexf><graph defaultedgetype="undirected"><nodes>${nodes}</nodes><edges>
       <edge source="a" target="b"/><edge source="b" target="c" type="directed"/>
       <edge source="c" target="a" type="mutual"/></edges></graph></gexf>`,
    "x",
  ).doc;
  const graphml = parseGraphml(
    `<graphml><graph edgedefault="undirected">${nodes}<edge source="a" target="b"/>
       <edge source="b" target="c" directed="true"/></graph></graphml>`,
    "x",
  ).doc;
  expect([gexf.undirected, graphml.undirected]).toEqual([undefined, undefined]);
  expect(gexf.edges.rows.map((r) => r.Direction)).toEqual(["undirected", "directed", "mutual"]);
  expect(graphml.edges.rows.map((r) => r.Direction)).toEqual(["undirected", "directed"]);
});
