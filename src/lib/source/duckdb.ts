import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import ehWasm from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import ehWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";
import parquetReader from "./extension/parquet.duckdb_extension.wasm?url";
import type { CellValue, Column, Row, Table } from "../../types";
import { cellToId, compoundKey } from "../cells";
import { buildDoc, DEFAULT_NODE_ID_COLUMN } from "../doc";
import type { Bins } from "../histogram";
import { isIdName, settleColumn, type ColumnReading } from "../infer";
import { toCell } from "../parquet";
import { guessMapping, inferColumnRole, layoutAsText, textLayout, type TextLayout } from "../parse";
import { layoutWithoutQuotes } from "../quotes";
import { columnType } from "./cellSql";
import * as Csv from "./csvSql";
import { WORKING_SET_LIMIT } from "./limits";
import { remoteError, urlFileName } from "./remote";
import * as Sql from "./sql";
import { asUtf8, encodingOf, openingOf, scanQuotes } from "./textFile";
import type {
  DataSource,
  DistinctValue,
  EdgeSelection,
  Endpoints,
  HopCount,
  MaterializeResult,
  NeighborhoodCounts,
  NodeCount,
  NodeHit,
  SourceSchema,
} from "./types";
import type { Query, SqlParam } from "./sql";

/**
 * The query engine, over a file far bigger than the working set.
 *
 * Reached only through a dynamic `import()` from the page app's open flow, so
 * a session that never opens a large file never fetches the eight megabytes of
 * wasm, and the widget and standalone bundles never carry it at all.
 *
 * Two decisions shape everything here. Opening a parquet file costs metadata
 * and nothing else: no scans, no aggregates, no directory, because a card that
 * takes a minute to appear has already lost to the thing it replaced. Text
 * states neither its types nor how many rows it has, so it costs one pass, or
 * two where cells have to be tidied first. And there is no
 * spilling to disk in a wasm32 heap, so every statement carries a ceiling and
 * the budget is checked by counting before anything is fetched. A selection
 * that will not fit is reported, never attempted.
 */

/** The single-threaded build. Pages cannot set COOP/COEP, so threads are out. */
const BUNDLE = { mainModule: ehWasm, mainWorker: ehWorker };

/**
 * What reads parquet is an extension the npm package leaves out. This is the
 * one from https://extensions.duckdb.org/v1.4.3/wasm_eh/, and it is good only
 * for the engine version it is named for, so the two are updated together.
 */
const PARQUET_READER = () => new URL(parquetReader, location.href).href;

/**
 * What a text file in another encoding is called once it has been put into
 * UTF-8. No file has a slash in its name, here or in any name of our own.
 */
const RECODED = "ngv/text.csv";

/**
 * How much a statement's parameters may come to, in characters. The engine puts
 * them on its stack of a megabyte, where it also works, and does not notice
 * when they don't fit: it writes over its own memory and answers nothing again.
 */
const PARAMS_LIMIT = 100_000;

/** Past this many distinct nodes, searching scans instead of using a directory. */
export const DIRECTORY_LIMIT = 5_000_000;

/** How many rows say what a column's values are for: as many as `inferColumnRole` looks at. */
const ROLE_ROWS = 200;

/** How much of what a parquet file declares is looked at, every part of a column counted. */
const MAX_DECLARED = 100_000;

/** What came out of opening delimited text. */
interface OpenedText {
  columns: (Csv.WrittenColumn & { reading: ColumnReading })[];
  rowCount: number;
  /** Whether it has cells that a quote left open could have made. */
  wide: boolean;
}

interface Engine {
  db: AsyncDuckDB;
  connection: AsyncDuckDBConnection;
  worker: Worker;
}

async function start(): Promise<Engine> {
  const duckdb = await import("@duckdb/duckdb-wasm");
  const worker = new Worker(BUNDLE.mainWorker, { type: "module" });
  try {
    const logger = new duckdb.VoidLogger();
    const db = new duckdb.AsyncDuckDB(logger, worker);
    await db.instantiate(BUNDLE.mainModule);
    const connection = await db.connect();
    return { db, connection, worker };
  } catch (e) {
    worker.terminate();
    throw e;
  }
}

