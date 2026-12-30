import type { ColumnFilter } from "../../types";
import type { EgoWhere } from "../filter";
import { PARQUET_EXTENSIONS } from "../parquet";
import { amountOf, cellSql, keyOf, parseType } from "./cellSql";
import { ident, literal } from "./quote";
import type { ColumnPredicate, EdgeSelection, Endpoints } from "./types";

/**
 * Every statement the engine runs, built here and, for what reading delimited
 * text takes, in csvSql.ts.
 *
 * These are pure functions from a selection to SQL, which is the whole point:
 * an engine that only starts inside a browser with a wasm heap is awkward to
 * assert against, but the SQL it would run is a string, and a string can be
 * tested anywhere. What the backend does at runtime is send these somewhere.
 *
 * Two rules hold throughout. Values travel as bound parameters, never as text
 * spliced into a statement, so an id containing a quote is an id rather than a
 * syntax error. And identifiers are quoted by doubling, since a column named
 * `"` is a column a file can perfectly well contain.
 *
 * Everything that could return rows carries a `LIMIT`. There is no spilling to
 * disk in a wasm32 heap: a query whose intermediates do not fit does not run
 * slowly, it fails, so the budget is part of the statement rather than
 * something checked afterwards.
 */

export type SqlParam = string | number | boolean | null;

export interface Query {
  sql: string;
  /**
   * In the order of the placeholders. A list among them stands where the
   * statement wants its number in the table of lists, which it is put in first.
   */
  params: (SqlParam | string[])[];
}

/** Lists of values to look for one in. No file is called this either: see `REACHED`. */
const LISTS = "ngv/lists";

/** How much of a list goes to the engine at a time, in characters. */
const LIST_PART = 10_000;

/** How many values, and no more than a part of them, are parameters of their own. */
const FEW = 100;

/**
 * What to look for a value in. A list of nodes is pasted in at any length, and
 * a long one can't be parameters: see `PARAMS_LIMIT` in duckdb.ts. A short one
 * is, since a table to join would leave the order of the rows to the engine.
 */
function anyOf(values: string[]): Query {
  const few =
    values.length <= FEW && values.reduce((sum, value) => sum + value.length, 0) <= LIST_PART;
  return few
    ? { sql: `(${values.map(() => "?").join(", ")})`, params: values }
    : { sql: `(SELECT value FROM ${ident(LISTS)} WHERE list = ?)`, params: [values] };
}

export function createLists(): Query {
  return {
    sql: `CREATE OR REPLACE TEMP TABLE ${ident(LISTS)} (list INTEGER, value VARCHAR)`,
    params: [],
  };
}

/**
 * Put a list in the table, some values at a time. They go in as one text, which
 * the engine takes apart at a character that none of them holds: a placeholder
 * for each would take it seconds.
 */
export function fillList(list: number, values: string[]): Query[] {
  const parts: string[][] = [];
  let room = 0;
  for (const value of values) {
    if (parts.length === 0 || room < value.length) {
      parts.push([]);
      room = LIST_PART;
    }
    parts[parts.length - 1].push(value);
    room -= value.length + 1;
  }
  return parts.map((part) => {
    let mark = 0x1f;
    while (part.some((value) => value.includes(String.fromCharCode(mark)))) mark++;
    const between = String.fromCharCode(mark);
    return {
      sql: `INSERT INTO ${ident(LISTS)} SELECT ?, unnest(string_split(?, ?))`,
      params: [list, part.join(between), between],
    };
  });
}

/**
 * An endpoint column read as ids: `cellToId` in cells.ts, in SQL. A file is
 * free to store them as numbers or with spaces around them, and the walk has to
 * go by what the app will call them, or a node it is asked for is not found.
 */
export function idOf(column: string, from?: string): string {
  return keyOf(from === undefined ? ident(column) : `${from}.${ident(column)}`);
}

/** Whether a file is parquet, by extension. Anything else is taken for delimited text. */
export function isParquet(fileName: string): boolean {
  return PARQUET_EXTENSIONS.some((extension) => fileName.toLowerCase().endsWith(extension));
}

/**
 * Settings for a new engine. Left to itself it fetches an extension it finds
 * it needs from its makers' server; it gets the one it needs from us.
 */
