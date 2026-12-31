/**
 * @vitest-environment jsdom
 *
 * What is left of the page once a graph has crashed the app: what the page
 * around a kiosk is told, and what brings the app back. The drawing throws for
 * a node called "boom", since no graph is known to do it, and for one called
 * "twice" it does so in two places at once.
 */
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import fixture from "../python/tests/fixtures/workspace.json";
import type { AppMessage } from "./lib/hostBridge";
import { encodePayload } from "./lib/io";
import { Page } from "./Page";

vi.mock("./components/GraphCanvas", async (original) => {
  const real = await original<typeof import("./components/GraphCanvas")>();
  const { GraphCanvas } = real;
  const Fails = () => {
    useEffect(() => {
      throw new Error("It went boom.");
    });
    return null;
  };
  return {
    ...real,
    GraphCanvas: (props: Parameters<typeof GraphCanvas>[0]) => {
      if (props.graph.nodes.some((n) => n.id === "boom")) throw new Error("It went boom.");
      if (props.graph.nodes.some((n) => n.id === "twice"))
        return [<Fails key={1} />, <Fails key={2} />];
      return <GraphCanvas {...props} />;
    },
  };
});

// The same stand-ins `App.test.tsx` needs to get the canvas past its mount.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia ??= ((query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
  const svg = globalThis.SVGElement?.prototype as unknown as Record<string, unknown>;
  svg.getBBox ??= () => ({ x: 0, y: 0, width: 0, height: 0 });
  svg.getScreenCTM ??= () => null;
  svg.getComputedTextLength ??= () => 0;
  const root = globalThis.SVGSVGElement?.prototype as unknown as Record<string, unknown>;
  const length = { baseVal: { value: 0 } };
  root.width ??= length;
  root.height ??= length;
});

let mounted: Root;
let el: HTMLElement;
let sent: AppMessage[];
let parent: Window;

beforeEach(() => {
  // React and the boundary both write what was caught to the console.
  vi.spyOn(console, "error").mockImplementation(() => {});
  // A real window, since that is all a message is allowed to come from.
  const frame = document.createElement("iframe");
  document.body.append(frame);
  parent = frame.contentWindow!;
  vi.stubGlobal("parent", parent);
  sent = [];
  parent.postMessage = ((message: AppMessage) => sent.push(message)) as typeof parent.postMessage;
});

