/**
 * @vitest-environment jsdom
 *
 * Which reports of a view get to the notebook, with the app out of the way.
 * What the app makes of them is in `embed.test.tsx`.
 */
import { afterEach, expect, test, vi } from "vitest";
import type { EmbedOptions } from "./embed";
import widget from "./widget";

const mounted = vi.hoisted(() => [] as EmbedOptions[]);
vi.mock("./embed", () => ({
  mount: (_el: HTMLElement, options: EmbedOptions) => {
    mounted.push(options);
    return { destroy() {} };
  },
}));
afterEach(() => void mounted.splice(0));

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

test("a view that is only looked at reports what no other has, and what it did itself", () => {
  const state: Record<string, unknown> = { workspace: "{}", _opened: 1, _reported: 0 };
  const show = notebook(state);
  const at = (x: number) => ({ ana: { x, y: 0 } });
  const { view: first } = show();
  const { view: second, el } = show();

  first.onPositions!(at(1));
  // Moved again by the ranking that its sizes were waiting for.
  first.onPositions!(at(2));
  expect(state.positions).toEqual(at(2));
  second.onPositions!(at(3));
  expect(state.positions).toEqual(at(2));
  second.onSelect!("ana");
  expect(state.selected_node).toBe("ana");
  first.onSelect!(null);
  expect(state.selected_node).toBe("ana");

  el.dispatchEvent(new Event("pointerdown"));
  second.onPositions!(at(4));
  expect(state.positions).toEqual(at(4));
  first.onPositions!(at(5));
  expect(state.positions).toEqual(at(4));
});

test.each(["pointerdown", "keydown", "click", "drop"])("a %s inside a view counts", (event) => {
  const state: Record<string, unknown> = {
    workspace: "{}",
    selected_node: "ana",
    _opened: 1,
    _reported: 1,
  };
  const { el, view } = notebook(state)();
  const inside = el.attachShadow({ mode: "open" }).appendChild(document.createElement("i"));
  inside.addEventListener(event, (e) => e.stopPropagation());
  view.onSelect!(null);
  expect(state.selected_node).toBe("ana");
  inside.dispatchEvent(new Event(event, { bubbles: true, composed: true }));
  view.onSelect!(null);
  expect(state.selected_node).toBeNull();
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
