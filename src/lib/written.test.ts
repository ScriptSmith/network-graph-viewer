/**
 * Other columns chosen for the ends of the edges, after the file was read: they
 * are read again from what the file said, as if they had been the ends all along.
 */
import { describe, expect, test } from "vitest";
import type { GraphDoc, Mapping } from "../types";
import {
  deleteColumn,
  duplicateColumn,
  renameColumn,
  reorderColumns,
  retypeColumn,
  retypeLosses,
} from "./bulk";
import { buildDoc, presentWeights, withMapping } from "./doc";
import { deleteRows, renameNode, setCell } from "./edit";
import { applyChain, type FilterSpec } from "./filter";
import { applyStyle, buildBaseGraph } from "./graph";
import { parseWorkspace, writeWorkspace } from "./io/ngv";
import { toMetricGraph } from "./metrics";
import { EMPTY_OVERLAY, fileEnds, mergeWithOverlay, overlayFromJson, recordEdit } from "./overlay";
import { parseFile, parsePastedText } from "./parse";
import { DEFAULT_STYLE } from "../types";

const CSV = [
  "when,line,stop,next,w",
  "2024-01-05,red,1.10,1.1,0.50",
  "2024-01-06,red,1.1,2.0,1",
  "2024-01-07,blue,2.0,1.10,2",
  "",
].join("\n");

const opened = async (text = CSV) => buildDoc("x", (await parsePastedText(text)).tables[0]);

const between = (doc: GraphDoc, source: string, target: string): GraphDoc =>
  withMapping(doc, { ...doc.mapping, source, target } satisfies Mapping);

const cells = (doc: GraphDoc, column: string) => doc.edges.rows.map((row) => row[column]);
const typeOf = (doc: GraphDoc, name: string) =>
  doc.edges.columns.find((column) => column.name === name)?.type;
const saved = (doc: GraphDoc) =>
  writeWorkspace({
    doc,
    graph: null,
    style: DEFAULT_STYLE,
    chain: [],
    layout: "force",
    layoutParams: {},
    showIsolated: false,
    preventOverlap: false,
  });
const drawn = (doc: GraphDoc) =>
  buildBaseGraph(doc, { showIsolated: false })
    .nodes.map((node) => node.id)
    .sort();

test("a column that becomes an end is read as ids from what the file said", async () => {
  const doc = await opened();
  expect(cells(doc, "stop")).toEqual([1.1, 1.1, 2]);
  const picked = between(doc, "stop", "next");
  expect(cells(picked, "stop")).toEqual(["1.10", "1.1", "2.0"]);
  expect(typeOf(picked, "stop")).toBe("text");
  expect(drawn(picked)).toEqual(["1.1", "1.10", "2.0"]);
  // What isn't an end is as it was, and so is the document it came from.
  expect(cells(picked, "w")).toEqual([0.5, 1, 2]);
  expect(cells(doc, "stop")).toEqual([1.1, 1.1, 2]);
});

test("a column that stops being an end is read as the numbers in it", async () => {
  const doc = await opened("buyer,amount,seller\nann,1.50,bob\nbob,$20,cat\n");
  expect(doc.mapping).toMatchObject({ source: "buyer", target: "amount" });
  expect(cells(doc, "amount")).toEqual(["1.50", "$20"]);
  const picked = between(doc, "buyer", "seller");
  expect(cells(picked, "amount")).toEqual([1.5, 20]);
  expect(typeOf(picked, "amount")).toBe("number");
  expect(cells(between(picked, "buyer", "amount"), "amount")).toEqual(["1.50", "$20"]);
});

test("choosing them back and forth loses nothing, and only copies what changes", async () => {
  const doc = await opened();
  let there = doc;
  for (let i = 0; i < 3; i++) {
    there = between(there, "stop", "next");
    expect(cells(there, "next")).toEqual(["1.1", "2.0", "1.10"]);
    there = between(there, "when", "line");
    expect(cells(there, "next")).toEqual([1.1, 2, 1.1]);
  }
  expect(there.edges).toEqual(doc.edges);

  const words = await opened("a,b,c\nx,y,z\ny,z,x\n");
  expect(between(words, "b", "c").edges).toBe(words.edges);
});

