/**
 * @vitest-environment jsdom
 */
import { expect, test } from "vitest";
import { GRAPH_THEMES, NEUTRAL } from "../theme";
import { buildSvgDocument } from "./export";
import { legendNode, placeLegend, type LegendContent } from "./legend";

const entry = (name: string, color: string) => ({ name, color, value: name });
const CONTENT: LegendContent = {
  ranking: { label: "Degree 1 to 9", colors: ["#000000", "#888888", "#ffffff"] },
  nodes: { column: "Team", entries: [entry("red", "#ff0000"), entry("blue", "#0000ff")] },
  edges: { column: "Kind", entries: [{ name: "Other", color: NEUTRAL, value: null }] },
};
const box = { x: -100, y: -50, width: 400, height: 90 };

test("a legend stands beside the graph, on a page that has room for it", () => {
  const { page, legend } = placeLegend(CONTENT, box, GRAPH_THEMES.light);
  expect(page).toMatchObject({ x: box.x, y: box.y });
  expect(legend.x).toBe(box.x + box.width);
  expect(page.width).toBeGreaterThan(box.width);
  const lowest = Math.max(...legend.marks.map((mark) => mark.y));
  expect(page.height).toBeGreaterThan(lowest);
});

test("it grows with the graph, or nobody could read it in the file", () => {
  const scaleOf = (side: number) =>
    placeLegend(CONTENT, { x: 0, y: 0, width: side, height: side }, GRAPH_THEMES.dark).legend.scale;
  expect(scaleOf(300)).toBe(1);
  expect(scaleOf(11_000)).toBe(10);
});

test("a long name is cut and doesn't set the width of the page", () => {
  const named = (name: string): LegendContent => ({
    ...CONTENT,
    ranking: null,
    nodes: { column: null, entries: [entry(name, "#ff0000")] },
  });
  const { legend } = placeLegend(named("x".repeat(500)), box, GRAPH_THEMES.dark);
  const said = legend.marks.flatMap((mark) => (mark.kind === "text" ? [mark.text] : []));
  expect(said[0]).toHaveLength(36);
  expect(said[0].endsWith("…")).toBe(true);
});

test("an SVG has the legend's words and colours in it, and no background if asked", () => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const { page, legend } = placeLegend(CONTENT, box, GRAPH_THEMES.light);
  const read = (surface: string | null) => {
    const written = buildSvgDocument(svg, page, surface, legendNode(legend)).replace(
      ' xmlns="http://www.w3.org/2000/svg"',
      "",
    );
    return new DOMParser().parseFromString(written, "application/xml");
  };
  const file = read(null);
  expect(file.querySelector("parsererror")).toBeNull();
  const words = [...file.querySelectorAll("text")].map((text) => text.textContent);
  expect(words).toEqual(["Degree 1 to 9", "Team", "red", "blue", "Kind", "Other"]);
  const dots = [...file.querySelectorAll("circle")].map((dot) => dot.getAttribute("fill"));
  expect(dots).toEqual(["#ff0000", "#0000ff"]);
  expect(file.querySelectorAll("stop")).toHaveLength(3);
  expect(file.documentElement.firstElementChild?.tagName).toBe("g");
  expect(read("#fafafa").documentElement.firstElementChild?.getAttribute("fill")).toBe("#fafafa");
});
