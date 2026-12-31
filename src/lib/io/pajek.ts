import type { Row } from "../../types";
import { cellToId } from "../cells";
import { extentOf } from "../numbers";
import { typeColumns } from "../parse";
import { documentFrom, type NumberedEdge, type NumberedNode } from "./numbered";
import type { ImportedGraph, Position } from "./types";
import { DIRECTION_COLUMN, onlyFirst } from "./xml";

/**
 * Pajek's .net files: a line per vertex, then a line per tie, each section
 * opened by a line that starts with an asterisk. `*Arcs` run one way and
 * `*Edges` both, and `*Arcslist` and `*Edgeslist` give a vertex followed by
 * everyone it is tied to.
 *
 * Nothing in the file declares a type, so columns are inferred from the values
 * the way a CSV's are. What follows the coordinates on a line is how Pajek
 * should draw it, in pairs of a name and a value, and NetworkX puts its own
 * attributes there too, so every pair is kept as a column.
 */

export const PAJEK_EXTENSIONS = [".net"];

export function looksLikePajek(head: string): boolean {
  return /^\s*\*(network|vertices)\b/i.test(head.replace(/^[ \t]*%.*$/gm, ""));
}

const RELATION_COLUMN = "Relation";

/** A vertex count past this is a mistake or a trap, not a network to draw. */
const VERTEX_LIMIT = 1_000_000;

/** How much of a side each vertex gets once the coordinates are scaled up. */
const SPACING = 90;

/** Parts of a project that have a value for each vertex, and so say again how many there are. */
const PER_VERTEX = ["partition", "vector", "permutation"];

interface Word {
  text: string;
  quoted: boolean;
}

/** A line's words, a quoted one keeping its spaces. */
function wordsOf(line: string): Word[] {
  return Array.from(line.matchAll(/"([^"]*)"|\S+/g), (match) => ({
    text: match[1] ?? match[0],
    quoted: match[1] !== undefined,
  }));
}

const isNumber = (word: Word | undefined): word is Word =>
  word !== undefined && !word.quoted && Number.isFinite(Number(word.text));

/** The name and value pairs a line ends with, after any single word opening them. */
function pairsOf(words: Word[], lead: string): Row {
  const row = Object.create(null) as Row;
  // A network that changes over time says when each line holds: [1-3,7].
  const rest = words.filter((word) => {
    if (word.quoted || !word.text.startsWith("[")) return true;
    row.interval = word.text;
    return false;
  });
  if (rest.length % 2 === 1) row[lead] = (rest.shift() as Word).text;
  for (let i = 0; i < rest.length; i += 2) row[rest[i].text] = rest[i + 1].text;
  return row;
}

/**
 * Pajek's coordinates run from 0 to 1 across its window, y downwards as ours
 * does, which would pile every node into one spot. They are scaled to leave
 * room for the marks. A file that puts every vertex in the same place, as
 * NetworkX does when it has no positions to write, has said nothing.
 */
function scalePositions(nodes: NumberedNode[]): void {
  const placed = nodes.map((n) => n.position).filter((p): p is Position => p !== null);
  const xs = extentOf(placed.map((p) => p.x));
  const ys = extentOf(placed.map((p) => p.y));
  if (xs === null || ys === null) return;
  const span = Math.max(xs.max - xs.min, ys.max - ys.min);
  const scale = (SPACING * Math.sqrt(placed.length)) / span;
  for (const node of nodes) {
    if (node.position === null) continue;
    node.position =
      span === 0
        ? null
        : { x: (node.position.x - xs.min) * scale, y: (node.position.y - ys.min) * scale };
  }
}

type Section = "vertices" | "arcs" | "edges" | "arcslist" | "edgeslist";