test("an edited cell keeps what it was given, whichever way the column is read", async () => {
  const edited = setCell(await opened(), "edges", 0, "stop", 7.5);
  const picked = between(edited, "stop", "next");
  expect(cells(picked, "stop")).toEqual(["7.5", "1.1", "2.0"]);

  // Made into another node, a cell is that node's from then on.
  const merged = renameNode(picked, "1.10", "1.1");
  expect(cells(merged, "next")).toEqual(["1.1", "2.0", "1.1"]);
  const back = between(between(merged, "when", "line"), "stop", "next");
  expect(cells(back, "next")).toEqual(["1.1", "2.0", "1.1"]);
});

test("what is done to the columns and rows in between makes no difference", async () => {
  let doc = await opened();
  doc = renameColumn(doc, "edges", "stop", "here");
  doc = reorderColumns(doc, "edges", ["w", "here"]);
  doc = duplicateColumn(doc, "edges", "here");
  doc = deleteColumn(doc, "edges", "w");
  doc = deleteRows(doc, "edges", [1]);
  expect(cells(between(doc, "here", "next"), "here")).toEqual(["1.10", "2.0"]);
  expect(cells(between(doc, "here copy", "next"), "here copy")).toEqual(["1.10", "2.0"]);
});

test("a copy of a column has a text of its own", async () => {
  const doc = duplicateColumn(await opened(), "edges", "stop");
  // Reading one of them again must not take the text from the other.
  const picked = between(between(doc, "stop", "next"), "stop copy", "next");
  expect(cells(picked, "stop copy")).toEqual(["1.10", "1.1", "2.0"]);
  expect(cells(picked, "stop")).toEqual([1.1, 1.1, 2]);
  const own = setCell(doc, "edges", 0, "stop copy", 9);
  expect(cells(between(own, "stop copy", "stop"), "stop copy")).toEqual(["9", "1.1", "2.0"]);
  expect(cells(between(own, "stop copy", "stop"), "stop")).toEqual(["1.10", "1.1", "2.0"]);

  // Twice, and under a name that another column came with.
  let twice = await opened("when,line,stop,stop copy\n1,x,1.10,2.20\n2,y,1.1,2.2\n");
  twice = renameColumn(twice, "edges", "stop copy", "next");
  twice = duplicateColumn(duplicateColumn(twice, "edges", "stop"), "edges", "stop copy");
  const names = ["stop", "stop copy", "stop copy copy", "next"];
  for (const name of names) twice = between(twice, name, "line");
  for (const name of names) {
    const [first] = cells(between(twice, name, "line"), name);
    expect(first).toBe(name === "next" ? "2.20" : "1.10");
  }
});

test("a copy of a column of ids is one too, whatever the ends are", async () => {
  const text = "from,to,stop_id\na,b,$5\nb,c,$6\n";
  const doc = duplicateColumn(await opened(text), "edges", "stop_id");
  const turned = between(doc, "from", "stop_id");
  expect(cells(turned, "stop_id copy")).toEqual(["$5", "$6"]);
});

test("a type the user gave a column stays, and as text it is the file's own", async () => {
  const text = retypeColumn(await opened(), "edges", "stop", "text");
  expect(cells(text, "stop")).toEqual(["1.10", "1.1", "2.0"]);
  const left = between(between(text, "stop", "next"), "when", "line");
  expect(typeOf(left, "stop")).toBe("text");

  const overlay = recordEdit(EMPTY_OVERLAY, await opened(), text);
  expect(overlay.dirtyCells.size).toBe(0);
  expect(overlay.columnOps).toEqual([{ op: "retype", table: "edges", name: "stop", type: "text" }]);
});

