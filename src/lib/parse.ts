import type { CellObject, WorkSheet } from "xlsx";
import type {
  CellValue,
  Column,
  ColumnRole,
  ColumnText,
  Dataset,
  GraphStyle,
  Mapping,
  Row,
  Table,
} from "../types";
import { DEFAULT_STYLE } from "../types";
import { parseColor } from "../theme";
import { imageSource, isRemoteSource } from "./images";
import { isIdName, readColumn, readMarked, type ColumnReading } from "./infer";
import { PARQUET_EXTENSIONS, parseParquet } from "./parquet";
import { layoutWithoutQuotes, quoteScanner } from "./quotes";
import { asWritten, readCells, writtenText } from "./written";

export const SHEET_EXTENSIONS = [".csv", ".tsv", ".txt", ".xlsx", ".xlsm", ".xls", ".ods"];

export const ACCEPTED_EXTENSIONS = [...SHEET_EXTENSIONS, ...PARQUET_EXTENSIONS];

/**
 * A reader for files that arrive as bytes rather than text. Text-shaped
 * sources are `parseText`'s half of the split, sniffed from their opening
 * characters; these are told apart by name, or by the few leading bytes a
 * binary format stamps itself with when the name says nothing.
 */
interface FileParser {
  extensions: string[];
  /** True when the file's first bytes identify the format on their own. */
  magic?: (head: Uint8Array) => boolean;
  parse: (file: File) => Promise<Dataset>;
}

/** Enough for any signature below, and one slice however many readers there are. */
const HEAD_BYTES = 8;

const FILE_PARSERS: FileParser[] = [
  {
    extensions: PARQUET_EXTENSIONS,
    // Parquet opens and closes with "PAR1", so an unlabelled one is still
    // recognisable, which is common for files pulled out of a data lake.
    magic: (head) => head[0] === 0x50 && head[1] === 0x41 && head[2] === 0x52 && head[3] === 0x31,
    parse: parseParquet,
  },
  { extensions: SHEET_EXTENSIONS, parse: parseSheet },
];

/**
 * Read a file into rows. The format comes from the extension where there is
 * one, and from the leading bytes where there is not. SheetJS is the fallback
 * rather than an error, because it reads more formats than it is listed for
 * and a mislabelled spreadsheet is a likelier arrival than a file nothing here
 * can open at all.
 */
export async function parseFile(file: File): Promise<Dataset> {
  const lowered = file.name.toLowerCase();
  const named = FILE_PARSERS.find((p) => p.extensions.some((ext) => lowered.endsWith(ext)));
  if (named) return named.parse(file);

  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  const sniffed = FILE_PARSERS.find((p) => p.magic?.(head));
  return (sniffed ?? { parse: parseSheet }).parse(file);
}

/** How much of a file to search for the zero bytes that only a binary format has. */
const TEXT_SAMPLE = 4096;

/**
 * A file's bytes as text, or null when they are not text at all. UTF-8 is
 * assumed until the bytes say otherwise, since nothing in the file states it.
 */
export function decodeText(bytes: Uint8Array): string | null {
  const marked = markedEncoding(bytes);
  if (marked !== null) return new TextDecoder(marked).decode(bytes);
  if (bytes.subarray(0, TEXT_SAMPLE).includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    const text = new TextDecoder().decode(bytes);
    const encoding = guessEncoding([text]);
    return encoding === "utf-8" ? text : new TextDecoder(encoding).decode(bytes);
  }
}

/** The encoding a file states in its first two bytes, which only UTF-16 has to. */
export function markedEncoding(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return null;
}

/**
 * What encoding text is in that did not read as UTF-8, going by how it came out
 * when it was read as that anyway.
 *
 * It is either another encoding or damage, such as a last character cut in
 * half. Text in another encoding hardly ever makes a valid character of more
 * than one byte, so more of those than of failures means damage.
 */
export function guessEncoding(texts: Iterable<string>): string {
  let read = 0;
  let failed = 0;
  for (const text of texts) {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 0xfffd) failed++;
      else if (code > 0x7f) read++;
    }
  }
  // What Excel writes a CSV as on a Western European machine.
  return read > failed ? "utf-8" : "windows-1252";
}

/** A file read as text, in whichever encoding it was saved. */
export async function readText(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return decodeText(bytes) ?? new TextDecoder().decode(bytes);
}

const DAY_MS = 86_400_000;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
/** How far ahead the count starts in a workbook that begins at 1904. */
const DAYS_TO_1904 = 1462;
/** 31 December 9999, past which Excel shows no date either. */
const LAST_DAY = 2_958_465;

/**
 * Whether a number format shows a day, rather than an amount, a time of day or
 * a duration. `m` is a month until there is an hour or a second beside it.
 */
function showsDay(format: string): boolean {
  const unquoted = format.replace(/"[^"]*"|[\\_*]./g, "");
  // Brackets around one of these let it run past a day or an hour: [h]:mm.
  if (/\[(?:h+|m+|s+)\]/i.test(unquoted)) return false;
  const codes = unquoted.replace(/\[[^\]]*\]/g, "");
  return /[yd]/i.test(codes) || (/m/i.test(codes) && !/[hs]/i.test(codes));
}

/**
 * A day count as the date Excel shows for it, in ISO form, or null for a count
 * it shows no date for. The arithmetic is all in UTC: a spreadsheet's date has
 * no timezone, and going through a local one is how it comes out a day early.
 */
