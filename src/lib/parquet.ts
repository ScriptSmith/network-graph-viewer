/**
 * Parquet, read in the browser.
 *
 * hyparquet reads through an `AsyncBuffer`, so a dropped file is served by
 * `File.slice` and only the byte ranges a row group actually needs ever get
 * read. Two things have to become true before a parquet row can join the rest
 * of the app. Every value has to be a `CellValue`, because a bigint or a Date
 * loose in a row breaks the table, the filters and the JSON a workspace is
 * written as. And every column needs a type, which parquet already knows: it
 * is read off the schema rather than guessed from a sample, the way delimited
 * text has no choice but to guess.
 */
import type { AsyncBuffer, FileMetaData, SchemaElement, SchemaTree } from "hyparquet";
import type { CellValue, ColumnType, Dataset, Row } from "../types";
import { WORKING_SET_LIMIT } from "./source/limits";

export const PARQUET_EXTENSIONS = [".parquet", ".pq"];

/**
 * Every row here is held in memory and drawn, so a parquet file running to
 * millions of rows is read up to this many and the rest is reported rather
 * than quietly dropped.
 *
 * The same ceiling the whole working set has, since it is the same question:
 * how many edge rows the app can hold. It lives in `lib/source` now, because
 * that is also what decides whether a file is better opened through a query
 * engine than read into memory at all.
 */
export const PARQUET_ROW_LIMIT = WORKING_SET_LIMIT;

/** A `File` as something hyparquet can read byte ranges out of. */
function asyncBuffer(file: File): AsyncBuffer {
  return {
    byteLength: file.size,
    slice: (start, end) => file.slice(start, end).arrayBuffer(),
  };
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function base64(bytes: Uint8Array): string {
  let binary = "";
  // Chunked: one apply over a few hundred thousand arguments blows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** What text does not hold, apart from a tab and the ends of lines. */
// oxlint-disable-next-line no-control-regex
const NOT_TEXT = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;

/**
 * Bytes the file does not say are text. Older writers leave the note off their
 * strings, so bytes that read as text are text. The rest become base64 rather
 * than hex: `images.ts` already reads bare base64, so a column of thumbnails
 * works as a node image the moment it lands.
 */
function bytesText(bytes: Uint8Array): string {
  try {
    const text = strictUtf8.decode(bytes);
    if (!NOT_TEXT.test(text)) return text;
  } catch {
    // Not text at all.
  }
  return base64(bytes);
}

/** Bigints and byte arrays have no JSON of their own; give them one. */
function jsonSafe(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return bytesText(value);
  return value;
}

/**
 * A parquet value as a cell. Parquet carries shapes a row cannot hold: INT64
 * arrives as a bigint, timestamps as a Date, lists and structs as objects.
 * Each lands as the nearest honest cell instead of being dropped, so nothing
 * in the file goes missing on the way to the table.
 */
export function toCell(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return isFinite(value) ? value : null;
    case "bigint":
      // Past the safe range a number would round, and an id that rounds is an
      // id that collides with its neighbour, so it keeps its digits as text.
      return value <= MAX_SAFE && value >= -MAX_SAFE ? Number(value) : value.toString();
  }
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Uint8Array) return bytesText(value);
  try {
    return JSON.stringify(value, jsonSafe) ?? null;
  } catch {
    return null;
  }
}

const isNothing = (value: unknown): value is null | undefined =>
  value === null || value === undefined;

/** The whole number a decimal is stored as, which is bytes when it is a long one. */
function unscaled(stored: number | bigint | Uint8Array): bigint {
  if (!(stored instanceof Uint8Array)) return BigInt(stored);
  let digits = 0n;
  for (const byte of stored) digits = (digits << 8n) | BigInt(byte);
  return BigInt.asIntN(stored.length * 8, digits);
}

