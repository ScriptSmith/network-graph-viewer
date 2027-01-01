/**
 * What a file or a paste becomes: the cells as they were written, typed by
 * column, and the role inference on top. That census is strict enough that a
 * wrong role never comes out of it, since the role decides which affordances
 * hang on every cell.
 */
import { afterEach, describe, expect, test } from "vitest";
import type { CellValue, Row } from "../types";
import { buildDoc } from "./doc";
import { buildBaseGraph } from "./graph";
import { parseText, toCsv } from "./io";
import { asTime, inferColumns, parseFile, readText, textLayout } from "./parse";
import { formatTime, timeColumns, timeValues } from "./timeline";

const rows: Row[] = [
  {
    Paint: "#b7410e",
    Site: "https://example.test/a",
    Pic: "https://example.test/a.png",
    Markup: "<svg viewBox='0 0 1 1'></svg>",
    Note: "likes red",
    Count: 3,
  },
  {
    Paint: "steelblue",
    Site: "https://example.test/b",
    Pic: "https://example.test/b.svg?v=2",
    Markup: "<svg viewBox='0 0 2 2'></svg>",
    Note: "red again",
    Count: 4,
  },
];

test("colors, links, image links and inline markup each earn their role", () => {
  const byName = new Map(
    inferColumns(rows, ["Paint", "Site", "Pic", "Markup", "Note", "Count"]).map((c) => [c.name, c]),
  );
  expect(byName.get("Paint")?.role).toBe("color");
  expect(byName.get("Site")?.role).toBe("url");
  expect(byName.get("Pic")?.role).toBe("image");
  expect(byName.get("Markup")?.role).toBe("image");
  expect(byName.get("Note")?.role).toBeUndefined();
  expect(byName.get("Count")?.role).toBeUndefined();
});

test("a column that is only mostly colors earns nothing", () => {
  const mixed: Row[] = [
    { Paint: "#b7410e" },
    { Paint: "#3987e5" },
    { Paint: "#e2762f" },
    { Paint: "reddish" },
  ];
  const [paint] = inferColumns(mixed, ["Paint"]);
  expect(paint.role).toBeUndefined();
});

test("one lonely value is not a census", () => {
  const [pic] = inferColumns([{ Pic: "https://example.test/a.png" }], ["Pic"]);
  expect(pic.role).toBeUndefined();
});

const open = async (text: string, name = "edges.csv") => {
  const { doc } = await parseText(text, name);
  return {
    doc,
    types: Object.fromEntries(doc.edges.columns.map((c) => [c.name, c.type])),
    rows: doc.edges.rows.map((row) => Object.values(row)),
    nodes: doc.nodes.rows.map((row) => row[doc.nodeIdColumn]),
  };
};