test("floats that pandas made of one end match the other end, whichever they are", async () => {
  const text = "day,line,from_id,upto\n1,x,1,2.0\n2,x,2,3.0\n3,y,3,\n";
  const doc = await opened(text);
  expect(drawn(between(doc, "from_id", "upto"))).toEqual(["1", "2", "3"]);
  // Beside another column of them, or versions, they are what they say.
  const versions = await opened("a,b,c\n1,1.0,1.5\n2,2.0,2.0\n");
  expect(cells(versions, "b")).toEqual([1, 2]);
  expect(cells(between(versions, "b", "c"), "b")).toEqual(["1.0", "2.0"]);
});

test("the floats are settled again when the other end changes", async () => {
  // Neither column changes sides here: one was an end, and the other reads the same.
  const calls = await opened(
    "date,caller,callee\n2024-01-05,1.0,2\n2024-01-06,2.0,3\n2024-01-07,3.0,1\n",
  );
  expect(cells(calls, "caller")).toEqual(["1.0", "2.0", "3.0"]);
  expect(calls.mapping).toMatchObject({ source: "date", target: "caller" });
  const picked = between(calls, "caller", "callee");
  expect(drawn(picked)).toEqual(["1", "2", "3"]);
  expect(typeOf(picked, "caller")).toBe("number");

  // Beside words the ".0" is the file's own again.
  const trips = await opened("from,upto,line\n1.0,2,a1\n2.0,3,b2\n");
  expect(cells(trips, "from")).toEqual([1, 2]);
  const lines = between(trips, "from", "line");
  expect(cells(lines, "from")).toEqual(["1.0", "2.0"]);
  expect(cells(between(lines, "upto", "from"), "from")).toEqual([1, 2]);

  // And between columns that are ids by their names, whichever are the ends.
  const ids = await opened("a_id,b_id,c_id\nx,1.0,2\ny,2.0,3\n");
  expect(cells(ids, "b_id")).toEqual(["1.0", "2.0"]);
  expect(drawn(between(ids, "b_id", "c_id"))).toEqual(["1", "2", "3"]);
});

test("and in a workspace that was saved in between", async () => {
  const text = "from,upto,line\n1.0,2,a1\n2.0,3,b2\n";
  const saved = writeWorkspace({
    doc: await opened(text),
    graph: null,
    style: DEFAULT_STYLE,
    chain: [],
    layout: "force",
    layoutParams: {},
    showIsolated: false,
    preventOverlap: false,
  });
  const { doc } = parseWorkspace(saved, "x");
  expect(cells(doc, "from")).toEqual([1, 2]);
  expect(cells(between(doc, "from", "line"), "from")).toEqual(["1.0", "2.0"]);
});

test("part of a file keeps to what the whole of it said", async () => {
  const whole = await opened("from,upto,w\n1,2.0,3\n2,3.0,3\n3,3.5,4\n");
  expect(cells(whole, "upto")).toEqual(["2.0", "3.0", "3.5"]);
  const part = buildDoc(
    "x",
    { ...whole.edges, rows: whole.edges.rows.slice(0, 2) },
    { mapping: whole.mapping, isRead: true },
  );
  expect(cells(part, "upto")).toEqual(["2.0", "3.0"]);
  const detailed = withMapping(part, { ...part.mapping, attrs: ["w"] });
  expect(cells(detailed, "upto")).toEqual(["2.0", "3.0"]);
});

test("ids match those of a second sheet, and text among an Excel file's numbers", async () => {
  const { utils, write } = await import("xlsx");
  const book = utils.book_new();
  const sheet = (rows: unknown[][]) => utils.aoa_to_sheet(rows);
  utils.book_append_sheet(
    book,
    sheet([
      ["line", "day", "stop", "next"],
      ["red", 1, "1.10", "1.1"],
      ["red", 2, 3, "1.10"],
    ]),
    "Trips",
  );
  utils.book_append_sheet(
    book,
    sheet([
      ["Id", "zone"],
      ["1.10", "2.50"],
      ["1.1", 3],
      ["3", 4],
    ]),
    "Stops",
  );
  const bytes = write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  const { tables } = await parseFile(new File([bytes], "trips.xlsx"));
  const doc = buildDoc("x", tables[0], { nodes: tables[1] });
  expect(cells(doc, "stop")).toEqual([1.1, 3]);
  const picked = between(doc, "stop", "next");
  expect(drawn(picked)).toEqual(["1.1", "1.10", "3"]);
  expect(picked.nodes.rows.map((row) => row.zone)).toEqual([2.5, 3, 4, null, null, null]);
});

