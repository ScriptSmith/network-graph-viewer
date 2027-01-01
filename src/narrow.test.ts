/** @vitest-environment jsdom */
import { expect, test, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { fitsBothSides, isNarrow, useShare } from "./narrow";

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

test("a cell that gets wider says when its panels stand beside the graph", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tell = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe() {
        tell = this.callback;
      }
      disconnect() {}
    },
  );
  const root = document.createElement("div").attachShadow({ mode: "open" });
  const mount = document.createElement("div");
  mount.dataset.narrow = "640";
  root.append(mount);
  const shares: string[] = [];
  const Reader = () => {
    shares.push(useShare(root));
    return null;
  };
  const at = async (clientWidth: number) => {
    Object.defineProperty(mount, "clientWidth", { value: clientWidth, configurable: true });
    await act(async () => tell());
    return shares.at(-1);
  };
  const app = createRoot(document.createElement("div"));
  await act(async () => app.render(createElement(Reader)));
  expect(await at(400)).toBe("sideways");
  expect(await at(500)).toBe("sideways");
  expect(await at(700)).toBe("beside");
  await act(async () => app.unmount());
  vi.unstubAllGlobals();
});
