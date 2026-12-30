import type { ColumnType } from "../../types";
import { ident, literal } from "./quote";

/**
 * A file's values as the app's cells, written as SQL.
 *
 * The engine has a type for a date, a time, a decimal and a list. A `Row` has
 * text, numbers and booleans, and the reader for small files (`parquet.ts`)
 * decides how each of the others is written as one. The view a source is read
 * through makes the same decisions here, so a file gives the same values on
 * either side of the size that sends it to the engine. Making them in the view
 * rather than on the way out is what lets a condition be compared with the
 * value the reader saw.
 */

/** A type as the engine spells it, taken apart as far as a value has parts. */
export interface SqlType {
  name: string;
  /** What is between the brackets of a DECIMAL. */
  precision?: number;
  scale?: number;
  /** A struct's fields, a list's one element, or a map's key and value. */
  parts: { name: string; type: SqlType }[];
}

/** Read a type name from `DESCRIBE`: `STRUCT("a b" DATE, n DECIMAL(9,2))[]`. */
export function parseType(text: string): SqlType {
  let at = 0;
  const skip = (...characters: string[]) => {
    while (characters.includes(text[at])) at++;
  };

  const fieldName = (): string => {
    const start = at;
    if (text[at] !== '"') {
      while (at < text.length && text[at] !== " ") at++;
      return text.slice(start, at);
    }
    at++;
    while (at < text.length && (text[at] !== '"' || text[at + 1] === '"')) {
      at += text[at] === '"' ? 2 : 1;
    }
    at++;
    return text.slice(start + 1, at - 1).replaceAll('""', '"');
  };

  const type = (): SqlType => {
    const start = at;
    while (at < text.length && !"([,)".includes(text[at])) at++;
    let out: SqlType = { name: text.slice(start, at).trim().toUpperCase(), parts: [] };
    if (text[at] === "(") {
      at++;
      if (out.name === "STRUCT" || out.name === "MAP") {
        while (at < text.length && text[at] !== ")") {
          skip(",", " ");
          const name = out.name === "STRUCT" ? fieldName() : "";
          skip(" ");
          out.parts.push({ name, type: type() });
        }
      } else {
        const inside = /^(?:'(?:[^']|'')*'|[^')])*/.exec(text.slice(at))![0];
        at += inside.length;
        if (out.name === "DECIMAL") [out.precision, out.scale] = inside.split(",").map(Number);
      }
      at++;
    }
    while (text[at] === "[") {
      at = text.indexOf("]", at) + 1;
      out = { name: "LIST", parts: [{ name: "", type: out }] };
    }
    return out;
  };
  return type();
}

/** What `String.prototype.trim` takes off, which is more than the engine's own does. */
export const SPACES = literal(
  "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a" +
    "\u2028\u2029\u202f\u205f\u3000\ufeff",
);

/** The same characters inside a pattern's brackets, where `\s` is only some of them. */
export const SPACE =
  "\\s\\x0b\\x{a0}\\x{1680}\\x{2000}-\\x{200a}\\x{2028}\\x{2029}\\x{202f}\\x{205f}\\x{3000}\\x{feff}";

/**
 * A DOUBLE the way JavaScript writes it. The digits are the same, but the
 * engine writes a whole number as `1.0` and goes over to `1e+16` and `1e-05`
 * at sizes where JavaScript still writes the number out.
 */
export function numberText(value: string): string {
  const text = `CAST(${value} AS VARCHAR)`;
  const size = `abs(${value})`;
  const sign = `CASE WHEN ${value} < 0 THEN '-' ELSE '' END`;
  const digits = `regexp_replace(${text}, '[-.]|e.*', '', 'g')`;
  const exponent = `CAST(regexp_extract(${text}, 'e[+-](\\d+)', 1) AS INTEGER)`;
  return (
    `CASE WHEN NOT isfinite(${value}) THEN NULL ` +
    `WHEN ${size} < 1e15 AND ${value} = trunc(${value}) ` +
    `THEN CAST(CAST(${value} AS BIGINT) AS VARCHAR) ` +
    `WHEN ${size} >= 1e21 OR ${size} < 1e-6 THEN regexp_replace(${text}, 'e([+-])0', 'e\\1') ` +
    `WHEN ${size} >= 1e16 THEN (${sign}) || rpad(${digits}, ${exponent} + 1, '0') ` +
    `WHEN ${size} < 1e-4 THEN (${sign}) || '0.' || repeat('0', ${exponent} - 1) || ${digits} ` +
    `ELSE regexp_replace(${text}, '\\.0$', '') END`
  );
}

