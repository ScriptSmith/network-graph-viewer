/** @vitest-environment jsdom */
import { expect, test } from "vitest";
import { fitsBothSides, isNarrow } from "./narrow";

test("an embed is as narrow as its mount says, in a window of any width", () => {
  const root = document.createElement("div").attachShadow({ mode: "open" });
  const mount = document.createElement("div");
  mount.dataset.narrow = "640";
  root.append(mount);
  const at = (clientWidth: number) => {
    Object.defineProperty(mount, "clientWidth", { value: clientWidth, configurable: true });
    return [isNarrow(root), fitsBothSides(root)];
  };
  expect(at(640)).toEqual([true, false]);
  expect(at(641)).toEqual([false, false]);
  expect(at(900)).toEqual([false, false]);
  expect(at(901)).toEqual([false, true]);
  // It isn't on the page yet, or is in a tab that is not the open one.
  expect(at(0)).toEqual([false, true]);
});
