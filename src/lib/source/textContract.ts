import { expect, test } from "vitest";
import type { GraphDoc, Row } from "../../types";
import { cellToId } from "../cells";
import { asNumber, guessMapping, numbersIn, parseFile } from "../parse";
import { nativeSource } from "./native";
import type { DataSource, EdgeSelection } from "./types";

/**
 * The other half of the contract: delimited text means the same above the row
 * limit as below it.
 *
 * Text states neither its types nor its layout, so both are worked out, and a
 * source that worked them out by rules of its own would open the same file as
 * another graph. The answer here is always what `parseFile` makes of the whole
 * file: the columns, the cells, and the ids that the walk goes by.
 */

const lines = (count: number, line: (i: number) => string): string =>
  Array.from({ length: count }, (_, i) => `${line(i)}\n`).join("");

const utf16 = (text: string, littleEndian: boolean): ArrayBuffer => {
  const view = new DataView(new ArrayBuffer(text.length * 2));
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), littleEndian);
  return view.buffer;
};

/** Text of nothing past U+00FF, one byte to a character. */
const latin = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(text, (c) => c.charCodeAt(0));

const FILES: [what: string, bytes: string | ArrayBuffer | Uint8Array<ArrayBuffer>][] = [
  [
    "an id that is a word, after thousands that are numbers",
    `source,target,w\n${lines(25_000, (i) => `${i},${i + 1},${i % 7}`)}u-1,3,NA\n`,
  ],
  [
    "ids too long for a number, one digit apart",
    "source,target\n12345678901234567890,12345678901234567891\n12345678901234567891,12345678901234567892\n",
  ],
  ["ids that would be equal as numbers", "source,target\n1.10,1.1\n1.1,007\n7,1e5\n100000,+7\n"],
  ["pandas ids, floats at one end", "source,target,w\n1,2.0,1.0\n2,3.0,2.5\n3,,\n,1.0,\n"],
  ["pandas ids, floats at both ends", "source,target\n1.0,2.0\n2.0,3.0\n"],
  ["ids with spaces around them", 'source,target,note\nann, bob, hi \n bob,ann,"  "\nann ,,\n'],
  ["an index column with no name", ",person,friend\n0,ann,bob\n1,bob,cat\n"],
  ["ends that are not the first columns", "date,src,dst\n2024-01-05,a,b\n2024-02-05,b,c\n"],
  [
    "amounts, with strays and units among them",
    'source,target,w,cost,share,big\na,b,0.80,$5,10%,"1,234.50"\nb,c,0.8,-$1.25,5 %,"2,000,000"\n' +
      'c,d,NA,$3,7.5%,12\nd,e,1e-7,$0.10,100%,"1,234"\ne,f,00.5,$5,1%,7\nf,a,.5,+3,0%,1e21\n',
  ],
  [
    "amounts in other currencies, and in two at once",
    'source,target,pounds,euros,both\na,b,"£1,888.95","1,20 €",£5\nb,c,-£5,3 €,€6\n' +
      "c,d,£ 12,€4,£7\nd,e,£0.10,5€,8\n",
  ],
  [
    "codes, and hexadecimal",
    "source,target,zip,hex,phone,exp\na,b,00123,0x1F,+61400111222,1e5\nb,c,94110,17,+61400111223,2e5\n",
  ],
  ["decimal commas", "source;target;w;x;y\na;b;0,8;1.234,56;1,234\nb;c;12,5;1.234;2,345\n"],
  ["grouping dots", "source;target;w\na;b;1.234.567\nb;c;1.234,5\nc;a;2.000\n"],
  ["a comma that contradicts itself", "source;target;w\na;b;0,8\nb;c;1,234,567\nc;d;4\n"],
  [
    "truth values, some of them words",
    "source,target,t,p,y,m\na,b,TRUE,True,Yes,true\nb,c,FALSE,False,no,maybe\nc,a,,true,YES,\n",
  ],
  [
    "cells a spreadsheet marked",
    'source,target,w,note\n="007",\'=a,#N/A,\'plain\n\'@b,="007",3,#REF!\n\'=a,\'@b,4,"=""x"""\n',
  ],
  ["dates", "source,target,on\na,b,2024-02-29\nb,c,29 Feb 2024 10:00\nc,a,\n"],
  ["tabs", "source\ttarget\tname\na\tb\tSmith, John\nb\tc\tLee; Ann\n"],
  ["bars", "source|target\na|b\nb|c\n"],
  [
    "ids in a column that isn't guessed for an end",
    "when,line,stop,next\n1,x,1.10,1\n2,x,1.1,2\n3,y,2.0,3\n4,y,3.50,\n",
  ],
  [
    "floats beside another column than the one guessed",
    "date,caller,callee\n2024-01-05,1.0,2\n2024-01-06,2.0,3\n",
  ],
  ["floats among columns of ids", "a_id,b_id,c_id\nx,1.0,2\ny,2.0,3\nz,3.0,x\n"],
  ["floats that match no other end", "c_id,b_id,a_id\n2,1.0,x\n3,2.0,y\n"],
  ["commas between names, and a list at the end", "Ann, Bob, a;b\nBob, Cat, c;d\nCat, Ann, a;d\n"],
  ["bars between names with a comma", "from|to\nSmith, John|Doe, Jane\nDoe, Jane|Roe, Ann\n"],
  [
    "semicolons between names with a comma, and no header",
    lines(300, (i) => `Smith, J${i}; Smith, J${i + 1}`),
  ],
  ["the separator stated", "sep=;\nsource;target\na,1;b\nb;a,1\n"],
  [
    "a SNAP list",
    "# Directed graph: web.txt\r\n# Nodes: 4 Edges: 3\r\n# FromNodeId\tToNodeId\r\n0\t1\r\n0\t2\r\n3\t0\r\n",
  ],
  ["a KONECT list", "% sym unweighted\n% 3 4 4\n1 2 \n1  3\n 2 3\n4 1\n"],
  ["words between spaces", 'from to "the kind"\nann "bob lee" x\n"bob lee" cat y\n'],
  ["a list of hashtags", "#cats,#dogs\n#dogs,#birds\nplain,#cats\n"],
  ["no header", "1,2,0.5\n2,3,0.25\n"],
  ["rows of other lengths, and blank ones", "source,target,w\na,b\n\nb,c,1,extra\n,,\nc,a,2\n"],
  ["blank rows beside a cell to be tidied", "source,target,w\na, b,1\n,,\nb,c,2\n\n,,\n"],
  ["blank rows, and pandas floats at one end", "source,target\n1,2.0\n,\n2,3.0\n,\n"],
  ["quoted cells", '"source","target","the\nnote"\n"a, b","c ""d""","x\ny"\n"c ""d""",e,5" pipe\n'],
  [
    "spaces around quoted cells",
    'source, target, "the kind"\na, "Smith, John", x\n "Smith, John", b,"y, "" z" \nb,5" pipe, "a"\n',
  ],
  [
    "quotes that are never closed",
    `from,to,size\n${lines(300, (i) => `a${i},b${i},${i % 99 === 98 ? '"5 inch pipe' : `${i % 9}" pipe`}`)}`,
  ],
  ["a quote left open under a header in quotes", '"from, or by","to","w\na,"b\nc,d,1\n'],
  ["two cells in a row that open a quote", 'from,to\na,b\n"5 inch,"6 inch\n"5 inch,6" x\nc,d\n'],
  ["a quote left open in the last row", 'from,to,w\na,b,1\nc,d,2\n"5 inch,d,3\n'],
  ["a quote left open in the header", '"from,to,w\na,b,1\nc,d,2\n'],
  ["a header over several lines", '"from\n\nwhom","to","5"" x\n"\na,b,1\nc,"d",2\n'],
  [
    "an inch mark before a cell and another after one, between tabs",
    `from\tto\n${lines(300, (i) => (i === 100 ? 'a\t"5 inch' : i === 200 ? 'b\t6"' : `a${i}\tb${i}`))}`,
  ],
  [
    "quoted cells over several lines, with commas and quotes in them",
    'from,to,said\na,b,"""Yes,"""\nb,c,"He said ""no,""\n""but,"""\nc,a,"\n"\n',
  ],
  ["old Mac line endings", "source,target\ra,b\rb,c\r"],
  [
    "columns called what the statements call their own",
    "from,to,id,depth,c1,n3\na,b,1,0,x,4\nb,c,2,1,y,5\na,c,3,1,x,6\n",
  ],
  [
    "columns called what every object has",
    "driver,constructor,toString,valueOf,toJSON,length\nham,merc,a,1,x,4\nver,bull,b,2,y,5\n",
  ],
  ["colours and links", "source,target,c\na,b,#ff0000\nb,c,steelblue\n"],
  [
    "amounts that begin with a word among them",
    `from,to,a,b\na,b,"12,000",$20\nb,c,n/a,-\nc,d,"5,000",$5\n${lines(12, (i) => `d${i},e${i},"${i + 1},500",$${i}`)}`,
  ],
  [
    "words that begin with amounts",
    `from,to,a,b\na,b,"12,000",$20\nb,c,"3,000",$1\nc,d,"5,000",$5\n${lines(12, (i) => `d${i},e${i},x${i},y${i}`)}`,
  ],
  ["a column with nothing in it", "source,target,w\na,b,\nb,c,\n"],
  ["a byte order mark", "\ufeffsource,target\né,b\nb,é\n"],
  ["UTF-16", utf16("\ufeffsource,target\né,b\nb,é\n", true)],
  ["UTF-16, the other way round", utf16("\ufeffsource,target\né,b\nb,é\n", false)],
  // The curly quotes and the euro are what set Excel's encoding apart from Latin-1.
  ["a CSV out of Excel", latin("source,target\nZo\xeb,\x93b\x94\n\x93b\x94,\x80\n")],
  [
    "a CSV out of Excel, plain at first",
    latin(`source,target\n${lines(20_000, (i) => `a${i},a${i + 1}`)}Zo\xeb,a1\n`),
  ],
  [
    "a byte damaged in UTF-8",
    new Uint8Array([
      ...new TextEncoder().encode("source,target\né,ö\nö,ü\na"),
      0xff,
      ...new TextEncoder().encode(",é\n"),
    ]),
  ],
];

