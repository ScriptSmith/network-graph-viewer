/**
 * @vitest-environment jsdom
 *
 * One graph under each of the three painters, which are all meant to give the
 * same answers. jsdom draws nothing, so the painter's strokes and what cosmos
 * is told are written down here instead.
 */
import { afterEach, beforeAll, beforeEach, expect, test, vi, onTestFinished } from "vitest";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildDoc } from "../lib/doc";
import { applyStyle, buildBaseGraph } from "../lib/graph";
import type { RendererId } from "./types";
import { GRAPH_THEMES } from "../theme";
import { DEFAULT_STYLE } from "../types";
import { GraphCanvas, type GraphCanvasHandle } from "../components/GraphCanvas";

const cosmos = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  zoom: 1,
  linkColors: new Float32Array() as Float32Array,
}));

vi.mock("@cosmos.gl/graph", () => ({
  Graph: class {
    ready = Promise.resolve();
    constructor(_host: HTMLElement, config: object) {
      cosmos.config = { ...config };
      return new Proxy(this, {
        get: (target, name) => {
          if (name === "ready") return target.ready;
          if (name === "then") return undefined;
          if (name === "getZoomLevel") return () => cosmos.zoom;
          if (name === "setLinkColors") {
            return (colors: Float32Array) => void (cosmos.linkColors = colors);
          }
          if (name === "getPointPositions") return () => [];
          if (name === "spaceToScreenPosition") return () => [0, 0];
          if (name === "setConfigPartial") {
            return (config: object) => Object.assign(cosmos.config, config);
          }
          return () => {};
        },
      });
    }
  },
}));

/** Every fill and stroke of the last frame, with the ink it was given. */
interface Mark {
  kind: "fill" | "stroke";
  ink: string;
  /** Links are paths of their own; a node is an arc drawn on the surface. */
  path: boolean;
  radius: number;
}
let frame: Mark[] = [];
/** Shapes closed by hand in the paths the links of a frame share. */
let closed = 0;

function surface() {
  let radius = 0;
  const pen = {
    fillStyle: "",
    strokeStyle: "",
    clearRect: () => (frame = []),
    fillRect: () => (frame = []),
    arc: (_x: number, _y: number, r: number) => (radius = r),
    fill: (path?: unknown) =>
      frame.push({ kind: "fill", ink: pen.fillStyle, path: path !== undefined, radius }),
    stroke: (path?: unknown) =>
      frame.push({ kind: "stroke", ink: pen.strokeStyle, path: path !== undefined, radius }),
  };
  return new Proxy(pen, {
    get: (target, name) => (name in target ? target[name as keyof typeof target] : () => {}),
  });
}

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "Path2D",
    class {
      moveTo() {}
      lineTo() {}
      quadraticCurveTo() {}
      closePath() {
        closed++;
      }
    },
  );
  const pen = surface();
  HTMLCanvasElement.prototype.getContext = (() => pen) as never;
  HTMLCanvasElement.prototype.toBlob = (done: BlobCallback) => done(new Blob(["png"]));
  const svg = SVGSVGElement.prototype as unknown as Record<string, unknown>;
  svg.width ??= { baseVal: { value: 0 } };
  svg.height ??= { baseVal: { value: 0 } };
});

const table = {
  name: "Edges",
  columns: [
    { name: "From", type: "text" as const },
    { name: "To", type: "text" as const },
    { name: "Ink", type: "text" as const },
  ],
  rows: [
    { From: "a", To: "b", Ink: null },
    { From: "b", To: "c", Ink: "#112233" },
    { From: "b", To: "d", Ink: null },
  ],
};
const doc = buildDoc("small", table);
const style = { ...DEFAULT_STYLE, edgeColor: "cell:Ink" as const, arrows: true };
const base = buildBaseGraph(doc);
const graph = applyStyle(base, doc, style);
const theme = GRAPH_THEMES.dark;