afterEach(async () => {
  await act(async () => mounted.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

async function openAt(address: string) {
  window.history.replaceState(null, "", address);
  el = document.createElement("div");
  document.body.append(el);
  mounted = createRoot(el);
  await act(async () => mounted.render(<Page />));
}

/** Several at once arrive as they would from a host that does not wait. */
const post = (...commands: Record<string, unknown>[]) =>
  act(async () => {
    for (const command of commands) {
      const data = { ngv: 1, ...command };
      window.dispatchEvent(new MessageEvent("message", { data, source: parent }));
    }
  });

const edges = (...rows: string[]) => ["Source,Target", ...rows].join("\n");
const link = async (...rows: string[]) => ({
  type: "link",
  payload: await encodePayload(edges(...rows)),
});
/** The fixture with one of its nodes called something the canvas throws at. */
const withNode = (id: string) =>
  JSON.parse(JSON.stringify(fixture).replaceAll('"ana"', JSON.stringify(id)));
const BAD = withNode("boom");
const load = (workspace: unknown) => ({ type: "load", workspace });

const types = () => sent.map((m) => m.type).filter((type) => type !== "select");
const errors = () => sent.flatMap((m) => (m.type === "error" ? [m.message] : []));
const crashed = () => el.querySelector(".crash") !== null;

test("the page around a kiosk is told of a crash, and can send another graph", async () => {
  await openAt("/?kiosk=display");
  expect(types()).toEqual(["ready"]);
  await post(load(BAD));
  expect(crashed()).toBe(true);
  expect(types()).toEqual(["ready", "error"]);
  // Only the page around it can open anything here.
  expect(el.querySelector(".crash button")).toBeNull();
  expect(errors()[0]).toMatch(/could not be drawn: It went boom\./);

  await post(load(fixture));
  expect(crashed()).toBe(false);
  expect(el.textContent).toContain("ana");
  // Not `ready` a second time: a host that answers that with the first graph
  // would crash it again, and be told, and go on for ever.
  expect(types()).toEqual(["ready", "error", "loaded"]);

  // As often as it takes, and without waiting in between.
  await post(load(BAD), load(fixture), load(BAD), { type: "sample", id: "kitchen" });
  expect(crashed()).toBe(false);
  expect(errors()).toHaveLength(3);
  expect(types().slice(3)).toEqual(["error", "loaded", "error", "loaded"]);
});

test("a crash with several errors is one crash, and leaves nothing behind", async () => {
  await openAt("/?kiosk=display");
  for (let i = 0; i < 3; i++) await post(load(withNode("twice")));
  expect(crashed()).toBe(true);
  expect(errors()).toHaveLength(3);

  sent.length = 0;
  await post(load(fixture));
  await post({ type: "sample", id: "kitchen" });
  expect(crashed()).toBe(false);
  expect(types()).toEqual(["loaded", "loaded"]);
});

test("a graph in the kiosk's own address that crashes is not opened again", async () => {
  const { payload } = await link("boom,ben");
  await openAt(`/?kiosk=touch#data=${payload}`);
  await vi.waitFor(() => expect(crashed()).toBe(true));
  expect(errors()).toHaveLength(1);

  await post(await link("cleo,dev"));
  await vi.waitFor(() => expect(el.textContent).toContain("cleo"));
  expect(errors()).toHaveLength(1);
  expect(window.location.search).toBe("?kiosk=touch");
});

test("a new link in the address opens after a crash too", async () => {
  await openAt(`/#data=${(await link("boom,ben")).payload}`);
  await vi.waitFor(() => expect(crashed()).toBe(true));
  // Not a kiosk, so nobody around it is told anything.
  expect(sent).toEqual([]);
  expect(el.querySelector(".crash button")?.textContent).toBe("Start over");

  window.history.replaceState(null, "", `/#data=${(await link("cleo,dev")).payload}`);
  await act(async () => void window.dispatchEvent(new HashChangeEvent("hashchange")));
  await vi.waitFor(() => expect(el.textContent).toContain("cleo"));
  expect(window.location.hash).toMatch(/^#data=/);
});

test("a crashed kiosk still answers", async () => {
  await openAt("/?kiosk=display");
  await post(load(BAD));
  expect(crashed()).toBe(true);

  sent.length = 0;
  await post({ type: "ping" }, { type: "fit" }, { type: "select", id: null });
  expect(sent.map((m) => m.type)).toEqual(["ready"]);
  await post({ type: "select", id: "ana" }, load(5));
  expect(errors()).toEqual([
    expect.stringMatching(/no graph/i),
    expect.stringMatching(/needs a workspace/),
  ]);
  expect(crashed()).toBe(true);
});

test("a yes to pictures doesn't outlive a crash", async () => {
  const image = "https://pictures.example/cleo.png";
  const typeStyles = { column: "Id", styles: { cleo: { image } } };
  const pictures = { ...fixture, style: { ...fixture.style, typeStyles } };
  const question = () =>
    [...el.querySelectorAll("button")].find((button) => button.textContent === "Load images");
  const fetched = () => [...el.querySelectorAll("image")].map((mark) => mark.getAttribute("href"));
  await openAt("/?kiosk=display");
  await post(load(pictures));
  // Nobody can answer before it is on the screen.
  await act(() => new Promise<void>((seen) => requestAnimationFrame(() => setTimeout(seen))));
  await act(async () => question()!.click());
  expect(fetched()).toEqual([image]);

  await post(load(BAD));
  expect(crashed()).toBe(true);
  await post(load(pictures));
  expect(question()).toBeDefined();
  expect(fetched()).toEqual([]);
});

test("the layout and the theme that the host set outlive a crash", async () => {
  const table = await link("cleo,dev");
  const set = () => [
    document.documentElement.getAttribute("data-theme"),
    [...el.querySelectorAll(".radio-item")]
      .find((item) => item.querySelector("input")!.checked)
      ?.querySelector(".radio-name")?.textContent,
  ];
  await openAt("/?kiosk=display");
  // Set while it was down. The page is dark if nobody says.
  await post(load(BAD), { type: "theme", theme: "light" }, { type: "layout", id: "circle" });
  expect(crashed()).toBe(true);
  await post(table);
  await vi.waitFor(() => expect(el.textContent).toContain("cleo"));
  expect(set()).toEqual(["light", "Circle"]);

  // And before it went down.
  await post({ type: "theme", theme: "dark" }, { type: "layout", id: "grid" }, load(BAD), table);
  await vi.waitFor(() => expect(crashed()).toBe(false));
  await vi.waitFor(() => expect(el.textContent).toContain("cleo"));
  expect(set()).toEqual(["dark", "Grid"]);
});
