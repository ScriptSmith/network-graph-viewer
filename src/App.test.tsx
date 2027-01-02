/**
 * @vitest-environment jsdom
 *
 * The app served as a page: what its address opens, what is left in the address
 * afterwards, and what the page around a kiosk hears. `embed.test.tsx` has the
 * other way of mounting it.
 */
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import fixture from "../python/tests/fixtures/workspace.json";
import App from "./App";
import type { AppMessage } from "./lib/hostBridge";
import { encodePayload } from "./lib/io";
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

/** A page around the kiosk: what it was sent, and a way to send something. */
function hostPage() {
  const sent: AppMessage[] = [];
  const parent = { postMessage: (message: AppMessage) => sent.push(message) };
  vi.stubGlobal("parent", parent);
  const send = (command: Record<string, unknown>) => {
    const event = new MessageEvent("message", { data: { ngv: 1, ...command } });
    Object.defineProperty(event, "source", { value: parent });
    window.dispatchEvent(event);
  };
  return {
    errors: () => sent.flatMap((m) => (m.type === "error" ? [m.message] : [])),
    loads: () => sent.filter((m) => m.type === "loaded").length,
    send,
    /** Several at once arrive as they would from a host that does not wait. */
    async post(...commands: Record<string, unknown>[]) {
      await act(async () => commands.forEach(send));
    },
  };
}

