/**
 * @vitest-environment jsdom
 *
 * The card in front of a large file: what it asks of the source and when, and
 * that an answer is only shown for the question on screen.
 */
import { expect, test, vi } from "vitest";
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
      nodeCount: (ends) => held(native.nodeCount(ends)),
    },
    letGo: () => act(async () => waiting.shift()?.()),
  };
}

async function mounted(source: DataSource) {
  const { tables } = await source.schema();
  function Card() {
    const [chosen, setChosen] = useState<EdgeSelection>(selection({ seeds: ["a"], depth: 1 }));
    return (
      <SourceCard
        mode="open"
        name="edges.csv"
        source={source}
        schema={{ tables }}
        selection={chosen}
        onSelectionChange={setChosen}
        onLoad={() => {}}
        loading={false}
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
  return { el, press, choose, unmount: () => act(() => root.unmount()) };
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

test("a saved link is asked for again, starting from the part that was kept", () => {
  const onReattachUrl = vi.fn();
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() =>
    root.render(
      <DetachedSourceCard
        saved={{
          ref: { kind: "url", url: "https://example.com/edges.parquet" },
          selection: selection(),
        }}
        busy={false}
        error={null}
        onReattach={() => {}}
        onReattachUrl={onReattachUrl}
      />,
    ),
  );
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
  act(() => root.unmount());
});
