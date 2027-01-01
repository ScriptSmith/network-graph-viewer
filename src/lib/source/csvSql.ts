import {
  CODE,
  CURRENCIES,
  DECIMAL_COMMA,
  DOT_GROUPED,
  GROUPED,
  type ColumnReading,
  type ColumnTally,
} from "../infer";
import type { CellValue } from "../../types";
import { SHEET_ERROR, type TextLayout } from "../parse";
import { decimalOf, numberText, SPACE, SPACES } from "./cellSql";
import { ident, literal } from "./quote";
import type { Query } from "./sql";

/**
 * Delimited text in SQL: read as text, counted, and typed by the app's rule.
 *
 * The engine guesses types of its own, from the first rows and by its own idea
 * of a number, and its guess merges long ids and fails on a word further down.
 * So it is only asked to split the cells. One pass over the file then sorts
 * every value into the kinds infer.ts tells apart, `settleColumn` decides from
 * the counts as it does for a small file, and the view gives each column the
 * cells that decision makes.
 */

/** One of the app's patterns for the engine, whose syntax is the same but for the flags. */
const pattern = (regex: RegExp): string =>
  literal((regex.flags.includes("i") ? "(?i)" : "") + regex.source);

const matches = (text: string, regex: RegExp): string =>
  `regexp_matches(${text}, ${pattern(regex)})`;

/** What a value can be. The numbers are only names, used in the SQL and in `tallyOf`. */
const KIND = {
  blank: 0,
  exact: 1,
  number: 2,
  /** 1.234, whose dot may be a point or may group. */
  unclearDot: 3,
  pointed: 4,
  code: 5,
  unit: 6,
  unitUnclearDot: 7,
  unitPointed: 8,
  boolean: 9,
  /** 1.234,56 */
  dotsAndComma: 10,
  longDots: 11,
  /** 1,234.50 and 1,234,567 */
  grouped: 12,
  /** 1,234 */
  eitherComma: 13,
  /** 0,8 */
  decimalComma: 14,
  word: 15,
  /** An id that is a whole number, and one written as a float: 2.0. */
  longWhole: 16,
  wholeFloat: 17,
  /** Has to be tidied before it can be told what it is. */
  untidy: 18,
  /** No kind of value: not zero when the amounts are in more than one currency. */
  mixed: 19,
} as const;

/** What a kind goes up by for each currency along the list its value is in. */
const CURRENCY_STEP = 32;
const SIGNS = CURRENCIES.join("");

/** A cell with something to take off it first: see `tidied`. */
const UNTIDY = literal(`^[#='${SPACE}]|[${SPACE}]$`);

/**
 * The shapes nearly every cell has, told apart by one pattern each. The rest
 * take ten, which over millions of rows is the difference that can be felt.
 */
const PLAIN = "'0|-?[1-9][0-9]{0,14}'";
/** With a point that cannot be grouping, having other than three digits after it. */
const PLAIN_POINT = "'-?(0|[1-9][0-9]{0,8})\\.([0-9]{1,2}|[0-9]{4,9})'";
/** A date or a time, or anything else no number starts like. */
const DATED = "'^[0-9]+[-/:]'";
/** Opens with a letter, so it can only be a word or a truth value. */
const lettered = (text: string): string => `${text} >= 'A' AND ${text} < '{'`;
const TRUTH = literal(`(?i)^(true|false|yes|no)[${SPACE}]*$`);

const OTHER_BASE = /^0(?:x[\da-f]+|o[0-7]+|b[01]+)$/i;

/** A cell without what a spreadsheet put around it: `textCell` in parse.ts. */
const tidied = (cell: string): string =>
  `CASE WHEN ${matches(cell, SHEET_ERROR)} THEN NULL ` +
  `WHEN regexp_matches(${cell}, '(?s)^=".*"$') ` +
  `THEN replace(${cell}[3:-2], '""', '"') ` +
  `WHEN regexp_matches(${cell}, '^''[=+\\-@\\t\\r]') THEN ${cell}[2:] ELSE ${cell} END`;

/** Without the unit, which is `bareText` in infer.ts. */
const bare = (text: string): string =>
  `regexp_replace(regexp_replace(${text}, '^([-+]?)[${SIGNS}] ?([0-9.])', '\\1\\2'), ` +
  `'([0-9]) ?[%${SIGNS}]$', '\\1')`;

