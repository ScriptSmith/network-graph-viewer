import { useSyncExternalStore } from "react";

/**
 * Whether the window is mostly pointed at with a finger: a phone, a tablet, or
 * a laptop folded into one. A laptop with a touch screen and a keyboard says
 * no, since its first pointer is the trackpad, and it has a Shift key for what
 * a finger needs a button for. `index.css` asks the same thing for its larger
 * controls. Watched, because a keyboard can come off while the page is open.
 */
const QUERY = "(pointer: coarse)";

function match(): MediaQueryList | null {
  return typeof window === "undefined" || !window.matchMedia ? null : window.matchMedia(QUERY);
}

function watch(onChange: () => void): () => void {
  const query = match();
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

export function useCoarsePointer(): boolean {
  return useSyncExternalStore(watch, () => match()?.matches ?? false);
}