export function parsePajek(text: string, name: string): ImportedGraph {
  const nodes: NumberedNode[] = [];
  const byId = new Map<string, NumberedNode>();
  const edges: NumberedEdge[] = [];
  /** Which of the edges run one way, in step with them. */
  const oneWay: boolean[] = [];
  let section: Section | null = null;
  /** The kind of tie a section holds, by number, and the names given to any of them. */
  let relation: string | null = null;
  const relationNames = new Map<string, string>();
  /** A project file goes on to other networks; the first is the one opened. */
  let networks = 0;
  let isOver = false;
  let heading = "";

  const add = (source: string, target: string, attrs: Row, kind = relation): void => {
    if (kind !== null) attrs[RELATION_COLUMN] = relationNames.get(kind) ?? kind;
    edges.push({ source, target, attrs });
    oneWay.push(section === "arcs" || section === "arcslist");
  };

  const readVertex = (words: Word[]): void => {
    const node = byId.get(words[0].text);
    if (node === undefined) {
      throw new Error(
        `That Pajek file describes vertex ${words[0].text}, past the count it gives.`,
      );
    }
    if (words.length > 1) node.label = cellToId(words[1].text);
    let at = 2;
    const point: number[] = [];
    while (point.length < 3 && isNumber(words[at])) point.push(Number(words[at++].text));
    if (point.length >= 2) node.position = { x: point[0], y: point[1] };
    Object.assign(node.attrs, pairsOf(words.slice(at), "shape"));
  };

  const readTie = (line: Word[]): void => {
    // `2: 14 76` is a tie of the second kind, whatever its section holds.
    const prefix = /^(\d+):$/.exec(line[0].text)?.[1];
    const words = prefix === undefined ? line : line.slice(1);
    if (words.length < 2) return;
    const weighted = isNumber(words[2]);
    const attrs = pairsOf(words.slice(weighted ? 3 : 2), "note");
    add(
      words[0].text,
      words[1].text,
      weighted ? { Weight: words[2].text, ...attrs } : attrs,
      prefix,
    );
  };

  for (const line of text.split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("%")) continue;
    if (isOver && !trimmed.startsWith("*")) continue;
    const words = wordsOf(trimmed);

    if (!trimmed.startsWith("*")) {
      if (section === "vertices") readVertex(words);
      else if (section === "arcs" || section === "edges") readTie(words);
      else if (section !== null) {
        for (const word of words.slice(1)) add(words[0].text, word.text, {});
      }
      continue;
    }

    const before = heading;
    heading = words[0].text.slice(1).toLowerCase();
    if (heading === "vertices" && !PER_VERTEX.includes(before)) networks++;
    isOver ||= heading === "vertices" && nodes.length > 0;
    if (isOver) continue;
    if (heading === "matrix") {
      throw new Error("That Pajek file gives its ties as a matrix, which cannot be read yet.");
    }
    if (heading === "vertices") {
      const count = Number(words[1]?.text);
      if (!Number.isInteger(count) || count < 0 || count > VERTEX_LIMIT) {
        throw new Error("That Pajek file does not say how many vertices it has.");
      }
      // A second count makes it a two-mode network: that many of the first kind.
      const first = Number(words[2]?.text);
      const twoMode = first > 0 && first < count;
      for (let i = 1; i <= count; i++) {
        const attrs = Object.create(null) as Row;
        if (twoMode) attrs.Mode = i <= first ? "1" : "2";
        const node = { id: String(i), label: null, attrs, position: null };
        nodes.push(node);
        byId.set(node.id, node);
      }
      section = "vertices";
    } else if (["arcs", "edges", "arcslist", "edgeslist"].includes(heading)) {
      section = heading as Section;
      // `*Arcs :2 "advice"`: the second of several kinds of tie, and its name.
      relation = words[1]?.text.startsWith(":") ? words[1].text.slice(1) : null;
      if (relation !== null && words.length > 2) relationNames.set(relation, words[2].text);
    } else {
      section = null;
    }
  }
  if (nodes.length === 0) throw new Error("That Pajek file has no vertices in it.");

  scalePositions(nodes);
  // Only a file with both kinds needs telling which tie is which.
  const directed = oneWay.includes(true);
  if (directed && oneWay.includes(false)) {
    edges.forEach((edge, i) => {
      edge.attrs[DIRECTION_COLUMN] = oneWay[i] ? "directed" : "undirected";
    });
  }
  return {
    ...documentFrom({ directed, nodes, edges }, name, typeColumns),
    notice: onlyFirst(networks),
  };
}