describe("delimited text", () => {
  test("ids reach the graph as they were written", async () => {
    const { doc, nodes } = await open(
      [
        "source,target",
        "1234567890123456789,00042",
        "1234567890123456788,42",
        "1-2,2024-01-15",
        "1e5,100000",
      ].join("\n"),
    );
    expect(nodes).toEqual([
      "1234567890123456789",
      "00042",
      "1234567890123456788",
      "42",
      "1-2",
      "2024-01-15",
      "1e5",
      "100000",
    ]);
    const graph = buildBaseGraph(doc);
    expect(graph.nodes).toHaveLength(8);
    expect(graph.links).toHaveLength(4);
  });

  test("one odd id far down the file does not cost the others their identity", async () => {
    const lines = Array.from({ length: 500 }, (_, i) => `${i},${i + 1}`);
    const { nodes } = await open(["source,target", ...lines, "007,7"].join("\n"));
    expect(nodes).toHaveLength(502);
    expect(nodes).toContain("007");
  });

  test("plain whole numbers are still numbers, and the same nodes at both ends", async () => {
    const { types, rows, nodes } = await open("source,target,weight\n0,1,3\n1,b,0.50\n");
    expect(types).toEqual({ source: "number", target: "text", weight: "number" });
    expect(rows).toEqual([
      [0, "1", 3],
      [1, "b", 0.5],
    ]);
    expect(nodes).toEqual(["0", "1", "b"]);
  });

  test("an end that pandas turned into floats still meets the other", async () => {
    const { nodes } = await open("source,target\n1,2.0\n2,3.0\n3,\n");
    expect(nodes).toEqual(["1", "2", "3"]);
  });

  test("the ends of an edge are read alike wherever their columns are", async () => {
    const { nodes } = await open("date,src,dst\n2024-01-01,1.0,2.0\n2024-01-02,2.0,1.0\n");
    expect(nodes).toEqual(["1.0", "2.0"]);
  });

  test("version numbers are not mistaken for that", async () => {
    const { nodes } = await open("source,target\n1.0,2.0\n2.0,2.1\n1,1.10\n");
    expect(nodes).toEqual(["1.0", "2.0", "2.1", "1", "1.10"]);
  });

  test("a semicolon file has decimal commas, and a comma file does not", async () => {
    expect((await open("source;target;w\na;b;0,8\nc;d;1,25\n")).rows).toEqual([
      ["a", "b", 0.8],
      ["c", "d", 1.25],
    ]);
    expect((await open('source,target,w\na,b,"0,8"\nc,d,"1,25"\n')).rows).toEqual([
      ["a", "b", "0,8"],
      ["c", "d", "1,25"],
    ]);
  });

  test("dates stay text, and the timeline is offered for them", async () => {
    const { doc, rows } = await open("source,target,met\nann,bob,2024-01-15\nbob,cat,2024-02-01\n");
    expect(rows[0]).toEqual(["ann", "bob", "2024-01-15"]);
    expect(timeColumns(doc)).toEqual([{ table: "edges", column: "met", dates: true }]);
  });

  test("true and false become booleans", async () => {
    const { types, rows } = await open("source,target,ok\na,b,TRUE\nb,c,false\n");
    expect(types.ok).toBe("bool");
    expect(rows.map((r) => r[2])).toEqual([true, false]);
  });

  test("the apostrophe our own export guards a cell with is taken off again", async () => {
    const columns = ["source", "target", "note"];
    const rows = [
      { source: "@alice", target: "-bob", note: "=1+1" },
      { source: "'tis", target: "+a", note: "'quoted'" },
    ];
    const { doc, nodes } = await open(toCsv(columns, rows));
    expect(nodes).toEqual(["@alice", "-bob", "'tis", "+a"]);
    expect(doc.edges.rows).toEqual(rows);
  });

  test("a formula that only quotes its digits is those digits", async () => {
    const { nodes } = await open('source,target\n="00042","=""007"""\n');
    expect(nodes).toEqual(["00042", "007"]);
  });

  test("a spreadsheet error is a blank rather than a node", async () => {
    expect((await open("source,target\na,#N/A\n#REF!,b\n")).nodes).toEqual(["a", "b"]);
  });

  test.each([
    ["numbers", "1\t2\n2\t3"],
    ["padded ids", "001\t002\n002\t003"],
    ["dates", "ann\tbob\t15-Jan-24\nbob\tcat\t16-Jan-24"],
    ["dates in full", "ann\tbob\tMon Jan 15 2024\nbob\tcat\tTue Jan 16 2024"],
    ["timestamps", "ann\tbob\t2024-01-15T09:30:00Z\nbob\tcat\t2024-01-16T09:30:00Z"],
    ["amounts", "ann\tbob\t$5\nbob\tcat\t$6"],
    ["truth values", "ann\tbob\tTRUE\nbob\tcat\tTRUE"],
  ])("cells pasted without a header keep their first row: %s", async (_, text) => {
    const { doc, rows } = await open(text, "Pasted data");
    expect(rows).toHaveLength(2);
    expect(doc.edges.columns[0].name).toBe("Column A");
  });

  test("tabs separate the cells, however many commas there are in them", async () => {
    const pasted = "Person\tBoss\nSmith, John\tDoe, Jane\nDoe, Jane\tPoe, Ed, Jr\n";
    expect((await open(pasted, "Pasted data")).rows).toEqual([
      ["Smith, John", "Doe, Jane"],
      ["Doe, Jane", "Poe, Ed, Jr"],
    ]);
    // A stray tab in a file separated by commas is part of a cell.
    expect((await open("source,target,note\na,b,x\ty\nb,c,z\n")).rows[0]).toEqual([
      "a",
      "b",
      "x\ty",
    ]);
  });

  test.each([
    ["bars", "from|to\nSmith, John|Doe, Jane\nDoe, Jane|Roe, Ann\n", ["Doe, Jane", "Roe, Ann"]],
    [
      "bars, with no header",
      "Smith, John|Doe, Jane\nDoe, Jane|Roe, Ann\n",
      ["Doe, Jane", "Roe, Ann"],
    ],
    [
      "semicolons",
      "Name;Boss;Note\nSmith, John;Doe, Jane;a, b, c\nDoe, Jane;Roe, Ann;d\n",
      ["Doe, Jane", "Roe, Ann", "d"],
    ],
    [
      "tabs, not as many on every line",
      "Smith, John\tDoe, Jane\nDoe, Jane\tRoe, Ann\tx\n",
      ["Doe, Jane", "Roe, Ann", "x"],
    ],
    [
      "semicolons between names with no space in them",
      "from;to\nSmith,John;Doe,Jane\nDoe,Jane;Roe,Ann\n",
      ["Doe,Jane", "Roe,Ann"],
    ],
  ])("commas in the cells do not separate them: %s", async (_, text, last) => {
    expect((await open(text)).rows.at(-1)).toEqual(last);
    expect((await open(text, "Pasted data")).rows.at(-1)).toEqual(last);
  });

  test.each([
    ["spaces after them", "ann, bob, red\nbob, cat, blue\n"],
    ["a list in a cell", "from,to,tags\nann,bob,x;y;z;w\nbob,cat,u;v;w;x;y\n"],
    ["a list in every last cell", "ann,x;y\nbob,z;w\n"],
    ["a list in a cell, and spaces after them", "from, to, tags\nann, bob, x|y\nbob, cat, u|v\n"],
    ["a title over them", "Friends; 2024\nann,bob\nbob,cat\n"],
    ["a short row", "from,to,tags\nann,bob,x|y|z|w\nbob\n"],
    ["spaces after them, and a list at the end", "Ann, Bob, a;b\nBob, Cat, c;d\n"],
    ["spaces after them, and a list at the end of two", "Ann, a|b\nBob, c|d\n"],
    ["numbers beside them", "A|1, B|2, 3\nB|2, C|3, 4\n"],
    ["spaces after them, and lines that end in another", "a, b;\nb, c;\nc, a;\n"],
    ["spaces after them, and longer or shorter lists", "a, b|c, d\nb, c|d|e, f\n"],
  ])("commas separate the cells: %s", async (_, text) => {
    expect((await textLayout(text)).delimiter).toBe(",");
  });

  test.each([
    // DataFrame.to_csv and R's write.csv leave the name of the row numbers out.
    [",source,target\n0,a,b\n1,b,c\n", ["Column A", "source", "target"]],
    ['"","person","friend"\n"1","a","b"\n"2","b","c"\n', ["Column A", "person", "friend"]],
    ["source,,target\na,x,b\nb,y,c\n", ["source", "Column B", "target"]],
  ])("a header with one name missing is still a header: %j", async (text, names) => {
    const { doc, rows } = await open(text);
    expect(doc.edges.columns.map((c) => c.name)).toEqual(names);
    expect(rows).toHaveLength(2);
  });

  test("row numbers with no name over them are not an end of the edges", async () => {
    const { doc, types, nodes } = await open(",person,friend\n0,1.10,1.1\n1,1.1,2.0\n");
    expect(doc.mapping).toEqual({ source: "person", target: "friend", attrs: ["Column A"] });
    expect(types).toEqual({ "Column A": "number", person: "text", friend: "text" });
    expect(nodes).toEqual(["1.10", "1.1", "2.0"]);

    // DataFrame.to_excel leaves the cell over them empty.
    const cells = [
      [null, "person", "friend"],
      [0, "ann", "bob"],
    ];
    const { tables } = await parseFile(new File([await workbook({ Links: cells })], "a.xlsx"));
    expect(buildDoc("a", tables[0]).mapping).toMatchObject({ source: "person", target: "friend" });

    // With no names at all there is nothing to go by but the order.
    const bare = await open("1\tann\tbob\n2\tbob\tcat", "Pasted data");
    expect(bare.doc.mapping).toMatchObject({ source: "Column A", target: "Column B" });
  });

  test("a row of names with a hole in it is still a row", async () => {
    expect((await open("ann\t\tbob\nbob\tclose\tcat", "Pasted data")).rows).toHaveLength(2);
    expect((await open("\tbob\nbob\tcat\ncat\tann", "Pasted data")).rows).toHaveLength(3);
    expect((await open("\t\tbob\nbob\tclose\tcat", "Pasted data")).rows).toHaveLength(2);
  });

  test("names with digits in them are still a header", async () => {
    const { doc } = await open("Person 1\tPerson 2\tMay visits\nann\tbob\t3", "Pasted data");
    expect(doc.edges.columns.map((c) => c.name)).toEqual(["Person 1", "Person 2", "May visits"]);
  });
});

