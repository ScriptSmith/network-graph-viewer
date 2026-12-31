/**
 * @vitest-environment jsdom
 *
 * The card in front of a large file: what it asks of the source and when, and
 * that an answer is only shown for the question on screen.
 */
import { expect, onTestFinished, test, vi } from "vitest";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { nativeSource, type DataSource, type EdgeSelection } from "../lib/source";
import { FIXTURE_DATASET, selection } from "../lib/source/contract";
import { DetachedSourceCard, SourceCard } from "./SourceCard";

/** A source whose counts wait to be let go, one at a time. */
function heldSource(): { source: DataSource; letGo: () => Promise<void> } {
  const native = nativeSource(FIXTURE_DATASET);
  const waiting: (() => void)[] = [];
  const held = <T,>(answer: Promise<T>): Promise<T> =>
    new Promise((resolve) => waiting.push(() => resolve(answer)));
  return {
    source: {
      ...native,
      neighborhood: (asked) => held(native.neighborhood(asked)),
      lookupIds: (...asked) => held(native.lookupIds(...asked)),
      searchNodes: (...asked) => held(native.searchNodes(...asked)),
      nodeCount: (ends) => held(native.nodeCount(ends)),
    },
    letGo: () => act(async () => waiting.shift()?.()),
  };
}

async function mounted(source: DataSource, undirected = false) {
  const schema = await source.schema();
  let chosen = selection({ seeds: ["a"], depth: 1 });
  let setChosen: (next: EdgeSelection) => void = () => {};
  function Card() {
    [chosen, setChosen] = useState(chosen);
    return (
      <SourceCard
        mode="open"
        name="edges.csv"
        source={source}
        schema={schema}
        selection={chosen}
        undirected={undirected}
        onSelectionChange={setChosen}
        onLoad={() => {}}
        loading={false}
        onStop={() => {}}
        error={null}
      />
    );
  }
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(<Card />));
  const press = (label: string) =>
    act(async () =>
      [...el.querySelectorAll("button")].find((b) => b.textContent === label)!.click(),
    );
  const choose = (control: number, value: string) =>
    act(async () => {
      const select = el.querySelectorAll("select")[control];
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  /** Type into the search box, and let the clock run on, which has to be a fake one. */
  const search = async (text: string, wait = 300) => {
    const input = el.querySelector<HTMLInputElement>("input[type=text]")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(() => vi.advanceTimersByTimeAsync(wait));
  };
  const paste = (text: string) =>
    act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.assign(event, { clipboardData: { getData: () => text } });
      el.querySelector("input[type=text]")!.dispatchEvent(event);
    });
  return {
    el,
    press,
    choose,
    paste,
    search,
    chosen: () => chosen,
    /** The selection changed by something other than the card, as an undo does. */
    change: (next: EdgeSelection) => act(async () => setChosen(next)),
    unmount: () => act(() => root.unmount()),
  };
}

test("a count is dropped when the selection it was of has changed", async () => {
  const { source, letGo } = heldSource();
  const { el, press, choose, unmount } = await mounted(source);

  await press("Count what this brings in");
  await letGo();
  expect(el.textContent).toContain("3 nodes · 3 edges");

  await press("Count what this brings in");
  await choose(2, "out");
  await letGo();
  expect(el.textContent).not.toContain("3 edges");

  await press("count nodes");
  await choose(0, "line");
  await letGo();
  expect(el.textContent).not.toContain("7 nodes");
  unmount();
});

test("what could not be read from the file is said on its card", async () => {
  const native = nativeSource(FIXTURE_DATASET);
  const schema = { ...(await native.schema()), notes: ['"w" was left out.'] };
  const { el, unmount } = await mounted({ ...native, schema: async () => schema });
  expect(el.querySelector(".warn")?.textContent).toBe('"w" was left out.');
  unmount();
});

test("a count goes when something else changes the selection, as an undo does", async () => {
  const { source, letGo } = heldSource();
  const { el, press, chosen, change, unmount } = await mounted(source);
  const counted = chosen();
  await press("Count what this brings in");
  await letGo();
  expect(el.textContent).toContain("3 nodes · 3 edges");
  await change({ ...counted, depth: 0 });
  expect(el.textContent).not.toContain("3 edges");
  unmount();
});

