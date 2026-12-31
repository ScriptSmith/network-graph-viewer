/**
 * The contract, answered by the engine the page ships.
 *
 * `duckdb.ts` is run as it is, against the real wasm in the real worker script;
 * only `Worker` is a stand-in, a node thread that looks like a browser's. Every
 * test starts an engine, which is too slow for each run of the suite, so this
 * has its own command, `pnpm test:engine`. CI runs both.
 */
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker as Thread } from "node:worker_threads";
import { gzipSync } from "node:zlib";
import type { SchemaElement } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import { describe, expect, test, vi, type TestContext } from "vitest";
import { toCsv } from "../io";
import { parseParquet } from "../parquet";
import { FIXTURE, runContract, selection } from "./contract";
import { runTextContract } from "./textContract";
import { duckdbSource } from "./duckdb";
import { WORKING_SET_LIMIT } from "./limits";
import type { DataSource } from "./types";
import type { EngineScript } from "./nodeWorker";

/** The package's own files, wherever a bundler would have served them from. */
const dist = (url: string) =>
  createRequire(import.meta.url).resolve(`@duckdb/duckdb-wasm/dist/${basename(url)}`);

const wasm = await WebAssembly.compile(await readFile(dist("duckdb-eh.wasm")));

const extension = fileURLToPath(
  new URL("./extension/parquet.duckdb_extension.wasm", import.meta.url),
);

/** The engines that are running. */
const threads = new Set<Thread>();

class ThreadedWorker extends EventTarget {
  private readonly thread: Thread;

  constructor(_url: URL, { name }: WorkerOptions) {
    super();
    const workerData: EngineScript = { script: dist(name!), wasm, extension };
    this.thread = new Thread(new URL("./nodeWorker.ts", import.meta.url), { workerData });
    threads.add(this.thread);
    this.thread.on("exit", () => threads.delete(this.thread));
    this.thread.on("message", (data) => this.dispatchEvent(new MessageEvent("message", { data })));
    // Thrown so the run fails and says why; the engine would wait for an answer.
    this.thread.on("error", (error) => {
      throw error;
    });
  }

  postMessage(message: unknown, transfer: ArrayBuffer[] = []): void {
    this.thread.postMessage(message, transfer);
  }

  terminate(): void {
    void this.thread.terminate();
  }
}

globalThis.Worker = ThreadedWorker as unknown as typeof Worker;
globalThis.location = { href: "http://localhost/" } as Location;

const csv = toCsv(
  FIXTURE.columns.map((c) => c.name),
  FIXTURE.rows,
);

runContract("duckdb", async () => duckdbSource(new File([csv], `${FIXTURE.name}.csv`)));
runTextContract("duckdb", async (file) => duckdbSource(file));

type Typed = Omit<SchemaElement, "name" | "repetition_type">;

/** A column of each type the two readers have a rule for. */
const TYPES: Record<string, { type: Typed; data: unknown[] }> = {
  whole: { type: { type: "INT64" }, data: [1n, 9007199254740993n, null] },
  double: { type: { type: "DOUBLE" }, data: [1.5, NaN, 1e21] },
  yes: { type: { type: "BOOLEAN" }, data: [true, false, null] },
  cents: {
    type: { type: "INT32", converted_type: "DECIMAL", precision: 9, scale: 2 },
    data: [7.1, -0.57, null],
  },
  day: {
    type: { type: "INT32", converted_type: "DATE" },
    data: [new Date("2024-02-29"), new Date("1969-07-20"), null],
  },
  at: {
    type: { type: "INT64", converted_type: "TIMESTAMP_MILLIS" },
    data: [new Date("2024-02-29T12:30:00.250Z"), new Date("1969-07-20T20:17:40Z"), null],
  },
  clock: {
    type: { type: "INT64", logical_type: { type: "TIME", isAdjustedToUTC: false, unit: "MICROS" } },
    data: [3_723_456_789n, 0n, null],
  },
  json: {
    type: { type: "BYTE_ARRAY", converted_type: "JSON" },
    data: [{ a: [1, 2] }, "x", null],
  },
  bytes: {
    type: { type: "BYTE_ARRAY" },
    data: [new Uint8Array([104, 105]), new Uint8Array([255, 0, 1]), null],
  },
};

