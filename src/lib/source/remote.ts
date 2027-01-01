import { NOT_SENT, NOT_THE_SAME, STALLED, type FileVersion, type LinkedParts } from "./parts";

/**
 * A link without its query and fragment, which is as much of one as is ever
 * kept or shown. A signed link carries its key there, and whoever holds that
 * can read the file until it expires.
 */
export function plainUrl(url: string): string {
  const parsed = new URL(url);
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

/** The same for every link in a message, since a browser's errors quote them whole. */
function withPlainUrls(text: string): string {
  return text.replace(/(https?:\/\/[^\s"'?#]+)[?#][^\s"']*/gi, "$1");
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

/** Why a link is not opened at all, or null when it may be. */
export function checkUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "Enter a full address, starting with https://.";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "Only http and https addresses can be opened.";
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return "Addresses with a user name or password in them can't be opened.";
  }
  return null;
}

/** How long a server may send nothing before it is taken to have stopped answering. */
const QUIET_MS = 30_000;

const SERVER_STALLED =
  "The server stopped answering before the rows were here. Try again, or download the file and open it from your disk.";

interface Asked {
  /** The part of the file that is asked for, where it isn't all of it. */
  range?: string;
  /** Ends the request, and the reading of what it brings. */
  signal?: AbortSignal;
  quietMs?: number;
}

/**
 * Ask for a file, or part of one, and give up once the server has sent nothing
 * for a while, however long all of it takes. Null is no answer at all.
 */
async function ask(url: string, asked: Asked = {}): Promise<Response | null> {
  const { range, signal, quietMs = QUIET_MS } = asked;
  signal?.throwIfAborted();
  const request = new AbortController();
  const end = () => request.abort(signal?.reason);
  signal?.addEventListener("abort", end, { signal: request.signal });
  let timer: ReturnType<typeof setTimeout>;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => request.abort(new Error(SERVER_STALLED)), quietMs);
  };
  const finished = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", end);
  };

  heard();
  let response: Response;
  try {
    const headers = range === undefined ? undefined : { Range: range };
    response = await fetch(url, { ...(headers && { headers }), signal: request.signal });
  } catch {
    finished();
    if (request.signal.aborted) throw request.signal.reason;
    return null;
  }
  if (response.body === null) {
    finished();
    return response;
  }
  heard();
  const watch = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, out) {
      heard();
      out.enqueue(chunk);
    },
    flush: finished,
  });
  const body = response.body.pipeThrough(watch, { signal: request.signal });
  return new Response(body, response);
}

/** The file behind a link, brought here whole. */
export async function fetchFile(url: string, signal?: AbortSignal): Promise<File> {
  const refused = checkUrl(url);
  if (refused !== null) throw new Error(refused);
  const response = await ask(url, { signal });
  const failure = answerError(response);
  if (response === null || failure !== null) throw failure;
  return download(response, url, signal);
}

async function download(response: Response, url: string, signal?: AbortSignal): Promise<File> {
  try {
    return new File([await response.blob()], urlFileName(url));
  } catch (e) {
    if (isStalled(e) || signal?.aborted) throw e;
    throw new Error("The download broke off before the whole file was here.");
  }
}

const versionOf = ({ headers }: Response): FileVersion => ({
  etag: headers.get("ETag"),
  modified: headers.get("Last-Modified"),
});

/**
 * The file behind a link, to be read a part at a time where that is sure to
 * come to the same thing, and brought here whole where it is not.
 *
 * It takes a server that answers with the part it is asked for, and a browser
 * that lets the page see how long the file is and which version of it that was.
 * Across origins it only shows the headers the server names, bar a few. The
 * date of the last change is among those few, and so is the length, but only of
 * what was sent. That of the file then takes asking for all of it, and dropping
 * the answer once it has begun. A HEAD request would do, but a signed link is
 * often signed for GET alone.
 */
export async function openLink(url: string, signal?: AbortSignal): Promise<LinkedParts | File> {
  const refused = checkUrl(url);
  if (refused !== null) throw new Error(refused);
  const first = await ask(url, { range: "bytes=0-0", signal });
  // It paid no heed to the range, so this is the file.
  if (first?.status === 200) return download(first, url, signal);
  const parts = first?.status === 206 ? await partsOf(first, url, signal) : null;
  return parts ?? fetchFile(url, signal);
}

async function partsOf(
  first: Response,
  url: string,
  signal?: AbortSignal,
): Promise<LinkedParts | null> {
  const version = versionOf(first);
  if (version.etag === null && version.modified === null) return null;
  const range = /^bytes 0-0\/(\d+)$/.exec(first.headers.get("Content-Range") ?? "");
  if (range !== null) return { url, size: Number(range[1]), version };

  const all = await ask(url, { range: "bytes=0-", signal });
  void all?.body?.cancel();
  const size = Number(all?.headers.get("Content-Length") ?? 0);
  return all?.status === 206 && size > 0 ? { url, size, version } : null;
}

/** Part of a linked file, for a look at it. Nothing says that the file is still the same. */
export async function readPart(
  { url }: LinkedParts,
  from: number,
  to: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await ask(url, { range: `bytes=${from}-${to - 1}`, signal });
  if (response?.status !== 206) throw new Error("The server did not send that part of the file.");
  return response.arrayBuffer();
}

/**
 * What is wrong with a server's answer, or null when nothing is. No answer at
 * all, with the browser not saying why, is what CORS looks like.
 */
function answerError(response: Response | null): Error | null {
  if (response === null) {
    return new Error(
      "Could not read that URL. Its server may be unreachable, or may not allow other sites to read the file (CORS); the browser does not say which.",
    );
  }
  const { status } = response;
  if (status === 401 || status === 403) {
    return new Error(
      `The server refused that link (${status}). A signed link may have expired, or may not be complete.`,
    );
  }
  if (status === 404 || status === 410) {
    return new Error(`There is no file at that link (${status}).`);
  }
  if (status >= 400) {
    return new Error(`The server answered with an error (${status}) instead of the file.`);
  }
  return null;
}

/** What became of a request for a part, in words the reader can act on. */
const PART_ERRORS: [said: string, words: string][] = [
  [
    NOT_THE_SAME,
    "The file behind that link has changed since it was opened. Open the link again to read it as it is now.",
  ],
  [NOT_SENT, "The server did not send the part of the file it was asked for."],
];

/** Whether an error says that the server went quiet, so that more requests won't help. */
export const isStalled = (error: unknown): boolean =>
  error instanceof Error && (error.message === SERVER_STALLED || error.message.includes(STALLED));

/** How long to wait for a server to say what is wrong. */
const DIAGNOSIS_MS = 10_000;

/**
 * Why a remote file could not be read, in words the reader can act on.
 *
 * The engine says little of why it got no answer, so the server is asked once
 * more, the same way the engine asks, and the answer dropped once it has begun.
 */
export async function remoteError(
  url: string,
  error: unknown,
  signal?: AbortSignal,
): Promise<Error> {
  const message = error instanceof Error ? error.message : "The engine could not read that.";
  if (isStalled(error)) return new Error(SERVER_STALLED);
  const known = PART_ERRORS.find(([said]) => message.includes(said));
  if (known !== undefined) return new Error(known[1]);
  const response = await ask(url, { signal, quietMs: DIAGNOSIS_MS }).catch(() => null);
  void response?.body?.cancel();
  return answerError(response) ?? new Error(withPlainUrls(message));
}