let host: HTMLElement;
let root: Root;
const canvas = createRef<GraphCanvasHandle>();

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const show = (
  renderer: RendererId,
  props: Partial<React.ComponentProps<typeof GraphCanvas>> = {},
): Promise<void> =>
  act(async () => {
    root.render(
      <GraphCanvas
        ref={canvas}
        base={base}
        graph={graph}
        renderer={renderer}
        layout="circle"
        layoutParams={{}}
        preventOverlap={false}
        labelMode="none"
        style={style}
        colors={new Map()}
        edgeColors={new Map()}
        theme={theme}
        selection={null}
        onSelect={() => {}}
        reducedMotion
        {...props}
      />,
    );
    // The library behind WebGL arrives after the scene does.
    await new Promise((done) => setTimeout(done, 20));
  });

const raster = () => host.querySelector(".graph-raster") as HTMLElement;

test.each(["canvas", "webgl"] as const)(
  "the keyboard is given back when it leaves the graph under %s",
  async (renderer) => {
    await show(renderer);
    const ringed = () =>
      renderer === "webgl"
        ? cosmos.config.focusedPointIndex !== undefined
        : frame.some((m) => m.kind === "stroke" && m.ink === theme.selectRing);
    const idle = () => {
      expect(raster().hasAttribute("data-nodes")).toBe(false);
      expect(raster().getAttribute("aria-label")).toBe("Network graph");
      expect(ringed()).toBe(false);
    };
    const press = (key: string) =>
      act(async () => raster().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
    idle();

    await act(async () => raster().focus());
    await press("ArrowRight");
    expect(raster().hasAttribute("data-nodes")).toBe(true);
    expect(ringed()).toBe(true);
    const at = raster().getAttribute("aria-label");
    expect(at).not.toBe("Network graph");

    await act(async () => raster().blur());
    idle();

    // Coming back finds the same node, the way a tab stop would.
    await act(async () => raster().focus());
    await press("ArrowRight");
    await press("ArrowLeft");
    expect(raster().getAttribute("aria-label")).toBe(at);

    // A press of the pointer takes it off a node just as well, although the
    // surface is still what has the focus.
    await act(async () => raster().dispatchEvent(new Event("pointerdown", { bubbles: true })));
    idle();

    // And a node that is taken off the stage takes nothing with it.
    await press("ArrowRight");
    expect(raster().getAttribute("aria-label")).toBe(at);
    const rest = buildBaseGraph(buildDoc("rest", { ...table, rows: [{ From: "x", To: "y" }] }));
    await show(renderer, { base: rest, graph: applyStyle(rest, doc, style) });
    idle();
  },
);

test.each(["canvas", "webgl"] as const)(
  "changing to %s does not take the keyboard",
  async (renderer) => {
    await show("svg");
    const mark = host.querySelector("circle[tabindex]") as SVGCircleElement;
    await act(async () => mark.focus());
    await show(renderer);
    expect(document.activeElement).not.toBe(raster());
    expect(raster().hasAttribute("data-nodes")).toBe(false);
  },
);

test("while a tap each selects several, the last one is named under WebGL alone", async () => {
  const name = () => {
    const card = host.querySelector<HTMLElement>(".graph-tooltip")!;
    return card.style.display === "block"
      ? card.querySelector("strong, b, div")!.textContent
      : null;
  };
  /** A finger on a node, and off it: cosmos has the hover end before the click. */
  const tap = (index: number | undefined) =>
    act(async () => {
      const on = cosmos.config as Record<string, (...args: unknown[]) => void>;
      const event = new MouseEvent("click");
      if (index !== undefined) {
        on.onPointMouseOver(index, [0, 0], event);
        on.onPointMouseOut(event);
      }
      on.onClick(index, [0, 0], event);
    });
  await show("webgl", { selectSeveral: true });
  await tap(1);
  expect(name()).toContain("b");
  await tap(undefined);
  expect(name()).toBeNull();
  await tap(2);
  expect(name()).toContain("c");
  // It is still the only name there when a filter is undone, if the node is there.
  const change = (rows: typeof table.rows) => {
    const other = buildBaseGraph(buildDoc("other", { ...table, rows }));
    const props = { base: other, graph: applyStyle(other, doc, style) };
    return show("webgl", { ...props, selectSeveral: true });
  };
  await change(table.rows.slice(0, 2));
  expect(name()).toContain("c");
  await change(table.rows.slice(0, 1));
  expect(name()).toBeNull();
  await show("webgl", { selectSeveral: true });
  await tap(2);
  await show("webgl", { selectSeveral: false });
  expect(name()).toBeNull();
  // The panel opens for it, and says more than the card.
  await tap(1);
  expect(name()).toBeNull();

  await show("svg", { selectSeveral: true });
  await act(async () => {
    host
      .querySelector("[data-nodes] circle")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(name()).toBeNull();
});

test("an arrowhead is the same colour whoever draws it, on screen and in a file", async () => {
  const lit = { kind: "edge", source: "b", target: "d" } as const;
  await show("svg", { selection: lit });
  const heads = [...host.querySelectorAll("[data-links] path")].map((path) => {
    const id = /#(.+)\)/.exec(path.getAttribute("marker-end") ?? "")?.[1];
    return host.querySelector(`marker#${id} path`)?.getAttribute("fill");
  });
  expect(heads.sort()).toEqual([theme.arrowDim, "#112233", theme.edgeLit].sort());

  const drawn = () => frame.filter((m) => m.kind === "fill" && m.path).map((m) => m.ink);
  await canvas.current?.exportPng();
  expect(drawn().sort()).toEqual(heads);
  await show("canvas", { selection: lit });
  expect(drawn().sort()).toEqual(heads);
});

test("an undirected graph has no arrowheads, whatever the style says", async () => {
  const plain = { ...doc, undirected: true as const };
  const undirected = buildBaseGraph(plain);
  const props = { base: undirected, graph: applyStyle(undirected, plain, style) };
  await show("svg", props);
  expect(host.querySelectorAll("[data-links] path")).toHaveLength(3);
  expect(host.querySelector("[marker-end]")).toBeNull();
  await show("canvas", props);
  expect(frame.filter((m) => m.kind === "stroke" && m.path).length).toBeGreaterThan(0);
  expect(frame.filter((m) => m.kind === "fill" && m.path)).toEqual([]);
});

test("the arrowheads are left for the fill to close", async () => {
  // Chrome goes over all of a path again for each shape closed in it, which
  // came to seconds a frame with the arrows of some thousands of edges.
  closed = 0;
  await show("canvas");
  expect(frame.some((mark) => mark.path && mark.kind === "fill")).toBe(true);
  expect(closed).toBe(0);
});

test("WebGL's edges get fainter as the view goes out, but not one that is picked", async () => {
  onTestFinished(() => void (cosmos.zoom = 1));
  const opacities = () => [...cosmos.linkColors].filter((_, i) => i % 4 === 3);
  await show("webgl");
  const near = opacities();
  cosmos.zoom = 0.1;
  await show("canvas");
  await show("webgl", { selection: { kind: "edge", source: "b", target: "d" } });
  const far = opacities();
  expect(near.every((opacity) => opacity > 0.8)).toBe(true);
  expect(far.filter((opacity) => opacity === 1)).toHaveLength(1);
  expect(far.filter((opacity) => opacity < 0.1)).toHaveLength(far.length - 1);
});

test("WebGL rings the selected node and a lit route, as the others do", async () => {
  const ids = graph.nodes.map((n) => n.id);
  const ringed = () =>
    ((cosmos.config.outlinedPointIndices ?? []) as number[]).map((i) => ids[i]).sort();
  await show("webgl");
  expect(ringed()).toEqual([]);
  await show("webgl", { selection: { kind: "node", id: "c" } });
  expect(ringed()).toEqual(["c"]);
  expect(cosmos.config.outlinedPointRingColor).toBe(theme.selectRing);
  await show("webgl", {
    highlightPath: { nodes: new Set(["a", "b"]), links: new Set() },
  });
  expect(ringed()).toEqual(["a", "b"]);
});
