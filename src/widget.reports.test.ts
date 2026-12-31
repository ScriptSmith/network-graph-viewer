/**
 * @vitest-environment jsdom
 *
 * Which reports of a view get to the notebook, with the app out of the way.
 * What the app makes of them is in `embed.test.tsx`.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { EmbedOptions } from "./embed";
import widget from "./widget";

const mounted = vi.hoisted(() => [] as EmbedOptions[]);
vi.mock("./embed", () => ({
  mount: (_el: HTMLElement, options: EmbedOptions) => {
    mounted.push(options);
    return { destroy() {} };
  },
}));
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  mounted.splice(0);
  vi.useRealTimers();
});

function notebook(state: Record<string, unknown>) {
  const model = {
    get: (key: string) => state[key],
    set: (key: string, value: unknown) => void (state[key] = value),
    save_changes() {},
    on() {},
    off() {},
  };
  return () => {
    const el = document.createElement("div");
    widget.render({ model, el });
    return { el, view: mounted.at(-1)! };
  };
}

const at = (x: number) => ({ ana: { x, y: 0 } });
/** All that a view shows, as it says it once it has opened. */
function shows(view: EmbedOptions, name: string) {
  view.onSelect!(null);
  view.onChange!({ tables: { doc: `${name}'s` }, view: { layout: name } } as never);
}
const touch = (el: HTMLElement, event = "pointerdown") => {
  vi.setSystemTime(Date.now() + 1);
  el.dispatchEvent(new Event(event));
};
/** What the notebook holds, by who said it. */
const held = ({ doc, _view, positions, selected_node }: Record<string, any>) => [
  doc,
  _view?.layout,
  positions?.ana.x,
  selected_node,
];

test("a view says nothing until it can say all of it", () => {
  const state: Record<string, unknown> = { workspace: "{}", _opened: 1, _reported: 0 };
  const { view, el } = notebook(state)();
  touch(el);
  view.onSelect!("ana");
  view.onPositions!(at(1));
  expect(state).toMatchObject({ _reported: 0 });
  shows(view, "one");
  expect(held(state)).toEqual(["one's", "one", 1, null]);
});

test("the graph is as the view that was changed last shows it, all of it", () => {
  const state: Record<string, unknown> = { workspace: "{}", _opened: 1, _reported: 0 };
  const show = notebook(state);
  const one = show();
  const two = show();
  shows(one.view, "one");
  one.view.onPositions!(at(1));
  // Two opened before that, and has had nothing done to it since.
  touch(one.el);
  one.view.onSelect!("ana");
  shows(two.view, "two");
  two.view.onPositions!(at(2));
  expect(held(state)).toEqual(["one's", "one", 1, "ana"]);

  touch(two.el);
  two.view.onChange!({ view: { layout: "grid" } } as never);
  expect(held(state)).toEqual(["two's", "grid", 2, null]);

  // The first comes to rest from what was done to it before that.
  one.view.onPositions!(at(3));
  expect(held(state)).toEqual(["two's", "grid", 2, null]);
  touch(one.el);
  one.view.onSelect!("ben");
  expect(held(state)).toEqual(["one's", "one", 3, "ben"]);
});

test("a view whose layout is still at work has no places to go with it", () => {
  const state: Record<string, unknown> = { workspace: "{}", _opened: 1, _reported: 0 };
  const show = notebook(state);
  const one = show();
  shows(one.view, "one");
  const two = show();
  one.view.onPositions!(at(1));
  touch(two.el);
  shows(two.view, "two");
  expect(held(state)).toEqual(["two's", "two", undefined, null]);
});