test("reading a column again is not an edit, and the edits there are still find their rows", async () => {
  const doc = await opened();
  const start = between(doc, "stop", "next");
  const edited = setCell(start, "edges", 0, "line", "green");
  let overlay = recordEdit(EMPTY_OVERLAY, start, edited);
  const turned = between(edited, "line", "next");
  overlay = recordEdit(overlay, edited, turned);
  expect(overlay.columnOps).toEqual([]);
  expect(overlay.dirtyCells.size).toBe(1);
  expect(cells(turned, "stop")).toEqual([1.1, 1.1, 2]);

  // The new file has the first row last, and one more.
  const [header, first, ...rest] = CSV.trimEnd().split("\n");
  const file = [header, ...rest, "2024-01-08,blue,2.0,1.1,3", first].join("\n");
  const [table] = (await parsePastedText(file)).tables;
  const incoming = buildDoc("x", table, { mapping: turned.mapping });
  const { doc: merged, report } = mergeWithOverlay(turned, overlay, incoming);
  expect(cells(merged, "line")).toEqual(["red", "blue", "blue", "green"]);
  expect(report).toMatchObject({ added: 1, editsKept: 1, keptExtras: 0 });
  expect(cells(between(merged, "stop", "next"), "stop")).toEqual(["1.1", "2.0", "2.0", "1.10"]);
});

test("an update reads every column as it was read, whatever the ends were in between", async () => {
  const steps = {
    rename: (doc: GraphDoc) => renameNode(doc, "1.10", "X"),
    ends: (source: string, target: string) => (doc: GraphDoc) => between(doc, source, target),
    copy: (name: string) => (doc: GraphDoc) => duplicateColumn(doc, "edges", name),
  };
  const { rename, ends, copy } = steps;
  for (const edits of [
    // Known by its text in the file, where that is not what is read out of it now.
    [ends("stop", "next"), rename, ends("when", "line")],
    [ends("stop", "next"), rename, ends("stop", "line")],
    [ends("stop", "line"), rename, ends("next", "line"), rename, ends("when", "line")],
    // An end of the user's own takes the place of one that is a column of the file's.
    [copy("stop"), ends("stop copy", "line")],
    [copy("stop"), ends("stop copy", "next"), rename],
    [copy("stop"), ends("stop copy", "next"), rename, ends("when", "line")],
  ]) {
    let doc = await opened();
    let overlay = EMPTY_OVERLAY;
    for (const edit of edits) {
      const next = edit(doc);
      overlay = recordEdit(overlay, doc, next);
      doc = next;
    }
    const incoming = await opened();
    const isThere = [doc.mapping.source, doc.mapping.target].every((name) =>
      incoming.edges.columns.some((column) => column.name === name),
    );
    const file = isThere ? between(incoming, doc.mapping.source, doc.mapping.target) : incoming;
    const once = mergeWithOverlay(doc, overlay, file);
    const twice = mergeWithOverlay(once.doc, once.overlay, file);
    for (const updated of [once.doc, twice.doc]) {
      expect(updated.edges.rows).toEqual(doc.edges.rows);
      const order = doc.edges.columns.map((column) => column.name);
      expect(reorderColumns(updated, "edges", order).edges.columns).toEqual(doc.edges.columns);
      expect(drawn(updated)).toEqual(drawn(doc));
      const picked = between(updated, "stop", "next");
      expect(picked.edges.rows).toEqual(between(doc, "stop", "next").edges.rows);
    }
  }
});

