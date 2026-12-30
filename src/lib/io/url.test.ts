import { expect, test } from "vitest";
import {
  MAX_PAYLOAD_BYTES,
  dataLink,
  decodePayload,
  encodePayload,
  gistLink,
  readUrlSource,
  withoutUrlSource,
} from "./url";

const HOME = "https://example.com/network-graph-viewer/";

test("a payload survives the trip through a link", async () => {
  const text = JSON.stringify({ format: "network-graph-viewer", rows: [["a", "b"]] });
  const payload = await encodePayload(text);
  expect(await decodePayload(payload)).toBe(text);
});

test("repetitive data comes out of the packer much smaller than it went in", async () => {
  const text = "Source,Target\n" + Array.from({ length: 400 }, (_, i) => `a${i},b`).join("\n");
  const payload = await encodePayload(text);
  expect(payload.length).toBeLessThan(text.length / 2);
  expect(await decodePayload(payload)).toBe(text);
});

test("text that is not ASCII comes back the way it went in", async () => {
  const text = "Zoë,Ólafur\nसंगीत,北京\n";
  expect(await decodePayload(await encodePayload(text))).toBe(text);
});

test("a damaged link is refused rather than half-read", async () => {
  await expect(decodePayload("z!!!!not base64!!!!")).rejects.toThrow(/damaged/);
  await expect(decodePayload("zAAAAAAAA")).rejects.toThrow(/damaged/);
  await expect(decodePayload("what is this")).rejects.toThrow(/this app wrote/);
});

test("a link carries its payload in the fragment, never the query", async () => {
  const link = dataLink(await encodePayload("a,b\n1,2"), `${HOME}?gist=abc`);
  expect(new URL(link).search).toBe("");
  expect(new URL(link).hash.startsWith("#data=")).toBe(true);
});

test("a carried graph is read from the fragment and nowhere else", async () => {
  expect(readUrlSource(`${HOME}#data=zabc`)).toEqual({ kind: "data", payload: "zabc" });
  // Not from the query. The fragment is the one part of a URL the browser
  // keeps out of the request, and that is the whole privacy claim; honouring
  // `?data=` would put the graph in the server's log on the way to opening it.
  expect(readUrlSource(`${HOME}?data=zabc`)).toBeNull();
  expect(readUrlSource(HOME)).toBeNull();
  expect(readUrlSource("not a url")).toBeNull();
});

test("a gist reference is read from either, naming something already published", async () => {
  expect(readUrlSource(`${HOME}?gist=deadbeef`)).toEqual({ kind: "gist", reference: "deadbeef" });
  expect(readUrlSource(`${HOME}#gist=deadbeef`)).toEqual({ kind: "gist", reference: "deadbeef" });
  // Data beats a gist: it needs no network and is already in hand.
  expect(readUrlSource(`${HOME}?gist=deadbeef#data=zabc`)).toEqual({
    kind: "data",
    payload: "zabc",
  });
});

test("a round trip through a link finds its way back to the source", async () => {
  const payload = await encodePayload("Source,Target\nAlex,Priya");
  const source = readUrlSource(dataLink(payload, HOME));
  expect(source?.kind).toBe("data");
  expect(await decodePayload(source?.kind === "data" ? source.payload : "")).toContain("Alex");
});

test("a new link replaces whatever graph the address held, wherever it was", () => {
  const crowded = `${HOME}?gist=old&data=zold#gist=old&data=zold`;
  expect(gistLink("deadbeef", crowded)).toBe(`${HOME}?gist=deadbeef`);
  expect(dataLink("zabc", crowded)).toBe(`${HOME}#data=zabc`);
});

test("a gist link can name one of the files, and reads back whole", () => {
  const link = gistLink("deadbeef#file-edges-csv", `${HOME}?kiosk=display`);
  // Escaped, or the browser would take the file for the page's own fragment.
  expect(link).toBe(`${HOME}?kiosk=display&gist=deadbeef%23file-edges-csv`);
  expect(readUrlSource(link)).toEqual({ kind: "gist", reference: "deadbeef#file-edges-csv" });
});

test("a new link keeps the rest of the address, or a reload would lose the kiosk", () => {
  expect(gistLink("deadbeef", `${HOME}?kiosk=display&gist=old&theme=dark`)).toBe(
    `${HOME}?kiosk=display&theme=dark&gist=deadbeef`,
  );
  expect(dataLink("zabc", `${HOME}?kiosk=display&gist=old`)).toBe(
    `${HOME}?kiosk=display#data=zabc`,
  );
  // The mode may sit in the fragment too, beside the graph.
  expect(gistLink("deadbeef", `${HOME}#kiosk=panels&data=zold`)).toBe(
    `${HOME}?gist=deadbeef#kiosk=panels`,
  );
  expect(dataLink("zabc", `${HOME}#kiosk=panels&data=zold`)).toBe(`${HOME}#kiosk=panels&data=zabc`);
});

test("dropping the source leaves the rest of the address alone", () => {
  expect(withoutUrlSource(`${HOME}?gist=abc`)).toBe(HOME);
  expect(withoutUrlSource(`${HOME}#data=zabc`)).toBe(HOME);
  expect(withoutUrlSource(`${HOME}?keep=1&gist=abc`)).toBe(`${HOME}?keep=1`);
  expect(withoutUrlSource(`${HOME}#data=zabc&keep=1`)).toBe(`${HOME}#keep=1`);
});

test("a link that unpacks to more than the app will open is refused", async () => {
  // Deflate turns a long run of one byte into almost nothing, which is exactly
  // the shape of a link built to be opened rather than read.
  const huge = "a".repeat(MAX_PAYLOAD_BYTES + 1024);
  const payload = await encodePayload(huge);
  expect(payload.length).toBeLessThan(200_000);
  await expect(decodePayload(payload)).rejects.toThrow(/more data than this app will open/);
});
