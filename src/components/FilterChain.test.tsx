/**
 * @vitest-environment jsdom
 *
 * What the backbone step's editor says about the weight it is working from.
 */
import { expect, test } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { buildDoc } from "../lib/doc";
import type { FilterStep } from "../lib/filter";
import type { Table } from "../types";
import { FilterChain } from "./FilterChain";

function textFor(numberColumns: string[], weightColumn: string | null): string {
  const table: Table = {
    name: "Edges",
    columns: [
      { name: "Source", type: "text" },
      { name: "Target", type: "text" },
      ...numberColumns.map((name) => ({ name, type: "number" as const })),
    ],
    rows: [{ Source: "A", Target: "B" }],
  };
  const step: FilterStep = { id: "s", enabled: true, kind: "backbone", alpha: 0.3, weightColumn };
  const el = document.createElement("div");
  const root = createRoot(el);
  act(() => {
    root.render(
      <FilterChain
        doc={buildDoc("test", table, {
          mapping: { source: "Source", target: "Target", attrs: [] },
        })}
        chain={[step]}
        results={[]}
        selectedId={null}
        labels={new Map()}
        showIsolated
        active
        onChange={() => {}}
      />,
    );
  });
  const text = el.textContent ?? "";
  act(() => root.unmount());
  return text;
}

test("a backbone step says the two directions of a pair add up", () => {
  expect(textFor(["Trips"], "Trips")).toContain(
    "they then add the two directions of a pair together",
  );
});

test("a backbone step with no weight says what is missing", () => {
  expect(textFor(["Year"], null)).toContain("Choose a weight column.");
  expect(textFor([], null)).toContain("The edges have no number column to use as a weight.");
  expect(textFor(["Trips"], "Trips")).not.toContain("can't tell them apart");
});
