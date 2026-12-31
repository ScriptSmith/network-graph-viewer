/**
 * JSON and line-delimited JSON. The two readings are the point: a file that is
 * a table of records is read the way a CSV is, and a file that is node-link
 * arrives as two tables with the node attributes already on the nodes. Types
 * come from the values rather than from a sample, which is what a text id made
 * of digits depends on.
 */
import { expect, test } from "vitest";
import { buildBaseGraph } from "../graph";
import { detectFormat, parseText } from "./index";
import { parseJson } from "./json";

const columnType = (columns: { name: string; type: string }[], name: string) =>
  columns.find((c) => c.name === name)?.type;

test("an array of records is an edge table", () => {
  const { doc, dataset } = parseJson(
    JSON.stringify([
      { source: "a", target: "b", weight: 3 },
      { source: "b", target: "c", weight: 1 },
    ]),
    "links.json",
  );

  expect(doc.mapping).toMatchObject({ source: "source", target: "target", attrs: ["weight"] });
  expect(doc.edges.rows).toHaveLength(2);
  expect(columnType(doc.edges.columns, "weight")).toBe("number");
  expect(doc.nodesDeclared).toBe(false);
  // A dataset as well, so the columns are re-pickable the way a sheet's are.
  expect(dataset?.tables.map((t) => t.name)).toEqual(["links"]);
});

test("a lone object is one record, which is what one line on its own parses as", () => {
  const { doc, dataset } = parseJson('{"source":"a","target":"b","weight":2}\n', "edge.jsonl");
  expect(dataset?.tables[0].rows).toEqual([{ source: "a", target: "b", weight: 2 }]);
  expect(doc.mapping).toMatchObject({ source: "source", target: "target" });
});

test("one record per line reads the same as one array", () => {
  const lines = '{"from":"a","to":"b"}\n\n{"from":"b","to":"c"}\n';
  const { doc } = parseJson(lines, "edges.ndjson");
  expect(doc.mapping).toMatchObject({ source: "from", target: "to" });
  expect(doc.edges.rows).toEqual([
    { from: "a", to: "b" },
    { from: "b", to: "c" },
  ]);
});

test("the file states the type, so a zero-padded id stays text", () => {
  const { doc } = parseJson(
    JSON.stringify([
      { from: "007", to: "010", rank: 1 },
      { from: "010", to: "007", rank: 2 },
    ]),
    "codes.json",
  );
  expect(columnType(doc.edges.columns, "from")).toBe("text");
  expect(doc.edges.rows[0].from).toBe("007");
  expect(columnType(doc.edges.columns, "rank")).toBe("number");
});

test("a value deeper than a cell keeps its JSON rather than going missing", () => {
  const { doc } = parseJson(
    JSON.stringify([{ source: "a", target: "b", tags: ["x", "y"], meta: { note: "hi" } }]),
    "links.json",
  );
  expect(doc.edges.rows[0].tags).toBe('["x","y"]');
  expect(doc.edges.rows[0].meta).toBe('{"note":"hi"}');
  expect(columnType(doc.edges.columns, "tags")).toBe("text");
});

test("records with different keys line up, missing ones reading empty", () => {
  const { doc } = parseJson(
    JSON.stringify([
      { source: "a", target: "b", weight: 2 },
      { source: "b", target: "c", note: "later" },
    ]),
    "links.json",
  );
  expect(doc.edges.columns.map((c) => c.name)).toEqual(["source", "target", "weight", "note"]);
  expect(doc.edges.rows[1]).toEqual({ source: "b", target: "c", weight: null, note: "later" });
});