const WHOLE = /^U?(TINY|SMALL|BIG|HUGE)?INT(EGER)?$/;
const WIDE = /^(U?BIGINT|U?HUGEINT)$/;
const FRACTION = /^(FLOAT|DOUBLE)$/;
const DATED = /^(DATE|TIMESTAMP.*)$/;

/**
 * A value as the cell it would be, in one of the few types a cell comes in.
 *
 * Whole numbers keep a type of their own size, since only on the way out can
 * one past what a double holds become text while the others stay numbers.
 */
export function cellSql(value: string, type: SqlType): string {
  const { name, precision = 0, scale = 0 } = type;
  if (name === "BOOLEAN" || WHOLE.test(name) || name === "VARCHAR") return value;
  if (FRACTION.test(name)) {
    const double = `CAST(${value} AS DOUBLE)`;
    return `CASE WHEN isfinite(${double}) THEN ${double} END`;
  }
  if (name === "DECIMAL") {
    if (scale === 0) return `CAST(${value} AS ${precision > 18 ? "HUGEINT" : "BIGINT"})`;
    // By way of text where a double cannot hold every digit, or it is rounded twice.
    return precision > 15
      ? `CAST(CAST(${value} AS VARCHAR) AS DOUBLE)`
      : `CAST(${value} AS DOUBLE)`;
  }
  if (DATED.test(name)) {
    return (
      `CASE WHEN isfinite(${value}) ` +
      `THEN strftime(make_timestamp_ms(epoch_ms(${value})), '%Y-%m-%dT%H:%M:%S.%gZ') END`
    );
  }
  if (name === "TIME WITH TIME ZONE") return `CAST(CAST(${value} AS TIME) AS VARCHAR)`;
  if (name === "BLOB") {
    // The rule is `bytesText`'s in parquet.ts.
    const text = `TRY(decode(${value}))`;
    return `CASE WHEN NOT regexp_matches(${text}, '[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]') THEN ${text} ELSE to_base64(${value}) END`;
  }
  return type.parts.length > 0 ? jsonSql(value, type, 0) : `CAST(${value} AS VARCHAR)`;
}

/** What JSON writes with a backslash, apart from the NUL no statement can hold. */
const ESCAPED = ["\\", '"', ...Array.from({ length: 31 }, (_, i) => String.fromCharCode(i + 1))];

/** Text as a JSON string. */
function quoted(text: string): string {
  const escaped = ESCAPED.reduce(
    (sql, c) => `replace(${sql}, ${literal(c)}, ${literal(JSON.stringify(c).slice(1, -1))})`,
    text,
  );
  return (
    `'"' || CASE WHEN regexp_matches(${text}, '[\\x01-\\x1f"\\\\]') ` +
    `THEN ${escaped} ELSE ${text} END || '"'`
  );
}

/**
 * A list, a map or a struct as the JSON the small reader writes for it. The
 * engine has functions for this, but in an extension it would have to download.
 */
