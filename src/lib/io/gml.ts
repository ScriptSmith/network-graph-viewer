import type { CellValue, Column, Row } from "../../types";
import { cellToId } from "../cells";
import { inferColumnRole } from "../parse";
import { documentFrom, type NumberedEdge, type NumberedNode } from "./numbered";
import type { ImportedGraph, Position } from "./types";
import { onlyFirst } from "./xml";

/**
 * GML, the format most of the published example networks come in: nested lists
 * of keys and values, where a value is a number, a quoted string or another
 * list. It states its types that way, so like JSON's they are taken as given,
 * and a quoted "00042" stays text.
 *
 * Two tables cannot hold a list inside a node, so a nested key becomes a column
 * named with its path, `graphics.fill`, the way Gephi reads it. A key given more
 * than once, which is how NetworkX writes a list, becomes its own JSON text.
 */

export const GML_EXTENSIONS = [".gml"];

/** The graph's opening, past the comments and the lines saying who wrote it. */
const GML_HEADER = /^\s*(?:(?:creator|version|comment|label|directed)\b[^\n]*\n\s*)*graph\s*\[/i;

export function looksLikeGml(head: string): boolean {
  return GML_HEADER.test(head.replace(/^[ \t]*#.*$/gm, ""));
}

/** The lists yEd keeps an edge's bends and a label's box in, which are not data. */
const DRAWING = /^(LabelGraphics|Line|edgeAnchor)$/i;

/** What NetworkX puts first in a list of one, so that it is read back as a list. */
const LIST_MARK = "_networkx_list_start";

type GmlValue = CellValue | GmlList;
type GmlList = [key: string, value: GmlValue][];

const isList = (value: GmlValue): value is GmlList => Array.isArray(value);

const entities = new Map<string, string>();

/** `&eacute;` and its kin, which the platform's own HTML parser knows by heart. */
function namedEntity(entity: string): string {
  let text = entities.get(entity);
  if (text === undefined) {
    text = new DOMParser().parseFromString(entity, "text/html").body.textContent ?? entity;
    entities.set(entity, text);
  }
  return text;
}

function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:#(\d+)|#x([\da-f]+)|[a-z][a-z\d]*);/gi, (whole, decimal, hex) => {
    if (decimal === undefined && hex === undefined) return namedEntity(whole);
    const code = decimal === undefined ? parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const INTEGER = /^[+-]?\d+$/;
const REAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** An unquoted value. A whole number too long for a double keeps its digits as text. */
function bareValue(word: string): CellValue {
  if (INTEGER.test(word)) {
    const value = Number(word);
    return Number.isSafeInteger(value) ? value : word;
  }
  if (REAL.test(word)) return Number(word);
  // No cell holds an infinity, any more than a JSON file does.
  return /^[+-]?(inf|nan)$/i.test(word) ? null : word;
}

function readGml(text: string): GmlList {
  const token = /\s+|#[^\n]*|"([^"]*)"|[[\]]|[^\s[\]"]+/y;
  let at = 0;

  /** The next token that is not space or a comment, or null at the end. */
  const take = (): RegExpExecArray | null => {
    while (at < text.length) {
      token.lastIndex = at;
      const match = token.exec(text);
      if (match === null) throw new Error("That GML file has a quoted value that is never closed.");
      at = token.lastIndex;
      if (match[0][0] !== "#" && match[0].trim() !== "") return match;
    }
    return null;
  };

  const list = (nested: boolean): GmlList => {
    const entries: GmlList = [];
    for (;;) {
      const key = take();
      if (key === null) {
        if (nested) throw new Error('That GML file has a "[" that is never closed.');
        return entries;
      }
      if (key[0] === "]") {
        if (!nested) throw new Error('That GML file has a "]" with nothing to close.');
        return entries;
      }
      if (key[0] === "[" || key[1] !== undefined) {
        throw new Error(`That GML file has ${key[0]} where the name of a value should be.`);
      }
      const value = take();
      if (value === null || value[0] === "]") {
        throw new Error(`That GML file gives "${key[0]}" no value.`);
      }
      if (value[0] === "[") entries.push([key[0], list(true)]);
      else if (value[1] !== undefined) entries.push([key[0], decodeEntities(value[1])]);
      else entries.push([key[0], bareValue(value[0])]);
    }
  };
  return list(false);
}

/**
 * How a list spells one of the format's own keys. Some programs write them with
 * capitals, but where the key is there as it should be, one that differs in its
 * case is an attribute: networkx writes `Source` beside `source`.
 */
function spellingOf(list: GmlList, key: string): string {
  let spelling = key;
  for (const [name, value] of list) {
    if (isList(value)) continue;
    if (name === key) return key;
    if (name.toLowerCase() === key) spelling = name;
  }
  return spelling;
}

/** The last value given for a key, which is how a key meant once is read. */
function scalar(list: GmlList, key: string): CellValue {
  const spelling = spellingOf(list, key);
  let found: CellValue = null;
  for (const [name, value] of list) {
    if (name === spelling && !isList(value)) found = value;
  }
  return found;
}

/** A node's number, or its name, as the text it is matched by. */
const idOf = (list: GmlList, key: string): string | null => cellToId(scalar(list, key));

/** Everything a list holds but the keys already read, nested ones by their path. */
function attributes(list: GmlList, skip: Set<string>): Row {
  const values = new Map<string, CellValue[]>();
  const collect = (entries: GmlList, prefix: string): void => {
    for (const [name, value] of entries) {
      const path = prefix + name;
      if (skip.has(path)) continue;
      if (isList(value)) {
        if (DRAWING.test(name)) continue;
        collect(value, `${path}.`);
        continue;
      }
      const seen = values.get(path);
      if (seen === undefined) values.set(path, [value]);
      else seen.push(value);
    }
  };
  collect(list, "");

  const row = Object.create(null) as Row;
  for (const [path, all] of values) {
    if (all[0] === LIST_MARK) row[path] = JSON.stringify(all.slice(1));
    else row[path] = all.length === 1 ? all[0] : JSON.stringify(all);
  }
  return row;
}

/** Types as the file states them: a column is numbers when every value in it is one. */
function declaredColumns(rows: Row[], names: string[]): Column[] {
  return names.map((name) => {
    let filled = 0;
    let numbers = 0;
    for (const row of rows) {
      const value = row[name];
      if (value === null) continue;
      filled++;
      if (typeof value === "number") numbers++;
    }
    const type = filled > 0 && numbers === filled ? "number" : "text";
    const role = inferColumnRole(rows, name, type);
    return role === undefined ? { name, type } : { name, type, role };
  });
}

export function parseGml(text: string, name: string): ImportedGraph {
  const file = readGml(text);
  const listsIn = (list: GmlList, key: string): GmlList[] =>
    list.flatMap(([k, value]) => (k.toLowerCase() === key && isList(value) ? [value] : []));
  const graphs = listsIn(file, "graph");
  const graph = graphs[0];
  if (graph === undefined) throw new Error("That GML file has no graph in it.");

  // Programs disagree about which way GML's y axis points. Gephi and NetworkX
  // draw it upwards, so it is flipped to ours, but yEd writes the screen's own
  // coordinates, which point down already, and signs its files.
  const creator = scalar(file, "creator") ?? scalar(graph, "creator");
  const up = !/yfiles/i.test(String(creator));

  const graphicsOf = (list: GmlList) => list.find(([key]) => key.toLowerCase() === "graphics");
  const positionOf = (graphics: GmlValue | undefined): Position | null => {
    if (graphics === undefined || !isList(graphics)) return null;
    const x = scalar(graphics, "x");
    const y = scalar(graphics, "y");
    // Adding zero keeps a node on the axis from landing at minus zero.
    return typeof x === "number" && typeof y === "number" ? { x, y: up ? 0 - y : y } : null;
  };

  // igraph calls the label a name. A file with both means them both.
  const rawNodes = listsIn(graph, "node");
  const labelKey = rawNodes.some((node) => scalar(node, "label") !== null) ? "label" : "name";

  const nodes: NumberedNode[] = [];
  for (const node of rawNodes) {
    const id = idOf(node, "id");
    if (id === null) continue;
    const [path, graphics] = graphicsOf(node) ?? [];
    const position = positionOf(graphics);
    const skip = new Set([spellingOf(node, "id"), spellingOf(node, labelKey)]);
    if (position !== null) {
      for (const axis of ["x", "y", "z"]) {
        skip.add(`${path}.${spellingOf(graphics as GmlList, axis)}`);
      }
    }
    nodes.push({ id, label: idOf(node, labelKey), attrs: attributes(node, skip), position });
  }

  const edges: NumberedEdge[] = [];
  for (const edge of listsIn(graph, "edge")) {
    const source = idOf(edge, "source");
    const target = idOf(edge, "target");
    if (source === null || target === null) continue;
    const skip = new Set([spellingOf(edge, "source"), spellingOf(edge, "target")]);
    edges.push({ source, target, attrs: attributes(edge, skip) });
  }

  // Undirected unless it says otherwise, which is the format's own default.
  const directed = scalar(graph, "directed") === 1;
  return {
    ...documentFrom({ directed, nodes, edges }, name, declaredColumns),
    notice: onlyFirst(graphs.length),
  };
}