/** Which currency an amount is in, as what its kind goes up by. */
const currencyStep = (text: string): string =>
  `CASE ${CURRENCIES.map(
    (sign, i) => `WHEN contains(${text}, ${literal(sign)}) THEN ${(i + 1) * CURRENCY_STEP}`,
  ).join(" ")} ELSE 0 END`;

function kindOf(text: string, tidy: boolean): string {
  const digits = bare(text);
  const currency = `(${currencyStep(text)})`;
  const dots = (value: string, unclear: number, pointed: number, plain: number) =>
    `CASE WHEN ${matches(value, DOT_GROUPED)} THEN ${unclear} ` +
    `WHEN contains(${value}, '.') THEN ${pointed} ELSE ${plain} END`;
  return (
    `CASE WHEN ${text} IS NULL OR ${text} = '' THEN ${KIND.blank} ` +
    `WHEN ${lettered(text)} THEN ` +
    `CASE WHEN regexp_matches(${text}, ${TRUTH}) THEN ${KIND.boolean} ELSE ${KIND.word} END ` +
    `WHEN regexp_full_match(${text}, ${PLAIN}) THEN ${KIND.exact} ` +
    `WHEN regexp_full_match(${text}, ${PLAIN_POINT}) THEN ${KIND.pointed} ` +
    `WHEN regexp_matches(${text}, ${DATED}) THEN ${KIND.word} ` +
    (tidy ? "" : `WHEN regexp_matches(${text}, ${UNTIDY}) THEN ${KIND.untidy} `) +
    `WHEN NOT regexp_matches(${text}, '^[-+.${SIGNS}0-9]') THEN ${KIND.word} ` +
    `WHEN ${decimalOf(text)} IS NOT NULL THEN ` +
    `CASE WHEN ${matches(text, CODE)} OR (regexp_full_match(${text}, '[-+]?[0-9]{16,}') ` +
    `AND abs(${decimalOf(text)}) > ${Number.MAX_SAFE_INTEGER} ` +
    `AND ${numberText(decimalOf(text))} <> ${text}) THEN ${KIND.code} ` +
    `ELSE ${dots(text, KIND.unclearDot, KIND.pointed, KIND.number)} END ` +
    `WHEN ${matches(text, OTHER_BASE)} THEN ${KIND.code} ` +
    `WHEN ${decimalOf(digits)} IS NOT NULL ` +
    `THEN ${dots(digits, KIND.unitUnclearDot, KIND.unitPointed, KIND.unit)} + ${currency} ` +
    `WHEN ${matches(digits, DOT_GROUPED)} ` +
    `THEN CASE WHEN contains(${digits}, ',') THEN ${KIND.dotsAndComma} ELSE ${KIND.longDots} END ` +
    `+ ${currency} ` +
    `WHEN ${matches(digits, GROUPED)} ` +
    `THEN CASE WHEN ${matches(digits, DECIMAL_COMMA)} THEN ${KIND.eitherComma} ELSE ${KIND.grouped} END ` +
    `+ ${currency} ` +
    `WHEN ${matches(digits, DECIMAL_COMMA)} THEN ${KIND.decimalComma} + ${currency} ` +
    `ELSE ${KIND.word} END`
  );
}

/** The same for a column of ids, where all that counts is whether they are exact. */
function idKindOf(text: string, tidy: boolean): string {
  return (
    `CASE WHEN ${text} IS NULL OR ${text} = '' THEN ${KIND.blank} ` +
    `WHEN ${lettered(text)} THEN ${KIND.word} ` +
    `WHEN regexp_full_match(${text}, ${PLAIN}) THEN ${KIND.exact} ` +
    (tidy ? "" : `WHEN regexp_matches(${text}, ${UNTIDY}) THEN ${KIND.untidy} `) +
    `WHEN NOT regexp_matches(${text}, '^[-+.0-9]') THEN ${KIND.word} ` +
    `WHEN regexp_full_match(${text}, '-?(0|[1-9][0-9]*)\\.0') THEN ${KIND.wholeFloat} ` +
    `WHEN regexp_full_match(${text}, '-?(0|[1-9][0-9]*)') ` +
    `THEN CASE WHEN ${numberText(decimalOf(text))} = ${text} ` +
    `THEN ${KIND.exact} ELSE ${KIND.longWhole} END ` +
    `WHEN ${numberText(decimalOf(text))} = ${text} THEN ${KIND.number} ELSE ${KIND.word} END`
  );
}