function jsonSql(value: string, type: SqlType, depth: number): string {
  const [first, second] = type.parts;
  const orNull = (json: string) => `coalesce(${json}, 'null')`;
  // Each list inside a list needs a name of its own for its elements.
  const item = `ngv_${depth}`;
  const joined = (list: string, json: string) =>
    `coalesce(array_to_string(list_transform(${list}, lambda ${item}: ${json}), ','), '')`;
  const unlessNull = (json: string) => `CASE WHEN ${value} IS NOT NULL THEN ${json} END`;

  if (type.name === "LIST") {
    const items = joined(value, orNull(jsonSql(item, first.type, depth + 1)));
    return unlessNull(`'[' || ${items} || ']'`);
  }
  if (type.name === "MAP") {
    const key = quoted(cellText(`${item}.key`, first.type));
    const entry = `${key} || ':' || ${orNull(jsonSql(`${item}.value`, second.type, depth + 1))}`;
    return unlessNull(`'{' || ${joined(`map_entries(${value})`, entry)} || '}'`);
  }
  if (type.name === "STRUCT") {
    const fields = type.parts.map(
      (part) =>
        `${literal(`${JSON.stringify(part.name)}:`)} || ` +
        orNull(jsonSql(`${value}.${ident(part.name)}`, part.type, depth)),
    );
    return unlessNull(`'{' || ${fields.join(" || ',' || ")} || '}'`);
  }

  const text = cellText(value, type);
  if (type.name === "BOOLEAN" || FRACTION.test(type.name)) return text;
  if (type.name === "DECIMAL" && type.scale !== 0) return text;
  if (type.name === "DECIMAL") {
    return `CASE WHEN abs(${value}) <= ${Number.MAX_SAFE_INTEGER} THEN ${text} ELSE ${quoted(text)} END`;
  }
  // JSON has no number long enough for these, so they are text in it.
  if (WHOLE.test(type.name) && !WIDE.test(type.name)) return text;
  return quoted(text);
}

/** The text of a value's cell, given its type. */
function cellText(value: string, type: SqlType): string {
  if (FRACTION.test(type.name)) return numberText(`CAST(${value} AS DOUBLE)`);
  const cell = cellSql(value, type);
  if (type.name === "DECIMAL" && type.scale !== 0) return numberText(cell);
  return `CAST(${cell} AS VARCHAR)`;
}

/**
 * What a cell of the view is compared by, null when it is blank: `cellToId`
 * and `cellKey` in cells.ts, in SQL.
 *
 * The type is asked for in the statement so that nothing building one has to
 * know it. The engine settles that while planning, and only the half that
 * applies is ever run.
 */
export function keyOf(column: string): string {
  return (
    `CASE WHEN typeof(${column}) = 'DOUBLE' ` +
    `THEN ${numberText(`TRY_CAST(${column} AS DOUBLE)`)} ` +
    `ELSE ${trimmed(`CAST(${column} AS VARCHAR)`)} END`
  );
}

/** The spaces in ASCII, all of which sort before `!`. */
const PLAIN_SPACES = ["' '", "'\t'", "'\n'", "'\v'", "'\f'", "'\r'"];

/**
 * Text without spaces around it, null when nothing is left.
 *
 * A walk asks this of every id in the file at every step, and nearly none has
 * anything to trim. So that is made sure of first, by comparisons where the
 * text is ASCII, since a pattern takes as long as reading the file does.
 */
const trimmed = (text: string): string =>
  `CASE WHEN ${text} >= '!' AND strlen(${text}) = length(${text}) ` +
  `${PLAIN_SPACES.map((space) => `AND NOT ends_with(${text}, ${space})`).join(" ")} THEN ${text} ` +
  `WHEN NOT regexp_matches(${text}, '^$|^[${SPACE}]|[${SPACE}]$') THEN ${text} ` +
  `ELSE nullif(trim(${text}, ${SPACES}), '') END`;

/**
 * Text as the number JavaScript reads it as, null for the rest. The engine also
 * takes `nan`, `inf` and `1_000` for numbers.
 */
export const decimalOf = (text: string): string =>
  `CASE WHEN regexp_full_match(${text}, '[-+.0-9eE]+') ` +
  `AND isfinite(TRY_CAST(${text} AS DOUBLE)) THEN TRY_CAST(${text} AS DOUBLE) END`;

/** A cell as an amount, null when it is not one: `asNumber` in parse.ts, in SQL. */
export function amountOf(column: string): string {
  const number = `TRY_CAST(${column} AS DOUBLE)`;
  return (
    `CASE typeof(${column}) WHEN 'BOOLEAN' THEN NULL ` +
    `WHEN 'VARCHAR' THEN ${decimalOf(trimmed(`CAST(${column} AS VARCHAR)`))} ` +
    `ELSE CASE WHEN isfinite(${number}) THEN ${number} END END`
  );
}

/** The type a column of the view has in the app. */
export function columnType(sqlType: string): ColumnType {
  const { name } = parseType(sqlType);
  if (name === "BOOLEAN") return "bool";
  return WHOLE.test(name) || name === "DOUBLE" ? "number" : "text";
}
