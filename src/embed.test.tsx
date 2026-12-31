/**
 * @vitest-environment jsdom
 *
 * The embed's own contract, not the app's: that mounting puts a whole app in a
 * shadow root the host cannot see into, that a workspace handed in is the
 * graph that opens, and that destroying gives the element back empty. The
 * graph itself is `graph.test.ts`'s business.
 */
import { isDeepStrictEqual } from "node:util";
import { beforeAll, expect, test, vi } from "vitest";
import { act } from "react";
import fixture from "../python/tests/fixtures/workspace.json?raw";
import { mount } from "./embed";
import { parseWorkspace } from "./lib/io";
import type { GraphNode } from "./types";
import widget from "./widget";

/** The same graph under another name. */
const other = JSON.stringify({
  ...JSON.parse(fixture),
  doc: { ...JSON.parse(fixture).doc, name: "Another" },
});

/** A layout takes 300 frames to come to rest, and here nobody is watching them. */
vi.hoisted(() => {
  window.requestAnimationFrame = (draw) => window.setTimeout(() => draw(performance.now()), 1);
  window.cancelAnimationFrame = (frame) => window.clearTimeout(frame);
});

// jsdom implements neither, and the canvas asks for both the moment it draws.
// Enough of each to get past the mount; measuring is a browser's job.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia ??= ((query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
  const svg = globalThis.SVGElement?.prototype as unknown as Record<string, unknown>;
  svg.getBBox ??= () => ({ x: 0, y: 0, width: 0, height: 0 });
  svg.getScreenCTM ??= () => null;
  svg.getComputedTextLength ??= () => 0;
  // d3-zoom reads these off the root element to work out its extent.
  const root = globalThis.SVGSVGElement?.prototype as unknown as Record<string, unknown>;
  const length = { baseVal: { value: 0 } };
  root.width ??= length;
  root.height ??= length;
});

function host(): HTMLElement {
  const el = document.createElement("div");
  document.body.append(el);
  return el;
}

test("mounts into a shadow root rather than into the host's page", async () => {
  const el = host();
  let handle!: ReturnType<typeof mount>;
  await act(async () => {
    handle = mount(el);
  });

  expect(el.shadowRoot).not.toBeNull();
  // The host's own tree stays empty: everything is behind the boundary.
  expect(el.children).toHaveLength(0);
  expect(el.shadowRoot?.querySelector(".app")).not.toBeNull();
  // The stylesheet travels with it, since a shadow root inherits none.
  expect(el.shadowRoot?.querySelector("style")?.textContent).toContain(".app");

  await act(async () => handle.destroy());
  expect(el.shadowRoot?.childNodes).toHaveLength(0);
});

test("opens the workspace it is handed", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture });
  });

  const text = el.shadowRoot?.textContent ?? "";
  // The fixture's own nodes, its columns and the groups its colour column
  // produced: the graph came in, and the styling came with it.
  expect(text).toContain("ana");
  expect(text).toContain("cleo");
  expect(text).toContain("design");
  expect(text).toContain("research");
});

test("sizes itself to the host rather than to the viewport", async () => {
  const el = host();
  await act(async () => {
    mount(el, { height: "420px" });
  });

  const container = el.shadowRoot?.firstElementChild?.nextElementSibling as HTMLElement;
  expect(container.style.height).toBe("420px");
  expect(container.style.getPropertyValue("--app-height")).toBe("100%");
});

test("opens with the graph alone, and every closed panel names itself", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture });
  });

  const app = el.shadowRoot?.querySelector(".app");
  // A cell is not a window: all three panels start out of the way.
  expect(app?.className).toContain("app-sidebar-collapsed");
  expect(app?.className).toContain("app-table-collapsed");
  expect(app?.className).toContain("app-stats-collapsed");

  // An arrow alone would not say which panel it opens, and here all three are
  // closed at once.
  const labels = [...(el.shadowRoot?.querySelectorAll(".panel-toggle-label") ?? [])].map(
    (n) => n.textContent,
  );
  expect(labels).toEqual(["Graph", "Data", "Info"]);
});

test("panels named by the host start open", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture, panels: ["stats"] });
  });

  const app = el.shadowRoot?.querySelector(".app");
  expect(app?.className).toContain("app-sidebar-collapsed");
  expect(app?.className).not.toContain("app-stats-collapsed");
});

test("a name the host made up is ignored rather than collapsing everything", async () => {
  const el = host();
  await act(async () => {
    // Reaches us across a language boundary, so it is not trusted to be real.
    mount(el, { workspace: fixture, panels: ["nonsense" as never, "table"] });
  });

  const app = el.shadowRoot?.querySelector(".app");
  expect(app?.className).not.toContain("app-table-collapsed");
});

test("the colour scheme lands on the host, where the popovers can see it", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture, theme: "light" });
  });

  // On the host and not on `.app`: the header popovers are portalled to the
  // shadow root, and custom properties have to reach them too.
  expect(el.getAttribute("data-theme")).toBe("light");
});