test("node-link arrives as two tables, the node attributes on the nodes", () => {
  const { doc, style } = parseJson(
    JSON.stringify({
      directed: false,
      nodes: [
        { id: "a", group: "left", size: 4 },
        { id: "b", group: "right", size: 9 },
      ],
      links: [{ source: "a", target: "b", value: 2 }],
    }),
    "graph.json",
  );

  expect(doc.nodeIdColumn).toBe("id");
  expect(doc.nodesDeclared).toBe(true);
  expect(doc.nodes.columns.map((c) => c.name)).toEqual(["id", "group", "size"]);
  expect(doc.nodes.rows).toHaveLength(2);
  expect(doc.mapping).toMatchObject({ source: "source", target: "target", attrs: ["value"] });
  expect(columnType(doc.nodes.columns, "size")).toBe("number");
  expect(doc.undirected).toBe(true);
  expect(style).toBeUndefined();
});

test("a node-link graph that says nothing about direction is directed", () => {
  const { doc } = parseJson(
    JSON.stringify({ nodes: [{ id: "a" }, { id: "b" }], edges: [{ source: "a", target: "b" }] }),
    "graph.json",
  );
  expect(doc.undirected).toBeUndefined();
});

test("Graphology names the type of its graph in the options", () => {
  const read = (type: string, ...edges: object[]) =>
    parseJson(
      JSON.stringify({
        options: { type, multi: false, allowSelfLoops: true },
        attributes: {},
        nodes: [{ key: "a" }, { key: "b" }],
        edges: edges.map((edge, i) => ({ key: `${i}`, source: "a", target: "b", ...edge })),
      }),
      "graph.json",
    ).doc.undirected;
  expect(read("undirected", { undirected: true })).toBe(true);
  expect(read("undirected")).toBe(true);
  expect(read("directed", {})).toBeUndefined();
  // One that can hold both kinds, which is what it makes unless told otherwise.
  expect(read("mixed", { undirected: true })).toBe(true);
  expect(read("mixed", { undirected: true }, {})).toBeUndefined();
  expect(read("mixed")).toBeUndefined();
});

test("endpoints written as positions in the nodes array resolve to ids", () => {
  const { doc } = parseJson(
    JSON.stringify({
      nodes: [{ id: "Valjean" }, { id: "Javert" }, { id: "Cosette" }],
      links: [
        { source: 0, target: 1 },
        { source: 1, target: 2 },
      ],
    }),
    "miserables.json",
  );
  expect(doc.edges.rows).toEqual([
    { source: "Valjean", target: "Javert" },
    { source: "Javert", target: "Cosette" },
  ]);
});

test("a graph whose nodes really are numbered keeps its own numbering", () => {
  const { doc } = parseJson(
    JSON.stringify({
      nodes: [{ id: 0 }, { id: 1 }, { id: 2 }],
      links: [{ source: 2, target: 0 }],
    }),
    "numbered.json",
  );
  expect(doc.edges.rows).toEqual([{ source: 2, target: 0 }]);
  const graph = buildBaseGraph(doc, { showIsolated: true });
  expect(graph.links.map((l) => `${l.source as string}->${l.target as string}`)).toEqual(["2->0"]);
});

test("endpoints left as whole nodes by a simulation come back as ids", () => {
  const { doc } = parseJson(
    JSON.stringify({
      nodes: [{ id: "a" }, { id: "b" }],
      links: [{ source: { id: "a", x: 1.5 }, target: { id: "b", x: 9 } }],
    }),
    "settled.json",
  );
  expect(doc.edges.rows).toEqual([{ source: "a", target: "b" }]);
});

test("an edge naming a node the nodes array left out still gets one", () => {
  const { doc } = parseJson(
    JSON.stringify({ nodes: [{ id: "a", team: "x" }], links: [{ source: "a", target: "z" }] }),
    "partial.json",
  );
  expect(doc.nodes.rows).toEqual([
    { id: "a", team: "x" },
    { id: "z", team: null },
  ]);
});

test("a node only an edge names is blank in every column", () => {
  // The rows that lack a column called this would find a function in it.
  const { doc } = parseJson(
    '{"nodes":[{"id":"a","constructor":"x"}],"links":[{"source":"a","target":"b"}]}',
    "graph.json",
  );
  expect(doc.nodes.rows).toEqual([
    { id: "a", constructor: "x" },
    { id: "b", constructor: null },
  ]);
});

