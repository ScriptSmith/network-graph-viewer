import { afterEach, expect, test, vi } from "vitest";
import { plainUrl, remoteError } from "./remote";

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
  // One byte is asked for, since a server may answer with the whole file.
  expect(new Headers(fetch.mock.calls[0][1]?.headers).get("Range")).toBe("bytes=0-0");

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
  status(206);
  const said = await remoteError(
    SIGNED,
    new Error(`Failed to load '${SIGNED}': too small to be a Parquet file`),
  );
  expect(said.message).toBe(
    "Failed to load 'https://example.com/edges.parquet': too small to be a Parquet file",
  );
});
