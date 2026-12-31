import { expect, test } from "vitest";
import { readableCode } from "./readable";

/** The lines as text, with what stands for something else in angle brackets. */
const read = (code: string) =>
  readableCode(code).lines.map(
    ({ at, parts }) => `${at} ${parts.map((p) => (p.stands ? `<${p.text}>` : p.text)).join("")}`,
  );

test("code is shown as it is, a line for each of its lines", () => {
  const code =
    "const out = {};\n\nfor (const n of graph.nodes) {\r\n\tout[n.id] = 1;\n}\nreturn out;";
  expect(read(code)).toEqual([
    "1 const out = {};",
    "2 ",
    "3 for (const n of graph.nodes) {",
    "4 \tout[n.id] = 1;",
    "5 }",
    "6 return out;",
  ]);
  expect(readableCode(code).count).toBe(6);
  expect(read("")).toEqual(["1 "]);
});

test("a line ends wherever the engine ends one", () => {
  expect(read("// one\u2028two();\r// three\u2029four();")).toEqual([
    "1 // one<\\u2028>",
    "2 two();<\\r>",
    "3 // three<\\u2029>",
    "4 four();",
  ]);
});

test("what can't be seen, or turns the text round, is shown as an escape", () => {
  expect(read("a\u202eb\u2066c\u200bd\ufeffe\u00a0f\u0000g\u00adh\u3164i\u{e0041}j")).toEqual([
    "1 a<\\u202e>b<\\u2066>c<\\u200b>d<\\ufeff>e<\\xa0>f<\\x00>g<\\xad>h<\\u3164>i<\\u{e0041}>j",
  ]);
  // Also where it would be at home in a name.
  expect(read("\u2764\ufe0f\u3000\u{1f469}\u200d\u{1f4bb}\u0645\u200c\u0645")).toEqual([
    "1 \u2764<\\ufe0f><\\u3000>\u{1f469}<\\u200d>\u{1f4bb}\u0645<\\u200c>\u0645",
  ]);
  // Marks that would pile up over the lines around them.
  expect(read(`e${"\u0301".repeat(5)}`)).toEqual([`1 e${"\u0301".repeat(3)}<\\u0301><\\u0301>`]);
  // Letters are left alone, and so is an escape that the code itself has.
  expect(read('"né 東京 \\u202e"')).toEqual(['1 "né 東京 \\u202e"']);
});

test("a long run of blank lines or spaces is folded, and says how long it was", () => {
  const code = `one();${"\n".repeat(401)}two();${" ".repeat(3000)}three();\n\n\nfour();`;
  expect(read(code)).toEqual([
    "1 one();",
    "2 <400 blank lines>",
    "402 two();<3,000 spaces>three();",
    "403 ",
    "404 ",
    "405 four();",
  ]);
  expect(readableCode(code).count).toBe(405);
  // However the blank lines are made up.
  expect(read(`one();${"\u2028 \u00a0\t".repeat(9)}\ntwo();`).at(1)).toBe("2 <9 blank lines>");
  expect(read(`${" ".repeat(12)}six();`)).toEqual([`1 ${" ".repeat(12)}six();`]);
});