test("nodes can be bare ids rather than records", () => {
  const { doc } = parseJson(
    JSON.stringify({ nodes: ["a", "b"], links: [{ source: "a", target: "b" }] }),
    "bare.json",
  );
  expect(doc.nodeIdColumn).toBe("Id");
  expect(doc.nodes.rows).toEqual([{ Id: "a" }, { Id: "b" }]);
});

test("an object of arrays opens as a workbook, one table per array", () => {
  const { dataset } = parseJson(
    JSON.stringify({
      title: "ignored, not an array",
      trips: [{ from: "a", to: "b" }],
      people: [{ name: "a", team: "x" }],
      tags: ["not", "records"],
    }),
    "book.json",
  );
  expect(dataset?.tables.map((t) => t.name)).toEqual(["trips", "people"]);
});

test("a file with nothing table-shaped in it says so", () => {
  expect(() => parseJson(JSON.stringify([1, 2, 3]), "counts.json")).toThrow(/No usable table/);
  expect(() => parseJson(JSON.stringify([{ only: "one field" }]), "thin.json")).toThrow(
    /No usable table/,
  );
});

test("broken JSON is reported as JSON, and a broken line as its line", () => {
  expect(() => parseJson('{"nodes": [', "cut.json")).toThrow(/"cut.json" is not valid JSON/);
  expect(() => parseJson('{"a":1,"b":2}\n{"a":3,"b"\n', "half.jsonl")).toThrow(
    /Line 2 of "half.jsonl"/,
  );
});

test("the format is told from the name, or from the way the text opens", () => {
  const records = '[{"source":"a","target":"b"}]';
  expect(detectFormat("links.json", records)).toBe("json");
  expect(detectFormat("links.jsonl", '{"source":"a","target":"b"}')).toBe("json");
  expect(detectFormat("links.ndjson", '{"source":"a","target":"b"}')).toBe("json");
  expect(detectFormat("dump.txt", records)).toBe("json");
  expect(detectFormat("Pasted data", records)).toBe("json");
  // A workspace is JSON too, and stays the app's own file whatever it is called.
  expect(detectFormat("saved.json", '{"format":"network-graph-viewer","version":1}')).toBe(
    "workspace",
  );
  expect(detectFormat("links.csv", "source,target\na,b\n")).toBe("delimited");
});

test("a dropped file reaches the reader through the same door the rest do", async () => {
  const graph = await parseText(
    JSON.stringify({ nodes: [{ id: "a" }, { id: "b" }], links: [{ source: "a", target: "b" }] }),
    "graph.json",
  );
  expect(graph.doc.nodes.rows).toHaveLength(2);
  expect(graph.dataset).toBeUndefined();

  const records = await parseText('{"source":"a","target":"b"}\n', "edges.jsonl");
  expect(records.dataset?.tables[0].rows).toEqual([{ source: "a", target: "b" }]);
});