describe("plain edge lists", () => {
  test("comments a download opens with are not edges, and can name the columns", async () => {
    // The opening of SNAP's p2p-Gnutella08.txt.
    const { doc, rows, nodes } = await open(
      "# Directed graph (each unordered pair of nodes is saved once): p2p-Gnutella08.txt \n" +
        "# Directed Gnutella P2P network from August 8 2002\n" +
        "# Nodes: 6301 Edges: 20777\n# FromNodeId\tToNodeId\n0\t1\n0\t2\n3\t0\n",
      "p2p-Gnutella08.txt",
    );
    expect(rows).toEqual([
      [0, 1],
      [0, 2],
      [3, 0],
    ]);
    expect(nodes).toEqual(["0", "1", "2", "3"]);
    expect(doc.mapping).toMatchObject({ source: "FromNodeId", target: "ToNodeId" });
  });

  test("KONECT's percent signs are comments too, over a list separated by spaces", async () => {
    const { rows } = await open("% sym unweighted\n% 78 34 34\n1 2 \n1 3 \n2 3 \n", "out.txt");
    expect(rows).toEqual([
      [1, 2],
      [1, 3],
      [2, 3],
    ]);
  });

  test("a header that starts with a hash is still the header", async () => {
    const { doc, rows } = await open("#node1\tnode2\tscore\nTP53\tMDM2\t0.999\n", "string.tsv");
    expect(doc.edges.columns.map((c) => c.name)).toEqual(["node1", "node2", "score"]);
    expect(rows).toEqual([["TP53", "MDM2", 0.999]]);
  });

  test.each([
    ["# of calls,from,to\n5,Ann,Bob\n", ["# of calls", "from", "to"]],
    ["# of calls\tfrom\tto\n5\tAnn\tBob\n", ["# of calls", "from", "to"]],
    ["#calls,from,to\n5,Ann,Bob\n", ["#calls", "from", "to"]],
    ["% owned,owner,company\nAnn,Bob,Cy\n", ["% owned", "owner", "company"]],
    ["#,source,target\n1,Ann,Bob\n", ["#", "source", "target"]],
    ["#\tsource\ttarget\n1\tAnn\tBob\n", ["#", "source", "target"]],
    // What numpy.savetxt writes, with commas and with its usual spaces.
    ["# source,target\n1,2\n", ["source", "target"]],
    ["# u v w\n1 2 0.5\n", ["u", "v", "w"]],
    ["# Two people\n# FromName ToName\nann bob\n", ["FromName", "ToName"]],
  ])("a mark in front of the header does not cost the file its header: %j", async (text, names) => {
    const { doc, rows } = await open(text, "calls.txt");
    expect(doc.edges.columns.map((c) => c.name)).toEqual(names);
    expect(rows).toHaveLength(1);
  });

  test("a remark with as many commas as the data is still one above a header", async () => {
    const { rows, nodes } = await open("# By Smith, John\nsource,target\nann,bob\n");
    expect(rows).toHaveLength(1);
    expect(nodes).toEqual(["ann", "bob"]);
  });

  test.each(["% sym unweighted\n1 2\n2 3\n", "% sym\n% 78 34\n1 2\n2 3\n", "# 78 34\n1 2\n2 3\n"])(
    "what a list separated by spaces says about itself is not an edge: %j",
    async (text) => {
      const { doc, rows } = await open(text, "out.txt");
      expect(doc.edges.columns.map((c) => c.name)).toEqual(["Column A", "Column B"]);
      expect(rows).toEqual([
        [1, 2],
        [2, 3],
      ]);
    },
  );

  test.each([
    ["all of them", "#cats,#dogs\n#cats,#pets\n#dogs,#pets\n", 2],
    ["the first few", "#cats,#dogs\n#cats,#pets\nbirds,#pets\n", 2],
    ["under a header", "source,target\n#cats,#dogs\n#cats,#pets\n", 2],
    ["between spaces", "#cats #dogs\n#cats #pets\nbirds #pets\n", 3],
    ["with numbers", "# 1,ann,bob\n# 2,bob,cat\n3,cat,ann\n", 3],
  ])("hashtags are rows, not comments: %s", async (_, text, edges) => {
    expect((await open(text)).rows).toHaveLength(edges);
  });

  test("runs of spaces separate the cells when nothing else does", async () => {
    const { types, rows } = await open(
      'source  target   weight\nann     bob      0.5\n"Jo Li" ann      1.25\n',
      "links.txt",
    );
    expect(types).toEqual({ source: "text", target: "text", weight: "number" });
    expect(rows).toEqual([
      ["ann", "bob", 0.5],
      ["Jo Li", "ann", 1.25],
    ]);
  });

  test("a list of names without a header does not lose its first edge", async () => {
    expect((await open("ann bob\nbob cat\ncat ann\n", "links.txt")).rows).toHaveLength(3);
    // Neither do names that have the word for an end somewhere inside them.
    expect((await open("Fairchild Adams\nAdams Sourceman\n", "links.txt")).rows).toHaveLength(2);
    // networkx.write_edgelist puts the data of each edge after it.
    expect((await open("ann bob {}\nbob cat {}\n", "nx.edgelist")).rows).toHaveLength(2);
    // Here the first line does show itself to be names: there are numbers under it.
    expect((await open("a b n\nann bob 3\nbob cat 4\n", "links.txt")).rows).toHaveLength(2);
  });

  test("spaces inside cells stay inside them", async () => {
    const pasted = "Person\tManager\nAda Lovelace\tGrace Hopper\nAlan Turing\tAda Lovelace";
    expect((await open(pasted, "Pasted data")).nodes).toEqual([
      "Ada Lovelace",
      "Grace Hopper",
      "Alan Turing",
    ]);
    expect((await open("a b,c d\ne f,g h")).nodes).toEqual(["e f", "g h"]);
  });

  test.each(["one two", "a sentence of words\nand another one", "word\nword"])(
    "prose is not an edge list: %j",
    async (text) => {
      await expect(open(text, "Pasted data")).rejects.toThrow(/has one column/);
    },
  );
});

