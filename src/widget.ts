/**
 * The Jupyter widget.
 *
 * anywidget loads this module and calls `render` once per view. Everything
 * about mounting is `embed.tsx`'s problem; this is only the wiring between the
 * app's callbacks and the traitlets on the Python side, and the one rule that
 * wiring has to keep: what comes back from the browser must never be echoed
 * out again, or the two ends will talk past each other forever.
 *
 * What the notebook holds is the graph as the view that was changed last shows
 * it, all of it. Two views of one widget don't follow each other, so a view that
 * is changed after another sends whatever it shows differently, down to the
 * tables. Which one was changed last goes by `_touched`: when somebody last did
 * something in the view that reported last. A view that nobody has touched since
 * then keeps to itself what its layout comes to.
 *
 * A view opens the graph as the notebook holds it, or as Python sent it if no
 * view has reported on it. It reads that from this end's copy of the model, which
 * is also what a notebook saved with its widgets still has when no kernel is
 * running.
 */
import { mount, type EmbedHandle } from "./embed";

interface Model {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  save_changes(): void;
  on(event: string, handler: () => void): void;
  off(event: string, handler: () => void): void;
}

interface RenderContext {
  model: Model;
  el: HTMLElement;
}

/**
 * What a view reports. `_reported` says which workspace all of it is about. In
 * widget.py, `_replace` lets go of each of these when another workspace is set and
 * `set_state` drops those about an earlier one, so a new one goes in there too.
 */
const REPORTS = ["doc", "positions", "selected_node", "_work", "_view"];

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function list(value: unknown): never[] {
  // `mount` checks the members against the names it knows; this only has to
  // guarantee it is handing over an array.
  return (Array.isArray(value) ? value : []) as never[];
}

type Reports = Record<string, unknown>;

/**
 * The reports laid over the workspace that Python sent, as `to_json` in widget.py
 * does it. They may be there only in part, since the places come later than the
 * tables.
 */
function lastSeen(sent: string | undefined, reports: Reports): string | undefined {
  const { doc, positions, _work, _view } = reports as Record<string, object | null>;
  const whole = doc && _work && _view;
  if (!whole && !(sent && (doc || positions))) return sent;

  const workspace = JSON.parse(sent ?? "{}");
  return JSON.stringify({
    ...(whole ? { ..._view, ..._work, positions: workspace.positions } : workspace),
    ...(doc && { doc }),
    ...(positions && { positions }),
  });
}

/**
 * What can't be missing when somebody does something in a view. A slider that is
 * set through the accessibility interface has `input` alone.
 */
const TOUCHES = ["pointerdown", "pointerup", "keydown", "click", "input", "drop"];

/**
 * Jupyter's own shortcuts are caught on their way down the page, before anything
 * in here hears of the key, and all that Jupyter sees of the field it was typed in
 * is the element around the app. So without this, D typed twice in the search field
 * deletes the cell.
 */
const NO_SHORTCUTS = "data-lm-suppress-shortcuts";

