/**
 * Whether the quotes in delimited text hold its cells together, or are part of
 * what the cells say.
 *
 * A quote only counts where it opens a cell, so `5" pipe` is no trouble. But
 * `"5 inch pipe` opens one that nobody closes, and a reader goes on to the next
 * quote there is, with every row in between in one cell.
 */

/** Where the rows of a text are, and what is between their cells. */
interface Rows {
  delimiter: string;
  /** Lines before the first row. */
  skip: number;
}

/** What the quotes of a text turned out to do, by its lines. */
export interface QuoteScan {
  /** The line of the first quote that opens a cell and is never closed. */
  open: number | null;
  /** Whether there is a cell in quotes, beginning to end, on one line. */
  whole: boolean;
  /** Whether there is one that goes on over a line break. */
  broken: boolean;
  /**
   * Whether there is one with a tab in it, or a line from beginning to end, or
   * one that goes on after the quote that closes it. Hardly anybody means to
   * write those, so it may be two cells: one that begins with an inch mark, and
   * one further on that has another.
   */
  doubtful: boolean;
  /** Whether every line would be a row of as many cells if the quotes were text. */
  even: boolean;
}

/** Go through a text a piece at a time, however large it is. */
export function quoteScanner({ delimiter, skip }: Rows): {
  push(text: string): void;
  end(): QuoteScan;
} {
  const scan: QuoteScan = {
    open: null,
    whole: false,
    broken: false,
    doubtful: false,
    even: true,
  };
  let line = 0;
  let width: number | null = null;
  /** The line of the quote whose cell goes on, and what was seen since. */
  let opened: { line: number; whole: boolean; doubtful: boolean } | null = null;
  /** The line in hand, as far as it has come. */
  let parts: string[] = [];
  let returned = false;

  /** Where the next quote is that is not one of two, which stand for one in a cell. */
  const nextQuote = (text: string, from: number): number => {
    let at = text.indexOf('"', from);
    while (at !== -1 && text[at + 1] === '"') at = text.indexOf('"', at + 2);
    return at;
  };

  const endsCell = (text: string, from: number): boolean => {
    let at = from;
    while (text[at] === " ") at++;
    return at === text.length || text[at] === delimiter;
  };

  /** Go through the cells of a line, beginning at one. */
  const cells = (text: string, from: number) => {
    const seen = { whole: false, doubtful: false, goesOn: false };
    for (let at = from; ; at++) {
      while (text[at] === " ") at++;
      if (text[at] === '"') {
        const close = nextQuote(text, at + 1);
        const inside = text.slice(at, close === -1 ? undefined : close);
        seen.doubtful ||= inside.includes("\t");
        if (close === -1) return { ...seen, goesOn: true };
        if (!endsCell(text, close + 1)) seen.doubtful ||= inside.includes(delimiter);
        else if (delimiter !== "\t" || !inside.includes("\t")) seen.whole = true;
        at = close;
      }
      at = text.indexOf(delimiter, at);
      if (at === -1) return seen;
    }
  };

  const read = (text: string) => {
    line++;
    // The last line before the rows is the header, or else a remark.
    if (line < skip || (line === skip && /^\s*[#%]/.test(text))) return;
    // A blank line is no row, but one inside a cell shows that it is a cell.
    if (scan.even && (text !== "" || opened !== null)) {
      const count = text.split(delimiter).length;
      width ??= count;
      scan.even = count === width;
    }
    if (opened === null && !text.includes('"')) return;

    let from = 0;
    if (opened !== null) {
      const close = nextQuote(text, 0);
      if (close === -1) {
        opened.whole ||= cells(text, 0).whole;
        opened.doubtful = true;
        return;
      }
      if (endsCell(text, close + 1)) {
        scan.broken = true;
        scan.doubtful ||= opened.doubtful || text.slice(0, close).includes("\t");
        opened = null;
        from = text.indexOf(delimiter, close) + 1;
        if (from === 0) return;
      } else {
        // Some other cell's quote, so the one before it was never closed.
        leaveOpen();
      }
    }
    const seen = cells(text, from);
    // Some writers put quotes round the names and nothing else.
    scan.whole ||= seen.whole && line > skip;
    if (seen.goesOn) opened = { line, whole: false, doubtful: seen.doubtful };
    else scan.doubtful ||= seen.doubtful;
  };

  const leaveOpen = () => {
    if (opened === null) return;
    scan.open ??= opened.line;
    scan.whole ||= opened.whole;
    opened = null;
  };

  return {
    push(text) {
      const lines = (returned && text.startsWith("\n") ? text.slice(1) : text).split(/\r\n|\r|\n/);
      returned = text.endsWith("\r");
      for (const [i, part] of lines.entries()) {
        parts.push(part);
        if (i === lines.length - 1) break;
        read(parts.join(""));
        parts = [];
      }
    },
    end() {
      read(parts.join(""));
      leaveOpen();
      return scan;
    },
  };
}

/**
 * How to read a text whose quotes are part of its cells, or null when it reads
 * right as it is. They are part of its cells when one is left open and no cell
 * is in quotes; if some are, only the text's author knows where the open one
 * was meant to end, so the error says which line it is on.
 */
export async function layoutWithoutQuotes<Layout extends Rows>(
  name: string,
  layout: Layout,
  /** What the layout would be if there were no quotes, which can hide it. */
  bare: () => Promise<Layout>,
  scan: (rows: Rows) => QuoteScan | Promise<QuoteScan>,
): Promise<Layout | null> {
  const found = await scan(layout);
  if (found.open === null && !found.doubtful) return null;
  const plain = await bare();
  const { open, whole, broken, even } = await scan(plain);
  // Rows may be short, unless that is all there is to tell a cell over several
  // lines from a quote that something else closed.
  if (!found.whole && !whole && (even || (found.open !== null && !broken))) return plain;
  // Where it is only open for one of them, that one has the separator wrong.
  if (found.open === null || open === null) return null;
  throw new Error(`Line ${found.open} of "${name}" opens a quote that is never closed.`);
}