/** A column of the file on its way to being typed. */
export interface TextColumn {
  name: string;
  id: boolean;
  /** Some of its cells need `tidied`, or have spaces around them. */
  untidy: boolean;
  /** Its ids are whole numbers written as floats, and match the other end's without. */
  dropFloat: boolean;
  /** What it is where it is no end, once its cells have been counted as amounts. */
  amounts?: ColumnReading;
}

/**
 * The names with a number after any the engine would take for an earlier one,
 * since `Kind` and `kind` are the same column to it.
 */
export function distinctNames(names: string[]): string[] {
  const taken = new Set(names.map((name) => name.toLowerCase()));
  const seen = new Set<string>();
  return names.map((name) => {
    let distinct = name;
    if (seen.has(name.toLowerCase())) {
      for (let n = 1; taken.has(distinct.toLowerCase()); n++) distinct = `${name}_${n}`;
      taken.add(distinct.toLowerCase());
    }
    seen.add(distinct.toLowerCase());
    return distinct;
  });
}

/** A text file as far as it has been worked out. */
export interface TextTable {
  fileName: string;
  layout: TextLayout;
  columns: TextColumn[];
  /** Whether a quote holds a cell together, or is part of what it says. */
  quoted: boolean;
  /** Whether any of its rows have nothing in them, which are not rows. */
  hasBlankRows: boolean;
}

const cellName = (i: number): string => `c${i}`;
const textName = (i: number): string => `t${i}`;

/**
 * The file split into cells. Everything here that is not our own is the file's
 * name and what separates its cells, and both are quoted.
 */
function readText(
  fileName: string,
  cells: string[],
  { delimiter, quoted, skip }: { delimiter: string; quoted: boolean; skip: number },
): string {
  const quote = quoted ? `'"'` : "''";
  return (
    `read_csv(${literal(fileName)}, auto_detect = false, header = false, skip = ${skip}, ` +
    `strict_mode = false, parallel = false, delim = ${literal(delimiter)}, ` +
    `quote = ${quote}, escape = ${quote}, null_padding = true, ` +
    `columns = {${cells.map((cell) => `'${cell}': 'VARCHAR'`).join(", ")}})`
  );
}

/** Its lines, each whole, since nothing in one is the separator asked for. */
const linesOf = (fileName: string, skip: number): string =>
  readText(fileName, ["line"], { delimiter: "\x1f", quoted: false, skip });

/** The rows of the file, a text to each cell. */
function cellRows({ fileName, layout, quoted }: TextTable): string {
  const { names, delimiter, spaced, skip } = layout;
  const cells = names.map((_, i) => cellName(i));
  if (!spaced) return `SELECT * FROM ${readText(fileName, cells, { delimiter, quoted, skip })}`;
  const words =
    `SELECT regexp_extract_all(line, '"[^"]*"|\\S+') AS words ` + `FROM ${linesOf(fileName, skip)}`;
  const word = (i: number) =>
    `CASE WHEN words[${i + 1}][1] = '"' THEN trim(words[${i + 1}], '"') ELSE words[${i + 1}] END`;
  const split = cells.map((cell, i) => `${word(i)} AS ${cell}`).join(", ");
  return `SELECT ${split} FROM (${words})`;
}

const isBlankRow = (width: number): string =>
  `(coalesce(${Array.from({ length: width }, (_, i) => cellName(i)).join(", ")}) IS NULL)`;

/** The rows with every cell as the file means it, and the text to judge it by beside it. */
function textRows(table: TextTable): string {
  const { columns, hasBlankRows } = table;
  const cells = columns.map(({ untidy }, i) => {
    const cell = cellName(i);
    return `${untidy ? tidied(cell) : cell} AS ${cell}`;
  });
  const texts = columns.map(({ untidy, dropFloat }, i) => {
    const text = untidy ? `trim(${cellName(i)}, ${SPACES})` : cellName(i);
    return `${dropFloat ? `regexp_replace(${text}, '\\.0$', '')` : text} AS ${textName(i)}`;
  });
  return (
    `SELECT *, ${texts.join(", ")} FROM ` +
    `(SELECT ${cells.join(", ")} FROM (${cellRows(table)}))` +
    // Left out where it can be, since it has every query read every column.
    (hasBlankRows ? ` WHERE NOT ${isBlankRow(columns.length)}` : "")
  );
}

