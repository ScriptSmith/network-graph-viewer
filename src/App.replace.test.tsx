/**
 * @vitest-environment jsdom
 *
 * What a paste or a dropped file does to the graph that is open, in each of the
 * places that the app runs in. Only a page can reopen a graph, so the others ask
 * before they let one go.
 */
import { afterEach, beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import fixture from "../python/tests/fixtures/workspace.json?raw";
import App from "./App";
import { buildStandaloneHtml, MOUNT_ID } from "./lib/io/html";
import widget from "./widget";

/** A layout takes 300 frames to come to rest, and here nobody is watching them. */
vi.hoisted(() => {
  window.requestAnimationFrame = (draw) => window.setTimeout(() => draw(performance.now()), 1);
  window.cancelAnimationFrame = (frame) => window.clearTimeout(frame);
});

/** The apps that are out of view, and how the ones that want to know are told. */
const hidden = new WeakSet<Element>();
const watched = new Map<object, () => void>();

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  globalThis.IntersectionObserver = class {
    tell: IntersectionObserverCallback;
    constructor(tell: IntersectionObserverCallback) {
      this.tell = tell;
    }
    observe(app: Element) {
      const look = () => this.tell([{ isIntersecting: !hidden.has(app) }] as never, this as never);
      watched.set(this, look);
      setTimeout(() => watched.get(this)?.());
    }
    disconnect() {
      watched.delete(this);
    }
  } as never;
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
  const svg = globalThis.SVGElement.prototype as unknown as Record<string, unknown>;
  svg.getBBox ??= () => ({ x: 0, y: 0, width: 0, height: 0 });
  svg.getScreenCTM ??= () => null;
  svg.getComputedTextLength ??= () => 0;
  const root = globalThis.SVGSVGElement.prototype as unknown as Record<string, unknown>;
  const length = { baseVal: { value: 0 } };
  root.width ??= length;
  root.height ??= length;

  // jsdom has the element and not what a browser does with it.
  const before = new WeakMap<HTMLDialogElement, Element | null>();
  const dialog = HTMLDialogElement.prototype;
  dialog.showModal = function () {
    if (!this.isConnected) throw new Error("The element is not in a Document");
    before.set(this, (this.getRootNode() as ShadowRoot).activeElement ?? document.activeElement);
    this.open = true;
    this.querySelector("button")?.focus();
  };
  dialog.close = function () {
    if (!this.open) return;
    this.open = false;
    // It knows what had the focus only until it is taken off the page.
    if (this.isConnected) (before.get(this) as HTMLElement | null)?.focus();
    setTimeout(() => this.dispatchEvent(new Event("close")));
  };
});

afterEach(() => document.body.replaceChildren());

const host = () => document.body.appendChild(document.createElement("div"));

/** The notebook's end of a widget. */
function notebook(workspace: string) {
  const state: Record<string, unknown> = { workspace, panels: ["sidebar"], _opened: 1 };
  const handlers = new Map<string, () => void>();
  const el = host();
  const model = {
    get: (key: string) => state[key],
    set: (key: string, value: unknown) => void (state[key] = value),
    save_changes() {},
    on: (event: string, handler: () => void) => void handlers.set(event, handler),
    off() {},
  };
  return {
    state,
    open: async () => {
      let close!: () => void;
      await act(async () => void (close = widget.render({ model, el })));
      onTestFinished(() => act(async () => close()));
      return el.shadowRoot!;
    },
    /** Python sends another graph. */
    send: (next: string) =>
      act(async () => {
        state.workspace = next;
        state._opened = 2;
        handlers.get("change:workspace")!();
      }),
  };
}

async function exportedPage(workspace: string) {
  const html = buildStandaloneHtml({ workspace, bundle: "", title: "A graph" });
  const { body } = new DOMParser().parseFromString(html, "text/html");
  body.querySelector("script[type=module]")!.remove();
  document.body.replaceChildren(...body.children);
  // Its entry does all it does once, as it is loaded.
  vi.resetModules();
  await act(async () => void (await import("./standalone")));
  return document.getElementById(MOUNT_ID)!.shadowRoot!;
}

const places = [
  { place: "a widget", open: (workspace: string) => notebook(workspace).open() },
  { place: "an exported page", open: exportedPage },
];