test("a saved workspace has the file's text with it, for the cells that need it", async () => {
  const before = setCell(await opened(), "edges", 1, "stop", 9);
  const overlay = recordEdit(EMPTY_OVERLAY, await opened(), before);
  const saved = writeWorkspace({
    doc: before,
    graph: null,
    style: DEFAULT_STYLE,
    chain: [],
    layout: "force",
    layoutParams: {},
    showIsolated: false,
    preventOverlap: false,
    edits: overlay,
  });
  const { doc, workspace } = parseWorkspace(saved, "x");
  expect(doc.edges).toEqual(before.edges);
  expect(cells(between(doc, "stop", "next"), "stop")).toEqual(["1.10", "9", "2.0"]);
  expect(overlayFromJson(workspace.edits!, doc)).toEqual(overlay);
  // Only the texts that a number doesn't give back.
  expect(JSON.parse(saved).doc.edges.columns[2].written).toEqual([
    [0, "1.10"],
    [2, "2.0"],
  ]);
});

test("and so does the table of nodes", async () => {
  const { tables } = await parsePastedText("Id,kind,zone\na,x,1.10\nb,y,2\n");
  const doc = buildDoc("x", (await parsePastedText("from,to\na,b\n")).tables[0], {
    nodes: tables[0],
  });
  expect(doc.nodes.rows.map((row) => row.zone)).toEqual([1.1, 2]);
  const saved = writeWorkspace({
    doc,
    graph: null,
    style: DEFAULT_STYLE,
    chain: [],
    layout: "force",
    layoutParams: {},
    showIsolated: false,
    preventOverlap: false,
  });
  const back = retypeColumn(parseWorkspace(saved, "x").doc, "nodes", "zone", "text");
  expect(back.nodes.rows.map((row) => row.zone)).toEqual(["1.10", "2"]);
});

test("texts that a rule gives back are not written one by one", async () => {
  const open = (cells: string[], delimiter = ";") =>
    opened(
      `from;to;w\n${cells.map((cell, i) => `a${i};b${i};${cell}`).join("\n")}\n`.replaceAll(
        ";",
        delimiter,
      ),
    );
  const column = (doc: GraphDoc) => JSON.parse(saved(doc)).doc.edges.columns[2];
  for (const [texts, form, written] of [
    [["1.50", "2.00", "0.25", "-10.10"], { decimals: 2, point: ".", group: "" }, undefined],
    [["1,234.50", "12.00", "-1,000,000.25"], { decimals: 2, point: ".", group: "," }, undefined],
    [["0,5", "12,25", "3"], { decimals: null, point: ",", group: "" }, undefined],
    [["1.234,50", "0,50", "7,00"], { decimals: 2, point: ",", group: "." }, undefined],
    // Those it gets wrong are written, whole numbers among them.
    [
      ["1.50", "2.50", "3", "+4.50", "$5.00"],
      { decimals: 2, point: ".", group: "" },
      [
        [2, "3"],
        [3, "+4.50"],
        [4, "$5.00"],
      ],
    ],
    // No rule is better than the number itself.
    [["1", "2", "3", "4.50"], undefined, [[3, "4.50"]]],
  ] as const) {
    const doc = await open([...texts], texts.some((text) => text.includes(",")) ? ";" : ",");
    expect(typeOf(doc, "w")).toBe("number");
    expect([column(doc).form, column(doc).written]).toEqual([form, written]);
    const back = parseWorkspace(saved(doc), "x").doc;
    expect(back.edges).toEqual(doc.edges);
    expect(cells(retypeColumn(back, "edges", "w", "text"), "w")).toEqual(texts);
    // An edited cell and an empty one are what they say there too.
    const edited = setCell(setCell(doc, "edges", 0, "w", 9), "edges", 1, "w", null);
    const again = parseWorkspace(saved(edited), "x").doc;
    expect(cells(retypeColumn(again, "edges", "w", "text"), "w")).toEqual([
      "9",
      null,
      ...texts.slice(2),
    ]);
  }
});