/** A length of time as a clock shows it: 01:02:03.5. */
function clock(microseconds: number): string {
  const two = (n: number) => String(Math.floor(n)).padStart(2, "0");
  const seconds = Math.floor(microseconds / 1e6);
  const part = Math.floor(microseconds % 1e6);
  const fraction = part === 0 ? "" : `.${String(part).padStart(6, "0").replace(/0+$/, "")}`;
  return `${two(seconds / 3600)}:${two((seconds / 60) % 60)}:${two(seconds % 60)}${fraction}`;
}

/** An interval, stored as months, days and milliseconds: 1 month 2 days 00:00:03. */
function interval(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [months, days, milliseconds] = [0, 4, 8].map((at) => view.getUint32(at, true));
  const parts = [
    [Math.floor(months / 12), "year"],
    [months % 12, "month"],
    [days, "day"],
  ]
    .filter(([count]) => count !== 0)
    .map(([count, unit]) => `${count} ${unit}${count === 1 ? "" : "s"}`);
  if (milliseconds > 0 || parts.length === 0) parts.push(clock(milliseconds * 1000));
  return parts.join(" ");
}

/** How many microseconds a time of day is counted in. */
const TIME_UNITS: Record<string, number> = { MILLIS: 1000, MICROS: 1, NANOS: 0.001 };

/**
 * Types read here from what the file stores, since hyparquet refuses them or
 * reads them at a loss. It scales a decimal by multiplying, which turns 7.10
 * into 7.1000000000000005 and rounds a long id into its neighbour. It parses
 * JSON, which rounds a long id too, and gives up on the file at one bad cell.
 */
const READ_HERE = new Set(["DECIMAL", "JSON", "BSON", "INTERVAL"]);

const annotation = (element: SchemaElement): string | undefined =>
  element.logical_type?.type ?? element.converted_type;

/** The file's own description of itself, without the types that are read here. */
function asStored(metadata: FileMetaData): FileMetaData {
  const schema = metadata.schema.map((element) =>
    READ_HERE.has(annotation(element) ?? "")
      ? { ...element, converted_type: undefined, logical_type: undefined }
      : element,
  );
  return { ...metadata, schema };
}

type Read = (value: unknown) => unknown;

function leafReader(element: SchemaElement): Read {
  const type = annotation(element);
  const read = (value: never): unknown => {
    switch (type) {
      case "DECIMAL": {
        const digits = unscaled(value);
        const scale = element.scale ?? 0;
        return scale === 0 ? toCell(digits) : Number(`${digits}e-${scale}`);
      }
      case "INTERVAL":
        return interval(value);
      case "TIME": {
        const unit = element.logical_type?.type === "TIME" ? element.logical_type.unit : "MICROS";
        return clock(Number(value) * TIME_UNITS[unit]);
      }
      case "TIME_MILLIS":
        return clock(Number(value) * TIME_UNITS.MILLIS);
      case "TIME_MICROS":
        return clock(Number(value));
      default:
        return value;
    }
  };
  return (value) => (isNothing(value) ? null : read(value as never));
}

const readEach =
  (read: Read): Read =>
  (value) =>
    Array.isArray(value) ? value.map(read) : null;

const readFields =
  (readerOf: (name: string) => Read): Read =>
  (value) =>
    isNothing(value)
      ? null
      : Object.fromEntries(
          Object.entries(value).map(([name, field]) => [name, readerOf(name)(field)]),
        );

/** How to read a column's values, which for a list or a struct is to read inside them. */
function columnReader({ element, children }: SchemaTree): Read {
  const [inner] = children;
  // The group between a list and its elements, or a map and its entries, is
  // how parquet says there are many. It is not in the value.
  if (element.converted_type === "LIST" && inner?.element.repetition_type === "REPEATED") {
    if (inner.children.length === 1) return readEach(columnReader(inner.children[0]));
    if (inner.children.length === 0) return readEach(leafReader(inner.element));
  }
  if (element.converted_type === "MAP" && inner?.children.length === 2) {
    const read = columnReader(inner.children[1]);
    return readFields(() => read);
  }
  const fields = new Map(children.map((child) => [child.element.name, columnReader(child)]));
  const read =
    children.length === 0 ? leafReader(element) : readFields((name) => fields.get(name)!);
  return element.repetition_type === "REPEATED" ? readEach(read) : read;
}

