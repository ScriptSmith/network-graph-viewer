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
import styles from "./index.css?raw";
import { mount, sizedByMount } from "./embed";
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

test("a height that is no length leaves the default", async () => {
  const el = host();
  await act(async () => {
    mount(el, { height: "300" });
  });

  const container = el.shadowRoot?.firstElementChild?.nextElementSibling as HTMLElement;
  expect(container.style.height).toBe("700px");
});

/** An app in a cell of some width, which can change: jsdom measures nothing. */
async function inCell(width: number, options: Parameters<typeof mount>[1] = {}) {
  const Observer = globalThis.ResizeObserver;
  const told = new Set<ResizeObserverCallback>();
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      told.add(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const el = host();
  try {
    await act(async () => {
      mount(el, { workspace: fixture, narrow: 640, ...options });
    });
  } finally {
    globalThis.ResizeObserver = Observer;
  }
  const root = el.shadowRoot!;
  const app = root.querySelector(".app")!;
  const resize = (to: number) =>
    act(async () => {
      Object.defineProperty(app.parentElement, "clientWidth", { value: to, configurable: true });
      for (const tell of told) tell([], {} as ResizeObserver);
    });
  await resize(width);
  const open = () =>
    ["sidebar", "table", "stats"].filter((p) => !app.classList.contains(`app-${p}-collapsed`));
  const click = (selector: string) =>
    act(async () => root.querySelector<HTMLElement>(selector)!.click());
  const key = (name: string) =>
    act(async () => {
      app.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    });
  return { root, open, click, key, resize };
}

test("a cell that has room for one side panel beside the graph closes the other", async () => {
  const cell = await inCell(800, { panels: ["sidebar", "table", "stats"] });
  expect(cell.open()).toEqual(["sidebar", "table"]);
  await cell.click(".stats-toggle");
  expect(cell.open()).toEqual(["table", "stats"]);
  await cell.click(".sidebar-toggle");
  expect(cell.open()).toEqual(["sidebar", "table"]);

  await cell.resize(1000);
  await cell.click(".stats-toggle");
  expect(cell.open()).toEqual(["sidebar", "table", "stats"]);
  await cell.resize(900);
  expect(cell.open()).toEqual(["sidebar", "table"]);
});

test("the keys open all the panels only in a cell with room for them", async () => {
  const cell = await inCell(901);
  await cell.key("p");
  expect(cell.open()).toEqual(["sidebar", "table", "stats"]);
  await cell.key("p");
  for (const width of [900, 640]) {
    await cell.resize(width);
    await cell.key("p");
    expect(cell.open()).toEqual([]);
    await cell.key("h");
    expect(cell.root.querySelector(".toolbar")).toBeNull();
    await cell.key("h");
    expect(cell.root.querySelector(".toolbar")).not.toBeNull();
    expect(cell.open()).toEqual([]);
  }
});

/** What `css` asks of the size of something, and of what. */
const sizesAsked = (css: string) =>
  [...css.matchAll(/@(?:media|container)[^{]*\b(?:width|height)\b[^{]*(?={)/g)].map((m) =>
    m[0].trim(),
  );

test("the stylesheet goes by the size of the mount and not of the window", () => {
  const inWindow = sizesAsked(styles);
  expect(inWindow).toContain("@media (max-width: 900px)");
  const inMount = sizesAsked(sizedByMount(styles));
  expect(inMount).toEqual(inWindow.map((rule) => rule.replace("@media", "@container app")));
  expect(sizedByMount(styles)).not.toMatch(/\ddvh/);

  const narrower = sizesAsked(sizedByMount(styles, 640)).join();
  expect(narrower).toContain("(max-width: 640px)");
  expect(narrower).toContain("(min-width: 641px)");
  expect(narrower).not.toMatch(/90[01]px/);
  // As the build writes them.
  const built = "@media (width<=900px){a{b:c}}@media (pointer:coarse){a{b:c}}";
  expect(sizedByMount(built, 640)).toBe(
    "@container app (width<=640px){a{b:c}}@media (pointer:coarse){a{b:c}}",
  );
});

test("the stylesheet asks for a size on its own, since a container knows nothing else", () => {
  // With `(pointer: coarse)` in the same query, no rule in it would hold in a mount.
  for (const rule of sizesAsked(styles))
    expect(rule).toMatch(
      /^@media \((min|max)-(width|height): \d+px\)( and \((min|max)-(width|height): \d+px\))*$/,
    );
});

/** What is mounted in `el`, and the stylesheet that goes with it. */
const mounted = (el: HTMLElement) => ({
  css: el.shadowRoot!.querySelector("style")!.textContent!,
  container: el.shadowRoot!.querySelector<HTMLElement>(".app")!.parentElement!,
});

test("a mount is what its stylesheet asks for a size", async () => {
  const el = host();
  await act(async () => {
    mount(el);
  });

  const { css, container } = mounted(el);
  // jsdom knows no containers, and only keeps what it was told.
  expect(container.style.container).toBe("app / size");
  expect(sizesAsked(css).length).toBe(sizesAsked(styles).length);
  for (const rule of sizesAsked(css)) expect(rule).toMatch(/^@container app /);
  expect(sizesAsked(css).join()).toMatch(/width(: |<=)900px/);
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
  expect(labels).toEqual(["Settings", "Table", "Details"]);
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

test("a height that is the host's to say, and that it doesn't, is the default", async () => {
  const el = host();
  await act(async () => {
    mount(el, { height: "auto" });
  });
  const { container } = mounted(el);
  expect(container.style.containIntrinsicHeight).toBe("700px");
  // Or the panels, which are higher, would say how high the app is.
  expect(container.style.grid).toBe("minmax(0, 1fr) / minmax(0, 1fr)");
});

test("a mount in a row with others takes a share of it", async () => {
  const el = host();
  await act(async () => {
    mount(el);
  });
  expect(mounted(el).css).toMatch(/^:host \{ flex-grow: 1 \}/);
});

test("the app takes focus on a click, so the shortcuts have somewhere to land", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture });
  });

  // Nothing inside is focusable until a control is clicked, so without this a
  // click on the graph leaves focus with the notebook and H and P go to it.
  const app = el.shadowRoot!.querySelector<HTMLElement>(".app")!;
  const focus = vi.spyOn(app, "focus");
  await press(app.querySelector(".graph-svg")!);
  expect(el.shadowRoot!.activeElement).toBe(app);
  // Or the notebook would scroll to it between the press and the click.
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
});

test("drops the product title and the file step, which are the host's job", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture, panels: ["sidebar"] });
  });

  const text = el.shadowRoot?.textContent ?? "";
  expect(text).not.toContain("Network Graph Viewer");
  expect(text).not.toContain("Open file");
  // The promise is about a file the reader dropped. There was no file: the
  // data came out of their own kernel, so the sentence answers nothing.
  expect(text).not.toContain("not uploaded");
  expect(text).not.toContain("Add node attributes");
  expect(el.shadowRoot?.querySelector("input[type=file]")).toBeNull();
  const tabs = [...(el.shadowRoot?.querySelectorAll(".sidebar [role=tab]") ?? [])];
  expect(tabs.map((n) => n.textContent)).toEqual([
    "Data",
    "Filters",
    "Style",
    "Layout",
    "Measures",
    "Export",
  ]);
});