describe("a quote that opens a cell and is never closed", () => {
  const cells = async (text: string, name?: string) => (await open(text, name)).rows;
  /** 300 rows, but for the ones that are given. */
  const list = (given: Record<number, string>) =>
    ["from,to,size", ...Array.from({ length: 300 }, (_, i) => given[i] ?? `a${i},b${i},x`)].join(
      "\n",
    );

  test("is part of its cell in a file with no cells in quotes", async () => {
    const read = await cells(list({ 100: 'a,b,"5 inch pipe' }));
    expect(read).toHaveLength(300);
    expect(read[100]).toEqual(["a", "b", '"5 inch pipe']);
    // The next quote of any kind used to be taken for the one that closes it.
    for (const next of ['c,d,6"', 'c,d,5" pipe', 'c,d,"6 inch pipe', 'c,d,the "best" pipe']) {
      const both = await cells(list({ 100: 'a,b,"5 inch pipe', 200: next }));
      expect(both).toHaveLength(300);
      expect(both[200]).toEqual(next.split(","));
    }
    const sizes = [
      ['"5 inch', '"6 inch'],
      ['"5 inch', '6" x'],
    ];
    expect(await cells(["from,to", ...sizes, "a,b"].join("\n"))).toEqual([...sizes, ["a", "b"]]);
    // Rows need not be as long as the header, nor the header be without quotes.
    const { doc, rows } = await open('"from, or by","to","w\na,"b\nc,d,1\n');
    const names = (of: typeof doc) => of.edges.columns.map((column) => column.name);
    expect(names(doc)).toEqual(["from, or by", "to", '"w']);
    expect(names((await open('"from,to\na,b\nc,d\n')).doc)).toEqual(['"from', "to"]);
    expect(rows).toEqual([
      ["a", '"b', null],
      ["c", "d", 1],
    ]);
  });

  test.each([
    ["before it", { 7: '"Smith, John",b,x' }],
    ["after it", { 200: '"Smith, John",b,x' }],
    ["after it, over two lines", { 200: 'c,d,"x\ny"' }],
  ])("is pointed out by its line when there is a cell in quotes %s", async (_where, quoted) => {
    const text = list({ 100: 'a,b,"5 inch pipe', ...quoted });
    const said = 'Line 102 of "edges.csv" opens a quote that is never closed.';
    await expect(open(text)).rejects.toThrow(said);
    await expect(open(text.replaceAll("\n", "\r\n"))).rejects.toThrow(said);
    await expect(open(`# from\n# somewhere\n${text}`)).rejects.toThrow("Line 104 of");
  });

  test("survives a paste, and so does an inch mark anywhere else", async () => {
    const paste = (rows: string[][]) =>
      cells(rows.map((row) => row.join("\t")).join("\r\n"), "Pasted data");
    const rows = [
      ["ann", '5" pipe'],
      ['"5 inch pipe', "bob"],
      ['"5 inch pipe', '"6 inch pipe'],
      // Closed, it would seem, if a tab could be part of a cell.
      ["bob", '6"'],
      ['"', '""quoted"" twice'],
      ['"5 inch', '6"'],
      ["cat", "ann"],
    ];
    expect(await paste([["from", "to"], ...rows])).toEqual(rows);
    for (const row of rows) expect(await paste([["from", "to"], row, row])).toEqual([row, row]);
    // With no header, the first quote can hide every tab there is.
    const bare = [['"5 inch pipe', 1], ...rows.slice(1)];
    expect(await paste(bare.map((row) => row.map(String)))).toEqual(
      bare.map(([size, to]) => [size, String(to)]),
    );
  });

  test("is told from the quotes round a copied cell with a line break in it", async () => {
    const copied = 'from\tto\r\nann\t"bob\nsmith"\r\n"5"" pipe\n\n6"" pipe"\tcat\r\n';
    const rows = [
      ["ann", "bob\nsmith"],
      ['5" pipe\n\n6" pipe', "cat"],
    ];
    expect(await cells(copied, "Pasted data")).toEqual(rows);
    expect(await cells('from,to\n"Smith, Ann\nLee",bob\n')).toEqual([["Smith, Ann\nLee", "bob"]]);
    // Addresses, which have a comma on the last line, and here and there more.
    expect(
      await cells('id,to\n1,"12 Main St\nSpringfield, IL"\n2,"3 High St\n\nUnit 4, X"'),
    ).toEqual([
      [1, "12 Main St\nSpringfield, IL"],
      [2, "3 High St\n\nUnit 4, X"],
    ]);
    // What people write in quotes: the last three are one inside, and the end.
    const speech = 'who,said\nann,"""Yes,"""\nbob,"He said ""no,""\n""but,"""\ncat,"\n"\n';
    expect(await cells(speech)).toEqual([
      ["ann", '"Yes,"'],
      ["bob", 'He said "no,"\n"but,"'],
      ["cat", "\n"],
    ]);
  });

  test("is part of its word in a list separated by spaces", async () => {
    expect(await cells('a "5\nb "c d"\n"e f\n')).toEqual([
      ["a", '"5'],
      ["b", "c d"],
      ['"e', "f"],
    ]);
  });
});

