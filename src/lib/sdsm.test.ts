/**
 * The chance that two nodes share as many counterparts, held to what the Python
 * package `bicm` gives for each link. `python/tests/fixtures/chance.py` writes it.
 */
import { expect, test } from "vitest";
import text from "../../python/tests/fixtures/chance.json?raw";
import { atLeast, linkChances, sharingChances, type SharingChances } from "./sdsm";

interface Reference {
  name: string;
  /** The links, as a row and a column each. */
  rows: number[];
  columns: number[];
  /** Every two rows, with how many columns they share and the chance of that. */
  one: number[];
  other: number[];
  shared: number[];
  chance: number[];
  /** How many of every two rows get a chance of 0.05 or less, on average. */
  low: number;
}

const { projected } = JSON.parse(text) as { projected: Reference[] };

function tally(of: number[]): number[] {
  const counts: number[] = [];
  for (const at of of) counts[at] = (counts[at] ?? 0) + 1;
  return counts;
}

test.each(projected)("bicm agrees on the $name graph", (reference) => {
  const { of, low } = sharingChances({
    ...reference,
    degrees: tally(reference.rows),
    counterparts: tally(reference.columns),
    counted: () => true,
  }) as SharingChances;
  reference.chance.forEach((chance, i) => expect(of[i]).toBeCloseTo(chance, 6));
  expect(low).toBeCloseTo(reference.low, 5);
});

test("links that the degrees leave no choice about are certain, and the rest are fitted", () => {
  // Three rows have 4, 1 and 1 links to four columns with 3, 1, 1 and 1. The first
  // is linked to all of them, and the others to the first column.
  const settled = linkChances(
    [
      { degree: 4, nodes: 1 },
      { degree: 1, nodes: 2 },
    ],
    [
      { degree: 3, nodes: 1 },
      { degree: 1, nodes: 3 },
    ],
  );
  expect([...settled]).toEqual([1, 1, 1, 0]);

  // A row linked to everything, over four that share two columns evenly.
  const mixed = linkChances(
    [
      { degree: 2, nodes: 1 },
      { degree: 1, nodes: 4 },
    ],
    [{ degree: 3, nodes: 2 }],
  );
  expect(mixed[0]).toBe(1);
  expect(mixed[1]).toBeCloseTo(0.5, 9);
});

test("chances that nobody has the right number of links by are not given out", () => {
  const rows = [5, 3, 2, 1].map((degree) => ({ degree, nodes: 2 }));
  const columns = [6, 5, 5, 3, 2, 1].map((degree) => ({ degree, nodes: 1 }));
  expect(linkChances(rows, columns)).toBeInstanceOf(Float64Array);
  expect(linkChances(rows, columns, { left: Infinity }, 1)).toBe("unsettled");
  // The solver's work counts like any other.
  expect(linkChances(rows, columns, { left: 100 })).toBe("large");
});

test("a very small chance is exact, and none is lost to a large number of draws", () => {
  const tiny = atLeast([{ draws: 40, chance: 1e-6 }], 40);
  expect(tiny[40] / 1e-240).toBeCloseTo(1, 9);
  expect(tiny[1] / 4e-5).toBeCloseTo(1, 4);

  // Half of a hundred thousand is far more than 3, with a chance of 3 or fewer
  // that no number can hold.
  const many = atLeast([{ draws: 100_000, chance: 0.5 }], 3);
  for (const chance of many) expect(chance).toBeCloseTo(1, 9);

  const certain = atLeast(
    [
      { draws: 3, chance: 1 },
      { draws: 2, chance: 0.5 },
      { draws: 9, chance: 0 },
    ],
    5,
  );
  expect([...certain]).toEqual([1, 1, 1, 1, 0.75, 0.25]);
});