test("a closed tab names its panel beside the arrow, not in place of it", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture });
  });

  for (const [selector, name] of [
    [".sidebar-toggle", "Settings"],
    [".drawer-toggle", "Table"],
    [".stats-toggle", "Details"],
  ] as const) {
    const tab = el.shadowRoot?.querySelector(selector);
    expect(tab?.querySelector(".panel-toggle-arrow")).not.toBeNull();
    expect(tab?.querySelector(".panel-toggle-label")?.textContent).toBe(name);
  }
});

test("the focus stays where it was when a click takes away its button", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture });
  });
  const root = el.shadowRoot!;
  const named = (name: string) =>
    [...root.querySelectorAll("button")].find((b) => b.textContent === name)!;
  const click = async (button: HTMLElement) => {
    button.focus();
    await act(async () => button.click());
  };
  const holds = (selector: string) =>
    vi.waitFor(() => expect(root.activeElement).toBe(root.querySelector(selector)));

  const tab = named("Filters");
  await click(tab);
  expect(root.activeElement).toBe(tab);
  await click(named("Add filter"));
  // Tab goes from here to the first kind of filter.
  await holds(".chain-add");
  await click(named("Degree"));
  await holds(".chain .btn-row");

  // It is given what it takes for as long as it has the focus.
  const row = root.querySelector(".chain .btn-row")!;
  row.dispatchEvent(new FocusEvent("blur"));
  expect(row.getAttribute("tabindex")).toBe("-1");
  tab.focus();
  expect(row.hasAttribute("tabindex")).toBe(false);
  expect(root.querySelectorAll("[data-holds-focus]")).toHaveLength(0);

  const undo = root.querySelector<HTMLButtonElement>(".toolbar [aria-label^=Undo]")!;
  await click(undo);
  expect(undo.disabled).toBe(true);
  await vi.waitFor(() => expect(root.activeElement).toBe(undo.parentElement));
  expect(undo.hasAttribute("tabindex")).toBe(false);
});