/** What somebody does to the app, and what they see of it. */
function work(root: Document | ShadowRoot) {
  const wait = (ms = 5) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
  const until = (check: () => void) => vi.waitFor(async () => (await wait(), check()), 10_000);
  const give = (type: string, on: Element, values: object) =>
    act(async () => {
      const event = new Event(type, { bubbles: true, composed: true, cancelable: true });
      on.dispatchEvent(Object.assign(event, values));
    });
  const app = () => root.querySelector<HTMLElement>(".app")!;
  const dialog = () => root.querySelector("dialog");
  const nodes = () =>
    [...root.querySelectorAll("[data-nodes] circle")].map((n) => n.getAttribute("data-id"));
  const button = (name: string, within: ParentNode = root) =>
    [...within.querySelectorAll("button")].find((b) => b.textContent === name)!;
  return {
    app,
    wait,
    until,
    nodes,
    paste: (what: string | File = "from,to\nxia,yan\nyan,zoe") =>
      give("paste", root.activeElement ?? app(), {
        clipboardData:
          typeof what === "string"
            ? { getData: () => what, files: [] }
            : { getData: () => "", files: [what] },
      }),
    drop: (file: File) => give("drop", app(), { dataTransfer: { files: [file] } }),
    dragOver: (on: Element) => give("dragover", on, {}),
    /** From one element to another, or out of the window. */
    dragAway: (from: Element, to: Element | null) => give("dragleave", from, { relatedTarget: to }),
    question: () => dialog()?.querySelector("p")?.textContent ?? null,
    /** Wait for a question, and for the frame and the timer after which it can be answered. */
    asks: async (question: string) => {
      await until(() => expect(dialog()?.querySelector("p")?.textContent).toBe(question));
      await wait();
      await wait();
    },
    shows: (...ids: string[]) => until(() => expect(nodes()).toEqual(ids)),
    /** Long enough for a question, where none should come. */
    settles: () => wait(100),
    answer: (name: string) => act(async () => button(name, dialog()!).click()),
    /** A click that was made at `time` and had to wait. */
    lateClick: (on: Element, time: number) =>
      act(async () => {
        const click = new MouseEvent("click", { bubbles: true, composed: true });
        Object.defineProperty(click, "timeStamp", { value: time });
        on.dispatchEvent(click);
      }),
    dialog,
    /** Behind another tab of the notebook, or back from there. */
    hide: (isHidden = true) =>
      act(async () => {
        if (isHidden) hidden.add(app());
        else hidden.delete(app());
        for (const look of watched.values()) look();
      }),
    /** A press of a key, with what a browser makes of it in a dialog. */
    key: (key: string, init: KeyboardEventInit = {}) =>
      act(async () => {
        const event = { key, bubbles: true, composed: true, cancelable: true, ...init };
        const target = root.activeElement ?? app();
        const goesOn = target.dispatchEvent(new KeyboardEvent("keydown", event));
        if (key === "Escape") dialog()?.close();
        else if (key === "Enter" && goesOn && target.matches("button"))
          (target as HTMLElement).click();
      }),
    addFilter: async () => {
      await act(async () => button("Add filter").click());
      await act(async () => button("Degree").click());
    },
    undoes: () => root.querySelector(".toolbar [aria-label^=Undo]")?.getAttribute("aria-label"),
    focused: () => root.activeElement,
    alert: () => root.querySelector("[role=alert]")?.textContent ?? null,
    button,
  };
}

const csv = (rows: string, name = "new.csv") => new File([`from,to\n${rows}`], name);

/** A file that is read only once it is told to. */
function slow(file: File) {
  const read = file.arrayBuffer.bind(file);
  let finish = () => {};
  const gate = new Promise<void>((done) => (finish = done));
  file.arrayBuffer = async () => (await gate, read());
  return { file, finish: () => act(async () => finish()) };
}

const OLD = ["ana", "ben", "cleo"];
const LOSES = "will open in its place, and any changes you have made will be lost.";
const PASTE = `The pasted data ${LOSES}`;
const DROP = `"new.csv" ${LOSES}`;
const KEEP = "Keep this graph";
const REPLACE = "Replace the graph";