test("a workspace that lies about the text still opens", async () => {
  const lie = (column: Record<string, unknown>) =>
    parseWorkspace(
      JSON.stringify({
        format: "network-graph-viewer",
        version: 1,
        doc: {
          name: "x",
          edges: {
            name: "E",
            columns: [
              { name: "a", type: "text" },
              { name: "b", type: "text" },
              { name: "c", type: "number", ...column },
            ],
            rows: [{ a: "x", b: "y", c: 1 }],
          },
          nodes: { name: "N", columns: [{ name: "Id", type: "text" }], rows: [] },
          nodeIdColumn: "Id",
          mapping: { source: "a", target: "b", attrs: [] },
          nodesDeclared: false,
        },
      }),
      "x",
    ).doc;
  const text = { key: "c", id: false, delimiter: "," };
  for (const column of [
    { text: 3 },
    { text: { key: 3, id: false } },
    { text, written: "1.0" },
    { text, form: "2" },
    { text, form: { decimals: 1e9, point: ".", group: "" } },
    { text, form: { decimals: 2, point: "<b>", group: 7 } },
    { text, written: [null, [0], [5, "1.0"], ["length", "1.0"], ["0", 7], [0, { a: 1 }]] },
  ]) {
    expect(drawn(between(lie(column), "a", "c"))).toEqual(["1", "x"]);
  }
});

/** What a column of amounts can look like in a file, and what each of its cells comes to. */
const AMOUNTS: [what: string, cells: string[], delimiter: string, numbers: (number | null)[]][] = [
  ["dollars", ["$20", "-$5", "$1.50", "7", ""], ",", [20, -5, 1.5, 7, null]],
  ["percentages", ["5.50%", "12 %", "0.5%", "3", "1%"], ",", [0.055, 0.12, 0.005, 3, 0.01]],
  ["thousands", ["1,234.50", "2,000", "$3,500", "12", "n/a"], "\t", [1234.5, 2000, 3500, 12, null]],
  ["quoted thousands", ['"1,234"', '"20,000"', "5", "6", "7"], ",", [1234, 20000, 5, 6, 7]],
  ["decimal commas", ["0,8", "1,25", "3", "12,5", "4"], ";", [0.8, 1.25, 3, 12.5, 4]],
  [
    "dots that group",
    ["1.234,56", "1.234", "7,5", "2.000.000", "9"],
    ";",
    [1234.56, 1234, 7.5, 2e6, 9],
  ],
  ["decimals", ["1.10", "1.1", "2.0", "-3.50", "n/a"], ",", [1.1, 1.1, 2, -3.5, null]],
];

const RANGES: [min: number | null, max: number | null][] = [
  [null, null],
  [1, null],
  [null, 5],
  [0.05, 1500],
  [1234, 1234.56],
];