/** The app of `el` with its table open, and its View menu or that of the columns. */
async function withMenu(el: HTMLElement, name: "View" | "Columns") {
  await act(async () => {
    mount(el, { workspace: fixture, panels: ["table"] });
  });
  const root = el.shadowRoot!;
  const button = [...root.querySelectorAll("button")].find((b) => b.textContent === name)!;
  await act(async () => button.click());
  return root;
}

const press = (on: Element) =>
  act(async () => {
    on.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
  });

test("a press anywhere on the host's page puts a menu away", async () => {
  for (const [name, menu] of [
    ["View", ".view-menu"],
    ["Columns", ".drawer-menu"],
  ] as const) {
    const el = host();
    const root = await withMenu(el, name);
    await press(root.querySelector(`${menu} input`)!);
    expect(root.querySelector(menu)).not.toBeNull();
    await press(document.body);
    expect(root.querySelector(menu)).toBeNull();
  }
});

test("a menu is drawn above the host's page, which could cut it off", async () => {
  const shown: Element[] = [];
  HTMLElement.prototype.showPopover = function () {
    expect(this.isConnected).toBe(true);
    shown.push(this);
  };
  try {
    for (const [name, menu] of [
      ["View", ".view-menu"],
      ["Columns", ".drawer-menu"],
    ] as const) {
      const root = await withMenu(host(), name);
      const layer = root.querySelector(menu)!.parentElement!;
      expect(layer.getAttribute("popover")).toBe("manual");
      // On top of whatever else is there, and gone when it is closed.
      expect(shown.at(-1)).toBe(layer);
      await press(document.body);
      expect(layer.isConnected).toBe(false);
      expect(root.querySelector("[popover]")).toBeNull();
    }
  } finally {
    delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
  }
});

test("the View menu goes along with its button, and the toolbar not with the menu", async () => {
  const root = await withMenu(host(), "View");
  const menu = root.querySelector<HTMLElement>(".view-menu")!;
  const button = [...root.querySelectorAll("button")].find((b) => b.textContent === "View")!;
  // Settings opens beside the graph, which moves the toolbar over.
  button.getBoundingClientRect = () => new DOMRect(428, 20, 50, 30);
  const settings = [...menu.querySelectorAll("label")].find((l) => l.textContent === "Settings")!;
  await act(async () => settings.click());
  expect(menu.style.left).toBe("428px");

  const toolbar = root.querySelector(".toolbar")!;
  const drag = (from: Element) =>
    act(async () => {
      from.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, composed: true }));
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 90 }));
    });
  await drag(menu.querySelector(".view-menu-title")!);
  expect(toolbar.className).not.toContain("dragging");
  expect(menu.isConnected).toBe(true);
  await drag(button);
  expect(toolbar.className).toContain("dragging");
  expect(menu.isConnected).toBe(false);
  await act(async () => void window.dispatchEvent(new MouseEvent("pointerup")));
});

