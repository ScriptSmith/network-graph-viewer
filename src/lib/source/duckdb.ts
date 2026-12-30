import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import ehWasm from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import ehWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";
import parquetReader from "./extension/parquet.duckdb_extension.wasm?url";
import type { CellValue, Column, Row, Table } from "../../types";
import { compoundKey } from "../cells";
import { buildDoc, DEFAULT_NODE_ID_COLUMN } from "../doc";
import type { Bins } from "../histogram";
import { toCell } from "../parquet";
import { columnType } from "./cellSql";
import { WORKING_SET_LIMIT } from "./limits";
import { remoteError } from "./remote";
import * as Sql from "./sql";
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
import type { Query } from "./sql";

/**
 * The query engine, over a file far bigger than the working set.
 *
 * Reached only through a dynamic `import()` from the page app's open flow, so
 * a session that never opens a large file never fetches the eight megabytes of
 * wasm, and the widget and standalone bundles never carry it at all.
 *
 * Two decisions shape everything here. Opening costs metadata and nothing
 * else: no scans, no aggregates, no directory, because a card that takes a
 * minute to appear has already lost to the thing it replaced. And there is no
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

/** Past this many distinct nodes, searching scans instead of using a directory. */
export const DIRECTORY_LIMIT = 5_000_000;

/** More columns of nothing than this in one file, and the rest read as numbers. */
const MAX_NULL_COLUMNS = 10_000;

interface Engine {
  db: AsyncDuckDB;
  connection: AsyncDuckDBConnection;
  worker: Worker;
}

async function start(): Promise<Engine> {
  const duckdb = await import("@duckdb/duckdb-wasm");
  const worker = new Worker(BUNDLE.mainWorker, { type: "module" });
  const logger = new duckdb.VoidLogger();
  const db = new duckdb.AsyncDuckDB(logger, worker);
  await db.instantiate(BUNDLE.mainModule);
  const connection = await db.connect();
  return { db, connection, worker };
}

/** What the last path segment of a URL calls the file, for the reader choice. */
export function urlFileName(url: string): string {
  try {
    const tail = new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "";
    return tail || "remote";
  } catch {
    return "remote";
  }
}

/**
 * A remote file, read over HTTP by byte range. The default bundle carries
 * httpfs, so a parquet footer costs one ranged request the way a local one
 * costs one slice; whether the server allows a cross-origin read is the
 * server's decision, and `remoteError` is what says so when it does not.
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
  /** The node directory and the columns it is of; no name when it would not fit. */
  let directory: { ends: string; name: string | null } | null = null;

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
      try {
        const started = await start();
        for (const setting of Sql.OWN_EXTENSIONS) await run(started, setting);
        if (Sql.readerFor(fileName) === "read_parquet") {
          await run(started, Sql.loadExtension(PARQUET_READER()));
        }
        // A dropped file is read by byte range through the browser's own
        // reader, a URL by ranged HTTP requests: nothing copies the whole
        // thing into the wasm heap either way.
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
        await run(started, Sql.createView(view, fileName));
        const columns = await describe(started);
        if (Sql.readerFor(fileName) === "read_parquet") {
          const nulls = await run(started, Sql.nullColumns(fileName, MAX_NULL_COLUMNS));
          const empty = new Set(nulls.map((row) => row.name));
          for (const column of columns) if (empty.has(column.name)) column.type = "NULL";
        }
        await run(started, Sql.createView(view, fileName, columns));
        // Disposal can arrive while the start was in flight; an engine with no
        // owner left must take itself down rather than hold a worker forever.
        if (disposed) {
          teardown(started);
          throw new Error("This source was closed.");
        }
        engine = started;
        return started;
      } catch (e) {
        // A failed start must not jam the source: the next question asked
        // starts a fresh attempt instead of re-reading a held rejection.
        opening = null;
        throw e;
      }
    })();
    return opening;
  };

  const run = async (target: Engine, query: Query): Promise<Row[]> => {
    if (query.params.length === 0) {
      const result = await target.connection.query(query.sql);
      return rowsOf(result);
    }
    const statement = await target.connection.prepare(query.sql);
    try {
      return rowsOf(await statement.query(...query.params));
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
        await ask(Sql.createDirectory("ngv_nodes", ends, DIRECTORY_LIMIT));
        name = "ngv_nodes";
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

  const answers: Omit<DataSource, "kind" | "searchMode" | "dispose"> = {
    async schema(): Promise<SourceSchema> {
      const columns: Column[] = (await describe(await open())).map(({ name, type }) => ({
        name,
        type: columnType(type),
      }));
      const rowCount = numberOf(await scalar(Sql.countRows(view), "n"));
      return { tables: [{ name: view, columns, rowCount }] };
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

    async bins(table, column, count): Promise<Bins | null> {
      const extent = await this.range(table, column);
      if (extent === null) return null;
      if (extent.min === extent.max) {
        // Numeric cells only, the way `computeBins` over `numericValues`
        // counts: a null or a stray word is not in any bucket.
        const n = numberOf(await scalar(Sql.countNumeric(view, column), "n"));
        return { counts: [n], min: extent.min, max: extent.max, step: 1 };
      }
      const rows = await ask(Sql.binCounts(view, column, extent.min, extent.max, count));
      const counts = new Array<number>(count).fill(0);
      for (const row of rows) {
        const at = numberOf(row.bin);
        if (at >= 0 && at < count) counts[at] = numberOf(row.n);
      }
      // The step the brackets move by is the one `computeBins` would have
      // chosen, worked out from the extent rather than from every value.
      const span = extent.max - extent.min;
      const integers = Number.isInteger(extent.min) && Number.isInteger(extent.max);
      return {
        counts,
        min: extent.min,
        max: extent.max,
        step: integers && span >= 1 ? Math.max(1, Math.round(span / 100)) : span / 100,
      };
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
        edgeRows = await ask(Sql.selectFromTop(bounded, bounded.edgeLimit));
        const seen = new Set<string>();
        for (const row of edgeRows) {
          const s = row[bounded.source];
          const t = row[bounded.target];
          if (s !== null && s !== undefined) seen.add(String(s));
          if (t !== null && t !== undefined) seen.add(String(t));
        }
        nodeIds = [...seen];
      } else {
        hops = await walk(bounded);
        total = numberOf(await scalar(Sql.countRowsSelected(bounded), "n"));
        if (total > bounded.edgeLimit) total = null;
        edgeRows = await ask(Sql.selectRows(bounded, bounded.edgeLimit));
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
      throw input instanceof File || disposed ? e : await remoteError(input.url, e);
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
 */
function rowsOf(result: { toArray(): unknown[] }): Row[] {
  const out: Row[] = [];
  for (const record of result.toArray()) {
    const row: Row = {};
    for (const [key, value] of Object.entries(record as Record<string, unknown>)) {
      row[key] = cellOf(value);
    }
    out.push(row);
  }
  return out;
}