test("a search that is cleared leaves nothing behind", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const { source, letGo } = heldSource();
  const { el, search, unmount } = await mounted(source);
  const matches = () => el.querySelectorAll(".chain-seed-opt").length;

  // Before it was asked, and while it waits for its answer.
  await search("b", 0);
  await search("");
  expect(el.textContent).not.toContain("Searching");
  await search("b");
  expect(el.textContent).toContain("Searching");
  await search("");
  expect(el.textContent).not.toContain("Searching");
  await letGo();
  expect(matches()).toBe(0);

  await search("b");
  await letGo();
  expect(matches()).toBe(1);
  unmount();
});

test("pasted ids join the selection as it is once they are found", async () => {
  const { source, letGo } = heldSource();
  const { el, paste, choose, chosen, unmount } = await mounted(source);
  await paste("b\nc\nnobody");
  await choose(2, "out");
  await letGo();
  expect(chosen()).toMatchObject({ seeds: ["a", "b", "c"], direction: "out" });
  expect(el.textContent).toContain("Added 2; 1 of 3 not in this file.");

  // Found among the ends of before, which says nothing about these.
  await paste("d\ne");
  await choose(0, "line");
  await letGo();
  expect(chosen().seeds).toEqual(["a", "b", "c"]);
  expect(el.textContent).not.toContain("Checking");
  unmount();
});

test("a saved link is asked for again, starting from the part that was kept", () => {
  const onReattachUrl = vi.fn();
  const onCancel = vi.fn();
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  const show = (busy: boolean) =>
    act(() =>
      root.render(
        <DetachedSourceCard
          saved={{
            ref: { kind: "url", url: "https://example.com/edges.parquet" },
            selection: selection(),
          }}
          busy={busy}
          error={null}
          onReattach={() => {}}
          onReattachUrl={onReattachUrl}
          onCancel={onCancel}
        />,
      ),
    );
  show(false);
  const input = el.querySelector("input")!;
  expect(input.value).toBe("https://example.com/edges.parquet");
  const whole = "https://example.com/edges.parquet?sig=1";
  act(() => {
    // The value has to go in the way typing puts it there, or React misses it.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, whole);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => el.querySelector("button")!.click());
  expect(onReattachUrl).toHaveBeenCalledWith(whole);
  expect(el.textContent).not.toContain("Cancel");
  show(true);
  act(() => [...el.querySelectorAll("button")].at(-1)!.click());
  expect(onCancel).toHaveBeenCalledOnce();
  act(() => root.unmount());
});

test("which way to walk is only asked where edges have a direction", async () => {
  for (const undirected of [false, true]) {
    const { el, unmount } = await mounted(nativeSource(FIXTURE_DATASET), undirected);
    expect(el.textContent?.includes("Follow arrows out")).toBe(!undirected);
    unmount();
  }
});

test("a load can be cancelled, on either card, and the card only when nothing loads", async () => {
  const source = nativeSource(FIXTURE_DATASET);
  const schema = await source.schema();
  const [onCancel, onStop] = [vi.fn(), vi.fn()];
  const cancel = (mode: "open" | "live", loading: boolean) => {
    const el = document.createElement("div");
    const root = createRoot(el);
    onTestFinished(() => act(() => root.unmount()));
    act(() =>
      root.render(
        <SourceCard
          mode={mode}
          name="edges.csv"
          source={source}
          schema={schema}
          selection={selection()}
          onSelectionChange={() => {}}
          onLoad={() => {}}
          loading={loading}
          onStop={onStop}
          onCancel={mode === "open" ? onCancel : undefined}
          error={null}
        />,
      ),
    );
    const button = [...el.querySelectorAll("button")].find((b) => b.textContent === "Cancel");
    act(() => button?.click());
    return button !== undefined;
  };
  expect(cancel("open", true)).toBe(true);
  expect(cancel("live", true)).toBe(true);
  expect(onStop).toHaveBeenCalledTimes(2);
  expect(onCancel).not.toHaveBeenCalled();
  expect(cancel("open", false)).toBe(true);
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(cancel("live", false)).toBe(false);
});