/** How many rows there are, blank ones and all, and of what kinds each column's values are. */
export function countKinds(table: TextTable): Query {
  const { columns } = table;
  const kinds = columns.map(({ id, untidy }, i) => {
    const text = textName(i);
    return `CAST(${(id ? idKindOf : kindOf)(text, untidy)} AS UTINYINT) AS k${i}`;
  });
  const counts = columns.map((_, i) => `CAST(histogram(k${i}) AS VARCHAR) AS ${cellName(i)}`);
  // Hardly any file has cells like these, and in the ones that do they can be
  // the work of a quote left open: see `quotes.ts`. One that takes no more than
  // the cells after it leaves its row short.
  const { delimiter } = table.layout;
  const anyHas = (...characters: string[]) =>
    columns
      .flatMap((_, i) => characters.map((c) => `contains(${cellName(i)}, ${literal(c)})`))
      .join(" OR ");
  const wide = anyHas("\n", "\r", ...(delimiter === "\t" ? [delimiter] : []));
  return {
    sql:
      `SELECT count(*) AS n, count(*) FILTER (blank) AS blank, ` +
      `coalesce(bool_or(wide), false) AS wide, ` +
      `${counts.join(", ")} FROM ` +
      `(SELECT ${isBlankRow(columns.length)} AS blank, ` +
      `(${wide} OR (${cellName(columns.length - 1)} IS NULL AND (${anyHas(delimiter)}))) AS wide, ` +
      `${kinds.join(", ")} ` +
      `FROM (${textRows(table)}))`,
    params: [],
  };
}

/** One column's counts out of the answer, where a histogram reads `{1=20, 15=3}`. */
export function readCounts(cell: CellValue): number[] {
  const counts = new Array<number>(Object.keys(KIND).length).fill(0);
  const currencies = new Set<number>();
  for (const [, key, count] of String(cell).matchAll(/(\d+)=(\d+)/g)) {
    const currency = Math.floor(Number(key) / CURRENCY_STEP);
    if (currency > 0) currencies.add(currency);
    counts[Number(key) % CURRENCY_STEP] += Number(count);
  }
  counts[KIND.mixed] = currencies.size > 1 ? 1 : 0;
  return counts;
}

export const isUntidy = (counts: number[]): boolean => counts[KIND.untidy] > 0;

/** Whether every id in a column is a whole number, and whether every one is a float of one. */
export function wholeIds(counts: number[]): { whole: boolean; float: boolean } {
  const filled = filledOf(counts);
  return {
    whole: filled > 0 && counts[KIND.exact] + counts[KIND.longWhole] === filled,
    float: filled > 0 && counts[KIND.wholeFloat] === filled,
  };
}

const filledOf = (counts: number[]): number =>
  counts.reduce(
    (sum, count, kind) => (kind === KIND.blank || kind === KIND.mixed ? sum : sum + count),
    0,
  );

/** The counts of a column as `tallyColumn` in infer.ts would have come to them. */
export function tallyOf(counts: number[], delimiter: string): ColumnTally {
  const sum = (...kinds: number[]) => kinds.reduce((total, kind) => total + counts[kind], 0);
  return {
    filled: filledOf(counts),
    booleans: counts[KIND.boolean],
    numbers: sum(
      KIND.exact,
      KIND.number,
      KIND.unclearDot,
      KIND.pointed,
      KIND.code,
      KIND.unit,
      KIND.unitUnclearDot,
      KIND.unitPointed,
    ),
    // Only asked of a column of ids, whose kinds are these two.
    exact: sum(KIND.exact, KIND.number),
    decimalCommas: sum(KIND.dotsAndComma, KIND.eitherComma, KIND.decimalComma),
    groupedCommas: sum(KIND.grouped, KIND.eitherComma),
    longDots: counts[KIND.longDots],
    code: counts[KIND.code] > 0,
    decimal: sum(KIND.dotsAndComma, KIND.decimalComma) > 0,
    grouping: delimiter === "," || sum(KIND.pointed, KIND.unitPointed, KIND.grouped) > 0,
    dotsGroup: counts[KIND.dotsAndComma] > 0,
    dotsUnclear: sum(KIND.unclearDot, KIND.unitUnclearDot) > 0,
    mixed: counts[KIND.mixed] > 0,
  };
}