describe("spaces around a quoted cell", () => {
  const read = async (text: string) =>
    (await parseFile(new File([text], "x.csv"))).tables[0].rows.map((row) => Object.values(row));

  test("are not part of it, and the quotes still hold it together", async () => {
    const text = 'from, "to where", w\na, "Smith, John" , 1\n "b ""c""",  "d\n, "" e", 2\n';
    expect(await read(text)).toEqual([
      ["a", "Smith, John", 1],
      ['b "c"', 'd\n, " e', 2],
    ]);
    expect(await read('from\tto\na\t "b\tc"\n')).toEqual([["a", "b\tc"]]);
    expect(await read('sep=^\nfrom^to\na^ "b^c"\n')).toEqual([["a", "b^c"]]);
  });

  test("stay where the quotes are not around a cell", async () => {
    expect(await read('from,to\na "b",5" pipe\n"x, ""y"", ",6" pipe\n')).toEqual([
      ['a "b"', '5" pipe'],
      ['x, "y", ', '6" pipe'],
    ]);
    // Taken for the start of a cell, the first would swallow the rows below.
    expect(await read('from,to\na, "b\nc, "d" e\nf,g\n')).toEqual([
      ["a", ' "b'],
      ["c", ' "d" e'],
      ["f", "g"],
    ]);
  });
});

