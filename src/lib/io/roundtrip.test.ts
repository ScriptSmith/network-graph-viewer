/**
 * @vitest-environment jsdom
 *
 * Every shipped sample, and one document made of everything that has ever come
 * back changed, out through each writer and in through its reader. The first
 * trip may only do what a format can't avoid; after that nothing may move, or
 * a graph passed back and forth would grow a column every time.
 */
import { describe, expect, test } from "vitest";
import { SAMPLES } from "../../samples";
import { groupColorMap } from "../../theme";
import type { CellValue, Column, Graph, GraphDoc, GraphStyle, Row, Table } from "../../types";
import { cellToId } from "../cells";
import { buildDoc } from "../doc";
import { applyStyle, buildBaseGraph } from "../graph";
import { guessStyle } from "../parse";
import { exportAs, parseText, type ExportFormat, type ImportedGraph } from "./index";
import { uniqueName } from "./xml";

interface Open {
  doc: GraphDoc;
  style: GraphStyle;
}

/** Enough of the largest sample: more of it is the same again, and jsdom takes seconds over it. */
const EDGE_LIMIT = 1000;

const samples: [string, Open][] = SAMPLES.map((sample) => {
  const { tables } = sample.dataset;
  const edges = { ...tables[0], rows: tables[0].rows.slice(0, EDGE_LIMIT) };
  const nodes = sample.nodeTable === undefined ? undefined : tables[sample.nodeTable];
  const doc = buildDoc(sample.id, edges, { nodes });
  if (edges.rows.length < tables[0].rows.length) {
    const ends = new Set(buildBaseGraph(doc, { showIsolated: false }).nodes.map((n) => n.id));
    const kept = doc.nodes.rows.filter((r) => ends.has(cellToId(r[doc.nodeIdColumn]) ?? ""));
    doc.nodes = { ...doc.nodes, rows: kept };
  }
  return [sample.id, opened({ doc, style: sample.style })];
});

const text = (name: string): Column => ({ name, type: "text" });
const number = (name: string): Column => ({ name, type: "number" });
/** A row by column order, so that `__proto__` can be the name of one. */
const table = (name: string, columns: Column[], rows: CellValue[][]): Table => ({
  name,
  columns,
  rows: rows.map((cells) => Object.fromEntries(columns.map((c, i) => [c.name, cells[i]])) as Row),
});

const AWKWARD: GraphDoc = {
  name: 'awkward "name" & <all>.v2',
  nodes: table(
    "People",
    // Id is data here, and every other name means something to one format or another.
    [
      text("Who"),
      text("Id"),
      text("label"),
      text("name"),
      text("Original id"),
      text("__proto__"),
      text("constructor"),
      text("column_label"),
      number("width"),
      text("color"),
      { name: "ok", type: "bool" },
      text('日本 "x" = <y>;'),
    ],
    [
      ["Ada Lovelace", "7", "Ada", "A", "x1", "p", "c", "l", 1500.25, "red", true, "naïve 😀"],
      ["__proto__", "8", "Proto", "B", "x2", null, null, "m", -3, "blue", false, 'C:\\New\\"x"'],
      ["constructor", "9", null, "C", null, "q", "Lotus", null, null, null, null, "two\nlines"],
      ["東京 駅", "10", "Tokyo", "", "x4", "", "", "", 1e21, "#abc", null, "one\rtwo\tthree"],
      ["\\N", "11", "\\N", "E", "x5", "r", "d", "n", 1e-7, "red", true, "</data>]]>&amp;"],
      ["a -> b", "12", "Ada", "F", "x6", "s", "e", "o", 0, "red", true, "  padded  "],
      ["1234567890123456789", "13", "G", "G", "x7", "t", "f", "", 1, "red", true, "=1+1"],
      ["1234567890123456788", "14", "H", "H", "x8", "u", "g", "", 2, "red", true, "'quoted'"],
    ],
  ),
  edges: table(
    "Ties",
    [
      text("from"),
      text("to"),
      text("Source"),
      number("weight"),
      number("cost"),
      text("label"),
      text("Kind"),
      text("pos"),
    ],
    [
      ["Ada Lovelace", "__proto__", "census", 1, 5, "knows", "a", "1,2!"],
      ["Ada Lovelace", "__proto__", "diary", 2, 4, "knows", "b", null],
      ["__proto__", "Ada Lovelace", null, null, 3, null, "a", null],
      ["constructor", "東京 駅", "diary", 4.5, null, "a\\Nb", "c", null],
      ["\\N", "a -> b", "diary", 4, 1, "x", "c", null],
      ["1234567890123456789", "1234567890123456788", "", 0, 0, "y", "", null],
      ["1234567890123456788", "1234567890123456788", "loop", 9, 9, "z", "", null],
    ],
  ),
  nodeIdColumn: "Who",
  mapping: { source: "from", target: "to", attrs: ["Source", "weight"] },
  nodesDeclared: true,
};

/** What the app holds once a file is open. */
function opened({ doc, style }: Omit<ImportedGraph, "positions">): Open {
  return { doc, style: { ...guessStyle(doc.edges, doc.mapping, doc.nodes), ...style } };
}

const styled = ({ doc, style }: Open): Graph =>
  applyStyle(buildBaseGraph(doc, { showIsolated: true }), doc, style);

const placed = (graph: Graph) =>
  new Map(
    graph.nodes.map((node, i) => [node.id, { x: Math.sqrt(i) * 37.77 - 100, y: 250 - i / 3 }]),
  );

