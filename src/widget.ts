/**
 * The Jupyter widget.
 *
 * anywidget loads this module and calls `render` once per view. Everything
 * about mounting is `embed.tsx`'s problem; this is only the wiring between the
 * app's callbacks and the traitlets on the Python side, and the one rule that
 * wiring has to keep: what comes back from the browser must never be echoed
 * out again, or the two ends will talk past each other forever.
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

/** What a view reports. `_reported` says which workspace all of it is about. */
const REPORTS = ["doc", "positions", "selected_node", "_work", "_view"];

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function list(value: unknown): never[] {
  // `mount` checks the members against the names it knows; this only has to
  // guarantee it is handing over an array.
  return (Array.isArray(value) ? value : []) as never[];
}

export default {
  render({ model, el }: RenderContext) {
    let handle: EmbedHandle | null = null;

    const open = () => {
      handle?.destroy();
      // Said with each report, since another workspace may be on its way here.
      const opened = model.get("_opened");
      const report = (values: Record<string, unknown>) => {
        // The first about a workspace says what there is of everything, if only
        // that it is nothing. ipywidgets sends what is not as it was before, and
        // puts it into one message with what is still waiting to go, so a value
        // of the last workspace would be missed here or taken for one of this.
        // Setting it to something else first is what makes it send a null again.
        if (model.get("_reported") !== opened) {
          for (const key of REPORTS) {
            model.set(key, undefined);
            model.set(key, null);
          }
        }
        for (const [key, value] of Object.entries(values)) model.set(key, value);
        model.set("_reported", opened);
        model.save_changes();
      };
      handle = mount(el, {
        workspace: str(model.get("workspace")),
        height: str(model.get("height")),
        panels: list(model.get("panels")),
        theme: str(model.get("theme")) as never,
        renderer: str(model.get("renderer")) as never,
        appUrl: str(model.get("app_url")),
        onSelect: (selected_node) => report({ selected_node }),
        onChange: ({ tables, view }) => {
          const { doc, ...work } = tables ?? {};
          // In one message. Between two, a graph could be saved with a column
          // renamed in one and not yet in the other.
          report({ ...(tables && { doc, _work: work }), ...(view && { _view: view }) });
        },
        onPositions: (positions) => report({ positions }),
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
      handle?.destroy();
    };
  },
};