/** The one shortcut that is still the notebook's, or the browser would save the page. */
const isSave = (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s";

/**
 * Less than on a page. Cells are often narrower than a window is, and a click on a
 * node brings out the details, which should not cover the graph while there is room
 * for both.
 */
const NARROW = 640;

/** How long the wheel rests, in milliseconds, before it can mean something else. */
const WHEEL_REST = 400;

/**
 * Let whoever scrolls the notebook go on past the graph, which takes the wheel to
 * zoom. What a turn of the wheel began on has all of it until it rests. One that
 * began in the widget is the notebook's after all if the notebook scrolls and the
 * graph didn't take it: a panel was at its end, or the notebook had scrolled the
 * widget under the pointer before the first of it was heard of here. That first one
 * can't be cancelled. With Ctrl it is always the graph's, or the browser would zoom
 * the whole page.
 */
function letScrollPass(el: HTMLElement): () => void {
  const page = el.ownerDocument;
  let first: WheelEvent | null = null;
  let last = -Infinity;
  let isOurs = true;
  const onWheel = (e: WheelEvent) => {
    if (e.timeStamp - last > WHEEL_REST) {
      first = e;
      isOurs = e.composedPath().includes(el);
    }
    last = e.timeStamp;
  };
  const onScroll = (e: Event) => {
    if (!first?.defaultPrevented && (e.target as Node).contains(el)) isOurs = false;
  };
  const onMount = (e: WheelEvent) => {
    if (e.ctrlKey || (isOurs && (e !== first || e.cancelable))) return;
    e.stopPropagation();
  };
  page.addEventListener("wheel", onWheel, { capture: true, passive: true });
  page.addEventListener("scroll", onScroll, true);
  el.addEventListener("wheel", onMount, { capture: true, passive: true });
  return () => {
    page.removeEventListener("wheel", onWheel, true);
    page.removeEventListener("scroll", onScroll, true);
    el.removeEventListener("wheel", onMount, true);
  };
}

export default {
  render({ model, el }: RenderContext) {
    let handle: EmbedHandle | null = null;
    /** When somebody last did something in this view, or in the one it goes on from. */
    let touched = 0;
    /** To report a change that was made here after another view was touched. */
    let catchUp: (() => void) | null = null;
    const touch = () => {
      touched = Date.now();
      catchUp?.();
    };
    for (const event of TOUCHES) el.addEventListener(event, touch, true);

    const passSave = (e: KeyboardEvent) => {
      if (isSave(e) && el.parentElement?.dispatchEvent(new KeyboardEvent(e.type, e)) === false)
        e.preventDefault();
    };
    el.setAttribute(NO_SHORTCUTS, "true");
    el.addEventListener("keydown", passSave, true);
    const stopLettingPass = letScrollPass(el);

    const open = () => {
      handle?.destroy();
      // Said with each report, since another workspace may be on its way here.
      const opened = model.get("_opened");
      const isReported = () => model.get("_reported") === opened;
      const lastTouched = () => Number(model.get("_touched") ?? 0);
      touched = isReported() ? lastTouched() : 0;
      /** What this view shows, by the key that it is reported under. */
      const own: Reports = {};
      for (const key of REPORTS) own[key] = (isReported() && model.get(key)) || null;
      // The app says what it shows once it has opened a graph. That is no news if
      // the graph is as it was reported before and nobody has touched it yet.
      const known = Boolean(own.doc && own._work && own._view);
      const before = touched;
      let heard = false;
      const isNews = () => heard || !known || touched !== before;
      catchUp = null;

      const report = (values: Reports, changed: boolean) => {
        Object.assign(own, values);
        if (own.doc === null) return;
        if (isReported() && touched < lastTouched()) {
          if (changed) catchUp = () => report({}, true);
          return;
        }
        catchUp = null;
        // The first about a workspace says what there is of everything, if only
        // that it is nothing. ipywidgets sends what is not as it was before, and
        // puts it into one message with what is still waiting to go, so a value
        // of the last workspace would be missed here or taken for one of this.
        // Setting it to something else first is what makes it send a null again.
        if (!isReported()) for (const key of REPORTS) model.set(key, undefined);
        for (const key of REPORTS) if (own[key] !== model.get(key)) model.set(key, own[key]);
        model.set("_touched", touched);
        model.set("_reported", opened);
        model.save_changes();
      };
      handle = mount(el, {
        workspace: lastSeen(str(model.get("workspace")), own),
        selected: str(own.selected_node),
        height: str(model.get("height")),
        narrow: NARROW,
        panels: list(model.get("panels")),
        theme: str(model.get("theme")) as never,
        renderer: str(model.get("renderer")) as never,
        appUrl: str(model.get("app_url")),
        onSelect: (selected_node) => {
          if (isNews()) report({ selected_node }, heard);
        },
        onChange: ({ tables, view, positions }) => {
          const { doc, ...work } = tables ?? {};
          // In one message. Between two, a graph could be saved with a column
          // renamed in one and not yet in the other.
          const values = {
            ...(tables && { doc, _work: work }),
            ...(view && { _view: view }),
            ...(positions && { positions }),
          };
          if (isNews()) report(values, heard);
          heard = true;
        },
        onPositions: (positions) => report({ positions }, false),
      });
    };

    // Anything that changes what is mounted rebuilds the view. What this end
    // reports is deliberately absent: reopening on that would restart the app
    // on every edit.
    const watched = ["workspace", "height", "panels", "theme", "renderer"];
    for (const key of watched) model.on(`change:${key}`, open);
    open();

    return () => {
      for (const key of watched) model.off(`change:${key}`, open);
      for (const event of TOUCHES) el.removeEventListener(event, touch, true);
      el.removeEventListener("keydown", passSave, true);
      el.removeAttribute(NO_SHORTCUTS);
      stopLettingPass();
      handle?.destroy();
    };
  },
};
