/**
 * @vitest-environment jsdom
 */
import { expect, test } from "vitest";
import { buildSvgDocument } from "./export";

const SVG_NS = "http://www.w3.org/2000/svg";

test("an SVG leaves out the characters no XML file may hold", () => {
  const svg = document.createElementNS(SVG_NS, "svg");
  const label = document.createElementNS(SVG_NS, "text");
  label.textContent = "Ada\u000bLovelace \u{1F600}";
  label.setAttribute("aria-label", "Ada\u0000");
  svg.append(label);

  const text = buildSvgDocument(svg, { x: 0, y: 0, width: 10, height: 10 }, "#fff")
    // jsdom writes the namespace twice, once for the element and once for the
    // attribute of that name. A browser writes it once.
    .replace(` xmlns="${SVG_NS}"`, "");
  const back = new DOMParser().parseFromString(text, "application/xml");
  expect(back.querySelector("parsererror")).toBeNull();
  expect(back.querySelector("text")?.textContent).toBe("AdaLovelace \u{1F600}");
  expect(back.querySelector("text")?.getAttribute("aria-label")).toBe("Ada");
});
