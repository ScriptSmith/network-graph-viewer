import type { CellValue, ColumnType } from "../types";

/**
 * What a column of text holds, decided from every value in it.
 *
 * Delimited text says nothing about its types, and this is where they are
 * settled. It matters most for ids: a node is its id, so two ids read as the
 * same number are one node, and no later step can tell that there were two.
 *
 * The rule, in the order it is applied:
 *
 * 1. A column holding only true, false, yes and no is boolean, unless it is a
 *    column of ids. TRUE and true become the value, and any other word stays: a
 *    filter saved on Yes, or on the True that pandas writes, has to find it.
 * 2. A column of ids is a number column only when every value in it is exact:
 *    written the way the number itself would be, so that reading it and
 *    writing it back gives the same text. Two different exact values are
 *    always two different numbers, so nothing can merge, and since an id is
 *    compared as text, 42 is the same node whether its column came out as
 *    numbers or as text.
 * 3. A column where any value is a code stays text. A code is made of digits
 *    but is not a quantity, and reading it as one loses part of it: 007,
 *    +61400111222, 1e5, 0x1F, or a whole number too long for a double.
 * 4. Any other column is a number column when at least four in five of its
 *    values are numbers. The rest stay beside them as the words they are,
 *    since "NA" in a column of weights is ordinary. Here 0.80 and 0.8 are the
 *    same amount, and are read as one.
 *
 * A comma inside a number means one thing in one country and another in the
 * next, so it is read only when the column settles it. 0,8 can only be a
 * decimal comma; 1,234.50 and 1,234,567 can only be grouping, and so can any
 * comma in a column that uses the dot for decimals or in a file that separates
 * its cells with commas. 1,234 alone could be either, so a column with nothing
 * clearer in it stays text, and so does one that contradicts itself. Where the
 * numbers without a comma are four in five on their own, though, the column is
 * already settled, and a comma that cannot be read is one more stray.
 *
 * Where the comma is the decimal mark, 1.234,56 says that the dots group, and
 * then 1.234 is over a thousand. Without one to say so, 1.234 beside 0,8
 * contradicts it: reading it wrong either way is out by a thousand times.
 *
 * An amount of money is the number beside its sign. A column with the signs of
 * two currencies stays text, since its numbers don't add up to anything.
 *
 * `infer_column_type` in the notebook package is the same rule without the
 * commas, and python/tests/fixtures/column_types.json holds the two together.
 */

export const BOOLEAN = /^(true|false|yes|no)$/i;

/** Digits that a number would not give back: see the third rule. */
export const CODE = /^[-+]?0\d|^\+\d{7,}$|^[-+]?\d+e\d+$|^[-+]?0[xob]/i;

const DIGITS = /^[-+]?\d+$/;

