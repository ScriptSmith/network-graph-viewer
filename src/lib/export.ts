import { GRAPH_FONT } from "../theme";
import type { GraphNode } from "../types";
import { serializeNode } from "./io/xml";

export interface ExportBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function contentBounds(nodes: GraphNode[], pad = 70): ExportBox {
  if (nodes.length === 0) return { x: -300, y: -300, width: 600, height: 600 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.x === undefined || n.y === undefined) continue;
    minX = Math.min(minX, n.x - n.radius);
    minY = Math.min(minY, n.y - n.radius);
    maxX = Math.max(maxX, n.x + n.radius);
    maxY = Math.max(maxY, n.y + n.radius);
  }
  if (!isFinite(minX)) return { x: -300, y: -300, width: 600, height: 600 };
  return {
    x: minX - pad,
    y: minY - pad,
    width: maxX - minX + pad * 2,
    height: maxY - minY + pad * 2,
  };
}

/**
 * Serialize the live graph SVG as a standalone document. Marks are styled
 * with attributes rather than CSS classes, so a clone plus a background
 * rect is a faithful copy. The surface is passed rather than read from the
 * theme module, since which one is in force is the canvas's to know.
 */
export function buildSvgDocument(
  svg: SVGSVGElement,
  box: ExportBox,
  /** Null for none, which leaves whatever the picture is put on showing. */
  surface: string | null,
  legend: SVGGElement | null = null,
): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(Math.round(box.width)));
  clone.setAttribute("height", String(Math.round(box.height)));
  clone.setAttribute("viewBox", `${box.x} ${box.y} ${box.width} ${box.height}`);
  clone.style.fontFamily = GRAPH_FONT;
  clone.removeAttribute("class");

  // Undo the interactive pan/zoom so the export shows the whole graph.
  const viewport = clone.querySelector("[data-viewport]");
  viewport?.removeAttribute("transform");
  // The invisible pointer-target layer has no business in a static file.
  clone.querySelector("[data-hits]")?.remove();

  if (surface !== null) {
    const background = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    background.setAttribute("x", String(box.x));
    background.setAttribute("y", String(box.y));
    background.setAttribute("width", String(box.width));
    background.setAttribute("height", String(box.height));
    background.setAttribute("fill", surface);
    clone.insertBefore(background, clone.firstChild);
  }
  if (legend !== null) clone.append(legend);

  return serializeNode(clone);
}

export function downloadSvg(svgText: string, baseName: string): void {
  const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
  triggerDownload(blob, `${baseName}.svg`);
}

/** A file already encoded, from the renderers that paint rather than clone. */
export function downloadBlob(blob: Blob, fileName: string): void {
  triggerDownload(blob, fileName);
}

function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