test("a layout at work is not stopped from reporting by a view that only opens or is looked at", () => {
  const state: Record<string, unknown> = { workspace: "{}", _opened: 1, _reported: 0 };
  const show = notebook(state);
  const one = show();
  shows(one.view, "one");
  touch(one.el);
  // Between the change and the report of it.
  const two = show();
  shows(two.view, "one");
  two.view.onPositions!(at(2));
  touch(two.el);
  one.view.onChange!({ view: { layout: "grid" } } as never);
  one.view.onPositions!(at(1));
  expect(held(state)).toEqual(["one's", "grid", 1, null]);

  // By itself again after the page is reloaded, with its layout not yet at rest.
  state.positions = null;
  const three = show();
  three.view.onPositions!(at(3));
  expect(held(state)).toEqual(["one's", "grid", 3, null]);
});

test.each(["pointerdown", "pointerup", "keydown", "click", "input", "drop"])(
  "a %s inside a view counts",
  (event) => {
    const state: Record<string, unknown> = { workspace: "{}", _opened: 1, _reported: 0 };
    const show = notebook(state);
    const { el, view } = show();
    const other = show();
    shows(view, "one");
    touch(other.el);
    shows(other.view, "two");
    const inside = el.attachShadow({ mode: "open" }).appendChild(document.createElement("i"));
    inside.addEventListener(event, (e) => e.stopPropagation());
    view.onSelect!("ana");
    expect(state.selected_node).toBeNull();
    vi.setSystemTime(Date.now() + 1);
    inside.dispatchEvent(new Event(event, { bubbles: true, composed: true }));
    view.onSelect!("ben");
    expect(state.selected_node).toBe("ben");
  },
);

test("what a view kept to itself is said once somebody touches it", () => {
  const state: Record<string, unknown> = { workspace: "{}", _opened: 1, _reported: 0 };
  const show = notebook(state);
  const one = show();
  const two = show();
  touch(two.el);
  shows(two.view, "two");

  // Opening and coming to rest are not something that was done to it, so a click
  // on it to look around changes nothing.
  shows(one.view, "one");
  one.view.onPositions!(at(1));
  touch(one.el);
  expect(held(state)).toEqual(["two's", "two", undefined, null]);

  // By a way in that none of the events tells of, or by a clock it was playing.
  touch(two.el);
  two.view.onSelect!("ben");
  one.view.onChange!({ view: { layout: "grid" } } as never);
  expect(held(state)).toEqual(["two's", "two", undefined, "ben"]);
  touch(one.el);
  expect(held(state)).toEqual(["one's", "grid", 1, null]);

  // That was all it had to say.
  touch(two.el);
  two.view.onSelect!("cat");
  touch(one.el);
  expect(held(state)).toEqual(["two's", "two", undefined, "cat"]);
});

test("a view opens the reports there are, over the workspace that was sent", () => {
  const sent = { layout: "force", chain: [], doc: "sent", pinned: ["ana"], positions: "sent" };
  const opens = (reported: Record<string, unknown>) => {
    const state = { workspace: JSON.stringify(sent), _opened: 1, _reported: 1, ...reported };
    const { workspace, selected } = notebook(state)().view;
    return { ...JSON.parse(workspace!), ...(selected === undefined ? {} : { selected }) };
  };
  expect(opens({})).toEqual(sent);
  expect(opens({ selected_node: "ana" })).toEqual({ ...sent, selected: "ana" });
  expect(opens({ positions: "seen" })).toEqual({ ...sent, positions: "seen" });
  expect(opens({ doc: "seen" })).toEqual({ ...sent, doc: "seen" });
  // The two have all of it but the places, so nothing else of it still holds.
  const all = { doc: "seen", _work: { computed: [] }, _view: { layout: "grid", chain: [] } };
  const whole = { layout: "grid", chain: [], computed: [], doc: "seen" };
  expect(opens(all)).toEqual({ ...whole, positions: "sent" });
  expect(opens({ ...all, positions: "seen" })).toEqual({ ...whole, positions: "seen" });
  // A workspace that Python has replaced since.
  expect(opens({ ...all, selected_node: "ana", _opened: 2 })).toEqual(sent);
});