describe("how a text is laid out", () => {
  test.each([
    ["source,target\na,b\n", 1],
    ["1,2\n2,3\n", 0],
    ["# web\r\n# from\tto\r\n1\t2\r\n", 2],
    ["% sym\n\n1 2\n3 4\n", 2],
    ["\n\nfrom to\n1 2\n3 4\n", 3],
    ["sep=;\nsource;target\na;b\n", 2],
    // The break inside the name is not the end of the line.
    ['"the\nsource",target\na,b\n', 1],
    // A remark that is a row stays one, blank lines before it and all.
    ["# tags\r\n\r\n#1,#2\r\n#2,#3\r\n4,#1\r\n", 2],
  ])("%j has its first row after %i lines", async (text, skip) => {
    expect((await textLayout(text)).skip).toBe(skip);
  });

  test("the names, and what is between the cells", async () => {
    expect(await textLayout("# from to\n1 2\n")).toEqual({
      names: ["from", "to"],
      delimiter: "\t",
      spaced: true,
      skip: 1,
    });
    expect(await textLayout("1|2|3\n4|5\n")).toMatchObject({
      names: ["Column A", "Column B", "Column C"],
      delimiter: "|",
      spaced: false,
    });
  });
});

describe("files whose extension says nothing", () => {
  const text = "source\ttarget\tref\nZoë\tJosé\t007\n";
  const expected = { source: "Zoë", target: "José", ref: "007" };

  test("text is read as UTF-8, and typed like any other", async () => {
    const dataset = await parseFile(new File([text], "links.tab"));
    expect(dataset.tables[0].rows).toEqual([expected]);
  });

  test("so is text wearing a spreadsheet's extension", async () => {
    const dataset = await parseFile(new File([text], "export.xls"));
    expect(dataset.tables[0].rows).toEqual([expected]);
  });

  test("text in Excel's two other encodings is recognised", async () => {
    const codes = Uint16Array.from(text, (c) => c.charCodeAt(0));
    const utf16 = new File([Uint8Array.of(0xff, 0xfe), codes], "a.tab");
    expect((await parseFile(utf16)).tables[0].rows).toEqual([expected]);
    const latin = new File([Uint8Array.from(codes)], "b.tab");
    expect((await parseFile(latin)).tables[0].rows).toEqual([expected]);
    // The same bytes under a name the app opens as text.
    expect(await readText(utf16)).toBe(text);
    expect(await readText(latin)).toBe(text);
  });

  test("a bad byte or a cut off end does not make UTF-8 something else", async () => {
    const utf8 = new TextEncoder().encode("Müller,José\nZoë,Søren\n");
    expect(await readText(new File([utf8, Uint8Array.of(0x61, 0xe9, 0x62)], "a.csv"))).toBe(
      "Müller,José\nZoë,Søren\na\ufffdb",
    );
    expect(await readText(new File([utf8, Uint8Array.of(0xc3)], "a.csv"))).toBe(
      "Müller,José\nZoë,Søren\n\ufffd",
    );
    // “CAFÉ” in windows-1252, whose last two characters are one in UTF-8.
    const cafe = Uint8Array.of(0x93, 0x43, 0x41, 0x46, 0xc9, 0x94);
    expect(await readText(new File([cafe], "a.csv"))).toBe("\u201cCAFÉ\u201d");
  });

  test("an HTML table saved as a spreadsheet keeps its ids", async () => {
    const html =
      "<html><body><table><tr><td>source</td><td>target</td><td>n</td></tr>" +
      "<tr><td>00042</td><td>Zoë</td><td>0.50</td></tr></table></body></html>";
    const dataset = await parseFile(new File([html], "report.xls"));
    expect(dataset.tables[0].rows).toMatchObject([{ source: "00042", target: "Zoë", n: 0.5 }]);
  });

  test.each(["xlsx", "biff8", "ods"] as const)("a real %s workbook still opens", async (type) => {
    const file = await workbook(
      {
        Links: [
          ["source", "target"],
          ["Zoë", 7],
          ["007", "x"],
        ],
      },
      type,
    );
    const dataset = await parseFile(new File([file], "download"));
    expect(dataset.tables[0].rows).toEqual([
      { source: "Zoë", target: 7 },
      { source: "007", target: "x" },
    ]);
  });
});

