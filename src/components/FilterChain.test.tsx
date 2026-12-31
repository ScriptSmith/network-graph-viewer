/**
 * @vitest-environment jsdom
 *
 * What the backbone step's editor says about the weight it is working from.
 */
import { expect, test } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { buildDoc, withMapping } from "../lib/doc";
import type { EgoWhere, FilterStep } from "../lib/filter";
import { parsePastedText } from "../lib/parse";
import type { ColumnFilter, GraphDoc, Table } from "../types";
import { FilterChain } from "./FilterChain";

function editorFor(
  numberColumns: string[],
  weightColumn: string | null,
  textColumns: string[] = [],
): { text: string; chosen: string | undefined } {
  const table: Table = {
    name: "Edges",
    columns: [
      { name: "Source", type: "text" },
      { name: "Target", type: "text" },
      ...numberColumns.map((name) => ({ name, type: "number" as const })),
      ...textColumns.map((name) => ({ name, type: "text" as const })),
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
        remember
        onChange={() => {}}
      />,
    );
  });
  const text = el.textContent ?? "";
  const chosen = el.querySelector<HTMLSelectElement>("[aria-label='Weight column']")?.value;
  act(() => root.unmount());
  return { text, chosen };
}

const textFor = (numberColumns: string[], weightColumn: string | null) =>
  editorFor(numberColumns, weightColumn).text;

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

test("a backbone step shows the weight it goes by when that column is not a number one", () => {
  // The filter reads the numbers in it either way.
  for (const numberColumns of [[], ["Year"]]) {
    const { text, chosen } = editorFor(numberColumns, "Amount", ["Amount", "Notes"]);
    expect(chosen).toBe("Amount");
    expect(text).toContain("Edges with a missing or negative weight are dropped.");
    expect(text).not.toContain("can't tell them apart");
    expect(text).not.toContain("Notes");
  }
  // One the edges don't have is no weight to the filter, so none here.
  expect(editorFor(["Year"], "Gone").chosen).toBe("");
});

test("a filter is edited as what it is, whatever its column has become", async () => {
  const text = "day,line,amount\n1,red,$20\n2,red,$1.50\n3,blue,7\n";
  const plain = buildDoc("test", (await parsePastedText(text)).tables[0]);
  const asEnd = withMapping(plain, { ...plain.mapping, target: "amount" });
  const shown = (doc: GraphDoc, op: ColumnFilter) => {
    const step = { id: "s", enabled: true, kind: "column", table: "edges", column: "amount", op };
    const el = document.createElement("div");
    const root = createRoot(el);
    act(() =>
      root.render(
        <FilterChain
          doc={doc}
          chain={[step as FilterStep]}
          results={[]}
          selectedId={null}
          labels={new Map()}
          showIsolated
          active
          remember
          onChange={() => {}}
        />,
      ),
    );
    const bounds = [...el.querySelectorAll<HTMLInputElement>(".filter-range input")];
    const found = {
      bounds: bounds.map((input) => input.value || input.placeholder),
      brackets: [...el.querySelectorAll("[role=slider]")].map((bracket) =>
        Number(bracket.getAttribute("aria-valuemax")),
      ),
      values: [...el.querySelectorAll<HTMLInputElement>(".filter-values input")].map(
        (input) => input.checked,
      ),
    };
    act(() => root.unmount());
    return found;
  };
  for (const doc of [plain, asEnd]) {
    expect(shown(doc, { kind: "range", min: 5, max: null })).toEqual({
      bounds: ["5", "20"],
      brackets: [20, 20],
      values: [],
    });
    const excluded = doc === plain ? "20" : "$20";
    expect(shown(doc, { kind: "values", excluded: [excluded] })).toEqual({
      bounds: [],
      brackets: [],
      values: [true, false, true],
    });
  }
  // A new one goes by the type.
  expect(shown(plain, { kind: "values", excluded: [] }).bounds).toEqual(["1.5", "20"]);
  expect(shown(asEnd, { kind: "values", excluded: [] }).values).toEqual([true, true, true]);
});

test("a walk names the column it goes by once that is an end of the edges", () => {
  const text = (name: string) => ({ name, type: "text" as const });
  const table: Table = {
    name: "Edges",
    columns: [text("From"), text("To"), text("Line")],
    rows: [{ From: "a", To: "b", Line: "red" }],
  };
  const chosen = (target: string, where?: EgoWhere) => {
    const step: FilterStep = {
      id: "s",
      enabled: true,
      kind: "ego",
      centers: ["a"],
      depth: 1,
      direction: "any",
      where,
    };
    const el = document.createElement("div");
    const root = createRoot(el);
    act(() =>
      root.render(
        <FilterChain
          doc={buildDoc("test", table, { mapping: { source: "From", target, attrs: [] } })}
          chain={[step]}
          results={[]}
          selectedId={null}
          labels={new Map()}
          showIsolated
          active
          remember
          onChange={() => {}}
        />,
      ),
    );
    const label = [...el.querySelectorAll("label")].find((l) => l.textContent?.startsWith("Walk"));
    const select = label?.querySelector("select");
    const found = select?.selectedOptions[0].textContent;
    act(() => root.unmount());
    return found;
  };
  expect(chosen("To")).toBe("Any edge");
  expect(chosen("To", { column: "Line", excluded: ["red"] })).toBe("Line");
  expect(chosen("Line", { column: "Line", excluded: ["red"] })).toBe("Line");
});
