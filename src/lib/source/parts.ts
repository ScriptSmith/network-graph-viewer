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

const BLOCK = 256 * 1024;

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
    while (next * BLOCK < end && !this.blocks.has(next)) next++;
    const first = block * BLOCK;
    const last = Math.min(next * BLOCK, this.size) - 1;

    const request = this.request();
    request.open("GET", this.from.url, false);
    request.responseType = "arraybuffer";
    request.setRequestHeader("Range", `bytes=${first}-${last}`);
    request.send();
    const { status } = request;
    // Past the end of the file, which it was not before.
    if (status === 416) throw new Error(NOT_THE_SAME);
    if (status !== 206 && status !== 200) throw new Error(`the server answered ${status}`);
    // The whole file is as good as the part of it.
    const [from, to] = status === 200 ? [0, this.size] : [first, last + 1];
    const body = request.response as ArrayBuffer;
    const { etag, modified } = this.from.version;
    const isSame = (header: string, known: string | null) =>
      known === null || request.getResponseHeader(header) === known;
    if (
      body.byteLength !== to - from ||
      !isSame("ETag", etag) ||
      !isSame("Last-Modified", modified)
    ) {
      throw new Error(NOT_THE_SAME);
    }
    for (let at = 0; at < body.byteLength; at += BLOCK) {
      this.blocks.set((from + at) / BLOCK, new Blob([body.slice(at, at + BLOCK)]));
    }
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
