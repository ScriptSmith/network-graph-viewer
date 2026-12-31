import { decodeText, guessEncoding, markedEncoding } from "../parse";
import { quoteScanner, type QuoteScan } from "../quotes";

/**
 * A file of text before the engine gets it: its opening, from which its layout
 * is worked out, and the whole of it again in the one encoding the engine reads.
 */

/** Enough to be past any remarks, and to count the cells of a few hundred rows. */
const OPENING_BYTES = 256 * 1024;

/** The bytes a stream starts with. The rest of it is never asked for. */
async function firstBytes(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  count: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const bytes = new Uint8Array(count);
  let filled = 0;
  while (filled < count) {
    const { done, value } = await reader.read();
    if (done) break;
    const part = value.subarray(0, count - filled);
    bytes.set(part, filled);
    filled += part.length;
  }
  void reader.cancel().catch(() => {});
  return bytes.subarray(0, filled);
}

export interface Opening {
  /** The lines the file opens with, all of them whole. */
  text: string;
  /** The encoding it states, if it does. */
  encoding: string | null;
}

/** How a file opens, or null when it is not text. */
export async function openingOf(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
): Promise<Opening | null> {
  let bytes = await firstBytes(stream, OPENING_BYTES);
  const encoding = markedEncoding(bytes);
  if (bytes.length === OPENING_BYTES && encoding === null) {
    // Cut at a line's end, since a character cut in half would not be UTF-8.
    const end = Math.max(bytes.lastIndexOf(0x0a), bytes.lastIndexOf(0x0d));
    if (end !== -1) bytes = bytes.subarray(0, end + 1);
  }
  const text = decodeText(bytes);
  if (text === null) return null;
  const end = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r"));
  const isWhole = encoding === null || bytes.length < OPENING_BYTES || end === -1;
  return { text: isWhole ? text : text.slice(0, end + 1), encoding };
}

/** The encoding of a file that did not read as UTF-8, by the rule a small one goes by. */
export async function encodingOf(stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<string> {
  const texts: string[] = [];
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return guessEncoding(texts);
    // Only what is past ASCII is evidence, so no more of the file is held.
    texts.push(value.replace(/\p{ASCII}+/gu, ""));
  }
}

/** What the quotes of a file in UTF-8 turn out to do. */
export async function scanQuotes(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  rows: { delimiter: string; skip: number },
): Promise<QuoteScan> {
  const scanner = quoteScanner(rows);
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return scanner.end();
    scanner.push(value);
  }
}

/** The whole file as UTF-8, held by the browser rather than by the engine. */
export async function asUtf8(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  encoding: string,
): Promise<Blob> {
  const text = stream.pipeThrough(new TextDecoderStream(encoding));
  return new Response(text.pipeThrough(new TextEncoderStream())).blob();
}
