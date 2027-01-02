import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";

/**
 * Where the app's DOM actually lives.
 *
 * Served as a page that is the document, and reaching for `document` directly
 * is the same thing. Embedded it is a shadow root belonging to a host that
 * also owns a notebook, an editor and any number of other widgets, and the
 * difference matters twice: a key press outside our tree is not ours to
 * handle, and a portal hung off the page's body would land outside our styles
 * and come out unstyled.
 */
export const RootContext = createContext<Document | ShadowRoot | null>(null);

/** The node global listeners belong on. Both kinds are event targets. */
export function useRootNode(): Document | ShadowRoot {
  return useContext(RootContext) ?? document;
}

/**
 * Where a portal escaping its stacking context can go and still be styled.
 *
 * On a page that is its body. In somebody else's page there may be an element
 * around the app that `position: fixed` counts from and that cuts off what is
 * past its edge, which is what the cells of JupyterLab are. So there the portal
 * goes into a layer of its own, which the browser draws above the page and
 * places against the window. The last one made is on top, so this is for a
 * component that is only there while what it shows is open.
 */
export function usePortalTarget(): HTMLElement {
  const root = useRootNode();
  const [target] = useState(() => (root instanceof Document ? root.body : floatingLayer()));

  // Before the effects of whoever asked, which may want to put the focus in it.
  useLayoutEffect(() => {
    if (root instanceof Document) return;
    root.append(target);
    target.showPopover?.();
  }, [root, target]);

  // And after theirs, which may want to know whether the focus was in it.
  useEffect(() => {
    if (root instanceof Document) return;
    return () => target.remove();
  }, [root, target]);

  return target;
}

/** An element without a size or a look, for the browser's top layer. */
function floatingLayer(): HTMLElement {
  const layer = document.createElement("div");
  layer.setAttribute("popover", "manual");
  layer.style.cssText =
    "inset: 0 auto auto 0; width: 0; height: 0; margin: 0; padding: 0; border: 0; " +
    "overflow: visible; background: none; color: inherit;";
  return layer;
}

/**
 * What has focus, asked of the root we live in. A shadow root answers for its
 * own tree and answers null when focus is somewhere else on the page
 * entirely, which is exactly the question worth asking before taking it.
 */
export function activeWithin(root: Document | ShadowRoot): Element | null {
  return root.activeElement;
}

/**
 * Listen on the root, and hand back the teardown an effect wants anyway. The
 * union of the two root types collapses `addEventListener` to its untyped
 * signature, so the generic is what keeps a keydown handler taking a
 * `KeyboardEvent` at the call site.
 *
 * A press is listened for on the whole page. It is what puts a menu away, and a
 * press outside an embedded app never reaches the app's root.
 */
export function listen<K extends keyof DocumentEventMap>(
  root: Document | ShadowRoot,
  type: K,
  handler: (event: DocumentEventMap[K]) => void,
  options?: AddEventListenerOptions,
): () => void {
  const listener = handler as EventListener;
  root.addEventListener(type, listener, options);
  const page = type === "pointerdown" && root instanceof ShadowRoot ? root.ownerDocument : null;
  const outside = (event: Event) => {
    if (!event.composedPath().includes(root)) listener(event);
  };
  page?.addEventListener(type, outside, true);
  return () => {
    root.removeEventListener(type, listener, options);
    page?.removeEventListener(type, outside, true);
  };
}