/** The number a cell holds, null for a stray: `readMarked` in infer.ts. */
function numberSql(text: string, { marks = {} }: ColumnReading): string {
  let digits = bare(text);
  if (marks.comma === "groups") {
    digits = `CASE WHEN ${matches(digits, GROUPED)} THEN replace(${digits}, ',', '') ELSE ${digits} END`;
  } else if (marks.comma === "decimal") {
    const isMarked =
      matches(digits, DECIMAL_COMMA) +
      (marks.dotsGroup === true ? ` OR ${matches(digits, DOT_GROUPED)}` : "");
    digits =
      `CASE WHEN ${isMarked} ` +
      `THEN replace(replace(${digits}, '.', ''), ',', '.') ELSE ${digits} END`;
  }
  return `CASE WHEN ends_with(${text}, '%') THEN ${decimalOf(digits)} / 100 ELSE ${decimalOf(digits)} END`;
}

/** Whether a number column has anything in it that is not read as a number. */
function hasStrays(tally: ColumnTally, { marks = {} }: ColumnReading): boolean {
  let read = tally.numbers;
  if (marks.comma === "groups") read += tally.groupedCommas;
  if (marks.comma === "decimal") read += tally.decimalCommas;
  if (marks.dotsGroup === true) read += tally.longDots;
  return read < tally.filled;
}

/** A column of the view: what it is called, and where its cells are as the file has them. */
export interface WrittenColumn {
  name: string;
  written: string;
}

/** The view's columns, with one more beside each whose cells it reads as something else. */
export function writtenColumns(columns: TextColumn[], readings: ColumnReading[]): WrittenColumn[] {
  const names = columns.map(({ name }) => name);
  const beside = distinctNames([...names, ...names.map((_, i) => `written ${i}`)]);
  return columns.map(({ name, id, dropFloat }, i) => {
    const isAsWritten = !dropFloat && (id || readings[i].type === "text");
    return { name, written: isAsWritten ? name : beside[names.length + i] };
  });
}

/**
 * Rows of the view with their cells as the file has them, for infer.ts to
 * read. Asked for as numbers, the engine makes them of every row in the file
 * before it looks at which rows are wanted.
 */
export function asWritten(rows: Query, columns: WrittenColumn[]): Query {
  const cells = columns.map(({ name, written }) => `${ident(written)} AS ${ident(name)}`);
  return { sql: `SELECT ${cells.join(", ")} FROM (${rows.sql})`, params: rows.params };
}

/**
 * The view of the file with every column typed.
 *
 * A column has one type here where a table's cells each have their own, so one
 * with a stray among its numbers is text, with the numbers written as the app
 * would write them. That is for comparing by: rows come out through `asWritten`.
 */
export function createTextView(
  view: string,
  table: TextTable,
  readings: ColumnReading[],
  tallies: ColumnTally[],
): Query {
  const { columns } = table;
  const strays = tallies.map((tally, i) => hasStrays(tally, readings[i]));
  const cells = columns.map(({ id, dropFloat }, i) => {
    const [cell, text] = [cellName(i), textName(i)];
    const { type } = readings[i];
    if (type === "bool") {
      return `CASE ${cell} WHEN 'TRUE' THEN 'true' WHEN 'FALSE' THEN 'false' ELSE ${cell} END`;
    }
    if (id || type === "text") return dropFloat ? text : cell;
    if (!strays[i]) return `n${i}`;
    return `coalesce(${numberText(`n${i}`)}, ${cell})`;
  });
  const numbers = columns.map((_, i) => `${numberSql(textName(i), readings[i])} AS n${i}`);
  const named = writtenColumns(columns, readings).flatMap(({ name, written }, i) => [
    `${cells[i]} AS ${ident(name)}`,
    ...(written === name ? [] : [`${cellName(i)} AS ${ident(written)}`]),
  ]);
  return {
    sql:
      `CREATE OR REPLACE VIEW ${ident(view)} AS SELECT ${named.join(", ")}` +
      ` FROM (SELECT *, ${numbers.join(", ")} FROM (${textRows(table)}))`,
    params: [],
  };
}