test("a sheet of nodes matches the ends of the edges on another", async () => {
  const file = await workbook({
    Links: [
      ["from", "to"],
      ["1", 2],
      ["2", "03"],
    ],
    People: [
      ["Id", "Score"],
      [1, "0.50"],
      ["2", "0.75"],
      ["03", "NA"],
      ["4", "1"],
      ["5", "2"],
    ],
  });
  const { tables } = await parseFile(new File([file], "people.xlsx"));
  const doc = buildDoc("people", tables[0], { nodes: tables[1] });
  expect(doc.nodes.rows).toHaveLength(5);
  expect(doc.nodes.rows.map((r) => r.Score)).toEqual([0.5, 0.75, "NA", 1, 2]);
  expect(buildBaseGraph(doc).links.map((l) => [l.source, l.target])).toEqual([
    ["1", "2"],
    ["2", "03"],
  ]);
});

describe("dates in a spreadsheet", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  // 15 January 2024, as the day count Excel holds.
  const DAY = 45306;
  const morning = DAY + 9.5 / 24;
  const evening = DAY + (23 * 3600 + 59 * 60 + 59) / 86400;

  const openDates = async (
    values: [number, string][],
    options?: { bookType?: "xlsx" | "biff8" | "ods"; date1904?: boolean },
  ) => {
    const cells = values.map(([v, z]) => ["ann", "bob", { t: "n", v, z } as unknown as CellValue]);
    const bytes = await workbook(
      { Links: [["source", "target", "met"], ...cells] },
      options?.bookType,
      options?.date1904,
    );
    const { tables } = await parseFile(new File([bytes], "links.xlsx"));
    return { table: tables[0], met: tables[0].rows.map((row) => row.met) };
  };

  test.each(["UTC", "Australia/Brisbane", "America/New_York", "Pacific/Apia"])(
    "are the days Excel shows, read in %s",
    async (tz) => {
      process.env.TZ = tz;
      const { table, met } = await openDates([
        [DAY, "yyyy-mm-dd"],
        [morning, "yyyy-mm-dd hh:mm"],
        [evening, "m/d/yy h:mm:ss"],
        [36525, 'd"."mmmm" "yyyy'],
      ]);
      expect(met).toEqual([
        "2024-01-15",
        "2024-01-15T09:30:00",
        "2024-01-15T23:59:59",
        "1999-12-31",
      ]);
      // The timeline is offered, and labels each with its own day.
      const doc = buildDoc("links", table);
      expect(timeColumns(doc)).toEqual([{ table: "edges", column: "met", dates: true }]);
      expect(timeValues(table.rows, "met").map((t) => formatTime(t, true))).toEqual([
        "2024-01-15",
        "2024-01-15",
        "2024-01-15",
        "1999-12-31",
      ]);
    },
  );

  test("read the same from the older formats", async () => {
    const dates: [number, string][] = [[DAY, "yyyy-mm-dd"]];
    expect((await openDates(dates, { bookType: "biff8" })).met).toEqual(["2024-01-15"]);
    expect((await openDates(dates, { bookType: "ods" })).met).toEqual(["2024-01-15"]);
  });

  test("count from 1904 in a workbook that does", async () => {
    const dates: [number, string][] = [[DAY - 1462, "yyyy-mm-dd"]];
    expect((await openDates(dates, { date1904: true })).met).toEqual(["2024-01-15"]);
  });

  test("before March 1900 allow for the leap day Excel invented", async () => {
    const { met } = await openDates([
      [1, "yyyy-mm-dd"],
      [59, "yyyy-mm-dd"],
      [61, "yyyy-mm-dd"],
    ]);
    expect(met).toEqual(["1900-01-01", "1900-02-28", "1900-03-01"]);
  });

  test("numbers, times of day and durations are not dates", async () => {
    const { table, met } = await openDates([
      [DAY, "General"],
      [DAY, "#,##0"],
      [0.25, "h:mm"],
      [1.25, "[hh]:mm:ss"],
      [1.25, "[h]:mm"],
      [1.25, "[mm]:ss"],
      [1.25, "d [h]"],
      [12, '0" days"'],
      [12, "[Red]0.00"],
    ]);
    expect(met).toEqual([DAY, DAY, 0.25, 1.25, 1.25, 1.25, 1.25, 12, 12]);
    expect(table.columns[2].type).toBe("number");
  });
});

