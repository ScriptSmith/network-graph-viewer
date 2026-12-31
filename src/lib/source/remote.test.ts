import { afterEach, describe, expect, test, vi } from "vitest";
import { STALLED } from "./parts";
import { checkUrl, fetchFile, openLink, plainUrl, remoteError } from "./remote";

afterEach(() => vi.unstubAllGlobals());

const SIGNED = "https://example.com/edges.parquet?X-Amz-Signature=s3cret&x=1";

function answering(answer: () => Promise<Response>) {
  const fetch = vi.fn<typeof globalThis.fetch>(answer);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const status = (code: number) => answering(async () => new Response(null, { status: code }));

test("a link is known by what comes before its query and fragment", () => {
  expect(plainUrl(SIGNED)).toBe("https://example.com/edges.parquet");
  expect(plainUrl("https://example.com/a.csv#token")).toBe("https://example.com/a.csv");
  expect(plainUrl("https://example.com/a.csv")).toBe("https://example.com/a.csv");
});

test("a failed read says what the server answered", async () => {
  const engine = new Error("IO Error: No files found that match the pattern");
  const fetch = status(403);
  const refused = await remoteError(SIGNED, engine);
  expect(refused.message).toMatch(/refused.*403.*expired/);
  expect(refused.message).not.toMatch(/CORS/);
  // Asked as the engine asks, or a server that minds the difference would
  // answer some other question.
  expect(fetch.mock.calls).toEqual([[SIGNED, { signal: expect.any(AbortSignal) }]]);

  status(404);
  expect((await remoteError(SIGNED, engine)).message).toMatch(/no file.*404/);
  status(503);
  expect((await remoteError(SIGNED, engine)).message).toMatch(/503/);
});

test("CORS is named only when the browser was not told anything", async () => {
  answering(async () => {
    throw new TypeError("Failed to fetch");
  });
  expect((await remoteError(SIGNED, new Error("no"))).message).toMatch(/CORS/);
});

test("where the file can be read, the engine's own words stand, without the signature", async () => {
  status(200);
  const said = await remoteError(
    SIGNED,
    new Error(`Failed to load '${SIGNED}': too small to be a Parquet file`),
  );
  expect(said.message).toBe(
    "Failed to load 'https://example.com/edges.parquet': too small to be a Parquet file",
  );
});

test("a server that went quiet is not asked what is wrong", async () => {
  const fetch = answering(async () => new Response("rows"));
  const said = await remoteError(SIGNED, new Error(`Range request failed: ${STALLED}`));
  expect(said.message).toMatch(/^The server stopped answering/);
  expect(fetch).not.toHaveBeenCalled();
});

test("a file is fetched under the name in its link's path", async () => {
  const fetch = answering(async () => new Response("[]"));
  const file = await fetchFile("https://example.com/data/a.json?X-Amz-Signature=s3cret");
  expect([file.name, await file.text()]).toEqual(["a.json", "[]"]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("a fetch that fails says why, in the words a source has for it", async () => {
  status(404);
  await expect(fetchFile(SIGNED)).rejects.toThrow(/no file.*404/);
  answering(async () => {
    throw new TypeError("Failed to fetch");
  });
  await expect(fetchFile(SIGNED)).rejects.toThrow(/CORS/);
  const halfway = new ReadableStream({ pull: (stream) => stream.error(new TypeError("reset")) });
  answering(async () => new Response(halfway));
  await expect(fetchFile(SIGNED)).rejects.toThrow("The download broke off");
});

test("a link with credentials in it is never asked for", async () => {
  const fetch = status(200);
  const link = "https://ana:s3cret@example.com/a.json";
  expect(checkUrl(link)).toMatch(/credentials/);
  await expect(fetchFile(link)).rejects.toThrow(/credentials/);
  await expect(fetchFile("ftp://example.com/a.json")).rejects.toThrow(/http/);
  expect(fetch).not.toHaveBeenCalled();
});

describe("whether a file can be read in parts", () => {
  const LINK = "https://example.com/edges.parquet";
  const DAY = "Wed, 01 Jan 2025 00:00:00 GMT";
  const BODY = "0123456789";

  /** A server that sends ranges, with the headers that a page is let see. */
  const sending = (headers: Record<string, string>, showsRange = true) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const range = new Headers(init?.headers).get("Range");
      if (range === null) return new Response(BODY);
      const [first, last] = range.replace("bytes=", "").split("-");
      const part = BODY.slice(Number(first), last === "" ? undefined : Number(last) + 1);
      const answer = new Response(part, { status: 206, headers });
      answer.headers.set("Content-Length", String(part.length));
      if (showsRange) answer.headers.set("Content-Range", `bytes ${first}-${last}/${BODY.length}`);
      return answer;
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  test("takes its length and something to know the version by", async () => {
    const fetch = sending({ ETag: '"1"', "Last-Modified": DAY });
    const version = { etag: '"1"', modified: DAY };
    expect(await openLink(LINK)).toEqual({ url: LINK, size: 10, version });
    expect(fetch).toHaveBeenCalledTimes(1);

    // As another site's page sees it, where the server names no headers.
    sending({ "Last-Modified": DAY }, false);
    const seen = { etag: null, modified: DAY };
    expect(await openLink(LINK)).toEqual({ url: LINK, size: 10, version: seen });
  });

  const whole = async () => {
    const file = await openLink(LINK);
    return file instanceof File ? file.text() : file;
  };

  test("is no wherever it would not be sure, and then the file is downloaded", async () => {
    sending({});
    expect(await whole()).toBe(BODY);
    const heedless = answering(async () => new Response(BODY, { headers: { ETag: '"1"' } }));
    expect(await whole()).toBe(BODY);
    expect(heedless).toHaveBeenCalledTimes(1);
    // What a browser says of a range that the server has not allowed.
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      if (init?.headers) throw new TypeError("Failed to fetch");
      return new Response(BODY);
    });
    expect(await whole()).toBe(BODY);
  });

  test("is not asked of a link that is refused", async () => {
    status(403);
    await expect(openLink(LINK)).rejects.toThrow(/refused.*403.*expired/);
    const fetch = status(200);
    await expect(openLink("https://ana:pw@example.com/a.parquet")).rejects.toThrow(/credentials/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