/** GitHub's answer for a gist, holding one small edge list unless told otherwise. */
function gistResponse(file: Record<string, unknown> = {}, files?: object): Response {
  return Response.json({
    id: GIST,
    description: "",
    html_url: `https://gist.github.com/someone/${GIST}`,
    files: files ?? {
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

test("a gist opened at one of its files opens at that file when it is reloaded", async () => {
  const files = {
    "a.csv": { filename: "a.csv", content: "Source,Target\nana,ben\n" },
    "b.csv": { filename: "b.csv", content: "Source,Target\ncleo,dev\n" },
  };
  vi.stubGlobal("fetch", async () => gistResponse({}, files));
  const link = encodeURIComponent(`https://gist.github.com/x/${GIST}#file-b-csv`);
  let el = await openAt(`/?kiosk=touch&gist=${link}`);
  await vi.waitFor(() => expect(el.textContent).toMatch(/ana|cleo/));
  expect(el.textContent).toContain("cleo");
  await vi.waitFor(() => expect(window.location.search).not.toContain("github.com"));

  await act(async () => mounted?.unmount());
  el = await openAt(window.location.href);
  await vi.waitFor(() => expect(el.textContent).toMatch(/ana|cleo/));
  expect(el.textContent).toContain("cleo");
  expect(readKiosk()?.level).toBe("touch");

  // A name none of the files has chose nothing, so it is not kept.
  await act(async () => mounted?.unmount());
  await openAt(`/?gist=${encodeURIComponent(`${GIST}#file-c-csv`)}`);
  await vi.waitFor(() => expect(window.location.search).toBe(`?gist=${GIST}`));
});

test("a gist opens past a token GitHub refuses, and the reader hears about the token", async () => {
  sessionStorage.setItem("ngv.gist.token", "expired");
  try {
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) =>
      new Headers(init?.headers).has("authorization")
        ? Response.json({ message: "Bad credentials" }, { status: 401 })
        : gistResponse({ filename: "two.dot", content: "digraph { ana -> ben } digraph { a }" }),
    );
    const el = await openAt(`/?gist=${GIST}`);
    await vi.waitFor(() => expect(el.querySelector(".toast")).not.toBeNull());
    expect(el.querySelector(".toast")?.textContent).toMatch(/refused the saved token/);
    // And no less about the file.
    expect(el.querySelector(".toast")?.textContent).toMatch(/holds 2 graphs/);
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

test("a link that cannot be opened is reported to the host, each time it is sent", async () => {
  const host = hostPage();
  const el = await openAt("/?kiosk=app");
  await host.post({ type: "link", payload: "what is this" });
  await vi.waitFor(() => expect(host.errors()).toHaveLength(1));
  expect(host.errors()[0]).toMatch(/does not carry a graph/);
  // The same words the reader is shown.
  expect(el.querySelector(".toast.error")?.textContent).toContain(host.errors()[0]);

  await host.post({ type: "link", payload: "what is this" });
  await vi.waitFor(() => expect(host.errors()).toHaveLength(2));

  // Unpacks, and is not a graph.
  await host.post({
    type: "link",
    payload: await encodePayload('{"format":"network-graph-viewer"'),
  });
  await vi.waitFor(() => expect(host.errors()).toHaveLength(3));
});

test("the sidebar of a kiosk has no way to pick a file, for a keyboard either", async () => {
  const host = hostPage();
  const el = await openAt("/?kiosk=app");
  await host.post({ type: "load", workspace: fixture });
  expect(el.querySelector(".sidebar .step")).not.toBeNull();
  expect(el.querySelectorAll("input[type=file]")).toHaveLength(0);
});

test.each(["panels", "app"])(
  "a kiosk at %s filters by several nodes only where that can be undone",
  async (step) => {
    const host = hostPage();
    const el = await openAt(`/?kiosk=${step}`);
    await host.post({ type: "load", workspace: fixture });
    const marks = [...el.querySelectorAll<SVGCircleElement>("[data-nodes] circle")];
    expect(marks.length).toBeGreaterThan(1);
    for (const [i, mark] of marks.slice(0, 2).entries()) {
      await act(async () => {
        mark.focus();
        mark.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, shiftKey: i > 0 }),
        );
      });
    }
    const panel = el.querySelector("[aria-label='Selected nodes']");
    expect(panel?.querySelector("h3")?.textContent).toBe("2 nodes selected");
    const offered = [...panel!.querySelectorAll(".btn-row button")].map((b) => b.textContent);
    expect(offered).toEqual(step === "app" ? ["Show only these", "Hide", "Pin"] : ["Pin"]);
  },
);

test("a kiosk has the button to select several nodes from the step that lets Shift do it", async () => {
  const { matchMedia } = window;
  window.matchMedia = (query) => ({
    ...matchMedia(query),
    matches: query === "(pointer: coarse)",
    addEventListener() {},
    removeEventListener() {},
  });
  try {
    const host = hostPage();
    for (const step of ["display", "touch", "panels", "app"]) {
      const el = await openAt(`/?kiosk=${step}`);
      await host.post({ type: "load", workspace: fixture });
      const names = [...el.querySelectorAll("button")].map((b) => b.textContent);
      expect(names.includes("Select several"), step).toBe(step === "panels" || step === "app");
      await act(async () => mounted?.unmount());
    }
  } finally {
    window.matchMedia = matchMedia;
  }
});

test.each([
  ["panels", ["Legend", "Toolbar", "Timeline", "Details"]],
  ["app", ["Legend", "Toolbar", "Timeline", "Settings", "Table", "Details"]],
])("the View menu of a kiosk at %s has the panels of that step", async (step, offered) => {
  const host = hostPage();
  const el = await openAt(`/?kiosk=${step}`);
  await host.post({ type: "load", workspace: fixture });
  const view = [...el.querySelectorAll("button")].find((b) => b.textContent === "View");
  await act(async () => view!.click());
  const names = (of: string) => [...document.querySelectorAll(of)].map((e) => e.textContent);
  expect(names(".view-menu .check-name")).toEqual(offered);
  // The shortcuts are only listened for at the last step.
  expect(names(".view-menu-key")).toEqual(step === "app" ? ["H", "P"] : []);
  const find = el.querySelector(".node-search-input")?.getAttribute("placeholder");
  expect(find).toBe(step === "app" ? "Find node (/)" : "Find node");

  // With everything there is on the screen, the menu offers to put it away.
  for (const box of document.querySelectorAll<HTMLInputElement>(".view-menu input")) {
    if (!box.checked && !box.disabled) await act(async () => box.click());
  }
  expect(names(".view-menu-all span:first-child")).toEqual(["Hide interface", "Hide panels"]);
});

test("a graph the kiosk's own address cannot open is reported too", async () => {
  const host = hostPage();
  await openAt("/?kiosk=display#data=broken");
  await vi.waitFor(() => expect(host.errors()).toHaveLength(1));

  vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
  await act(async () => mounted?.unmount());
  await openAt(`/?kiosk=display&gist=${GIST}`);
  await vi.waitFor(() => expect(host.errors()).toHaveLength(2));
  expect(host.errors()[1]).toMatch(/No gist found/);
});

test("a workspace that will not go into JSON is an error message, not a crash", async () => {
  const host = hostPage();
  await openAt("/?kiosk=display");
  const thrown = vi.fn((e: ErrorEvent) => e.preventDefault());
  window.addEventListener("error", thrown);
  try {
    await host.post({ type: "load", workspace: { ...fixture, version: 1n } });
    const cycle: Record<string, unknown> = { ...fixture };
    cycle.self = cycle;
    await host.post({ type: "load", workspace: cycle });
  } finally {
    window.removeEventListener("error", thrown);
  }
  expect(thrown).not.toHaveBeenCalled();
  expect(host.errors()).toHaveLength(2);
  expect(host.errors()[0]).toMatch(/JSON.*BigInt/);
});

test("every command that comes to nothing says so once, and one that works says nothing", async () => {
  const host = hostPage();
  await openAt("/?kiosk=display");
  await host.post({ type: "load", workspace: fixture });
  await host.post({ type: "select", id: "ana" });
  await host.post({ type: "select", id: null });
  await host.post({ type: "layout", id: "circle" });
  await host.post({ type: "theme", theme: "light" });
  await host.post({ type: "link", payload: await encodePayload("Source,Target\nx,y") });
  await vi.waitFor(() => expect(host.loads()).toBe(2));
  expect(host.errors()).toEqual([]);

  for (const command of [
    { type: "load", workspace: "{}" },
    { type: "load", workspace: 5 },
    { type: "link", payload: "nonsense" },
    { type: "sample", id: "nope" },
    { type: "select", id: "nobody" },
    { type: "select", id: "nobody" },
    { type: "layout", id: "geo" },
    { type: "theme", theme: "pink" },
  ]) {
    const before = host.errors().length;
    await host.post(command);
    await vi.waitFor(() => expect(host.errors()).toHaveLength(before + 1));
  }
});

test("a node may be selected straight behind the graph it is in", async () => {
  const host = hostPage();
  await openAt("/?kiosk=display");
  await host.post({ type: "load", workspace: fixture }, { type: "select", id: "ana" });
  expect(host.errors()).toEqual([]);
  await host.post({ type: "sample", id: "supervision" }, { type: "select", id: "ana" });
  expect(host.errors()).toHaveLength(1);
});

test("a select that fails is answered whatever was sent behind it", async () => {
  const host = hostPage();
  await openAt("/?kiosk=display");
  await host.post({ type: "load", workspace: fixture });
  const nobody = { type: "select", id: "nobody" };
  for (const next of [
    { type: "select", id: null },
    { type: "select", id: "ana" },
    { type: "load", workspace: fixture },
    { type: "sample", id: "supervision" },
  ]) {
    const before = host.errors().length;
    await host.post(nobody, next);
    expect([next, host.errors().slice(before)]).toEqual([
      next,
      ["No node called nobody in this graph."],
    ]);
  }
  await host.post(nobody, { type: "select", id: "nemo" });
  expect(host.errors().slice(-2)).toEqual([
    "No node called nobody in this graph.",
    "No node called nemo in this graph.",
  ]);
});

test("a select is answered about the graph it followed, not the one before", async () => {
  const host = hostPage();
  await openAt("/?kiosk=display");
  await host.post({ type: "load", workspace: fixture });
  // Two graphs behind one another, and a node each that the other has not got.
  await host.post(
    { type: "sample", id: "supervision" },
    { type: "select", id: "ana" },
    { type: "load", workspace: fixture },
    { type: "select", id: "ana" },
  );
  expect(host.errors()).toEqual(["No node called ana in this graph."]);

  // A link arrives in its own time, and nothing in this block renders unless a
  // command makes it: once the graph is in, a select has to find its node.
  await host.post({ type: "sample", id: "supervision" });
  await act(async () => {
    host.send({ type: "link", payload: await encodePayload(JSON.stringify(fixture)) });
    await vi.waitFor(() => {
      const before = host.errors().length;
      host.send({ type: "select", id: "ana" });
      expect(host.errors()).toHaveLength(before);
    });
  });
});

test("each graph that arrives is announced, however like the last one it is", async () => {
  const host = hostPage();
  await openAt("/?kiosk=display");
  await host.post({ type: "load", workspace: fixture });
  expect(host.loads()).toBe(1);
  await host.post({ type: "load", workspace: fixture });
  expect(host.loads()).toBe(2);
  // Two at once are two graphs, and a host may be counting.
  await host.post({ type: "load", workspace: fixture }, { type: "load", workspace: fixture });
  expect(host.loads()).toBe(4);
  await host.post({ type: "sample", id: "supervision" });
  await host.post({ type: "sample", id: "supervision" });
  expect(host.loads()).toBe(6);
  for (const names of ["x,y", "p,q"]) {
    const before = host.loads();
    await host.post({ type: "link", payload: await encodePayload(`Source,Target\n${names}`) });
    await vi.waitFor(() => expect(host.loads()).toBe(before + 1));
  }

  // Not compressed, so that the two are ready together and in that order.
  const { CompressionStream } = globalThis;
  vi.stubGlobal("CompressionStream", undefined);
  const payload = await encodePayload(JSON.stringify(fixture));
  vi.stubGlobal("CompressionStream", CompressionStream);
  await host.post({ type: "link", payload }, { type: "link", payload });
  await vi.waitFor(() => expect(host.loads()).toBe(10));

  // What changes nothing on stage but its looks is not an arrival.
  await host.post({ type: "select", id: "ana" }, { type: "layout", id: "circle" });
  await host.post({ type: "theme", theme: "light" }, { type: "fit" });
  expect(host.loads()).toBe(10);
});

test("a link overtaken by a graph sent after it is dropped without a word", async () => {
  const host = hostPage();
  const el = await openAt("/?kiosk=display");
  const payload = await encodePayload("Source,Target\nx,y");
  await host.post({ type: "link", payload }, { type: "load", workspace: fixture });
  await act(async () => void (await new Promise((done) => setTimeout(done, 50))));
  expect(host.loads()).toBe(1);
  expect(host.errors()).toEqual([]);
  await host.post({ type: "select", id: "ana" });
  expect(host.errors()).toEqual([]);

  // One that could not have been opened is still answered, but not on screen.
  const damaged = payload.slice(0, -4);
  await host.post({ type: "link", payload: damaged }, { type: "load", workspace: fixture });
  await vi.waitFor(() => expect(host.errors()).toHaveLength(1));
  expect(el.querySelector(".toast.error")).toBeNull();
});

test("an edit that leaves the counts alone is not announced as a graph", async () => {
  const host = hostPage();
  const el = await openAt("/?kiosk=app");
  await host.post({ type: "load", workspace: fixture });
  expect(host.loads()).toBe(1);
  await act(async () => el.querySelector<HTMLButtonElement>(".swap")?.click());
  // It took: there is now something to undo.
  const undo = el.querySelector<HTMLButtonElement>('button[aria-label^="Undo"]');
  expect(undo).not.toBeNull();
  await act(async () => undo?.click());
  expect(host.loads()).toBe(1);
});

test("a message that is not a command is left alone", async () => {
  const host = hostPage();
  await openAt("/?kiosk=display");
  await host.post({ type: "error", message: "an echo" }, { type: "format-disk" }, { ngv: 2 });
  expect(host.errors()).toEqual([]);
});

test("a kiosk keeps nothing of its visitors, and shows nothing the page kept", async () => {
  const kept = {
    "ngv:sidebar-width": "500",
    "ngv.scripts": '{"mine":"return {}"}',
    "ngv.filterSteps": '[{"name":"Mutual","spec":{"kind":"mutual"}}]',
  };
  localStorage.clear();
  for (const [key, value] of Object.entries(kept)) localStorage.setItem(key, value);
  try {
    const host = hostPage();
    const el = await openAt("/?kiosk=app");
    await host.post({ type: "load", workspace: fixture });
    const press = (find: string) =>
      act(async () => {
        const found = [...el.querySelectorAll<HTMLElement>("button, [role=separator]")].filter(
          (b) => (b.getAttribute("aria-label") ?? b.title ?? "") === find || b.textContent === find,
        );
        expect([find, found.length]).toEqual([find, 1]);
        found[0].click();
        const grow = { key: "ArrowRight", bubbles: true };
        if (find === "Sidebar width") found[0].dispatchEvent(new KeyboardEvent("keydown", grow));
      });
    const width = () => (el.querySelector(".app") as HTMLElement).style.cssText;
    expect(width()).toContain("--sidebar-width: 316px");
    expect(el.querySelector(".script-saved summary")?.textContent).toBe("Saved scripts (0)");

    await press("Sidebar width");
    expect(width()).toContain("--sidebar-width: 332px");
    await press("Add filter");
    expect(el.textContent).not.toContain("Saved filters");
    await press("Largest components");
    await press("Save Largest component");
    const name = el.querySelector<HTMLInputElement>(".script-save-row input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "x");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Save");
    // Kept for this visit, and no longer.
    expect(el.querySelector(".script-saved summary")?.textContent).toBe("Saved scripts (1)");
    expect({ ...localStorage }).toEqual(kept);
  } finally {
    localStorage.clear();
  }
});

test("a kiosk has no use for the gist token that the page kept, and keeps none", async () => {
  const key = "ngv.gist.token";
  const asked: (string | null)[] = [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    asked.push(new Headers(init?.headers).get("authorization"));
    return gistResponse();
  });
  const label = (el: HTMLElement, name: string) =>
    [...el.querySelectorAll(".gist-save label")]
      .find((l) => l.textContent === name)
      ?.querySelector("input");
  localStorage.setItem(key, "of the page");
  sessionStorage.setItem(key, "of the tab");
  try {
    let el = await openAt(`/?kiosk=app&gist=${GIST}`);
    await vi.waitFor(() => expect(el.textContent).toContain("ana"));
    expect(asked).toEqual([null]);
    const token = label(el, "Token")!;
    expect(token.value).toBe("");
    expect(label(el, "Remember token on this device")).toBeUndefined();

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        token,
        "mine",
      );
      token.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = [...el.querySelectorAll("button")].find((b) => b.textContent === "Update gist");
    await act(async () => save!.click());
    await vi.waitFor(() => expect(asked).toEqual([null, "Bearer mine"]));
    expect([localStorage.getItem(key), sessionStorage.getItem(key)]).toEqual([
      "of the page",
      "of the tab",
    ]);

    // The page itself goes on using it.
    await act(async () => mounted?.unmount());
    asked.length = 0;
    el = await openAt(`/?gist=${GIST}`);
    await vi.waitFor(() => expect(asked).toEqual(["Bearer of the tab"]));
    expect(label(el, "Token")!.value).toBe("of the tab");
    expect(label(el, "Remember token on this device")!.checked).toBe(true);
  } finally {
    localStorage.clear();
    sessionStorage.clear();
  }
});

test("saving to a gist leaves a kiosk's address as it was, and the next save goes there too", async () => {
  const other = "11223344556677889900aabbccddeeff";
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === undefined) return gistResponse();
    asked.push(`${init.method} ${url}`);
    return Response.json({ id: other, html_url: `https://gist.github.com/x/${other}`, files: {} });
  });
  const save = async (address: string) => {
    const el = await openAt(address);
    await vi.waitFor(() => expect(el.textContent).toContain("ana"));
    const form = el.querySelector(".gist-save")!;
    const type = (label: string, text: string) =>
      act(async () => {
        const input = [...form.querySelectorAll("label")]
          .find((l) => l.textContent === label)!
          .querySelector("input")!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          text,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const press = async (name: string) => {
      const before = asked.length;
      const button = [...form.querySelectorAll("button")].find((b) => b.textContent === name);
      await act(async () => button!.click());
      await vi.waitFor(() => expect(asked).toHaveLength(before + 1));
    };
    await type("Token", "mine");
    await type("Update existing gist", "");
    await press("Create gist");
    await vi.waitFor(() => expect(form.textContent).toContain("Saved"));
    const said = form.querySelector("p:last-of-type")?.textContent;
    await press("Update gist");
    await act(async () => mounted?.unmount());
    return said;
  };
  const both = ["POST https://api.github.com/gists", `PATCH https://api.github.com/gists/${other}`];
  try {
    const address = `?kiosk=app&gist=${GIST}`;
    expect(await save(`/${address}`)).toBe("Saved. Open on GitHub or share this link.");
    expect(asked.splice(0)).toEqual(both);
    expect(window.location.search).toBe(address);

    expect(await save(`/?gist=${GIST}`)).toContain("the address bar now points at it");
    expect(asked).toEqual(both);
    expect(window.location.search).toBe(`?gist=${other}`);
  } finally {
    localStorage.clear();
    sessionStorage.clear();
  }
});

test("a graph past the first megabyte of a gist is still the file that opens", async () => {
  const graphml =
    '<graphml xmlns="http://graphml.graphdrawing.org/xmlns"><graph edgedefault="directed">' +
    '<node id="cleo"/><node id="dev"/><edge source="cleo" target="dev"/></graph></graphml>';
  const files = {
    "a-data.csv": { filename: "a-data.csv", content: "Source,Target\nana,ben\n" },
    "network.xml": {
      filename: "network.xml",
      content: "",
      truncated: true,
      raw_url: "https://raw/network.xml",
    },
  };
  vi.stubGlobal("fetch", async (url: string) =>
    url === "https://raw/network.xml" ? new Response(graphml) : gistResponse({}, files),
  );
  const el = await openAt(`/?gist=${GIST}`);
  await vi.waitFor(() => expect(el.textContent).toMatch(/cleo|ana/));
  expect(el.textContent).toContain("cleo");
});