function isoDate(count: number, format: string): string | null {
  if (count < 1 || count >= LAST_DAY + 1) return null;
  // Excel believes there was a 29 February 1900, so every day before it is one out.
  const days = count < 60 ? count + 1 : count;
  const unit = /s\.0/i.test(format) ? 1 : 1000;
  const time = EXCEL_EPOCH + Math.round((days * DAY_MS) / unit) * unit;
  const iso = new Date(time).toISOString();
  return time % DAY_MS === 0 ? iso.slice(0, 10) : iso.replace(/(\.000)?Z$/, "");
}

/**
 * Turn a sheet's date cells into text, in place. A date is only a number until
 * its format is looked at, and the format is dropped from the rest, or SheetJS
 * would hand back a time of day as a Date.
 */
function datesToText(sheet: WorkSheet, from1904: boolean): void {
  for (const address of Object.keys(sheet)) {
    if (address.startsWith("!")) continue;
    const cell = sheet[address] as CellObject;
    if (cell.t !== "n" || typeof cell.v !== "number") continue;
    // The East Asian formats Excel leaves unstated have no name the first time
    // SheetJS meets one, though the text it makes with them is a date.
    const format = String(cell.z ?? (/^\d+\/\d+\/\d+$/.test(cell.w ?? "") ? "m/d/yy" : ""));
    delete cell.z;
    if (!showsDay(format)) continue;
    const date = isoDate(cell.v + (from1904 ? DAYS_TO_1904 : 0), format);
    if (date !== null) sheet[address] = { t: "s", v: date, w: date };
  }
}

/**
 * Parse a spreadsheet into plain row objects, entirely in memory. SheetJS is
 * imported lazily so the initial bundle stays small. Plenty of files that go by
 * a spreadsheet's extension are text inside, and an unlabelled one often is, so
 * those are read the way pasted cells are. An HTML or XML table is text too,
 * but one only SheetJS can take apart.
 */
async function parseSheet(file: File): Promise<Dataset> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = decodeText(bytes);
  if (text !== null && !/^\s*</.test(text)) return parsePastedText(text, file.name);
  if (text !== null && /^\s*<(!doctype html|html)\b/i.test(text) && !/<table\b/i.test(text)) {
    throw new Error(
      `"${file.name}" is a web page with no table in it. If it came from a link, use the address of the file itself.`,
    );
  }

  const { read, utils } = await import("xlsx");
  const workbook =
    text === null
      ? read(bytes, { type: "array", cellNF: true })
      : read(text, { type: "string", raw: true, cellNF: true });
  const from1904 = Boolean(workbook.Workbook?.WBProps?.date1904);

  const tables: Table[] = [];
  for (const name of workbook.SheetNames) {
    const ws = workbook.Sheets[name];
    if (!ws) continue;
    datesToText(ws, from1904);
    const rows = utils.sheet_to_json<Row>(ws, { defval: null });
    if (rows.length === 0) continue;
    const names = Object.keys(rows[0]);
    if (names.length < 2) continue;
    // Markup separates its own cells, so no comma in one can be a separator.
    tables.push(typedTable(name, rows, names, text === null ? undefined : "<"));
  }

  if (tables.length === 0) {
    throw new Error(
      `No usable table in "${file.name}". A sheet needs a header row and at least two columns.`,
    );
  }
  return { fileName: file.name, tables };
}

/** In the order a tie between them is settled. */
const DELIMITERS = [",", "\t", ";", "|"];

/** How much of the text to count separators in. */
const DELIMITER_SAMPLE = 1024;

/**
 * What separates the cells. `sep=;` on the first line is Excel's way of saying
 * so outright. Otherwise it is a tab when every line has the same number of
 * them, since tabs are not in the cells the way the comma in "Smith, John" is,
 * and failing that whichever candidate the text opens with most of, out of those
 * that are on every line. A comma that always has a space after it is not one
 * where another of them separates names with a comma in. Quoted cells do not
 * count. It is decided here rather than by SheetJS because what a comma inside a
 * cell means depends on the answer.
 */
function delimiterOf(text: string): string {
  const stated = /^sep=(.)[\r\n]/.exec(text);
  if (stated) return stated[1];
  const sample = text.slice(0, DELIMITER_SAMPLE).replace(/"[^"]*(?:"|$)/g, "");
  const lines = sample.split(/[\r\n]+/);
  if (text.length > DELIMITER_SAMPLE) lines.pop(); // Cut off partway.
  const rows = lines.filter((line) => line.trim() !== "");
  const tabs = rows.map((row) => row.split("\t").length);
  if (tabs[0] > 1 && tabs.every((count) => count === tabs[0])) return "\t";

  let candidates = DELIMITERS.filter((delimiter) => rows.every((row) => row.includes(delimiter)));
  if (candidates[0] === "," && !/,(?! )/.test(sample)) {
    const others = candidates.slice(1).filter((delimiter) => separatesNames(rows, delimiter));
    if (others.length > 0) candidates = others;
  }
  // A title over the cells or a short row has none, and then they all count.
  if (rows.length === 0 || candidates.length === 0) candidates = DELIMITERS;
  const counts = candidates.map((delimiter) => sample.split(delimiter).length - 1);
  return candidates[counts.indexOf(Math.max(...counts))];
}

/** A cell with no comma in it, or one with a single comma that has no digit beside it. */
const NAME = /^[^,]*(?:[^,\d], [^,\d][^,]*)?$/;

/**
 * Whether what this separates are names like "Smith, John", rather than it being
 * in the cells of a list that commas separate, like the last of `Ann, Bob, a;b`.
 * A name has one comma at most, so two in a row on one side of it are a list, and
 * so are more cells on one line than on another, unless tabs made them. A line
 * with one comma could be either, and is not enough to go by.
 */
function separatesNames(rows: string[], delimiter: string): boolean {
  const cells = rows.map((row) => row.split(delimiter));
  const isEven = cells.every((row) => row.length === cells[0].length);
  return (
    (isEven || delimiter === "\t") &&
    cells.every((row) => row.every((cell) => NAME.test(cell))) &&
    cells.some((row) => row.filter((cell) => cell.includes(",")).length > 1)
  );
}

/** Text as one quoted cell, whatever is in it. */
const inQuotes = (text: string): string => `"${text.replaceAll('"', '""')}"`;

/** Any character that separates cells, apart from a space. */
const SEPARATOR = /[,\t;|]/;

/** The cells of a line that separates them with spaces. */
const WORDS = /"[^"]*"|\S+/g;

