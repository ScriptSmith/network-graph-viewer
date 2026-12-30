import { afterEach, expect, test, vi } from "vitest";
import { checkUrl, fetchFile, isJsonUrl, plainUrl, remoteError } from "./remote";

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
  expect(fetch.mock.calls).toEqual([[SIGNED]]);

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

test("a link to JSON is told by its path alone", () => {
  expect(isJsonUrl("https://example.com/a.json?format=csv")).toBe(true);
  expect(isJsonUrl("https://example.com/a.NDJSON")).toBe(true);
  expect(isJsonUrl("https://example.com/a.csv?from=b.json#c.json")).toBe(false);
  expect(isJsonUrl("not a link.json")).toBe(false);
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
