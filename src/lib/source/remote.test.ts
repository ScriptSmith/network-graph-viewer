import { afterEach, describe, expect, test, vi } from "vitest";
import { probeFile } from "./index";
import { STALLED } from "./parts";
import { checkUrl, fetchFile, openLink, plainUrl, remoteError } from "./remote";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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
  expect(checkUrl(link)).toMatch(/user name or password/);
  await expect(fetchFile(link)).rejects.toThrow(/user name or password/);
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
    await expect(openLink("https://ana:pw@example.com/a.parquet")).rejects.toThrow(
      /user name or password/,
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("a server that goes quiet", () => {
  const LINK = "https://example.com/edges.parquet";
  const PARTS = { url: LINK, size: 1000, version: { etag: '"1"', modified: null } };
  const PARTIAL = { status: 206, headers: { ETag: '"1"' } };

  /** Never answers, as a browser's fetch does it: until the request is ended. */
  const silence = (_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    });
  /** Sends the first bytes and no more. */
  const halfway = (init?: ResponseInit, ended: (why: unknown) => void = () => {}) =>
    new Response(
      new ReadableStream({
        start: (stream) => stream.enqueue(new Uint8Array(4)),
        cancel: ended,
      }),
      init,
    );

  /** Every request that opening a link makes, with the server gone quiet at that one. */
  const REQUESTS: [name: string, ask: (signal?: AbortSignal) => Promise<unknown>, typeof fetch][] =
    [
      ["the file", (signal) => fetchFile(LINK, signal), silence],
      ["the rest of the file", (signal) => fetchFile(LINK, signal), async () => halfway()],
      ["whether it sends parts", (signal) => openLink(LINK, signal), silence],
      [
        "the rest of a file it sends whole",
        (signal) => openLink(LINK, signal),
        async () => halfway(),
      ],
      [
        "how long the file is",
        (signal) => openLink(LINK, signal),
        async (url, init) => {
          const isFirst = new Headers(init?.headers).get("Range") === "bytes=0-0";
          return isFirst ? new Response("0", PARTIAL) : silence(url, init);
        },
      ],
      ["the first look", (signal) => probeFile(PARTS, signal), silence],
      [
        "the rest of the first look",
        (signal) => probeFile(PARTS, signal),
        async () => halfway(PARTIAL),
      ],
    ];

  /** What a request comes to, or that it is still going. */
  const outcome = (asked: Promise<unknown>) => {
    let said = "waiting";
    asked.then(
      () => (said = "done"),
      (e: Error) => (said = e.message),
    );
    return () => said;
  };

  test.each(REQUESTS)("is given up after half a minute: %s", async (_name, ask, answer) => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", answer);
    const said = outcome(ask());
    await vi.advanceTimersByTimeAsync(29_000);
    expect(said()).toBe("waiting");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(said()).toMatch(/^The server stopped answering/);
  });

  test.each(REQUESTS)("is let go of at once when asked to be: %s", async (_name, ask, answer) => {
    vi.useFakeTimers();
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return answer(url, init);
    });
    const end = new AbortController();
    const said = outcome(ask(end.signal));
    await vi.advanceTimersByTimeAsync(1_000);
    end.abort(new Error("Never mind."));
    await vi.advanceTimersByTimeAsync(0);
    expect(said()).toBe("Never mind.");
    expect(signals.at(-1)?.aborted).toBe(true);
    // And nothing is asked for after that.
    const asked = signals.length;
    await expect(ask(end.signal)).rejects.toThrow("Never mind.");
    expect(signals).toHaveLength(asked);
  });

  test("may take as long as it likes while something comes", async () => {
    vi.useFakeTimers();
    let sent = 0;
    const slow = new ReadableStream({
      pull: async (stream) => {
        await new Promise((done) => setTimeout(done, 20_000));
        if (sent++ < 30) stream.enqueue(new TextEncoder().encode("a"));
        else stream.close();
      },
    });
    answering(async () => new Response(slow));
    const file = fetchFile("https://example.com/slow.json");
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(await (await file).text()).toBe("a".repeat(30));
  });
});