const parquet = (() => {
  const columns = Object.entries(TYPES);
  const text: Typed = { type: "BYTE_ARRAY", converted_type: "UTF8" };
  const ends = { src: ["a", "b", "c"], dst: ["b", "c", "a"] };
  const buffer = parquetWriteBuffer({
    columnData: [
      ...Object.entries(ends).map(([name, data]) => ({ name, data })),
      ...columns.map(([name, { data }]) => ({ name, data })),
    ] as Parameters<typeof parquetWriteBuffer>[0]["columnData"],
    schema: [
      { name: "root", num_children: columns.length + 2 },
      ...Object.keys(ends).map((name) => ({ ...text, name, repetition_type: "REQUIRED" as const })),
      ...columns.map(([name, { type }]) => ({
        ...type,
        name,
        repetition_type: "OPTIONAL" as const,
      })),
    ],
  });
  return new File([buffer], "typed.parquet");
})();

test("a text too long for the engine is refused, and the next question answered", async () => {
  const source = duckdbSource(new File([csv], `${FIXTURE.name}.csv`));
  const ends = { table: "Edges", source: "src", target: "dst" };
  await expect(source.searchNodes(ends, "x".repeat(2_000_000), 5)).rejects.toThrow("too long");
  expect(await source.lookupIds(ends, ["a", "nobody"])).toEqual(["a"]);
  source.dispose();
});

test("a parquet file reads the same as it does when it opens whole", async () => {
  const [small] = (await parseParquet(parquet)).tables;
  const source = duckdbSource(parquet);
  const { tables } = await source.schema();
  expect(tables[0].columns).toEqual(small.columns);
  const { doc } = await source.materialize(selection({ table: "typed" }));
  expect(doc.edges.rows).toEqual(small.rows);

  // A constraint holds the value as the cell has it, whatever the file stores.
  for (const column of Object.keys(TYPES)) {
    const value = String(small.rows[0][column]);
    const { edges } = await source.neighborhood(
      selection({
        table: "typed",
        seeds: ["a"],
        depth: 1,
        walkedOnly: true,
        where: { column, values: [value] },
      }),
    );
    expect([column, edges]).toEqual([column, 1]);
  }
  source.dispose();
});

test("names the engine cannot tell apart are told apart for it", async () => {
  const text = "A,a,Kind,kind,kind_1\na,b,1,x,y\nb,c,2,y,z\n";
  const source = duckdbSource(new File([text], "case.csv"));
  const { tables } = await source.schema();
  const names = tables[0].columns.map((column) => column.name);
  expect(names).toEqual(["A", "a_1", "Kind", "kind_2", "kind_1"]);
  const { doc } = await source.materialize(
    selection({ table: "case", source: "A", target: "a_1", seeds: ["a"], depth: 2 }),
  );
  expect(doc.edges.rows).toEqual([
    { A: "a", a_1: "b", Kind: 1, kind_2: "x", kind_1: "y" },
    { A: "b", a_1: "c", Kind: 2, kind_2: "y", kind_1: "z" },
  ]);
  source.dispose();
});

// On its own, or the engines of other tests are counted with it.
test.sequential("a file that does not open leaves no engine running", async () => {
  const before = new Set(threads);
  const source = duckdbSource(new File(["node\na\nb\n"], "one.csv"));
  await expect(source.schema()).rejects.toThrow("at least two columns");
  await vi.waitFor(() => expect([...threads].filter((t) => !before.has(t))).toEqual([]));
});

test.each(["ngv_reached", "ngv_nodes", "ngv_top", "ngv_text"])(
  "a file can be called %s",
  async (name) => {
    // Not in UTF-8, so the engine reads it from a copy.
    const text = Uint8Array.from("src,dst\na,b\nb,\xe9\n", (c) => c.charCodeAt(0));
    const source = duckdbSource(new File([text], `${name}.csv`));
    const near = selection({ table: name, seeds: ["a"], depth: 1 });
    expect(await source.searchNodes(near, "b", 5)).toEqual([{ id: "b" }]);
    expect((await source.materialize(near)).doc.edges.rows).toEqual([{ src: "a", dst: "b" }]);
    expect(await source.searchNodes(near, "é", 5)).toEqual([{ id: "é" }]);
    expect(await source.neighborhood({ ...near, seeds: [] })).toMatchObject({ nodes: 3, edges: 2 });
    source.dispose();
  },
);