export const OWN_EXTENSIONS: Query[] = [
  { sql: "SET autoinstall_known_extensions = false", params: [] },
  { sql: "SET autoload_known_extensions = false", params: [] },
];

/** Load an extension from an address of ours. The engine checks its signature. */
export function loadExtension(url: string): Query {
  return { sql: `LOAD ${literal(url)}`, params: [] };
}

/** A column of the file as the engine describes it. */
export interface FileColumn {
  name: string;
  type: string;
}

/**
 * A parquet file registered with the engine, presented as a named view, as
 * `createTextView` in csvSql.ts does for text. Every other statement then names
 * the view, so nothing else has to know which it was, or whether it was a URL.
 *
 * Created twice: once to find out what columns the file has, then again with
 * those, so that the view holds the app's cells rather than the file's values.
 *
 * The file name is inlined rather than bound, which is what a statement that
 * cannot be prepared leaves as the only option. It is the name the app itself
 * registered the handle under, and it is escaped either way.
 */
export function createView(view: string, fileName: string, columns?: FileColumn[]): Query {
  const cells = columns?.map(
    ({ name, type }) => `${cellSql(ident(name), parseType(type))} AS ${ident(name)}`,
  );
  return {
    sql:
      `CREATE OR REPLACE VIEW ${ident(view)} AS ` +
      `SELECT ${cells?.join(", ") ?? "*"} FROM read_parquet(${literal(fileName)})`,
    params: [],
  };
}

/** What a parquet file declares, a column with parts to it followed by those parts. */
export function declaredTypes(fileName: string, limit: number): Query {
  return {
    sql:
      "SELECT type_length, num_children, precision, logical_type " +
      "FROM parquet_schema(?) LIMIT ?",
    params: [fileName, limit],
  };
}

export function describeTable(view: string): Query {
  return { sql: `DESCRIBE SELECT * FROM ${ident(view)}`, params: [] };
}

export function firstRows(view: string, limit: number): Query {
  return { sql: `SELECT * FROM ${ident(view)} LIMIT ?`, params: [limit] };
}

export function countRows(view: string): Query {
  return { sql: `SELECT count(*) AS n FROM ${ident(view)}`, params: [] };
}

export function distinctValues(view: string, column: string, limit: number): Query {
  // Grouped as stored before it is grouped by key: there are few different
  // values, and only those have to be worked out rather than every row.
  return {
    sql:
      `SELECT coalesce(${keyOf("value")}, '') AS value, CAST(sum(n) AS BIGINT) AS n FROM (` +
      `SELECT ${ident(column)} AS value, count(*) AS n FROM ${ident(view)} GROUP BY 1` +
      `) GROUP BY 1 ORDER BY n DESC, 1 LIMIT ?`,
    params: [limit],
  };
}

export function columnRange(view: string, column: string): Query {
  const value = amountOf(ident(column));
  return {
    sql: `SELECT min(${value}) AS lo, max(${value}) AS hi FROM ${ident(view)}`,
    params: [],
  };
}

/** How many cells read as numbers, the way `numericValues` counts, and how many are whole. */
export function countNumeric(view: string, column: string): Query {
  const value = amountOf(ident(column));
  return {
    sql:
      `SELECT count(*) AS n, count(*) FILTER ((${value}) = floor(${value})) AS whole ` +
      `FROM ${ident(view)} WHERE (${value}) IS NOT NULL`,
    params: [],
  };
}

/** Bucket counts over a known range, which `columnRange` has already found. */
export function binCounts(
  view: string,
  column: string,
  min: number,
  max: number,
  count: number,
): Query {
  const value = amountOf(ident(column));
  // The top of the range would land one past the last bucket, so it is pinned.
  return {
    sql:
      `SELECT least(CAST(floor(((${value}) - ?) / ?) AS INTEGER), ?) AS bin, count(*) AS n ` +
      `FROM ${ident(view)} WHERE (${value}) IS NOT NULL GROUP BY 1 ORDER BY 1`,
    params: [min, (max - min) / count, count - 1],
  };
}

/** Both endpoint columns as one column of ids. */
export function nodesQuery(ends: Endpoints): string {
  return (
    `SELECT ${idOf(ends.source)} AS id FROM ${ident(ends.table)} ` +
    `UNION ALL SELECT ${idOf(ends.target)} FROM ${ident(ends.table)}`
  );
}