test("a hint is drawn above the menu that it is about, and leaves nothing behind", async () => {
  const shown: Element[] = [];
  HTMLElement.prototype.showPopover = function () {
    shown.push(this);
  };
  try {
    const root = await withMenu(host(), "Columns");
    let held = root.querySelector<HTMLElement>(".drawer-menu label")!;
    held.title = "How many there are";
    const touch = (type: string) =>
      act(async () => {
        const init = { bubbles: true, composed: true, cancelable: true, isPrimary: true };
        held.dispatchEvent(new PointerEvent(type, { ...init, pointerType: "touch" }));
      });
    const hold = async () => {
      await touch("pointerdown");
      await touch("contextmenu");
      return root.querySelector(".hold-hint");
    };
    const hint = (await hold())!;
    expect(hint.textContent).toBe("How many there are");
    expect(shown.at(-1)).toBe(hint.parentElement);
    await press(document.body);
    expect(root.querySelector("[popover]")).toBeNull();

    // The page moves the app away from under it.
    held = root.querySelector<HTMLElement>(".toolbar button[title]")!;
    expect(await hold()).not.toBeNull();
    await act(async () => void document.body.dispatchEvent(new Event("scroll")));
    expect(root.querySelector(".hold-hint")).toBeNull();

    // What the page says of its own things is not the app's to show.
    held = host();
    held.title = "Something of the page's";
    await touch("pointerdown");
    await act(() => new Promise((done) => setTimeout(done, 600)));
    expect(root.querySelector(".hold-hint")).toBeNull();
  } finally {
    delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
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
      await press(() => root.querySelector<HTMLElement>(".drawer [role=tab]")!);
      await press(() => button(`Options for ${from}`));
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

test("Jupyter takes no key pressed in the widget for a shortcut, but for saving", async () => {
  const page = document.createElement("div");
  const el = document.createElement("div");
  page.append(el);
  document.body.append(page);
  const { model } = kernel({ workspace: fixture, _opened: 1, _reported: 0 });
  let close!: () => void;
  await act(async () => {
    close = widget.render({ model, el });
  });
  // What Lumino looks for, from the element that the key was pressed in upwards.
  expect(el.closest("[data-lm-suppress-shortcuts]")).toBe(el);

  const keys: string[] = [];
  const notebook = (e: KeyboardEvent) => {
    if ((e.target as Element).closest("[data-lm-suppress-shortcuts]")) return;
    keys.push(`${e.ctrlKey ? "Ctrl " : ""}${e.key}`);
    e.preventDefault();
  };
  document.addEventListener("keydown", notebook, true);
  const field = el.shadowRoot!.querySelector(".node-search-input")!;
  const type = (key: string, ctrlKey = false) =>
    field.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        ctrlKey,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
  await act(async () => {
    for (const key of ["d", "d", "a", "s"]) expect(type(key)).toBe(true);
    // Not the browser's any more, which would save the page.
    expect(type("s", true)).toBe(false);
  });
  expect(keys).toEqual(["Ctrl s"]);
  document.removeEventListener("keydown", notebook, true);

  await act(async () => close());
  expect(el.hasAttribute("data-lm-suppress-shortcuts")).toBe(false);
});

test("the panels of a widget cover the graph in a narrower cell than on a page", async () => {
  const el = host();
  await act(async () => {
    widget.render({ model: kernel({ workspace: fixture }).model, el });
  });
  const asked = sizesAsked(mounted(el).css).join();
  expect(asked).toMatch(/width(: |<=)640px/);
  expect(asked).not.toMatch(/90[01]px/);
});

/** Turns of the wheel, by what is under the pointer, and which of them `graph` hears. */
function wheel(graph: Element) {
  const heard = vi.fn((e: Event) => e.preventDefault());
  graph.addEventListener("wheel", heard);
  let now = 1000;
  return (on: Element, after: number, init: WheelEventInit = {}) => {
    now += after;
    const event = new WheelEvent("wheel", {
      bubbles: true,
      composed: true,
      cancelable: true,
      ...init,
    });
    Object.defineProperty(event, "timeStamp", { value: now });
    heard.mockClear();
    on.dispatchEvent(event);
    return heard.mock.calls.length === 1;
  };
}

test("scrolling the notebook goes on past the graph, which zooms after a rest", async () => {
  const notebook = document.createElement("div");
  const el = document.createElement("div");
  notebook.append(el);
  document.body.append(notebook);
  await act(async () => {
    widget.render({ model: kernel({ workspace: fixture }).model, el });
  });
  const graph = el.shadowRoot!.querySelector(".graph-svg")!;
  const panel = el.shadowRoot!.querySelector(".sidebar")!;
  const turn = wheel(graph);
  const scroll = () => notebook.dispatchEvent(new Event("scroll"));
  /** As a browser sends them where nobody would cancel them. */
  const done = { cancelable: false };

  turn(notebook, 0);
  expect(turn(graph, 100)).toBe(false);
  expect(turn(graph, 300)).toBe(false);
  // Or the browser would zoom the whole page.
  expect(turn(graph, 100, { ctrlKey: true })).toBe(true);
  expect(turn(graph, 100)).toBe(false);
  expect(turn(graph, 500)).toBe(true);
  // What moves the notebook while the graph has the wheel is something else.
  scroll();
  expect(turn(graph, 100)).toBe(true);

  // From a panel to the graph, and from one that was at its end.
  turn(panel, 500, done);
  expect(turn(graph, 100)).toBe(true);
  turn(panel, 500, done);
  scroll();
  expect(turn(graph, 100)).toBe(false);

  // The notebook had scrolled already when this one came.
  expect(turn(graph, 500, done)).toBe(false);
  scroll();
  expect(turn(graph, 100)).toBe(false);
  expect(turn(graph, 500)).toBe(true);
});

test("an app that has the page to itself takes every turn of the wheel over its graph", async () => {
  const el = host();
  await act(async () => {
    mount(el, { workspace: fixture });
  });
  const turn = wheel(el.shadowRoot!.querySelector(".graph-svg")!);
  turn(document.body, 0);
  expect(turn(el.shadowRoot!.querySelector(".graph-svg")!, 100)).toBe(true);
});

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
    [...root.querySelectorAll<HTMLElement>(".chain-kind")].find((el) =>
      el.textContent?.startsWith("Reciprocated"),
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
  expect(saved(state).edits?.columnOps).toHaveLength(1);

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
  expect(state._work).toEqual({ edits: null });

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
  await vi.waitFor(async () => {
    await waited();
    expect(state.positions).toBeTruthy();
  });

  await waited();
  const places: Record<string, unknown> = {};
  for (const mark of el.shadowRoot!.querySelectorAll("[data-nodes] circle")) {
    const { id, x = NaN, y = NaN } = (mark as unknown as { __data__: GraphNode }).__data__;
    places[id] = { x: expect.closeTo(x, 1), y: expect.closeTo(y, 1) };
  }
  expect(Object.keys(places).sort()).toEqual(["ana", "ben", "cleo"]);
  expect(state.positions).toEqual(places);
  // Once to say that there are none so far, and once with all of them.
  expect(sent.filter((key) => key === "positions")).toHaveLength(2);
  // Heard by nobody on this end, or it would open the graph again each time.
  expect(watched).not.toContain("change:positions");
  await act(async () => close());
});

/** Where the nodes of a view are. */
function nodesOf(root: ShadowRoot) {
  const marks = [...root.querySelectorAll("[data-nodes] circle")];
  const nodes = marks.map((mark) => (mark as unknown as { __data__: GraphNode }).__data__);
  return Object.fromEntries(nodes.map(({ id, x, y }) => [id, { x, y }]));
}

test("a view that is opened again shows the graph as it was left, and that is no news", async () => {
  const state: Record<string, unknown> = {
    workspace: fixture,
    panels: ["sidebar", "table", "stats"],
    _opened: 1,
    _reported: 0,
  };
  const { model, put, sent } = kernel(state);
  const first = await cell(model);
  await first.lay("Circle");
  await first.press(() => first.button("Run"));
  await first.renameColumn("team", "squad");
  await act(async () => {
    const ben = [...first.root.querySelectorAll<SVGElement>("[data-nodes] circle")].find(
      (mark) => mark.getAttribute("data-id") === "ben",
    )!;
    ben.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await vi.waitFor(async () =>
    expect(Object.keys((await sent(), state.positions ?? {}) as object)).toHaveLength(3),
  );
  const left = JSON.parse(JSON.stringify(state));
  expect(left).toMatchObject({ selected_node: "ben", _view: { layout: "circle" } });

  const places = Object.fromEntries(
    Object.entries(left.positions as Record<string, { x: number; y: number }>).map(
      ([id, { x, y }]) => [id, { x: expect.closeTo(x, 1), y: expect.closeTo(y, 1) }],
    ),
  );
  const expectAsLeft = ({ root, layout }: Awaited<ReturnType<typeof cell>>) => {
    expect(layout()).toBe("Circle");
    expect(nodesOf(root)).toEqual(places);
    expect(root.querySelector(".node-details h3")?.textContent).toBe("ben");
    expect(root.querySelector(".sidebar")?.textContent).toContain("squad");
  };
  await put("height", "420px");
  expectAsLeft(first);
  const second = await cell(model);
  expectAsLeft(second);
  // As a notebook that was saved with its widgets, and has no kernel to ask.
  const alone = await cell(kernel(left).model);
  expectAsLeft(alone);
  await alone.close();
  expect(await sent(1_000)).toEqual([]);
  expect(JSON.parse(JSON.stringify(state))).toEqual({ ...left, height: "420px" });

  // What was done before is still known, whichever view goes on from there.
  await second.renameColumn("weight", "times");
  expect((await sent()).filter((m) => m.doc)).toHaveLength(1);
  expect(saved(state).doc.edges.columns.map((c) => c.name)).toEqual([
    "from",
    "to",
    "times",
    "squad",
  ]);
  expect(saved(state).computed).toEqual(left._work.computed);
  expect(saved(state).edits?.columnOps).toHaveLength(2);
  await second.close();
  await first.close();
});

test("a yes to pictures is for one view, and not for the graph it reports", async () => {
  const workspace = JSON.parse(fixture);
  const image = "https://pictures.example/ana.png";
  workspace.style.typeStyles = { column: "Id", styles: { ana: { image } } };
  const { model, put, sent } = kernel({
    workspace: JSON.stringify(workspace),
    _opened: 1,
    _reported: 0,
  });
  const fetched = (root: ShadowRoot) =>
    [...root.querySelectorAll("image")].map((el) => el.getAttribute("href"));
  const expectAsked = ({ root, button }: Awaited<ReturnType<typeof cell>>) => {
    expect(button("Load images")).toBeDefined();
    expect(fetched(root)).toEqual([]);
  };
  const first = await cell(model);
  expectAsked(first);
  // Nobody can answer before it is on the screen.
  await act(() => new Promise<void>((seen) => requestAnimationFrame(() => setTimeout(seen))));
  await first.press(() => first.button("Load images"));
  expect(fetched(first.root)).toEqual([image]);
  await sent();
  const second = await cell(model);
  expectAsked(second);
  await put("height", "420px");
  expectAsked(first);
  await second.close();
  await first.close();
});

test("a view that opens leaves alone what another one reports in the meantime", async () => {
  const state: Record<string, unknown> = {
    workspace: fixture,
    panels: ["sidebar"],
    _opened: 1,
    _reported: 0,
  };
  const { model, sent } = kernel(state);
  const first = await cell(model);
  await sent();
  await first.lay("Grid");
  const second = await cell(model);
  expect(second.layout()).toBe("Force");
  const places = () =>
    Object.fromEntries(
      Object.entries(nodesOf(first.root)).map(([id, { x = NaN, y = NaN }]) => [
        id,
        { x: expect.closeTo(x, 1), y: expect.closeTo(y, 1) },
      ]),
    );
  await vi.waitFor(async () => expect((await sent(), state.positions)).toEqual(places()));
  // Long enough for the layout of the other one to come to rest as well.
  await sent(1_500);
  expect(saved(state).layout).toBe("grid");
  expect(state.positions).toEqual(places());
  await first.close();
  await second.close();
});

test("a view that goes on after another was changed takes its own tables along", async () => {
  const state: Record<string, unknown> = {
    workspace: fixture,
    panels: ["sidebar", "table"],
    _opened: 1,
    _reported: 0,
  };
  const { model, sent } = kernel(state);
  const first = await cell(model);
  await sent();
  const second = await cell(model);
  await sent();
  await first.renameColumn("team", "squad");
  await sent();
  expect(saved(state).style.nodeColor).toBe("column:squad");

  await second.lay("Grid");
  expect((await sent()).some((m) => m.doc && m._view && m._work)).toBe(true);
  const { style, layout, doc, edits } = saved(state);
  expect([style.nodeColor, layout, edits]).toEqual(["column:team", "grid", null]);
  expect(doc.edges.columns.map((c) => c.name)).toContain("team");
  // The tables have gone out, and don't have to again.
  await second.lay("Circle");
  expect((await sent()).some((m) => m.doc)).toBe(false);
  await first.close();
  await second.close();
});

test("a view that has only some of the reports takes those, and sends the rest", async () => {
  const positions = { ana: { x: 0, y: 0 }, ben: { x: 100, y: 0 }, cleo: { x: 0, y: 100 } };
  const state: Record<string, unknown> = {
    workspace: fixture,
    positions,
    _opened: 1,
    _reported: 1,
  };
  const { model, sent } = kernel(state);
  const view = await cell(model);
  expect(nodesOf(view.root)).toEqual(positions);
  await sent();
  expect(saved(state)).toMatchObject({ layout: "force", positions });
  await view.close();

  // Those about a graph that Python has replaced are not for this one.
  const next = await cell(kernel({ ...state, workspace: other, _opened: 2 }).model);
  expect(nodesOf(next.root)).not.toEqual(positions);
  await next.close();
});

test("the places of one layout are not kept with another", async () => {
  const state: Record<string, unknown> = {
    workspace: JSON.stringify({
      ...JSON.parse(fixture),
      positions: { ana: { x: 0, y: 0 }, ben: { x: 100, y: 0 }, cleo: { x: 0, y: 100 } },
    }),
    panels: ["sidebar"],
    _opened: 1,
    _reported: 0,
  };
  const { model, sent } = kernel(state);
  const first = await cell(model);
  await sent();
  expect(state.positions).toMatchObject({ ben: { x: 100, y: 0 } });
  await first.lay("Grid");
  await sent();
  expect(saved(state)).toMatchObject({ layout: "grid", positions: {} });
  expect(state.positions).toEqual({});
  await first.close();

  // So a view opened now arranges the graph again, and says where it came to.
  const second = await cell(model);
  expect(second.layout()).toBe("Grid");
  await vi.waitFor(async () =>
    expect(Object.keys((await sent(), state.positions as object))).toHaveLength(3),
  );
  expect(state.positions).not.toMatchObject({ ben: { x: 100, y: 0 } });
  await second.close();
});