test("the app takes focus on a click, so the shortcuts have somewhere to land", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture });
  });

  // Nothing inside is focusable until a control is clicked, so without this a
  // click on the graph leaves focus with the notebook and H and P go to it.
  const app = el.shadowRoot?.querySelector<HTMLElement>(".app");
  expect(app?.tabIndex).toBe(-1);
});

test("drops the product title and the file step, which are the host's job", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture, panels: ["sidebar"] });
  });

  const text = el.shadowRoot?.textContent ?? "";
  expect(text).not.toContain("Data in, network out.");
  expect(text).not.toContain("Choose a file");
  // The promise is about a file the reader dropped. There was no file: the
  // data came out of their own kernel, so the sentence answers nothing.
  expect(text).not.toContain("never uploaded");
  // The steps that remain renumber, rather than starting at two.
  const steps = [...(el.shadowRoot?.querySelectorAll(".step-no") ?? [])].map((n) => n.textContent);
  expect(steps[0]).toBe("1");
  expect(steps).toHaveLength(6);
  // A divider goes between two sections; with no title above the first one it
  // would be a line across the top of the panel.
  expect(el.shadowRoot?.querySelector(".sidebar")?.className).toContain("sidebar-embedded");
});

test("a closed tab names its panel beside the arrow, not in place of it", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture });
  });

  for (const [selector, name] of [
    [".sidebar-toggle", "Graph"],
    [".drawer-toggle", "Data"],
    [".stats-toggle", "Info"],
  ] as const) {
    const tab = el.shadowRoot?.querySelector(selector);
    expect(tab?.querySelector(".panel-toggle-arrow")).not.toBeNull();
    expect(tab?.querySelector(".panel-toggle-label")?.textContent).toBe(name);
  }
});

/**
 * The notebook's end of the widget, with each message that its views send it.
 * What goes into a message is what ipywidgets would put there: the values that
 * are others than before, and not the ones that are only set again.
 */
function kernel(state: Record<string, unknown>) {
  const messages: Record<string, unknown>[] = [];
  const handlers = new Map<string, Set<() => void>>();
  let unsaved: Record<string, unknown> = {};
  const model = {
    get: (key: string) => state[key],
    set: (key: string, value: unknown) => {
      if (!isDeepStrictEqual(state[key], value)) unsaved[key] = value;
      state[key] = value;
    },
    save_changes() {
      if (Object.keys(unsaved).length > 0) messages.push(JSON.parse(JSON.stringify(unsaved)));
      unsaved = {};
    },
    on(event: string, handler: () => void) {
      handlers.set(event, (handlers.get(event) ?? new Set()).add(handler));
    },
    off: (event: string, handler: () => void) => void handlers.get(event)?.delete(handler),
  };
  /** A value that the notebook sets. */
  const put = (key: string, value: unknown) =>
    act(async () => {
      state[key] = value;
      for (const handler of handlers.get(`change:${key}`) ?? []) handler();
    });
  /** The messages of the next while, all told. */
  const sent = async (ms = 350) => {
    await act(async () => new Promise((done) => setTimeout(done, ms)));
    return messages.splice(0);
  };
  return { model, messages, handlers, put, sent };
}

/** The workspace that `to_json` in widget.py makes of what was reported. */
function saved(state: Record<string, unknown>) {
  const { _view, _work, doc, positions = {} } = state as Record<string, object>;
  const text = JSON.stringify({ ..._view, ..._work, positions, doc });
  return parseWorkspace(text, "saved").workspace!;
}