/** Two ids a digit apart, past what a number holds, and the digits in a string beside them. */
test("integers too long for a number keep their digits", () => {
  const a = "1234567890123456789";
  const b = "1234567890123456788";
  const nodeLink = parseJson(
    `{"nodes":[{"id":${a},"note":"see \\"${b}\\", ${b}"},{"id": -${b}},{"id":3, "x":0.${a}, "y":1e-${"0".repeat(16)}2}],
      "links":[{"source":${a},"target":3},{"source":-${b},"target":3}]}`,
    "graph.json",
  );
  expect(nodeLink.doc.nodes.rows.map((r) => r.id)).toEqual([a, `-${b}`, 3]);
  expect(nodeLink.doc.nodes.rows[0].note).toBe(`see "${b}", ${b}`);
  expect(nodeLink.doc.nodes.rows[2]).toMatchObject({ x: Number(`0.${a}`), y: 0.01 });
  expect(buildBaseGraph(nodeLink.doc).links).toHaveLength(2);

  const records = parseJson(`[{"from":${a},"to":${b}},{"from":1,"to":2}]`, "edges.json");
  expect(records.doc.edges.rows[0]).toEqual({ from: a, to: b });
  expect(columnType(records.doc.edges.columns, "from")).toBe("text");

  const lines = parseJson(`{"from":${a},"to":${b}}\n{"from":${b},"to":${a}}\n`, "edges.jsonl");
  expect(lines.doc.edges.rows[1]).toEqual({ from: b, to: a });

  // Long, but a number holds every digit of it.
  const exact = parseJson('[{"from":"a","to":"b","n":9007199254740992}]', "edges.json");
  expect(exact.doc.edges.rows[0].n).toBe(9007199254740992);
});

test("a string ends at the first quote that is not escaped", () => {
  const { doc } = parseJson(
    String.raw`[{"from":"C:\\","to":1234567890123456789},{"from":"\\\" 1234567890123456789","to":2}]`,
    "edges.json",
  );
  expect(doc.edges.rows).toEqual([
    { from: "C:\\", to: "1234567890123456789" },
    { from: '\\" 1234567890123456789', to: 2 },
  ]);
});

test("a Cytoscape network opens with its names, its columns and its layout", async () => {
  // As the desktop program writes it. Its y axis points down, as ours does.
  const text = JSON.stringify({
    format_version: "1.0",
    generated_by: "cytoscape-3.10.1",
    target_cytoscapejs_version: "~2.1",
    data: { shared_name: "net", name: "net", SUID: 52, selected: true },
    elements: {
      nodes: [
        {
          data: { id: "62", shared_name: "TP53", name: "TP53", SUID: 62, selected: false },
          position: { x: 10.5, y: -20 },
          selected: false,
        },
        {
          data: { id: "63", shared_name: "MDM2", name: "MDM2", SUID: 63, selected: false },
          position: { x: 3, y: 4 },
          selected: false,
        },
      ],
      edges: [{ data: { id: "70", source: "62", target: "63", interaction: "inhibits" } }],
    },
  });
  expect(detectFormat("net.cyjs", text)).toBe("json");
  const { doc, positions, style, dataset } = await parseText(text, "net.cyjs");
  expect(dataset).toBeUndefined();
  expect(doc.nodeIdColumn).toBe("id");
  expect(doc.nodes.rows.map((r) => [r.id, r.name])).toEqual([
    ["62", "TP53"],
    ["63", "MDM2"],
  ]);
  expect(style).toEqual({ nodeLabel: "column:name" });
  expect(doc.mapping).toMatchObject({ source: "source", target: "target" });
  expect(doc.edges.rows[0]).toMatchObject({ source: "62", target: "63", interaction: "inhibits" });
  expect([...(positions ?? [])]).toEqual([
    ["62", { x: 10.5, y: -20 }],
    ["63", { x: 3, y: 4 }],
  ]);
});

test("Cytoscape elements can be one list, with or without the file around it", () => {
  const list = [
    { data: { id: "a", label: "Ann" }, classes: "person" },
    { data: { id: "b" } },
    { group: "edges", data: { id: "ab", source: "a", target: "b", weight: 2 } },
  ];
  for (const value of [list, { elements: list, zoom: 1 }]) {
    const { doc, positions, style } = parseJson(JSON.stringify(value), "elements.json");
    expect(doc.nodes.rows).toEqual([
      { id: "a", label: "Ann" },
      { id: "b", label: null },
    ]);
    expect(doc.edges.rows).toEqual([{ source: "a", target: "b", id: "ab", weight: 2 }]);
    expect(positions).toBeUndefined();
    expect(style).toEqual({ nodeLabel: "column:label" });
  }
});