/**
 * Logical and converted types whose values read as text however they were
 * stored. A timestamp is physically an INT64 and a UUID is physically sixteen
 * bytes, but neither is a quantity, and typing them as numbers would offer
 * them to filters and scales that have nothing useful to say about them.
 */
const TEXT_TYPES = new Set([
  "STRING",
  "ENUM",
  "UUID",
  "JSON",
  "BSON",
  "DATE",
  "TIME",
  "TIMESTAMP",
  "INTERVAL",
  "MAP",
  "LIST",
  "NULL",
  "VARIANT",
  "GEOMETRY",
  "GEOGRAPHY",
  // `converted_type` spells several of the same ideas differently.
  "UTF8",
  "TIME_MILLIS",
  "TIME_MICROS",
  "TIMESTAMP_MILLIS",
  "TIMESTAMP_MICROS",
  "MAP_KEY_VALUE",
]);

/**
 * The column type parquet declares. Unlike delimited text there is nothing to
 * infer: the file says what it holds, which is why a zero-padded id column
 * survives here and would not survive a sample-and-guess.
 */
export function columnType(field: SchemaTree): ColumnType {
  const { element, children } = field;
  // A group, a list or a map assembles into an object, and the only cell that
  // holds an object is the JSON text `toCell` writes for it.
  if (children.length > 0 || element.repetition_type === "REPEATED") return "text";

  const logical = annotation(element);
  if (logical && TEXT_TYPES.has(logical)) return "text";
  if (logical === "DECIMAL" || logical === "FLOAT16") return "number";

  switch (element.type) {
    case "BOOLEAN":
      return "bool";
    case "INT32":
    case "INT64":
    case "FLOAT":
    case "DOUBLE":
      return "number";
    // INT96 was only ever a timestamp; byte arrays without a logical type are
    // bytes, which `toCell` makes text of.
    default:
      return "text";
  }
}

/**
 * Read a parquet file into the one table it holds. The reader and its
 * decompressors are imported lazily, so a session that never opens a parquet
 * file never pays for them.
 */
export async function parseParquet(file: File): Promise<Dataset> {
  const [{ parquetMetadataAsync, parquetReadObjects, parquetSchema }, { compressors }] =
    await Promise.all([import("hyparquet"), import("hyparquet-compressors")]);

  const buffer = asyncBuffer(file);
  const metadata = await parquetMetadataAsync(buffer);
  const fields = parquetSchema(metadata).children;

  if (fields.length < 2) {
    throw new Error(
      `"${file.name}" has ${fields.length === 1 ? "one column" : "no columns"}; an edge list needs at least two.`,
    );
  }
  const total = Number(metadata.num_rows);
  if (total === 0) throw new Error(`"${file.name}" has no rows.`);

  const raw = await parquetReadObjects({
    file: buffer,
    metadata: asStored(metadata),
    compressors,
    rowEnd: Math.min(total, PARQUET_ROW_LIMIT),
    utf8: false,
  });

  // Field order comes from the schema rather than from the first row's keys:
  // parquet declares an order, and a column that is null all the way down
  // still deserves its place in the table.
  const readers = fields.map((f) => ({ name: f.element.name, read: columnReader(f) }));
  const rows: Row[] = raw.map((record) => {
    const row: Row = {};
    for (const { name, read } of readers) row[name] = toCell(read(record[name]));
    return row;
  });

  return {
    fileName: file.name,
    tables: [
      {
        name: file.name.replace(/\.[^.]+$/, "") || "Parquet",
        columns: fields.map((f) => ({ name: f.element.name, type: columnType(f) })),
        rows,
      },
    ],
    truncated: rows.length < total ? { read: rows.length, total } : undefined,
  };
}
