/**
 * The width at which the side panels stop flanking the graph and start coming
 * over it. It is `index.css`'s `max-width: 900px` and has to stay that same
 * number: below it a panel is a sheet, and a sheet that was opened to fetch a
 * graph is standing on the graph once it arrives. `embed.tsx` looks for the same
 * number in that stylesheet, to put the width of its mount in its place.
 */
export const NARROW = 900;
const QUERY = `(max-width: ${NARROW}px)`;

/**
 * How wide an embedded app is, and up to what width that is narrow. Both are its
 * mount's, since a cell can be narrow in a window that is not. Until it is on the
 * page it has no width, which is not a narrow one.
 */
function mountOf(root: ShadowRoot): { width: number; narrow: number } {
  const mount = root.querySelector<HTMLElement>("[data-narrow]");
  return {
    width: mount?.clientWidth || Infinity,
    narrow: Number(mount?.dataset.narrow ?? NARROW),
  };
}

/** Whether an open panel covers the graph. */
export function isNarrow(root: Document | ShadowRoot): boolean {
  if (root instanceof ShadowRoot) {
    const { width, narrow } = mountOf(root);
    return width <= narrow;
  }
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia(QUERY).matches;
}

/**
 * Whether Settings and Details can both be open. An embed can have room for one of
 * them beside the graph and not for two, where a page that narrow would have neither.
 */
export function fitsBothSides(root: Document | ShadowRoot): boolean {
  return root instanceof ShadowRoot ? mountOf(root).width > NARROW : !isNarrow(root);
}