/**
 * A remote file, which the engine downloads whole and keeps in memory. Whether
 * a cross-origin read is allowed is the server's decision, and `remoteError` is
 * what says so when it is not.
 */
export interface RemoteSource {
  url: string;
}

export function duckdbSource(
  input: File | RemoteSource,
  options: { edgeLimit?: number } = {},
): DataSource {
  const budget = options.edgeLimit ?? WORKING_SET_LIMIT;
  const fileName = input instanceof File ? input.name : urlFileName(input.url);
  const view = fileName.replace(/\.[^.]+$/, "") || "Source";
  let engine: Engine | null = null;
  let opening: Promise<Engine> | null = null;
  let disposed = false;
  let schema: SourceSchema | null = null;
  /** The columns of a parquet file that the engine would read wrong. */
  let leftOut: Sql.FileColumn[] = [];
  /** Set for delimited text, whose types and row count come out of opening it. */
  let delimited: OpenedText | null = null;
  /** The node directory and the columns it is of; no name when it would not fit. */
  let directory: { ends: string; name: string | null } | null = null;

  const unreadable = (line: string) => `Line ${line} of "${fileName}" could not be read.`;

  const teardown = (started: Engine) => {
    void started.connection
      .close()
      .then(() => started.db.terminate())
      .finally(() => started.worker.terminate());
  };

  /** The engine, started once and only when something actually asks. */
  const open = async (): Promise<Engine> => {
    if (disposed) throw new Error("This source was closed.");
    if (engine !== null) return engine;
    opening ??= (async () => {
      let started: Engine | null = null;
      try {
        started = await start();
        for (const setting of Sql.OWN_EXTENSIONS) await run(started, setting);
        if (Sql.isParquet(fileName)) {
          await run(started, Sql.loadExtension(PARQUET_READER()));
        }
        // A dropped file is read by byte range through the browser's own
        // reader, so nothing copies the whole thing into the wasm heap. One
        // behind a link does end up there.
        const duckdb = await import("@duckdb/duckdb-wasm");
        if (input instanceof File) {
          await started.db.registerFileHandle(
            fileName,
            input,
            duckdb.DuckDBDataProtocol.BROWSER_FILEREADER,
            true,
          );
        } else {
          await started.db.registerFileURL(
            fileName,
            input.url,
            duckdb.DuckDBDataProtocol.HTTP,
            false,
          );
        }
        if (Sql.isParquet(fileName)) {
          await run(started, Sql.createView(view, fileName));
          const columns = await describe(started);
          const declared = partsByColumn(
            await run(started, Sql.declaredTypes(fileName, MAX_DECLARED)),
          );
          const readable = columns.filter((column, i) => {
            const parts = declared[i] ?? [];
            // Described as an integer, though there is nothing in it.
            if (parts[0]?.logical_type === "NullType()") column.type = "NULL";
            return !parts.some(isTooWide);
          });
          leftOut = columns.filter((column) => !readable.includes(column));
          await run(started, Sql.createView(view, fileName, readable));
        } else {
          delimited = await openText(started);
        }
        // Disposal can arrive while the start was in flight; an engine with no
        // owner left must take itself down rather than hold a worker forever.
        if (disposed) throw new Error("This source was closed.");
        engine = started;
        return started;
      } catch (e) {
        // A failed start must not jam the source: the next question asked
        // starts a fresh attempt instead of re-reading a held rejection.
        opening = null;
        if (started !== null) teardown(started);
        throw e;
      }
    })();
    return opening;
  };

  /** The text file's own bytes, from the start. */
  const bytes = async (): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> => {
    const response = input instanceof File ? new Response(input) : await fetch(input.url);
    if (!response.ok || response.body === null) throw new Error("The link could not be read.");
    // The engine unzips a file that is named like one, and so does this.
    return fileName.toLowerCase().endsWith(".gz")
      ? response.body.pipeThrough(new DecompressionStream("gzip"))
      : response.body;
  };

  /**
   * Work out how a text file is laid out and what its columns hold, and make
   * the view of it. Counting takes a pass over the whole file, which knowing
   * how many rows there are takes as well.
   */
  const openText = async (target: Engine) => {
    const attempt = async (name: string, text: string, stream: typeof bytes) => {
      const layout = await textLayout(text);
      const checkWidth = ({ names }: TextLayout) => {
        if (names.length > 1) return;
        throw new Error(`"${fileName}" needs at least two columns to be an edge list.`);
      };
      // A quote left open in the header takes rows for part of a name.
      const isTorn =
        text.includes('"') &&
        (layout.names.length < 2 || layout.names.some((n) => /[\r\n]/.test(n)));
      let opened: OpenedText | null = null;
      let failure: unknown = null;
      if (!isTorn) {
        checkWidth(layout);
        try {
          opened = await typeText(target, name, layout);
          if (!opened.wide) return opened;
        } catch (e) {
          // A cell gets this long when the quote that opens it is never closed.
          if (!(e instanceof Error) || !/maximum line size/i.test(e.message)) throw e;
          failure = e;
        }
      }
      const plain = await layoutWithoutQuotes(
        fileName,
        layout,
        () => layoutAsText(text),
        async (rows) => scanQuotes(await stream(), rows),
      );
      if (failure !== null && plain === null) throw failure;
      checkWidth(plain ?? layout);
      if (plain !== null) return typeText(target, name, plain, false);
      return opened ?? typeText(target, name, layout);
    };
    const recoded = async (encoding: string) => {
      const file = new File([await asUtf8(await bytes(), encoding)], "text");
      const duckdb = await import("@duckdb/duckdb-wasm");
      const protocol = duckdb.DuckDBDataProtocol.BROWSER_FILEREADER;
      await target.db.registerFileHandle(RECODED, file, protocol, true);
      const text = (await openingOf(file.stream()))?.text ?? "";
      return attempt(RECODED, text, async () => file.stream());
    };
    const opening = await openingOf(await bytes());
    if (opening === null) throw new Error(`"${fileName}" does not hold text.`);
    if (opening.encoding !== null) return recoded(opening.encoding);
    try {
      return await attempt(fileName, opening.text, bytes);
    } catch (e) {
      // Nothing but reading it all shows that a file is not in UTF-8.
      if (!(e instanceof Error) || !/not utf-8 encoded|invalid unicode/i.test(e.message)) throw e;
      return recoded(await encodingOf(await bytes()));
    }
  };

  const typeText = async (
    target: Engine,
    name: string,
    layout: TextLayout,
    quoted = true,
  ): Promise<OpenedText> => {
    const { delimiter } = layout;
    const names = Csv.distinctNames(layout.names);
    const { source, target: to } = guessMapping({
      name: "",
      columns: names.map((column) => ({ name: column, type: "text" })),
      rows: [],
    });
    const columns: Csv.TextColumn[] = names.map((column) => ({
      name: column,
      id: isIdName(column) || column === source || column === to,
      untidy: false,
      dropFloat: false,
    }));
    const table = { fileName: name, layout, columns, quoted, hasBlankRows: false };
    let rowCount = 0;
    let wide = false;
    const count = async () => {
      const [row] = await run(target, Csv.countKinds(table));
      const blank = numberOf(row.blank);
      rowCount = numberOf(row.n) - blank;
      // Once left out they are not there to be counted again.
      table.hasBlankRows ||= blank > 0;
      wide = quoted && row.wide === true;
      return columns.map((_, i) => Csv.readCounts(row[`c${i}`]));
    };

    let kinds = await count();
    for (const [i, column] of columns.entries()) column.untidy = Csv.isUntidy(kinds[i]);
    if (columns.some((column) => column.untidy)) kinds = await count();

    // pandas writes the ids at one end as 2.0: see `matchFloatEnds` in parse.ts.
    const ends = [source, to].map((end) => names.indexOf(end));
    for (const [whole, float] of [ends, ends.toReversed()]) {
      if (!Csv.wholeIds(kinds[whole]).whole || !Csv.wholeIds(kinds[float]).float) continue;
      columns[float].dropFloat = true;
      kinds = await count();
    }

    const tallies = kinds.map((counts) => Csv.tallyOf(counts, delimiter));
    const readings = columns.map(({ id }, i) => settleColumn(tallies[i], { id, delimiter }));
    await run(target, Csv.createTextView(view, table, readings, tallies));
    const written = Csv.writtenColumns(columns, readings);
    return {
      columns: written.map((column, i) => ({ ...column, reading: readings[i] })),
      rowCount,
      wide,
    };
  };

  /** Put the lists where the statement will look for them, and number them. */
  const bind = async (target: Engine, params: Query["params"]): Promise<SqlParam[]> => {
    if (params.some(Array.isArray)) await run(target, Sql.createLists());
    const bound: SqlParam[] = [];
    for (const [i, param] of params.entries()) {
      if (Array.isArray(param)) {
        for (const part of Sql.fillList(i, param)) await run(target, part);
      }
      bound.push(Array.isArray(param) ? i : param);
    }
    return bound;
  };

  const run = async (target: Engine, query: Query): Promise<Row[]> => {
    if (query.params.length === 0) {
      const result = await target.connection.query(query.sql);
      return rowsOf(result);
    }
    const params = await bind(target, query.params);
    if (JSON.stringify(params).length > PARAMS_LIMIT) {
      throw new Error("That is too long to look for in a file this large.");
    }
    const statement = await target.connection.prepare(query.sql);
    try {
      return rowsOf(await statement.query(...params));
    } finally {
      await statement.close();
    }
  };

  const describe = async (target: Engine): Promise<Sql.FileColumn[]> =>
    (await run(target, Sql.describeTable(view))).map((row) => ({
      name: String(row.column_name ?? ""),
      type: String(row.column_type ?? ""),
    }));

  const ask = async (query: Query): Promise<Row[]> => run(await open(), query);

  /** One scalar out of a one-row answer. */
  const scalar = async (query: Query, key: string): Promise<CellValue> => {
    const rows = await ask(query);
    return rows[0]?.[key] ?? null;
  };

  const numberOf = (value: CellValue): number => {
    const n = typeof value === "number" ? value : Number(value);
    return isFinite(n) ? n : 0;
  };

  /**
   * The node directory, built once for a pair of endpoint columns and only when
   * the estimate says it will fit. Above the cap there is no directory and
   * every search is a scan, which the card says out loud.
   */
  const directoryFor = async (ends: Endpoints): Promise<string | null> => {
    const key = compoundKey(ends.table, ends.source, ends.target);
    if (directory?.ends === key) return directory.name;
    const estimate = numberOf(await scalar(Sql.approxNodeCount(ends), "n"));
    let name: string | null = null;
    if (estimate <= DIRECTORY_LIMIT) {
      try {
        await ask(Sql.createDirectory("ngv/nodes", ends, DIRECTORY_LIMIT));
        name = "ngv/nodes";
      } catch {
        // A directory that will not fit is not a failure of the search, only of
        // the shortcut, so the scanning path takes over silently.
      }
    }
    directory = { ends: key, name };
    return name;
  };

  /**
   * Run the walk into the temp table, and report what each hop brought in. It
   * ends early, one node past the budget, when there is more than will fit.
   */
  const walk = async (selection: EdgeSelection): Promise<HopCount[]> => {
    await ask(Sql.createReached());
    if (selection.seeds.length > 0) await ask(Sql.seedFromSource(selection, selection.seeds));
    const hops: HopCount[] = [
      { depth: 0, nodes: numberOf(await scalar(Sql.countReachedAt(0), "n")) },
    ];
    let room = selection.edgeLimit + 1;
    for (let depth = 1; depth <= selection.depth && room > 0; depth++) {
      await ask(Sql.expandHop(selection, depth, room));
      const nodes = numberOf(await scalar(Sql.countReachedAt(depth), "n"));
      hops.push({ depth, nodes });
      if (nodes === 0) break;
      room -= nodes;
    }
    return hops;
  };

  const readSchema = async (target: Engine): Promise<SourceSchema> => {
    const columns: Column[] =
      delimited?.columns.map(({ name, reading }) => ({ name, type: reading.type })) ??
      (await describe(target)).map(({ name, type }) => ({ name, type: columnType(type) }));
    const rowCount = delimited?.rowCount ?? numberOf(await scalar(Sql.countRows(view), "n"));
    const rows = await rowsBy(Sql.firstRows(view, ROLE_ROWS));
    for (const column of columns) {
      const role = inferColumnRole(rows, column.name, column.type);
      if (role !== undefined) column.role = role;
    }
    const notes = leftOut.map(
      ({ name }) =>
        `"${name}" holds decimals too long to read from a file this large, so it was left out.`,
    );
    return { tables: [{ name: view, columns, rowCount }], ...(notes.length > 0 && { notes }) };
  };

  /** Whole rows of the file, with the cells the app would have read in them. */
  const rowsBy = async (query: Query): Promise<Row[]> => {
    if (delimited === null) return ask(query);
    const rows = await ask(Csv.asWritten(query, delimited.columns));
    for (const { name, reading } of delimited.columns) {
      if (reading.type !== "text") for (const row of rows) row[name] = reading.read(row[name]);
    }
    return rows;
  };

  const answers: Omit<DataSource, "kind" | "searchMode" | "dispose"> = {
    async schema(): Promise<SourceSchema> {
      schema ??= await readSchema(await open());
      return schema;
    },

    async distinct(_table, column, limit): Promise<DistinctValue[]> {
      const rows = await ask(Sql.distinctValues(view, column, limit));
      return rows.map((row) => ({ value: row.value ?? null, count: numberOf(row.n) }));
    },

    async range(_table, column) {
      const rows = await ask(Sql.columnRange(view, column));
      const lo = rows[0]?.lo;
      const hi = rows[0]?.hi;
      if (typeof lo !== "number" || typeof hi !== "number") return null;
      return { min: lo, max: hi };
    },

    async bins(table, column, most): Promise<Bins | null> {
      const extent = await this.range(table, column);
      if (extent === null) return null;
      const { min, max } = extent;
      // Numeric cells only, the way `computeBins` over `numericValues` counts:
      // a null or a stray word is not in any bucket.
      const [row] = await ask(Sql.countNumeric(view, column));
      const n = numberOf(row.n);
      if (min === max) return { counts: [n], min, max, step: 1 };

      // As many buckets as `computeBins` makes, and the step it would choose:
      // whole numbers never get more than there are values to fill.
      const integers = numberOf(row.whole) === n;
      const span = max - min;
      const count = integers ? Math.min(most, span + 1) : most;
      const rows = await ask(Sql.binCounts(view, column, min, max, count));
      const counts = new Array<number>(count).fill(0);
      for (const row of rows) {
        const at = numberOf(row.bin);
        if (at >= 0 && at < count) counts[at] = numberOf(row.n);
      }
      const step = integers && span >= 1 ? Math.max(1, Math.round(span / 100)) : span / 100;
      return { counts, min, max, step };
    },

    async nodeCount(ends): Promise<NodeCount> {
      const value = numberOf(await scalar(Sql.approxNodeCount(ends), "n"));
      // Always an estimate: counting exactly is a full distinct pass over both
      // endpoint columns, which is the work this exists to avoid.
      return { value, approximate: true };
    },

    async searchNodes(ends, query, limit): Promise<NodeHit[]> {
      if (query.trim() === "") return [];
      const name = await directoryFor(ends);
      const rows = await ask(
        name === null
          ? Sql.searchScan(ends, query, limit)
          : Sql.searchDirectory(name, query, limit),
      );
      return rows.map((row) => ({ id: String(row.id ?? ""), label: null }));
    },

    async lookupIds(ends, ids): Promise<string[]> {
      if (ids.length === 0) return [];
      const rows = await ask(Sql.knownIds(ends, ids));
      const known = new Set(rows.map((row) => String(row.id ?? "")));
      const seen = new Set<string>();
      const found: string[] = [];
      // Filtered against the asked list rather than returned as the engine
      // ordered it, so the answer is deduplicated and in the caller's order.
      for (const id of ids) {
        if (seen.has(id) || !known.has(id)) continue;
        seen.add(id);
        found.push(id);
      }
      return found;
    },

    async neighborhood(selection): Promise<NeighborhoodCounts> {
      const bounded = { ...selection, edgeLimit: selection.edgeLimit || budget };
      if (bounded.seeds.length === 0) {
        // Counted under the same constraint the load applies, or the card
        // would promise one graph and Load would bring in another.
        const total = numberOf(await scalar(Sql.countFromTop(bounded), "n"));
        const nodes = numberOf(
          await scalar(Sql.countNodesFromTop(bounded, bounded.edgeLimit), "n"),
        );
        return {
          hops: [],
          nodes,
          edges: Math.min(total, bounded.edgeLimit),
          truncated: total > bounded.edgeLimit,
        };
      }
      const hops = await walk(bounded);
      const nodes = numberOf(await scalar(Sql.countReached(), "n"));
      // Counted, never fetched: the budget question is answered before any
      // rows are built, which is the whole point of asking it separately.
      const edges = numberOf(await scalar(Sql.countRowsSelected(bounded), "n"));
      return {
        hops,
        nodes,
        edges: Math.min(edges, bounded.edgeLimit),
        truncated: edges > bounded.edgeLimit,
      };
    },

    async materialize(selection): Promise<MaterializeResult> {
      const bounded = { ...selection, edgeLimit: selection.edgeLimit || budget };
      const described = await this.schema();
      const columns = described.tables[0]?.columns ?? [];

      let hops: HopCount[] = [];
      let edgeRows: Row[];
      let nodeIds: string[];
      let total: number | null;

      if (bounded.seeds.length === 0) {
        total = numberOf(await scalar(Sql.countFromTop(bounded), "n"));
        edgeRows = await rowsBy(Sql.selectFromTop(bounded, bounded.edgeLimit));
        const seen = new Set<string>();
        for (const row of edgeRows) {
          for (const end of [bounded.source, bounded.target]) {
            const id = cellToId(row[end]);
            if (id !== null) seen.add(id);
          }
        }
        nodeIds = [...seen];
      } else {
        hops = await walk(bounded);
        total = numberOf(await scalar(Sql.countRowsSelected(bounded), "n"));
        if (total > bounded.edgeLimit) total = null;
        edgeRows = await rowsBy(Sql.selectRows(bounded, bounded.edgeLimit));
        const reached = await ask(
          Sql.selectReachedIds(bounded.seeds.length + bounded.edgeLimit + 1),
        );
        nodeIds = reached.map((row) => String(row.id ?? ""));
      }

      const edges: Table = { name: view, columns, rows: edgeRows };
      const nodes: Table = {
        name: "Nodes",
        columns: [{ name: DEFAULT_NODE_ID_COLUMN, type: "text" }],
        rows: nodeIds.map((id) => ({ [DEFAULT_NODE_ID_COLUMN]: id })),
      };
      const doc = buildDoc(fileName, edges, {
        nodes,
        mapping: { source: bounded.source, target: bounded.target, attrs: [] },
      });
      return {
        doc,
        hops,
        truncated:
          total === null || total > edgeRows.length ? { read: edgeRows.length, total } : undefined,
      };
    },
  };

  /**
   * One question at a time. A walk keeps what it has reached in a table and
   * reads it back over several statements, so a second walk started in between
   * would answer with some of each.
   */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(question: () => Promise<T>): Promise<T> => {
    const answer = last.then(question).catch(async (e: unknown) => {
      const line = lineOf(e);
      // The engine's own words go on to repeat the line, and what comes after it.
      const error = line === undefined ? e : new Error(unreadable(line));
      throw input instanceof File || disposed ? error : await remoteError(input.url, error);
    });
    last = answer.catch(() => {});
    return answer;
  };

  return {
    kind: "duckdb",
    schema: () => inTurn(() => answers.schema()),
    distinct: (...asked) => inTurn(() => answers.distinct(...asked)),
    range: (...asked) => inTurn(() => answers.range(...asked)),
    bins: (...asked) => inTurn(() => answers.bins(...asked)),
    nodeCount: (ends) => inTurn(() => answers.nodeCount(ends)),
    searchNodes: (...asked) => inTurn(() => answers.searchNodes(...asked)),
    lookupIds: (...asked) => inTurn(() => answers.lookupIds(...asked)),
    neighborhood: (selection) => inTurn(() => answers.neighborhood(selection)),
    materialize: (selection) => inTurn(() => answers.materialize(selection)),

    searchMode() {
      if (directory === null) return null;
      return directory.name === null ? "scan" : "directory";
    },

    dispose() {
      // Terminal, and safe mid-start: the open path checks the flag when the
      // engine finally arrives and takes it down itself.
      disposed = true;
      const started = engine;
      engine = null;
      opening = null;
      directory = null;
      if (started !== null) teardown(started);
    },
  };
}

