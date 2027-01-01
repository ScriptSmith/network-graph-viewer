/**
 * @vitest-environment jsdom
 *
 * What a mouse is shown for hovering, a finger is shown for holding still.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HoldHint } from "./HoldHint";

let root: Root;
const pressed = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <>
        <button type="button" title="Adds a filter" onClick={pressed}>
          <span>Hide</span>
        </button>
        <label title="Number of edges">
          <input type="checkbox" />
          Degree
        </label>
        <label title="Lower values keep fewer edges">
          <input type="range" />
        </label>
        <p>Nothing to say</p>
        <div id="bar" title="Drag to move">
          <button type="button" id="view">
            View
          </button>
        </div>
        <HoldHint />
      </>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  pressed.mockReset();
  vi.useRealTimers();
});

const send = (to: string, type: string, init: PointerEventInit = {}) => {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerType: "touch",
    isPrimary: true,
    detail: 1,
    ...init,
  });
  act(() => void document.querySelector(to)!.dispatchEvent(event));
  return event;
};
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const hint = () => document.querySelector(".hold-hint")?.textContent ?? null;

test("a finger held on a control reads its title, and letting go doesn't press it", () => {
  send("span", "pointerdown");
  pass(400);
  expect(hint()).toBeNull();
  pass(200);
  expect(hint()).toBe("Adds a filter");
  send("span", "pointerup");
  send("span", "click");
  expect(pressed).not.toHaveBeenCalled();
  // It can still be read once the finger is out of the way, until the next touch.
  expect(hint()).toBe("Adds a filter");
  send("p", "pointerdown");
  expect(hint()).toBeNull();

  send("span", "pointerdown");
  pass(100);
  send("span", "pointerup");
  send("span", "click");
  pass(1000);
  expect(pressed).toHaveBeenCalledOnce();
  expect(hint()).toBeNull();
});

test("a label that is held leaves its box as it was", () => {
  const box = document.querySelector<HTMLInputElement>("[type=checkbox]")!;
  send("label", "pointerdown");
  pass(600);
  expect(hint()).toBe("Number of edges");
  send("label", "pointerup");
  send("label", "click");
  expect(box.checked).toBe(false);
  send("label", "pointerdown");
  send("label", "pointerup");
  send("label", "click");
  expect(box.checked).toBe(true);
});

test("a scroll, a drag, a slider and a mouse aren't a hold", () => {
  send("span", "pointerdown", { clientY: 100 });
  send("span", "pointermove", { clientY: 120 });
  pass(600);
  expect(hint()).toBeNull();
  send("span", "pointerdown");
  send("span", "pointercancel");
  pass(600);
  expect(hint()).toBeNull();
  send("[type=range]", "pointerdown");
  pass(600);
  expect(hint()).toBeNull();
  send("span", "pointerdown", { pointerType: "mouse" });
  pass(600);
  expect(hint()).toBeNull();
});

test("a button without a title doesn't take the one of what it is in", () => {
  send("#view", "pointerdown");
  pass(600);
  expect(hint()).toBeNull();
  send("#bar", "pointerdown");
  pass(600);
  expect(hint()).toBe("Drag to move");
});

test("the menu that Android opens for a hold makes way for the title", () => {
  send("span", "pointerdown");
  expect(send("span", "contextmenu").defaultPrevented).toBe(true);
  expect(hint()).toBe("Adds a filter");
  send("p", "pointerdown");
  expect(send("p", "contextmenu").defaultPrevented).toBe(false);
});