/** The two things a comma inside a number can be, which 1,234 is both of. */
export const DECIMAL_COMMA = /^[-+]?\d+,\d+$/;
/** 1.234, 1.234.567 and 1.234,56, whose dots group if a comma is the decimal mark. */
export const DOT_GROUPED = /^[-+]?[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/;
export const GROUPED = /^[-+]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;

/** The signs of the currencies, which copied cells carry with them, as they do a percent sign. */
export const CURRENCIES = ["$", "£", "€", "¥"];
const SIGNS = CURRENCIES.join("");
const UNIT = new RegExp(`^([-+]?)[${SIGNS}] ?(?=[\\d.])|(?<=\\d) ?[%${SIGNS}]$`, "g");
const SIGN = new RegExp(`[${SIGNS}]`);

/** Column names that say the values are identifiers: id, Node, user_id, userId. */
const ID_NAME = /(?:^|[^A-Za-z])(?:id|key|code|node|name|label)$/i;
const ID_SUFFIX = /[a-z](?:Id|ID|Key|Code|Node|Name|Label)$/;

export function isIdName(name: string): boolean {
  const trimmed = name.trim();
  return ID_NAME.test(trimmed) || ID_SUFFIX.test(trimmed);
}

/** The share of a column that has to be numbers for the words in it to be strays. */
const NUMERIC_SHARE = 0.8;

export interface ColumnContext {
  /** The column names nodes: an edge's end, or the id of a node table. */
  id?: boolean;
  /**
   * What separates the cells of the delimited text the column came from.
   * Commas and units inside a cell are only read when this is given.
   */
  delimiter?: string;
  /** What the marks in its numbers were settled to be when the file was read. */
  marks?: NumberMarks;
}

/**
 * What a column's values come to, which is all the rule needs to know about
 * them. Held apart from the rule so that a file too large to read into rows can
 * be counted by the query engine (see csvSql.ts) and settled here all the same.
 */
export interface ColumnTally {
  /** The values that are not blank, which the counts below are of. */
  filled: number;
  booleans: number;
  numbers: number;
  /** The numbers written the way the number itself would be. */
  exact: number;
  /** 0,8 and 1,234, and 1.234,56 with them. */
  decimalCommas: number;
  /** 1,234 and 1,234.50. */
  groupedCommas: number;
  /** 1.234.567, which is a number only if the dots group. */
  longDots: number;
  code: boolean;
  /** What the column proves a comma in it to be. */
  decimal: boolean;
  grouping: boolean;
  /** And a dot, where 1.234 on its own leaves that open. */
  dotsGroup: boolean;
  dotsUnclear: boolean;
  /** Its amounts are in more than one currency. */
  mixed: boolean;
}

/** What the marks inside a number column's numbers are, where they are not plain. */
export interface NumberMarks {
  comma?: "groups" | "decimal";
  dotsGroup?: boolean;
}

export interface ColumnReading {
  type: ColumnType;
  /** One of the column's values as a cell of that type. */
  read: (value: CellValue) => CellValue;
  marks?: NumberMarks;
}

const TEXT: ColumnReading = { type: "text", read: (value) => value };

const readBoolean = (value: CellValue): CellValue => {
  if (value === "TRUE" || value === "true") return true;
  if (value === "FALSE" || value === "false") return false;
  return typeof value === "string" && value.trim() === "" ? null : value;
};

/** Text without the unit that copied cells carry, which only delimited text has. */
const bareText = (text: string, delimiter: string | undefined): string =>
  delimiter === undefined ? text : text.replace(UNIT, "$1");

const isMarked = (digits: string): boolean =>
  DOT_GROUPED.test(digits) || GROUPED.test(digits) || DECIMAL_COMMA.test(digits);

/** Digits as JavaScript writes them, given what the marks in them are. */
function plainDigits(digits: string, { comma, dotsGroup }: NumberMarks): string {
  if (comma === "groups") return GROUPED.test(digits) ? digits.replaceAll(",", "") : digits;
  if (comma === undefined) return digits;
  return DECIMAL_COMMA.test(digits) || (dotsGroup && DOT_GROUPED.test(digits))
    ? digits.replaceAll(".", "").replace(",", ".")
    : digits;
}

/** Reads the numbers there are in a column and leaves its strays, once its marks are settled. */
export const readMarked =
  ({ delimiter, marks = {} }: ColumnContext) =>
  (value: CellValue): CellValue => {
    if (typeof value !== "string") return value;
    const text = value.trim();
    if (text === "") return null;
    const digits = plainDigits(bareText(text, delimiter), marks);
    const number = digits === "" ? NaN : Number(digits);
    if (!Number.isFinite(number)) return value;
    return digits !== text && text.endsWith("%") ? number / 100 : number;
  };

/** Decide what a column holds, and how to read a cell of it. The rule is above. */
export function readColumn(
  values: readonly CellValue[],
  context: ColumnContext = {},
): ColumnReading {
  return settleColumn(tallyColumn(values, context), context);
}

function tallyColumn(
  values: readonly CellValue[],
  { id = false, delimiter }: ColumnContext,
): ColumnTally {
  const bare = (text: string): string => bareText(text, delimiter);

  let filled = 0;
  let booleans = 0;
  let numbers = 0;
  let exact = 0;
  let code = false;
  let decimalCommas = 0;
  let groupedCommas = 0;
  let decimal = false;
  let grouping = delimiter === ",";
  let dotsGroup = false;
  let dotsUnclear = false;
  let longDots = 0;
  let currency: string | null = null;
  let mixed = false;
  const seeDot = (digits: string): void => {
    if (DOT_GROUPED.test(digits)) dotsUnclear = true;
    else if (digits.includes(".")) grouping = true;
  };

  for (const value of values) {
    if (value === null || value === undefined) continue;
    if (typeof value !== "string") {
      filled++;
      if (typeof value === "boolean") booleans++;
      else {
        numbers++;
        exact++;
      }
      continue;
    }
    const text = value.trim();
    if (text === "") continue;
    filled++;

    const number = Number(text);
    if (Number.isFinite(number)) {
      numbers++;
      if (String(number) === text) exact++;
      else if (CODE.test(text) || (DIGITS.test(text) && !Number.isSafeInteger(number))) code = true;
      seeDot(text);
      continue;
    }
    if (BOOLEAN.test(text)) {
      if (!id) booleans++;
      continue;
    }
    const digits = bare(text);
    const isNumber = digits !== text && Number.isFinite(Number(digits));
    if (digits !== text && (isNumber || isMarked(digits))) {
      const sign = SIGN.exec(text)?.[0] ?? null;
      if (sign !== null && currency !== null && sign !== currency) mixed = true;
      currency ??= sign;
    }
    if (isNumber) {
      numbers++;
      seeDot(digits);
      continue;
    }
    if (DOT_GROUPED.test(digits)) {
      if (digits.includes(",")) {
        decimalCommas++;
        decimal = dotsGroup = true;
      } else longDots++;
      continue;
    }
    const isGrouped = GROUPED.test(digits);
    const isDecimal = DECIMAL_COMMA.test(digits);
    if (isGrouped) groupedCommas++;
    if (isDecimal) decimalCommas++;
    if (isGrouped && !isDecimal) grouping = true;
    if (isDecimal && !isGrouped) decimal = true;
  }
  return {
    filled,
    booleans,
    numbers,
    exact,
    decimalCommas,
    groupedCommas,
    longDots,
    code,
    decimal,
    grouping,
    dotsGroup,
    dotsUnclear,
    mixed,
  };
}

/** What a comma in a column is, and a dot beside it, as far as the column settles that. */
function settleMarks(tally: ColumnTally, delimiter: string | undefined): NumberMarks {
  const { decimal, grouping, dotsGroup, dotsUnclear, groupedCommas } = tally;
  if (delimiter === undefined || decimal === grouping) return {};
  if (grouping) return groupedCommas > 0 ? { comma: "groups" } : {};
  return dotsGroup || !dotsUnclear ? { comma: "decimal", dotsGroup } : {};
}

/** The rule itself, over what a column's values came to. */
export function settleColumn(tally: ColumnTally, context: ColumnContext = {}): ColumnReading {
  const { filled, booleans, numbers, exact, code, decimalCommas, groupedCommas, longDots } = tally;
  const { id = false, delimiter } = context;

  if (filled === 0) return TEXT;
  if (booleans === filled) return { type: "bool", read: readBoolean };
  if (id) return exact === filled ? { type: "number", read: readMarked({}) } : TEXT;
  if (code || tally.mixed) return TEXT;

  const marks = context.marks ?? settleMarks(tally, delimiter);
  let readable = numbers;
  if (marks.comma === "groups") readable += groupedCommas;
  if (marks.comma === "decimal") readable += decimalCommas + (marks.dotsGroup ? longDots : 0);
  return readable / filled >= NUMERIC_SHARE
    ? { type: "number", read: readMarked({ delimiter, marks }), marks }
    : TEXT;
}
