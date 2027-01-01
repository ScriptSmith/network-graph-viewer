import { activeWithin } from "./RootContext";

let latest: Event | null = null;

/**
 * Keep the focus in an embedded app after `click`.
 *
 * There the app's keys are only heard while the focus is in it. The button that
 * had it can be gone after the click, or switched off as the last undo is, and
 * then it is on the host's page or on something that hears no keys. What is
 * nearest around the button gets it, because Tab goes on from there.
 */
export function keepFocus(root: Document | ShadowRoot, click: Event): void {
  const around = click.composedPath().filter((at) => at instanceof HTMLElement);
  latest = click;
  const look = () => {
    if (click !== latest) return;
    latest = null;
    const isLost = (document.activeElement ?? document.body) === document.body;
    if (!isLost && !activeWithin(root)?.matches(":disabled")) return;
    const isHeld = around.some(
      (at) => root.contains(at) && !at.matches(":disabled") && hold(root, at),
    );
    // A menu is not in the app, and can be gone with all that was in it.
    if (!isHeld) root.querySelector<HTMLElement>(".app")?.focus({ preventScroll: true });
  };
  // A browser takes the focus from what is switched off when it next draws.
  requestAnimationFrame(() => window.setTimeout(look));
}

/** Put the focus on `at`, if it can have it, and say whether it has. */
function hold(root: Document | ShadowRoot, at: HTMLElement): boolean {
  const isLent = !at.hasAttribute("tabindex") && at.tabIndex < 0;
  if (isLent) {
    at.tabIndex = -1;
    at.setAttribute("data-holds-focus", "");
  }
  at.focus({ preventScroll: true });
  const giveBack = () => {
    // It still has it when the whole window loses the focus.
    if (activeWithin(root) === at) return;
    at.removeAttribute("tabindex");
    at.removeAttribute("data-holds-focus");
    at.removeEventListener("blur", giveBack);
  };
  // Left as it is, it would take the focus from the app at every later press on it.
  if (isLent) {
    at.addEventListener("blur", giveBack);
    giveBack();
  }
  return activeWithin(root) === at;
}
