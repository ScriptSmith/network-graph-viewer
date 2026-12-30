import { expect, test } from "vitest";
import type { GraphLink, GraphNode } from "../../types";
import { placeNewcomers } from "./newcomers";

const node = (id: string, x?: number, y?: number, radius = 8): GraphNode => ({
  id,
  label: id,
  row: {},
  group: null,
  value: null,
  color: null,
  image: null,
  inDegree: 0,
  outDegree: 0,
  degree: 0,
  radius,
  x,
  y,
});

const link = (source: GraphNode, target: GraphNode): GraphLink => ({
  source,
  target,
  rows: [],
  weight: null,
  colorValue: null,
  color: null,
  width: null,
  curve: false,
});

const apart = (a: GraphNode, b: GraphNode) =>
  Math.hypot((a.x as number) - (b.x as number), (a.y as number) - (b.y as number));

function expectRoomForAll(nodes: GraphNode[]) {
  nodes.forEach((a, i) => {
    for (const b of nodes.slice(i + 1)) {
      expect(apart(a, b), `${a.id} and ${b.id}`).toBeGreaterThan(a.radius + b.radius);
    }
  });
}

test("a new node goes beside the one it is joined to, and between two", () => {
  const settled = [node("a", 0, 0), node("b", 400, 0, 30), node("c", 200, 300)];
  const beside = node("beside");
  const between = node("between");
  const nodes = [...settled, beside, between];
  placeNewcomers(
    nodes,
    [link(settled[1], beside), link(settled[0], between), link(between, settled[1])],
    new Set(["beside", "between"]),
  );

  expect(apart(beside, settled[1])).toBeLessThan(110);
  // On the far side, away from the rest of the drawing.
  expect(beside.x).toBeGreaterThan(400);
  expect(between).toMatchObject({ x: 200, y: 0 });
  expect(settled.map((n) => [n.x, n.y])).toEqual([
    [0, 0],
    [400, 0],
    [200, 300],
  ]);
  expectRoomForAll(nodes);
});

test("a chain, a crowd and strangers all find room", () => {
  const hub = node("hub", 0, 0, 20);
  const chain = ["one", "two", "three"].map((id) => node(id));
  const crowd = Array.from({ length: 200 }, (_, i) => node(`leaf ${i}`));
  const strangers = Array.from({ length: 9 }, (_, i) => node(`stranger ${i}`));
  const pair = [node("far"), node("farther")];
  const added = [...pair, ...strangers, ...chain.toReversed(), ...crowd];
  const nodes = [hub, node("other", 90, 90), ...added];
  placeNewcomers(
    nodes,
    [
      link(chain[1], chain[2]),
      link(chain[0], chain[1]),
      link(hub, chain[0]),
      link(pair[0], pair[1]),
      ...crowd.map((leaf) => link(leaf, hub)),
    ],
    new Set(added.map((n) => n.id)),
  );

  expectRoomForAll(nodes);
  expect(apart(pair[0], pair[1])).toBeLessThan(120);
  // Joined to nothing, so under the drawing rather than somewhere in it.
  for (const stranger of strangers) expect(stranger.y).toBeGreaterThan(90);
});
