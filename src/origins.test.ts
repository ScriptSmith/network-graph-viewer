/**
 * Opening the page asks nobody but the page's own server for anything.
 *
 * A request to another host tells it that the app was opened, and by whom, and
 * one it does not answer leaves the page without its fonts or a large file
 * unopened.
 */
import { expect, test } from "vitest";
import page from "../index.html?raw";
import fonts from "./fonts/fonts.css?raw";
import styles from "./index.css?raw";

test("the page and its stylesheets load nothing from another host", () => {
  const loaded = page.match(/<(?:link|script)[^>]*(?:href|src)="(?!data:)[^"]*"/g) ?? [];
  expect(loaded.filter((tag) => /(?:https?:)?\/\//.test(tag))).toEqual([]);
  for (const css of [styles, fonts]) {
    const named = [...css.matchAll(/(?:url\(\s*|@import\s+)["']?([^"')\s]+)/g)].map((m) => m[1]);
    expect(named.filter((url) => /^(?:https?:)?\/\//.test(url))).toEqual([]);
  }
});

test("every font the stylesheet names is one we ship", () => {
  const shipped = Object.keys(import.meta.glob("./fonts/*.woff2", { query: "?url" }));
  const named = [...fonts.matchAll(/url\("\.\/([^"]+)"\)/g)].map((m) => `./fonts/${m[1]}`);
  expect(named.toSorted()).toEqual(shipped.toSorted());
});