function send(format: ExportFormat, open: Open): string {
  const graph = styled(open);
  return exportAs(format, {
    ...open,
    graph,
    positions: placed(graph),
    colors: groupColorMap(graph.groups),
    chain: [],
    layout: "force",
    layoutParams: {},
    showIsolated: true,
    preventOverlap: false,
  }).content;
}

/**
 * The document as a format that names the id and the ends itself brings it
 * back: those columns first and under its names, and a column that had one of
 * those names already under the next one free.
 */
function renamed(doc: GraphDoc): { nodes: Table; edges: Table } {
  const move = (from: Table, keys: [string, string][]): Table => {
    const taken = new Set(keys.map(([, to]) => to));
    const moved: [string, Column][] = [
      ...keys.map(([was, name]): [string, Column] => [was, text(name)]),
      ...from.columns
        .filter((c) => !keys.some(([was]) => was === c.name))
        .map((c): [string, Column] => [c.name, { name: uniqueName(taken, c.name), type: c.type }]),
    ];
    return table(
      from.name,
      moved.map(([, column]) => column),
      from.rows.map((row) => moved.map(([was]) => row[was])),
    );
  };
  return {
    nodes: move(doc.nodes, [[doc.nodeIdColumn, "Id"]]),
    edges: move(doc.edges, [
      [doc.mapping.source, "Source"],
      [doc.mapping.target, "Target"],
    ]),
  };
}

const named = (t: Table) => t.columns.map((c) => `${c.name}: ${c.type}`);
/** Cells by position, with the two ways of being blank as one. */
const cells = (t: Table) =>
  t.rows.map((r) => t.columns.map((c) => (r[c.name] === "" ? null : r[c.name])));

/** DOT has strings and no declarations: a blank column isn't in it, and order and type are inferred. */
const asDotHolds = (t: Table) =>
  t.rows.map((row) =>
    t.columns
      .map((c) => [c.name, String(row[c.name] ?? "")])
      .filter(([, value]) => value !== "")
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

const withWidth = ({ doc, style }: Open): Open => {
  const column = doc.edges.columns.findLast((c) => c.type === "number");
  return { doc, style: column ? { ...style, edgeWidth: `column:${column.name}` } : style };
};

const documents: [string, Open][] = [
  ...samples,
  ["the awkward one", opened({ doc: AWKWARD })],
  ["the awkward one, labelled", opened({ doc: AWKWARD, style: { nodeLabel: "column:label" } })],
  ["the awkward one, undirected", opened({ doc: { ...AWKWARD, undirected: true } })],
];

describe.each(documents)("%s", (_, original) => {
  const { nodes, edges } = renamed(original.doc);

  test.each(["gexf", "graphml", "dot"] as const)("%s", async (format) => {
    const start = withWidth(original);
    const first = await parseText(send(format, start), `x.${format}`);
    if (format === "dot") {
      expect(asDotHolds(first.doc.nodes)).toEqual(asDotHolds(nodes));
      expect(asDotHolds(first.doc.edges)).toEqual(asDotHolds(edges));
    } else {
      for (const [back, went] of [
        [first.doc.nodes, nodes],
        [first.doc.edges, edges],
      ]) {
        expect(named(back)).toEqual(named(went));
        expect(cells(back)).toEqual(cells(went));
      }
    }
    expect(opened(first).style.nodeLabel).toBe(original.style.nodeLabel);
    expect(first.doc.undirected).toBe(original.doc.undirected);
    // Only DOT has a way to say that a directed edge is drawn without its head.
    if (format === "dot" && !original.doc.undirected) {
      expect(opened(first).style.arrows).toBe(original.style.arrows);
    }
    if (format !== "graphml") {
      for (const [id, at] of placed(styled(original))) {
        const back = first.positions?.get(id);
        const digits = format === "gexf" ? 12 : 1;
        expect(back?.x).toBeCloseTo(at.x, digits);
        expect(back?.y).toBeCloseTo(at.y, digits);
      }
    }

    let last: ImportedGraph = first;
    for (let trip = 0; trip < 2; trip++) {
      last = await parseText(send(format, withWidth(opened(last))), `x.${format}`);
    }
    expect(last.doc).toEqual(first.doc);
  });

  test("workspace", async () => {
    const back = await parseText(send("workspace", original), "x.ngv.json");
    expect(back.doc).toEqual(original.doc);
  });

  test("csv", () => {
    const rows = readCsv(send("csv", original));
    const { columns } = original.doc.edges;
    expect(rows[0]).toEqual(columns.map((c) => c.name));
    expect(rows.slice(1)).toEqual(
      original.doc.edges.rows.map((r) => columns.map((c) => String(r[c.name] ?? ""))),
    );
  });
});

/**
 * CSV as any program reads it, taking off the apostrophe a spreadsheet would.
 * The app's own reader also works out types, which is parse.ts's to test.
 */
function readCsv(csv: string): string[][] {
  const rows: string[][] = [[]];
  for (const [, quoted, bare, end] of csv.matchAll(
    /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g,
  )) {
    const cell = quoted?.replace(/""/g, '"') ?? bare;
    rows[rows.length - 1].push(cell.replace(/^'(?=[=+\-@\t\r])/, ""));
    if (end === "") break;
    if (end !== ",") rows.push([]);
  }
  return rows;
}