/** Run the suite. `make` returns a fresh source over the file it is given. */
export function runTextContract(name: string, make: (file: File) => Promise<DataSource>): void {
  test.each(FILES)(`${name}: %s`, async (_what, bytes) => {
    const file = new File([bytes], "edges.csv");
    const whole = await parseFile(file);
    const [table] = whole.tables;
    const reference = nativeSource(whole);
    const source = await make(file);
    try {
      const { tables } = await source.schema();
      expect(tables[0].columns.map(({ text: _text, ...rest }) => rest)).toEqual(
        table.columns.map(({ text: _text, ...rest }) => rest),
      );
      expect(tables[0].rowCount).toBe(table.rows.length);

      const { source: from, target: to } = guessMapping(table);
      const over = (more: Partial<EdgeSelection> = {}): EdgeSelection => ({
        table: tables[0].name,
        source: from,
        target: to,
        seeds: [],
        depth: 1,
        direction: "any",
        edgeLimit: 100_000,
        ...more,
      });
      const asked = (more: Partial<EdgeSelection> = {}) => ({ ...over(more), table: table.name });
      // Without the text kept beside them, which goes by whether any cell among them needs it.
      const cells = (rows: Row[]) => rows.map((row) => Object.fromEntries(Object.entries(row)));
      const typesOf = ({ edges }: GraphDoc) => edges.columns.map(({ name, type }) => [name, type]);
      /** What a filter on a range finds in a column, whether or not it is an end. */
      const amountsIn = ({ edges }: GraphDoc, name: string) => {
        const read = numbersIn(edges.columns.find((column) => column.name === name));
        return edges.rows.map((row) => read(row[name]));
      };
      const amounts = (doc: GraphDoc) =>
        doc.edges.columns.map(({ name }) => [name, amountsIn(doc, name).sort()]);
      const ids = (rows: { [column: string]: unknown }[]) => rows.map((r) => r.Id).sort();

      const top = await source.materialize(over());
      expect(top.doc.edges.rows).toEqual(table.rows);
      expect(ids(top.doc.nodes.rows)).toEqual(
        ids((await reference.materialize(asked())).doc.nodes.rows),
      );

      for (const { name: column, type } of table.columns) {
        const values = await reference.distinct(table.name, column, 30_000);
        const byKey = (list: typeof values) => new Map(list.map((v) => [v.value, v.count]));
        const answer = await source.distinct(tables[0].name, column, 30_000);
        expect([column, byKey(answer)]).toEqual([column, byKey(values)]);
        if (type !== "number") continue;
        const most = asNumber(table.rows[table.rows.length >> 1][column]);
        const predicates = [{ column, op: { kind: "range" as const, min: null, max: most } }];
        const kept = await source.materialize(over({ predicates }));
        const expected = await reference.materialize(asked({ predicates }));
        expect([column, cells(kept.doc.edges.rows)]).toEqual([
          column,
          cells(expected.doc.edges.rows),
        ]);
      }

      // The last row is where a file differs from what its opening promised.
      const last = table.rows.findLast((row) => cellToId(row[from]) !== null)!;
      const seed = cellToId(last[from])!;
      expect(await source.lookupIds(over(), [seed, `${seed}?`])).toEqual([seed]);
      expect((await source.searchNodes(over(), seed, 50)).map((hit) => hit.id)).toContain(seed);
      for (const { name: column } of table.columns) {
        const where = { column, values: [String(last[column] ?? "").trim()] };
        const more = { seeds: [seed], depth: 2, walkedOnly: true, where };
        const near = await source.materialize(over(more));
        const expected = await reference.materialize(asked(more));
        expect([column, cells(near.doc.edges.rows)]).toEqual([
          column,
          cells(expected.doc.edges.rows),
        ]);
        expect(ids(near.doc.nodes.rows)).toEqual(ids(expected.doc.nodes.rows));
      }

      // Other columns for the ends are read again as ids, and those as what they hold.
      for (const { name: column } of table.columns) {
        if (column === from || column === to) continue;
        const ends = { source: column, target: from };
        const seed = cellToId(top.doc.edges.rows[0][column]);
        // A walk brings its rows in no order of the file's.
        const sorted = (rows: Row[]) =>
          cells(rows)
            .map((row) => JSON.stringify(row))
            .sort();
        for (const more of [ends, { ...ends, seeds: seed === null ? [] : [seed] }]) {
          const picked = await source.materialize(over(more));
          const expected = await reference.materialize(asked(more));
          expect([column, sorted(picked.doc.edges.rows)]).toEqual([
            column,
            sorted(expected.doc.edges.rows),
          ]);
          expect(ids(picked.doc.nodes.rows)).toEqual(ids(expected.doc.nodes.rows));
          expect(typesOf(picked.doc)).toEqual(typesOf(expected.doc));
          if (more !== ends) continue;
          expect(amounts(picked.doc)).toEqual(amounts(expected.doc));
          // The whole of the file says what is an amount, however little of it is here.
          const part = await source.materialize(over({ ...ends, edgeLimit: 3 }));
          expect([column, amountsIn(part.doc, column)]).toEqual([
            column,
            amountsIn(expected.doc, column).slice(0, 3),
          ]);
        }
      }
      expect((await source.materialize(over())).doc.edges).toEqual(top.doc.edges);
    } finally {
      source.dispose();
    }
  });
}