describe("a quote that is never closed", () => {
  const rows = (count: number, broken: Record<number, string>) =>
    Array.from({ length: count }, (_, i) => broken[i + 1] ?? `a${i},b${i},${i % 9} inch`);
  const file = (lines: string[]) => new File([["from,to,size", ...lines, ""].join("\n")], "q.csv");
  const top = selection({ table: "q", source: "from", target: "to" });

  test.each([
    ["with more after it than fits in a line", 101],
    // Nothing fails here, but every row after it would be in one cell.
    ["near the end", 229_990],
  ])("is part of its cell in a file without quoted cells, %s", async (_what, at) => {
    const source = duckdbSource(file(rows(230_101, { [at]: 'a,b,"5 inch pipe' })));
    expect((await source.schema()).tables[0]).toMatchObject({
      rowCount: 230_101,
      columns: [{ name: "from" }, { name: "to" }, { name: "size", type: "text" }],
    });
    expect(await source.distinct("q", "size", 3_000)).toContainEqual({
      value: '"5 inch pipe',
      count: 1,
    });
    source.dispose();
  });

  test.each([
    ["with more after it than fits in a line", 230_101, 7],
    ["near the end", 300, 7],
    // Here the engine finds a quote to close it with, and goes on.
    ["before them", 300, 200],
  ])("is pointed out by its line where other cells need theirs, %s", async (_what, count, at) => {
    const broken = { [at]: '"Smith, John",b,3', 101: 'a,b,"5 inch pipe' };
    const source = duckdbSource(file(rows(count, broken)));
    const error: Error = await source.schema().then(
      () => new Error("It opened."),
      (e: Error) => e,
    );
    expect(error.message).toBe('Line 102 of "q.csv" opens a quote that is never closed.');
    source.dispose();
  });

  test("is not seen in a last cell that holds a line break", async () => {
    const source = duckdbSource(file(["a,b,5 inch", 'b,c,"6""\ninch"', ""]));
    expect((await source.materialize(top)).doc.edges.rows).toEqual([
      { from: "a", to: "b", size: "5 inch" },
      { from: "b", to: "c", size: '6"\ninch' },
    ]);
    source.dispose();
  });
});

test("a line that cannot be read is named, and not repeated", async () => {
  const long = `b,${"secret ".repeat(400_000)}`;
  const source = duckdbSource(new File([`src,dst\na,b\n${long}\n`], "long.csv"));
  const error: Error = await source.schema().then(
    () => new Error("It opened."),
    (e: Error) => e,
  );
  expect(error.message).toBe('Line 3 of "long.csv" could not be read.');
  source.dispose();
});

test("decimals too wide for the engine are left out, and said to be", async () => {
  const cents = [1.1, -2.25, null];
  const wide = (name: string, precision: number, type_length?: number): SchemaElement => ({
    name,
    type: type_length === undefined ? "BYTE_ARRAY" : "FIXED_LEN_BYTE_ARRAY",
    type_length,
    converted_type: "DECIMAL",
    precision,
    scale: 2,
    repetition_type: "OPTIONAL",
  });
  const text = { type: "BYTE_ARRAY", converted_type: "UTF8", repetition_type: "REQUIRED" } as const;
  const buffer = parquetWriteBuffer({
    columnData: [
      { name: "src", data: ["a", "b", "c"] },
      { name: "d50", data: cents },
      { name: "dst", data: ["b", "c", "a"] },
      { name: "d57", data: cents },
      { name: "in", data: cents.map((d50) => ({ d50 })) },
      { name: "loose", data: cents },
    ],
    schema: [
      { name: "root", num_children: 6 },
      { ...text, name: "src" },
      wide("d50", 50, 21),
      { ...text, name: "dst" },
      wide("d57", 57, 24),
      { name: "in", num_children: 1, repetition_type: "OPTIONAL" },
      wide("d50", 50, 21),
      wide("loose", 50),
    ],
  });
  const source = duckdbSource(new File([buffer], "wide.parquet"));
  const { tables, notes } = await source.schema();
  expect(tables[0].columns.map((column) => column.name)).toEqual(["src", "dst", "d57"]);
  const leftOut = (name: string) =>
    `"${name}" holds decimals too long to read from a file this large, so it was left out.`;
  expect(notes).toEqual(["d50", "in", "loose"].map(leftOut));
  const { doc } = await source.materialize(selection({ table: "wide" }));
  expect(doc.edges.rows).toEqual([
    { src: "a", dst: "b", d57: 1.1 },
    { src: "b", dst: "c", d57: -2.25 },
    { src: "c", dst: "a", d57: null },
  ]);
  source.dispose();
});