describe.each(AMOUNTS)("a column of %s", (_, cellsOf, delimiter, numbers) => {
  const rows = cellsOf.map((cell, i) => ["abcde"[i], "vwxyz"[i], cell].join(delimiter));
  const text = [["day", "line", "amount"].join(delimiter), ...rows, ""].join("\n");
  /** The document with its amounts read as numbers, as ids, as numbers again and as text. */
  const readings = async () => {
    const plain = await opened(text);
    expect(cells(plain, "amount").map((cell) => (cell === "n/a" ? null : cell))).toEqual(numbers);
    const asEnd = between(plain, "day", "amount");
    const later = between(asEnd, "day", "line");
    const asText = retypeColumn(plain, "edges", "amount", "text");
    const reopened = (doc: GraphDoc) => parseWorkspace(saved(doc), "x").doc;
    expect(reopened(asText).edges.columns).toEqual(asText.edges.columns);
    /** What these steps led to, once the same file has been read again under it. */
    const updated = async (...steps: GraphDoc[]) => {
      const overlay = steps
        .slice(1)
        .reduce((held, step, i) => recordEdit(held, steps[i], step), EMPTY_OVERLAY);
      const last = steps.at(-1)!;
      const { source, target } = fileEnds(overlay.columnOps, last.mapping)!;
      const { doc } = mergeWithOverlay(last, overlay, between(await opened(text), source, target));
      expect(doc.edges.columns).toEqual(last.edges.columns);
      return doc;
    };
    return {
      plain,
      asEnd,
      later,
      asText,
      asEndLater: reopened(asEnd),
      asEndUpdated: await updated(plain, asEnd),
      laterUpdated: await updated(plain, asEnd, later),
      asTextUpdated: await updated(plain, asText),
    };
  };
  const kept = (doc: GraphDoc, step: FilterSpec) => {
    const chain = [{ id: "a", enabled: true, ...step }];
    const { graph } = applyChain(doc, chain, { showIsolated: true });
    return doc.edges.rows.flatMap((row, i) => (graph.rows.includes(row) ? [i] : []));
  };

  test("is filtered by the same amounts however it is read", async () => {
    for (const doc of Object.values(await readings())) {
      // A row whose amount is blank is no edge while the amount is an end.
      const isEdge = (i: number) => doc.edges.rows[i][doc.mapping.target] !== null;
      for (const [min, max] of RANGES) {
        const inside = numbers.flatMap((n, i) =>
          n !== null && isEdge(i) && (min ?? -Infinity) <= n && n <= (max ?? Infinity) ? [i] : [],
        );
        const range = { table: "edges", column: "amount", min, max } as const;
        expect(kept(doc, { kind: "timewindow", ...range })).toEqual(inside);
        const op = { kind: "range", min, max } as const;
        expect(kept(doc, { kind: "column", table: "edges", column: "amount", op })).toEqual(inside);
      }
    }
  });

  test("has a copy that is filtered the same, before an update and after", async () => {
    const { plain, asEnd } = await readings();
    const op = { kind: "range", min: 1, max: null } as const;
    for (const doc of [plain, asEnd]) {
      const copied = duplicateColumn(doc, "edges", "amount");
      const fresh = between(await opened(text), doc.mapping.source, doc.mapping.target);
      const { doc: updated } = mergeWithOverlay(
        copied,
        recordEdit(EMPTY_OVERLAY, doc, copied),
        fresh,
      );
      for (const held of [copied, updated]) {
        const by = (column: string) => kept(held, { kind: "column", table: "edges", column, op });
        expect(by("amount copy")).toEqual(by("amount"));
      }
    }
  });

  test("weighs the edges and sets their width the same", async () => {
    const weighed = (doc: GraphDoc) => {
      const base = buildBaseGraph(doc);
      const style = { ...DEFAULT_STYLE, edgeWidth: "column:amount", nodeSize: "cell:amount" };
      const { links, nodes } = applyStyle(base, doc, style);
      const { weight } = toMetricGraph(base, presentWeights(doc, { weightColumn: "amount" }));
      return {
        widths: links.map((link) => link.weight),
        weights: [...weight],
        sizes: nodes.map((node) => node.radius),
      };
    };
    const { plain, asEnd, asEndLater, asEndUpdated, ...others } = await readings();
    const now = weighed(plain);
    expect(now.widths).toEqual(numbers);
    for (const doc of Object.values(others)) expect(weighed(doc)).toEqual(now);
    const filled = numbers.filter((_, i) => cellsOf[i] !== "");
    for (const doc of [asEnd, asEndLater, asEndUpdated]) {
      expect(weighed(doc).widths).toEqual(filled);
      expect(weighed(doc).weights).toEqual(filled.map((n) => (n === null || n < 0 ? NaN : n)));
    }
  });

  test("is given back as numbers when it is made text and then numbers", async () => {
    const { asEnd, asText } = await readings();
    for (const doc of [asEnd, asText]) {
      expect(retypeLosses(doc.edges, "amount", "number")).toBe(cellsOf.includes("n/a") ? 1 : 0);
    }
  });
});
