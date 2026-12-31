import { quadtree } from "d3-quadtree";
import type { GraphLink, GraphNode } from "../../types";
import { extentOf, maxOf } from "../numbers";

/**
 * Finding room for nodes an edit has added, without moving the ones already
 * laid out. Each goes beside whatever it is joined to; one that is joined to
 * nothing with a place yet goes in rows under the drawing.
 */

/** How far a node is put from its one neighbour, edge to edge. */
const REACH = 48;
/** The least daylight between a newcomer and anything else. */
const GAP = 8;
/** Spots tried around one place before the last is taken, free or not. */
const TRIES = 64;
/** Spacing of the rows under the drawing. */
const ROW = 60;
const GOLDEN_ANGLE = 2.39996;

type Placed = GraphNode & { x: number; y: number };

/** Give every node in `newcomers` a position; the others have one and keep it. */
export function placeNewcomers(
  nodes: GraphNode[],
  links: GraphLink[],
  newcomers: ReadonlySet<string>,
): void {
  if (newcomers.size === 0) return;
  const settled = nodes.filter((n): n is Placed => !newcomers.has(n.id));
  const largest = maxOf(
    nodes.map((n) => n.radius),
    0,
  );
  const tree = quadtree<Placed>()
    .x((n) => n.x)
    .y((n) => n.y)
    .addAll(settled);
  const isFree = (x: number, y: number, radius: number): boolean => {
    const near = tree.find(x, y, radius + largest + GAP);
    return near === undefined || Math.hypot(near.x - x, near.y - y) >= radius + near.radius + GAP;
  };

  const neighbours = new Map<string, GraphNode[]>();
  for (const link of links) {
    const source = link.source as GraphNode;
    const target = link.target as GraphNode;
    for (const [from, to] of [
      [source, target],
      [target, source],
    ]) {
      if (!newcomers.has(from.id)) continue;
      const list = neighbours.get(from.id);
      if (list) list.push(to);
      else neighbours.set(from.id, [to]);
    }
  }

  const xs = extentOf(settled.map((n) => n.x)) ?? { min: 0, max: 0 };
  const ys = extentOf(settled.map((n) => n.y)) ?? { min: 0, max: 0 };
  const middle = { x: (xs.min + xs.max) / 2, y: (ys.min + ys.max) / 2 };

  const waiting = new Set(newcomers);
  const queue: GraphNode[] = [];
  const queued = new Set<string>();
  const enqueue = (node: GraphNode) => {
    if (!waiting.has(node.id) || queued.has(node.id)) return;
    queued.add(node.id);
    queue.push(node);
  };
  const settle = (node: GraphNode, x: number, y: number) => {
    node.x = x;
    node.y = y;
    waiting.delete(node.id);
    tree.add(node as Placed);
    for (const other of neighbours.get(node.id) ?? []) enqueue(other);
  };

  // How far round each node the search has got, so that a hub given five
  // hundred new leaves does not look at the same full spots for every one.
  const turns = new Map<string, number>();
  const placeBeside = (node: GraphNode, others: Placed[]) => {
    if (others.length > 1) {
      let x = 0;
      let y = 0;
      for (const other of others) {
        x += other.x / others.length;
        y += other.y / others.length;
      }
      for (let k = 0; k <= TRIES; k++) {
        const r = (REACH / 2) * Math.sqrt(k);
        const at = { x: x + r * Math.cos(k * GOLDEN_ANGLE), y: y + r * Math.sin(k * GOLDEN_ANGLE) };
        if (k === TRIES || isFree(at.x, at.y, node.radius)) return settle(node, at.x, at.y);
      }
      return;
    }
    const [hub] = others;
    const reach = REACH + hub.radius + node.radius;
    // Away from the middle first, which is where the room is.
    const out = Math.atan2(hub.y - middle.y, hub.x - middle.x);
    const from = turns.get(hub.id) ?? 0;
    for (let k = from; k <= from + TRIES; k++) {
      const angle = out + k * GOLDEN_ANGLE;
      const r = reach * Math.sqrt(1 + k / 8);
      const at = { x: hub.x + r * Math.cos(angle), y: hub.y + r * Math.sin(angle) };
      if (k === from + TRIES || isFree(at.x, at.y, node.radius)) {
        turns.set(hub.id, k + 1);
        return settle(node, at.x, at.y);
      }
    }
  };

  const width = Math.max(xs.max - xs.min, ROW * 6);
  let slot = 0;
  const placeUnder = (node: GraphNode) => {
    const perRow = Math.floor(width / ROW) + 1;
    for (; ; slot++) {
      const x = xs.min + (slot % perRow) * ROW;
      const y = ys.max + ROW * 1.5 + Math.floor(slot / perRow) * ROW;
      if (isFree(x, y, node.radius)) return settle(node, x, y);
    }
  };

  const arriving = nodes.filter((n) => newcomers.has(n.id));
  const isPlaced = (n: GraphNode): n is Placed => !waiting.has(n.id);
  for (const node of arriving) {
    if (neighbours.get(node.id)?.some(isPlaced)) enqueue(node);
  }
  let next = 0;
  const placeQueued = () => {
    for (; next < queue.length; next++) {
      const node = queue[next];
      placeBeside(node, (neighbours.get(node.id) ?? []).filter(isPlaced));
    }
  };
  placeQueued();
  for (const node of arriving) {
    if (!waiting.has(node.id)) continue;
    placeUnder(node);
    placeQueued();
  }
}