const failure = (answer: Promise<unknown>): Promise<string> =>
  answer.then(
    () => "It was read.",
    (e: Error) => e.message,
  );

describe("a file behind a link", () => {
  /** What the server does with a request, which can be changed between two of them. */
  interface Server {
    file: Uint8Array;
    ranges: boolean;
    /** Sent as they are; a browser hides some of these from another site's page. */
    headers: Record<string, string>;
    /** The length of the file next to that of the part, which it also hides. */
    contentRange: boolean;
    /** The part it sends when it is asked for this one. */
    part: (first: number, last: number) => [first: number, last: number];
    /** Leave requests without an answer. */
    stalls: boolean;
    /** Refuse these, as a link does that is signed for something else. */
    refuses: string[];
    /** Called with every request before it is answered. */
    onRequest: (request: IncomingMessage) => void;
  }

  /** Under the test's own context, since these run at the same time. */
  async function serve(
    { onTestFinished }: TestContext,
    name: string,
    options: Partial<Server> & Pick<Server, "file">,
  ) {
    const state: Server = {
      ranges: true,
      headers: { "Last-Modified": "Wed, 01 Jan 2025 00:00:00 GMT" },
      contentRange: true,
      part: (first, last) => [first, last],
      stalls: false,
      refuses: [],
      onRequest: () => {},
      ...options,
    };
    const seen: { method: string; range: string | null; bytes: number }[] = [];
    const server = createServer((request, response) => {
      state.onRequest(request);
      if (state.stalls) return;
      const { file, headers } = state;
      const method = request.method!;
      const range = request.headers.range ?? null;
      if (state.refuses.includes(method)) {
        response.writeHead(403).end("<Error>AccessDenied</Error>");
        return;
      }
      const asked = state.ranges ? /^bytes=(\d+)-(\d*)$/.exec(range ?? "") : null;
      const end = file.length - 1;
      const [first, last] =
        asked === null
          ? [0, end]
          : state.part(Number(asked[1]), Math.min(Number(asked[2] || Infinity), end));
      const body = file.subarray(first, last + 1);
      const isPart = asked !== null;
      response.writeHead(isPart ? 206 : 200, {
        ...headers,
        "Content-Length": body.length,
        ...(isPart &&
          state.contentRange && { "Content-Range": `bytes ${first}-${last}/${file.length}` }),
      });
      const isSent = method !== "HEAD";
      seen.push({ method, range, bytes: isSent ? body.length : 0 });
      response.end(isSent ? body : undefined);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    onTestFinished(() => {
      server.closeAllConnections();
      server.close();
    });
    const { port } = server.address() as AddressInfo;
    const source = duckdbSource({ url: `http://127.0.0.1:${port}/${name}?signature=s3cret` });
    onTestFinished(() => source.dispose());
    return { source, state, seen, sent: () => seen.reduce((sum, { bytes }) => sum + bytes, 0) };
  }

  /** A server that sends no more than this at once. */
  const upTo =
    (most: number): Server["part"] =>
    (first, last) => [first, Math.min(last, first + most - 1)];

  const COUNT = 200_000;
  const at = (i: number) => `n${String(i % COUNT).padStart(6, "0")}`;
  /** The ends of a ring, and a column that no question here is about. */
  const ring = (weight: number) => {
    const column = <T>(name: string, cell: (i: number) => T) => ({
      name,
      data: Array.from({ length: COUNT }, (_, i) => cell(i)),
    });
    const columnData = [
      column("src", at),
      column("dst", (i) => at(i + 1)),
      column("w", () => weight),
      column("note", (i) => `${Math.sin(i)}${Math.cos(i * 7)}`.repeat(3)),
    ];
    return new Uint8Array(parquetWriteBuffer({ columnData, rowGroupSize: 50_000 }));
  };
  const file = ring(1);
  /** One row more than is opened whole. */
  const long = (() => {
    const data = Array.from({ length: WORKING_SET_LIMIT + 1 }, (_, i) => `${i}-${Math.sin(i)}`);
    const columnData = [
      { name: "src", data },
      { name: "dst", data },
    ];
    return new Uint8Array(parquetWriteBuffer({ columnData }));
  })();
  const changed = {
    file: ring(2),
    headers: { "Last-Modified": "Thu, 02 Jan 2025 00:00:00 GMT" },
  };
  const ends = selection({ table: "ring", source: "src", target: "dst" });
  /** What the edges on either side of a node weigh. */
  const weights = async (source: DataSource, near: string) => {
    const { doc } = await source.materialize({ ...ends, seeds: [near], depth: 1 });
    return doc.edges.rows.map(({ src, w }) => [src, w]);
  };
  const FIRST = [
    [at(6), 1],
    [at(7), 1],
  ];
  const LAST = [
    [at(COUNT - 8), 1],
    [at(COUNT - 7), 1],
  ];

  test("is read a part at a time where the server allows it", async (context) => {
    const { source, seen, sent } = await serve(context, "ring.parquet", { file });
    expect((await source.schema()).tables[0]).toMatchObject({ rowCount: COUNT });
    expect(sent()).toBeLessThan(file.length / 5);
    expect(await source.lookupIds(ends, [at(7), "nobody"])).toEqual([at(7)]);
    // The ends of every edge, and not all of the column that is most of the file.
    expect(sent()).toBeLessThan(file.length * 0.75);
    expect(await weights(source, at(7))).toEqual(FIRST);
    expect(seen.every(({ range }) => range !== null)).toBe(true);
  });

  test.for<[string, Partial<Server>]>([
    ["the link is signed for GET alone", { refuses: ["HEAD"] }],
    ["the browser hides how long the file is", { contentRange: false, refuses: ["HEAD"] }],
    ["the server goes by an ETag", { headers: { ETag: '"1"' } }],
    ["it sends a megabyte at most", { part: upTo(1_000_000) }],
    ["it sends less than a block at a time", { part: upTo(100_000) }],
  ])("is also read in parts where %s", async ([_what, options], context) => {
    const { source, seen } = await serve(context, "ring.parquet", { file, ...options });
    await source.schema();
    expect(await weights(source, at(COUNT - 7))).toEqual(LAST);
    expect(seen.every(({ range }) => range !== null)).toBe(true);
  });

  test.for<[string, Partial<Server>, number]>([
    ["pays no heed to ranges", { ranges: false }, 1],
    ["does not say which version it sends", { headers: {} }, 2],
  ])("is downloaded once where the server %s", async ([_what, options, requests], context) => {
    const { source, seen } = await serve(context, "ring.parquet", { file, ...options });
    await source.schema();
    expect(await weights(source, at(COUNT - 7))).toEqual(LAST);
    expect(seen).toHaveLength(requests);
    expect(seen.filter(({ bytes }) => bytes === file.length)).toHaveLength(1);
  });

  test("goes by a strong ETag, whatever the date beside it says", async (context) => {
    const { source, state, seen } = await serve(context, "ring.parquet", { file });
    // Two servers have the file, put there a second apart.
    const answer = (ETag: string) => () =>
      (state.headers = {
        ETag,
        "Last-Modified": `Wed, 01 Jan 2025 00:00:0${seen.length % 2} GMT`,
      });
    state.onRequest = answer('"1"');
    await source.schema();
    expect(await weights(source, at(COUNT - 7))).toEqual(LAST);
    expect(seen.every(({ range }) => range !== null)).toBe(true);

    const weak = await serve(context, "ring.parquet", { file });
    weak.state.headers = { ETag: 'W/"1"', "Last-Modified": "Wed, 01 Jan 2025 00:00:00 GMT" };
    await weak.source.schema();
    weak.state.headers["Last-Modified"] = "Wed, 01 Jan 2025 00:00:01 GMT";
    expect(await failure(weights(weak.source, at(COUNT - 7)))).toMatch(/has changed/);
  });

  test("is downloaded if any part fails before there is an answer", async (context) => {
    const { source, seen } = await serve(context, "ring.parquet", { file });
    await source.schema();
    // The first two are the page's own look at the file.
    for (let good = 1; good < seen.length; good++) {
      const next = await serve(context, "ring.parquet", { file });
      next.state.onRequest = () => {
        if (next.seen.length === good) next.state.headers = changed.headers;
      };
      expect((await next.source.schema()).tables[0]).toMatchObject({ rowCount: COUNT });
      expect(next.seen.at(-1)).toMatchObject({ range: null, bytes: file.length });
      expect(await weights(next.source, at(7))).toEqual(FIRST);
      expect(next.seen.filter(({ range }) => range === null)).toHaveLength(1);
      next.source.dispose();
    }
  });

  const longer = new Uint8Array([...file, 0]);
  test.for<[string, Partial<Server>, RegExp]>([
    ["nothing in it", { part: upTo(0) }, /did not send the part/],
    [
      "another part in it",
      { part: (first, last) => [first - 1, last - 1] },
      /did not send the part/,
    ],
    ["more than the part in it", { part: (first, last) => [first, last + 9] }, /did not send the/],
    ["a part of a longer file in it", { file: longer }, /has changed/],
    ["a longer file in it", { file: longer, ranges: false }, /has changed/],
  ])("gives no rows out of an answer with %s", async ([_what, wrong, said], context) => {
    const { source, state } = await serve(context, "ring.parquet", { file });
    await source.schema();
    const right = { ...state };
    Object.assign(state, wrong);
    expect(await failure(weights(source, at(COUNT - 7)))).toMatch(said);
    Object.assign(state, right);
    expect(await weights(source, at(COUNT - 7))).toEqual(LAST);
  });

  test("is downloaded where no two parts are of the same version", async (context) => {
    const { source, state, seen } = await serve(context, "ring.parquet", { file });
    state.onRequest = () => (state.headers = { ETag: `"${seen.length}"` });
    expect(await weights(source, at(COUNT - 7))).toEqual(LAST);
    expect(seen.at(-1)).toMatchObject({ range: null, bytes: file.length });
  });

  test.for([
    ["is another one of the same length", changed],
    ["is shorter", { ...changed, file: changed.file.subarray(0, 1000) }],
  ] as const)("gives no more rows once it %s, and says so", async ([_what, change], context) => {
    const { source, state } = await serve(context, "ring.parquet", { file });
    await source.schema();
    expect(changed.file.length).toBe(file.length);
    Object.assign(state, change);
    for (let i = 0; i < 2; i++) {
      expect(await failure(weights(source, at(COUNT - 7)))).toMatch(
        /^The file behind that link has changed/,
      );
    }
  });

  test("says when its signature has run out, and goes on if it is renewed", async (context) => {
    const { source, state } = await serve(context, "ring.parquet", { file });
    await source.schema();
    state.refuses = ["GET", "HEAD"];
    const said = await failure(weights(source, at(COUNT - 7)));
    expect(said).toMatch(/refused that link \(403\).*may have expired/);
    expect(said).not.toContain("s3cret");
    state.refuses = [];
    expect(await weights(source, at(COUNT - 7))).toEqual(LAST);
  });

  test("is still read right when the server stops sending parts", async (context) => {
    const { source, state } = await serve(context, "ring.parquet", { file });
    await source.schema();
    state.ranges = false;
    expect(await weights(source, at(COUNT - 7))).toEqual(LAST);
  });

  test("that is not parquet says so without the signature", async (context) => {
    const { source } = await serve(context, "ring.parquet", { file: new Uint8Array(5000) });
    const said = await failure(source.schema());
    expect(said).toMatch(/parquet/i);
    expect(said).not.toMatch(/s3cret|ngv-parts/);
  });

  test("does not come here twice, whatever is asked of it", async (context) => {
    const { source, seen, sent } = await serve(context, "ring.parquet", { file });
    for (const near of [7, COUNT - 7]) await source.materialize({ ...ends, seeds: [at(near)] });
    // A little over, for the look at its first byte.
    expect(sent()).toBeLessThanOrEqual(file.length + 1);
    const requests = seen.length;
    await source.materialize(ends);
    expect(seen).toHaveLength(requests);
  });

  test("is given back whole where it is small, and only there", async (context) => {
    const small = parquetWriteBuffer({ columnData: [{ name: "a", data: ["x", "y"] }] });
    const text = new TextEncoder().encode("a,b\nx,y\n");
    for (const [name, bytes] of [
      ["small.parquet", new Uint8Array(small)],
      ["small.csv", text],
    ] as const) {
      const { source } = await serve(context, name, { file: bytes });
      const whole = await source.whole!();
      expect(whole!.name).toBe(name);
      expect(new Uint8Array(await whole!.arrayBuffer())).toEqual(bytes);
    }
    const zipped = await serve(context, "small.csv.gz", { file: gzipSync(text) });
    expect(await zipped.source.whole!()).toBeNull();
    expect((await zipped.source.schema()).tables[0].rowCount).toBe(1);
    const large = await serve(context, "ring.parquet", { file: long });
    expect(await large.source.whole!()).toBeNull();
    expect(large.sent()).toBeLessThan(long.length);
    expect((await large.source.schema()).tables[0].rowCount).toBe(WORKING_SET_LIMIT + 1);
  });

  test("says so when the server stops answering, and goes on once it does", async (context) => {
    const { source, state } = await serve(context, "ring.parquet", { file });
    await source.schema();
    state.stalls = true;
    expect(await failure(weights(source, at(COUNT - 7)))).toMatch(/^The server stopped answering/);
    state.stalls = false;
    expect(await weights(source, at(COUNT - 7))).toEqual(LAST);
  });

  test.for(["stop", "dispose"] as const)(
    "is let go of at once by %s while the server keeps it waiting",
    async (letGo, context) => {
      const { source, state } = await serve(context, "ring.parquet", { file });
      await source.schema();
      state.stalls = true;
      const waits = new Promise((done) => (state.onRequest = done));
      const answers = [weights(source, at(COUNT - 7)), source.lookupIds(ends, [at(7)])];
      const failures = Promise.all(answers.map(failure));
      await waits;
      const before = [...threads];
      const start = performance.now();
      source[letGo]!();
      expect(await failures).toEqual(["This source was closed.", "This source was closed."]);
      expect(performance.now() - start).toBeLessThan(500);
      await vi.waitFor(() => expect(before.some((thread) => !threads.has(thread))).toBe(true));

      // What was asked can be asked again of one that was only stopped.
      state.stalls = false;
      const again = weights(source, at(COUNT - 7));
      if (letGo === "stop") expect(await again).toEqual(LAST);
      else expect(await failure(again)).toBe("This source was closed.");
    },
  );

  test.for(["ring.parquet", "far.csv"])(
    "ends its requests with it, for %s that is not here yet",
    async (name, context) => {
      const { source, state } = await serve(context, name, { file, stalls: true });
      const asked = new Promise<IncomingMessage>((done) => (state.onRequest = done));
      const failed = failure(source.whole!());
      const request = await asked;
      const gone = new Promise((done) => request.socket.once("close", done));
      source.dispose();
      expect(await failed).toBe("This source was closed.");
      await gone;
    },
  );

  test("is downloaded once if it is text", async (context) => {
    const lines = Array.from({ length: 50_000 }, (_, i) => `a${i},a${i + 1}\n`);
    const text = `src,dst\n${lines.join("")}`;
    const { source, seen } = await serve(context, "far.csv", {
      file: new TextEncoder().encode(text),
    });
    expect((await source.schema()).tables[0].rowCount).toBe(50_000);
    expect(await source.lookupIds({ ...ends, table: "far" }, ["a7"])).toEqual(["a7"]);
    expect(seen).toEqual([{ method: "GET", range: null, bytes: text.length }]);
  });
});

// On its own, or the threads would be those of other tests as well.
test.sequential("an engine that has not started yet is ended at once", async () => {
  const ended = vi.spyOn(ThreadedWorker.prototype, "terminate");
  const running = new Set(threads);
  const source = duckdbSource(new File([csv], `${FIXTURE.name}.csv`));
  const failed = failure(source.schema());
  await vi.waitFor(() => expect([...threads].some((thread) => !running.has(thread))).toBe(true), {
    interval: 1,
  });
  expect(ended).not.toHaveBeenCalled();
  source.dispose();
  expect(ended).toHaveBeenCalledTimes(1);
  ended.mockRestore();
  expect(await failed).toBe("This source was closed.");
});