/**
 * How many nodes there are, near enough.
 *
 * Deliberately approximate. Counting exactly means a full distinct pass over
 * both endpoint columns of the whole source, which on the files this exists
 * for is minutes of work and an aggregate that may not fit; a card that opens
 * at once and says "about" is the better answer.
 */
export function approxNodeCount(ends: Endpoints): Query {
  return { sql: `SELECT approx_count_distinct(id) AS n FROM (${nodesQuery(ends)})`, params: [] };
}

/**
 * A node directory: the distinct ids, materialized once so that searching is
 * instant afterwards. Only built when the estimate says it will fit.
 */
export function createDirectory(name: string, ends: Endpoints, limit: number): Query {
  return {
    sql:
      `CREATE OR REPLACE TABLE ${ident(name)} AS ` +
      `SELECT DISTINCT id FROM (${nodesQuery(ends)}) WHERE id IS NOT NULL LIMIT ?`,
    params: [limit],
  };
}

export function searchDirectory(name: string, query: string, limit: number): Query {
  return {
    sql:
      `SELECT id FROM ${ident(name)} WHERE contains(lower(id), lower(?)) ` +
      `ORDER BY length(id), id LIMIT ?`,
    params: [query, limit],
  };
}

/**
 * Searching without a directory: a scan of both endpoint columns, stopped as
 * soon as enough matches are in hand. Slower every time, but it is bounded and
 * it works at any size, which is what the alternative is not.
 */
export function searchScan(ends: Endpoints, query: string, limit: number): Query {
  return {
    sql:
      `SELECT DISTINCT id FROM (${nodesQuery(ends)}) ` +
      `WHERE id IS NOT NULL AND contains(lower(id), lower(?)) LIMIT ?`,
    params: [query, limit],
  };
}

/** Ids that actually exist, for validating a pasted list by point lookup. */
export function knownIds(ends: Endpoints, ids: string[]): Query {
  const asked = anyOf(ids);
  return {
    sql: `SELECT DISTINCT id FROM (${nodesQuery(ends)}) WHERE id IN ${asked.sql} LIMIT ?`,
    params: [...asked.params, ids.length],
  };
}

/** One column condition as a SQL fragment, in the two forms the app has. */
export function conditionSql(column: string, op: ColumnFilter): Query | null {
  const col = ident(column);
  const key = `coalesce(${keyOf(col)}, '')`;
  if (op.kind === "range") {
    const parts: string[] = [];
    const params: Query["params"] = [];
    const value = amountOf(col);
    if (op.min !== null) {
      parts.push(`(${value}) >= ?`);
      params.push(op.min);
    }
    if (op.max !== null) {
      parts.push(`(${value}) <= ?`);
      params.push(op.max);
    }
    // An unbounded range still drops rows whose cell is not a number, which is
    // what the compiled condition does in memory.
    parts.push(`(${value}) IS NOT NULL`);
    return { sql: parts.join(" AND "), params };
  }
  if ("excluded" in op) {
    if (op.excluded.length === 0) return null;
    const excluded = anyOf(op.excluded);
    return { sql: `${key} NOT IN ${excluded.sql}`, params: excluded.params };
  }
  if (op.selected.length === 0) return { sql: "false", params: [] };
  const selected = anyOf(op.selected);
  return { sql: `${key} IN ${selected.sql}`, params: selected.params };
}

/** The walk constraint as a fragment, or null when everything is walkable. */
export function whereSql(where: EgoWhere | undefined): Query | null {
  if (where === undefined) return null;
  return conditionSql(
    where.column,
    "excluded" in where
      ? { kind: "values", excluded: where.excluded }
      : { kind: "values", selected: where.values },
  );
}

/** Every pushed-down predicate, joined. */
export function predicatesSql(predicates: ColumnPredicate[] | undefined): Query | null {
  const parts: string[] = [];
  const params: Query["params"] = [];
  for (const predicate of predicates ?? []) {
    const one = conditionSql(predicate.column, predicate.op);
    if (one === null) continue;
    parts.push(`(${one.sql})`);
    params.push(...one.params);
  }
  return parts.length === 0 ? null : { sql: parts.join(" AND "), params };
}

