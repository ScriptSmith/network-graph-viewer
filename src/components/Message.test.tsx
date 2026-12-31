import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Message, TheirName } from "./Message";

const shown = (text: string) => renderToStaticMarkup(<Message text={text} />);

test("a message of the app's own is shown as it is", () => {
  expect(shown('Wrote "Degree" over 3 rows.')).toBe(
    "Wrote <bdi>&quot;Degree&quot;</bdi> over 3 rows.",
  );
  // French and Swedish write these spaces in a number.
  const said = "1\u202f234 of 5\u00a0678 rows.\nThe rest was left out.";
  expect(shown(said)).toBe(said);
});

test("a name in a message can't hide what is in it, nor move the words around it", () => {
  expect(shown('"a\nb\u200bc\u202ed" and "\u05d0\u05d1" are gone. It threw \u2066this.')).toBe(
    "<bdi>&quot;a<mark>\\n</mark>b<mark>\\u200b</mark>c<mark>\\u202e</mark>d&quot;</bdi> and " +
      "<bdi>&quot;\u05d0\u05d1&quot;</bdi> are gone. It threw <mark>\\u2066</mark>this.",
  );
  // One that has a quote in it, and markup, is still only text.
  expect(shown('"5" <b>pipe</b>" is gone.')).toBe(
    "<bdi>&quot;5&quot;</bdi> &lt;b&gt;pipe&lt;/b&gt;&quot; is gone.",
  );
});

test("a name is left alone where what can't be seen belongs in it", () => {
  const names = [
    "\u2764\ufe0f \u540d\u524d\u3000x.csv",
    "100\u00a0km",
    // A woman at a computer, a rainbow flag, the flag of Scotland and a keycap.
    "\u{1f469}\u{1f3fd}\u200d\u{1f4bb}",
    "\u{1f3f3}\ufe0f\u200d\u{1f308}",
    "\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}",
    "1\ufe0f\u20e3",
    // Katsuragi, with the form of its first character that the city uses.
    "\u845b\u{e0100}\u57ce",
    // Persian and Hindi, where a joiner decides on the form of a letter.
    "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645",
    "\u0915\u094d\u200d\u0937",
    "\u1828\u180b\u1820",
  ];
  for (const name of names) {
    expect(shown(`"${name}" is gone.`)).toBe(`<bdi>&quot;${name}&quot;</bdi> is gone.`);
    expect(shown(`It is ${name}.`)).toBe(`It is ${name}.`);
  }
});

test("the same is marked where it does nothing but hide", () => {
  const marked = (name: string) => {
    const [, inside] = /&quot;(.*)&quot;/.exec(shown(`"${name}" is gone.`)) ?? [];
    return [...inside.matchAll(/<mark>(.*?)<\/mark>/g)].map(([, mark]) => mark);
  };
  expect(marked("De\u200dgr\u200cee")).toEqual(["\\u200d", "\\u200c"]);
  expect(marked("Degree\ufe0f")).toEqual(["\\ufe0f"]);
  expect(marked("Top 1\ufe0f")).toEqual(["\\ufe0f"]);
  expect(marked("\u2764\ufe0f\ufe0f")).toEqual(["\\ufe0f"]);
  expect(marked("\u{1f469}\u200d")).toEqual(["\\u200d"]);
  expect(marked("\u0645\u200c\u200c\u0645\u200c")).toHaveLength(3);
  expect(marked("\u{1f3f4}\u{e0068}\u{e0069}\u{e007f}")).toHaveLength(3);
  expect(marked("x\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}")).toHaveLength(6);
  expect(marked("\u05d0\u200f\u05d1\u061c")).toEqual(["\\u200f", "\\u061c"]);
  // Far enough apart, two halves of a name are two names.
  expect(marked(`a${"\u3000".repeat(41)}b`)).toEqual(["41 spaces"]);
});

test("a space with nothing beside it is marked in a name that has no quotes", () => {
  const name = renderToStaticMarkup(<TheirName name={"\u3000"} />);
  expect(name).toBe("<bdi><mark>\\u3000</mark></bdi>");
});
