/**
 * @vitest-environment jsdom
 *
 * The app served as a page: what its address opens and what is left in the
 * address afterwards. `embed.test.tsx` has the other way of mounting it.
 */
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "./App";
import { readKiosk } from "./lib/kiosk";

// The same stand-ins `embed.test.tsx` needs to get the canvas past its mount.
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

const GIST = "aa11bb22cc33dd44ee55ff66aa77bb88";

let mounted: Root | null = null;

afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = null;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** Open the app at an address, the way a page load would. */
async function openAt(address: string) {
  window.history.replaceState(null, "", address);
  const el = document.createElement("div");
  document.body.append(el);
  mounted = createRoot(el);
  await act(async () => mounted?.render(<App />));
  return el;
}

/** GitHub's answer for a gist holding one small edge list. */
function gistResponse(file: Record<string, unknown> = {}): Response {
  return Response.json({
    id: GIST,
    description: "",
    html_url: `https://gist.github.com/someone/${GIST}`,
    files: {
      "edges.csv": { filename: "edges.csv", content: "Source,Target\nana,ben\n", ...file },
    },
  });
}

test("a kiosk opened from a gist is still a kiosk when it is reloaded", async () => {
  vi.stubGlobal("fetch", async () => gistResponse());
  const el = await openAt(`/?kiosk=display&theme=light&gist=https://gist.github.com/x/${GIST}`);
  await vi.waitFor(() => expect(el.textContent).toContain("ana"));

  // The address was tidied to the plain id, and nothing else in it moved.
  expect(window.location.search).toBe(`?kiosk=display&theme=light&gist=${GIST}`);
  expect(readKiosk()?.level).toBe("display");
});

test("a gist opens past a token GitHub refuses, and the reader hears about the token", async () => {
  sessionStorage.setItem("ngv.gist.token", "expired");
  try {
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) =>
      new Headers(init?.headers).has("authorization")
        ? Response.json({ message: "Bad credentials" }, { status: 401 })
        : gistResponse(),
    );
    const el = await openAt(`/?gist=${GIST}`);
    await vi.waitFor(() => expect(el.querySelector(".toast")).not.toBeNull());
    expect(el.querySelector(".toast")?.textContent).toMatch(/refused the saved token/);
    expect(el.querySelector(".toast.error")).toBeNull();
    expect(el.textContent).toContain("ana");
  } finally {
    sessionStorage.clear();
  }
});

test("an error page in place of a long gist file is an error, not a graph", async () => {
  const raw = `https://gist.githubusercontent.com/someone/${GIST}/raw/abc/edges.csv`;
  vi.stubGlobal("fetch", async (url: string) =>
    url === raw
      ? new Response("Source,Target\nToo many,requests", { status: 429 })
      : gistResponse({ truncated: true, raw_url: raw }),
  );
  const el = await openAt(`/?gist=${GIST}`);
  await vi.waitFor(() => expect(el.querySelector(".toast.error")).not.toBeNull());
  expect(el.querySelector(".toast.error")?.textContent).toContain("429");
  expect(el.textContent).not.toContain("Too many");
});