/** What a row must satisfy to be walked at all: the constraint and the predicates. */
export function walkableSql(selection: EdgeSelection): Query | null {
  const parts: string[] = [];
  const params: Query["params"] = [];
  for (const piece of [whereSql(selection.where), predicatesSql(selection.predicates)]) {
    if (piece === null) continue;
    parts.push(`(${piece.sql})`);
    params.push(...piece.params);
  }
  return parts.length === 0 ? null : { sql: parts.join(" AND "), params };
}

/** What a walk has reached. No file is called this: its name cannot hold a slash. */
const REACHED = "ngv/reached";

export function createReached(): Query {
  return {
    sql: `CREATE OR REPLACE TEMP TABLE ${ident(REACHED)} (id VARCHAR, depth INTEGER)`,
    params: [],
  };
}

export function seedReached(seeds: string[]): Query {
  const holes = seeds.map(() => "(?, 0)").join(", ");
  return { sql: `INSERT INTO ${ident(REACHED)} VALUES ${holes}`, params: [...seeds] };
}

/** Seeds are only nodes if the source names them; the rest are reported missing. */
export function seedFromSource(ends: Endpoints, seeds: string[]): Query {
  const asked = anyOf(seeds);
  return {
    sql:
      `INSERT INTO ${ident(REACHED)} ` +
      `SELECT DISTINCT id, 0 FROM (${nodesQuery(ends)}) WHERE id IN ${asked.sql}`,
    params: asked.params,
  };
}

/**
 * One hop: everything adjacent to the last frontier that has not been reached
 * yet, inserted at the new depth. This is the semi-join the whole design turns
 * on, since it never materializes more than the frontier's own neighbourhood.
 *
 * The limit has to be past what the budget has room for. Each node arrives over
 * an edge of its own, so one node too many is what makes the edges come to more
 * than the budget when they are counted, and a hop stopped short of that would
 * look complete.
 */
export function expandHop(selection: EdgeSelection, depth: number, limit: number): Query {
  const table = ident(selection.table);
  const reached = ident(REACHED);
  const walk = walkableSql(selection);
  const filter = walk === null ? "" : ` AND ${walk.sql}`;

  const arms: string[] = [];
  const armParams: Query["params"] = [];
  // Following an arrow out means arriving at the target of an edge whose
  // source is in the frontier; "in" is the same sentence backwards.
  if (selection.direction !== "in") {
    arms.push(
      `SELECT ${idOf(selection.target)} AS id FROM ${table} ` +
        `WHERE ${idOf(selection.source)} IN (SELECT id FROM ${reached} WHERE depth = ?)${filter}`,
    );
    armParams.push(depth - 1, ...(walk?.params ?? []));
  }
  if (selection.direction !== "out") {
    arms.push(
      `SELECT ${idOf(selection.source)} AS id FROM ${table} ` +
        `WHERE ${idOf(selection.target)} IN (SELECT id FROM ${reached} WHERE depth = ?)${filter}`,
    );
    armParams.push(depth - 1, ...(walk?.params ?? []));
  }

  // Bound in the order the placeholders are written, which puts the depth
  // being inserted first because its `?` sits in the SELECT list ahead of the
  // subquery. Getting this backwards does not fail: every node still arrives,
  // just all of them at the same depth, and only something that reads the
  // depths afterwards ever notices.
  return {
    sql:
      `INSERT INTO ${reached} SELECT DISTINCT id, ? FROM (${arms.join(" UNION ALL ")}) ` +
      `WHERE id IS NOT NULL AND id NOT IN (SELECT id FROM ${reached}) LIMIT ?`,
    params: [depth, ...armParams, limit],
  };
}

export function countReached(): Query {
  return { sql: `SELECT count(*) AS n FROM ${ident(REACHED)}`, params: [] };
}

export function countReachedAt(depth: number): Query {
  return { sql: `SELECT count(*) AS n FROM ${ident(REACHED)} WHERE depth = ?`, params: [depth] };
}

/**
 * The rows the selection keeps.
 *
 * With `walkedOnly` off this is the induced subgraph: every row whose two ends
 * were both reached, which is the neighbourhood as the filter chain means it.
 * The walk constraint does **not** appear here, because it governed which
 * edges the walk could step along rather than which rows among reached nodes
 * survive; only the pushed predicates keep filtering, since a row they drop
 * must never enter the working set. On, it is the rows that carried a step
 * from one depth to the next, which is a join against the depths rather than
 * a membership test, and there the constraint stays: a row it drops was never
 * walked.
 */