describe.each(places)("$place", ({ open }) => {
  test("a paste that would replace the graph asks, and a no leaves all as it was", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    await it.addFilter();
    const fit = it.button("Fit");
    const look = it.app().className;
    for (const no of ["Enter", "Escape", KEEP]) {
      await act(async () => fit.focus());
      await it.paste();
      await it.asks(PASTE);
      expect(it.focused()).toBe(it.button(KEEP));
      // Nor do the app's keys reach what the dialog hides.
      await it.key("h");
      await it.key("z", { ctrlKey: true });
      await (no === KEEP ? it.answer(KEEP) : it.key(no));
      await it.settles();
      expect(it.question()).toBeNull();
      expect(it.nodes()).toEqual(OLD);
      expect(it.undoes()).toBe("Undo adding a filter");
      expect(it.app().className).toBe(look);
      expect(it.focused()).toBe(fit);
    }
    await it.key("/");
    expect(it.focused()).toBe(it.app().querySelector(".node-search-input"));
  });

  test("the keys go on to the app if what had the focus can't have it back", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    await it.addFilter();
    // Given in place of the button that the click took away, and only until it is left.
    await it.until(() => expect(it.focused()).toBe(it.app().querySelector("[data-holds-focus]")));
    await it.paste();
    await it.asks(PASTE);
    await it.key("Escape");
    await it.settles();
    expect(it.question()).toBeNull();
    expect(it.focused()).toBe(it.app());
  });

  test("a yes opens what was pasted", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    await it.paste();
    await it.asks(PASTE);
    await it.answer(REPLACE);
    await it.shows("xia", "yan", "zoe");
    expect(it.question()).toBeNull();
  });

  test("a dropped file is asked about by its name", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    document.body.append(document.createElement("textarea"));
    await act(async () => document.querySelector("textarea")!.focus());
    await it.drop(csv("xia,yan"));
    await it.asks(DROP);
    await it.key("Escape");
    await it.settles();
    expect(it.nodes()).toEqual(OLD);
    // It was dropped on the app, so the keys are for the app.
    expect(it.focused()).toBe(it.app());

    await it.addFilter();
    await it.drop(csv("xia,yan"));
    await it.asks(DROP);
    await it.answer(REPLACE);
    await it.shows("xia", "yan");
  });

  test("a file on the clipboard is asked about too, with what can't be seen in its name", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    await it.paste(csv("xia,yan", "a\u202eb.csv"));
    await it.asks(`"a\\u202eb.csv" ${LOSES}`);
    expect(it.dialog()!.querySelector("mark")!.textContent).toBe("\\u202e");
    await it.answer(REPLACE);
    await it.shows("xia", "yan");
  });

  test("a graph file on the clipboard opens as it does when it is dropped", async () => {
    const it = work(await open("{"));
    await it.paste(new File(["graph { xia -- yan }"], "New.DOT"));
    await it.shows("xia", "yan");
  });

  test("a click from before the question could be seen is no answer to it", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    const before = performance.now();
    await it.paste();
    await it.asks(PASTE);
    for (const on of [it.button(KEEP), it.button(REPLACE), it.dialog()!]) {
      await it.lateClick(on, before);
      await it.settles();
      expect(it.question()).toBe(PASTE);
      expect(it.nodes()).toEqual(OLD);
    }
    await it.lateClick(it.dialog()!, performance.now());
    await it.settles();
    expect(it.question()).toBeNull();
    expect(it.nodes()).toEqual(OLD);
  });

  test("the question waits until the app can be seen", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    const shown = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    onTestFinished(() => shown.mockRestore());
    await it.hide();
    await it.drop(csv("xia,yan"));
    await it.settles();
    expect(it.dialog()).toBeNull();
    expect(shown).not.toHaveBeenCalled();
    expect(it.nodes()).toEqual(OLD);
    await it.hide(false);
    await it.asks(DROP);

    // To go out of view is no answer, and a click from before then isn't either.
    const before = performance.now();
    await it.hide();
    await it.settles();
    expect(it.dialog()).toBeNull();
    await it.hide(false);
    await it.asks(DROP);
    expect(it.focused()).toBe(it.button(KEEP));
    await it.lateClick(it.button(REPLACE), before);
    expect(it.nodes()).toEqual(OLD);
    await it.answer(REPLACE);
    await it.shows("xia", "yan");
  });

  test("an app that is taken off the page with the question on its way asks once it is back", async () => {
    const root = await open(fixture);
    const it = work(root);
    await it.shows(...OLD);
    const late = slow(csv("xia,yan"));
    await it.drop(late.file);
    const { host } = root as ShadowRoot;
    const page = host.parentNode!;
    host.remove();
    // The question comes before the word that the app is out of view.
    await late.finish();
    await it.settles();
    await it.hide();
    page.append(host);
    await it.hide(false);
    await it.asks(DROP);
    expect(it.dialog()!.open).toBe(true);
    await it.answer(KEEP);
    await it.settles();
    expect(it.nodes()).toEqual(OLD);
  });

  test("a file that is dragged over the app and away again leaves no sign", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    const stage = it.app().querySelector(".stage")!;
    const veil = () => it.app().querySelector(".drop-veil");
    await it.dragOver(stage);
    expect(veil()).not.toBeNull();
    await it.dragAway(stage, it.app().querySelector(".sidebar"));
    expect(veil()).not.toBeNull();
    await it.dragAway(stage, document.body);
    expect(veil()).toBeNull();

    await it.dragOver(stage);
    await it.dragAway(stage, null);
    expect(veil()).toBeNull();
  });

  test("with no graph open there is nothing to ask about", async () => {
    const it = work(await open("{"));
    await it.paste();
    await it.shows("xia", "yan", "zoe");
    expect(it.question()).toBeNull();

    const other = work(await open("{"));
    await other.drop(csv("mia,noa"));
    await other.shows("mia", "noa");
    expect(other.question()).toBeNull();
  });

  test("what can't be read is an error and no question", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    for (const give of [() => it.paste('{"no'), () => it.drop(new File(['{"no'], "new.json"))]) {
      await give();
      await it.until(() => expect(it.alert()).toContain("is not valid JSON"));
      expect(it.question()).toBeNull();
      await act(async () =>
        it.app().querySelector<HTMLElement>("[aria-label='Dismiss error']")!.click(),
      );
    }
    expect(it.nodes()).toEqual(OLD);
  });

  test("what can't be read ends the question about what came before it, and no other", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    for (const give of [() => it.paste('{"no'), () => it.drop(new File(['{"no'], "new.json"))]) {
      await it.paste();
      await it.asks(PASTE);
      await give();
      await it.until(() => expect(it.alert()).toContain("is not valid JSON"));
      expect(it.dialog()).toBeNull();
      expect(it.nodes()).toEqual(OLD);
    }
    const early = slow(new File(['{"no'], "slow.json"));
    await it.drop(early.file);
    await it.paste();
    await it.asks(PASTE);
    await early.finish();
    await it.settles();
    expect(it.question()).toBe(PASTE);
  });

  test("the question is about what was pasted or dropped last", async () => {
    const it = work(await open(fixture));
    await it.shows(...OLD);
    const early = slow(csv("mia,noa", "slow.csv"));
    await it.drop(early.file);
    await it.paste();
    await it.asks(PASTE);
    await act(async () => it.button(REPLACE).focus());
    await it.drop(csv("xia,yan"));
    await it.asks(DROP);
    expect(it.focused()).toBe(it.button(KEEP));
    await early.finish();
    await it.settles();
    expect(it.question()).toBe(DROP);
    await it.answer(REPLACE);
    await it.shows("xia", "yan");
    expect(it.question()).toBeNull();
  });
});

