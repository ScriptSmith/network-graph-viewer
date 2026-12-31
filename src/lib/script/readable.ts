import { counted } from "../format";

/**
 * Code that somebody else wrote, set out so that what is read is what would
 * run. The screen and the engine don't agree by themselves. A line separator or
 * a lone carriage return ends a comment for the engine and shows as nothing, a
 * direction mark puts what follows somewhere else, and code can be pushed out
 * of sight by enough blank lines or spaces. So lines end where the engine ends
 * them, and whatever can't be seen has something visible in its place. A name
 * is read more kindly, since an emoji or a word can need what can't be seen.
 */

export interface CodePart {
  text: string;
  /** Set on what isn't in the code, but stands for something that is. */
  stands?: true;
}

export interface CodeLine {
  /** Which line of the code it is, from 1. */
  at: number;
  parts: CodePart[];
}

/** Runs of blank lines and of spaces up to these are left as they are. */
const MOST_BLANK_LINES = 3;
const MOST_SPACES = 40;

const BREAKS = /(\r\n|[\n\r\u2028\u2029])/;

/**
 * A run of spaces too long to leave, and then one at a time: what has no shape
 * of its own but a plain space or a tab, and accents after the third on one
 * letter, which would pile up over other lines.
 */
const HIDDEN = new RegExp(
  `[^\\S\\r\\n]{${MOST_SPACES + 1},}|(?![ \\t])[\\p{C}\\p{Z}\\p{Default_Ignorable_Code_Point}\\u2800]|(?<=\\p{M}{3})\\p{M}`,
  "gu",
);

function escaped(char: string): string {
  if (char === "\r") return "\\r";
  if (char === "\n") return "\\n";
  const code = char.codePointAt(0) as number;
  const hex = code.toString(16);
  if (code > 0xffff) return `\\u{${hex}}`;
  return code > 0xff ? `\\u${hex.padStart(4, "0")}` : `\\x${hex.padStart(2, "0")}`;
}

/** A letter, or a mark on one, in a script where a joiner changes its form. */
const JOINING = `(?=[\\p{L}\\p{M}])[${"Arab Syrc Nkoo Deva Beng Guru Gujr Orya Taml Telu Knda Mlym Sinh Khmr Mymr Tibt Mong"
  .split(" ")
  .map((script) => `\\p{scx=${script}}`)
  .join("")}]`;

/** The characters that spell a word after a flag and are not seen. */
const tags = (word: string): string =>
  Array.from(word, (c) => `\\u{${(0xe0000 + c.charCodeAt(0)).toString(16)}}`).join("");

/**
 * What belongs in a name although it can't be seen, each only where it does
 * something. Anywhere else it could make two names look like one.
 */
const AT_HOME = new RegExp(
  [
    // The form of the character before: an emoji, a keycap, a letter.
    "(?<=\\p{Extended_Pictographic})[\\ufe0e\\ufe0f]",
    "(?<=[0-9#*])\\ufe0f(?=\\u20e3)",
    "(?<=\\p{Ideographic})[\\ufe00-\\ufe02\\u{e0100}-\\u{e01ef}]",
    "(?<=(?=\\p{L})\\p{scx=Mong})[\\u180b-\\u180d\\u180f]",
    // Joiners, between emoji and between letters.
    "(?<=\\p{Extended_Pictographic}[\\ufe0f\\p{Emoji_Modifier}]?)\\u200d(?=\\p{Extended_Pictographic})",
    `(?<=${JOINING})[\\u200c\\u200d](?=${JOINING})`,
    // The flags of England, Scotland and Wales are a black one and these tags.
    `(?<=\\u{1f3f4})(?:${["gbeng", "gbsct", "gbwls"].map(tags).join("|")})\\u{e007f}`,
    // Spaces that don't break a line, or are as wide as the characters.
    "(?<=\\S\\s*)[\\u00a0\\u3000](?=\\s*\\S)",
  ].join("|"),
  "uy",
);

/** A line of code, or with `atHome` something else, which can have those in it. */
function readableText(line: string, atHome?: RegExp): CodePart[] {
  const parts: CodePart[] = [];
  let from = 0;
  let fine = 0;
  for (const { 0: found, index } of line.matchAll(HIDDEN)) {
    if (index < fine) continue;
    if (atHome !== undefined && found.length <= MOST_SPACES) {
      atHome.lastIndex = index;
      const left = atHome.exec(line);
      if (left !== null) {
        fine = index + left[0].length;
        continue;
      }
    }
    if (index > from) parts.push({ text: line.slice(from, index) });
    const text = found.length > MOST_SPACES ? counted(found.length, "space") : escaped(found);
    parts.push({ text, stands: true });
    from = index + found.length;
  }
  if (from < line.length) parts.push({ text: line.slice(from) });
  return parts;
}

/** A name from a file, or a message that can have one in it. */
export const readableName = (text: string): CodePart[] => readableText(text, AT_HOME);

export function readableCode(code: string): { lines: CodeLine[]; count: number } {
  // Each line with what ended it behind it.
  const pieces = code.split(BREAKS);
  const count = (pieces.length + 1) / 2;
  const lines: CodeLine[] = [];
  for (let n = 0; n < count; n++) {
    let blank = 0;
    while (n + blank < count && pieces[2 * (n + blank)].trim() === "") blank++;
    if (blank > MOST_BLANK_LINES) {
      lines.push({ at: n + 1, parts: [{ text: counted(blank, "blank line"), stands: true }] });
      n += blank - 1;
      continue;
    }
    const parts = readableText(pieces[2 * n]);
    const end = pieces[2 * n + 1] ?? "\n";
    if (end !== "\n" && end !== "\r\n") parts.push({ text: escaped(end), stands: true });
    lines.push({ at: n + 1, parts });
  }
  return { lines, count };
}
