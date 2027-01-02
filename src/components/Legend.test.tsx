/**
 * @vitest-environment jsdom
 *
 * The legend and the toolbar are dragged between the same four corners, and
 * neither may end up on top of the other.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildDoc } from "../lib/doc";
import { applyStyle, buildBaseGraph } from "../lib/graph";
import { DEFAULT_STYLE, type Corner } from "../types";
import { DEFAULT_COLORS } from "../theme";
import { Legend } from "./Legend";

const doc = buildDoc("small", {
  name: "Edges",
  columns: [
    { name: "From", type: "text" },
    { name: "To", type: "text" },
  ],
  rows: [{ From: "a", To: "b" }],
});
const graph = applyStyle(buildBaseGraph(doc), doc, DEFAULT_STYLE);

let root: Root;
let stage: HTMLElement;
let told: (() => void)[] = [];
const WIDTHS: Record<string, number> = { toolbar: 384, legend: 130 };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        told.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return WIDTHS[this.classList[0]] ?? 0;
    },
  );
  stage = document.createElement("div");
  document.body.append(stage);
  root = createRoot(stage);
});

afterEach(() => {
  act(() => root.unmount());
  stage.remove();
  told = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Whether the legend steps aside in a stage of some width. */
function stepsAside(width: number, corner: Corner, toolbar: Corner | null): boolean {
  Object.defineProperty(stage, "clientWidth", { value: width, configurable: true });
  act(() =>
    root.render(
      <>
        {toolbar && <div className="toolbar" />}
        <Legend
          doc={doc}
          graph={graph}
          style={DEFAULT_STYLE}
          unsettled={[]}
          palette={DEFAULT_COLORS}
          colors={new Map()}
          edgeColors={new Map()}
          chain={[]}
          corner={corner}
          toolbarCorner={toolbar}
          onCornerChange={() => {}}
          onToggleValueFilter={() => {}}
          onHide={() => {}}
        />
      </>,
    ),
  );
  act(() => told.forEach((tell) => tell()));
  return stage.querySelector(".legend")!.classList.contains("stacked");
}

test("it makes way for a toolbar that leaves no room beside it", () => {
  expect(stepsAside(412, "bottom-left", "bottom-right")).toBe(true);
  expect(stepsAside(412, "bottom-left", "top-right")).toBe(false);
  expect(stepsAside(412, "bottom-left", null)).toBe(false);
  expect(stepsAside(1200, "bottom-left", "bottom-right")).toBe(false);
  expect(stepsAside(1200, "bottom-left", "bottom-left")).toBe(true);
});