test.each([
  { place: "an exported page", open: exportedPage, asks: true },
  { place: "a widget", open: places[0].open, asks: false },
])("$place asks before it is left with changes in it: $asks", async ({ open, asks }) => {
  const listens = vi.spyOn(window, "addEventListener");
  onTestFinished(() => listens.mockRestore());
  const it = work(await open(fixture));
  const leaving = () => {
    const event = new Event("beforeunload", { cancelable: true });
    // Only what this one listens with, since a page is never taken down.
    for (const [type, listener] of listens.mock.calls)
      if (type === "beforeunload") (listener as EventListener)(event);
    return event.defaultPrevented;
  };
  await it.shows(...OLD);
  expect(leaving()).toBe(false);
  await it.addFilter();
  expect(leaving()).toBe(asks);
});

test("a notebook keeps the graph it has until the user says yes", async () => {
  const { open, state } = notebook(fixture);
  const it = work(await open());
  await it.shows(...OLD);
  await it.until(() => expect(state.positions).toBeTruthy());
  await it.wait(300);
  const held = { ...state };
  await it.paste();
  await it.asks(PASTE);
  await it.key("Enter");
  await it.wait(350);
  expect({ ...state, _touched: held._touched }).toEqual(held);

  await it.paste();
  await it.asks(PASTE);
  await it.answer(REPLACE);
  await it.until(() => expect(JSON.stringify(state.doc)).toContain("xia"));
});

test("a graph that Python sends takes the question along with the graph it was about", async () => {
  const { open, send } = notebook(fixture);
  const root = await open();
  const it = work(root);
  await it.shows(...OLD);
  const late = slow(csv("mia,noa"));
  await it.drop(late.file);
  await it.paste();
  await it.asks(PASTE);
  await send(fixture.replaceAll("cleo", "zed"));
  await it.shows("ana", "ben", "zed");
  await late.finish();
  await it.settles();
  expect(it.question()).toBeNull();
  expect(it.nodes()).toEqual(["ana", "ben", "zed"]);
});

test("a page doesn't ask, since it can reopen the graph", async () => {
  const el = host();
  const root = createRoot(el);
  await act(async () => root.render(<App />));
  onTestFinished(() => act(async () => root.unmount()));
  const it = work(document);
  await it.paste("from,to\nana,ben");
  await it.shows("ana", "ben");
  await it.addFilter();
  await it.paste();
  await it.shows("xia", "yan", "zoe");
  expect(it.question()).toBeNull();
  expect(it.button("Reopen")).toBeDefined();

  await it.addFilter();
  await it.drop(csv("mia,noa"));
  await it.shows("mia", "noa");
  expect(it.question()).toBeNull();
  expect(it.button("Reopen")).toBeDefined();
});
