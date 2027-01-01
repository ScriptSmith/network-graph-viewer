import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { HeaderAnchor, HeaderPopover } from "../useHeaderPopover";
import { activeWithin, listen, usePortalTarget, useRootNode } from "../RootContext";

interface HeaderPanelProps {
  popover: HeaderPopover;
  width: number;
  className: string;
  /** A cap of the panel's own, under whatever the window allows it. */
  maxHeight?: number;
  children: ReactNode;
}

/** What Tab stops at in a panel. A group of radio buttons is one stop, at the chosen one. */
function tabStops(panel: HTMLElement): HTMLElement[] {
  const all = panel.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea");
  return [...all].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(":disabled") &&
      !(el instanceof HTMLInputElement && el.type === "radio" && !el.checked),
  );
}

/**
 * The panel itself: hung off the body, dismissed by anything outside it. It
 * exists only while it is open, so its listeners go up once when it opens
 * rather than being torn down and put back as the table moves underneath.
 */
export function HeaderPanel({ popover, width, className, maxHeight, children }: HeaderPanelProps) {
  if (popover.anchor === null) return null;
  return (
    <Panel
      popover={popover}
      anchor={popover.anchor}
      width={width}
      className={className}
      maxHeight={maxHeight}
    >
      {children}
    </Panel>
  );
}

function Panel({
  popover: { buttonRef, homeRef, byKeyRef, close, reanchor },
  anchor,
  width,
  className,
  maxHeight,
  children,
}: HeaderPanelProps & { anchor: HeaderAnchor }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const root = useRootNode();
  const portalTarget = usePortalTarget();

  // Before the panel is taken out of the page, which would leave the focus on
  // nothing. A press elsewhere goes on to take it from there.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const home = homeRef.current;
    if (byKeyRef.current && panel !== null) tabStops(panel)[0]?.focus();
    return () => {
      if (panel?.contains(activeWithin(root))) home?.focus({ preventScroll: true });
    };
  }, [byKeyRef, homeRef, root]);

  useEffect(() => {
    const dismiss = (e: Event) => {
      const target = e.target;
      if (!(target instanceof Node)) return close();
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      // Round inside the panel, since what is next to it on the page is
      // nothing that it has to do with.
      const panel = panelRef.current;
      if (e.key !== "Tab" || panel === null) return;
      const stops = tabStops(panel);
      const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
      if (edge === undefined || activeWithin(root) !== edge) return;
      e.preventDefault();
      (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
    };
    const offPointer = listen(root, "pointerdown", dismiss);
    const offKey = listen(root, "keydown", onKeyDown);
    // Capturing, so scrolling the table itself counts and the panel keeps up
    // with the header it belongs to rather than being left behind by it.
    window.addEventListener("scroll", reanchor, true);
    window.addEventListener("resize", reanchor);
    return () => {
      offPointer();
      offKey();
      window.removeEventListener("scroll", reanchor, true);
      window.removeEventListener("resize", reanchor);
    };
  }, [buttonRef, close, reanchor, root]);

  // Hung off the root rather than the header cell: the sticky header carries a
  // stacking context of its own, and inside it no z-index can lift the panel
  // over the buttons that ride the edges of the pane.
  return createPortal(
    <div
      ref={panelRef}
      className={className}
      style={{
        left: anchor.left,
        top: anchor.top,
        bottom: anchor.bottom,
        width,
        maxHeight: Math.min(anchor.maxHeight, maxHeight ?? Infinity),
      }}
    >
      {children}
    </div>,
    portalTarget,
  );
}