test.each(["UTC", "Australia/Brisbane", "America/New_York", "Asia/Kolkata"])(
  "text with no zone in it is the same moment wherever it is read: %s",
  (tz) => {
    const zone = process.env.TZ;
    process.env.TZ = tz;
    try {
      const nine = Date.UTC(2024, 0, 15, 9, 30);
      expect(asTime("2024-01-15")).toBe(Date.UTC(2024, 0, 15));
      expect(asTime("1/15/2024")).toBe(Date.UTC(2024, 0, 15));
      expect(asTime("01-15-2024")).toBe(Date.UTC(2024, 0, 15));
      expect(asTime("2024-01-15T09:30:00")).toBe(nine);
      expect(asTime("2024-01-15 09:30")).toBe(nine);
      expect(asTime("1/15/2024 9:30 AM")).toBe(nine);
      expect(asTime("Mon Jan 15 09:30:00 2024")).toBe(nine);
      // The clocks went forward over this hour in New York.
      expect(asTime("2024-03-10 02:30")).toBe(Date.UTC(2024, 2, 10, 2, 30));
      expect(asTime("3/10/2024 2:30")).toBe(Date.UTC(2024, 2, 10, 2, 30));
      // One that states its zone is taken at its word.
      expect(asTime("2024-01-15T09:30:00Z")).toBe(nine);
      expect(asTime("2024-01-15T19:30:00+10:00")).toBe(nine);
      expect(asTime("2024-01-15 04:30:00 -0500")).toBe(nine);
      expect(asTime("2024-01-15 09:30 Z")).toBe(nine);
      expect(asTime("1/15/2024 4:30 AM -0500")).toBe(nine);
      expect(asTime("Mon, 15 Jan 2024 09:30:00 GMT")).toBe(nine);
      expect(asTime("Mon Jan 15 2024 15:00:00 GMT+0530 (India Standard Time)")).toBe(nine);
      expect(asTime("2024-01-15 04:30:00 EST")).toBe(nine);
      // As Twitter writes them.
      expect(asTime("Mon Jan 15 09:30:00 +0000 2024")).toBe(nine);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  },
);

test.each([
  ["words with a number", ["node 1", "n-1", "item-12", "user 2024", "P-0042", "Boeing 747"]],
  ["words that open like a month", ["Marchetti 12", "Mayor 5", "Decade 1920"]],
  ["part of a date", ["Sat 1", "10 am", "GMT 5", "May"]],
  ["scores, fractions and versions", ["2-1", "3/4", "1.2.3", "10.11.12", "1-2-3", "1234-5"]],
  ["telephone numbers", ["0412-34-5678", "12-34-5678-9"]],
])("%s are not dates", (_, cells) => {
  expect(cells.filter((cell) => asTime(cell) !== null)).toEqual([]);
});

test("dates are read in the ways people write them", () => {
  const day = [
    "2024-01-15",
    "2024/1/15",
    "2024.01.15",
    "1/15/2024",
    "1/15/24",
    "01-15-2024",
    "1.15.2024",
    "15 Jan 2024",
    "15-Jan-24",
    "15JAN2024",
    "Jan. 15, 2024",
    "January 15 2024",
    "Mon, 15 Jan 2024",
    "Monday 1/15/2024",
    "Mon Jan 15 00:00:00 +0000 2024",
    "Mon Jan 15 2024 00:00:00 GMT+0000 (Coordinated Universal Time)",
    "12:00 AM 1/15/2024",
    "2024-01-15T00:00:00.000Z",
    "2024-01-15 00:00:00+00",
  ];
  expect(day.filter((cell) => asTime(cell) !== Date.UTC(2024, 0, 15))).toEqual([]);
  const month = ["2024-01", "2024/1", "Jan 2024", "2024 January"];
  expect(month.filter((cell) => asTime(cell) !== Date.UTC(2024, 0, 1))).toEqual([]);
  expect(asTime("Jan 15")).not.toBeNull();
});

/** Sheets of cells as the bytes of a workbook. */
async function workbook(
  sheets: Record<string, CellValue[][]>,
  bookType: "xlsx" | "biff8" | "ods" = "xlsx",
  date1904 = false,
): Promise<ArrayBuffer> {
  const { utils, write } = await import("xlsx");
  const book = utils.book_new();
  book.Workbook = { WBProps: { date1904 } };
  for (const [name, cells] of Object.entries(sheets)) {
    utils.book_append_sheet(book, utils.aoa_to_sheet(cells), name);
  }
  return write(book, { type: "array", bookType }) as ArrayBuffer;
}

test("a file that can't be used is named, with what it lacks", async () => {
  const file = (text: string, name: string) => parseFile(new File([text], name));
  await expect(file("just one column\nalpha\nbeta\n", "one.csv")).rejects.toThrow(
    '"one.csv" has one column.',
  );
  await expect(file("", "none.csv")).rejects.toThrow('"none.csv" is empty.');
  await expect(file("a,b\n", "names.csv")).rejects.toThrow(
    '"names.csv" has column names and no rows.',
  );
  await expect(
    file("<!DOCTYPE html>\n<html><body>Sign in</body></html>", "edges.csv"),
  ).rejects.toThrow('"edges.csv" is a web page with no table in it.');
});
