/**
 * Mounting the app inside something else.
 *
 * `main.tsx` puts the app on a page it owns outright. This puts it in an
 * element belonging to a host that owns a great deal else, so the whole thing
 * goes in a shadow root: the styles here stay off the host's page, the host's
 * styles stay off ours, and the listeners the app hangs on its root stop at
 * the boundary rather than swallowing every key pressed in a notebook cell.
 *
 * The graph arrives as workspace text rather than as a file or a link, and the
 * changes go back out through callbacks. Nothing here knows about notebooks.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Inlined rather than emitted beside the bundle: the shadow root needs the
// stylesheet as text, and a host that loaded one file should not have to know
// there was a second.
import css from "./index.css?inline";
import App, { type EmbedProps } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { RootContext } from "./RootContext";
import { parseWorkspace, type Position, type Workspace } from "./lib/io";
import { isThemePreference, type ThemePreference } from "./lib/hostTheme";
import { isRendererId, type RendererId } from "./render";
import { NARROW } from "./narrow";
import { PANELS, type Panel } from "./types";

export interface EmbedOptions {
  /** The workspace to open, as the `.ngv.json` text a host writes. */
  workspace?: string;
  /** How tall to make the mount. Any CSS length; the default suits a cell. */
  height?: string;
  /**
   * Up to how wide a mount, in pixels, a panel fills all of it rather than standing
   * beside the graph. As on a page by default.
   */
  narrow?: number;
  /**
   * Which panels start open. None of them by default: a cell is not a window,
   * and the graph is what the cell is for. The stage's edge tabs put any of
   * them back, and they say which is which while they are closed.
   */
  panels?: Panel[];
  /**
   * "auto" reads the host's own colour scheme and keeps following it, which is
   * the default: a dark widget in a light notebook reads as a bug.
   */
  theme?: ThemePreference;
  /**
   * Which painter draws the marks: "svg", "canvas" or "webgl". The host knows
   * how big a graph it is handing over; the View menu can still change it.
   */
  renderer?: RendererId;
  /**
   * Where the app is served from, so a link copied out of the host points at
   * the app rather than at whatever page it was running in.
   */
  appUrl?: string;
  /**
   * Whether the page is there for this alone, as an exported one is. A notebook has the
   * graph as well, and asks for itself when it is closed.
   */
  alone?: boolean;
  /** The node that is selected to begin with. */
  selected?: string;
  onSelect?: (node: string | null) => void;
  /** What has changed, once it stops changing: the tables, how they are shown, or both. */
  onChange?: EmbedProps["onChange"];
  /** Where every node is, each time the layout comes to rest or an edit is made. */
  onPositions?: (positions: Record<string, Position>) => void;
}

export interface EmbedHandle {
  /** Unmount and give the element back in the state it was handed over in. */
  destroy(): void;
}

const DEFAULT_HEIGHT = "700px";

/**
 * The stylesheet, going by the size of the mount wherever it asks for that of the
 * window. A cell can be a narrow or a low one in a window that is neither. In a low
 * one the table may take more of the height than in a low window, or a cell of 300
 * pixels would show a single row of it.
 */
export function sizedByMount(styles: string, narrow = NARROW): string {
  return styles
    .replace(
      /@media([^{]*\b(?:width|height)\b[^{]*)\{/g,
      (_, size: string) =>
        `@container app${size
          .replace(`${NARROW}px`, `${narrow}px`)
          .replace(`${NARROW + 1}px`, `${narrow + 1}px`)}{`,
    )
    .replace("40dvh", "60cqh")
    .replace(/(\d)dvh\b/g, "$1cqh");
}

/**
 * A host's workspace text, or the reason it could not be read. Thrown out of
 * `mount` this would leave the cell holding nothing at all, with the reason
 * only in the browser console, which is not where the person who called
 * `show()` is looking.
 */
function readWorkspace(text: string | undefined): { workspace?: Workspace; error?: string } {
  if (!text) return {};
  try {
    return { workspace: parseWorkspace(text, "Graph").workspace };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "That workspace could not be read." };
  }
}

export function mount(el: HTMLElement, options: EmbedOptions = {}): EmbedHandle {
  // A host may render into the same element more than once, and a second
  // `attachShadow` on one element throws.
  const shadow = el.shadowRoot ?? el.attachShadow({ mode: "open" });
  shadow.replaceChildren();

  const style = document.createElement("style");
  // Beside others, as in an HBox, a mount takes a share. It has no width of its own.
  style.textContent = `:host { flex-grow: 1 }\n${sizedByMount(css, options.narrow)}`;

  const container = document.createElement("div");
  // The app sizes itself to the viewport as a page and to this as an embed.
  // What is no length at all, such as "300", is not taken, and leaves the default.
  container.style.height = DEFAULT_HEIGHT;
  if (options.height !== undefined) container.style.height = options.height;
  container.style.setProperty("--app-height", "100%");
  // "auto", or a share of a height that the host doesn't have, is the default too. In
  // a grid the app gets all of it, and no more where its panels are higher.
  container.style.containIntrinsicHeight = DEFAULT_HEIGHT;
  container.style.display = "grid";
  container.style.grid = "minmax(0, 1fr) / minmax(0, 1fr)";
  container.style.container = "app / size";
  container.dataset.narrow = String(options.narrow ?? NARROW);

  shadow.append(style, container);

  const opened = readWorkspace(options.workspace);
  const embed: EmbedProps = {
    initial: opened.workspace,
    initialError: opened.error,
    appUrl: options.appUrl,
    alone: options.alone,
    // Both come across a language boundary, so neither is trusted to be one of
    // the words it is supposed to be.
    panels: (options.panels ?? []).filter((p): p is Panel => PANELS.includes(p)),
    theme: isThemePreference(options.theme) ? options.theme : "auto",
    renderer: isRendererId(options.renderer) ? options.renderer : undefined,
    selected: options.selected,
    onSelect: options.onSelect,
    onChange: options.onChange,
    onPositions: options.onPositions,
  };

  const root = createRoot(container);
  root.render(
    <StrictMode>
      <RootContext.Provider value={shadow}>
        {/* Embedded there is no address bar to clear, so what the remount has
            to be rid of is the workspace the host handed over: `embed` is ours
            and the element holding it is about to be mounted again, which is
            the whole of why dropping the field here is enough. */}
        <ErrorBoundary
          onReset={() => {
            delete embed.initial;
          }}
        >
          <App embed={embed} />
        </ErrorBoundary>
      </RootContext.Provider>
    </StrictMode>,
  );

  return {
    destroy() {
      root.unmount();
      shadow.replaceChildren();
    },
  };
}