/** What a parquet file declares of each of its columns: the column, then any parts it has. */
function partsByColumn(declared: Row[]): Row[][] {
  const columns: Row[][] = [];
  // How many parts are still to come of the column in hand. The first of them
  // all is the table, which has the columns for its parts.
  let left = 0;
  for (const part of declared.slice(1)) {
    if (left === 0) {
      columns.push([]);
      left = 1;
    }
    columns.at(-1)!.push(part);
    left += Number(part.num_children ?? 0) - 1;
  }
  return columns;
}

/**
 * Whether these are decimals of more digits than the engine has a type for. It
 * reads them eight bytes at a time as fractions, and gets the last ones wrong
 * unless there are eight of those as well.
 */
const isTooWide = ({ precision, type_length }: Row): boolean =>
  Number(precision) > 38 && (type_length === null || Number(type_length) % 8 !== 0);

/** The line of the file that the engine could not read, if that is what failed. */
function lineOf(error: unknown): string | undefined {
  return error instanceof Error ? /CSV Error on Line: (\d+)/.exec(error.message)?.[1] : undefined;
}

/**
 * A value of the view as a cell, which all but the widest whole numbers are
 * already. Those come as an Arrow decimal, an array that prints as its digits.
 */
function cellOf(value: unknown): CellValue {
  return toCell(value instanceof Uint32Array ? BigInt(String(value)) : value);
}

/**
 * Arrow's own row objects are proxies over the columnar buffers, and reading
 * one field goes through a getter per access. Copied out once here into plain
 * rows, which is what the whole app is built on.
 *
 * Read by the column's place rather than its name, since a row object has names
 * of its own and hides a column called `constructor` behind one.
 */
function rowsOf(result: Awaited<ReturnType<AsyncDuckDBConnection["query"]>>): Row[] {
  const out: Row[] = [];
  const names = result.schema.fields.map((field) => String(field.name));
  for (const batch of result.batches) {
    const columns = names.map((_, i) => batch.getChildAt(i));
    for (let r = 0; r < batch.numRows; r++) {
      const row: Row = {};
      for (let i = 0; i < names.length; i++) row[names[i]] = cellOf(columns[i]?.get(r));
      out.push(row);
    }
  }
  return out;
}
