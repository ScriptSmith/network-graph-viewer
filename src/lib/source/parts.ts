/**
 * Reading a linked file a part at a time, from inside the engine's worker.
 *
 * The engine can ask a server for ranges of bytes itself, and three things keep
 * it from being left to do so. It never compares two answers, so a file that is
 * replaced between them gives rows of both. It reads far ahead and asks for much
 * of it again, which can come to several times the size of the file. And it finds
 * out the length with a HEAD request, which a link signed for GET alone refuses.
 *
 * So the page finds out about the file first (`openLink` in remote.ts), and what
 * it found goes along in the fragment of the link, which no request carries. Here
 * the engine's requests for such a link are answered from blocks of the file.
 * Each is fetched once, held against what the page found, and kept in a blob,
 * which a browser can put on disk.
 */

/** What tells one version of a file from another, of what the browser lets us see. */
export interface FileVersion {
  etag: string | null;
  modified: string | null;
}

export interface LinkedParts {
  url: string;
  size: number;
  version: FileVersion;
}

/** What a failure says when a part is not of the file that was opened. */
export const NOT_THE_SAME = "the linked file is not the one that was opened";
/** And when the server answers with something other than the part. */
export const NOT_SENT = "the server did not send the part it was asked for";
/** And when it doesn't answer, or stops halfway through. */
export const STALLED = "the server stopped answering";

const BLOCK = 256 * 1024;
/** The most blocks to ask for at once, so that a slow line has time for them. */
const RUN = 16;

/** How long to wait for so many bytes, in milliseconds: a slow line brings 32 KB a second. */
const patience = (bytes: number): number => 30_000 + bytes / 32;

const MARK = "ngv-parts=";

export function partsUrl({ url, size, version }: LinkedParts): string {
  const known = encodeURIComponent(JSON.stringify([size, version.etag, version.modified]));
  return `${url.split("#", 1)[0]}#${MARK}${known}`;
}

function readPartsUrl(marked: string): LinkedParts | null {
  const [url, fragment = ""] = marked.split("#", 2);
  if (!fragment.startsWith(MARK)) return null;
  const [size, etag, modified] = JSON.parse(decodeURIComponent(fragment.slice(MARK.length)));
  return { url, size, version: { etag, modified } };
}

/** What only a worker has, and so not in the types a page is checked against. */
declare class FileReaderSync {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}

class LinkedFile {
  readonly size: number;
  private readonly from: LinkedParts;
  private readonly request: () => XMLHttpRequest;
  private readonly blocks = new Map<number, Blob>();

  constructor(from: LinkedParts, request: () => XMLHttpRequest) {
    this.size = from.size;
    this.from = from;
    this.request = request;
  }

  /** The bytes from the first to the last, or to the end of the file. */
  read(first: number, last: number): ArrayBuffer {
    const end = Math.min(last + 1, this.size);
    const start = Math.floor(first / BLOCK);
    const held: Blob[] = [];
    for (let block = start; block * BLOCK < end; block++) {
      if (!this.blocks.has(block)) this.fetch(block, end);
      held.push(this.blocks.get(block)!);
    }
    const at = first - start * BLOCK;
    return new FileReaderSync().readAsArrayBuffer(new Blob(held).slice(at, at + end - first));
  }

  /** Bring this block, and those after it that are missing too, up to the end asked for. */
  private fetch(block: number, end: number): void {
    let next = block + 1;
    while (next < block + RUN && next * BLOCK < end && !this.blocks.has(next)) next++;
    let from = block * BLOCK;
    const to = Math.min(next * BLOCK, this.size);

    const sent: ArrayBuffer[] = [];
    // A server may send less than it was asked for, and is then asked for the rest.
    for (let at = from; at < to;) {
      const { status, body } = this.ask(at, to - 1);
      // The whole file is as good as the part of it.
      if (status === 200) {
        from = 0;
        sent.length = 0;
      }
      sent.push(body);
      at = status === 200 ? to : at + body.byteLength;
    }
    const all = new Blob(sent);
    for (let at = 0; at < all.size; at += BLOCK) {
      this.blocks.set((from + at) / BLOCK, all.slice(at, Math.min(at + BLOCK, all.size)));
    }
  }

  /** Ask for these bytes once. What comes is of the file that was opened, and starts with the first. */
  private ask(first: number, last: number): { status: number; body: ArrayBuffer } {
    const request = this.request();
    request.open("GET", this.from.url, false);
    request.responseType = "arraybuffer";
    request.timeout = patience(last + 1 - first);
    request.setRequestHeader("Range", `bytes=${first}-${last}`);
    try {
      request.send();
    } catch (e) {
      throw e instanceof DOMException && e.name === "TimeoutError" ? new Error(STALLED) : e;
    }
    const { status } = request;
    // Past the end of the file, which it was not before.
    if (status === 416) throw new Error(NOT_THE_SAME);
    if (status !== 206 && status !== 200) throw new Error(`the server answered ${status}`);

    const body = request.response as ArrayBuffer;
    // Asking for this header by name fills the console where the browser hides it.
    const range = /^content-range: *bytes (\d+)-\d+\/(\d+|\*)/im.exec(
      request.getAllResponseHeaders(),
    );
    const [, start, size] = range ?? [];
    const isWhole = status === 200;
    if (
      !this.isSameVersion(request) ||
      (isWhole && body.byteLength !== this.size) ||
      (!isWhole && range !== null && size !== "*" && Number(size) !== this.size)
    ) {
      throw new Error(NOT_THE_SAME);
    }
    const isPart =
      body.byteLength > 0 &&
      body.byteLength <= last + 1 - first &&
      (range === null || Number(start) === first);
    if (!isWhole && !isPart) throw new Error(NOT_SENT);
    return { status, body };
  }

  /**
   * An ETag settles it, unless it is one of the weak ones, which files that are
   * only alike can share. Two servers with the same file can date it differently.
   */
  private isSameVersion(request: XMLHttpRequest): boolean {
    const { etag, modified } = this.from.version;
    const isStrong = etag !== null && !etag.startsWith("W/");
    return (
      (etag === null || request.getResponseHeader("ETag") === etag) &&
      (isStrong || modified === null || request.getResponseHeader("Last-Modified") === modified)
    );
  }
}

/** Answer what the engine asks of a link that `partsUrl` made. */
export function readInParts(): void {
  const Request = globalThis.XMLHttpRequest;
  let file: LinkedFile | null = null;

  globalThis.XMLHttpRequest = class extends Request {
    override open(method: string, url: string | URL): void {
      const parts = readPartsUrl(String(url));
      if (parts === null) {
        super.open(method, url, false);
        return;
      }
      const linked = (file ??= new LinkedFile(parts, () => new Request()));
      const headers = new Map([
        ["content-length", String(parts.size)],
        ["last-modified", parts.version.modified],
      ]);
      let range = [0, 0];
      let response: ArrayBuffer | null = null;
      Object.defineProperties(this, {
        setRequestHeader: {
          value: (_name: string, bytes: string) => {
            range = bytes.replace("bytes=", "").split("-").map(Number);
          },
        },
        send: {
          value: () => {
            if (method !== "HEAD") response = linked.read(range[0], range[1]);
          },
        },
        status: { value: 206 },
        response: { get: () => response },
        responseType: { value: "", writable: true },
        getResponseHeader: { value: (name: string) => headers.get(name.toLowerCase()) ?? null },
      });
    }
  };
}