export function selectRows(selection: EdgeSelection, limit: number): Query {
  const table = ident(selection.table);
  const reached = ident(REACHED);
  const params: Query["params"] = [];

  const conditions: string[] = [];
  if (selection.walkedOnly === true) {
    const walk = walkableSql(selection);
    const forward = `a.depth + 1 = b.depth`;
    const backward = `b.depth + 1 = a.depth`;
    const step =
      selection.direction === "out"
        ? forward
        : selection.direction === "in"
          ? backward
          : `(${forward} OR ${backward})`;
    // The constraint goes first, on the rows alone: beside the depths, a column
    // the file calls `id` or `depth` could be either one.
    const rows = walk === null ? table : `(SELECT * FROM ${table} WHERE ${walk.sql})`;
    const sql =
      `SELECT e.* FROM ${rows} e ` +
      `JOIN ${reached} a ON ${idOf(selection.source, "e")} = a.id ` +
      `JOIN ${reached} b ON ${idOf(selection.target, "e")} = b.id ` +
      `WHERE ${step} LIMIT ?`;
    return { sql, params: [...(walk?.params ?? []), limit] };
  }

  const predicates = predicatesSql(selection.predicates);
  conditions.push(`${idOf(selection.source)} IN (SELECT id FROM ${reached})`);
  conditions.push(`${idOf(selection.target)} IN (SELECT id FROM ${reached})`);
  if (predicates !== null) {
    conditions.push(`(${predicates.sql})`);
    params.push(...predicates.params);
  }
  return {
    sql: `SELECT * FROM ${table} WHERE ${conditions.join(" AND ")} LIMIT ?`,
    params: [...params, limit],
  };
}

/** How many rows the selection would keep, so the budget is checked first. */
export function countRowsSelected(selection: EdgeSelection): Query {
  // One more than the budget is all anybody needs to know: the question is
  // whether it fits, and counting past that is work nobody reads.
  const rows = selectRows(selection, selection.edgeLimit + 1);
  return { sql: `SELECT count(*) AS n FROM (${rows.sql})`, params: rows.params };
}

/** The nodes the selection reached, which the working set declares as its own. */
export function selectReachedIds(limit: number): Query {
  return {
    sql: `SELECT id FROM ${ident(REACHED)} ORDER BY depth, id LIMIT ?`,
    params: [limit],
  };
}

/** Reading from the top: no seeds, so the rows themselves are the selection. */
export function selectFromTop(selection: EdgeSelection, limit: number): Query {
  const walk = walkableSql(selection);
  return {
    sql:
      `SELECT * FROM ${ident(selection.table)}` +
      (walk === null ? "" : ` WHERE ${walk.sql}`) +
      ` LIMIT ?`,
    params: [...(walk?.params ?? []), limit],
  };
}

/**
 * How many rows reading from the top has on offer, under the same constraint
 * the read itself applies, so the count and the load can never disagree. An
 * aggregate rather than rows, so it carries no LIMIT and no risk.
 */
export function countFromTop(selection: EdgeSelection): Query {
  const walk = walkableSql(selection);
  return {
    sql:
      `SELECT count(*) AS n FROM ${ident(selection.table)}` +
      (walk === null ? "" : ` WHERE ${walk.sql}`),
    params: [...(walk?.params ?? [])],
  };
}

/**
 * How many distinct nodes the budgeted top read would bring in: the endpoints
 * of exactly the rows `selectFromTop` would return, so the card's count is the
 * loaded graph's count. Bounded by the same limit the read is.
 */
export function countNodesFromTop(selection: EdgeSelection, limit: number): Query {
  const top = selectFromTop(selection, limit);
  return {
    sql:
      `WITH "ngv/top" AS (${top.sql}) ` +
      `SELECT count(DISTINCT id) AS n FROM (` +
      `SELECT ${idOf(selection.source)} AS id FROM "ngv/top" ` +
      `UNION ALL SELECT ${idOf(selection.target)} FROM "ngv/top"` +
      `) WHERE id IS NOT NULL`,
    params: top.params,
  };
}