/**
 * A list separated by spaces, rewritten with tabs, or null when the text is not
 * one. Spaces are also what words are full of, so this is only tried on text
 * with no other separator in it, and every line has to have the same number of
 * words: that is what a list looks like and a paragraph does not.
 */
function spacesToTabs(text: string): string | null {
  if (SEPARATOR.test(text)) return null;
  let width = 0;
  const lines: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const words = line.match(WORDS);
    if (words === null) continue;
    if (lines.length === 0) width = words.length;
    if (words.length !== width) return null;
    // A quote that nothing closes is part of its word, which SheetJS is told by
    // putting the word in quotes.
    const cells = words.map((word) => (/^"(?![^"]*"$)/.test(word) ? inQuotes(word) : word));
    lines.push(cells.join("\t"));
  }
  return width > 1 && lines.length > 1 ? lines.join("\n") : null;
}

/** The remarks a published network opens with: `#` at SNAP, `%` at KONECT. */
const COMMENTS = /^(?:[ \t]*(?:[#%][^\r\n]*)?(?:\r\n|\r|\n))+/;

interface Uncommented {
  body: string;
  /** Whether the last remark turned out to name the columns. */
  named: boolean;
  /** Where in the text its rows begin, or its header if it has one of its own. */
  start: number;
}

/**
 * Text without the remarks it opens with.
 *
 * `# of calls,from,to` opens with the same mark, and so does a list of
 * hashtags. So a line with as many cells as the data has columns is never
 * dropped, unless there is a header under it. A remark that looks like that by
 * chance becomes a header or a row, which can be seen and taken out, where a
 * header or a row that was dropped cannot.
 */
function withoutComments(text: string): Uncommented {
  const opening = COMMENTS.exec(text)?.[0] ?? "";
  const remarks = [...opening.matchAll(/[^\r\n]+/g)].filter(([line]) => line.trim() !== "");
  const comments = remarks.map(([line]) => line);
  const rest = text.slice(opening.length);
  const start = opening.length;
  if (comments.length === 0 || /^\s*([#%]|$)/.test(rest)) {
    return { body: text, named: false, start: 0 };
  }

  const delimiter = SEPARATOR.test(rest) ? delimiterOf(rest) : null;
  const cellsIn = (line: string): string[] => {
    const cells =
      delimiter === null
        ? (line.match(WORDS) ?? [])
        : line.replace(/"[^"]*"/g, (cell) => cell.replaceAll(delimiter, " ")).split(delimiter);
    return cells.map((cell) => cell.replaceAll('"', "").trim());
  };
  const data = cellsIn(rest.split(/[\r\n]/, 1)[0]);
  const hasHeader =
    data.every((name) => name === "" || couldBeName(name)) &&
    data.some((name) => SOURCE_HINTS.test(name)) &&
    data.some((name) => TARGET_HINTS.test(name));
  if (hasHeader || data.length < 2) return { body: rest, named: false, start };

  // Between spaces every remark is a row of cells, so there a mark has to be
  // part of the first word before its line can be data.
  const isTag = (line: string) => /^\s*#[^\s#]/.test(line);
  const isRow = (line: string) =>
    cellsIn(line).length === data.length &&
    (delimiter === null ? isTag(line) : !/^\s*(##|%%)/.test(line));
  let kept = comments.length;
  while (kept > 0 && isRow(comments[kept - 1])) kept--;
  const rows = comments.slice(kept);

  const last = comments[comments.length - 1].trim();
  const bare = last.replace(/^[#%]\s*/, "");
  const names = cellsIn(bare);
  if (rows.length < 2 && names.length === data.length && names.every(couldBeName)) {
    const columns = names.map((name) => ({ name, type: "text" as const }));
    const { source, target } = guessMapping({ name: "", columns, rows: [] });
    // The mark is dropped from the name of an edge's end, as in `#node1`. In
    // front of anything else it could well mean a number or a share of them.
    const marksHeader =
      delimiter === null && !isTag(last)
        ? last.startsWith("#") || names.some(namesAnEnd)
        : last.startsWith("#") &&
          !names.some((name) => name.startsWith("#")) &&
          (names[0] === source || names[0] === target) &&
          (isTag(last) || (namesAnEnd(names[0]) && !/\s/.test(names[0])));
    if (marksHeader) return { body: `${bare}\n${rest}`, named: true, start };
  }
  const body = [...rows, rest].join("\n");
  return { body, named: false, start: rows.length === 0 ? start : remarks[kept].index };
}

/**
 * The apostrophe `csvCell` puts in front of a cell that a spreadsheet would
 * otherwise run, which is not part of the value. Only what the exporter guards
 * is unguarded, so any other leading apostrophe is the file's own.
 */
const GUARD = /^'(?=[=+\-@\t\r])/;

/** `="00042"`, which is how a CSV asks Excel to leave the digits alone. */
const TEXT_FORMULA = /^="([\s\S]*)"$/;

/** What a spreadsheet saves in place of a value it could not work out. */
export const SHEET_ERROR = /^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA)$/;

function textCell(value: CellValue): CellValue {
  if (typeof value !== "string") return value;
  if (SHEET_ERROR.test(value)) return null;
  const formula = TEXT_FORMULA.exec(value);
  return formula ? formula[1].replaceAll('""', '"') : value.replace(GUARD, "");
}

/** The words a date or a time can have in it, whole. */
const DATE_WORD =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|" +
  "sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|mon(?:day)?|tue(?:s(?:day)?)?|" +
  "wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|" +
  "[ap]m|utc?|gmt|[ecmp][sd]t)(?![a-z])";

const DATE_WORDS = new RegExp(`(?<![a-z])${DATE_WORD}|(?<=\\d)[tz](?=\\d|$)`, "gi");

/**
 * Whether a cell in the first row could be a column's name, rather than a
 * number, a date or a truth value, any of which means the row is data.
 */
function couldBeName(value: CellValue): boolean {
  if (typeof value !== "string" || value.trim() === "") return false;
  const text = value.trim();
  if (Number.isFinite(Number(text)) || /^(true|false)$/i.test(text)) return false;
  return !/\d/.test(text) || /\p{L}/u.test(text.replace(DATE_WORDS, ""));
}

/** A character as it is written between the brackets of a regular expression. */
const inClass = (character: string): string => character.replace(/[\]\\^-]/, "\\$&");

/**
 * Text without the spaces some files have between a quoted cell and the
 * separators around it. SheetJS takes a quote for one only at the very start of
 * a cell, and would cut `a, "Smith, John"` in three. Quoted cells are passed
 * over whole, so what looks the same inside one stays, and so does a quote that
 * is never closed, which would take the rest of the text into its cell.
 */
function quotesOutermost(text: string, delimiter: string): string {
  const ends = `${inClass(delimiter)}\r\n`;
  if (!new RegExp(`(?:^|[${ends}]) +"|" +(?:[${ends}]|$)`).test(text)) return text;
  const quoted = `"[^"]*(?:""[^"]*)*"`;
  const cells = new RegExp(`(^|[${ends}])(?: *(${quoted}) *(?=[${ends}]|$))?`, "g");
  return text.replace(cells, "$1$2");
}

/** The cells of a delimited text, and what its first row turned out to be. */
interface Grid {
  cells: CellValue[][];
  names: string[];
  hasHeader: boolean;
  delimiter: string;
  /** Separated by runs of spaces, which `delimiter` stands in for. */
  spaced: boolean;
  uncommented: Uncommented;
}

/**
 * Split delimited text into cells, and find or make up its columns' names.
 *
 * SheetJS splits the cells and is told to leave them as they are. Left to
 * itself it turns each one into a number or a date as it meets it, before
 * anything knows which columns are ids, and the original text is gone.
 */
async function readGrid(text: string): Promise<Grid> {
  const { read, utils } = await import("xlsx");
  const uncommented = withoutComments(text);
  const { named } = uncommented;
  const lines = uncommented.body.replace(/[\r\n]+$/, "");
  const spaced = spacesToTabs(lines);
  const body = spaced ?? lines;
  const delimiter = delimiterOf(body);
  const workbook = read(quotesOutermost(body, delimiter), {
    type: "string",
    raw: true,
    FS: delimiter,
  });
  const ws = workbook.Sheets[workbook.SheetNames[0]];
  const cells = ws ? utils.sheet_to_json<CellValue[]>(ws, { header: 1, defval: null }) : [];
  const grid = cells.map((row) => row.map(textCell));

  // Copied ranges often lack a header row. Real headers are distinct
  // non-empty names, so anything else means the first row is data and
  // column names get synthesized instead of swallowing an edge. One name may be
  // missing: pandas and R leave out the first, over their row numbers, and
  // anywhere else the rest have to say that they are a header. A list
  // separated by spaces hardly ever has them, so there they have to show it: by
  // their own wording, or by a number or a date underneath.
  const first = grid[0] ?? [];
  const isMissing = (name: CellValue): boolean => name === null || String(name).trim() === "";
  const missing = first.filter(isMissing).length;
  const mayLackOne = first.length > 2 && (isMissing(first[0]) || first.some(isEndName));
  const hasHeader =
    first.length > 0 &&
    missing <= (mayLackOne ? 1 : 0) &&
    first.every((name) => isMissing(name) || couldBeName(name)) &&
    new Set(first).size === first.length &&
    (spaced === null || named || first.some(isEndName) || !(grid[1] ?? []).every(couldBeName));

  const width = grid.reduce((w, r) => Math.max(w, r.length), 0);
  const names = Array.from({ length: width }, (_, i) => {
    const header = hasHeader ? String(first[i] ?? "").trim() : "";
    return header === "" ? `Column ${utils.encode_col(i)}` : header;
  });
  return { cells: grid, names, hasHeader, delimiter, spaced: spaced !== null, uncommented };
}

/** How a file of delimited text is laid out, for a reader other than this one. */
export interface TextLayout {
  names: string[];
  delimiter: string;
  /** Separated by runs of spaces rather than by `delimiter`. */
  spaced: boolean;
  /** Lines before the first row: remarks, the header, and what Excel puts first. */
  skip: number;
}

/** The first record of delimited text, whose cells can hold line breaks. */
const FIRST_RECORD = /^(?:"[^"]*"|[^"\r\n])*(?:\r\n|\r|\n|$)/;

/**
 * How a file is laid out, going by the lines it opens with. This is what
 * `parsePastedText` would make of the whole file, for one too large to hold.
 */
export async function textLayout(opening: string): Promise<TextLayout> {
  const { names, hasHeader, delimiter, spaced, uncommented } = await readGrid(opening);
  const { start, named } = uncommented;
  let first = opening.slice(start);
  let skipped = opening.slice(0, start);
  const pass = (pattern: RegExp) => {
    const passed = pattern.exec(first)?.[0] ?? "";
    // A line break inside a cell does not end a line.
    skipped += passed.replace(/"[^"]*"/g, "");
    first = first.slice(passed.length);
  };
  pass(/^sep=.(?:\r\n|\r|\n)/);
  if (spaced) pass(/^(?:[ \t]*(?:\r\n|\r|\n))+/);
  if (hasHeader && !named) pass(FIRST_RECORD);
  return { names, delimiter, spaced, skip: skipped.match(/\r\n|\r|\n/g)?.length ?? 0 };
}

/**
 * Text with every cell in quotes that begins with one it does not end with, so
 * that they are read as part of it.
 */
function quotesAsText(text: string, delimiter: string): string {
  const ends = `${inClass(delimiter)}\\r\\n`;
  // Between tabs, a quoted cell with a tab in it is two cells after all.
  const inside = `[^"\\r\\n${delimiter === "\t" ? delimiter : ""}]*`;
  const whole = ` *"${inside}(?:""${inside})*" *(?=[${ends}]|$)`;
  const cells = new RegExp(`(?<=^|[${ends}])(?:(${whole})| *"[^${ends}]*)`, "g");
  return text.replace(cells, (cell, closed?: string) => closed ?? inQuotes(cell));
}

/** How a file would be laid out if its quotes were part of its cells. */
export async function layoutAsText(opening: string): Promise<TextLayout> {
  // A quote left open hides what comes after it, which can be every separator.
  const { delimiter } = await textLayout(opening.replaceAll('"', ""));
  return textLayout(quotesAsText(opening, delimiter));
}

/** As much of a text as shows how it is laid out. */
const OPENING = 1 << 16;

/** Text whose quotes all hold a cell together, once the others are part of theirs. */
async function withQuotesSettled(text: string, name: string): Promise<string> {
  if (!text.includes('"')) return text;
  const end = text.length > OPENING ? text.lastIndexOf("\n", OPENING) + 1 : 0;
  const opening = text.slice(0, end || undefined);
  const layout = await textLayout(opening);
  if (layout.spaced) return text;
  const plain = await layoutWithoutQuotes(
    name,
    layout,
    () => layoutAsText(opening),
    (rows) => {
      const scanner = quoteScanner(rows);
      scanner.push(text);
      return scanner.end();
    },
  );
  return plain === null ? text : quotesAsText(text, plain.delimiter);
}

/**
 * Parse text pasted from a spreadsheet into the same Dataset shape as an
 * uploaded file. Excel and Google Sheets put copied cells on the clipboard
 * as tab-separated text, and a CSV or a plain edge list reads the same way.
 */
export async function parsePastedText(text: string, name = "Pasted data"): Promise<Dataset> {
  if (text.trim() === "") throw new Error(`"${name}" is empty.`);
  const settled = await withQuotesSettled(text, name);
  const { cells: grid, names, hasHeader, delimiter } = await readGrid(settled);
  const rows: Row[] = [];
  for (const cells of hasHeader ? grid.slice(1) : grid) {
    if (cells.every((v) => v === null || v === "")) continue;
    const row: Row = {};
    names.forEach((c, i) => {
      row[c] = cells[i] ?? null;
    });
    rows.push(row);
  }

  if (names.length < 2 || rows.length === 0) {
    throw new Error(
      names.length < 2
        ? `"${name}" has one column. An edge list needs two: where each edge starts and where it ends.`
        : `"${name}" has column names and no rows.`,
    );
  }
  return { fileName: name, tables: [typedTable("Pasted", rows, names, delimiter)] };
}

/** A whole number, and one written as a float: 2.0. */
const WHOLE = /^-?(0|[1-9]\d*)$/;
const WHOLE_FLOAT = /^-?(0|[1-9]\d*)\.0$/;

/** An id that pandas wrote as a float, as it would be without that. */
export const asWhole = (value: CellValue): CellValue =>
  typeof value === "string" ? value.trim().replace(/\.0$/, "") : value;

/**
 * pandas writes a column of whole numbers as floats once a cell in it is blank,
 * so an edge list can say 2 at one end and 2.0 at the other and mean one node.
 * When every id at one end is written the first way and every id at the other
 * the second, that is what happened, and the ".0" is to be dropped from the
 * column this returns. A column that mixes the two, as version numbers do, is
 * left as it is.
 */
function floatEnd(rows: Row[], ends: [EndColumn, EndColumn]): string | undefined {
  return [ends, ends.toReversed()].find(
    ([whole, float]) => allAre(rows, float, WHOLE_FLOAT) && allAre(rows, whole, WHOLE),
  )?.[1].name;
}

/** Whether a column has nothing but whole numbers that pandas wrote as floats. */
export const holdsWholeFloats = ({ rows }: Table, column: Column): boolean =>
  allAre(rows, column, WHOLE_FLOAT);

type EndColumn = Pick<Column, "name" | "text">;

/** Whether every cell the file has in a column looks like this, and there are any. */
function allAre(rows: Row[], column: EndColumn, form: RegExp): boolean {
  let filled = 0;
  for (const row of rows) {
    const text = writtenText(row, column)?.trim() ?? "";
    if (text === "") continue;
    if (!form.test(text)) return false;
    filled++;
  }
  return filled > 0;
}

/**
 * A table whose columns are typed from their values, with the cells read to
 * match: numbers in a number column, whatever text they arrived as. The columns
 * the edges would be guessed to run between are ids, and so is any column named
 * like one, which is how a second sheet of nodes comes under the same rule.
 */
function typedTable(name: string, rows: Row[], names: string[], delimiter?: string): Table {
  const untyped = names.map((n) => ({ name: n, type: "text" as const }));
  const { source, target } = guessMapping({ name, columns: untyped, rows: [] });
  // Nothing in a sheet of nodes is named like an edge's end, so the guess falls
  // back to its first two columns: the id, and an attribute that is not one.
  const listsNodes =
    delimiter === undefined &&
    isIdName(source) &&
    !SOURCE_HINTS.test(source) &&
    !SOURCE_SOFT.test(source);
  const ends = listsNodes ? undefined : { source, target };
  return { name, columns: typeColumns(rows, names, { ends, delimiter }), rows };
}

type Ends = Pick<Mapping, "source" | "target">;

/**
 * Type columns of text from their values, reading the cells to match in place.
 * Exported for the readers whose files declare no types at all.
 */
export function typeColumns(
  rows: Row[],
  names: string[],
  { ends, delimiter }: { ends?: Ends; delimiter?: string } = {},
): Column[] {
  const float = ends && delimiter && floatEnd(rows, [{ name: ends.source }, { name: ends.target }]);
  return names.map((name) => {
    const id = isIdName(name) || name === ends?.source || name === ends?.target;
    const read = typeColumn(rows, name, {
      key: name,
      id,
      delimiter,
      ...(name === float ? { dropFloat: true } : {}),
    });
    return { ...withRole(rows, name, read.type), ...read };
  });
}

/** Decide what a column of text holds, and read it. */
function typeColumn(rows: Row[], name: string, text: ColumnText): ReadColumn {
  const { dropFloat } = text;
  const values = rows.map((row) => row[name]);
  const reading = readColumn(dropFloat ? values.map(asWhole) : values, text);
  const { read } = reading;
  if (dropFloat) reading.read = (value: CellValue) => read(asWhole(value));
  return readAs(rows, name, reading, text);
}

type ReadColumn = Pick<Column, "type" | "text">;

/**
 * Put what a column's text is read as in its cells. The answer says how to read
 * it again, if it comes out any different for being an end or not being one.
 * `known` is what ids would be as amounts where these are not all of the rows.
 */
export function readAs(
  rows: Row[],
  name: string,
  reading: ColumnReading,
  text: ColumnText,
  known?: ColumnReading,
): ReadColumn {
  const { type, read } = reading;
  const values = rows.map((row) => row[name]);
  const isLossy = readCells(rows, name, text.key, read);
  // What ids would be as amounts, which nobody has to have asked before.
  const amounts =
    text.id && type === "text" && !isIdName(text.key)
      ? (known ?? readColumn(values, { ...text, id: false }))
      : undefined;
  const isAmount = amounts !== undefined && amounts.type !== "text";
  // One word among the numbers of a column of ids makes text of them all.
  const holdsWords = () =>
    type === "bool" || (type === "number" && rows.some((row) => typeof row[name] === "string"));
  // Another end to go with it can make whole numbers of these.
  const holdsFloats = () => text.delimiter !== undefined && allAre(rows, { name }, WHOLE_FLOAT);
  if (!isLossy && !(text.id ? isAmount || holdsFloats() : holdsWords())) return { type };
  const { marks } = amounts ?? reading;
  return { type, text: marks?.comma === undefined ? text : { ...text, marks } };
}

/** Whether these are the same two ends, whichever way round. */
export const areSameEnds = (a: Ends, b: Ends): boolean =>
  (a.source === b.source && a.target === b.target) ||
  (a.source === b.target && a.target === b.source);

/**
 * A table with its columns read as they should be for these to be the ends of
 * its edges. One that becomes an end is read as ids from the file's own text,
 * and one that no longer is, as whatever is in it. An end that stays one is read
 * again if the other one makes a difference to its floats. Cells that were
 * edited keep what they were given.
 *
 * With the ends it is read for already, it stays as it is. It can be part of a
 * large file, whose other rows had a say in how these were read.
 */
export function readForEnds(table: Table, ends: Ends, was?: Ends): Table {
  if (was !== undefined && areSameEnds(ends, was)) return table;
  const { source, target } = ends;
  const columnOf = (end: string) => table.columns.find(({ name }) => name === end) ?? { name: end };
  const pair: [EndColumn, EndColumn] = [columnOf(source), columnOf(target)];
  const isDelimited = pair.some(({ text }) => !text?.isGiven && text?.delimiter !== undefined);
  const float = isDelimited ? floatEnd(table.rows, pair) : undefined;
  const textFor = ({ name }: Column, { dropFloat: _was, ...text }: ColumnText): ColumnText => ({
    ...text,
    id: isIdName(text.key) || name === source || name === target,
    ...(name === float ? { dropFloat: true } : {}),
  });

  const again = new Map<Column, ColumnText>();
  for (const column of table.columns) {
    if (column.text === undefined || column.text.isGiven) continue;
    const text = textFor(column, column.text);
    if (text.id !== column.text.id || text.dropFloat !== column.text.dropFloat) {
      again.set(column, text);
    }
  }
  if (again.size === 0) return table;

  const rows = table.rows.map((row) => asWritten(row, [...again.keys()]));
  const columns = table.columns.map((column): Column => {
    const text = again.get(column);
    if (text === undefined) return column;
    return { ...column, text, ...typeColumn(rows, column.name, text) };
  });
  return { ...table, columns, rows };
}

function withRole(rows: Row[], name: string, type: Column["type"]): Column {
  const role = inferColumnRole(rows, name, type);
  return role === undefined ? { name, type } : { name, type, role };
}

/**
 * Classify each column once, at import. Everything downstream (filters, the
 * datatable, GEXF and GraphML attribute types) reads the result instead of
 * re-scanning the rows.
 */
export function inferColumns(rows: Row[], names: string[]): Column[] {
  return names.map((name) => {
    const values = rows.map((row) => row[name]);
    return withRole(rows, name, readColumn(values, { id: isIdName(name) }).type);
  });
}

/** Web addresses that plainly name a picture; the rest are just addresses. */
const IMAGE_URL = /\.(png|jpe?g|gif|webp|svg|avif)([?#]|$)/i;

/**
 * What a text column's values are for, when they say so almost unanimously.
 * Deliberately strict: a wrong role hangs the wrong affordance on every cell,
 * where no role costs one trip to the column menu.
 *
 * Exported for the readers whose files declare the type but not the role: JSON
 * says whether a value is a string, never whether that string is a colour.
 */
export function inferColumnRole(
  rows: Row[],
  column: string,
  type: Column["type"],
): ColumnRole | undefined {
  if (type !== "text") return undefined;
  let filled = 0;
  let colors = 0;
  let images = 0;
  let urls = 0;
  for (const row of rows.slice(0, 200)) {
    const v = row[column];
    if (v === null || v === "" || typeof v !== "string") continue;
    const text = v.trim();
    if (text === "") continue;
    filled++;
    if (parseColor(text) !== null) {
      colors++;
    } else if (isRemoteSource(text)) {
      if (IMAGE_URL.test(text)) images++;
      else urls++;
    } else if (imageSource(text) !== null) {
      // Not a link, yet drawable: a data URI, inline SVG or bare base64.
      images++;
    }
  }
  if (filled < 2) return undefined;
  if (colors / filled >= 0.9) return "color";
  if (images / filled >= 0.9) return "image";
  if ((urls + images) / filled >= 0.9 && urls > images) return "url";
  return undefined;
}

export function asNumber(v: CellValue): number | null {
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return isFinite(n) ? n : null;
  }
  return null;
}

/** What a cell is as a number, or null. */
export type NumberReader = (cell: CellValue) => number | null;

const readers = new WeakMap<ColumnText, NumberReader>();

/**
 * How to read the numbers in a column. An amount is one in a column of ids or
 * text as well, where the cell says $20 or 1,234.50 as the file does, so that a
 * filter or a width by it stays the same when its column becomes an end of the
 * edges.
 *
 * Asked once for a column and then run on its cells. Taking the marks out of a
 * text costs several times what reading a plain number does, and the chain runs
 * over every row on every step of a slider, so that is done once for each text.
 */
export function numbersIn(column: Column | undefined): NumberReader {
  const text = column?.text;
  if (text?.delimiter === undefined) return asNumber;
  let reader = readers.get(text);
  if (reader === undefined) {
    const read = readMarked(text);
    const known = new Map<string, number | null>();
    // 1.234 is over a thousand where the dots group.
    const isPlain = !text.marks?.dotsGroup;
    reader = (cell) => {
      const plain = isPlain || typeof cell !== "string" ? asNumber(cell) : null;
      if (plain !== null || typeof cell !== "string") return plain;
      let number = known.get(cell);
      if (number === undefined) {
        const value = read(cell);
        known.set(cell, (number = typeof value === "number" ? value : null));
      }
      return number;
    };
    readers.set(text, reader);
  }
  return reader;
}

/** A zone by its name, or an offset, which is only one after a time. */
const ZONE =
  /(?<![a-z(])(?:z|ut|utc|gmt|[ecmp][sd]t)(?![a-z])|:\d\d(?:\.\d+)?\s*(?:[ap]m)?\s*[+-]\d/i;
const ISO_DATE = /^\d{4}(?:-\d\d){1,2}$/;
const ISO_TIME = /^\d{4}(?:-\d\d){1,2}[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/;

/** Whether a date says which zone it is in. A bare ISO one means UTC. */
export const statesZone = (text: string): boolean => ISO_DATE.test(text) || ZONE.test(text);

/** Only what a date is made of, and perhaps a zone spelled out in brackets. */
const DATE_PARTS = new RegExp(
  `^(?:[\\d\\s.,:/+-]|${DATE_WORD}|[tz](?![a-z]))+(?:\\([^)]*\\))?$`,
  "i",
);
/** A month by its name, given that every word belongs in a date. */
const MONTH = /jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/i;
/** A day or a month in figures. Dots need the year in full, or 1.2.3 is one. */
const NUMERIC_DATE =
  /(?<![\d./-])(?:\d{4}([-/.])\d{1,2}\1\d{1,2}|\d{4}(?:-\d\d|\/\d{1,2})|\d{1,2}([-/])\d{1,2}\2(?:\d\d){1,2}|\d{1,2}\.\d{1,2}\.\d{4})(?![\d./-])/;

/**
 * Whether text has the shape of a date. The platform's parser is no judge of
 * that: it reads almost any word with a number after it as one, "node 1" and
 * "Boeing 747" included.
 */
function looksLikeDate(text: string): boolean {
  if (!/\d/.test(text) || !DATE_PARTS.test(text)) return false;
  return NUMERIC_DATE.test(text) || MONTH.test(text);
}

/**
 * A cell as a point on a time axis: a number as itself (a year, an epoch, a
 * frame counter), else a date the platform can parse, as epoch milliseconds.
 * The time window filter and the timeline both read cells through this, so
 * the brush and the step cannot disagree about where a row sits.
 *
 * Text that names no zone is read as UTC, which is what the timeline labels in.
 * The platform would read it in the reader's own zone, and east of Greenwich
 * the label would then be the day before the one in the cell.
 */
export function asTime(v: CellValue): number | null {
  if (typeof v !== "string") return asNumber(v);
  const text = v.trim();
  // The common forms first: this runs on every row while a brush is dragged.
  let stated = text;
  if (ISO_TIME.test(text)) stated = `${text.replace(" ", "T")}Z`;
  else if (!ISO_DATE.test(text)) {
    const n = asNumber(text);
    if (n !== null) return n;
    if (!looksLikeDate(text)) return null;
    if (!statesZone(text)) stated = `${text} UTC`;
  }
  const t = Date.parse(stated);
  return isNaN(t) ? null : t;
}

/** The same for a column that has amounts in it, whose cells can say $20. */
export function timesIn(column: Column | undefined): NumberReader {
  const read = numbersIn(column);
  return read === asNumber ? asTime : (cell) => read(cell) ?? asTime(cell);
}

const SOURCE_HINTS = /^(source|src|from|supervisor|manager|parent|origin|start|head)$/i;
const TARGET_HINTS = /^(target|dst|to|supervisee|report|child|destination|end|employee)$/i;
const SOURCE_SOFT = /source|src|from|supervisor|manager|parent/i;
const TARGET_SOFT = /target|dst|supervisee|report|child|dest/i;
/** Words for an end that only count in the name of a column, and not beside a date. */
const SOURCE_WORDS = /(?:^|[^a-z])(?:payer|sender|caller)(?:[^a-z]|$)/i;
const TARGET_WORDS = /(?:^|[^a-z])(?:to|payee|receiver|recipient|callee)(?:[^a-z]|$)/i;
const DATED = /(?:^|[^a-z])(?:date|time|year|month|day|valid)(?:[^a-z]|$)/i;
const isEndName = (name: CellValue): boolean =>
  SOURCE_HINTS.test(String(name)) || TARGET_HINTS.test(String(name));
const namesAnEnd = (name: string): boolean =>
  isEndName(name) || SOURCE_SOFT.test(name) || TARGET_SOFT.test(name);
const GROUP_HINTS = /group|department|dept|team|type|category|role|org|unit/i;

/**
 * What a column is called when its file gave it no name: here, by SheetJS, and
 * by pandas, which leaves its row numbers unnamed on the way out and calls them
 * this on the way back in.
 */
const NAMELESS = /^(?:|Column [A-Z]+|__EMPTY(?:_\d+)?|Unnamed: \d+)$/;

/**
 * Guess the structural columns from the header names, or else take the first
 * two, passing over any without a name while two others have one.
 */
export function guessMapping(table: Table): Mapping {
  const cols = table.columns.map((c) => c.name);
  const find = (re: RegExp, taken: string[]) => cols.find((c) => re.test(c) && !taken.includes(c));

  const worded = (re: RegExp, taken: string[]) =>
    cols.find((c) => re.test(c) && !DATED.test(c) && !taken.includes(c));

  let source = find(SOURCE_HINTS, []) ?? find(SOURCE_SOFT, []) ?? worded(SOURCE_WORDS, []);
  let target = source
    ? (find(TARGET_HINTS, [source]) ??
      find(TARGET_SOFT, [source]) ??
      worded(TARGET_WORDS, [source]))
    : undefined;
  if (!source || !target) {
    const named = cols.filter((c) => !NAMELESS.test(c));
    const pool = named.length < 2 ? cols : named;
    source = pool[0];
    target = pool.find((c) => c !== source) ?? pool[0];
  }

  const attrs = cols.filter((c) => c !== source && c !== target);
  return { source, target, attrs };
}

/**
 * Guess appearance defaults: a color-role column paints the marks itself, and
 * failing that a group-like column keys the palette.
 */
export function guessStyle(table: Table, mapping: Mapping, nodes?: Table): GraphStyle {
  const candidate = table.columns.find(
    (c) =>
      c.name !== mapping.source &&
      c.name !== mapping.target &&
      c.type === "text" &&
      GROUP_HINTS.test(c.name),
  );
  // A column that already holds colors was made to style the graph; a fresh
  // import with one arrives styled the way its author drew it.
  const nodeCell = nodes?.columns.find((c) => c.role === "color");
  const edgeCell = table.columns.find(
    (c) => c.role === "color" && c.name !== mapping.source && c.name !== mapping.target,
  );
  return {
    ...DEFAULT_STYLE,
    nodeColor: nodeCell ? `cell:${nodeCell.name}` : candidate ? `column:${candidate.name}` : "none",
    ...(edgeCell ? { edgeColor: `cell:${edgeCell.name}` } : {}),
  };
}
