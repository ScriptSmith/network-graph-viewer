import { useEffect, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { listen, usePortalTarget, useRootNode } from "../RootContext";

/** How long a finger rests on something before it is asking what that does. */
const HOLD_MS = 500;
/** How far it may wander meanwhile. More is a scroll or a drag. */
const SLACK = 10;
/** Room for a few lines above what is held, or else they go below it. */
const ROOM = 90;

interface Hint {
  text: string;
  style: CSSProperties;
}

/**
 * What a hold is asking about. That is nothing for a field, where a hold is for
 * its text, or for a button that only has a `title` around it, like the "Drag
 * to move" of the toolbar.
 */
function titled(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  if (target.closest("select, textarea, input:not([type=checkbox], [type=radio])")) return null;
  const near = target.closest("[title], button, a, label, summary, [data-no-drag]");
  return near?.getAttribute("title") ? near : null;
}

/** On the side of the window that the element is on, so that it can't run out of it. */
function beside(element: Element): CSSProperties {
  const box = element.getBoundingClientRect();
  return {
    ...(box.top > ROOM
      ? { bottom: window.innerHeight - box.top + 8 }
      : { top: Math.min(box.bottom + 8, window.innerHeight - ROOM) }),
    ...(box.left + box.right < window.innerWidth
      ? { left: Math.max(12, box.left) }
      : { right: Math.max(12, window.innerWidth - box.right) }),
  };
}

/**
 * Shows a `title` to a finger that is held on it, since only a mouse gets to
 * see one otherwise. Once for the whole app, so that a control is explained in
 * one place, its `title`, whatever it is pointed at with.
 *
 * The text stays until the next touch, and letting go doesn't press what was
 * held. A screen reader has the `title` itself, so this is kept from it. A
 * warning that somebody has to see before they press isn't left to this: it is
 * on the page as well, marked `touch-only`.
 */
export function HoldHint() {
  const root = useRootNode();
  const [hint, setHint] = useState<Hint | null>(null);

  useEffect(() => {
    let timer: number | undefined;
    let held: Element | null = null;
    let shown = false;
    let from = { x: 0, y: 0 };

    const show = () => {
      window.clearTimeout(timer);
      if (held === null || shown) return;
      shown = true;
      setHint({ text: held.getAttribute("title") ?? "", style: beside(held) });
    };
    const drop = () => {
      window.clearTimeout(timer);
      held = null;
      setHint(null);
    };

    // On the way down, before a control that keeps its events to itself.
    const capture = { capture: true };
    const offs = [
      listen(
        root,
        "pointerdown",
        (event) => {
          drop();
          shown = false;
          // One beside an embedded app is only heard for what it puts away.
          if (!event.composedPath().includes(root)) return;
          if (event.pointerType !== "touch" || !event.isPrimary) return;
          held = titled(event.target);
          from = { x: event.clientX, y: event.clientY };
          if (held !== null) timer = window.setTimeout(show, HOLD_MS);
        },
        capture,
      ),
      listen(
        root,
        "pointermove",
        (event) => {
          if (held === null) return;
          if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > SLACK) drop();
        },
        capture,
      ),
      listen(
        root,
        "pointerup",
        () => {
          window.clearTimeout(timer);
          held = null;
        },
        capture,
      ),
      listen(root, "pointercancel", drop, capture),
      listen(root, "scroll", drop, capture),
      // Android asks for a menu at about the same moment.
      listen(
        root,
        "contextmenu",
        (event) => {
          if (held === null) return;
          event.preventDefault();
          show();
        },
        capture,
      ),
      listen(
        root,
        "click",
        (event) => {
          // A key's click counts no presses, and is no part of the hold.
          if (!shown || event.detail === 0) return;
          shown = false;
          event.preventDefault();
          event.stopPropagation();
        },
        capture,
      ),
    ];
    // The page around an embedded app scrolls it too, and isn't heard in its root.
    window.addEventListener("scroll", drop, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("scroll", drop, true);
      for (const off of offs) off();
    };
  }, [root]);

  return hint && <Shown {...hint} />;
}

/** Only there while there is something to read, so that it comes on top of an open menu. */
function Shown({ text, style }: Hint) {
  return createPortal(
    <div className="hold-hint" style={style} aria-hidden="true">
      {text}
    </div>,
    usePortalTarget(),
  );
}