test("Cytoscape elements can be two lists with no file around them", () => {
  const { doc, positions, style } = parseJson(
    JSON.stringify({
      nodes: [
        { data: { id: "a", name: "Ann" }, position: { x: 1, y: 2 } },
        { data: { id: "b", name: "Bob" } },
      ],
      edges: [{ data: { id: "ab", source: "a", target: "b", weight: 2 } }],
    }),
    "elements.json",
  );
  expect(doc.nodes.rows).toEqual([
    { id: "a", name: "Ann" },
    { id: "b", name: "Bob" },
  ]);
  expect(doc.edges.rows).toEqual([{ source: "a", target: "b", id: "ab", weight: 2 }]);
  expect(positions).toEqual(new Map([["a", { x: 1, y: 2 }]]));
  expect(style).toEqual({ nodeLabel: "column:name" });
});

test("a node-link file with a data object on everything is still node-link", () => {
  // React Flow keeps the ids and the ends beside `data`.
  const { doc } = parseJson(
    JSON.stringify({
      nodes: [
        { id: "1", position: { x: 0, y: 0 }, data: { label: "Ann" } },
        { id: "2", position: { x: 9, y: 9 }, data: { label: "Bob" } },
      ],
      edges: [{ id: "e", source: "1", target: "2", data: { label: "met" } }],
    }),
    "flow.json",
  );
  expect(doc.nodes.rows.map((r) => [r.id, r.data])).toEqual([
    ["1", '{"label":"Ann"}'],
    ["2", '{"label":"Bob"}'],
  ]);
  expect(doc.edges.rows).toEqual([{ source: "1", target: "2", id: "e", data: '{"label":"met"}' }]);

  // Whatever the ids are called.
  const keyed = parseJson(
    `{"nodes":[{"key":"a","data":{}},{"key":"b","data":{}}],
      "edges":[{"from":"a","to":"b","data":{"n":1}}]}`,
    "keyed.json",
  );
  expect(keyed.doc.nodes.rows.map((r) => r.key)).toEqual(["a", "b"]);
  expect(keyed.doc.edges.rows.map((r) => [r.from, r.to])).toEqual([["a", "b"]]);
});

test("Cytoscape elements with no edges among them are still a network", () => {
  const { doc } = parseJson('{"elements":[{"data":{"id":"a"}},{"data":{"id":"b"}}]}', "x.json");
  expect(doc.nodes.rows).toEqual([{ id: "a" }, { id: "b" }]);
});

test("networkx's Cytoscape file says when it has no direction", () => {
  const { doc, style } = parseJson(
    `{"data": [], "directed": false, "multigraph": false, "elements": {
      "nodes": [{"data": {"age": 30, "id": "n1", "value": "n1", "name": "n1"}},
                {"data": {"age": 41, "id": "n2", "value": "n2", "name": "n2"}}],
      "edges": [{"data": {"weight": 2.5, "source": "n1", "target": "n2"}}]}}`,
    "nx.cyjs",
  );
  expect(doc.nodes.rows).toHaveLength(2);
  expect(doc.undirected).toBe(true);
  expect(style).toBeUndefined();
});

test("records that happen to hold a data object are still records", () => {
  const { dataset } = parseJson('[{"id":1,"data":{"x":2}},{"id":2,"data":{"x":3}}]', "api.json");
  expect(dataset?.tables[0].rows[0]).toEqual({ id: 1, data: '{"x":2}' });
});

test("a node-link edge's ends are its source and target, whatever else it holds", () => {
  const { doc } = parseJson(
    '{"nodes":[{"id":"a"},{"id":"b"}],"links":[{"start":2001,"end":2004,"source":"a","target":"b"}]}',
    "graph.json",
  );
  expect(doc.mapping).toMatchObject({ source: "source", target: "target" });
  expect(doc.nodes.rows).toHaveLength(2);
  expect(doc.edges.rows[0]).toEqual({ source: "a", target: "b", start: 2001, end: 2004 });
});