/** A cell that shows the widget, and ways to work it. */
async function cell(model: ReturnType<typeof kernel>["model"]) {
  const el = host();
  let close!: () => void;
  await act(async () => {
    close = widget.render({ model, el });
  });
  const root = el.shadowRoot!;
  const button = (name: string) =>
    [...root.querySelectorAll<HTMLElement>("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
    )!;
  const press = (find: () => HTMLElement) => act(async () => find().click());
  return {
    root,
    button,
    press,
    lay: (name: string) =>
      press(() =>
        [...root.querySelectorAll(".radio-item")]
          .find((item) => item.querySelector(".radio-name")?.textContent === name)!
          .querySelector("input")!,
      ),
    layout: () => root.querySelector(".radio-item:has(input:checked) .radio-name")?.textContent,
    async renameColumn(from: string, to: string) {
      if (!root.querySelector(".data-table")) {
        await press(() => root.querySelector<HTMLElement>(".drawer [role=tab]")!);
      }
      await press(() => button(`Edit the ${from} column`));
      await press(() => button("Rename column…"));
      await act(async () => {
        const input = root.querySelector<HTMLInputElement>(".dt-col-pop .cm-input")!;
        const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
        set!.call(input, to);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await press(() => button("Rename"));
    },
    close: () => act(async () => close()),
  };
}

test("a notebook hears how the graph is shown, and of the tables only when they change", async () => {
  const state: Record<string, unknown> = {
    workspace: fixture,
    panels: ["sidebar", "table"],
    _opened: 1,
  };
  const { model, handlers, sent } = kernel(state);
  const view = await cell(model);
  const { root, press, button } = view;
  /** What was sent since it was last asked, without the places. */
  const parts = async () => {
    const reports = (await sent()).filter((m) => m.doc || m._work || m._view);
    return reports.map((m) => ["_view", "_work", "doc"].filter((key) => key in m));
  };

  expect(await parts()).toEqual([["_view", "_work", "doc"]]);
  const opened = parseWorkspace(fixture, "Graph").workspace!;
  expect(saved(state)).toMatchObject({ style: opened.style, layout: opened.layout, chain: [] });

  await view.lay("Circle");
  expect(await parts()).toEqual([["_view"]]);
  expect(saved(state).layout).toBe("circle");

  await press(() => button("Add filter"));
  await press(() =>
    [...root.querySelectorAll<HTMLElement>(".chain-kind")].find(
      (el) => el.querySelector("strong")?.textContent === "Reciprocated only",
    )!,
  );
  expect(await parts()).toEqual([["_view"]]);
  expect(saved(state).chain).toMatchObject([{ kind: "mutual" }]);

  await press(() => button("Run"));
  expect(await parts()).toEqual([["_work", "doc"]]);
  expect(saved(state).computed).toHaveLength(1);
  expect(saved(state).doc.nodes.columns.some((c) => c.computed)).toBe(true);

  // The style goes by this column, so one can't be sent without the other.
  await view.renameColumn("team", "squad");
  expect(await parts()).toEqual([["_view", "_work", "doc"]]);
  expect(saved(state).style.nodeColor).toBe("column:squad");
  expect(saved(state).edits).toBeDefined();

  // Heard by nobody on this end, or it would open the graph again each time.
  for (const key of ["doc", "_work", "_view", "positions"]) {
    expect([...handlers.keys()]).not.toContain(`change:${key}`);
  }
  await view.close();
});

test("a notebook is told which of its graphs a report is about", async () => {
  const state: Record<string, unknown> = { workspace: fixture, _opened: 3, _reported: 0 };
  const { model, put, sent } = kernel(state);
  const view = await cell(model);
  // The number comes ahead of the graph it is for, with the old one still up.
  state._opened = 4;
  const about = async () => {
    const reports = await sent();
    expect(reports.some((r) => r.doc)).toBe(true);
    return reports.flatMap((r) => ("_reported" in r ? [r._reported] : []));
  };
  expect(await about()).toEqual([3]);

  await put("workspace", other);
  expect(await about()).toEqual([4]);
  await view.close();
});

test("a notebook hears all of the next graph, whatever is as it was in the last", async () => {
  const state: Record<string, unknown> = { workspace: fixture, _opened: 1, _reported: 0 };
  const { model, put, sent } = kernel(state);
  const view = await cell(model);
  await sent();
  expect(state._work).toEqual({});

  // Python has dropped that report as one that came too late, so it has nothing
  // to take back, and nothing in this end's copy changes but the workspace.
  state._opened = 2;
  await put("workspace", other);
  const reports: Record<string, unknown> = Object.assign({}, ...(await sent()));
  // Even what there is nothing to say of: it goes into one message with whatever
  // of the last graph is still waiting to be sent.
  expect(Object.keys(reports).sort()).toEqual(
    ["_reported", "_view", "_work", "doc", "positions", "selected_node"].sort(),
  );
  expect(reports).toMatchObject({ _work: {}, _reported: 2, selected_node: null });
  expect(reports.doc).toMatchObject({ name: "Another" });
  await view.close();
});

test("a notebook hears where the nodes are when they come to rest, and not before", async () => {
  const state: Record<string, unknown> = { workspace: fixture };
  const sent: string[] = [];
  const watched = new Set<string>();
  const model = {
    get: (key: string) => state[key],
    set: (key: string, value: unknown) => {
      state[key] = value;
      sent.push(key);
    },
    save_changes() {},
    on: (event: string) => watched.add(event),
    off() {},
  };
  const el = host();
  let close!: () => void;
  await act(async () => {
    close = widget.render({ model, el });
  });
  const waited = () => act(async () => new Promise((done) => setTimeout(done, 50)));
  await vi.waitFor(
    async () => {
      await waited();
      expect(sent).toContain("positions");
    },
    { timeout: 4_000 },
  );

  await waited();
  const places: Record<string, unknown> = {};
  for (const mark of el.shadowRoot!.querySelectorAll("[data-nodes] circle")) {
    const { id, x = NaN, y = NaN } = (mark as unknown as { __data__: GraphNode }).__data__;
    places[id] = { x: expect.closeTo(x, 1), y: expect.closeTo(y, 1) };
  }
  expect(Object.keys(places).sort()).toEqual(["ana", "ben", "cleo"]);
  expect(state.positions).toEqual(places);
  expect(sent.filter((key) => key === "positions")).toHaveLength(1);
  // Heard by nobody on this end, or it would open the graph again each time.
  expect(watched).not.toContain("change:positions");
  await act(async () => close());
});
