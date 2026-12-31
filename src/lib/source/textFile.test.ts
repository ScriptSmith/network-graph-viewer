import { expect, test } from "vitest";
import { asUtf8, encodingOf, openingOf } from "./textFile";

const stream = (...parts: BlobPart[]) => new Blob(parts).stream();
const latin = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

test("a long file opens with whole lines, and a short one with all of it", async () => {
  // Two bytes to a character, so the cut would fall inside one.
  const line = `${"é".repeat(50)},b\n`;
  const opening = await openingOf(stream("x", line.repeat(4000)));
  expect(opening?.encoding).toBeNull();
  expect(opening?.text.endsWith(",b\n")).toBe(true);
  expect(opening?.text).not.toContain("\ufffd");
  expect((await openingOf(stream("a,b\nc,d")))?.text).toBe("a,b\nc,d");
});

test("what is not text says so", async () => {
  expect(await openingOf(stream(new Uint8Array([80, 75, 3, 4, 0, 0, 0, 1])))).toBeNull();
});

test("text in another encoding is told apart from damage, and rewritten", async () => {
  expect(await encodingOf(stream(latin("a,Zo\xeb\n")))).toBe("windows-1252");
  expect(await encodingOf(stream("é,ö,ü\n", new Uint8Array([0xff])))).toBe("utf-8");
  const rewritten = await asUtf8(stream(latin("\x93Zo\xeb\x94,\x80")), "windows-1252");
  expect(await rewritten.text()).toBe("“Zoë”,€");
});
